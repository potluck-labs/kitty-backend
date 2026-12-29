import { describe, expect, it } from 'vitest';
import { EditTransaction } from '../../src/ledger/application/edit-transaction.js';
import type { ExpenseFields } from '../../src/ledger/domain/expense.js';
import { moneyOut } from '../../src/ledger/domain/recorded-transaction.js';
import type { Split } from '../../src/ledger/domain/split.js';
import type { Random } from '../../src/shared/random.js';
import {
  AccountClosed,
  NotFound,
  NotPermitted,
  ValidationFailed,
} from '../../src/shared/refusals.js';
import type { User } from '../../src/users/domain/user.js';
import { countingRandom, fixedClock } from '../support/fakes.js';
import { balanceSums, bookSums, sumsIn } from '../support/postings-by-book.js';
import { refusalOf } from '../support/refusals.js';
import { NOW, usersWhoRecord } from '../support/users-who-record.js';

/** When the edits are sent, a day after the Expenses were recorded. */
const LATER = new Date('2026-12-26T09:00:00.000Z');
/** Before every Account opened. */
const BEFORE_OPENING = new Date('2026-10-01T09:00:00.000Z');
/** After every Account opened. */
const AFTER_OPENING = new Date('2026-11-20T14:00:00.000Z');

/** Ana pays 3690 from Bank, her Default Account, for herself, Ben, and Dan. */
const EXPENSE: ExpenseFields = {
  amount: 3690,
  groupId: 'trip',
  categoryId: 'trip-groceries',
  payerMemberId: 'ana-in-trip',
  accountId: undefined,
  split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'] },
  merchant: 'lidl',
  note: null,
  happenedAt: AFTER_OPENING,
};

/**
 * A random source that gives a leftover cent to the Member at this place in the Split. Set `place`
 * before an edit, and a Share that is computed again moves the cent.
 */
function cents() {
  const counting = countingRandom();
  const cent = {
    place: 0,
    // Only the draw for a leftover cent is 4 bytes long.
    bytes: (length: number) =>
      length === 4 ? new Uint8Array([0, 0, 0, cent.place]) : counting.bytes(length),
  };
  return cent;
}

/** The Users of `usersWhoRecord`, who record Expenses and edit them. */
async function setUp({ random }: { random?: Random } = {}) {
  const world = await usersWhoRecord({ random });
  const editTransaction = new EditTransaction(
    world.users,
    world.groups,
    world.categories,
    world.books,
    world.transactions,
    world.getTransaction,
    world.unitOfWork,
    fixedClock(LATER),
    world.random,
  );
  const change = async (userId: string, changed: (user: User) => Partial<User>) => {
    const user = await world.repositories.users.findById(userId);
    if (user === undefined) throw new Error('There is no such User.');
    await world.repositories.users.save({ ...user, ...changed(user) });
  };
  return {
    ...world,
    change,
    /** Records `EXPENSE` with these fields in place of its own, and gives its id. */
    record: async (fields: Partial<ExpenseFields> = {}, userId = 'ana') => {
      const { id } = await world.recordExpense.execute({
        userId,
        channel: 'telegram',
        originChatId: undefined,
        ...EXPENSE,
        ...fields,
      });
      return id;
    },
    /** This User sends `EXPENSE` with these fields in place of its own. */
    editAs: (
      userId: string,
      transactionId: string,
      fields: Partial<ExpenseFields> = {},
      revision = 1,
    ) =>
      editTransaction.execute({
        userId,
        transactionId,
        revision,
        edit: { kind: 'expense', ...EXPENSE, ...fields },
      }),
    /** Opens this Account now for a User, whose Default Account it becomes. */
    openAccount: async (userId: string, accountId: string, openingBalance: number) => {
      const account = { id: accountId, name: accountId, nameKey: accountId, closedAt: null };
      await change(userId, ({ accounts }) => ({
        defaultAccountId: accountId,
        accounts: [...accounts, { ...account, openedAt: LATER }],
      }));
      const openedOn = '2026-12-26';
      await world.ledger.openAccount({ userId, accountId, openedOn, openingBalance });
    },
    /** Closes this Account, whatever its balance is. */
    close: (userId: string, accountId: string) =>
      change(userId, ({ accounts }) => ({
        accounts: accounts.map((account) =>
          account.id === accountId ? { ...account, closedAt: NOW } : account,
        ),
      })),
    /** The Account that the money leaves on the current revision. */
    paidFrom: async (transactionId: string) => {
      const expense = await world.transactions.findById(transactionId);
      if (expense === undefined) throw new Error('There is no such Expense.');
      return moneyOut(expense).accountId;
    },
    /** How many Postings of the current revision are half of a correction, and don't cancel. */
    corrections: async (transactionId: string) =>
      (await world.transactions.findById(transactionId))?.revision.postings.filter(
        ({ isCorrection }) => isCorrection,
      ).length,
    balanceOf: async (accountId: string) =>
      (await world.ledger.balancesOf([accountId])).get(accountId)?.balance,
  };
}

