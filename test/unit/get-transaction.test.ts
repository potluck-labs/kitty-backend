import { describe, expect, it } from 'vitest';
import {
  RecordExpense,
  type RecordExpenseRequest,
} from '../../src/ledger/application/record-expense.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { NotFound } from '../../src/shared/refusals.js';
import { CASH_OPENED_AT, OPENED_AT, usersWhoRecord } from '../support/users-who-record.js';

/** The Users of `usersWhoRecord`, with Transactions of Ana's to read. */
async function setUp() {
  const world = await usersWhoRecord();
  const { users, groups, categories, books, transactions, getTransaction } = world;
  const { notifyParties, unitOfWork, clock, random } = world;
  const recordExpense = new RecordExpense(
    users,
    groups,
    categories,
    books,
    transactions,
    getTransaction,
    notifyParties,
    unitOfWork,
    clock,
    random,
  );
  const ownParts = [users, books, transactions, getTransaction, unitOfWork, clock, random] as const;
  return {
    read: (userId: string, transactionId: string) =>
      getTransaction.execute({ userId, transactionId }),
    /** Ana records an Expense in the Group `trip`, with her, Ben, and Dan. She paid it alone. */
    recordInTrip: async (fields: Partial<RecordExpenseRequest> = {}) => {
      const { id } = await recordExpense.execute({
        userId: 'ana',
        amount: 900,
        groupId: 'trip',
        categoryId: 'trip-groceries',
        payerMemberId: 'ana-in-trip',
        accountId: undefined,
        split: { kind: 'equal', member_ids: ['ana-in-trip'] },
        merchant: null,
        note: null,
        happenedAt: undefined,
        channel: 'telegram',
        originChatId: undefined,
        ...fields,
      });
      return id;
    },
    /** Ana moves 4000 from Cash to Bank, which opened later. */
    recordTransfer: async (happenedAt?: Date) => {
      const transfer = { fromAccountId: 'cash', toAccountId: 'bank', amount: 4000, note: null };
      const recordTransfer = new RecordTransfer(...ownParts);
      return (await recordTransfer.execute({ userId: 'ana', ...transfer, happenedAt })).id;
    },
    /** Ana gets 240000 on Bank. */
    recordIncome: async () => {
      const income = { accountId: 'bank', amount: 240000, note: null, happenedAt: undefined };
      return (await new RecordIncome(...ownParts).execute({ userId: 'ana', ...income })).id;
    },
  };
}

const BANK = { id: 'bank', name: 'Bank', isUntracked: false, isClosed: false, openedAt: OPENED_AT };
const CASH = { ...BANK, id: 'cash', name: 'Cash', openedAt: CASH_OPENED_AT };

