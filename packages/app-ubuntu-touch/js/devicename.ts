// What this phone calls itself when pairing: the Android app's devicename.ts,
// but that the phone is asked when it is needed and not when the app loads.

import { sanitizeDeviceName } from '@portalgems/core';
import { changeSetting, setting } from './settings';
import { needHost } from './standins.js';

const KEY = 'pg-device-name';

/** The phone's own name, "Pixel 3a". */
export function defaultDeviceName(): string {
  return sanitizeDeviceName(needHost().deviceName()) || 'PortalGems phone';
}

/** The name chosen in the settings, or '' for the phone's own. */
export function chosenDeviceName(): string {
  return setting(KEY);
}

/** Stored without what a name cannot have; '' for the phone's own. */
export function chooseDeviceName(typed: string): void {
  changeSetting(KEY, sanitizeDeviceName(typed));
}

/** The name to send when pairing. */
export function myDeviceName(): string {
  return chosenDeviceName() || defaultDeviceName();
}
