// What the Android app's files that run here ask of the system. The paired
// devices are in a file in the app's own folder, readable by
// its owner only and not encrypted (docs/UBUNTU-TOUCH-HANDOFF.md, section 5).

import { changeSetting, setting } from './settings';
import { needHost } from './standins.js';
import { whenDevicesAreStored } from './stored';

const FILE = 'pairs.json';

/** Fails when there is a list that cannot be read: nothing may replace it. */
export async function getPairedDevicesJson(): Promise<string> {
  const { found, text, error } = needHost().readStored(FILE);
  if (error) throw new Error(error);
  return found ? text : '[]';
}

export async function setPairedDevicesJson(json: string): Promise<void> {
  const error = needHost().writeStored(FILE, json);
  if (error) throw new Error(error);
  for (const run of whenDevicesAreStored) run();
}

export async function getSetting(key: string): Promise<string | null> {
  return setting(key) || null;
}

export async function setSetting(key: string, value: string): Promise<void> {
  changeSetting(key, value);
}
