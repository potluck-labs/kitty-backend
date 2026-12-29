import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import {
  ACCOUNT_BALANCES,
  type AccountBalances,
} from '../../src/ledger/application/account-balances.js';
import {
  BOOK_REPOSITORY,
  type BookRepository,
} from '../../src/ledger/application/book-repository.js';
import {
  CATEGORY_REPOSITORY,
  type CategoryRepository,
} from '../../src/ledger/application/category-repository.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { systemClock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { SetTimeZone } from '../../src/users/application/set-time-zone.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { UpdateAccount } from '../../src/users/application/update-account.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { User } from '../../src/users/domain/user.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlap } from '../support/overlap.js';

// A minute apart, because Accounts are listed by id, and ids sort by the time they were made.
const SIGNED_UP_AT = new Date('2026-12-24T23:28:00.000Z');
const BANK_OPENED_AT = new Date('2026-12-24T23:29:00.000Z');
const CASH_OPENED_AT = new Date('2026-12-24T23:30:00.000Z');
// It is already 25 December in Berlin then, where every new User's days start and end.
const OPENED_ON = '2026-12-25';
const FOUR_DAYS_LATER = new Date('2026-12-28T12:00:00.000Z');

/** Changing an Account with the real database adapters, logged in as `kitty_app`. */
describe('changing an Account against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;
  let unitOfWork: UnitOfWork;
  let now = SIGNED_UP_AT;
  let nextChannelUserId = 9001;

  beforeAll(async () => {
    backend = await startBackend({ clock: { now: () => new Date(now) } });
    users = backend.get(USER_REPOSITORY);
    unitOfWork = backend.get(UNIT_OF_WORK);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Signs up Ana with Bank at 15000 and Cash at 0, and leaves the clock four days later. */
  async function signUpWithAccounts() {
    now = SIGNED_UP_AT;
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const addAccount = backend.get(AddAccount);
    now = BANK_OPENED_AT;
    const bank = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    now = CASH_OPENED_AT;
    const cash = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    now = FOUR_DAYS_LATER;
    return { userId, bank, cash };
  }

  async function load(userId: Id): Promise<User> {
    const user = await users.findById(userId);
    if (user === undefined) throw new Error('The User was not signed up.');
    return user;
  }

  /** The Postings on an Account's opening, with their Ledger account's kind. */
  function openingPostings(accountId: Id) {
    return (
      backend
        .get<Kysely<Database>>(DATABASE)
        .selectFrom('postings')
        .innerJoin('account_openings', 'account_openings.id', 'postings.account_opening_id')
        .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
        .where('account_openings.account_id', '=', accountId)
        .select(['ledger_accounts.kind', 'postings.amount'])
        // As text, because `pg` reads a `date` as local midnight, which can be another day in UTC.
        .select(sql<string>`account_openings.opened_on::text`.as('openedOn'))
        .execute()
    );
  }

  /** The Postings that put this amount on an Account and its opposite on the other side. */
  function bothSides(amount: number) {
    return [
      { kind: 'account', amount, openedOn: OPENED_ON },
      { kind: 'opening_balance', amount: 0 - amount, openedOn: OPENED_ON },
    ];
  }

  /** Expects exactly these Postings on an Account's opening, in any order. */
  async function expectOpeningPostings(accountId: Id, expected: readonly object[]) {
    const postings = await openingPostings(accountId);
    expect(postings).toHaveLength(expected.length);
    expect(postings).toEqual(expect.arrayContaining([...expected]));
  }

  it('Ana renames Cash and changes its opening balance twice', async () => {
    const { userId, bank, cash } = await signUpWithAccounts();
    const updateAccount = backend.get(UpdateAccount);
    const accountId = cash.id;

    const renamed = await updateAccount.execute({ userId, accountId, name: 'Wallet' });
    const first = await updateAccount.execute({ userId, accountId, openingBalance: 4000 });
    const second = await updateAccount.execute({ userId, accountId, openingBalance: -250 });
    await updateAccount.execute({ userId, accountId, openingBalance: -250 });

    const wallet = { ...cash, name: 'Wallet' };
    expect(renamed).toEqual(wallet);
    expect(first).toEqual({ ...wallet, balance: 4000, openingBalance: 4000 });
    expect(second).toEqual({ ...wallet, balance: -250, openingBalance: -250 });
    expect((await load(userId)).accounts).toMatchObject([
      { name: 'Untracked' },
      { id: bank.id, name: 'Bank' },
      { id: cash.id, name: 'Wallet', nameKey: 'wallet', openedAt: CASH_OPENED_AT },
    ]);
    await expectOpeningPostings(cash.id, [
      ...bothSides(0),
      ...[...bothSides(0), ...bothSides(4000)],
      ...[...bothSides(-4000), ...bothSides(-250)],
    ]);
    await expectOpeningPostings(bank.id, bothSides(15000));
  });

  it('keeps the old name when changing the opening balance fails', async () => {
    const { userId, cash } = await signUpWithAccounts();
    const books = backend.get<BookRepository>(BOOK_REPOSITORY);
    const failingBooks: BookRepository = {
      addIfMissing: (book) => books.addIfMissing(book),
      addOpening: (opening) => books.addOpening(opening),
      openingOf: (accountId) => books.openingOf(accountId),
      addPostings: async (openingId, postings) => {
        await books.addPostings(openingId, postings);
        throw new Error('The step failed after writing its rows.');
      },
      ledgerAccountOf: (accountId) => books.ledgerAccountOf(accountId),
      addUntrackedMoneyLedgerAccountIfMissing: (added) =>
        books.addUntrackedMoneyLedgerAccountIfMissing(added),
      addCategoryTotalLedgerAccountIfMissing: (added) =>
        books.addCategoryTotalLedgerAccountIfMissing(added),
      addBalanceLedgerAccountIfMissing: (added) => books.addBalanceLedgerAccountIfMissing(added),
    };
    const ledger = new LedgerFrontDesk(
      backend.get<CategoryRepository>(CATEGORY_REPOSITORY),
      failingBooks,
      backend.get<AccountBalances>(ACCOUNT_BALANCES),
      systemClock,
      systemRandom,
    );

    const updating = new UpdateAccount(users, ledger, unitOfWork).execute({
      userId,
      accountId: cash.id,
      name: 'Wallet',
      openingBalance: 4000,
    });

    await expect(updating).rejects.toThrow('The step failed after writing its rows.');
    expect((await load(userId)).accounts).toMatchObject([
      { name: 'Untracked' },
      { name: 'Bank' },
      { name: 'Cash', nameKey: 'cash' },
    ]);
    await expectOpeningPostings(cash.id, bothSides(0));
  });

  describe('when another request from the same User arrives at the same time', () => {
    it('keeps the new name and the time zone that was set', async () => {
      const { userId, cash } = await signUpWithAccounts();

      await overlap(
        backend,
        (pausing) =>
          new SetTimeZone(pausing, unitOfWork).execute({ userId, timeZone: 'Europe/Lisbon' }),
        () => backend.get(UpdateAccount).execute({ userId, accountId: cash.id, name: 'Wallet' }),
      );

      const { accounts, timeZone } = await load(userId);
      expect(accounts).toMatchObject([{ name: 'Untracked' }, { name: 'Bank' }, { name: 'Wallet' }]);
      expect(timeZone).toBe('Europe/Lisbon');
    });

    it('cancels the opening balance that the other request set', async () => {
      const { userId, cash } = await signUpWithAccounts();
      const accountId = cash.id;

      const [first, second] = await overlap(
        backend,
        (pausing) =>
          new UpdateAccount(pausing, backend.get(LedgerFrontDesk), unitOfWork).execute({
            userId,
            accountId,
            openingBalance: 4000,
          }),
        () => backend.get(UpdateAccount).execute({ userId, accountId, openingBalance: 7000 }),
      );

      expect([first.openingBalance, second.openingBalance]).toEqual([4000, 7000]);
      await expectOpeningPostings(accountId, [
        ...bothSides(0),
        ...[...bothSides(0), ...bothSides(4000)],
        ...[...bothSides(-4000), ...bothSides(7000)],
      ]);
    });
  });
});