describe('reading an Expense', () => {
  it('shows the Payer the Account they paid from, and nobody else an Account', async () => {
    const { read, recordInTrip } = await setUp();
    const id = await recordInTrip({
      split: { kind: 'equal', member_ids: ['dan-in-trip', 'ana-in-trip', 'ben-in-trip'] },
    });

    expect((await read('ana', id)).myAccount).toEqual(BANK);
    expect((await read('ben', id)).myAccount).toBeNull();
    expect((await read('dan', id)).myAccount).toBeNull();
  });

  it('shows a Payer who did not record it their Untracked money', async () => {
    const { read, recordInTrip } = await setUp();
    const id = await recordInTrip({ payerMemberId: 'ben-in-trip' });

    expect((await read('ben', id)).myAccount).toMatchObject({
      id: 'ben-untracked',
      isUntracked: true,
    });
    expect((await read('ana', id)).myAccount).toBeNull();
  });

  it('gives the Shares in the order of the Split, without a Member whose Share is zero', async () => {
    const { read, recordInTrip } = await setUp();
    const split = {
      kind: 'exact' as const,
      shares: [
        { member_id: 'dan-in-trip', amount: 200 },
        { member_id: 'ben-in-trip', amount: 0 },
        { member_id: 'ana-in-trip', amount: 700 },
      ],
    };
    const id = await recordInTrip({ split });

    expect(await read('ben', id)).toMatchObject({
      amount: 900,
      split,
      shares: [
        { member: { id: 'dan-in-trip' }, amount: 200 },
        { member: { id: 'ana-in-trip' }, amount: 700 },
      ],
    });
  });

  it("shows a Placeholder Member's payment and Share", async () => {
    const { read, recordInTrip } = await setUp();
    const id = await recordInTrip({
      groupId: 'home',
      categoryId: 'home-rent',
      payerMemberId: 'dad-in-home',
      split: { kind: 'equal', member_ids: ['dad-in-home'] },
    });

    expect(await read('ana', id)).toMatchObject({
      payer: { id: 'dad-in-home', name: 'Dad' },
      shares: [{ member: { id: 'dad-in-home', name: 'Dad' }, amount: 900 }],
      myAccount: null,
    });
  });

  it('keeps its Payer, Shares, and amount when it has a correction', async () => {
    const { read, recordInTrip } = await setUp();
    const id = await recordInTrip({
      split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip'] },
      happenedAt: new Date('2026-10-01T09:00:00.000Z'),
    });

    expect(await read('ana', id)).toMatchObject({
      amount: 900,
      payer: { id: 'ana-in-trip' },
      shares: [{ amount: 450 }, { amount: 450 }],
      myAccount: BANK,
    });
  });

  it('says that the recorder with no Share, the Payer, and a sharer may change it', async () => {
    const { read, recordInTrip } = await setUp();
    const id = await recordInTrip({
      payerMemberId: 'ben-in-trip',
      split: { kind: 'equal', member_ids: ['dan-in-trip'] },
    });

    expect(await read('ana', id)).toMatchObject({ canChange: true });
    expect(await read('ben', id)).toMatchObject({ canChange: true });
    expect(await read('dan', id)).toMatchObject({ canChange: true });
  });

  it('says that a Member who neither recorded it nor is a Party may not change it', async () => {
    const { read, recordInTrip } = await setUp();
    const id = await recordInTrip();

    expect(await read('ben', id)).toMatchObject({ canChange: false });
  });

  it('is not found for a User outside its Group', async () => {
    const { read, recordInTrip } = await setUp();
    const id = await recordInTrip();

    await expect(read('cleo', id)).rejects.toThrow(NotFound);
  });
});

describe('reading a Transfer', () => {
  it('shows its two Accounts, and the one the money left as the own side', async () => {
    const { read, recordTransfer } = await setUp();

    expect(await read('ana', await recordTransfer())).toMatchObject({
      amount: 4000,
      fromAccount: CASH,
      toAccount: BANK,
      myAccount: CASH,
      canChange: true,
    });
  });

  // Each side then also has a correction, which gives the amount back (local ADR 0011).
  it('shows the right two Accounts when it happened before both of them opened', async () => {
    const { read, recordTransfer } = await setUp();
    const id = await recordTransfer(new Date('2026-10-01T09:00:00.000Z'));

    expect(await read('ana', id)).toMatchObject({
      amount: 4000,
      fromAccount: CASH,
      toAccount: BANK,
      myAccount: CASH,
    });
  });
});

describe('reading a Transaction that has no Group', () => {
  it('is not found for anyone but its owner', async () => {
    const { read, recordTransfer, recordIncome } = await setUp();

    for (const id of [await recordTransfer(), await recordIncome()]) {
      await expect(read('ana', id)).resolves.toMatchObject({ canChange: true });
      await expect(read('ben', id)).rejects.toThrow(NotFound);
    }
  });
});

it('finds no Transaction with an unknown id', async () => {
  const { read } = await setUp();

  await expect(read('ana', 'no-transaction')).rejects.toThrow(NotFound);
});
