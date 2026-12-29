import { describe, expect, it } from 'vitest';
import { deviceStore, parseDeviceList, type DeviceStorage } from '../devicestore';
import type { PairedDevice } from '../pairing';

const dev = (id: string, addedAt = 1): PairedDevice => ({ id, name: id, secret: id, addedAt });

/** A storage whose read and write each take a turn of the event loop, as the
 * platforms' do - which is all two changes need to interleave. */
function slowStorage(initial = '[]') {
  let stored = initial;
  const writes: string[] = [];
  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
  const storage: DeviceStorage = {
    read: async () => {
      await tick();
      return stored;
    },
    write: async (json) => {
      await tick();
      stored = json;
      writes.push(json);
    },
  };
  return { storage, writes, stored: () => stored };
}

describe('paired-device store', () => {
  it('keeps every one of many changes started together', async () => {
    const s = slowStorage();
    const store = deviceStore(s.storage);
    await Promise.all(
      Array.from({ length: 20 }, (_, i) => store.update((list) => [...list, dev(`d${i}`)]))
    );
    expect(JSON.parse(s.stored()).map((d: PairedDevice) => d.id).sort()).toEqual(
      Array.from({ length: 20 }, (_, i) => `d${i}`).sort()
    );
  });

  it('runs changes in the order they were asked for', async () => {
    const s = slowStorage(JSON.stringify([dev('a')]));
    const store = deviceStore(s.storage);
    const rename = store.update((list) => list.map((d) => ({ ...d, label: 'first' })));
    const again = store.update((list) => list.map((d) => ({ ...d, label: `${d.label}+second` })));
    await Promise.all([rename, again]);
    expect(JSON.parse(s.stored())[0].label).toBe('first+second');
  });

  it('lets a load see a change asked for before it', async () => {
    const s = slowStorage();
    const store = deviceStore(s.storage);
    void store.update((list) => [...list, dev('new')]);
    expect((await store.load()).map((d) => d.id)).toEqual(['new']);
  });

  it('never writes over a list it could not read', async () => {
    const writes: string[] = [];
    const store = deviceStore({
      read: async () => {
        throw new Error('keyring locked');
      },
      write: async (json) => {
        writes.push(json);
      },
    });
    await expect(store.update((list) => [...list, dev('new')])).rejects.toThrow('keyring locked');
    expect(writes).toEqual([]);
    // Shown as empty, but only shown.
    expect(await store.load()).toEqual([]);
  });

  it('never writes over a list that is not one', async () => {
    for (const garbage of ['', 'not json', '{}', '"x"', 'null']) {
      const s = slowStorage(garbage);
      const store = deviceStore(s.storage);
      await expect(store.update((list) => [...list, dev('new')])).rejects.toThrow();
      expect(s.writes).toEqual([]);
      expect(s.stored()).toBe(garbage);
    }
  });

  it('carries on after a change that failed', async () => {
    const s = slowStorage();
    const store = deviceStore(s.storage);
    const failed = store.update(() => {
      throw new Error('no');
    });
    const next = store.update((list) => [...list, dev('after')]);
    await expect(failed).rejects.toThrow('no');
    await next;
    expect(JSON.parse(s.stored()).map((d: PairedDevice) => d.id)).toEqual(['after']);
  });

  it('shows the list most recently used first', async () => {
    const s = slowStorage(JSON.stringify([dev('old', 1), dev('new', 5)]));
    expect((await deviceStore(s.storage).load()).map((d) => d.id)).toEqual(['new', 'old']);
  });

  it('reads an empty store as an empty list', () => {
    expect(parseDeviceList('[]')).toEqual([]);
  });
});