describe('editing an Expense', () => {
  it('keeps the money on the Account of the Payer when another Member fixes the amount', async () => {
    const { record, editAs, balanceOf, getTransaction, transactions } = await setUp();
    const id = await record();

    const seenByBen = await editAs('ben', id, { amount: 3960 });

    expect(seenByBen).toMatchObject({
      revision: 2,
      amount: 3960,
      payer: { id: 'ana-in-trip' },
      shares: [{ amount: 1320 }, { amount: 1320 }, { amount: 1320 }],
      myAccount: null,
    });
    expect(await balanceOf('bank')).toBe(15000 - 3960);
    const seenByAna = await getTransaction.execute({ userId: 'ana', transactionId: id });
    expect(seenByAna.myAccount).toMatchObject({ id: 'bank' });
    expect(transactions.allRevisions()[1]).toMatchObject({
      authorMemberId: 'ben-in-trip',
      recordedAt: LATER,
      happenedAt: AFTER_OPENING,
    });
  });

  it('keeps the balance of an Account that the Payer added later, and moves the money there', async () => {
    const { record, editAs, openAccount, balanceOf } = await setUp();
    const mine = { payerMemberId: 'dan-in-trip', amount: 450, happenedAt: undefined };
    const id = await record(mine, 'dan');
    expect(await balanceOf('dan-untracked')).toBe(-450);
    await openAccount('dan', 'dans-bank', 15000);

    const edited = await editAs('dan', id, { ...mine, accountId: 'dans-bank' });

    expect(edited.myAccount).toMatchObject({ id: 'dans-bank' });
    expect(await balanceOf('dans-bank')).toBe(15000);
    expect(await balanceOf('dan-untracked')).toBe(0);
  });

  it('lets the Payer pick the Account, and changes nothing else', async () => {
    const { record, editAs, balanceOf, getTransaction } = await setUp();
    const bens = { payerMemberId: 'ben-in-trip', amount: 3000, happenedAt: undefined };
    const id = await record(bens);
    expect(await balanceOf('ben-untracked')).toBe(-3000);
    const before = await getTransaction.execute({ userId: 'ben', transactionId: id });

    const edited = await editAs('ben', id, { ...bens, accountId: 'savings' });

    expect(edited).toEqual({
      ...before,
      revision: 2,
      myAccount: expect.objectContaining({ id: 'savings' }) as unknown,
    });
    expect(await balanceOf('savings')).toBe(-3000);
    expect(await balanceOf('ben-untracked')).toBe(0);
  });

  it('moves a Closed Account of the Payer away from zero when another Member edits', async () => {
    const { record, editAs, close, balanceOf } = await setUp();
    const id = await record({ amount: 2000, accountId: 'cash' });
    expect(await balanceOf('cash')).toBe(0);
    await close('ana', 'cash');

    await editAs('ben', id, { amount: 2300 });

    expect(await balanceOf('cash')).toBe(-300);
  });

  it('gives the sums of the last version alone, with every field changed', async () => {
    const world = await setUp();
    const last = {
      amount: 1000,
      payerMemberId: 'ben-in-trip',
      split: {
        kind: 'exact',
        shares: [
          { member_id: 'ben-in-trip', amount: 100 },
          { member_id: 'dan-in-trip', amount: 900 },
        ],
      },
      happenedAt: BEFORE_OPENING,
    } as const;
    const id = await world.record();

    await world.editAs('ben', id, last);

    const alone = await setUp();
    await alone.record(last, 'ben');
    expect(sumsIn(world)).toEqual(sumsIn(alone));
  });
});

