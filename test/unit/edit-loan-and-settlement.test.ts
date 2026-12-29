import { describe, expect, it } from 'vitest';
import type {
  LoanFields,
  LoanOrSettlementFields,
} from '../../src/ledger/domain/loan-and-settlement.js';
import { moneyIn, moneyOut } from '../../src/ledger/domain/recorded-transaction.js';
import {
  AccountClosed,
  NotFound,
  NotPermitted,
  TransactionDeleted,
  ValidationFailed,
} from '../../src/shared/refusals.js';
import { balanceSums, sumsIn } from '../support/postings-by-book.js';
import { AFTER_OPENING, BEFORE_OPENING, LATER, usersWhoEdit } from '../support/users-who-edit.js';

/** The fields of either kind, with one name for the Member on each side. */
type Fields = Omit<LoanFields, 'kind' | 'lenderMemberId' | 'borrowerMemberId'> & {
  from: string;
  to: string;
};

function loan({ from, to, ...fields }: Fields): LoanOrSettlementFields {
  return { kind: 'loan', ...fields, lenderMemberId: from, borrowerMemberId: to };
}

function settlementOf(balance: 'shared' | 'loan') {
  return ({ from, to, ...fields }: Fields): LoanOrSettlementFields => ({
    kind: 'settlement',
    ...fields,
    payerMemberId: from,
    payeeMemberId: to,
    balance,
  });
}

const [ana, ben, dan] = ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'] as const;

/** 5000 goes from Ana to Ben, and leaves Bank, her Default Account. */
const FIELDS: Fields = {
  amount: 5000,
  groupId: 'trip',
  from: ana,
  to: ben,
  accountId: undefined,
  note: null,
  happenedAt: AFTER_OPENING,
};

/** The Users of `usersWhoEdit`, who record one of the two kinds and edit it. */
async function setUp(kindOf: (fields: Fields) => LoanOrSettlementFields) {
  const world = await usersWhoEdit();
  return {
    ...world,
    /** Records `FIELDS` with these fields in place of its own, and gives its id. */
    record: async (fields: Partial<Fields> = {}, userId = 'ana') => {
      const { id } = await world.recordLoanOrSettlement.execute({
        ...kindOf({ ...FIELDS, ...fields }),
        userId,
        channel: 'telegram',
        originChatId: undefined,
      });
      return id;
    },
    /** This User sends `FIELDS` with these fields in place of its own. */
    editAs: (userId: string, transactionId: string, fields: Partial<Fields> = {}, revision = 1) =>
      world.editTransaction.execute({
        userId,
        transactionId,
        revision,
        channel: 'telegram',
        edit: kindOf({ ...FIELDS, ...fields }),
      }),
    /** The Account that the money leaves, and the one it enters, on the current revision. */
    accounts: async (transactionId: string) => {
      const transaction = await world.current(transactionId);
      return [moneyOut(transaction).accountId, moneyIn(transaction).accountId];
    },
  };
}

