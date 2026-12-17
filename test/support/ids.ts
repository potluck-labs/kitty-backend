import { randomFillSync } from 'node:crypto';

/** A random UUIDv7 for test rows. The backend's own ids come with sign-up. */
export function uuidv7(): string {
  const bytes = randomFillSync(new Uint8Array(16));
  const milliseconds = Date.now();
  for (let index = 0; index < 6; index++) {
    bytes[index] = Math.floor(milliseconds / 2 ** (8 * (5 - index))) % 256;
  }
  bytes[6] = 0x70 | ((bytes[6] ?? 0) & 0x0f);
  bytes[8] = 0x80 | ((bytes[8] ?? 0) & 0x3f);
  const hex = Buffer.from(bytes).toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
