import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { CloseAccount } from '../../src/users/application/close-account.js';
import { ReopenAccount } from '../../src/users/application/reopen-account.js';
import { SetTimeZone } from '../../src/users/application/set-time-zone.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlap } from '../support/overlap.js';

/** Reopening an Account with the real database adapters, logged in as `kitty_app`. */
describe('reopening an Account against Postgres', () => {
  let backend: Backend;

  beforeAll(async () => {
    backend = await startBackend();
  });

  afterAll(async () => {
    await backend.stop();
  });

  it('stays open when the time zone is set at the same time', async () => {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: '9101',
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const addAccount = backend.get(AddAccount);
    await addAccount.execute({ userId, name: 'Bank', openingBalance: 0 });
    const cash = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    await backend.get(CloseAccount).execute({ userId, accountId: cash.id });

    // The time zone request loads Cash while it is Closed, and saves after the reopening starts.
    await overlap(
      backend,
      (pausing) =>
        new SetTimeZone(pausing, backend.get<UnitOfWork>(UNIT_OF_WORK)).execute({
          userId,
          timeZone: 'Europe/Lisbon',
        }),
      () => backend.get(ReopenAccount).execute({ userId, accountId: cash.id }),
    );

    const user = await backend.get<UserRepository>(USER_REPOSITORY).findById(userId);
    expect(user?.timeZone).toBe('Europe/Lisbon');
    expect(user?.accounts.find(({ id }) => id === cash.id)).toMatchObject({ closedAt: null });
  });
});
