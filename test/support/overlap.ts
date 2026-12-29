import { setTimeout as sleep } from 'node:timers/promises';
import { type Kysely, sql } from 'kysely';
import { DATABASE, type Database } from '../../src/database/database.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../src/groups/application/group-repository.js';
import {
  LINK_CODE_REPOSITORY,
  type LinkCodeRepository,
} from '../../src/groups/application/link-code-repository.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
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
  const firstWith = (pause: () => Promise<void>) =>
    first({
      add: (user) => users.add(user),
      save: async (user) => {
        await pause();
        await users.save(user);
      },
      findById: (id) => users.findById(id),
      lockById: (id) => users.lockById(id),
      usernamesOf: (userIds, channel) => users.usernamesOf(userIds, channel),
      channelUserIdsOf: (userIds, channel) => users.channelUserIdsOf(userIds, channel),
      addPlaceholderUntrackedMoney: (memberId, untrackedMoney) =>
        users.addPlaceholderUntrackedMoney(memberId, untrackedMoney),
      idOfChannelIdentity: (channel, channelUserId) =>
        users.idOfChannelIdentity(channel, channelUserId),
    });
  return overlapAtPause(backend, firstWith, second);
}

/**
 * The same as `overlap`, for a `first` that records, edits, or deletes a Transaction. It
 * stops before it writes anything, so `second` can't see it, unless a lock made `second` wait.
 *
 * @param first Runs a use case on this repository, which stops at each write.
 * @returns What each of them returned.
 */
export async function overlapRecording<First, Second>(
  backend: Backend,
  first: (transactions: TransactionRepository) => Promise<First>,
  second: () => Promise<Second>,
): Promise<[First, Second]> {
  const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
  const firstWith = (pause: () => Promise<void>) =>
    first({
      add: async (transaction) => {
        await pause();
        await transactions.add(transaction);
      },
      addRevision: async (transactionId, revision) => {
        await pause();
        await transactions.addRevision(transactionId, revision);
      },
      addDeletion: async (transactionId, deletion) => {
        await pause();
        await transactions.addDeletion(transactionId, deletion);
      },
      findById: (id) => transactions.findById(id),
      lockById: (id) => transactions.lockById(id),
    });
  return overlapAtPause(backend, firstWith, second);
}

/**
 * The same as `overlap`, for a `first` that makes or changes a Group. It stops before it writes
 * the Group, so `second` can't see what it did, unless a lock made `second` wait.
 *
 * @param first Runs a use case on this repository, which stops at `add` and at `save`.
 * @returns What each of them returned.
 */
export async function overlapWritingGroup<First, Second>(
  backend: Backend,
  first: (groups: GroupRepository) => Promise<First>,
  second: () => Promise<Second>,
): Promise<[First, Second]> {
  const groups = backend.get<GroupRepository>(GROUP_REPOSITORY);
  const firstWith = (pause: () => Promise<void>) =>
    first({
      add: async (group) => {
        await pause();
        await groups.add(group);
      },
      save: async (group) => {
        await pause();
        await groups.save(group);
      },
      lockById: (id) => groups.lockById(id),
      lockByInviteCode: (code) => groups.lockByInviteCode(code),
      lockByLinkCode: (code) => groups.lockByLinkCode(code),
      lockByChat: (channel, chatId) => groups.lockByChat(channel, chatId),
      findById: (id) => groups.findById(id),
      findByChat: (channel, chatId) => groups.findByChat(channel, chatId),
      listForUser: (userId) => groups.listForUser(userId),
    });
  return overlapAtPause(backend, firstWith, second);
}

/**
 * The same as `overlap`, for a `first` that issues a Link code. It stops before it adds the code
 * and cancels the older one, so `second` can't see that, unless a lock made `second` wait.
 *
 * @param first Runs a use case on this repository, which stops at `add`.
 * @returns What each of them returned.
 */
export async function overlapIssuing<First, Second>(
  backend: Backend,
  first: (linkCodes: LinkCodeRepository) => Promise<First>,
  second: () => Promise<Second>,
): Promise<[First, Second]> {
  const linkCodes = backend.get<LinkCodeRepository>(LINK_CODE_REPOSITORY);
  const firstWith = (pause: () => Promise<void>) =>
    first({
      add: async (linkCode, now) => {
        await pause();
        await linkCodes.add(linkCode, now);
      },
      find: (code) => linkCodes.find(code),
      save: (linkCode) => linkCodes.save(linkCode),
    });
  return overlapAtPause(backend, firstWith, second);
}

/**
 * Runs `first` until it calls `pause`, which holds it until `second` is done or waits.
 *
 * @returns What each of them returned.
 */
export async function overlapAtPause<First, Second>(
  backend: Backend,
  first: (pause: () => Promise<void>) => Promise<First>,
  second: () => Promise<Second>,
): Promise<[First, Second]> {
  const paused = Promise.withResolvers<undefined>();
  const goOn = Promise.withResolvers<undefined>();
  const firstDone = first(async () => {
    paused.resolve(undefined);
    await goOn.promise;
  });
  // It ends without a pause only when it fails, which this throws on.
  await Promise.race([paused.promise, firstDone]);

  // Started here and not inside the pause, where it would join the first one's unit of work.
  const secondDone = second();
  await doneOrWaiting(secondDone, backend.get<Kysely<Database>>(DATABASE));
  goOn.resolve(undefined);
  return Promise.all([firstDone, secondDone]);
}

/** Waits until the work ends, either way, or a query waits for a lock. */
export async function doneOrWaiting(
  work: Promise<unknown>,
  database: Kysely<Database>,
): Promise<void> {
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
