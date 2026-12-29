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
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { User } from '../../src/users/domain/user.js';
import { type Backend, startBackend } from '../support/backend.js';
import { overlap } from '../support/overlap.js';

const SIGNED_UP_AT = new Date('2026-12-24T23:29:00.000Z');
// Already 25 December in Berlin, where every new User's days start and end.
const NOW = new Date('2026-12-24T23:30:00.000Z');
const ONE_MINUTE_LATER = new Date('2026-12-24T23:31:00.000Z');
const TWO_MINUTES_LATER = new Date('2026-12-24T23:32:00.000Z');

/** Adding an Account with the real database adapters, logged in as `kitty_app`. */
describe('adding an Account against Postgres', () => {
  let backend: Backend;
  let users: UserRepository;
  let database: Kysely<Database>;
  let now = NOW;
  let nextChannelUserId = 8001;

  beforeAll(async () => {
    backend = await startBackend({ clock: { now: () => new Date(now) } });
    users = backend.get(USER_REPOSITORY);
    database = backend.get(DATABASE);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Signs up a User one minute before `NOW`, and leaves the clock at `NOW`. */
  async function signUp(): Promise<Id> {
    now = SIGNED_UP_AT;
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    now = NOW;
    return userId;
  }

  function add(userId: Id, name: string, openingBalance = 0) {
    return backend.get(AddAccount).execute({ userId, name, openingBalance });
  }

  async function load(userId: Id): Promise<User> {
    const user = await users.findById(userId);
    if (user === undefined) throw new Error('The User was not signed up.');
    return user;
  }

  /** The kinds of the Ledger accounts in all of this User's Books. */
  async function ledgerAccountKinds(userId: Id): Promise<string[]> {
    const rows = await database
      .selectFrom('ledger_accounts')
      .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
      .where('books.user_id', '=', userId)
      .select('ledger_accounts.kind')
      .orderBy('ledger_accounts.kind')
      .execute();
    return rows.map(({ kind }) => kind);
  }

  /** The Postings on the openings of this User's Accounts, with their Ledger account's kind. */
  function openingPostings(userId: Id) {
    return (
      database
        .selectFrom('postings')
        .innerJoin('account_openings', 'account_openings.id', 'postings.account_opening_id')
        .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
        .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
        .where('books.user_id', '=', userId)
        .select([
          'account_openings.account_id as openedAccount',
          'ledger_accounts.kind',
          'ledger_accounts.account_id as onAccount',
          'postings.amount',
        ])
        // As text, because `pg` reads a `date` as local midnight, which can be another day in UTC.
        .select(sql<string>`account_openings.opened_on::text`.as('openedOn'))
        .orderBy('postings.id')
        .execute()
    );
  }

  it('Ana adds her bank account and her credit card', async () => {
    const ana = await signUp();

    const bank = await add(ana, 'Bank', 15000);
    now = ONE_MINUTE_LATER;
    const card = await add(ana, 'Credit card', -32000);
    now = TWO_MINUTES_LATER;
    const cash = await add(ana, 'Cash');

    expect(bank).toEqual({
      id: bank.id,
      name: 'Bank',
      balance: 15000,
      openingBalance: 15000,
      isDefault: true,
      isUntracked: false,
      closedAt: null,
    });
    expect(card).toMatchObject({ balance: -32000, openingBalance: -32000, isDefault: false });
    expect(cash).toMatchObject({ balance: 0, openingBalance: 0, isDefault: false });
    const { accounts, defaultAccountId } = await load(ana);
    expect(defaultAccountId).toBe(bank.id);
    expect(accounts).toMatchObject([
      { name: 'Untracked', openedAt: null },
      { id: bank.id, name: 'Bank', nameKey: 'bank', openedAt: NOW, closedAt: null },
      {
        id: card.id,
        name: 'Credit card',
        nameKey: 'creditcard',
        openedAt: ONE_MINUTE_LATER,
        closedAt: null,
      },
      { id: cash.id, name: 'Cash', nameKey: 'cash', openedAt: TWO_MINUTES_LATER, closedAt: null },
    ]);
    const openedOn = '2026-12-25';
    const [onBank, onCard, onCash] = [bank, card, cash].map(({ id }) => ({
      openedAccount: id,
      openedOn,
    }));
    const [account, opposite] = [{ kind: 'account' }, { kind: 'opening_balance', onAccount: null }];
    const postings = await openingPostings(ana);
    expect(postings).toHaveLength(6);
    expect(postings).toEqual(
      expect.arrayContaining([
        { ...onBank, ...account, onAccount: bank.id, amount: 15000 },
        { ...onBank, ...opposite, amount: -15000 },
        { ...onCard, ...account, onAccount: card.id, amount: -32000 },
        { ...onCard, ...opposite, amount: 32000 },
        { ...onCash, ...account, onAccount: cash.id, amount: 0 },
        { ...onCash, ...opposite, amount: 0 },
      ]),
    );
  });

  it('leaves no Account when writing its Postings fails', async () => {
    const ana = await signUp();
    const books = backend.get<BookRepository>(BOOK_REPOSITORY);
    const failingBooks: BookRepository = {
      addIfMissing: (book) => books.addIfMissing(book),
      addOpening: async (opening) => {
        await books.addOpening(opening);
        throw new Error('The step failed after writing its rows.');
      },
      openingOf: (accountId) => books.openingOf(accountId),
      addPostings: (openingId, postings) => books.addPostings(openingId, postings),
      ledgerAccountOf: (accountId) => books.ledgerAccountOf(accountId),
      addUntrackedMoneyLedgerAccountIfMissing: (added) =>
        books.addUntrackedMoneyLedgerAccountIfMissing(added),
      addCategoryTotalLedgerAccountIfMissing: (added) =>
        books.addCategoryTotalLedgerAccountIfMissing(added),
      addBalanceLedgerAccountIfMissing: (added) => books.addBalanceLedgerAccountIfMissing(added),
    };
    const addAccount = new AddAccount(
      users,
      new LedgerFrontDesk(
        backend.get<CategoryRepository>(CATEGORY_REPOSITORY),
        failingBooks,
        backend.get<AccountBalances>(ACCOUNT_BALANCES),
        systemClock,
        systemRandom,
      ),
      backend.get<UnitOfWork>(UNIT_OF_WORK),
      systemClock,
      systemRandom,
    );

    const adding = addAccount.execute({ userId: ana, name: 'Bank', openingBalance: 15000 });

    await expect(adding).rejects.toThrow('The step failed after writing its rows.');
    const { accounts, defaultAccountId } = await load(ana);
    expect(accounts).toMatchObject([{ name: 'Untracked' }]);
    expect(defaultAccountId).toBeNull();
    expect(await ledgerAccountKinds(ana)).toEqual([]);
    expect(await openingPostings(ana)).toEqual([]);
  });

  describe('when requests from one User arrive at the same time', () => {
    /** Adds Accounts with these names at once, and returns the added ones and the refusals. */
    async function addAtOnce(userId: Id, names: readonly string[]) {
      const results = await Promise.allSettled(names.map((name) => add(userId, name, 100)));
      return {
        added: results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : [])),
        refusals: results.flatMap((result) =>
          result.status === 'rejected' ? [result.reason as unknown] : [],
        ),
      };
    }

    it('makes only one of them the Default Account, in one Book', async () => {
      const ana = await signUp();

      const { added, refusals } = await addAtOnce(ana, ['Bank', 'Cash', 'Savings', 'Card']);

      expect(refusals).toEqual([]);
      const defaults = added.filter(({ isDefault }) => isDefault);
      expect(defaults).toHaveLength(1);
      expect((await load(ana)).defaultAccountId).toBe(defaults[0]?.id);
      expect(await ledgerAccountKinds(ana)).toEqual([
        ...['account', 'account', 'account', 'account'],
        ...['correction', 'income', 'opening_balance'],
      ]);
    });

    it('takes a name once and refuses the others with name_taken', async () => {
      const ana = await signUp();

      const { added, refusals } = await addAtOnce(ana, ['Bank', 'bank', 'B-ank']);

      expect(added).toHaveLength(1);
      expect(refusals).toMatchObject([{ code: 'name_taken' }, { code: 'name_taken' }]);
      expect((await load(ana)).accounts).toHaveLength(2);
    });

    it('stops at 20 Accounts', async () => {
      const ana = await signUp();
      for (let number = 1; number <= 18; number++) await add(ana, `Account ${number}`);

      const { added, refusals } = await addAtOnce(ana, ['Bank', 'Cash', 'Savings', 'Card']);

      expect(added).toHaveLength(2);
      expect(refusals).toMatchObject([{ code: 'limit_reached' }, { code: 'limit_reached' }]);
      // Untracked money is one more.
      expect((await load(ana)).accounts).toHaveLength(21);
    });
  });

  it('keeps the new Account and Default Account when the time zone is set at the same time', async () => {
    const ana = await signUp();

    const [, bank] = await overlap(
      backend,
      (pausing) =>
        new SetTimeZone(pausing, backend.get<UnitOfWork>(UNIT_OF_WORK)).execute({
          userId: ana,
          timeZone: 'Europe/Lisbon',
        }),
      () => add(ana, 'Bank'),
    );

    const { accounts, defaultAccountId, timeZone } = await load(ana);
    expect(defaultAccountId).toBe(bank.id);
    expect(accounts).toMatchObject([{ name: 'Untracked' }, { name: 'Bank' }]);
    expect(timeZone).toBe('Europe/Lisbon');
  });
});
