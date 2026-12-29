import { describe, expect, it } from 'vitest';
import { DeleteTransaction } from '../../src/ledger/application/delete-transaction.js';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import type { RecordExpenseRequest } from '../../src/ledger/application/record-expense.js';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { cancellingPostings } from '../../src/ledger/domain/edit.js';
import type { SettlementFields } from '../../src/ledger/domain/loan-and-settlement.js';
import { NotFound, NotPermitted, TransactionDeleted } from '../../src/shared/refusals.js';
import { fixedClock } from '../support/fakes.js';
import { sumsIn } from '../support/postings-by-book.js';
import { NOW, usersWhoRecord } from '../support/users-who-record.js';

/** When the edits and deletes are sent, a day after the Transactions were recorded. */
const LATER = new Date('2026-12-26T09:00:00.000Z');
/** Before every Account opened, so each side on one but Untracked money has a correction. */
const BEFORE_ALL = new Date('2026-10-01T09:00:00.000Z');

const [ANA, BEN, DAN] = ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'];

/** The Users of `usersWhoRecord`. Ana records Transactions, most of them in the Group `trip`. */
async function setUp() {
  const world = await usersWhoRecord();
  const { users, groups, books, transactions, getTransaction, unitOfWork, clock, random } = world;
  const { recordExpense, recordLoanOrSettlement, repositories } = world;
  const ownParts = [users, books, transactions, getTransaction, unitOfWork, clock, random] as const;
  const deleteTransaction = new DeleteTransaction(
    users,
    groups,
    transactions,
    world.notifyParties,
    unitOfWork,
    fixedClock(LATER),
    random,
  );
  const editTransaction = new EditTransaction(
    users,
    groups,
    world.categories,
    books,
    transactions,
    getTransaction,
    unitOfWork,
    fixedClock(LATER),
    random,
  );
  const recordIncome = async (fields: { happenedAt?: Date | undefined } = {}) => {
    const income = { amount: 240000, accountId: undefined, note: 'salary', happenedAt: undefined };
    const request = { userId: 'ana', ...income, ...fields };
    return (await new RecordIncome(...ownParts).execute(request)).id;
  };
  const recordTransfer = async (fields: { happenedAt?: Date | undefined } = {}) => {
    const accounts = { fromAccountId: 'bank', toAccountId: 'cash' };
    const transfer = { amount: 4000, ...accounts, note: null, happenedAt: undefined };
    const request = { userId: 'ana', ...transfer, ...fields };
    return (await new RecordTransfer(...ownParts).execute(request)).id;
  };
  const inTrip = {
    userId: 'ana',
    amount: 900,
    groupId: 'trip',
    accountId: undefined,
    note: null,
    happenedAt: undefined,
    channel: 'telegram',
    originChatId: undefined,
  } as const;
  const expense = {
    ...inTrip,
    categoryId: 'trip-groceries',
    payerMemberId: ANA,
    split: { kind: 'equal', member_ids: [ANA, BEN, DAN] },
    merchant: 'Lidl',
  } satisfies RecordExpenseRequest;
  /** Ana pays 900 from Bank for the three of them, unless the test says otherwise. */
  const recordInTrip = async (fields: Partial<RecordExpenseRequest> = {}) =>
    (await recordExpense.execute({ ...expense, ...fields })).id;
  const recordLoan = async (
    [lenderMemberId, borrowerMemberId]: [string, string],
    fields: { userId?: string; happenedAt?: Date | undefined } = {},
  ) =>
    (
      await recordLoanOrSettlement.execute({
        ...inTrip,
        kind: 'loan',
        lenderMemberId,
        borrowerMemberId,
        ...fields,
      })
    ).id;
  const recordSettlement = async (
    [payerMemberId, payeeMemberId]: [string, string],
    fields: Partial<SettlementFields> & { userId?: string } = {},
  ) =>
    (
      await recordLoanOrSettlement.execute({
        ...inTrip,
        kind: 'settlement',
        payerMemberId,
        payeeMemberId,
        balance: 'shared',
        ...fields,
      })
    ).id;
  return {
    ...world,
    recordIncome,
    recordTransfer,
    recordInTrip,
    recordLoan,
    recordSettlement,
    editTransfer: (transactionId: string, amount: number, happenedAt?: Date) =>
      editTransaction.execute({
        userId: 'ana',
        transactionId,
        revision: 1,
        edit: {
          kind: 'transfer',
          amount,
          fromAccountId: 'cash',
          toAccountId: 'bank',
          note: null,
          happenedAt,
        },
      }),
    /** Edits an Expense of `recordInTrip` at revision 1. */
    editInTrip: (userId: string, transactionId: string, fields: Partial<RecordExpenseRequest>) =>
      editTransaction.execute({
        userId,
        transactionId,
        revision: 1,
        edit: { kind: 'expense', ...expense, ...fields },
      }),
    /**
     * Gives this Loan or Settlement, at revision 1, a second one that says what another one does.
     * No operation edits either yet.
     */
    revise: async (transactionId: string, asIn: string) => {
      const before = await transactions.findById(transactionId);
      const other = transactions.all().find(({ id }) => id === asIn);
      if (before === undefined || other === undefined) throw new Error('There is no such one.');
      let next = 0;
      const cancelling = cancellingPostings(before.revision, () => `cancelling-${next++}`);
      await transactions.addRevision(transactionId, {
        ...other.revision,
        number: 2,
        recordedAt: LATER,
        postings: [...cancelling, ...other.revision.postings],
      });
    },
    closeSavings: async () => {
      const ben = await repositories.users.findById('ben');
      if (ben === undefined) throw new Error('There is no Ben.');
      const accounts = ben.accounts.map((account) =>
        account.id === 'savings' ? { ...account, closedAt: NOW } : account,
      );
      await repositories.users.save({ ...ben, accounts });
    },
    remove: (transactionId: string, { userId = 'ana', revision = 1 } = {}) =>
      deleteTransaction.execute({ userId, transactionId, revision, channel: 'telegram' }),
    read: (userId: string, transactionId: string) =>
      getTransaction.execute({ userId, transactionId }),
  };
}