// The two kinds have the same rules. Only the names of their Members and the balance differ.
describe.each([
  { kind: 'Loan', kindOf: loan },
  { kind: 'Settlement', kindOf: settlementOf('shared') },
])('editing a $kind', ({ kindOf }) => {
  it('moves the side of the Member who got it to the Account they pick, and nothing else', async () => {
    const { record, editAs, accounts, balanceOf, getTransaction } = await setUp(kindOf);
    const id = await record();
    expect(await accounts(id)).toEqual(['bank', 'ben-untracked']);
    const before = await getTransaction.execute({ userId: 'ben', transactionId: id });

    const edited = await editAs('ben', id, { accountId: 'savings', happenedAt: undefined });

    expect(edited).toEqual({
      ...before,
      revision: 2,
      myAccount: expect.objectContaining({ id: 'savings' }) as unknown,
    });
    expect(await accounts(id)).toEqual(['bank', 'savings']);
    expect(await balanceOf('savings')).toBe(5000);
    expect(await balanceOf('ben-untracked')).toBe(0);
    expect(await balanceOf('bank')).toBe(10000);
  });

  it('gives the sums of the last version alone, with every field changed', async () => {
    const world = await setUp(kindOf);
    const last = { amount: 1200, from: ben, to: dan, note: 'x', happenedAt: BEFORE_OPENING };
    const id = await world.record();

    await world.editAs('ben', id, last);

    const alone = await setUp(kindOf);
    await alone.record(last, 'ben');
    expect(sumsIn(world)).toEqual(sumsIn(alone));
    expect(world.transactions.allRevisions()[1]).toMatchObject({
      number: 2,
      authorMemberId: ben,
      recordedAt: LATER,
      note: 'x',
    });
  });

  it('computes the date in the time zone of the Member who edits, and keeps it when they name none', async () => {
    const { record, editAs, change } = await setUp(kindOf);
    await change('ben', () => ({ timeZone: 'Europe/Lisbon' }));
    const nearMidnight = new Date('2026-11-30T23:30:00.000Z');
    const id = await record({ happenedAt: nearMidnight });

    await expect(editAs('ben', id, { happenedAt: undefined })).resolves.toMatchObject({
      happenedOn: '2026-12-01',
    });
    await expect(editAs('ben', id, { happenedAt: nearMidnight }, 2)).resolves.toMatchObject({
      happenedOn: '2026-11-30',
    });
  });

  describe('is for', () => {
    it.each([
      { who: 'the Member who recorded it', userId: 'ana' },
      { who: 'the Member on the other side', userId: 'ben' },
    ])('$who', async ({ userId }) => {
      const { record, editAs } = await setUp(kindOf);
      const id = await record();

      await expect(editAs(userId, id, { amount: 100 })).resolves.toMatchObject({
        revision: 2,
        amount: 100,
        canChange: true,
      });
    });

    it("no third Member, and it isn't found for anyone else", async () => {
      const { record, editAs, getTransaction, transactions } = await setUp(kindOf);
      const id = await record();

      // Also when they put themselves on it, and when their revision is old.
      await expect(editAs('dan', id)).rejects.toThrow(NotPermitted);
      await expect(editAs('dan', id, { to: dan }, 7)).rejects.toThrow(NotPermitted);
      await expect(editAs('cleo', id, {}, 7)).rejects.toThrow(NotFound);

      await expect(
        getTransaction.execute({ userId: 'dan', transactionId: id }),
      ).resolves.toMatchObject({ canChange: false });
      expect(transactions.allRevisions()).toHaveLength(1);
    });

    it('no Member who was on a side only before, also the one who recorded it', async () => {
      const { record, editAs, getTransaction, transactions } = await setUp(kindOf);
      const id = await record();
      await editAs('ben', id, { from: dan });

      await expect(editAs('ana', id, {}, 2)).rejects.toThrow(NotPermitted);
      await expect(
        getTransaction.execute({ userId: 'ana', transactionId: id }),
      ).resolves.toMatchObject({ canChange: false });

      // The one who is on that side now may, and can put her back.
      await expect(editAs('dan', id, { from: dan, to: ana }, 2)).resolves.toMatchObject({
        revision: 3,
      });
      await expect(editAs('ben', id, {}, 3)).rejects.toThrow(NotPermitted);
      expect(transactions.allRevisions()).toHaveLength(3);
    });
  });

  it('is not permitted when it leaves the sender on neither side', async () => {
    const { record, editAs, transactions } = await setUp(kindOf);
    const id = await record();

    await expect(editAs('ana', id, { from: ben, to: dan })).rejects.toThrow(NotPermitted);
    await expect(editAs('ben', id, { from: dan, to: ana })).rejects.toThrow(NotPermitted);

    expect(transactions.allRevisions()).toHaveLength(1);
  });

  describe('decides the Account of each side alone', () => {
    /** 5000 went from Ana's Cash to Ben's Savings. The rule for recording gives neither. */
    async function fromCashToSavings() {
      const world = await setUp(kindOf);
      const id = await world.record({ accountId: 'cash' });
      await world.editAs('ben', id, { accountId: 'savings' });
      return { ...world, id };
    }

    it.each(['ana', 'ben'])(
      'so both stay when %s names none, also the Closed ones',
      async (sender) => {
        const { id, editAs, close, accounts, balanceOf } = await fromCashToSavings();

        await editAs(sender, id, { amount: 1500 }, 2);
        expect(await accounts(id)).toEqual(['cash', 'savings']);

        await close('ana', 'cash');
        await close('ben', 'savings');
        await editAs(sender, id, { amount: 2300 }, 3);
        expect(await accounts(id)).toEqual(['cash', 'savings']);
        // Cash was opened with 2000.
        expect(await balanceOf('cash')).toBe(-300);
        expect(await balanceOf('savings')).toBe(2300);
      },
    );

    it('so Untracked money stays for a Member who has a Default Account', async () => {
      const { record, editAs, accounts } = await setUp(kindOf);
      const id = await record();

      await editAs('ben', id, { amount: 100 });

      expect(await accounts(id)).toEqual(['bank', 'ben-untracked']);
    });

    it.each([
      {
        what: 'Ana names another one',
        sender: 'ana',
        fields: { accountId: 'bank' },
        expected: ['bank', 'savings'],
      },
      {
        what: 'Ana puts Dan in place of Ben',
        sender: 'ana',
        fields: { to: dan },
        expected: ['cash', 'dan-untracked'],
      },
      {
        what: 'Ben puts Dan in place of Ana',
        sender: 'ben',
        fields: { from: dan },
        expected: ['dan-untracked', 'savings'],
      },
      {
        what: 'Ana puts Dan in place of Ben, and names one',
        sender: 'ana',
        fields: { to: dan, accountId: 'bank' },
        expected: ['bank', 'dan-untracked'],
      },
      {
        what: 'Ana swaps the two',
        sender: 'ana',
        fields: { from: ben, to: ana },
        expected: ['ben-untracked', 'bank'],
      },
      {
        what: 'Ana swaps the two, and names one',
        sender: 'ana',
        fields: { from: ben, to: ana, accountId: 'cash' },
        expected: ['ben-untracked', 'cash'],
      },
      {
        what: 'Ben swaps the two',
        sender: 'ben',
        fields: { from: ben, to: ana },
        expected: ['savings', 'ana-untracked'],
      },
      {
        what: 'Ana goes to the other side, and Dan is on hers',
        sender: 'ana',
        fields: { from: dan, to: ana },
        expected: ['dan-untracked', 'bank'],
      },
    ])('so they are $expected when $what', async ({ sender, fields, expected }) => {
      const { id, editAs, accounts } = await fromCashToSavings();

      await editAs(sender, id, fields, 2);

      expect(await accounts(id)).toEqual(expected);
    });

    it('so a sender with no Default Account who is new on a side has Untracked money there', async () => {
      const { record, editAs, accounts } = await setUp(kindOf);
      const id = await record({ to: dan });

      await editAs('dan', id, { from: dan, to: ana });

      expect(await accounts(id)).toEqual(['dan-untracked', 'ana-untracked']);
    });

    it('so a Placeholder Member has its own Untracked money on either side, new there or not', async () => {
      const { repositories, record, editAs, accounts } = await setUp(kindOf);
      await repositories.groups.add({
        id: 'villa',
        name: 'Villa',
        ownerUserId: 'ana',
        personalUserId: null,
        inviteCode: 'villa-code',
        chatLinks: [],
        members: [
          { id: 'ana-in-villa', userId: 'ana', name: 'Ana', nameKey: 'ana' },
          { id: 'ben-in-villa', userId: 'ben', name: 'Ben', nameKey: 'ben' },
          {
            id: 'gran-in-villa',
            userId: null,
            untrackedMoneyId: 'gran-untracked',
            name: 'Gran',
            nameKey: 'gran',
          },
        ],
      });
      const inVilla = { groupId: 'villa', from: 'gran-in-villa', to: 'ana-in-villa' };
      const id = await record({ ...inVilla, accountId: 'cash' });

      await editAs('ana', id, { ...inVilla, amount: 100 });
      expect(await accounts(id)).toEqual(['gran-untracked', 'cash']);
      await editAs('ana', id, { ...inVilla, from: 'ben-in-villa' }, 2);
      expect(await accounts(id)).toEqual(['ben-untracked', 'cash']);
      await editAs('ben', id, { ...inVilla, from: 'ben-in-villa', to: 'gran-in-villa' }, 3);
      expect(await accounts(id)).toEqual(['ben-untracked', 'gran-untracked']);
    });

    it('so a Closed one is refused when the sender names it, also the one it is on', async () => {
      const { id, editAs, close, transactions } = await fromCashToSavings();
      await close('ana', 'cash');

      for (const accountId of ['cash', 'old']) {
        await expect(editAs('ana', id, { accountId }, 2)).rejects.toThrow(AccountClosed);
      }

      expect(transactions.allRevisions()).toHaveLength(2);
    });
  });

  // Cash opened on 15 October, and Bank and Savings on 1 November.
  describe('decides the corrections of each side again', () => {
    const BETWEEN = new Date('2026-10-20T09:00:00.000Z');

    /** Whose Books have a correction on the current revision. */
    async function corrected(world: Awaited<ReturnType<typeof setUp>>, id: string) {
      const { postings } = (await world.current(id)).revision;
      const owners = postings.filter(({ isCorrection }) => isCorrection);
      return [...new Set(owners.map(({ ownerId }) => ownerId))].sort();
    }

    // It is on Ana's Cash and Ben's Savings, and either of them edits it.
    it.each<{ sender: string; change: string; was: Date; is: Date | undefined; on: string[] }>(
      ['ana', 'ben'].flatMap((sender) => [
        {
          sender,
          change: 'appear on both',
          was: AFTER_OPENING,
          is: BEFORE_OPENING,
          on: ['ana', 'ben'],
        },
        { sender, change: 'appear on one', was: AFTER_OPENING, is: BETWEEN, on: ['ben'] },
        { sender, change: 'go away on one', was: BEFORE_OPENING, is: BETWEEN, on: ['ben'] },
        { sender, change: 'go away on both', was: BEFORE_OPENING, is: AFTER_OPENING, on: [] },
        {
          sender,
          change: 'stay on both',
          was: BEFORE_OPENING,
          is: undefined,
          on: ['ana', 'ben'],
        },
      ]),
    )('which $change when $sender edits it', async ({ sender, was, is, on }) => {
      const world = await setUp(kindOf);
      const { record, editAs, balanceOf } = world;
      const id = await record({ accountId: 'cash', happenedAt: was });
      await editAs('ben', id, { accountId: 'savings', happenedAt: was });

      await editAs(sender, id, { amount: 300, happenedAt: is }, 2);

      expect(await corrected(world, id)).toEqual(on);
      // A corrected side leaves its Account as it was: Cash at 2000, and Savings at 0.
      expect(await balanceOf('cash')).toBe(on.includes('ana') ? 2000 : 1700);
      expect(await balanceOf('savings')).toBe(on.includes('ben') ? 0 : 300);
    });

    it('which go away with the Account of one side, and appear with a new one on the other', async () => {
      const world = await setUp(kindOf);
      const { record, editAs, balanceOf } = world;
      const early = { happenedAt: BEFORE_OPENING };
      const id = await record(early);
      expect(await corrected(world, id)).toEqual(['ana']);

      await editAs('ben', id, { ...early, from: dan, accountId: 'savings' });

      expect(await corrected(world, id)).toEqual(['ben']);
      expect(await balanceOf('bank')).toBe(15000);
      expect(await balanceOf('savings')).toBe(0);
      expect(await balanceOf('ben-untracked')).toBe(0);
    });
  });

  it.each([
    { what: 'that the sender is in', groupId: 'flat' },
    { what: "that the sender isn't in", groupId: 'home' },
    { what: "that doesn't exist", groupId: 'no-group' },
  ])('says only group_changed for a Group $what', async ({ groupId }) => {
    const { record, editAs, transactions } = await setUp(kindOf);
    const id = await record();
    const wrong = { groupId, amount: 0, from: 'no-one', accountId: 'bank' };

    for (const fields of [{ groupId }, wrong]) {
      await expect(editAs('ben', id, fields)).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field: 'group_id', code: 'group_changed' }],
      });
    }

    expect(transactions.allRevisions()).toHaveLength(1);
  });

  it('is refused once it is deleted, whatever revision the User saw', async () => {
    const { record, editAs, deleteTransaction, transactions } = await setUp(kindOf);
    const id = await record();
    await deleteTransaction.execute({
      userId: 'ben',
      transactionId: id,
      revision: 1,
      channel: 'telegram',
    });

    for (const revision of [1, 2, 7]) {
      await expect(editAs('ana', id, {}, revision)).rejects.toThrow(TransactionDeleted);
    }

    expect(transactions.allRevisions()).toHaveLength(2);
  });

  /** Each edit fixes the first problem of the one before it. */
  it('says the first problem in this order: its revision, its Group, an unknown Account, its fields, a sender on neither side, and a Closed Account', async () => {
    const { record, editAs, transactions } = await setUp(kindOf);
    const id = await record();
    const closed = { accountId: 'old' };
    const neither = { ...closed, from: ben, to: dan };
    const invalid = { ...neither, amount: 0 };
    const unknown = { ...invalid, accountId: 'savings' };

    await expect(editAs('ana', id, { ...unknown, groupId: 'flat' }, 7)).rejects.toMatchObject({
      name: 'RevisionConflict',
      currentRevision: 1,
    });
    await expect(editAs('ana', id, { ...unknown, groupId: 'flat' })).rejects.toMatchObject({
      errors: [{ code: 'group_changed' }],
    });
    await expect(editAs('ana', id, unknown)).rejects.toThrow(NotFound);
    await expect(editAs('ana', id, invalid)).rejects.toThrow(ValidationFailed);
    await expect(editAs('ana', id, neither)).rejects.toThrow(NotPermitted);
    await expect(editAs('ana', id, closed)).rejects.toThrow(AccountClosed);

    expect(transactions.allRevisions()).toHaveLength(1);
  });
});

