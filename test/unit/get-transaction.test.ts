import { describe, expect, it } from 'vitest';
import type { RecordExpenseRequest } from '../../src/ledger/application/record-expense.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import type { RecordLoanOrSettlementRequest } from '../../src/ledger/application/record-loan-or-settlement.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { NotFound } from '../../src/shared/refusals.js';
import { CASH_OPENED_AT, OPENED_AT, usersWhoRecord } from '../support/users-who-record.js';

/** The Users of `usersWhoRecord`, with Transactions of Ana's to read. */
async function setUp() {
  const world = await usersWhoRecord();
  const { users, books, transactions, getTransaction } = world;
  const { recordExpense, recordLoanOrSettlement } = world;
  const { unitOfWork, clock, random } = world;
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
    /** Ana lends 900 to Ben in the Group `trip`, where Dan is a Member too. */
    recordLoan: async (happenedAt?: Date) => {
      const { id } = await recordLoanOrSettlement.execute({
        ...bySenderInTrip,
        kind: 'loan',
        lenderMemberId: 'ana-in-trip',
        borrowerMemberId: 'ben-in-trip',
        happenedAt,
      });
      return id;
    },
    /** Ben pays Ana 900 there, and Ana records it. */
    recordSettlement: async (balance: 'shared' | 'loan', happenedAt?: Date) => {
      const { id } = await recordLoanOrSettlement.execute({
        ...bySenderInTrip,
        kind: 'settlement',
        payerMemberId: 'ben-in-trip',
        payeeMemberId: 'ana-in-trip',
        balance,
        happenedAt,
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

/** What Ana sends with a Loan or a Settlement in the Group `trip`. */
const bySenderInTrip = {
  userId: 'ana',
  amount: 900,
  groupId: 'trip',
  accountId: undefined,
  note: null,
  channel: 'telegram',
  originChatId: undefined,
} satisfies Partial<RecordLoanOrSettlementRequest>;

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

  it('says that the sender with no Share, the Payer, and a sharer may change it', async () => {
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

describe('reading a Loan or a Settlement', () => {
  const [ana, ben] = [
    { id: 'ana-in-trip', name: 'Ana' },
    { id: 'ben-in-trip', name: 'Ben' },
  ];

  it('shows the lender, the borrower, and only the own Account of each', async () => {
    const { read, recordLoan } = await setUp();
    const id = await recordLoan();

    const shown = { kind: 'loan', amount: 900, recordedBy: ana, lender: ana, borrower: ben };
    const bens = { id: 'ben-untracked', isUntracked: true };
    expect(await read('ana', id)).toMatchObject({ ...shown, myAccount: BANK, canChange: true });
    expect(await read('ben', id)).toMatchObject({ ...shown, myAccount: bens, canChange: true });
    expect(await read('dan', id)).toMatchObject({ ...shown, myAccount: null, canChange: false });
  });

  it.each(['shared', 'loan'] as const)(
    'shows the payer, the payee, and the %s balance, and only the own Account of each',
    async (balance) => {
      const { read, recordSettlement } = await setUp();
      const id = await recordSettlement(balance);

      const shown = {
        kind: 'settlement',
        amount: 900,
        recordedBy: ana,
        payer: ben,
        payee: ana,
        balance,
      };
      const bens = { id: 'ben-untracked', isUntracked: true };
      expect(await read('ana', id)).toMatchObject({ ...shown, myAccount: BANK, canChange: true });
      expect(await read('ben', id)).toMatchObject({ ...shown, myAccount: bens, canChange: true });
      expect(await read('dan', id)).toMatchObject({ ...shown, myAccount: null, canChange: false });
    },
  );

  // Bank then also has the opposite amount, from its correction (local ADR 0011).
  it('keeps its two Members when it has a correction', async () => {
    const { read, recordLoan, recordSettlement } = await setUp();
    const before = new Date('2026-10-01T09:00:00.000Z');

    const loan = await read('dan', await recordLoan(before));
    const settlement = await read('dan', await recordSettlement('shared', before));

    expect(loan).toMatchObject({ amount: 900, lender: ana, borrower: ben });
    expect(settlement).toMatchObject({ amount: 900, payer: ben, payee: ana });
  });

  it('is not found for a User outside its Group', async () => {
    const { read, recordLoan, recordSettlement } = await setUp();

    for (const id of [await recordLoan(), await recordSettlement('loan')]) {
      await expect(read('cleo', id)).rejects.toThrow(NotFound);
    }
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
