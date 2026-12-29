// The paired-device list as both apps keep it: one stored JSON string, read
// and written whole.
//
// Every change is a read, a change and a write, and the platforms' own calls
// are asynchronous, so two changes started together used to interleave: both
// read the same list, and whichever wrote last threw the other's change away.
// A rename, a transfer marking its device as used, and the "same device?"
// replacement on the pairing screen can all run at once. That cost a rename
// at worst. Once a change carries a new pairing secret (rotation, see
// docs/PAIRING-ROTATION-DESIGN.md) it could cost the pairing, so changes run
// here one at a time, in the order they were asked for.
//
// The other way a list was lost: a stored list that could not be read - not
// decrypted, because the keyring was locked, or not parsed - was taken to be
// an empty one, and the next change wrote that over it. Now a change refuses
// to run on a list it cannot read, and the stored one is left alone.

import { sortByRecent, type PairedDevice } from './pairing';

/** Where a platform keeps the list. `read` gives '[]' when there is none. */
export interface DeviceStorage {
  read(): Promise<string>;
  write(json: string): Promise<void>;
}

export interface DeviceStore {
  /**
   * The list, most recently used first, for showing. A list that cannot be
   * read shows as empty - and stays where it is, since `update` will not
   * write over it.
   */
  load(): Promise<PairedDevice[]>;
  /**
   * Change the list: read it, pass it to `change`, write what comes back.
   * Runs after every change asked for before it. Rejects, writing nothing,
   * when the stored list cannot be read or `change` throws.
   */
  update(change: (devices: PairedDevice[]) => PairedDevice[]): Promise<PairedDevice[]>;
}

/**
 * The stored list, or an error. Unlike the tolerant read the apps used to
 * do, nothing unreadable becomes an empty list here.
 */
export function parseDeviceList(raw: string): PairedDevice[] {
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) throw new Error('the paired-device list is not a list');
  return parsed as PairedDevice[];
}

export function deviceStore(storage: DeviceStorage): DeviceStore {
  let queue: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(job: () => Promise<T>): Promise<T> => {
    const result = queue.then(job, job);
    // A job that failed must not stop the ones after it.
    queue = result.catch(() => undefined);
    return result;
  };

  return {
    load: () =>
      inTurn(async () => sortByRecent(parseDeviceList(await storage.read()))).catch(
        () => []
      ),
    update: (change) =>
      inTurn(async () => {
        const after = change(parseDeviceList(await storage.read()));
        await storage.write(JSON.stringify(after));
        return after;
      }),
  };
}
