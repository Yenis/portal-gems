// In place of @noble/hashes/hmac.js (build.mjs): the same bytes from Qt, some
// sixty times as fast on a Pixel 3a. A chat works out hundreds of codes.

import { sha256 } from '@noble/hashes/sha2.js';
import { needHost } from './standins.js';

/** A copy: `bytes` may be a part of a larger buffer. */
const buffer = (bytes) => new Uint8Array(bytes).buffer;

export function hmac(hash, key, message) {
  if (hash !== sha256) throw new Error('only HMAC-SHA256');
  return new Uint8Array(needHost().hmacSha256(buffer(key), buffer(message)));
}
