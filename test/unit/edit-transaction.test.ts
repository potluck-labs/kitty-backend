import { isDeepStrictEqual } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  EditTransaction,
  type EditTransactionRequest,
} from '../../src/ledger/application/edit-transaction.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import type { IncomeFields } from '../../src/ledger/domain/income.js';
import type { TransferFields } from '../../src/ledger/domain/transfer.js';
import { NotBuilt } from '../../src/shared/not-built.js';
import {
  AccountClosed,
  NotFound,
  NotPermitted,
  ValidationFailed,
} from '../../src/shared/refusals.js';
import type { User } from '../../src/users/domain/user.js';
import { fixedClock } from '../support/fakes.js';
import { refusalOf } from '../support/refusals.js';
import { CASH_OPENED_AT, NOW, OPENED_AT, usersWhoRecord } from '../support/users-who-record.js';

/** When the edits are sent, a day after the Transactions were recorded. */
const LATER = new Date('2026-12-26T09:00:00.000Z');
/** Before Cash opened, and Bank after it. */
const BEFORE_BOTH = new Date('2026-10-01T09:00:00.000Z');
/** After Cash opened, and before Bank did. */
const BETWEEN = new Date('2026-10-20T09:00:00.000Z');
/** After both opened. */
const AFTER_BOTH = new Date('2026-11-20T14:00:00.000Z');

/** Ana gets 240000 on Bank, her Default Account. */
const INCOME: IncomeFields = {
  amount: 240000,
  accountId: undefined,
  note: 'salary',
  happenedAt: AFTER_BOTH,
};
/** Ana moves 4000 from Bank to Cash. */
const TRANSFER: TransferFields = {
  amount: 4000,
  fromAccountId: 'bank',
  toAccountId: 'cash',
  note: 'for the market',
  happenedAt: AFTER_BOTH,
};

/** The Users of `usersWhoRecord`, where Ana records an Income or a Transfer and edits it. */
async function setUp() {
  const world = await usersWhoRecord();
  const { users, groups, books, transactions, getTransaction, unitOfWork, clock, random } = world;
  const ownParts = [users, books, transactions, getTransaction, unitOfWork, clock, random] as const;
  const editTransaction = new EditTransaction(
    users,
    groups,
    books,
    transactions,
    getTransaction,
    unitOfWork,
    fixedClock(LATER),
    random,
  );
  const change = async (changed: (ana: User) => Partial<User>) => {
    const ana = await world.repositories.users.findById('ana');
    if (ana === undefined) throw new Error('There is no Ana.');
    await world.repositories.users.save({ ...ana, ...changed(ana) });
  };
  const edit = (
    transactionId: string,
    sent: EditTransactionRequest['edit'],
    { userId = 'ana', revision = 1 } = {},
  ) => editTransaction.execute({ userId, transactionId, revision, edit: sent });
  return {
    ...world,
    recordIncome: async (fields: Partial<IncomeFields> = {}) =>
      (await new RecordIncome(...ownParts).execute({ userId: 'ana', ...INCOME, ...fields })).id,
    recordTransfer: async (fields: Partial<TransferFields> = {}) =>
      (await new RecordTransfer(...ownParts).execute({ userId: 'ana', ...TRANSFER, ...fields })).id,
    edit,
    editIncome: (id: string, fields: Partial<IncomeFields> = {}, revision = 1) =>
      edit(id, { kind: 'income', ...INCOME, ...fields }, { revision }),
    editTransfer: (id: string, fields: Partial<TransferFields> = {}, revision = 1) =>
      edit(id, { kind: 'transfer', ...TRANSFER, ...fields }, { revision }),
    /** Closes one of Ana's Accounts, whatever its balance is. */
    close: (accountId: string) =>
      change(({ accounts }) => ({
        accounts: accounts.map((account) =>
          account.id === accountId ? { ...account, closedAt: NOW } : account,
        ),
      })),
    moveTo: (timeZone: string) => change(() => ({ timeZone })),
    balances: async () => {
      const sums = await world.ledger.balancesOf(['bank', 'cash']);
      return { bank: sums.get('bank')?.balance, cash: sums.get('cash')?.balance };
    },
    /** The Postings of the current revision that are half of a correction, but none that cancels. */
    corrections: () =>
      world.transactions
        .all()
        .flatMap(({ revision }) => revision.postings)
        .filter(({ isCorrection, isCancelling }) => isCorrection && !isCancelling),
  };
}

