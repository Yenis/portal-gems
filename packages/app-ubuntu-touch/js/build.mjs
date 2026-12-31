// Bundles packages/core for Qt 5.15's JavaScript engine.
//
//   node js/build.mjs           qml/js/core.js
//   node js/build.mjs --tests   and qml/js/coretests.js: core's own tests,
//                               to be run by that engine (js/test/)
//
// The bundles are built, never committed.

import { build, transform } from 'esbuild';
import { readFile, readdir, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.dirname(here);
const core = path.join(app, '../core');
const android = path.join(app, '../app-mobile/src');
const tests = process.argv.includes('--tests');

/**
 * Qt's engine has no BigInt. @noble/hashes uses it in one line, to write the
 * length of what was hashed as 64 bits. The replacement keeps the order for
 * big-endian lengths, which SHA-256 has, and only for those.
 */
const withoutBigInt = {
  name: 'without-bigint',
  setup(b) {
    b.onLoad({ filter: /@noble[/\\]hashes[/\\]_md\.js$/ }, async ({ path: file }) => {
      const source = await readFile(file, 'utf8');
      const contents = source.replace(
        /view\.setBigUint64\(([^,]+), *BigInt\(([^)]*)\), *(\w+)\)/,
        '(view.setUint32($1, Math.floor(($2) / 4294967296), $3),' +
          ' view.setUint32(($1) + 4, ($2) >>> 0, $3))'
      );
      if (contents === source) throw new Error('@noble/hashes changed: look at its use of BigInt');
      return { contents };
    });
  },
};

/**
 * The Android app's pairing.ts and server.ts run here as they are: what
 * they ask of its bindings and of the system, this app has under the
 * same names. HMACs come from Qt (hmac.js).
 */
const ownParts = {
  name: 'own-parts',
  setup(b) {
    const at = (file) => ({ path: path.join(here, file) });
    b.onResolve({ filter: /^@portalgems\/core$/ }, () => at('shared.ts'));
    b.onResolve({ filter: /^@noble\/hashes\/hmac\.js$/ }, () => at('hmac.js'));
    b.onResolve({ filter: /^(wormhole-rn|\.\/.*)$/ }, ({ path: name, importer }) => {
      if (path.dirname(importer) !== android) return undefined;
      // It needs only what native.ts has, and runs here as it is.
      if (name === './server') return undefined;
      const file = { 'wormhole-rn': 'wormhole.ts', './native': 'native.ts' }[name];
      if (!file) throw new Error(`${importer} needs ${name} now: give it one in js/`);
      return at(file);
    });
  },
};

/**
 * The tests themselves may use what core may not. `.at(-1)` is reworded;
 * the prototypes are frozen, so it cannot be added.
 */
const olderTests = {
  name: 'older-tests',
  setup(b) {
    b.onLoad({ filter: /[/\\]__tests__[/\\].*\.ts$/ }, async ({ path: file }) => ({
      contents: (await readFile(file, 'utf8')).replace(/\.at\(-1\)/g, '.slice(-1)[0]'),
      loader: 'ts',
    }));
  },
};

const common = {
  bundle: true,
  format: 'iife',
  target: 'es2016',
  charset: 'ascii',
  legalComments: 'none',
  logLevel: 'warning',
  nodePaths: [path.join(core, 'node_modules')],
  plugins: [withoutBigInt, ownParts],
};

/**
 * `f(a, ...b)` as `f.apply(void 0, [a, ...b])`. Qt's engine keeps a place on
 * its stack for one argument more than there are and leaves it as it was, for
 * as long as such a call runs: collecting garbage meanwhile reads it, and the
 * app crashes or not by what was there before (Qt 5.15.13, JIT or not).
 */
function withoutSpreadCalls(code) {
  const source = ts.createSourceFile('bundle.js', code, ts.ScriptTarget.ES2022, true);
  const text = (node) => {
    let out = '';
    let at = node.getStart();
    ts.forEachChild(node, (child) => {
      out += code.slice(at, child.getStart()) + text(child);
      at = child.getEnd();
    });
    out += code.slice(at, node.getEnd());
    if (!(node.arguments || []).some(ts.isSpreadElement)) return out;
    const f = node.expression;
    const on = ts.isPropertyAccessExpression(f) ? f.expression : null;
    const simple = !on || ts.isIdentifier(on) || on.kind === ts.SyntaxKind.ThisKeyword;
    if (!ts.isCallExpression(node) || !(on || ts.isIdentifier(f)) || !simple) {
      throw new Error('Qt cannot run this spread safely, reword it: ' + node.getText());
    }
    const args = node.arguments.map(text).join(', ');
    return `${f.getText()}.apply(${on ? on.getText() : 'void 0'}, [${args}])`;
  };
  return code.slice(0, source.getStart()) + text(source) + code.slice(source.getEnd());
}

/**
 * Patterns Qt's engine cannot read: `\\p{...}`, a named group, a look behind,
 * another flag than g, i, m and u. The type check does not see them, and
 * esbuild only turns such a literal into a call that throws there.
 */
