import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
import { RecordLoanOrSettlement } from '../../src/ledger/application/record-loan-or-settlement.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
import { nextRevision } from '../../src/ledger/domain/edit.js';
import type { Id } from '../../src/shared/ids.js';
import { NotFound } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { groupWithDad } from '../support/groups.js';
import { uuidv7 } from '../support/ids.js';

describe('reading a Transaction from Postgres', () => {
  let backend: Backend;
  let database: Kysely<Database>;

  beforeAll(async () => {
    backend = await startBackend();
    database = backend.get(DATABASE);
  });

  afterAll(async () => {
    await backend.stop();
  });

  async function signUp(firstName: string): Promise<Id> {
    const { userId } = await backend.get(SignUp).execute({
      channel: 'telegram',
      channelUserId: newActor(),
      username: undefined,
      noticeVersion: 1,
      firstName,
    });
    return userId;
  }

  /** Ana, Ben, and Cem in a Group, and an Expense of 900 that Ana paid and shares with Ben. */
  async function trip() {
    const [ana, ben, cem] = [await signUp('Ana'), await signUp('Ben'), await signUp('Cem')];
    const { groupId, categoryId, memberOf } = await groupWithDad(
      (token) => backend.get(token),
      [ana, { userId: ben, firstName: 'Ben' }, { userId: cem, firstName: 'Cem' }],
    );
    const expense = {
      userId: ana,
      amount: 900,
      groupId,
      categoryId,
      payerMemberId: memberOf(ana),
      accountId: undefined,
      split: { kind: 'equal' as const, member_ids: [memberOf(ana), memberOf(ben)] },
      merchant: null,
      note: null,
      happenedAt: undefined,
      channel: 'telegram' as const,
      originChatId: undefined,
    };
    return { ana, ben, cem, anaInTrip: memberOf(ana), benInTrip: memberOf(ben), expense };
  }

  const read = (userId: Id, transactionId: Id) =>
    backend.get(GetTransaction).execute({ userId, transactionId });

  /** Writes revision 2, on which Ana paid 500 for herself. No operation edits an Expense yet. */
  async function editToAnasAlone(transactionId: Id, ana: Id, anaInTrip: Id): Promise<void> {
    const ledgerAccounts = await database
      .selectFrom('ledger_accounts')
      .innerJoin('books', 'books.id', 'ledger_accounts.book_id')
      .where('books.user_id', '=', ana)
      .where('ledger_accounts.kind', 'in', ['account', 'category'])
      .select(['ledger_accounts.id', 'ledger_accounts.kind'])
      .execute();
    await database.transaction().execute(async (db) => {
      await db
        .insertInto('transaction_revisions')
        .columns([
          'transaction_id',
          'number',
          'author_member_id',
          'recorded_at',
          'happened_at',
          'happened_on',
          'category_id',
          'note',
          'split',
        ])
        .expression((from) =>
          from
            .selectFrom('transaction_revisions')
            .where('transaction_id', '=', transactionId)
            .select((select) => [
              'transaction_id',
              select.val(2).as('number'),
              'author_member_id',
              'recorded_at',
              'happened_at',
              'happened_on',
              'category_id',
              select.val('only mine').as('note'),
              select.val(JSON.stringify({ kind: 'equal', member_ids: [anaInTrip] })).as('split'),
            ]),
        )
        .execute();
      await db
        .insertInto('postings')
        .values(
          ledgerAccounts.map(({ id, kind }) => ({
            id: uuidv7(),
            transaction_id: transactionId,
            revision_number: 2,
            ledger_account_id: id,
            amount: kind === 'category' ? 500 : -500,
          })),
        )
        .execute();
    });
  }

  it('shows the current revision, and lets a Party of an older one change it', async () => {
    const { ana, ben, cem, anaInTrip, expense } = await trip();
    const { id } = await backend.get(RecordExpense).execute(expense);

    await editToAnasAlone(id, ana, anaInTrip);

    const current = {
      revision: 2,
      amount: 500,
      note: 'only mine',
      split: { kind: 'equal', member_ids: [anaInTrip] },
      shares: [{ member: { id: anaInTrip }, amount: 500 }],
    };
    expect(await read(ana, id)).toMatchObject({ ...current, canChange: true });
    expect(await read(ben, id)).toMatchObject({ ...current, canChange: true });
    expect(await read(cem, id)).toMatchObject({ ...current, canChange: false });
  });

  /**
   * Writes the revision that an edit of any kind would, with every amount times this factor. No
   * operation edits an Expense or a Settlement yet.
   */
  async function editAmounts(transactionId: Id, factor: number): Promise<void> {
    const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
    await backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      const transaction = await transactions.lockById(transactionId);
      if (transaction === undefined) throw new Error('There is no such Transaction.');
      const { authorMemberId, categoryId, merchant, split, note, postings } = transaction.revision;
      const revision = nextRevision(
        transaction,
        { authorMemberId, categoryId, merchant, split },
        { amount: 0, note, happenedAt: undefined },
        {
          postings: postings.map(({ ledgerAccountId, amount }) => ({
            ledgerAccountId,
            amount: amount * factor,
            openedAt: null,
            correctionLedgerAccountId: '',
          })),
          timeZone: 'Europe/Berlin',
          now: new Date(),
        },
        uuidv7,
      );
      await transactions.addRevision(transactionId, revision);
      // The view below can't promise this, because it takes the first Posting it finds.
      const read = await transactions.findById(transactionId);
      expect(read?.revision.postings).toHaveLength(postings.length);
    });
  }

  it('shows an Expense and a Settlement without the Postings that cancel the revision before', async () => {
    const { ana, benInTrip, anaInTrip, expense } = await trip();
    const { id: expenseId } = await backend.get(RecordExpense).execute(expense);
    const { id: settlementId } = await backend.get(RecordLoanOrSettlement).execute({
      kind: 'settlement',
      userId: ana,
      amount: 300,
      groupId: expense.groupId,
      payerMemberId: anaInTrip,
      payeeMemberId: benInTrip,
      balance: 'shared',
      accountId: undefined,
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    });

    await editAmounts(expenseId, 2);
    // Below zero, so the money goes the other way.
    await editAmounts(settlementId, -2);

    expect(await read(ana, expenseId)).toMatchObject({
      revision: 2,
      amount: 1800,
      payer: { id: anaInTrip },
      shares: [{ amount: 900 }, { amount: 900 }],
    });
    expect(await read(ana, settlementId)).toMatchObject({
      revision: 2,
      amount: 600,
      payer: { id: benInTrip },
      payee: { id: anaInTrip },
      balance: 'shared',
    });
  });

  it('shows each Member what the running unit of work recorded', async () => {
    const { ana, ben, expense } = await trip();

    const { id, seen } = await backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
      const recorded = await backend.get(RecordExpense).execute(expense);
      // Outside this unit of work, the Transaction isn't there yet.
      const row = await database
        .selectFrom('transactions')
        .where('id', '=', recorded.id)
        .select('id')
        .executeTakeFirst();
      expect(row).toBeUndefined();
      return {
        id: recorded.id,
        seen: { ana: await read(ana, recorded.id), ben: await read(ben, recorded.id) },
      };
    });

    expect(seen.ana.myAccount).toMatchObject({ isUntracked: true });
    expect(seen.ben.myAccount).toBeNull();
    expect({ ana: await read(ana, id), ben: await read(ben, id) }).toEqual(seen);
  });

  it('is not found for a User outside the Group', async () => {
    const { expense } = await trip();
    const { id } = await backend.get(RecordExpense).execute(expense);

    await expect(read(await signUp('Dan'), id)).rejects.toThrow(NotFound);
  });
});