describe('who may edit an Expense', () => {
  /** Ana records that Ben paid for himself and Dan. */
  const bens = {
    payerMemberId: 'ben-in-trip',
    split: { kind: 'equal', member_ids: ['ben-in-trip', 'dan-in-trip'] },
  } as const;

  it.each([
    { who: 'the Member who recorded it, with no Share', userId: 'ana' },
    { who: 'the Payer', userId: 'ben' },
    { who: 'a Member with a Share', userId: 'dan' },
  ])('$who may', async ({ userId }) => {
    const { record, editAs } = await setUp();
    const id = await record(bens);

    await expect(editAs(userId, id, { ...bens, amount: 100 })).resolves.toMatchObject({
      revision: 2,
      canChange: true,
    });
  });

  it('a Member who was taken out of the Split may, and can put themselves back', async () => {
    const { record, editAs } = await setUp();
    const id = await record();
    const withoutDan = { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip'] } as const;
    await editAs('ben', id, { split: withoutDan });
    await editAs('ana', id, { split: withoutDan, amount: 100 }, 2);

    await expect(editAs('dan', id, {}, 3)).resolves.toMatchObject({
      revision: 4,
      shares: [{ amount: 1230 }, { amount: 1230 }, { amount: 1230 }],
    });
  });

  it("a Member who never was a Party may not, and it isn't found for anyone else", async () => {
    const { record, editAs, transactions } = await setUp();
    const split = { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip'] } as const;
    const id = await record({ split });

    // Also when they put themselves on it, and when their revision is old.
    await expect(editAs('dan', id)).rejects.toThrow(NotPermitted);
    await expect(editAs('dan', id, {}, 7)).rejects.toThrow(NotPermitted);
    await expect(editAs('cleo', id, {}, 7)).rejects.toThrow(NotFound);

    expect(transactions.allRevisions()).toHaveLength(1);
  });
});

describe("the Payer's Account after an edit", () => {
  const ana = 'ana-in-trip';
  const ben = 'ben-in-trip';
  const dan = 'dan-in-trip';

  it.each([
    { payer: 'the sender', sender: 'ana' },
    { payer: 'someone else', sender: 'ben' },
  ])('stays when $payer still pays and it names none, also a Closed one', async ({ sender }) => {
    const { record, editAs, close, paidFrom } = await setUp();
    // Not her Default Account.
    const id = await record({ accountId: 'cash' });

    await editAs(sender, id, { amount: 100 });
    expect(await paidFrom(id)).toBe('cash');

    await close('ana', 'cash');
    await editAs(sender, id, { amount: 200 }, 2);
    expect(await paidFrom(id)).toBe('cash');
  });

  it('stays Untracked money for a Payer who has a Default Account, until they name one', async () => {
    const { record, editAs, paidFrom } = await setUp();
    const id = await record({ payerMemberId: ben });

    await editAs('ben', id, { payerMemberId: ben, amount: 100 });
    expect(await paidFrom(id)).toBe('ben-untracked');
    await editAs('ana', id, { payerMemberId: ben, amount: 200 }, 2);
    expect(await paidFrom(id)).toBe('ben-untracked');

    await editAs('ben', id, { payerMemberId: ben, accountId: 'savings' }, 3);
    expect(await paidFrom(id)).toBe('savings');
  });

  it.each([
    { sender: 'ana', from: ana, to: ana, accountId: 'cash', paidFrom: 'cash' },
    { sender: 'ana', from: ben, to: ana, accountId: 'cash', paidFrom: 'cash' },
    { sender: 'ana', from: ben, to: ana, accountId: undefined, paidFrom: 'bank' },
    { sender: 'dan', from: ana, to: dan, accountId: undefined, paidFrom: 'dan-untracked' },
    { sender: 'ana', from: ana, to: ben, accountId: undefined, paidFrom: 'ben-untracked' },
    { sender: 'dan', from: ana, to: ben, accountId: undefined, paidFrom: 'ben-untracked' },
  ])(
    'is $paidFrom when $sender changes the Payer from $from to $to and names $accountId',
    async ({ sender, from, to, accountId, paidFrom: expected }) => {
      const { record, editAs, paidFrom } = await setUp();
      const id = await record({ payerMemberId: from });

      await expect(editAs(sender, id, { payerMemberId: to, accountId })).resolves.toMatchObject({
        payer: { id: to },
      });

      expect(await paidFrom(id)).toBe(expected);
    },
  );

  it('is not the one they had on an older revision when they are the Payer again', async () => {
    const { record, editAs, paidFrom } = await setUp();
    const id = await record();
    await editAs('ben', id, { payerMemberId: ben });

    await editAs('ben', id, { payerMemberId: ana }, 2);

    expect(await paidFrom(id)).toBe('ana-untracked');
  });

  it("is a Placeholder Member's own Untracked money, new on the side or not", async () => {
    const { record, editAs, paidFrom } = await setUp();
    const home = {
      groupId: 'home',
      categoryId: 'home-rent',
      payerMemberId: 'ana-in-home',
      split: { kind: 'equal', member_ids: ['ana-in-home', 'dad-in-home'] },
    } as const;
    const id = await record(home);

    await editAs('ana', id, { ...home, payerMemberId: 'dad-in-home' });
    expect(await paidFrom(id)).toBe('dad-untracked');
    await editAs('ana', id, { ...home, payerMemberId: 'dad-in-home', amount: 100 }, 2);
    expect(await paidFrom(id)).toBe('dad-untracked');
  });

  it.each([
    { what: 'still pays', payerMemberId: ana },
    { what: 'pays now', payerMemberId: dan },
  ])("can't be named by the sender when someone else $what", async ({ payerMemberId }) => {
    const { record, editAs, transactions } = await setUp();
    const id = await record();

    await expect(editAs('ben', id, { payerMemberId, accountId: 'savings' })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: 'account_id', code: 'sender_has_no_side' }],
    });

    expect(transactions.allRevisions()).toHaveLength(1);
  });

  it('is refused when the sender names a Closed one, also the one it is on', async () => {
    const { record, editAs, close, transactions } = await setUp();
    const id = await record({ accountId: 'cash' });
    await close('ana', 'cash');

    await expect(editAs('ana', id, { accountId: 'cash' })).rejects.toThrow(AccountClosed);
    await expect(editAs('ana', id, { accountId: 'old' })).rejects.toThrow(AccountClosed);

    expect(transactions.allRevisions()).toHaveLength(1);
  });
});

