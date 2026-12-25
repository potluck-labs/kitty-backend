import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { CloseAccount } from '../../src/users/application/close-account.js';
import { SetDefaultAccount } from '../../src/users/application/set-default-account.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';
import { fixedClock } from '../support/fakes.js';
import { overlap } from '../support/overlap.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');

/** Choosing the Default Account with the real database adapters, logged in as `kitty_app`. */
describe('choosing the Default Account against Postgres', () => {
  let backend: Backend;
  let nextChannelUserId = 9101;
  let userId: Id;
  let bank: Id;
  let cash: Id;

  beforeAll(async () => {
    backend = await startBackend({ clock: fixedClock(NOW) });
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Ana, whose Default Account is Bank, and who has Cash. Both are at 0. */
  beforeEach(async () => {
    ({ userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    }));
    const addAccount = backend.get(AddAccount);
    ({ id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 0 }));
    ({ id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 }));
  });

  /** Chooses Cash, on this repository. */
  function choose(users: UserRepository) {
    return new SetDefaultAccount(
      users,
      backend.get(LedgerFrontDesk),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
    ).execute({ userId, accountId: cash });
  }

  /** Closes Cash, on this repository. */
  function close(users: UserRepository) {
    return new CloseAccount(
      users,
      backend.get(LedgerFrontDesk),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      fixedClock(NOW),
    ).execute({ userId, accountId: cash });
  }

  function users(): UserRepository {
    return backend.get(USER_REPOSITORY);
  }

  /** The error the work fails with, or undefined when it doesn't fail. */
  function errorOf(work: Promise<unknown>): Promise<unknown> {
    return work.then(
      () => undefined,
      (error: unknown) => error,
    );
  }

  async function stored() {
    const user = await users().findById(userId);
    return {
      defaultAccountId: user?.defaultAccountId,
      cashClosedAt: user?.accounts.find(({ id }) => id === cash)?.closedAt,
    };
  }

  it('writes the chosen Account as the Default Account, and changes nothing else', async () => {
    const before = await users().findById(userId);

    await choose(users());

    expect(before).toMatchObject({ defaultAccountId: bank });
    expect(await users().findById(userId)).toEqual({ ...before, defaultAccountId: cash });
  });

  it('refuses to close the Account while it is being chosen', async () => {
    const [, closing] = await overlap(backend, choose, () => errorOf(close(users())));

    expect(closing).toMatchObject({ code: 'default_account' });
    expect(await stored()).toEqual({ defaultAccountId: cash, cashClosedAt: null });
  });

  it('refuses to choose the Account while it is being closed', async () => {
    const [, choosing] = await overlap(backend, close, () => errorOf(choose(users())));

    expect(choosing).toMatchObject({ code: 'account_closed' });
    expect(await stored()).toEqual({ defaultAccountId: bank, cashClosedAt: NOW });
  });
});