function onlyKnownPatterns(code) {
  const refuse = (node, pattern, flags) => {
    if (/\\p\{|\(\?</i.test(pattern) || /[^gimu]/.test(flags)) {
      throw new Error("Qt's engine cannot read this pattern: " + node.getText());
    }
  };
  const look = (node) => {
    if (ts.isRegularExpressionLiteral(node)) {
      const end = node.text.lastIndexOf('/');
      refuse(node, node.text.slice(1, end), node.text.slice(end + 1));
    }
    const made = ts.isNewExpression(node) || ts.isCallExpression(node);
    if (made && node.expression.getText() === 'RegExp') {
      const [pattern, flags] = (node.arguments || []).map((a) => (ts.isStringLiteralLike(a) ? a.text : ''));
      refuse(node, pattern || '', flags || '');
    }
    ts.forEachChild(node, look);
  };
  look(ts.createSourceFile('bundle.js', code, ts.ScriptTarget.ES2022, true));
}

/**
 * The About page names what is in the app: every npm package in the bundle
 * has to be in the list scripts/gen-licenses.mjs made, in its version.
 */
async function onlyNamedPackages(inputs) {
  const licenses = JSON.parse(await readFile(path.join(core, 'src/licenses.json'), 'utf8'));
  const named = new Set(licenses.touch.map(([name, version]) => `${name}@${version}`));
  for (const input of Object.keys(inputs)) {
    const [, folder] = /^(.*node_modules\/(?:@[^/]+\/)?[^/]+)\//.exec(input) || [];
    if (!folder) continue;
    const { name, version } = JSON.parse(await readFile(path.join(process.cwd(), folder, 'package.json'), 'utf8'));
    if (!named.has(`${name}@${version}`)) {
      throw new Error(`${name} ${version} is not on the About page: see TOUCH_BUNDLED in scripts/gen-licenses.mjs`);
    }
  }
}

/** The sentences this app says otherwise have to be in the shared texts. */
async function onlyKnownSentences() {
  const { outputFiles } = await build({
    bundle: true, format: 'esm', write: false, entryPoints: [path.join(here, 'texts.ts')],
  });
  const { outdated } = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].text).toString('base64'));
  const texts = outdated();
  if (texts.length > 0) {
    throw new Error('packages/core has other words now, look at REWORDED in js/owntexts.ts: ' + texts.join(', '));
  }
}

/**
 * Builds, and takes every arrow function out. Qt's engine loses the `this` of
 * one that has another inside: `{ say: () => { if (isOpen()) this.change() } }`
 * called as `chat.say()` ran with `chat` for `this` (Qt 5.15.13).
 *
 * In a step of its own, after the class fields have moved into constructors:
 * esbuild 0.25 forgets to keep `this` for an arrow function in a field.
 */
async function bundle(options) {
  const { outputFiles, metafile } = await build({ ...common, ...options, write: false, metafile: true });
  if (!options.stdin) await onlyNamedPackages(metafile.inputs);
  const { code } = await transform(outputFiles[0].text, {
    supported: { arrow: false },
    charset: 'ascii',
  });
  // Neither may come back unnoticed with another version of esbuild.
  if (/=>/.test(code.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '').replace(/"(?:[^"\\\n]|\\.)*"/g, '""'))) {
    throw new Error('an arrow function is left in ' + options.outfile);
  }
  if (!options.stdin) onlyKnownPatterns(code); // The tests may use what the app may not.
  await writeFile(options.outfile, withoutSpreadCalls(code));
}

await onlyKnownSentences();
await mkdir(path.join(app, 'qml/js'), { recursive: true });
await bundle({
  entryPoints: [path.join(here, 'core.ts')],
  inject: [path.join(here, 'standins.js')],
  globalName: 'Core',
  outfile: path.join(app, 'qml/js/core.js'),
});

if (tests) {
  // i18n.test.ts checks the text files, with a library that is not used here.
  const dir = path.join(core, 'src/__tests__');
  const files = (await readdir(dir)).filter((f) => f.endsWith('.test.ts') && f !== 'i18n.test.ts');
  await bundle({
    stdin: {
      resolveDir: here,
      contents: [
        `import { file, runAll } from './test/vitest.js';`,
        `import { connect } from './standins.js';`,
        ...files.map((f, i) => `file(${JSON.stringify(f)}, () => require(${JSON.stringify(path.join(dir, f))}));`),
        `export { connect, runAll };`,
      ].join('\n'),
    },
    plugins: [withoutBigInt, ownParts, olderTests],
    inject: [path.join(here, 'test/standins.js')],
    alias: {
      vitest: path.join(here, 'test/vitest.js'),
      i18next: path.join(here, 'test/no-i18next.js'),
      'react-i18next': path.join(here, 'test/no-i18next.js'),
    },
    define: { 'process.env.MODEL_FULL': 'undefined' },
    globalName: 'CoreTests',
    outfile: path.join(app, 'qml/js/coretests.js'),
  });
}
