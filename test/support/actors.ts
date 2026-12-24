import type { INestApplication } from '@nestjs/common';
import { SignUp } from '../../src/users/application/sign-up.js';
import { TEST_CHANNEL_API_KEY } from './channel-api-key.js';

let nextActor = 5_000_001;

/** An actor no other test in the file uses, so the tests don't depend on each other. */
export function newActor(): string {
  return String(nextActor++);
}

/** The headers of a request from this actor, with an `Idempotency-Key` when it is given. */
export function headersFor(actor: string, idempotencyKey?: string): Record<string, string> {
  return {
    Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
    'Kitty-Actor': actor,
    'Kitty-Actor-Username': `user${actor}`,
    ...(idempotencyKey === undefined ? {} : { 'Idempotency-Key': idempotencyKey }),
  };
}

/**
 * Signs up a new actor who accepted notice version 1, the current one. Not over HTTP, because an
 * operation's test file may only call its own operation.
 */
export async function signedUpActor(app: INestApplication) {
  const actor = newActor();
  const signedUp = await app.get(SignUp, { strict: false }).execute({
    channel: 'telegram',
    channelUserId: actor,
    username: `user${actor}`,
    noticeVersion: 1,
    firstName: 'Ana',
  });
  return { actor, ...signedUp };
}
