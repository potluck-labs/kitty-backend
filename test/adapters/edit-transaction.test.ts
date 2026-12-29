import type { Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
import type { Clock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { AccountClosed } from '../../src/shared/refusals.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { CloseAccount } from '../../src/users/application/close-account.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { type Backend, startBackend } from '../support/backend.js';
import { balancesOfBankAndCash } from '../support/balances.js';
import { editTransactionWith } from '../support/edit-transaction.js';
import { overlap, overlapAtPause, overlapRecording } from '../support/overlap.js';
import { refusalOf } from '../support/refusals.js';

const OPENED_AT = new Date('2026-11-01T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');
const LATER = new Date('2026-12-26T09:00:00.000Z');

/** Editing a Transaction with the real database adapters, logged in as `kitty_app`. */
describe('editing a Transaction against Postgres', () => {
  let now = NOW;
  const clock: Clock = { now: () => new Date(now) };
  let backend: Backend;
  let database: Kysely<Database>;
  let nextChannelUserId = 8601;
  let userId: Id;
  let bank: Id;
  let cash: Id;
  let transactionId: Id;

  beforeAll(async () => {
    backend = await startBackend({ clock });
    database = backend.get(DATABASE);
  });

  afterAll(async () => {
    await backend.stop();
  });

  /**
   * Ana, with Bank at 15000 and Cash at 0, and a Transfer of 4000 from Bank to Cash. It happened
   * before both opened, so each side has a correction (ADR 0012).
   */
  beforeEach(async () => {
    now = OPENED_AT;
    ({ userId } = await backend.get(SignUp).execute({
      channel: 'telegram' as const,
      channelUserId: String(nextChannelUserId++),
      username: undefined,
      noticeVersion: 1,
      firstName: 'Ana',
    }));
    const addAccount = backend.get(AddAccount);
    ({ id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 }));
    ({ id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 }));
    now = NOW;
    ({ id: transactionId } = await backend.get(RecordTransfer).execute({
      userId,
      amount: 4000,
      fromAccountId: bank,
      toAccountId: cash,
      note: null,
      happenedAt: new Date('2026-10-31T12:00:00.000Z'),
    }));
    now = LATER;
  });

  /** An edit of revision 1 into a Transfer of this amount from Bank to Cash, after both opened. */
  function into(amount: number) {
    return {
      userId,
      transactionId,
      revision: 1,
      channel: 'telegram' as const,
      edit: {
        kind: 'transfer' as const,
        amount,
        fromAccountId: bank,
        toAccountId: cash,
        note: 'for the market',
        happenedAt: NOW,
      },
    };
  }

  /** Every Posting of the Transaction, by revision and then by id. */
  function storedPostings() {
    return database
      .selectFrom('postings')
      .innerJoin('ledger_accounts', 'ledger_accounts.id', 'postings.ledger_account_id')
      .where('transaction_id', '=', transactionId)
      .orderBy('revision_number')
      .orderBy('postings.id')
      .select([
        'postings.id',
        'revision_number',
        'ledger_accounts.kind',
        'account_id',
        'amount',
        'is_correction',
        'is_cancelling',
      ])
      .execute();
  }

  function storedRevisions() {
    return database
      .selectFrom('transaction_revisions')
      .where('transaction_id', '=', transactionId)
      .orderBy('number')
      .selectAll()
      .execute();
  }

  it('adds a revision that cancels the one before it, and changes nothing that is stored', async () => {
    const before = { revisions: await storedRevisions(), postings: await storedPostings() };
    expect(before.postings).toHaveLength(6);

    await backend.get(EditTransaction).execute(into(500));

    const revisions = await storedRevisions();
    expect(revisions).toHaveLength(2);
    expect(revisions[0]).toEqual(before.revisions[0]);
    expect(revisions[1]).toMatchObject({
      number: 2,
      author_member_id: null,
      recorded_at: LATER,
      happened_at: NOW,
      note: 'for the market',
    });
    const postings = await storedPostings();
    expect(postings.filter(({ revision_number }) => revision_number === 1)).toEqual(
      before.postings,
    );
    const onRevision2 = postings.filter(({ revision_number }) => revision_number === 2);
    const cancelling = onRevision2.filter(({ is_cancelling }) => is_cancelling);
    expect(cancelling).toHaveLength(6);
    expect(cancelling.filter(({ is_correction }) => is_correction)).toHaveLength(4);
    const added = onRevision2
      .filter(({ is_cancelling }) => !is_cancelling)
      .toSorted((a, b) => a.amount - b.amount);
    expect(added).toMatchObject([
      { account_id: bank, amount: -500, is_correction: false },
      { account_id: cash, amount: 500, is_correction: false },
    ]);
    expect(added).toHaveLength(2);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 14500,
      cash: 500,
    });
  });

  // The rows have no promised order. So a cancelling Posting that got through would show up as the
  // Account or the amount of the Transaction only now and then.
  it('reads back only the Postings in force, with none that cancels', async () => {
    const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
    await backend.get(EditTransaction).execute(into(500));

    const read = await transactions.findById(transactionId);

    const postings = read?.revision.postings.toSorted((a, b) => a.amount - b.amount);
    expect(postings).toHaveLength(2);
    expect(postings).toMatchObject([
      { ownerId: userId, accountId: bank, amount: -500 },
      { ownerId: userId, accountId: cash, amount: 500 },
    ]);
  });

  it('leaves the Transaction as it was when a step after writing the revision fails', async () => {
    const before = { revisions: await storedRevisions(), postings: await storedPostings() };
    const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
    const failing: TransactionRepository = {
      add: (transaction) => transactions.add(transaction),
      addRevision: async (id, revision) => {
        await transactions.addRevision(id, revision);
        throw new Error('The step failed after writing its rows.');
      },
      addDeletion: (id, deletion) => transactions.addDeletion(id, deletion),
      findById: (id) => transactions.findById(id),
      lockById: (id) => transactions.lockById(id),
    };

    await expect(
      editTransactionWith(backend, { transactions: failing }).execute(into(500)),
    ).rejects.toThrow('The step failed after writing its rows.');

    expect({ revisions: await storedRevisions(), postings: await storedPostings() }).toEqual(
      before,
    );
  });

  it('lets one of two edits at once win, and the other one conflict', async () => {
    const [won, refusal] = await overlapRecording(
      backend,
      (pausing) => editTransactionWith(backend, { transactions: pausing }).execute(into(500)),
      () => refusalOf(backend.get(EditTransaction).execute(into(700))),
    );

    expect(won).toMatchObject({ revision: 2, amount: 500 });
    expect(refusal).toMatchObject({ name: 'RevisionConflict', currentRevision: 2 });
    expect(await storedRevisions()).toHaveLength(2);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 14500,
      cash: 500,
    });
  });

  // The test above also passes with the lock on the User alone, because one User sends both edits.
  it('holds the Transaction itself, so whoever locks it next sees the new revision', async () => {
    const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
    const unitOfWork = backend.get<UnitOfWork>(UNIT_OF_WORK);

    const [, next] = await overlapAtPause(
      backend,
      (pause) =>
        unitOfWork.allOrNothing(async () => {
          await transactions.lockById(transactionId);
          await pause();
          await backend.get(EditTransaction).execute(into(500));
        }),
      () => unitOfWork.allOrNothing(() => transactions.lockById(transactionId)),
    );

    expect(next?.revision.number).toBe(2);
  });

  it('is refused on an Account that is closed at the same time', async () => {
    const [closed, refusal] = await overlap(
      backend,
      (pausing) =>
        new CloseAccount(
          pausing,
          backend.get(LedgerFrontDesk),
          backend.get<UnitOfWork>(UNIT_OF_WORK),
          clock,
        ).execute({ userId, accountId: cash }),
      () => refusalOf(backend.get(EditTransaction).execute(into(500))),
    );

    expect(closed.closedAt).toEqual(LATER);
    expect(refusal).toBeInstanceOf(AccountClosed);
    expect(await storedRevisions()).toHaveLength(1);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({ bank: 15000, cash: 0 });
  });

  it("doesn't let kitty_app change or remove a Posting of an edited Transaction", async () => {
    await backend.get(EditTransaction).execute(into(500));
    const before = await storedPostings();

    const denied = /permission denied for table postings/;
    await expect(
      database
        .updateTable('postings')
        .set({ is_cancelling: false })
        .where('transaction_id', '=', transactionId)
        .execute(),
    ).rejects.toThrow(denied);
    await expect(
      database.deleteFrom('postings').where('transaction_id', '=', transactionId).execute(),
    ).rejects.toThrow(denied);

    expect(await storedPostings()).toEqual(before);
  });
});
