import type { Kysely } from 'kysely';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { GroupsFrontDesk } from '../../src/groups/application/front-desk.js';
import { DeleteTransaction } from '../../src/ledger/application/delete-transaction.js';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import { NotifyParties } from '../../src/ledger/application/notify-parties.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import {
  TRANSACTION_REPOSITORY,
  type TransactionRepository,
} from '../../src/ledger/application/transaction-repository.js';
import type { Clock } from '../../src/shared/clock.js';
import type { Id } from '../../src/shared/ids.js';
import { systemRandom } from '../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { UsersFrontDesk } from '../../src/users/application/front-desk.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { balancesOfBankAndCash } from '../support/balances.js';
import { editTransactionWith } from '../support/edit-transaction.js';
import { groupWithDad } from '../support/groups.js';
import { notificationTypesTo } from '../support/notifications.js';
import { overlapAtPause, overlapRecording } from '../support/overlap.js';
import { refusalOf } from '../support/refusals.js';

const OPENED_AT = new Date('2026-11-01T09:00:00.000Z');
const NOW = new Date('2026-12-25T09:00:00.000Z');
const LATER = new Date('2026-12-26T09:00:00.000Z');

/** Deleting a Transaction with the real database adapters, logged in as `kitty_app`. */
describe('deleting a Transaction against Postgres', () => {
  let now = NOW;
  const clock: Clock = { now: () => new Date(now) };
  let backend: Backend;
  let database: Kysely<Database>;
  let ana: Id;
  let ben: Id;
  let anaInTrip: Id;
  let benInTrip: Id;
  let groupId: Id;
  let categoryId: Id;
  let bank: Id;
  let cash: Id;
  /** Ana moved 4000 from Bank to Cash, before both opened, so each side has a correction. */
  let transfer: Id;
  /** Ana paid 900 from Bank, and shares it with Ben. */
  let expense: Id;

  beforeAll(async () => {
    backend = await startBackend({ clock });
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

  beforeEach(async () => {
    now = OPENED_AT;
    [ana, ben] = [await signUp('Ana'), await signUp('Ben')];
    const addAccount = backend.get(AddAccount);
    const account = { userId: ana, openingBalance: 5000 };
    ({ id: bank } = await addAccount.execute({ ...account, name: 'Bank' }));
    ({ id: cash } = await addAccount.execute({ ...account, name: 'Cash' }));
    const trip = await groupWithDad(
      (token) => backend.get(token),
      [ana, { userId: ben, firstName: 'Ben' }],
    );
    ({ groupId, categoryId } = trip);
    [anaInTrip, benInTrip] = [trip.memberOf(ana), trip.memberOf(ben)];
    now = NOW;
    ({ id: transfer } = await backend.get(RecordTransfer).execute({
      userId: ana,
      amount: 4000,
      fromAccountId: bank,
      toAccountId: cash,
      note: null,
      happenedAt: new Date('2026-10-31T12:00:00.000Z'),
    }));
    ({ id: expense } = await backend.get(RecordExpense).execute({
      userId: ana,
      amount: 900,
      groupId,
      categoryId,
      payerMemberId: anaInTrip,
      accountId: undefined,
      split: { kind: 'equal', member_ids: [anaInTrip, benInTrip] },
      merchant: null,
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    }));
    now = LATER;
  });

  /** This User's delete of a Transaction at revision 1. */
  const by = (userId: Id, transactionId: Id) =>
    ({ userId, transactionId, revision: 1, channel: 'telegram' }) as const;

  /** The backend's `DeleteTransaction` with these parts of its own. */
  function deleteTransactionWith({
    transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY),
    unitOfWork = backend.get<UnitOfWork>(UNIT_OF_WORK),
  }: {
    transactions?: TransactionRepository;
    unitOfWork?: UnitOfWork;
  }): DeleteTransaction {
    return new DeleteTransaction(
      backend.get(UsersFrontDesk),
      backend.get(GroupsFrontDesk),
      transactions,
      backend.get(NotifyParties),
      unitOfWork,
      clock,
      systemRandom,
    );
  }

  /** Ana edits the Transfer, at revision 1, to 500 from Bank to Cash, after both opened. */
  function editTransfer() {
    return backend.get(EditTransaction).execute({
      userId: ana,
      transactionId: transfer,
      revision: 1,
      channel: 'telegram',
      edit: {
        kind: 'transfer',
        amount: 500,
        fromAccountId: bank,
        toAccountId: cash,
        note: null,
        happenedAt: NOW,
      },
    });
  }

  /** Ben edits the Expense, at revision 1, to 500 for himself alone, which Ana still paid. */
  function editExpense(transactions?: TransactionRepository) {
    return editTransactionWith(backend, transactions === undefined ? {} : { transactions }).execute(
      {
        userId: ben,
        transactionId: expense,
        revision: 1,
        channel: 'telegram',
        edit: {
          kind: 'expense',
          amount: 500,
          groupId,
          categoryId,
          payerMemberId: anaInTrip,
          accountId: undefined,
          split: { kind: 'equal', member_ids: [benInTrip] },
          merchant: null,
          note: null,
          happenedAt: undefined,
        },
      },
    );
  }

  /** What is stored about a Transaction, with its Postings by revision and then by id. */
  async function stored(transactionId: Id) {
    return {
      transaction: await database
        .selectFrom('transactions')
        .where('id', '=', transactionId)
        .selectAll()
        .executeTakeFirstOrThrow(),
      revisions: await database
        .selectFrom('transaction_revisions')
        .where('transaction_id', '=', transactionId)
        .orderBy('number')
        .selectAll()
        .execute(),
      postings: await database
        .selectFrom('postings')
        .where('transaction_id', '=', transactionId)
        .orderBy('revision_number')
        .orderBy('id')
        .selectAll()
        .execute(),
    };
  }

  it('adds a revision that cancels the last one, and changes only deleted_at', async () => {
    const before = await stored(expense);

    await backend.get(DeleteTransaction).execute(by(ben, expense));

    const after = await stored(expense);
    expect(after.transaction).toEqual({ ...before.transaction, deleted_at: LATER });
    const [first] = before.revisions;
    expect(after.revisions).toEqual([
      first,
      { ...first, number: 2, author_member_id: benInTrip, recorded_at: LATER },
    ]);
    expect(after.postings.slice(0, before.postings.length)).toEqual(before.postings);
    const cancelling = after.postings.slice(before.postings.length);
    const amounts = (postings: typeof cancelling, sign: 1 | -1) =>
      postings
        .map(({ ledger_account_id, amount }) => `${ledger_account_id} ${String(sign * amount)}`)
        .toSorted();
    expect(amounts(cancelling, -1)).toEqual(amounts(before.postings, 1));
    expect(cancelling.every(({ is_cancelling }) => is_cancelling)).toBe(true);
  });

  it('gives the balances back after an edit, corrections included, and reads the edit back', async () => {
    const transactions = backend.get<TransactionRepository>(TRANSACTION_REPOSITORY);
    await editTransfer();
    const edited = await transactions.findById(transfer);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 3600,
      cash: 5500,
    });

    await backend.get(DeleteTransaction).execute({ ...by(ana, transfer), revision: 2 });

    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 4100,
      cash: 5000,
    });
    const read = await transactions.findById(transfer);
    expect(read).toMatchObject({ deletedAt: LATER, revision: { number: 2, recordedAt: LATER } });
    expect(read?.revision.postings).toHaveLength(2);
    expect(read).toMatchObject({
      recordedAt: edited?.recordedAt,
      partyIds: edited?.partyIds,
      revision: {
        happenedAt: NOW,
        postings: expect.arrayContaining([...(edited?.revision.postings ?? [])]) as unknown,
      },
    });
  });

  // In the next three, two Users send them, so only the lock on the Transaction makes one wait.
  it('lets an edit win over a delete at once, which then conflicts', async () => {
    const [edited, refusal] = await overlapRecording(
      backend,
      (pausing) => editExpense(pausing),
      () => refusalOf(backend.get(DeleteTransaction).execute(by(ana, expense))),
    );

    expect(edited).toMatchObject({ revision: 2, amount: 500 });
    expect(refusal).toMatchObject({ name: 'RevisionConflict', currentRevision: 2 });
    const { transaction, revisions } = await stored(expense);
    expect(transaction.deleted_at).toBeNull();
    expect(revisions).toHaveLength(2);
    expect(await notificationTypesTo(backend, ben)).not.toContain('transaction_deleted');
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 4500,
      cash: 5000,
    });
  });

  it('lets a delete win over an edit at once, which then finds it deleted', async () => {
    const [, refusal] = await overlapRecording(
      backend,
      (pausing) => deleteTransactionWith({ transactions: pausing }).execute(by(ana, expense)),
      () => refusalOf(editExpense()),
    );

    expect(refusal).toMatchObject({ name: 'TransactionDeleted' });
    expect((await stored(expense)).revisions).toHaveLength(2);
    expect(await balancesOfBankAndCash(backend, { bank, cash })).toEqual({
      bank: 5000,
      cash: 5000,
    });
  });

  it('lets one of two Members who delete at once win, and tells each Party once', async () => {
    const [, refusal] = await overlapRecording(
      backend,
      (pausing) => deleteTransactionWith({ transactions: pausing }).execute(by(ana, expense)),
      () => refusalOf(backend.get(DeleteTransaction).execute(by(ben, expense))),
    );

    expect(refusal).toMatchObject({ name: 'TransactionDeleted' });
    expect((await stored(expense)).revisions).toHaveLength(2);
    expect(await notificationTypesTo(backend, ben)).toEqual([
      'transaction_recorded',
      'transaction_deleted',
    ]);
    expect(await notificationTypesTo(backend, ana)).not.toContain('transaction_deleted');
  });

  // An edit locks the User and then the Transaction. A delete that took only the Transaction would
  // win here, and one that took it before the User would end in a deadlock.
  it('locks its User before the Transaction, so it waits for what they are doing', async () => {
    const [edited, refusal] = await overlapAtPause(
      backend,
      (pause) =>
        backend.get<UnitOfWork>(UNIT_OF_WORK).allOrNothing(async () => {
          await backend.get(UsersFrontDesk).lockUser(ana);
          await pause();
          return editTransfer();
        }),
      () => refusalOf(backend.get(DeleteTransaction).execute(by(ana, transfer))),
    );

    expect(edited).toMatchObject({ revision: 2, amount: 500 });
    expect(refusal).toMatchObject({ name: 'RevisionConflict', currentRevision: 2 });
    expect((await stored(transfer)).transaction.deleted_at).toBeNull();
  });

  it('leaves no Notification and no delete when it fails after writing both', async () => {
    const before = await stored(expense);
    const unitOfWork = backend.get<UnitOfWork>(UNIT_OF_WORK);
    let written: string[] = [];
    /** Fails once all the work is done. */
    const failing: UnitOfWork = {
      allOrNothing: (work) =>
        unitOfWork.allOrNothing(async () => {
          await work();
          written = await notificationTypesTo(backend, ben);
          throw new Error('The unit of work failed.');
        }),
    };

    await expect(
      deleteTransactionWith({ unitOfWork: failing }).execute(by(ana, expense)),
    ).rejects.toThrow('The unit of work failed.');

    expect(written).toEqual(['transaction_recorded', 'transaction_deleted']);
    expect(await notificationTypesTo(backend, ben)).toEqual(['transaction_recorded']);
    expect(await stored(expense)).toEqual(before);
  });
});
