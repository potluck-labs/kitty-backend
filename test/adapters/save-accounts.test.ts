import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../src/shared/ids.js';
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

  beforeAll(async () => {
    backend = await startBackend({ clock: fixedClock(NOW) });
    users = backend.get(USER_REPOSITORY);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Changes one Account of a User as a use case does, and saves the User. */
  function change(userId: Id, accountId: Id, to: Partial<Account>): Promise<void> {
    return backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      const user = existing(await users.lockById(userId));
      const accounts = user.accounts.map((account) =>
        account.id === accountId ? { ...account, ...to } : account,
      );
      await users.save({ ...user, accounts });
    });
  }

  function existing(user: User | undefined): User {
    if (user === undefined) throw new Error('The User was not signed up.');
    return user;
  }

  it('writes a new name and closing time, and nothing else', async () => {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: '1001',
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const add = (name: string) =>
      backend.get(AddAccount).execute({ userId, name, openingBalance: 0 });
    await add('Bank');
    const cash = await add('Cash');
    const before = existing(await users.findById(userId));

    const changed = { name: 'Old wallet', nameKey: 'oldwallet', closedAt: LATER };
    await change(userId, cash.id, { ...changed, openedAt: LATER });

    expect(await users.findById(userId)).toEqual({
      ...before,
      accounts: before.accounts.map((account) =>
        account.id === cash.id ? { id: cash.id, ...changed, openedAt: NOW } : account,
      ),
    });

    await change(userId, cash.id, { closedAt: null });

    const { accounts } = existing(await users.findById(userId));
    expect(accounts.find(({ id }) => id === cash.id)?.closedAt).toBeNull();
  });
});