type World = Awaited<ReturnType<typeof setUp>>;

/** One Transaction of each kind, and of a Settlement both, at this moment. */
const EVERY_KIND: {
  kind: string;
  record: (world: World, happenedAt?: Date) => Promise<string>;
}[] = [
  { kind: 'an Income', record: (world, at) => world.recordIncome({ happenedAt: at }) },
  { kind: 'a Transfer', record: (world, at) => world.recordTransfer({ happenedAt: at }) },
  { kind: 'an Expense', record: (world, at) => world.recordInTrip({ happenedAt: at }) },
  { kind: 'a Loan', record: (world, at) => world.recordLoan([ANA, BEN], { happenedAt: at }) },
  {
    kind: 'a shared Settlement',
    record: (world, at) => world.recordSettlement([BEN, ANA], { happenedAt: at }),
  },
  {
    kind: 'a loan Settlement',
    record: (world, at) => world.recordSettlement([ANA, DAN], { balance: 'loan', happenedAt: at }),
  },
];

/** What is there before, so a balance that comes back isn't zero. */
async function recordSome({ recordInTrip, recordLoan, recordTransfer }: World): Promise<void> {
  await recordInTrip({ amount: 600 });
  await recordLoan([BEN, ANA]);
  await recordTransfer();
}

describe('deleting a Transaction', () => {
  describe.each([
    { when: 'after every Account opened', happenedAt: undefined },
    { when: 'before any Account opened, with corrections', happenedAt: BEFORE_ALL },
  ])('that happened $when', ({ happenedAt }) => {
    it.each(EVERY_KIND)('gives every balance back for $kind', async ({ record }) => {
      const world = await setUp();
      await recordSome(world);
      const before = sumsIn(world);
      expect(Object.keys(before)).toEqual(
        expect.arrayContaining(['ana: shared ben-in-trip', 'ben: loan ana-in-trip']),
      );

      await world.remove(await record(world, happenedAt));

      expect(sumsIn(world)).toEqual(before);
    });
  });

  it.each(EVERY_KIND)('still shows $kind as it was, with when it was deleted', async (of) => {
    const world = await setUp();
    const id = await of.record(world);
    const shown = await world.read('ana', id);

    await world.remove(id);

    expect(shown).toMatchObject({ revision: 1, canChange: true, deletedAt: null });
    expect(await world.read('ana', id)).toEqual({ ...shown, deletedAt: LATER });
  });

  it('adds a revision that only cancels, and says who deleted it and when', async () => {
    const { recordInTrip, remove, transactions } = await setUp();
    const id = await recordInTrip({ note: 'for the week' });
    const [first] = structuredClone(transactions.allRevisions());

    await remove(id, { userId: 'ben' });

    const [unchanged, deletion, ...others] = transactions.allRevisions();
    expect(others).toEqual([]);
    expect(unchanged).toEqual(first);
    expect(deletion).toMatchObject({
      number: 2,
      authorMemberId: BEN,
      recordedAt: LATER,
      happenedAt: NOW,
      note: 'for the week',
      merchant: 'Lidl',
    });
    expect(deletion?.postings).toHaveLength(first?.postings.length ?? 0);
    expect(deletion?.postings.every(({ isCancelling }) => isCancelling)).toBe(true);
  });

  it('gives every balance back after an edit of an Expense moved it to other Members', async () => {
    const world = await setUp();
    await recordSome(world);
    const before = sumsIn(world);
    const id = await world.recordInTrip({ happenedAt: BEFORE_ALL });
    const edited = await world.editInTrip('ben', id, {
      amount: 700,
      payerMemberId: BEN,
      accountId: 'savings',
      split: { kind: 'equal', member_ids: [ANA, DAN] },
      happenedAt: BEFORE_ALL,
    });

    await world.remove(id, { userId: 'dan', revision: 2 });

    expect(sumsIn(world)).toEqual(before);
    expect(edited).toMatchObject({ revision: 2, myAccount: { id: 'savings' } });
    expect(await world.read('ben', id)).toEqual({ ...edited, deletedAt: LATER });
  });

  it('gives every balance back after an edit of a Transfer, corrections included', async () => {
    const world = await setUp();
    await recordSome(world);
    const before = sumsIn(world);
    const id = await world.recordTransfer({ happenedAt: BEFORE_ALL });
    const edited = await world.editTransfer(id, 700);

    await world.remove(id, { revision: 2 });

    expect(sumsIn(world)).toEqual(before);
    expect(await world.read('ana', id)).toEqual({ ...edited, deletedAt: LATER });
    expect(edited).toMatchObject({ revision: 2, amount: 700, fromAccount: { id: 'cash' } });
  });

  it("moves another User's Closed Account away from zero", async () => {
    const { recordInTrip, closeSavings, remove, ledger, read } = await setUp();
    const id = await recordInTrip({ userId: 'ben', payerMemberId: BEN });
    await closeSavings();

    await remove(id);

    expect((await ledger.balancesOf(['savings'])).get('savings')?.balance).toBe(0);
    expect(await read('ben', id)).toMatchObject({
      myAccount: { id: 'savings', isClosed: true },
      deletedAt: LATER,
    });
  });
});

