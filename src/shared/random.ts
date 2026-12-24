import { randomFillSync } from 'node:crypto';

/** Random values. Rules receive them from outside, so tests can fix them (ADR 0007). */
export interface Random {
  bytes(length: number): Uint8Array;
}

export const RANDOM = Symbol('Random');

export const systemRandom: Random = {
  bytes: (length) => randomFillSync(new Uint8Array(length)),
};
