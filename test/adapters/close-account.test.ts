import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { CloseAccount } from '../../src/users/application/close-account.js';
import { SetTimeZone } from '../../src/users/application/set-time-zone.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';
import { fixedClock } from '../support/fakes.js';
import { overlap } from '../support/overlap.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');
const EARLIER = new Date('2026-12-25T08:59:59.000Z');

/** Closing an Account with the real database adapters, logged in as `kitty_app`. */
describe('closing an Account against Postgres', () => {
  let backend: Backend;
  let nextChannelUserId = 8101;
  let userId: Id;
  let cash: Id;

  beforeAll(async () => {
    backend = await startBackend({ clock: fixedClock(NOW) });
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Ana, whose Default Account is Bank, and who has Cash at 0. */
  beforeEach(async () => {
    ({ userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    }));
    const addAccount = backend.get(AddAccount);
    await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    ({ id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 }));
  });

  function close() {
    return backend.get(CloseAccount).execute({ userId, accountId: cash });
  }

  async function stored() {
    const user = await backend.get<UserRepository>(USER_REPOSITORY).findById(userId);
    return {
      timeZone: user?.timeZone,
      cashClosedAt: user?.accounts.find(({ id }) => id === cash)?.closedAt,
    };
  }

  it('keeps the first closing time when it is closed twice at the same time', async () => {
    const [first, second] = await overlap(
      backend,
      (pausing) =>
        new CloseAccount(
          pausing,
          backend.get(LedgerFrontDesk),
          backend.get<UnitOfWork>(UNIT_OF_WORK),
          fixedClock(EARLIER),
        ).execute({ userId, accountId: cash }),
      close,
    );

    expect(first.closedAt).toEqual(EARLIER);
    expect(second.closedAt).toEqual(EARLIER);
    expect((await stored()).cashClosedAt).toEqual(EARLIER);
  });

  it('stays closed when the time zone is set at the same time', async () => {
    await overlap(
      backend,
      (pausing) =>
        new SetTimeZone(pausing, backend.get<UnitOfWork>(UNIT_OF_WORK)).execute({
          userId,
          timeZone: 'Europe/Lisbon',
        }),
      close,
    );

    expect(await stored()).toEqual({ timeZone: 'Europe/Lisbon', cashClosedAt: NOW });
  });
});
