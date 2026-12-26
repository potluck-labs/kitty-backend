import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { type Id, newId } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { Account, User } from '../../src/users/domain/user.js';
import { type Backend, startBackend } from '../support/backend.js';
import { fixedClock } from '../support/fakes.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');
const LATER = new Date('2026-12-26T09:00:00.000Z');

/** Saving changed Accounts of a User with the real database adapter, logged in as `kitty_app`. */
describe('saving changed Accounts against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;
  let nextChannelUserId = 1001;

  beforeAll(async () => {
    backend = await startBackend({ clock: fixedClock(NOW) });
    users = backend.get(USER_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Ana, whose Default Account is Bank, and who has Cash. */
  async function anaWithCash() {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const add = (name: string) =>
      backend.get(AddAccount).execute({ userId, name, openingBalance: 0 });
    await add('Bank');
    const cash = await add('Cash');
    return { userId, cash: cash.id, before: existing(await users.findById(userId)) };
  }

  /** Changes a User as a use case does, and saves them. */
  function changeUser(userId: Id, to: (user: User) => Partial<User>): Promise<void> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      const user = existing(await users.lockById(userId));
      await users.save({ ...user, ...to(user) });
    });
  }

  /** Changes one Account of a User. */
  function change(userId: Id, accountId: Id, to: Partial<Account>): Promise<void> {
    return changeUser(userId, ({ accounts }) => ({
      accounts: accounts.map((account) =>
        account.id === accountId ? { ...account, ...to } : account,
      ),
    }));
  }

  function existing(user: User | undefined): User {
    if (user === undefined) throw new Error('The User was not signed up.');
    return user;
  }

  it('writes a new name and closing time, and nothing else', async () => {
    const { userId, cash, before } = await anaWithCash();

    const changed = { name: 'Old wallet', nameKey: 'oldwallet', closedAt: LATER };
    await change(userId, cash, { ...changed, openedAt: LATER });

    expect(await users.findById(userId)).toEqual({
      ...before,
      accounts: before.accounts.map((account) =>
        account.id === cash ? { id: cash, ...changed, openedAt: NOW } : account,
      ),
    });

    await change(userId, cash, { closedAt: null });

    const { accounts } = existing(await users.findById(userId));
    expect(accounts.find(({ id }) => id === cash)?.closedAt).toBeNull();
  });

  it('marks a deleted Account in its row, and gives its name to a new one in the same save', async () => {
    const { userId, cash, before } = await anaWithCash();
    const others = before.accounts.filter(({ id }) => id !== cash);
    const newCash = {
      id: newId(fixedClock(LATER), systemRandom),
      name: 'Cash',
      nameKey: 'cash',
      openedAt: NOW,
      closedAt: null,
    };

    await changeUser(userId, () => ({
      accounts: [...others, newCash],
      newlyDeletedAccounts: [{ id: cash, deletedAt: LATER }],
    }));

    expect(await users.findById(userId)).toEqual({ ...before, accounts: [...others, newCash] });
    const deleted = await backend
      .get<Kysely<Database>>(DATABASE)
      .selectFrom('accounts')
      .select(['id', 'name', 'deleted_at'])
      .where('user_id', '=', userId)
      .where('deleted_at', 'is not', null)
      .execute();
    expect(deleted).toEqual([{ id: cash, name: 'Cash', deleted_at: LATER }]);
  });

  // A User from a stale load can miss an Account that was added since.
  it('keeps an Account that is missing from the User but not marked as deleted', async () => {
    const { userId, cash, before } = await anaWithCash();

    await changeUser(userId, ({ accounts }) => ({
      accounts: accounts.filter(({ id }) => id !== cash),
    }));

    expect(await users.findById(userId)).toEqual(before);
  });
});