type World = Awaited<ReturnType<typeof setUp>>;

/** Every sum of the Postings on one Ledger account that isn't zero. */
function sumsIn({ transactions, books }: World): Record<string, number> {
  const sums: Record<string, number> = {};
  for (const { ledgerAccountId, amount } of transactions
    .allRevisions()
    .flatMap(({ postings }) => postings)) {
    const { ownerId, kind, heldId } = books.describe(ledgerAccountId);
    const name = [ownerId, kind, heldId].join(' ');
    sums[name] = (sums[name] ?? 0) + amount;
  }
  return Object.fromEntries(Object.entries(sums).filter(([, sum]) => sum !== 0));
}

function expectZeroSums({ transactions }: World): void {
  for (const { postings } of transactions.allRevisions()) {
    expect(postings.reduce((sum, { amount }) => sum + amount, 0)).toBe(0);
  }
}

describe('editing an Income', () => {
  it('replaces every field as a new revision, and keeps when it was recorded', async () => {
    const { recordIncome, editIncome } = await setUp();
    const id = await recordIncome();

    const edited = await editIncome(id, {
      amount: 250000,
      accountId: 'cash',
      note: 'salary november',
      happenedAt: new Date('2026-11-30T14:00:00.000Z'),
    });

    const cash = {
      id: 'cash',
      name: 'Cash',
      isUntracked: false,
      isClosed: false,
      openedAt: CASH_OPENED_AT,
    };
    expect(edited).toEqual({
      id,
      kind: 'income',
      revision: 2,
      recordedBy: null,
      recordedAt: NOW,
      happenedAt: new Date('2026-11-30T14:00:00.000Z'),
      happenedOn: '2026-11-30',
      amount: 250000,
      note: 'salary november',
      account: cash,
      myAccount: cash,
      canChange: true,
      deletedAt: null,
    });
  });

  it.each([
    { what: 'amount', fields: { amount: 250000 }, bank: 265000, cash: 2000 },
    { what: 'Account', fields: { accountId: 'cash' }, bank: 15000, cash: 242000 },
    {
      what: 'date, to before Bank opened',
      fields: { happenedAt: BETWEEN },
      bank: 15000,
      cash: 2000,
    },
    { what: 'Note', fields: { note: null }, bank: 255000, cash: 2000 },
  ])(
    'gives the balances of the last version alone, with a new $what',
    async ({ fields, bank, cash }) => {
      const world = await setUp();

      await world.editIncome(await world.recordIncome(), fields);

      expect(await world.balances()).toEqual({ bank, cash });
      const alone = await setUp();
      await alone.recordIncome(fields);
      expect(sumsIn(world)).toEqual(sumsIn(alone));
      expectZeroSums(world);
    },
  );

  it('keeps its Account when it names none, and not the Default Account', async () => {
    const { recordIncome, editIncome, balances } = await setUp();
    const id = await recordIncome({ accountId: 'cash' });

    await expect(editIncome(id, { amount: 100 })).resolves.toMatchObject({
      account: { id: 'cash' },
    });

    expect(await balances()).toEqual({ bank: 15000, cash: 2100 });
  });

  it('keeps an Account that is closed now when it names none', async () => {
    const { recordIncome, editIncome, close, balances } = await setUp();
    const id = await recordIncome({ accountId: 'cash' });
    await close('cash');

    await expect(editIncome(id, { amount: 100 })).resolves.toMatchObject({
      account: { id: 'cash', isClosed: true },
    });

    expect(await balances()).toEqual({ bank: 15000, cash: 2100 });
  });

  it('is refused on a Closed Account that it names, also the one it is on', async () => {
    const world = await setUp();
    const { recordIncome, editIncome, close, transactions } = world;
    const id = await recordIncome({ accountId: 'cash' });
    await close('cash');

    await expect(editIncome(id, { accountId: 'cash' })).rejects.toThrow(AccountClosed);
    await expect(editIncome(id, { accountId: 'old' })).rejects.toThrow(AccountClosed);

    expect(transactions.allRevisions()).toHaveLength(1);
  });
});