describe('the Group of an edited Expense', () => {
  it.each([
    { what: 'that the sender is in', groupId: 'flat' },
    { what: "that the sender isn't in", groupId: 'home' },
    { what: "that doesn't exist", groupId: 'no-group' },
  ])('stays, so a Group $what is the only error', async ({ groupId }) => {
    const { record, editAs, transactions } = await setUp();
    const id = await record();
    const refused = {
      name: 'ValidationFailed',
      errors: [{ field: 'group_id', code: 'group_changed' }],
    };

    await expect(editAs('ben', id, { groupId })).rejects.toMatchObject(refused);
    // Nothing after it is looked at: the Members, the Category, the Account, or the other fields.
    const wrong = {
      groupId,
      amount: 0,
      categoryId: 'no-category',
      payerMemberId: 'dad-in-home',
      accountId: 'bank',
      split: { kind: 'equal', member_ids: [] },
    } as const;
    await expect(editAs('ben', id, wrong)).rejects.toMatchObject(refused);

    expect(transactions.allRevisions()).toHaveLength(1);
  });
});

describe('the Shares of an edited Expense', () => {
  // Each of 1000 leaves one cent over, but for the exact one.
  const equal = {
    kind: 'equal' as const,
    member_ids: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'],
  };
  const exact = {
    kind: 'exact' as const,
    shares: [
      { member_id: 'ana-in-trip', amount: 1000 },
      { member_id: 'ben-in-trip', amount: 0 },
    ],
  };
  const percent = {
    kind: 'percent' as const,
    shares: [
      { member_id: 'ana-in-trip', percent: 33.33 },
      { member_id: 'ben-in-trip', percent: 33.33 },
      { member_id: 'dan-in-trip', percent: 33.34 },
    ],
  };

  /**
   * Ana records 1000 with this Split, where the first Member gets a leftover cent. Then she edits
   * it, and the second one gets it if the Shares are computed again. Each Share is by the name of
   * its Member.
   */
  async function sharesAfter(split: Split, fields: Partial<ExpenseFields>) {
    const random = cents();
    const world = await setUp({ random });
    await world.categories.add([
      { id: 'trip-tickets', groupId: 'trip', name: 'Tickets', nameKey: 'tickets', sortOrder: 1 },
    ]);
    const id = await world.record({ amount: 1000, split });
    random.place = 1;
    const edited = await world.editAs('ana', id, { amount: 1000, split, ...fields });
    if (edited.kind !== 'expense') throw new Error('It is no Expense any more.');
    return {
      split: edited.split,
      shares: Object.fromEntries(edited.shares.map(({ member, amount }) => [member.name, amount])),
    };
  }

  it.each([
    { what: 'a new Category', fields: { categoryId: 'trip-tickets' } },
    { what: 'a new Payer', fields: { payerMemberId: 'dan-in-trip' } },
    {
      what: 'another Merchant, Note, and date',
      fields: { merchant: null, note: 'x', happenedAt: BEFORE_OPENING },
    },
    {
      what: 'the same Split in another order',
      fields: { split: { ...equal, member_ids: equal.member_ids.toReversed() } },
    },
  ])('stay with $what, and so does the leftover cent', async ({ fields }) => {
    const { shares, split } = await sharesAfter(equal, fields);

    expect(shares).toEqual({ Ana: 334, Ben: 333, Dan: 333 });
    // It reads back in the form of the edit, as any Split does.
    expect(split).toEqual({ ...equal, ...fields.split });
  });

  it.each([
    { split: percent, expected: { Ana: 334, Ben: 333, Dan: 333 } },
    { split: exact, expected: { Ana: 1000 } },
  ])('stay with the same $split.kind Split in another order', async ({ split, expected }) => {
    const reversed = { ...split, shares: split.shares.toReversed() } as Split;

    const { shares } = await sharesAfter(split, { split: reversed });

    expect(shares).toEqual(expected);
  });

  it.each<{
    what: string;
    from: Split;
    fields: Partial<ExpenseFields>;
    expected: Record<string, number>;
  }>([
    {
      what: 'a new amount',
      from: equal,
      fields: { amount: 1300 },
      expected: { Ana: 433, Ben: 434, Dan: 433 },
    },
    {
      what: 'a Split of another kind',
      from: equal,
      fields: { split: percent },
      expected: { Ana: 333, Ben: 334, Dan: 333 },
    },
    {
      what: 'a Split of fewer Members',
      from: equal,
      fields: { split: { kind: 'equal', member_ids: ['ana-in-trip', 'dan-in-trip'] } },
      expected: { Ana: 500, Dan: 500 },
    },
    {
      what: 'another Member in place of one',
      from: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip'] },
      fields: { split: { kind: 'equal', member_ids: ['ana-in-trip', 'dan-in-trip'] } },
      expected: { Ana: 500, Dan: 500 },
    },
    {
      what: 'other amounts for the same Members',
      from: exact,
      fields: {
        split: {
          kind: 'exact',
          shares: [
            { member_id: 'ana-in-trip', amount: 400 },
            { member_id: 'ben-in-trip', amount: 600 },
          ],
        },
      },
      expected: { Ana: 400, Ben: 600 },
    },
    {
      what: 'other percentages for the same Members',
      from: percent,
      fields: {
        split: {
          kind: 'percent',
          shares: [
            { member_id: 'ana-in-trip', percent: 50 },
            { member_id: 'ben-in-trip', percent: 25 },
            { member_id: 'dan-in-trip', percent: 25 },
          ],
        },
      },
      expected: { Ana: 500, Ben: 250, Dan: 250 },
    },
  ])('are computed again with $what', async ({ from, fields, expected }) => {
    const { shares } = await sharesAfter(from, fields);

    expect(shares).toEqual(expected);
  });
});

