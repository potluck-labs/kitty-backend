import type { Kysely } from 'kysely';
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
import { type Book, newBook } from '../../src/ledger/domain/book.js';
import { systemClock } from '../../src/shared/clock.js';
import { type Id, newId as newIdFrom } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import { type Backend, startBackend } from '../support/backend.js';

const NOW = new Date('2026-12-25T09:00:00.000Z');
const TODAY = '2026-12-25';

const newId = (): Id => newIdFrom(systemClock, systemRandom);

/**
 * Account balances summed in Postgres, logged in as `kitty_app`. No endpoint changes an opening
 * balance or records a Transaction yet, so the tests write those rows themselves.
 */
describe('Account balances against Postgres', () => {
  let backend: Backend;
  let database: Kysely<Database>;
  let balances: AccountBalances;
  let nextChannelUserId = 6001;

  beforeAll(async () => {
    backend = await startBackend();
    database = backend.get(DATABASE);
    balances = backend.get(ACCOUNT_BALANCES);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /** Signs up a User with one Account, whose opening has these Postings and their opposites. */
  async function openAccount(...openingAmounts: number[]) {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    const users = backend.get<UserRepository>(USER_REPOSITORY);
    const books = backend.get<BookRepository>(BOOK_REPOSITORY);
    const book = newBook({ kind: 'user', id: userId }, newId);
    const [accountId, ledgerAccountId] = [newId(), newId()];
    await backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      const user = await users.lockById(userId);
      if (user === undefined) throw new Error('The User was not signed up.');
      const bank = { id: accountId, name: 'Bank', nameKey: 'bank', openedAt: NOW, closedAt: null };
      await users.save({ ...user, accounts: [...user.accounts, bank] });
      await books.addIfMissing(book);
      await books.addOpening({
        id: newId(),
        bookId: book.id,
        accountId,
        ledgerAccountId,
        openingBalanceLedgerAccountId: book.openingBalanceLedgerAccountId,
        openedOn: TODAY,
        postings: openingAmounts.flatMap((amount) => [
          { id: newId(), ledgerAccountId, amount },
          { id: newId(), ledgerAccountId: book.openingBalanceLedgerAccountId, amount: -amount },
        ]),
      });
    });
    return { userId, accountId, ledgerAccountId, book };
  }

  /** Records an Income of this amount on the Account. */
  async function recordIncome(
    { ledgerAccountId, book }: { ledgerAccountId: Id; book: Book },
    amount: number,
  ): Promise<void> {
    const transactionId = newId();
    await database.transaction().execute(async (trx) => {
      await trx
        .insertInto('transactions')
        .values({ id: transactionId, kind: 'income', recorded_at: NOW })
        .execute();
      await trx
        .insertInto('transaction_revisions')
        .values({
          transaction_id: transactionId,
          number: 1,
          recorded_at: NOW,
          happened_at: NOW,
          happened_on: TODAY,
        })
        .execute();
      const parent = { transaction_id: transactionId, revision_number: 1 };
      await trx
        .insertInto('postings')
        .values([
          { id: newId(), ...parent, ledger_account_id: ledgerAccountId, amount },
          {
            id: newId(),
            ...parent,
            ledger_account_id: book.incomeLedgerAccountId,
            amount: -amount,
          },
        ])
        .execute();
    });
  }

  it('sum every Posting, and the opening balance only the Postings on the opening', async () => {
    // The opening balance was 150.00, and Ana changed it to 200.00.
    const bank = await openAccount(15000, -15000, 20000);
    await recordIncome(bank, 1250);

    const sums = await balances.balancesOf([bank.accountId]);

    expect(sums).toEqual(new Map([[bank.accountId, { balance: 21250, openingBalance: 20000 }]]));
  });

  it('have no opening balance for Untracked money, also once it has Postings', async () => {
    const { userId, book } = await openAccount(15000);
    const ana = await backend.get<UserRepository>(USER_REPOSITORY).findById(userId);
    const untrackedMoneyId = ana?.untrackedMoneyId ?? '';
    const ledgerAccountId = await backend
      .get<BookRepository>(BOOK_REPOSITORY)
      .addUntrackedMoneyLedgerAccountIfMissing({
        id: newId(),
        bookId: book.id,
        accountId: untrackedMoneyId,
      });

    expect(await balances.balancesOf([untrackedMoneyId])).toEqual(new Map());

    await recordIncome({ ledgerAccountId, book }, 1250);
    await recordIncome({ ledgerAccountId, book }, 300);

    const sums = await balances.balancesOf([untrackedMoneyId]);

    expect(sums).toEqual(new Map([[untrackedMoneyId, { balance: 1550, openingBalance: null }]]));
  });

  it("can't tell that an Account has Transactions that cancel out, so that is its own read", async () => {
    // The opening balance was 150.00, and Ana changed it to 200.00.
    const bank = await openAccount(15000, -15000, 20000);
    const untouched = await openAccount(15000);
    const before = await balances.balancesOf([bank.accountId]);
    expect(await balances.hasTransactions(bank.accountId)).toBe(false);

    await recordIncome(bank, 1250);
    await recordIncome(bank, -1250);

    expect(await balances.balancesOf([bank.accountId])).toEqual(before);
    expect(await balances.hasTransactions(bank.accountId)).toBe(true);
    expect(await balances.hasTransactions(untouched.accountId)).toBe(false);
  });

  it('throw when the sum is not a safe integer', async () => {
    // Each Posting is a safe integer on its own.
    const { accountId } = await openAccount(Number.MAX_SAFE_INTEGER, 1);

    await expect(balances.balancesOf([accountId])).rejects.toThrow(/safe integer/);
  });
});
