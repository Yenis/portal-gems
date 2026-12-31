// What the Android app's pairing.ts asks of the system: where the paired
// devices are kept. Here that is a file in the app's own folder, readable by
// its owner only and not encrypted (docs/UBUNTU-TOUCH-HANDOFF.md, section 5).

import { needHost } from './standins.js';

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
}