// Bank opened on 1 November.
describe("the corrections on another User's Account", () => {
  it.each([
    { change: 'appear', from: AFTER_OPENING, to: BEFORE_OPENING, count: 2 },
    { change: 'stay', from: BEFORE_OPENING, to: undefined, count: 2 },
    { change: 'go away', from: BEFORE_OPENING, to: AFTER_OPENING, count: 0 },
  ])('$change when Ben edits what Ana paid', async ({ from, to, count }) => {
    const { record, editAs, corrections, balanceOf } = await setUp();
    const id = await record({ happenedAt: from });

    await editAs('ben', id, { amount: 300, happenedAt: to });

    expect(await corrections(id)).toBe(count);
    expect(await balanceOf('bank')).toBe(count === 0 ? 14700 : 15000);
  });

  it('go away when the side moves to Untracked money, which has no opening', async () => {
    const { record, editAs, corrections, balanceOf } = await setUp();
    const id = await record({ happenedAt: BEFORE_OPENING });
    expect(await corrections(id)).toBe(2);

    await editAs('dan', id, { payerMemberId: 'ben-in-trip', happenedAt: undefined });

    expect(await corrections(id)).toBe(0);
    expect(await balanceOf('bank')).toBe(15000);
    expect(await balanceOf('ben-untracked')).toBe(-3690);
  });
});

