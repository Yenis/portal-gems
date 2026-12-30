import { getSetting, setSetting } from './native';

// Whether chat is switched on, on this device. Off until switched on in
// Settings, where that shows what chat does and does not do first. Whether it
// can be used right now also depends on the server: `chatState` in core. The
// same setting, under the same key, as on the desktop.
const KEY = 'pg-chat';

export async function loadChatEnabled(): Promise<boolean> {
  return (await getSetting(KEY).catch(() => null)) === '1';
}

export function saveChatEnabled(enabled: boolean): Promise<void> {
  return setSetting(KEY, enabled ? '1' : '');
}
