import type { Clock } from './clock.js';
import type { Random } from './random.js';

/** A Kitty id: a UUIDv7 string that the backend makes. Never a Channel's own id. */
export type Id = string;

/** A new UUIDv7 (RFC 9562): the clock's time in milliseconds, then random bits. */
export function newId(clock: Clock, random: Random): Id {
  const bytes = Uint8Array.from(random.bytes(16));
  let milliseconds = clock.now().getTime();
  for (let index = 5; index >= 0; index--) {
    bytes[index] = milliseconds % 256;
    milliseconds = Math.floor(milliseconds / 256);
  }
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
