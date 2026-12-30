// Whether chat is switched on, on this device. Off until switched on in
// Settings, where that shows what chat does and does not do first. Whether it
// can be used right now also depends on the server: `chatState` in core.

const KEY = 'pg-chat';

export function loadChatEnabled(): boolean {
  return localStorage.getItem(KEY) === '1';
}

export function saveChatEnabled(enabled: boolean): void {
  if (enabled) localStorage.setItem(KEY, '1');
  else localStorage.removeItem(KEY);
}