describe('editing a Transfer', () => {
  it('replaces every field as a new revision, and keeps when it was recorded', async () => {
    const { recordTransfer, editTransfer } = await setUp();
    const id = await recordTransfer();

    const edited = await editTransfer(id, {
      amount: 5000,
      fromAccountId: 'cash',
      toAccountId: 'bank',
      note: null,
      happenedAt: new Date('2026-11-30T14:00:00.000Z'),
    });

    const open = { isUntracked: false, isClosed: false };
    const cash = { id: 'cash', name: 'Cash', ...open, openedAt: CASH_OPENED_AT };
    expect(edited).toEqual({
      id,
      kind: 'transfer',
      revision: 2,
      recordedBy: null,
      recordedAt: NOW,
      happenedAt: new Date('2026-11-30T14:00:00.000Z'),
      happenedOn: '2026-11-30',
      amount: 5000,
      note: null,
      fromAccount: cash,
      toAccount: { id: 'bank', name: 'Bank', ...open, openedAt: OPENED_AT },
      myAccount: cash,
      canChange: true,
      deletedAt: null,
    });
  });

  it.each([
    { what: 'amount', fields: { amount: 500 }, bank: 14500, cash: 2500 },
    {
      what: 'Account on each side',
      fields: { fromAccountId: 'cash', toAccountId: 'bank' },
      bank: 19000,
      cash: -2000,
    },
    {
      what: 'date, to before Bank opened',
      fields: { happenedAt: BETWEEN },
      bank: 15000,
      cash: 6000,
    },
    { what: 'Note', fields: { note: 'for the baker' }, bank: 11000, cash: 6000 },
  ])(
    'gives the balances of the last version alone, with a new $what',
    async ({ fields, bank, cash }) => {
      const world = await setUp();

      await world.editTransfer(await world.recordTransfer(), fields);

      expect(await world.balances()).toEqual({ bank, cash });
      const alone = await setUp();
      await alone.recordTransfer(fields);
      expect(sumsIn(world)).toEqual(sumsIn(alone));
      expectZeroSums(world);
    },
  );

  it('is refused with an Account that is closed now, though the Transfer was on it before', async () => {
    const { recordTransfer, editTransfer, close, transactions } = await setUp();
    const id = await recordTransfer();
    await close('cash');

    await expect(editTransfer(id, { amount: 500 })).rejects.toThrow(AccountClosed);

    expect(transactions.allRevisions()).toHaveLength(1);
  });

  it.each(['fromAccountId', 'toAccountId'] as const)(
    'is refused with another Account as %s when that is closed',
    async (side) => {
      const { recordTransfer, editTransfer, transactions } = await setUp();
      const id = await recordTransfer();

      await expect(editTransfer(id, { [side]: 'old' })).rejects.toThrow(AccountClosed);

      expect(transactions.allRevisions()).toHaveLength(1);
    },
  );
});