describe('who may delete a Transaction', () => {
  /** What happens to a delete by each of them. `can_change` must say the same. */
  async function expectRights(
    record: (world: World) => Promise<string>,
    may: { yes?: string[]; notPermitted?: string[]; notFound?: string[] },
    revision = 1,
  ) {
    const world = await setUp();
    const id = await record(world);
    for (const userId of may.notFound ?? []) {
      await expect(world.remove(id, { userId, revision })).rejects.toThrow(NotFound);
      await expect(world.read(userId, id)).rejects.toThrow(NotFound);
    }
    for (const userId of may.notPermitted ?? []) {
      await expect(world.remove(id, { userId, revision })).rejects.toThrow(NotPermitted);
      expect(await world.read(userId, id)).toMatchObject({ canChange: false });
    }
    for (const userId of may.yes ?? []) {
      const own = await setUp();
      const ownId = await record(own);
      expect(await own.read(userId, ownId)).toMatchObject({ canChange: true });
      await own.remove(ownId, { userId, revision });
      expect(await own.read(userId, ownId)).toMatchObject({ canChange: true, deletedAt: LATER });
    }
  }

  it('is the one who recorded an Expense, its Payer, and a sharer, and no other Member', async () => {
    const recordForBen = ({ recordInTrip }: World, memberIds: string[]) =>
      recordInTrip({ payerMemberId: BEN, split: { kind: 'equal', member_ids: memberIds } });

    await expectRights((world) => recordForBen(world, [DAN]), {
      yes: ['ana', 'ben', 'dan'],
      notFound: ['cleo'],
    });
    await expectRights((world) => recordForBen(world, [BEN]), {
      yes: ['ana', 'ben'],
      notPermitted: ['dan'],
      notFound: ['cleo'],
    });
  });

  it('is a Party of an older revision of an Expense too', async () => {
    await expectRights(
      async ({ recordInTrip, editInTrip }) => {
        const id = await recordInTrip({ split: { kind: 'equal', member_ids: [ANA, DAN] } });
        await editInTrip('ana', id, { split: { kind: 'equal', member_ids: [ANA] } });
        return id;
      },
      { yes: ['ana', 'dan'], notPermitted: ['ben'], notFound: ['cleo'] },
      2,
    );
  });

  it.each([
    { kind: 'a Loan', record: ({ recordLoan }: World) => recordLoan([ANA, BEN]) },
    { kind: 'a Settlement', record: ({ recordSettlement }: World) => recordSettlement([ANA, BEN]) },
  ])('is a Member on either side of $kind, and no other Member', async ({ record }) => {
    await expectRights(record, {
      yes: ['ana', 'ben'],
      notPermitted: ['dan'],
      notFound: ['cleo'],
    });
  });

  it.each([
    {
      kind: 'a Loan',
      record: ({ recordLoan }: World, sides: [string, string], userId: string) =>
        recordLoan(sides, { userId }),
    },
    {
      kind: 'a Settlement',
      record: ({ recordSettlement }: World, sides: [string, string], userId: string) =>
        recordSettlement(sides, { userId }),
    },
  ])(
    'is not who recorded $kind or was on an older revision, once on neither side',
    async ({ record }) => {
      await expectRights(
        async (world) => {
          const id = await record(world, [ANA, BEN], 'ana');
          await world.revise(id, await record(world, [BEN, DAN], 'ben'));
          return id;
        },
        { yes: ['ben', 'dan'], notPermitted: ['ana'], notFound: ['cleo'] },
        2,
      );
    },
  );

  it('is only the owner of a Transfer or an Income', async () => {
    for (const record of [
      ({ recordTransfer }: World) => recordTransfer(),
      ({ recordIncome }: World) => recordIncome(),
    ]) {
      await expectRights(record, { yes: ['ana'], notFound: ['ben', 'cleo'] });
    }
  });

  it('is nobody for an unknown id', async () => {
    const { remove } = await setUp();

    await expect(remove('no-transaction')).rejects.toThrow(NotFound);
  });
});

