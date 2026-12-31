// Pairing with another device, as the Android app's PairScreen.tsx does it but
// for the camera. The page shows `now`; what has to be undone is undone here.

import {
  classifyPairingInput,
  createPairingPayload,
  encodePairingPayload,
  friendlyError,
  isServerUnreachableError,
  PAIRING_SHOW_TIMEOUT_MS,
  type PairedDevice,
  type PairingPayload,
} from '@portalgems/core';
import {
  completePairingAsScanner,
  earlierPairingFor,
  loadDevices,
  NotAnInvitationError,
  OldInvitationError,
  receivePairingInvitation,
  renameDevice,
  replaceEarlierPairing,
  waitForPairingAsDisplayer,
} from '../../app-mobile/src/pairing';
import { currentServer } from '../../app-mobile/src/server';
import { chats } from './chat';
import { myDeviceName } from './devicename';
import { AbortController } from './standins.js';
import type { Say } from './texts';
import { sendText } from './wormhole';

export type JoinPhase =
  | 'menu'
  /** This side has a code, or is getting one; `code` is '' until then. */
  | 'hosting'
  /** This side shows the invitation itself, as a QR code and to copy. */
  | 'showing'
  /** The invitation is across, or came: the two look for each other. */
  | 'working'
  | 'done'
  | 'error';

export interface JoinState {
  phase: JoinPhase;
  code: string;
  invitation: string;
  peer: PairedDevice | null;
  /** The name given to it here, as it is typed. */
  label: string;
  /** An older pairing that may be this same device. */
  earlier: PairedDevice | null;
  error: string;
  serverError: boolean;
}

/** How long the side that has the invitation looks for the one that made it. */
const JOIN_TIMEOUT_MS = 60_000;

/** A text for the user, and not the engine's. */
class Told extends Error {}

const fresh: JoinState = {
  phase: 'menu',
  code: '',
  invitation: '',
  peer: null,
  label: '',
  earlier: null,
  error: '',
  serverError: false,
};

export class Joining {
  now: JoinState = fresh;
  private abort = new AbortController();
  private changed: ((state: JoinState) => void) | null;
  /** One after the other: each writes the whole list. */
  private saving: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly say: Say,
    changed: (state: JoinState) => void
  ) {
    this.changed = changed;
  }

  private set(changes: Partial<JoinState>): void {
    this.now = { ...this.now, ...changes };
    this.changed?.(this.now);
  }

  /** `work` in its phase, and how it ends. */
  private begin(phase: JoinPhase, work: (signal: AbortSignal) => Promise<PairedDevice>): void {
    const abort = new AbortController();
    this.abort = abort;
    this.set({ ...fresh, phase });
    work(abort.signal).then(
      (peer) => {
        // Also when it was cancelled in this very moment: it is stored.
        this.set({ phase: 'done', peer });
        earlierPairingFor(peer).then(
          (earlier) => this.set({ earlier }),
          () => undefined
        );
      },
      (e) => {
        if (abort.signal.aborted) return;
        this.set({
          phase: 'error',
          error: e instanceof Told ? e.message : friendlyError(this.say as never, e),
          serverError: isServerUnreachableError(e),
        });
      }
    );
  }

  /** The invitation as a QR code, for a device with a camera, or to be pasted. */
  show(): void {
    this.begin('showing', (signal) => {
      const payload = createPairingPayload(myDeviceName());
      this.set({ invitation: encodePairingPayload(payload) });
      return waitForPairingAsDisplayer(payload, signal, PAIRING_SHOW_TIMEOUT_MS);
    });
  }

  /** The invitation sent as a message, with a code to type on the other device. */
  host(): void {
    this.begin('hosting', async (signal) => {
      const payload = createPairingPayload(myDeviceName());
      const listener = { onCode: (code: string) => this.set({ code }) };
      const invitation = encodePairingPayload(payload);
      await sendText(invitation, undefined, await currentServer(), listener, { signal });
      this.set({ phase: 'working', code: '' });
      return waitForPairingAsDisplayer(payload, signal);
    });
  }

  /** What was typed or pasted: such a code, or the invitation itself. */
  join(entry: string): void {
    this.begin('working', async (signal) => {
      const input = classifyPairingInput(entry);
      if (!input) throw new Told(this.say('pair.invalidPayload'));
      if (input.kind === 'old-payload') throw new Told(this.say('pair.oldPayload'));
      if (input.kind === 'payload') return this.complete(input.payload, signal);
      let payload;
      try {
        payload = await receivePairingInvitation(input.code, signal);
      } catch (e) {
        if (e instanceof NotAnInvitationError) throw new Told(this.say('pair.notAnInvitation'));
        if (e instanceof OldInvitationError) throw new Told(this.say('pair.oldPayload'));
        throw e;
      }
      return this.complete(payload, signal);
    });
  }

  private async complete(payload: PairingPayload, signal: AbortSignal): Promise<PairedDevice> {
    const limit = new AbortController();
    const end = () => limit.abort();
    signal.addEventListener('abort', end);
    if (signal.aborted) end();
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      end();
    }, JOIN_TIMEOUT_MS);
    try {
      return await completePairingAsScanner(payload, myDeviceName(), limit.signal);
    } catch (e) {
      if (late) throw new Told(this.say('pair.peerStoppedWaiting', { name: payload.name }));
      throw e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', end);
    }
  }

  /** Stored with every letter, so that no way off the page loses it. */
  rename(label: string): void {
    const { peer } = this.now;
    if (!peer) return;
    this.set({ label });
    this.save(() => renameDevice(peer.id, label));
  }

  /** The earlier pairing is this device: it goes, and its name here stays. */
  replaceEarlier(): void {
    const { peer, earlier, label } = this.now;
    if (!peer || !earlier) return;
    chats.remove(earlier.id);
    this.set({ earlier: null, label: label.trim() ? label : (earlier.label || '').trim() });
    this.save(() => replaceEarlierPairing(peer.id, earlier.id));
  }

  keepBoth(): void {
    this.set({ earlier: null });
  }

  private save(change: () => Promise<void>): void {
    this.saving = this.saving.then(change).catch(() => undefined);
  }

  /** The new device as it is stored, for a first transfer. */
  async stored(): Promise<PairedDevice | null> {
    const { peer } = this.now;
    await this.saving;
    return (await loadDevices()).find((d) => peer !== null && d.id === peer.id) || peer;
  }

  /** The page is gone. */
  leave(): void {
    this.changed = null;
    this.abort.abort();
  }
}