describe('the revisions of an edited Transaction', () => {
  it('say which Postings cancel the one before, corrections included, and which are new', async () => {
    const { recordIncome, editIncome, transactions, books } = await setUp();
    const id = await recordIncome({ happenedAt: BETWEEN });
    const first = structuredClone(transactions.allRevisions()[0]);

    await editIncome(id, { amount: 100, happenedAt: AFTER_BOTH });

    const bank = await books.ledgerAccountOf('bank');
    const { incomeLedgerAccountId: income, correctionLedgerAccountId: correction } =
      books.bookOf('ana') ?? {};
    const [unchanged, second, ...others] = transactions.allRevisions();
    expect(others).toEqual([]);
    expect(unchanged).toEqual(first);
    expect(second).toMatchObject({ number: 2, authorMemberId: null, recordedAt: LATER });
    const written = second?.postings.map(
      ({ ledgerAccountId, amount, isCorrection, isCancelling }) => ({
        ledgerAccountId,
        amount,
        isCorrection,
        isCancelling,
      }),
    );
    expect(written).toHaveLength(6);
    expect(written).toEqual(
      expect.arrayContaining([
        { ledgerAccountId: bank, amount: -240000, isCorrection: false, isCancelling: true },
        { ledgerAccountId: income, amount: 240000, isCorrection: false, isCancelling: true },
        { ledgerAccountId: bank, amount: 240000, isCorrection: true, isCancelling: true },
        { ledgerAccountId: correction, amount: -240000, isCorrection: true, isCancelling: true },
        { ledgerAccountId: bank, amount: 100, isCorrection: false, isCancelling: false },
        { ledgerAccountId: income, amount: -100, isCorrection: false, isCancelling: false },
      ]),
    );
  });

  it('can be edited again, and each sums to zero', async () => {
    const world = await setUp();
    const { recordTransfer, editTransfer, balances, transactions } = world;
    const id = await recordTransfer({ happenedAt: BEFORE_BOTH });
    await editTransfer(id, { fromAccountId: 'cash', toAccountId: 'bank' });

    const third = await editTransfer(id, { amount: 100, happenedAt: BETWEEN }, 2);

    expect(third).toMatchObject({
      revision: 3,
      amount: 100,
      fromAccount: { id: 'bank' },
      toAccount: { id: 'cash' },
    });
    expect(await balances()).toEqual({ bank: 15000, cash: 2100 });
    expect(transactions.allRevisions()).toHaveLength(3);
    expectZeroSums(world);
    const alone = await setUp();
    await alone.recordTransfer({ amount: 100, happenedAt: BETWEEN });
    expect(sumsIn(world)).toEqual(sumsIn(alone));
  });
});

// Cash opened on 15 October, and Bank on 1 November.
describe('the corrections of an edited Transaction', () => {
  it.each([
    { from: AFTER_BOTH, to: BEFORE_BOTH, change: 'appear on both sides', count: 4 },
    { from: AFTER_BOTH, to: BETWEEN, change: 'appear on Bank only', count: 2 },
    { from: BEFORE_BOTH, to: BETWEEN, change: 'go away on Cash and stay on Bank', count: 2 },
    { from: BEFORE_BOTH, to: AFTER_BOTH, change: 'go away on both sides', count: 0 },
    { from: BEFORE_BOTH, to: undefined, change: 'stay when the date does', count: 4 },
  ])('$change', async ({ from, to, count }) => {
    const { recordTransfer, editTransfer, corrections, balances } = await setUp();
    const id = await recordTransfer({ happenedAt: from });

    await editTransfer(id, { amount: 300, happenedAt: to });

    expect(corrections()).toHaveLength(count);
    expect(await balances()).toEqual({
      // Each side moves only when it has no correction.
      bank: count === 0 ? 14700 : 15000,
      cash: count === 4 ? 2000 : 2300,
    });
  });

  it('appear when an Income moves to an Account that opened later', async () => {
    const { recordIncome, editIncome, corrections, balances } = await setUp();
    const id = await recordIncome({ accountId: 'cash', happenedAt: BETWEEN });
    expect(corrections()).toEqual([]);

    await editIncome(id, { accountId: 'bank', happenedAt: undefined });

    expect(corrections()).toHaveLength(2);
    expect(await balances()).toEqual({ bank: 15000, cash: 2000 });
  });
});

