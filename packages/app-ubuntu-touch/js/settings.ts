// The app's settings, one text each under the names the Android app uses.
// Read at once, so that the first picture is in the right language and
// colours. Written a moment later: a name is stored with every letter typed.

import { needHost } from './standins.js';

const FILE = 'settings.json';
let values: Record<string, string> | null = null;
let writing: number | undefined;

function all(): Record<string, string> {
  if (!values) {
    const read: Record<string, string> = {};
    try {
      const stored = JSON.parse(needHost().readStored(FILE).text || '{}') as Record<string, unknown>;
      for (const [key, value] of Object.entries(stored)) {
        if (typeof value === 'string') read[key] = value;
      }
    } catch (e) {
      // Settings can be chosen again, unlike pairings: start with none.
      console.warn('the settings could not be read: ' + e);
    }
    values = read;
  }
  return values;
}

/** The setting, or '' if it was never chosen. */
export function setting(key: string): string {
  return all()[key] || '';
}

export function changeSetting(key: string, value: string): void {
  if (setting(key) === value) return;
  all()[key] = value;
  clearTimeout(writing);
  writing = setTimeout(storeSettings, 500);
}

/** What is not stored yet, now: the app is about to end or to be frozen. */
export function storeSettings(): void {
  if (writing === undefined) return;
  clearTimeout(writing);
  writing = undefined;
  const error = needHost().writeStored(FILE, JSON.stringify(all()));
  if (error) console.warn('the settings were not stored: ' + error);
}
