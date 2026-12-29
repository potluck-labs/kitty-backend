import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import { LedgerFrontDesk } from '../../src/ledger/application/front-desk.js';
import { GetTransaction } from '../../src/ledger/application/get-transaction.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
import type { ExpenseFields } from '../../src/ledger/domain/expense.js';
import type { Id } from '../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../src/shared/unit-of-work.js';
import { GetGroupBalances } from '../../src/statistics/application/get-group-balances.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import { newActor } from '../support/actors.js';
import { type Backend, startBackend } from '../support/backend.js';
import { booksCalling } from '../support/books-calling.js';
import { editTransactionWith } from '../support/edit-transaction.js';
import { groupWithDad } from '../support/groups.js';
import { notificationTypesTo } from '../support/notifications.js';
import { overlapAtPause, overlapRecording } from '../support/overlap.js';
import { refusalOf } from '../support/refusals.js';

/** Editing an Expense that several Members share, logged in as `kitty_app`. */
describe('editing an Expense against Postgres', () => {
  let backend: Backend;

  beforeAll(async () => {
    backend = await startBackend();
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

  /**
   * A Group of Ana, Ben, and the Placeholder Member Dad, and an Expense of 900 that Ana paid from
   * Bank. She shares it with these Members, by name.
   */
  async function withExpense(...sharers: ('ana' | 'ben' | 'dad')[]) {
    const [ana, ben] = [await signUp('Ana'), await signUp('Ben')];
    const { id: bank } = await backend
      .get(AddAccount)
      .execute({ userId: ana, name: 'Bank', openingBalance: 15000 });
    const { groupId, categoryId, dad, memberOf } = await groupWithDad(
      (token) => backend.get(token),
      [ana, { userId: ben, firstName: 'Ben' }],
    );
    const members = { ana: memberOf(ana), ben: memberOf(ben), dad };
    const expense: ExpenseFields = {
      amount: 900,
      groupId,
      categoryId,
      payerMemberId: members.ana,
      accountId: undefined,
      split: { kind: 'equal', member_ids: sharers.map((name) => members[name]) },
      merchant: null,
      note: null,
      happenedAt: undefined,
    };
    const record = (userId: Id, fields: ExpenseFields) =>
      backend
        .get(RecordExpense)
        .execute({ userId, channel: 'telegram', originChatId: undefined, ...fields });
    const { id } = await record(ana, expense);
    /** This User's edit of revision 1, with these fields in place of the ones it has. */
    const into = (userId: Id, fields: Partial<ExpenseFields>) => ({
      userId,
      transactionId: id,
      revision: 1,
      channel: 'telegram' as const,
      edit: { kind: 'expense' as const, ...expense, ...fields },
    });
    const bankBalance = async () =>
      (await backend.get(LedgerFrontDesk).balancesOf([bank])).get(bank)?.balance;
    /** What each Member owes another, such as `Ben owes Ana 300`, in alphabetical order. */
    const debts = async () => {
      const lines = await backend.get(GetGroupBalances).execute({ userId: ana, groupId });
      return lines
        .map((line) => `${line.debtor.name} owes ${line.creditor.name} ${String(line.amount)}`)
        .sort();
    };
    return { ana, ben, members, id, expense, record, into, bankBalance, debts };
  }

  it('lets one of two Members who edit it at once win, and tells only about that edit', async () => {
    const { ana, ben, id, into, bankBalance } = await withExpense('ana', 'ben');

    const [won, refusal] = await overlapRecording(
      backend,
      (pausing) =>
        editTransactionWith(backend, { transactions: pausing }).execute(into(ana, { amount: 500 })),
      () => refusalOf(backend.get(EditTransaction).execute(into(ben, { amount: 700 }))),
    );

    expect(won).toMatchObject({ revision: 2, amount: 500 });
    expect(refusal).toMatchObject({ name: 'RevisionConflict', currentRevision: 2 });
    expect(
      await backend.get(GetTransaction).execute({ userId: ben, transactionId: id }),
    ).toMatchObject({ revision: 2, amount: 500 });
    expect(await bankBalance()).toBe(14500);
    // The edit that conflicts leaves no Notification for Ana.
    expect(await notificationTypesTo(backend, ana)).toEqual(['member_joined']);
    expect(await notificationTypesTo(backend, ben)).toEqual([
      'transaction_recorded',
      'transaction_edited',
    ]);
  });

  it('leaves no Notification and no revision when it fails after writing both', async () => {
    const { ana, ben, id, into, bankBalance } = await withExpense('ana', 'ben');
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
      editTransactionWith(backend, { unitOfWork: failing }).execute(into(ana, { amount: 500 })),
    ).rejects.toThrow('The unit of work failed.');

    expect(written).toEqual(['transaction_recorded', 'transaction_edited']);
    expect(await notificationTypesTo(backend, ben)).toEqual(['transaction_recorded']);
    expect(
      await backend.get(GetTransaction).execute({ userId: ben, transactionId: id }),
    ).toMatchObject({ revision: 1, amount: 900 });
    expect(await bankBalance()).toBe(14100);
  });

  // Ana's edit adds or finds 3 Books and then 7 Ledger accounts, because Bank is there already. It
  // stops after each of them in turn. Ben and Dad have no Book before it.
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    'goes through with a new Expense that makes the same Books at once, stopping after step %i',
    async (step) => {
      const { ana, ben, members, expense, record, into, bankBalance, debts } =
        await withExpense('ana');
      const everyone = [members.ana, members.ben, members.dad];
      let steps = 0;

      const both = await overlapAtPause(
        backend,
        (pause) => {
          const books = booksCalling(backend, async () => {
            steps++;
            if (steps === step) await pause();
          });
          return editTransactionWith(backend, { books }).execute(
            into(ana, { split: { kind: 'equal', member_ids: everyone } }),
          );
        },
        () =>
          record(ben, {
            ...expense,
            amount: 600,
            payerMemberId: members.ben,
            // In the other order, so what one Split lists first decides nothing.
            split: { kind: 'equal', member_ids: everyone.toReversed() },
          }),
      );

      expect(steps).toBe(10);
      expect(both).toMatchObject([
        { revision: 2, amount: 900 },
        { revision: 1, amount: 600 },
      ]);
      expect(await bankBalance()).toBe(14100);
      expect(await debts()).toEqual(['Ben owes Ana 100', 'Dad owes Ana 300', 'Dad owes Ben 200']);
    },
  );
});
