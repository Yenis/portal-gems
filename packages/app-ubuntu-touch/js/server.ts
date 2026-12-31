// The servers every call goes to. The screens set them, from the settings.

import { DEFAULT_SERVER_SETTINGS, resolveServer, type ServerConfig } from '@portalgems/core';

let server: ServerConfig = resolveServer(DEFAULT_SERVER_SETTINGS);

export function useServer(config: ServerConfig): void {
  server = config;
}

export async function currentServer(): Promise<ServerConfig> {
  return server;
}