describe('the date of an edited Transaction', () => {
  const nearMidnight = new Date('2026-11-30T23:30:00.000Z');

  it('stays when the edit names none, also after the User changed their time zone', async () => {
    const { recordIncome, editIncome, moveTo } = await setUp();
    const id = await recordIncome({ happenedAt: nearMidnight });
    await moveTo('Europe/Lisbon');

    await expect(editIncome(id, { happenedAt: undefined })).resolves.toMatchObject({
      revision: 2,
      happenedAt: nearMidnight,
      happenedOn: '2026-12-01',
    });
  });

  it('is computed in the new time zone when the edit names one, also the same moment', async () => {
    const { recordTransfer, editTransfer, moveTo } = await setUp();
    const id = await recordTransfer({ happenedAt: nearMidnight });
    await moveTo('Europe/Lisbon');

    await expect(editTransfer(id, { happenedAt: nearMidnight })).resolves.toMatchObject({
      happenedAt: nearMidnight,
      happenedOn: '2026-11-30',
    });
  });
});

describe('an edit that is refused', () => {
  const invalid = {
    amount: 0,
    note: 'n'.repeat(201),
    happenedAt: new Date('2026-12-26T10:00:00.000Z'),
  };

  it('is not found for an unknown id, and for anyone but the owner', async () => {
    const { recordIncome, recordTransfer, edit } = await setUp();

    await expect(edit('no-transaction', { kind: 'income', ...INCOME })).rejects.toThrow(NotFound);
    for (const id of [await recordIncome(), await recordTransfer()]) {
      await expect(edit(id, { kind: 'income', ...INCOME }, { userId: 'ben' })).rejects.toThrow(
        NotFound,
      );
    }
  });

  it.each([0, 1, 3])('conflicts when the User saw revision %i and 2 is current', async (seen) => {
    const { recordIncome, editIncome, transactions } = await setUp();
    const id = await recordIncome();
    await editIncome(id, { amount: 100 });

    await expect(editIncome(id, { amount: 200 }, seen)).rejects.toMatchObject({
      name: 'RevisionConflict',
      currentRevision: 2,
    });

    expect(transactions.allRevisions()).toHaveLength(2);
  });

  it('says only that the kind changed, whatever else is wrong', async () => {
    const { recordIncome, recordTransfer, edit } = await setUp();
    const errors = [{ field: 'kind', code: 'kind_changed' }];
    const [income, transfer] = [await recordIncome(), await recordTransfer()];

    await expect(
      edit(income, { kind: 'transfer', ...TRANSFER, ...invalid, toAccountId: 'savings' }),
    ).rejects.toMatchObject({ name: 'ValidationFailed', errors });
    await expect(
      edit(transfer, { kind: 'income', ...INCOME, accountId: 'old' }),
    ).rejects.toMatchObject({ name: 'ValidationFailed', errors });
    for (const kind of ['expense', 'loan', 'settlement'] as const) {
      await expect(edit(income, { kind })).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors,
      });
    }
  });

  const invalidErrors = [
    { field: 'amount', code: 'amount_not_positive' },
    { field: 'note', code: 'note_too_long' },
    { field: 'happened_at', code: 'happened_at_in_future' },
  ];

  it('says every field of an Income that breaks a rule', async () => {
    const { recordIncome, editIncome } = await setUp();
    const id = await recordIncome();

    const refusal = await refusalOf(editIncome(id, { ...invalid, accountId: 'ana-untracked' }));

    expect(refusal).toMatchObject({
      name: 'ValidationFailed',
      errors: sameItems([...invalidErrors, { field: 'account_id', code: 'account_is_untracked' }]),
    });
  });

  it.each([
    {
      accounts: { fromAccountId: 'cash', toAccountId: 'cash' },
      errors: [{ field: 'to_account_id', code: 'same_account' }],
    },
    {
      accounts: { fromAccountId: 'ana-untracked', toAccountId: 'ana-untracked' },
      errors: [
        { field: 'from_account_id', code: 'account_is_untracked' },
        { field: 'to_account_id', code: 'account_is_untracked' },
      ],
    },
  ])('says every field of a Transfer that breaks a rule: $errors', async ({ accounts, errors }) => {
    const { recordTransfer, editTransfer } = await setUp();
    const id = await recordTransfer();

    const refusal = await refusalOf(editTransfer(id, { ...invalid, ...accounts }));

    expect(refusal).toMatchObject({
      name: 'ValidationFailed',
      errors: sameItems([...invalidErrors, ...errors]),
    });
  });

  /** Each edit fixes the first problem of the one before it. */
  it('says the first problem in this order: who sends it, its revision, its kind, an unknown Account, its fields, and a Closed Account', async () => {
    const { recordTransfer, edit, editTransfer, transactions } = await setUp();
    const id = await recordTransfer();
    const closed = { fromAccountId: 'old' };
    const unknown = { ...closed, ...invalid, toAccountId: 'savings' };

    const income = { kind: 'income', ...INCOME, ...invalid, accountId: 'savings' } as const;
    await expect(edit(id, income, { userId: 'ben', revision: 7 })).rejects.toThrow(NotFound);
    await expect(edit(id, income, { revision: 7 })).rejects.toMatchObject({
      name: 'RevisionConflict',
      currentRevision: 1,
    });
    await expect(edit(id, income)).rejects.toMatchObject({ errors: [{ code: 'kind_changed' }] });
    await expect(editTransfer(id, unknown)).rejects.toThrow(NotFound);
    await expect(editTransfer(id, { ...closed, ...invalid })).rejects.toThrow(ValidationFailed);
    await expect(editTransfer(id, closed)).rejects.toThrow(AccountClosed);

    expect(transactions.allRevisions()).toHaveLength(1);
  });
});

