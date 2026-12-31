// The paired devices as the home page lists them.

import type { PairedDevice } from '@portalgems/core';
import { loadDevices, removeDevice } from '../../app-mobile/src/pairing';
import { chats } from './chat';
import { getPairedDevicesJson } from './native';
import { whenDevicesAreStored } from './stored';

export interface DeviceList {
  devices: PairedDevice[];
  /** Why they cannot be read. They are not gone then, and not written over. */
  error: string;
}

async function read(): Promise<DeviceList> {
  const devices = await loadDevices();
  let error = '';
  if (devices.length === 0) {
    try {
      JSON.parse(await getPairedDevicesJson());
    } catch (e) {
      error = String((e as Error).message);
    }
  }
  return { devices, error };
}

/** `show` gets the list now, and again after every change to it. */
export function watchDevices(show: (list: DeviceList) => void): void {
  const again = () => void read().then(show);
  whenDevicesAreStored.push(again);
  again();
}

/** The pairing goes, and its conversation, if there is one. */
export function unpair(id: string): Promise<void> {
  chats.remove(id);
  return removeDevice(id);
}