describe('the balance of an edited Settlement', () => {
  it.each([
    { was: 'shared', is: 'loan' },
    { was: 'loan', is: 'shared' },
  ] as const)('goes from $was to $is, and both Accounts stay', async ({ was, is }) => {
    const world = await setUp(settlementOf(was));
    const { record, transactions, accounts, books, editTransaction } = world;
    const owed = () => {
      const revisions = transactions.allRevisions().map((revision) => ({ revision }));
      return balanceSums(books, revisions);
    };
    const fields = { from: ben, to: ana };
    const id = await record(fields, 'ben');
    expect(owed()).toEqual({ [`ben: ${was} ${ana}`]: 5000, [`ana: ${was} ${ben}`]: -5000 });

    await editTransaction.execute({
      userId: 'ana',
      transactionId: id,
      revision: 1,
      channel: 'telegram',
      edit: settlementOf(is)({ ...FIELDS, ...fields }),
    });

    expect(owed()).toEqual({
      [`ben: ${was} ${ana}`]: 0,
      [`ana: ${was} ${ben}`]: 0,
      [`ben: ${is} ${ana}`]: 5000,
      [`ana: ${is} ${ben}`]: -5000,
    });
    expect(await accounts(id)).toEqual(['savings', 'ana-untracked']);
  });
});