describe('a delete that is refused', () => {
  it.each([0, 2])('conflicts when the User saw revision %i and 1 is current', async (revision) => {
    const { recordInTrip, remove, read } = await setUp();
    const id = await recordInTrip();

    await expect(remove(id, { revision })).rejects.toMatchObject({
      name: 'RevisionConflict',
      currentRevision: 1,
    });

    expect(await read('ana', id)).toMatchObject({ deletedAt: null });
  });

  it('is for a deleted Transaction, whatever revision the User saw, and so is an edit', async () => {
    const { recordTransfer, editTransfer, remove, transactions } = await setUp();
    const id = await recordTransfer();
    await remove(id);

    for (const revision of [1, 2, 7]) {
      await expect(remove(id, { revision })).rejects.toThrow(TransactionDeleted);
    }
    await expect(editTransfer(id, 700)).rejects.toThrow(TransactionDeleted);

    expect(transactions.allRevisions()).toHaveLength(2);
  });

  it('says first who may not see it, and then who may not change it, also once deleted', async () => {
    const { recordInTrip, remove } = await setUp();
    const id = await recordInTrip({ split: { kind: 'equal', member_ids: [ANA, BEN] } });
    await remove(id);

    await expect(remove(id, { userId: 'cleo', revision: 7 })).rejects.toThrow(NotFound);
    await expect(remove(id, { userId: 'dan', revision: 7 })).rejects.toThrow(NotPermitted);
    await expect(remove(id, { userId: 'ben', revision: 7 })).rejects.toThrow(TransactionDeleted);
  });
});