// The backend never acts as if this worked.
describe('editing an Expense, a Loan, or a Settlement, which is not built yet', () => {
  /** An Expense that Ana paid alone, in the Group she shares with Ben and Dan. */
  async function withExpense() {
    const world = await setUp();
    const { id } = await world.recordExpense.execute({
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
    });
    return { ...world, id };
  }

  it('fails and changes nothing', async () => {
    const { id, edit, transactions } = await withExpense();

    await expect(edit(id, { kind: 'expense' })).rejects.toThrow(NotBuilt);

    expect(transactions.allRevisions()).toHaveLength(1);
  });

  it.each([
    { kind: 'loan', lenderMemberId: 'ana-in-flat', borrowerMemberId: 'ben-in-flat' },
    {
      kind: 'settlement',
      balance: 'shared',
      payerMemberId: 'ana-in-flat',
      payeeMemberId: 'ben-in-flat',
    },
  ] as const)('fails for a $kind too, and changes nothing', async (fields) => {
    const { recordLoanOrSettlement, edit, transactions } = await setUp();
    const { id } = await recordLoanOrSettlement.execute({
      ...fields,
      userId: 'ana',
      amount: 5000,
      groupId: 'flat',
      accountId: undefined,
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    });

    await expect(edit(id, { kind: fields.kind })).rejects.toThrow(NotBuilt);

    expect(transactions.allRevisions()).toHaveLength(1);
  });

  it('is first refused as for every kind', async () => {
    const { id, edit } = await withExpense();
    const stale = { revision: 7 };

    const from = (userId: string) => edit(id, { kind: 'expense' }, { userId, ...stale });
    await expect(from('cleo')).rejects.toThrow(NotFound);
    await expect(from('ben')).rejects.toThrow(NotPermitted);
    await expect(from('ana')).rejects.toMatchObject({ name: 'RevisionConflict' });
    await expect(edit(id, { kind: 'income', ...INCOME })).rejects.toMatchObject({
      errors: [{ field: 'kind', code: 'kind_changed' }],
    });
  });
});

/** Matches an array with exactly these items, in any order. */
function sameItems(items: readonly unknown[]): unknown {
  return expect.toSatisfy(
    (actual: readonly unknown[]) =>
      actual.length === items.length &&
      items.every((item) => actual.some((other) => isDeepStrictEqual(item, other))),
  );
}
