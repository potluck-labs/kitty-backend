/** The current time. Rules receive it from outside, so tests can fix it (ADR 0007). */
export interface Clock {
  now(): Date;
}

export const CLOCK = Symbol('Clock');

export const systemClock: Clock = { now: () => new Date() };