describe('the date of an edited Expense', () => {
  const nearMidnight = new Date('2026-11-30T23:30:00.000Z');

  it('is computed in the time zone of the Member who edits, and stays when they name none', async () => {
    const { record, editAs, change } = await setUp();
    await change('ben', () => ({ timeZone: 'Europe/Lisbon' }));
    const id = await record({ happenedAt: nearMidnight });

    await expect(editAs('ben', id, { happenedAt: undefined })).resolves.toMatchObject({
      happenedOn: '2026-12-01',
    });
    await expect(editAs('ben', id, { happenedAt: nearMidnight }, 2)).resolves.toMatchObject({
      happenedAt: nearMidnight,
      happenedOn: '2026-11-30',
    });
  });
});

describe('an edit of an Expense that is refused', () => {
  it('says every field that breaks a rule, with only current Members on it', async () => {
    const { record, editAs, transactions } = await setUp();
    const id = await record();

    const refusal = await refusalOf(
      editAs('ana', id, {
        amount: 0,
        note: 'n'.repeat(201),
        happenedAt: new Date('2026-12-27T09:00:00.000Z'),
        categoryId: 'flat-rent',
        payerMemberId: 'ben-in-flat',
        split: { kind: 'equal', member_ids: ['ana-in-trip', 'dad-in-home'] },
      }),
    );

    expect(refusal).toBeInstanceOf(ValidationFailed);
    const { errors } = refusal as ValidationFailed;
    expect(errors).toHaveLength(6);
    expect(errors).toEqual(
      expect.arrayContaining([
        { field: 'amount', code: 'amount_not_positive' },
        { field: 'note', code: 'note_too_long' },
        { field: 'happened_at', code: 'happened_at_in_future' },
        { field: 'category_id', code: 'category_not_in_group' },
        { field: 'payer_member_id', code: 'member_not_in_group' },
        { field: 'split', code: 'member_not_in_group' },
      ]),
    );
    expect(transactions.allRevisions()).toHaveLength(1);
  });

  /** Each edit fixes the first problem of the one before it. */
  it('says the first problem in this order: its revision, its Group, an unknown Category or Account, its fields, and a Closed Account', async () => {
    const { record, editAs, transactions } = await setUp();
    const id = await record();
    const closed = { accountId: 'old' };
    const invalid = { ...closed, amount: 0 };

    await expect(editAs('ana', id, { ...invalid, groupId: 'flat' }, 7)).rejects.toMatchObject({
      name: 'RevisionConflict',
      currentRevision: 1,
    });
    await expect(
      editAs('ana', id, { ...invalid, groupId: 'flat', categoryId: 'no-category' }),
    ).rejects.toMatchObject({ errors: [{ code: 'group_changed' }] });
    for (const unknown of [{ categoryId: 'cleo-eating-out' }, { accountId: 'savings' }]) {
      await expect(editAs('ana', id, { ...invalid, ...unknown })).rejects.toThrow(NotFound);
    }
    await expect(editAs('ana', id, invalid)).rejects.toThrow(ValidationFailed);
    await expect(editAs('ana', id, closed)).rejects.toThrow(AccountClosed);

    expect(transactions.allRevisions()).toHaveLength(1);
  });
});

