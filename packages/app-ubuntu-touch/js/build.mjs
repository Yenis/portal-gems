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

const here = path.dirname(fileURLToPath(import.meta.url));
const app = path.dirname(here);
const core = path.join(app, '../core');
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
  plugins: [withoutBigInt],
};

/**
 * Builds, and takes every arrow function out. Qt's engine loses the `this` of
 * one that has another inside: `{ say: () => { if (isOpen()) this.change() } }`
 * called as `chat.say()` ran with `chat` for `this` (Qt 5.15.13).
 *
 * In a step of its own, after the class fields have moved into constructors:
 * esbuild 0.25 forgets to keep `this` for an arrow function in a field.
 */
async function bundle(options) {
  const { outputFiles } = await build({ ...common, ...options, write: false });
  const { code } = await transform(outputFiles[0].text, {
    supported: { arrow: false },
    charset: 'ascii',
  });
  // Neither may come back unnoticed with another version of esbuild.
  if (/=>/.test(code.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, '').replace(/"(?:[^"\\\n]|\\.)*"/g, '""'))) {
    throw new Error('an arrow function is left in ' + options.outfile);
  }
  await writeFile(options.outfile, code);
}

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
    plugins: [withoutBigInt, olderTests],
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
