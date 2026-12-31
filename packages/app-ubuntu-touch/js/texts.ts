// The apps' texts, looked up as i18next does it for the others: that library
// does not run in Qt's engine. They need no more of it than this.

import bs from '../../core/src/i18n/bs.json';
import de from '../../core/src/i18n/de.json';
import en from '../../core/src/i18n/en.json';
import es from '../../core/src/i18n/es.json';
import fr from '../../core/src/i18n/fr.json';
import ru from '../../core/src/i18n/ru.json';
import { OWN_TEXTS, REWORDED, SYSTEM } from './owntexts';

const TEXTS: Record<string, object> = { en, de, bs, ru, fr, es };

/** In the order the settings show them. */
export const LANGUAGES = [
  { id: 'en', name: 'English' },
  { id: 'de', name: 'Deutsch' },
  { id: 'bs', name: 'Bosanski' },
  { id: 'ru', name: '\u0420\u0443\u0441\u0441\u043a\u0438\u0439' },
  { id: 'fr', name: 'Fran\u00e7ais' },
  { id: 'es', name: 'Espa\u00f1ol' },
];

/** The first of `wanted` there are texts in: "de", "de_AT", "de-AT". */
export function languageFor(wanted: string[]): string {
  for (const locale of wanted) {
    const short = (locale || '').split(/[-_]/)[0];
    if (LANGUAGES.some((l) => l.id === short)) return short;
  }
  return 'en';
}

function find(language: string, key: string): string | undefined {
  let at: unknown = key.startsWith('touch.')
    ? { touch: OWN_TEXTS[language] }
    : TEXTS[language];
  for (const part of key.split('.')) {
    if (typeof at !== 'object' || at === null) return undefined;
    at = (at as Record<string, unknown>)[part];
  }
  return typeof at === 'string' ? at : undefined;
}

/** Texts that begin a sentence with the one who closes apps. */
const CLOSED_BY_ANDROID = ['settings.chat.warnings.saved.body', 'explainChat.keptBody'];

/** The text with its `{{name}}`s filled in; English if it is missing. */
export function translate(
  language: string,
  key: string,
  values: Record<string, unknown> = {}
): string {
  let text = find(language, key) ?? find('en', key) ?? key;
  for (const { keys, in: said } of REWORDED) {
    if (keys.indexOf(key) >= 0) text = text.replace(said[language][0], () => said[language][1]);
  }
  if (CLOSED_BY_ANDROID.indexOf(key) >= 0) text = text.replace('Android', SYSTEM[language]);
  return text.replace(/\{\{(\w+)\}\}/g, (all, name) =>
    values[name] === undefined ? all : String(values[name])
  );
}

/** The shared texts that lack the sentence REWORDED has another for. */
export function outdated(): string[] {
  const all: string[] = [];
  for (const { keys, in: said } of REWORDED) {
    for (const key of keys) {
      for (const { id } of LANGUAGES) {
        if (!(find(id, key) ?? '').includes(said[id]?.[0] ?? '?')) all.push(`${key} in ${id}`);
      }
    }
  }
  return all;
}

/** `translate` in one language, as packages/core takes it. */
export type Say = (key: string, values?: Record<string, unknown>) => string;

export function sizeText(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}