describe('any mix of recording and editing', () => {
  /** Whose Book holds what this Member owes and is owed. */
  const ownerOf: Record<string, string> = {
    'ana-in-trip': 'ana',
    'ben-in-trip': 'ben',
    'dan-in-trip': 'dan',
    'ana-in-home': 'ana',
    'dad-in-home': 'dad-in-home',
  };

  it.each([1, 2, 3])(
    "keeps each person's Postings at zero, and the two Books of each pair mirrored, in mix %i",
    async (seed) => {
      const { record, editAs, transactions, books } = await setUp();
      const pick = pickerFrom(seed);
      const trip = ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'];
      const places = [
        { groupId: 'trip', categoryId: 'trip-groceries', members: trip },
        { groupId: 'home', categoryId: 'home-rent', members: ['ana-in-home', 'dad-in-home'] },
      ];
      const recorded: { id: string; place: (typeof places)[number]; revision: number }[] = [];
      for (let step = 0; step < 120; step++) {
        const old = step > 5 && pick([true, true, false]) ? pick(recorded) : undefined;
        const { members, ...group } = old?.place ?? pick(places);
        const userId = ownerOf[pick(members.filter((id) => id !== 'dad-in-home'))] ?? '';
        const payerMemberId = pick(members);
        const fields = {
          ...group,
          amount: pick([1, 100, 1000, 4567]),
          payerMemberId,
          accountId:
            userId === 'ana' && ownerOf[payerMemberId] === 'ana'
              ? pick([undefined, 'bank', 'cash'])
              : undefined,
          split: { kind: 'equal' as const, member_ids: members.slice(pick([0, 1])) },
          happenedAt: pick([undefined, BEFORE_OPENING, AFTER_OPENING]),
        };
        if (old === undefined) {
          recorded.push({
            id: await record(fields, userId),
            place: { ...group, members },
            revision: 1,
          });
          continue;
        }
        try {
          await editAs(userId, old.id, fields, old.revision);
          old.revision++;
        } catch (error) {
          // This Member never was a Party, and recorded nothing.
          if (!(error instanceof NotPermitted)) throw error;
        }
      }

      const revisions = transactions.allRevisions().map((revision) => ({ revision }));
      expect(revisions.length).toBeGreaterThan(80);
      expect(Math.max(...recorded.map(({ revision }) => revision))).toBeGreaterThan(3);
      for (const revision of revisions) {
        for (const sum of Object.values(bookSums(books, revision))) expect(sum).toBe(0);
      }
      const balances = balanceSums(books, revisions);
      const mirrored = Object.entries(balances).map(([key, sum]) => {
        const [owner, kind, otherMemberId = ''] = key.split(/:? /);
        const own = Object.keys(ownerOf).find(
          (id) => ownerOf[id] === owner && id.split('-in-')[1] === otherMemberId.split('-in-')[1],
        );
        return [`${ownerOf[otherMemberId] ?? ''}: ${kind ?? ''} ${own ?? ''}`, 0 - sum];
      });
      expect(Object.keys(balances)).toHaveLength(8);
      expect(Object.fromEntries(mirrored)).toEqual(balances);
    },
  );
});

/** Picks one of several values by a fixed sequence, so a run repeats. */
function pickerFrom(seed: number) {
  let state = seed;
  return <T>(values: readonly T[]): T => {
    state = (state * 48_271) % 2_147_483_647;
    const value = values[Math.floor((state / 2_147_483_647) * values.length)];
    return value as T;
  };
}
