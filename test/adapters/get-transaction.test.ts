import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
import { RecordLoanOrSettlement } from '../../src/ledger/application/record-loan-or-settlement.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
import { nextRevision } from '../../src/ledger/domain/edit.js';
import type { ExpenseFields } from '../../src/ledger/domain/expense.js';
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

  /** The sender of this Expense edits its first revision, with these fields in place of its own. */
  function editExpense(
    transactionId: Id,
    { userId, ...expense }: Awaited<ReturnType<typeof trip>>['expense'],
    fields: Partial<ExpenseFields>,
  ) {
    const edit = { kind: 'expense' as const, ...expense, ...fields };
    return backend.get(EditTransaction).execute({ userId, transactionId, revision: 1, edit });
  }

  it('shows the current revision, and lets a Party of an older one change it', async () => {
    const { ana, ben, cem, anaInTrip, expense } = await trip();
    const { id } = await backend.get(RecordExpense).execute(expense);

    await editExpense(id, expense, {
      amount: 500,
      note: 'only mine',
      split: { kind: 'equal', member_ids: [anaInTrip] },
    });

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
   * Writes the revision that an edit of a Settlement would, with every amount times this factor. No
   * operation edits one yet.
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

    await editExpense(expenseId, expense, { amount: 1800 });
    // Below zero, so the money goes the other way.
    await editAmounts(settlementId, -2);

    // The views below can't promise this, because each takes the first Posting it finds.
    const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
    const inForce = async (id: Id) => (await transactions.findById(id))?.revision.postings;
    // The Payer's Account, two Shares, and the balance between the two in each Book.
    expect(await inForce(expenseId)).toHaveLength(5);
    // The Account of each, and the balance between the two in each Book.
    expect(await inForce(settlementId)).toHaveLength(4);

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
