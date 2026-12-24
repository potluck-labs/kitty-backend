import { setTimeout as sleep } from 'node:timers/promises';
import { type Kysely, sql } from 'kysely';
import { DATABASE, type Database } from '../../src/database/database.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { Backend } from './backend.js';

/**
 * Runs two use cases at the same time, against Postgres. `first` loads its User and stops before
 * it saves them. Then `second` runs until it is done or waits for a lock, and only then does
 * `first` go on. So whatever `first` saves is stale, unless a lock made `second` wait.
 *
 * @param first Runs a use case on this repository, which stops at `save`.
 * @returns What each of them returned.
 */
export async function overlap<First, Second>(
  backend: Backend,
  first: (users: UserRepository) => Promise<First>,
  second: () => Promise<Second>,
): Promise<[First, Second]> {
  const users = backend.get<UserRepository>(USER_REPOSITORY);
  const beforeSave = Promise.withResolvers<undefined>();
  const goOn = Promise.withResolvers<undefined>();
  const firstDone = first({
    add: (user) => users.add(user),
    save: async (user) => {
      beforeSave.resolve(undefined);
      await goOn.promise;
      await users.save(user);
    },
    findById: (id) => users.findById(id),
    lockById: (id) => users.lockById(id),
    usernamesOf: (userIds, channel) => users.usernamesOf(userIds, channel),
    idOfChannelIdentity: (channel, channelUserId) =>
      users.idOfChannelIdentity(channel, channelUserId),
  });
  // It ends without a save only when it fails, which this throws on.
  await Promise.race([beforeSave.promise, firstDone]);

  // Started here and not inside `save`, where it would join the first one's unit of work.
  const secondDone = second();
  await doneOrWaiting(secondDone, backend.get<Kysely<Database>>(DATABASE));
  goOn.resolve(undefined);
  return Promise.all([firstDone, secondDone]);
}

/** Waits until the work ends, either way, or a query waits for a lock. */
async function doneOrWaiting(work: Promise<unknown>, database: Kysely<Database>): Promise<void> {
  const state = { done: false };
  void Promise.allSettled([work]).then(() => (state.done = true));
  while (!state.done) {
    const { rows } = await sql<{ waiting: boolean }>`
      select exists (select from pg_locks where not granted) as waiting
    `.execute(database);
    if (rows[0]?.waiting === true) return;
    await sleep(5);
  }
}
