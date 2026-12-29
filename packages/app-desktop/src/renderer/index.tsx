import React from 'react';
import { createRoot } from 'react-dom/client';
import { initI18n } from '@portalgems/core';
import App from './App';
import { chats, openChat } from './chat';
import { loadDevices } from './pairing';

// For PG_SMOKE_CHAT in main.ts, which a packaged build never gets as far as.
if (new URLSearchParams(location.search).has('smoke-chat')) {
  Object.assign(window, { pgChat: { chats, openChat, loadDevices } });
}

async function boot() {
  const saved = localStorage.getItem('pg-language');
  const locale = saved ?? (await window.portalgems.locale().catch(() => 'en'));
  initI18n(locale);
  const root = createRoot(document.getElementById('root')!);
  root.render(<App />);
}

boot();
