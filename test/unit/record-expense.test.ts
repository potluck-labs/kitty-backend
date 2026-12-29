import { describe, expect, it } from 'vitest';
import {
  RecordExpense,
  type RecordExpenseRequest,
} from '../../src/ledger/application/record-expense.js';
import type { Transaction } from '../../src/ledger/domain/transaction.js';
import type { Id } from '../../src/shared/ids.js';
import type { Random } from '../../src/shared/random.js';
import { AccountClosed, NotFound, ValidationFailed } from '../../src/shared/refusals.js';
import { countingRandom, type InMemoryBooks } from '../support/fakes.js';
import { NOW, OPENED_AT, usersWhoRecord } from '../support/users-who-record.js';

/**
 * The Users of `usersWhoRecord`, with `record` for an Expense in a Personal Group, and
 * `recordInTrip` for one in the Group `trip`.
 */
async function setUp({
  timeZone,
  random: givenRandom,
}: { timeZone?: string; random?: Random } = {}) {
  const world = await usersWhoRecord({ timeZone, random: givenRandom });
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
  /**
   * This User spends 450 on Eating out in their Personal Group, and the Share is all theirs, with
   * these fields in place of the usual ones.
   */
  const recordBy = (
    userId: 'ana' | 'ben' | 'cleo' | 'dan',
    fields: Partial<RecordExpenseRequest> = {},
  ) =>
    recordExpense.execute({
      userId,
      amount: 450,
      groupId: `${userId}-personal`,
      categoryId: `${userId}-eating-out`,
      payerMemberId: `${userId}-member`,
      accountId: undefined,
      split: { kind: 'equal', member_ids: [`${userId}-member`] },
      merchant: null,
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
      ...fields,
    });
  /** This User pays an Expense on Groceries in the Group `trip`. */
  const recordInTrip = (
    userId: 'ana' | 'ben' | 'dan',
    fields: Pick<RecordExpenseRequest, 'amount' | 'split'> & Partial<RecordExpenseRequest>,
  ) =>
    recordBy(userId, {
      groupId: 'trip',
      categoryId: 'trip-groceries',
      payerMemberId: `${userId}-in-trip`,
      ...fields,
    });
  return {
    ...world,
    recordBy,
    recordInTrip,
    record: (fields?: Parameters<typeof recordBy>[1]) => recordBy('ana', fields),
    /** The Postings of each Transaction, the oldest first, as `postingsByBook` gives them. */
    postings: () => world.transactions.all().map((stored) => postingsByBook(world.books, stored)),
  };
}

/**
 * The Postings of a Transaction by whose Book they are in, each as what its Ledger account holds
 * and its amount, such as `account bank: -450`, in alphabetical order.
 */
function postingsByBook(books: InMemoryBooks, { revision }: Transaction): Record<Id, string[]> {
  const byBook: Record<Id, string[]> = {};
  for (const { ledgerAccountId, amount } of revision.postings) {
    const { ownerId, holds } = books.describe(ledgerAccountId);
    (byBook[ownerId] ??= []).push(`${holds}: ${String(amount)}`);
  }
  for (const postings of Object.values(byBook)) postings.sort();
  return byBook;
}

/** The sum of these amounts for each key. */
function sums<T extends { readonly amount: number }>(
  amounts: readonly T[],
  keyOf: (item: T) => string,
): Record<string, number> {
  const totals: Record<string, number> = {};
  for (const item of amounts) totals[keyOf(item)] = (totals[keyOf(item)] ?? 0) + item.amount;
  return totals;
}

/**
 * A random source whose draws for a leftover cent all give this number. An id takes other bytes,
 * and every id is still another one.
 */
function drawing(drawn: number): Random {
  const forIds = countingRandom();
  return {
    bytes: (length) => (length === 4 ? Uint8Array.of(0, 0, 0, drawn) : forIds.bytes(length)),
  };
}

describe('recording an Expense', () => {
  it('shows who paid and recorded it, what it was for, and the one Share of the whole amount', async () => {
    const { record, transactions } = await setUp();
    const happenedAt = new Date('2026-11-20T14:00:00.000Z');

    const expense = await record({ merchant: 'lidl', note: 'team lunch', happenedAt });

    const ana = expect.objectContaining({ id: 'ana-member', name: 'Ana' }) as unknown;
    expect(expense).toEqual({
      id: transactions.all()[0]?.id,
      kind: 'expense',
      revision: 1,
      group: expect.objectContaining({ id: 'ana-personal', name: 'Personal' }) as unknown,
      recordedBy: ana,
      recordedAt: NOW,
      happenedAt,
      happenedOn: '2026-11-20',
      amount: 450,
      category: expect.objectContaining({ id: 'ana-eating-out', name: 'Eating out' }) as unknown,
      payer: ana,
      merchant: 'lidl',
      note: 'team lunch',
      split: { kind: 'equal', member_ids: ['ana-member'] },
      shares: [{ member: ana, amount: 450 }],
      myAccount: {
        id: 'bank',
        name: 'Bank',
        isUntracked: false,
        isClosed: false,
        openedAt: OPENED_AT,
      },
      canChange: true,
      deletedAt: null,
    });
  });

  it("takes the amount from the Account and puts the Share on the sender's Category total", async () => {
    const { record, transactions, books } = await setUp();

    await record();

    const [stored, ...others] = transactions.all();
    expect(others).toEqual([]);
    expect(
      stored?.revision.postings.map(({ ledgerAccountId, amount }) => ({ ledgerAccountId, amount })),
    ).toEqual([
      { ledgerAccountId: books.categoryTotalOf('ana', 'ana-eating-out'), amount: 450 },
      { ledgerAccountId: await books.ledgerAccountOf('bank'), amount: -450 },
    ]);
  });

  describe('dated around the opening of Bank', () => {
    it('gives the amount back to Bank when it happened before', async () => {
      const { record, transactions, books, ledger } = await setUp();
      const happenedAt = new Date('2026-11-01T08:59:59.999Z');

      await expect(record({ happenedAt })).resolves.toMatchObject({ amount: 450 });

      const bank = await books.ledgerAccountOf('bank');
      const correction = books.bookOf('ana')?.correctionLedgerAccountId;
      expect(transactions.all()).toMatchObject([
        {
          revision: {
            postings: [
              { ledgerAccountId: books.categoryTotalOf('ana', 'ana-eating-out'), amount: 450 },
              { ledgerAccountId: bank, amount: -450 },
              { ledgerAccountId: bank, amount: 450 },
              { ledgerAccountId: correction, amount: -450 },
            ],
          },
        },
      ]);
      await expect(ledger.balancesOf(['bank'])).resolves.toEqual(
        new Map([['bank', { balance: 15000, openingBalance: 15000 }]]),
      );
    });

    it.each(['2026-11-01T09:00:00.000Z', '2026-11-01T09:00:00.001Z'])(
      'has no correction when it happened at the opening or after it, at %s',
      async (happenedAt) => {
        const { record, transactions, ledger } = await setUp();

        await record({ happenedAt: new Date(happenedAt) });

        expect(transactions.all()[0]?.revision.postings).toHaveLength(2);
        await expect(ledger.balancesOf(['bank'])).resolves.toEqual(
          new Map([['bank', { balance: 14550, openingBalance: 15000 }]]),
        );
      },
    );
  });

  it('adds a second Expense to the same Category total', async () => {
    const { record, transactions } = await setUp();

    await record();
    await record({ amount: 50 });

    const totals = transactions
      .all()
      .map(({ revision }) => revision.postings.find(({ amount }) => amount > 0)?.ledgerAccountId);
    expect(totals).toHaveLength(2);
    expect(new Set(totals).size).toBe(1);
  });

  it('is stored with its Group, the Member who recorded it, and its own fields', async () => {
    const { record, transactions } = await setUp();

    await record({ merchant: 'lidl' });

    expect(transactions.all()).toMatchObject([
      {
        kind: 'expense',
        groupId: 'ana-personal',
        recordedByMemberId: 'ana-member',
        revision: {
          authorMemberId: 'ana-member',
          categoryId: 'ana-eating-out',
          merchant: 'lidl',
          split: { kind: 'equal', member_ids: ['ana-member'] },
        },
      },
    ]);
  });

  it("has the Transaction date of the sender's time zone", async () => {
    const { record } = await setUp({ timeZone: 'Europe/Lisbon' });
    const happenedAt = new Date('2026-11-30T23:30:00.000Z');

    await expect(record({ happenedAt })).resolves.toMatchObject({ happenedOn: '2026-11-30' });
  });

  describe('from an Account', () => {
    it('comes from the Default Account when it names none', async () => {
      const { record, ledger } = await setUp();

      await expect(record()).resolves.toMatchObject({ myAccount: { id: 'bank' } });

      await expect(ledger.balancesOf(['bank', 'cash'])).resolves.toEqual(
        new Map([
          ['bank', { balance: 14550, openingBalance: 15000 }],
          ['cash', { balance: 2000, openingBalance: 2000 }],
        ]),
      );
    });

    it('comes from the Account it names', async () => {
      const { record, ledger } = await setUp();

      await expect(record({ accountId: 'cash' })).resolves.toMatchObject({
        myAccount: { id: 'cash', name: 'Cash' },
      });

      await expect(ledger.balancesOf(['bank', 'cash'])).resolves.toEqual(
        new Map([
          ['bank', { balance: 15000, openingBalance: 15000 }],
          ['cash', { balance: 1550, openingBalance: 2000 }],
        ]),
      );
    });

    it('comes from Untracked money when the sender has no Default Account', async () => {
      const { recordBy, ledger } = await setUp();

      await expect(recordBy('cleo')).resolves.toMatchObject({
        amount: 450,
        myAccount: { id: 'cleo-untracked', isUntracked: true, isClosed: false },
      });
      await recordBy('cleo', { amount: 50 });

      await expect(ledger.balancesOf(['cleo-untracked'])).resolves.toEqual(
        new Map([['cleo-untracked', { balance: -500, openingBalance: null }]]),
      );
    });

    it('has no correction on Untracked money, which has no opening, however old it is', async () => {
      const { recordBy, transactions, ledger } = await setUp();

      await recordBy('cleo', { happenedAt: new Date('2020-01-01T09:00:00.000Z') });

      expect(transactions.all()[0]?.revision.postings).toHaveLength(2);
      await expect(ledger.balancesOf(['cleo-untracked'])).resolves.toEqual(
        new Map([['cleo-untracked', { balance: -450, openingBalance: null }]]),
      );
    });

    it.each([
      { whose: 'another User has', accountId: 'savings' },
      { whose: 'is the Untracked money of another User', accountId: 'ben-untracked' },
      { whose: 'the sender deleted', accountId: 'gone' },
      { whose: 'nobody has', accountId: 'no-such-account' },
    ])('finds no Account that $whose', async ({ accountId }) => {
      const { record, transactions } = await setUp();

      await expect(record({ accountId })).rejects.toThrow(NotFound);

      expect(transactions.all()).toEqual([]);
    });

    it('is refused when it names Untracked money', async () => {
      const { recordBy, transactions } = await setUp();

      await expect(recordBy('cleo', { accountId: 'cleo-untracked' })).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field: 'account_id', code: 'account_is_untracked' }],
      });

      expect(transactions.all()).toEqual([]);
    });

    it('is refused on a Closed Account', async () => {
      const { record, transactions } = await setUp();

      await expect(record({ accountId: 'old' })).rejects.toThrow(AccountClosed);

      expect(transactions.all()).toEqual([]);
    });
  });

  describe('in a Group', () => {
    it.each([
      { which: 'where the sender is not a current Member', groupId: 'ben-personal' },
      { which: 'that does not exist', groupId: 'no-such-group' },
    ])('is not found $which', async ({ groupId }) => {
      const { record, transactions } = await setUp();

      await expect(record({ groupId })).rejects.toThrow(NotFound);

      expect(transactions.all()).toEqual([]);
    });

    it("is refused with a Category of another of the sender's Groups", async () => {
      const { record, transactions } = await setUp();

      await expect(record({ categoryId: 'flat-rent' })).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field: 'category_id', code: 'category_not_in_group' }],
      });

      expect(transactions.all()).toEqual([]);
    });

    it.each([
      { which: 'of a Group where the sender is not a Member', categoryId: 'ben-eating-out' },
      { which: 'that does not exist', categoryId: 'no-such-category' },
    ])('finds no Category $which', async ({ categoryId }) => {
      const { record, transactions } = await setUp();

      await expect(record({ categoryId })).rejects.toThrow(NotFound);

      expect(transactions.all()).toEqual([]);
    });

    it.each([
      { who: 'who is in no Group with the sender', payerMemberId: 'cleo-member' },
      { who: "of another of the sender's Groups", payerMemberId: 'ana-in-flat' },
      { who: 'who does not exist', payerMemberId: 'no-such-member' },
    ])('is refused with a Payer $who', async ({ payerMemberId }) => {
      const { record, transactions } = await setUp();

      await expect(record({ payerMemberId })).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field: 'payer_member_id', code: 'member_not_in_group' }],
      });

      expect(transactions.all()).toEqual([]);
    });

    it('is refused with a Split that names someone who is not a Member', async () => {
      const { record, transactions } = await setUp();

      await expect(
        record({ split: { kind: 'equal', member_ids: ['ana-member', 'ben-member'] } }),
      ).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field: 'split', code: 'member_not_in_group' }],
      });

      expect(transactions.all()).toEqual([]);
    });
  });

  describe('that other Members share', () => {
    it("puts each Share on its Member's Category total, and what they owe in both Books", async () => {
      const { recordInTrip, postings } = await setUp();

      await recordInTrip('ana', {
        amount: 3690,
        split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'] },
      });

      expect(postings()).toEqual([
        {
          ana: [
            'account bank: -3690',
            'category trip-groceries: 1230',
            'shared ben-in-trip: 1230',
            'shared dan-in-trip: 1230',
          ],
          ben: ['category trip-groceries: 1230', 'shared ana-in-trip: -1230'],
          dan: ['category trip-groceries: 1230', 'shared ana-in-trip: -1230'],
        },
      ]);
    });

    it('gives each Member the exact Share they have', async () => {
      const { recordInTrip, postings } = await setUp();

      await recordInTrip('ana', {
        amount: 3690,
        split: {
          kind: 'exact',
          shares: [
            { member_id: 'dan-in-trip', amount: 2000 },
            { member_id: 'ana-in-trip', amount: 1590 },
            { member_id: 'ben-in-trip', amount: 100 },
          ],
        },
      });

      expect(postings()).toEqual([
        {
          ana: [
            'account bank: -3690',
            'category trip-groceries: 1590',
            'shared ben-in-trip: 100',
            'shared dan-in-trip: 2000',
          ],
          ben: ['category trip-groceries: 100', 'shared ana-in-trip: -100'],
          dan: ['category trip-groceries: 2000', 'shared ana-in-trip: -2000'],
        },
      ]);
    });

    it('gives each Member their percentage', async () => {
      const { recordInTrip, postings } = await setUp();

      await recordInTrip('ana', {
        amount: 10000,
        split: {
          kind: 'percent',
          shares: [
            { member_id: 'ana-in-trip', percent: 50 },
            { member_id: 'ben-in-trip', percent: 33.33 },
            { member_id: 'dan-in-trip', percent: 16.67 },
          ],
        },
      });

      expect(postings()).toEqual([
        {
          ana: [
            'account bank: -10000',
            'category trip-groceries: 5000',
            'shared ben-in-trip: 3333',
            'shared dan-in-trip: 1667',
          ],
          ben: ['category trip-groceries: 3333', 'shared ana-in-trip: -3333'],
          dan: ['category trip-groceries: 1667', 'shared ana-in-trip: -1667'],
        },
      ]);
    });

    it('puts nothing on a Category total of a Payer outside the Split', async () => {
      const { recordInTrip, postings } = await setUp();

      const expense = await recordInTrip('ana', {
        amount: 900,
        split: { kind: 'equal', member_ids: ['ben-in-trip', 'dan-in-trip'] },
      });

      expect(expense).toMatchObject({
        payer: { id: 'ana-in-trip' },
        shares: [
          { member: { id: 'ben-in-trip' }, amount: 450 },
          { member: { id: 'dan-in-trip' }, amount: 450 },
        ],
        myAccount: { id: 'bank' },
      });
      expect(postings()).toEqual([
        {
          ana: ['account bank: -900', 'shared ben-in-trip: 450', 'shared dan-in-trip: 450'],
          ben: ['category trip-groceries: 450', 'shared ana-in-trip: -450'],
          dan: ['category trip-groceries: 450', 'shared ana-in-trip: -450'],
        },
      ]);
    });

    it("writes a Placeholder Member's Share into a Book of its own", async () => {
      const { record, postings, books } = await setUp();

      await record({
        amount: 45000,
        groupId: 'home',
        categoryId: 'home-rent',
        payerMemberId: 'ana-in-home',
        split: { kind: 'equal', member_ids: ['ana-in-home', 'dad-in-home'] },
      });

      expect(postings()).toEqual([
        {
          ana: ['account bank: -45000', 'category home-rent: 22500', 'shared dad-in-home: 22500'],
          'dad-in-home': ['category home-rent: 22500', 'shared ana-in-home: -22500'],
        },
      ]);
      expect(books.bookOf('dad-in-home')?.owner).toEqual({
        kind: 'placeholder_member',
        id: 'dad-in-home',
      });
    });

    it('writes nothing for a Member whose Share is zero', async () => {
      const { recordInTrip, postings, books } = await setUp();

      const expense = await recordInTrip('ana', {
        amount: 500,
        split: {
          kind: 'exact',
          shares: [
            { member_id: 'ana-in-trip', amount: 0 },
            { member_id: 'ben-in-trip', amount: 500 },
            { member_id: 'dan-in-trip', amount: 0 },
          ],
        },
      });

      expect(expense).toMatchObject({
        shares: [{ member: { id: 'ben-in-trip' }, amount: 500 }],
      });
      expect(postings()).toEqual([
        {
          ana: ['account bank: -500', 'shared ben-in-trip: 500'],
          ben: ['category trip-groceries: 500', 'shared ana-in-trip: -500'],
        },
      ]);
      expect(books.bookOf('dan')).toBeUndefined();
    });

    it.each([
      { drawn: 0, who: 'Ana', ana: 34, ben: 33, dan: 33 },
      { drawn: 1, who: 'Ben', ana: 33, ben: 34, dan: 33 },
      { drawn: 2, who: 'Dan', ana: 33, ben: 33, dan: 34 },
    ])(
      'gives the leftover cent to $who when the random source picks them',
      async ({ drawn, ana, ben, dan }) => {
        const { recordInTrip, postings } = await setUp({ random: drawing(drawn) });

        await recordInTrip('ana', {
          amount: 100,
          split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'] },
        });

        expect(postings()).toEqual([
          {
            ana: [
              'account bank: -100',
              `category trip-groceries: ${String(ana)}`,
              `shared ben-in-trip: ${String(ben)}`,
              `shared dan-in-trip: ${String(dan)}`,
            ],
            ben: [`category trip-groceries: ${String(ben)}`, `shared ana-in-trip: -${String(ben)}`],
            dan: [`category trip-groceries: ${String(dan)}`, `shared ana-in-trip: -${String(dan)}`],
          },
        ]);
      },
    );

    it("corrects only the Payer's Account when it happened before that opened", async () => {
      const { recordInTrip, postings, ledger } = await setUp();

      await recordInTrip('ana', {
        amount: 3690,
        split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'] },
        happenedAt: new Date('2026-10-20T09:00:00.000Z'),
      });

      expect(postings()).toEqual([
        {
          ana: [
            'account bank: -3690',
            'account bank: 3690',
            'category trip-groceries: 1230',
            'correction: -3690',
            'shared ben-in-trip: 1230',
            'shared dan-in-trip: 1230',
          ],
          ben: ['category trip-groceries: 1230', 'shared ana-in-trip: -1230'],
          dan: ['category trip-groceries: 1230', 'shared ana-in-trip: -1230'],
        },
      ]);
      await expect(ledger.balancesOf(['bank'])).resolves.toEqual(
        new Map([['bank', { balance: 15000, openingBalance: 15000 }]]),
      );
    });

    it('keeps every Book at zero on each revision, and the Books of each pair mirrored', async () => {
      const { recordInTrip, recordBy, books, transactions } = await setUp();

      await recordInTrip('ana', {
        amount: 3690,
        split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'] },
      });
      await recordInTrip('ben', {
        amount: 1000,
        split: {
          kind: 'exact',
          shares: [
            { member_id: 'ana-in-trip', amount: 700 },
            { member_id: 'ben-in-trip', amount: 300 },
          ],
        },
      });
      await recordInTrip('dan', {
        amount: 2000,
        split: {
          kind: 'percent',
          shares: [
            { member_id: 'ana-in-trip', percent: 25 },
            { member_id: 'ben-in-trip', percent: 75 },
          ],
        },
      });
      await recordInTrip('ana', {
        amount: 450,
        split: { kind: 'equal', member_ids: ['ben-in-trip'] },
        happenedAt: new Date('2026-10-20T09:00:00.000Z'),
      });
      await recordBy('ben', {
        amount: 600,
        groupId: 'flat',
        categoryId: 'flat-rent',
        payerMemberId: 'ben-in-flat',
        split: { kind: 'equal', member_ids: ['ana-in-flat'] },
      });
      await recordInTrip('ana', {
        amount: 600,
        payerMemberId: 'dan-in-trip',
        split: { kind: 'equal', member_ids: ['ben-in-trip', 'dan-in-trip'] },
      });
      await recordBy('ana', {
        amount: 1000,
        groupId: 'home',
        categoryId: 'home-rent',
        payerMemberId: 'dad-in-home',
        split: { kind: 'equal', member_ids: ['ana-in-home', 'dad-in-home'] },
      });

      const revisions = transactions.all().map(({ revision }) =>
        revision.postings.map(({ ledgerAccountId, amount }) => ({
          ...books.describe(ledgerAccountId),
          amount,
        })),
      );
      expect(revisions.map((postings) => sums(postings, ({ ownerId }) => ownerId))).toEqual([
        { ana: 0, ben: 0, dan: 0 },
        { ana: 0, ben: 0 },
        { ana: 0, ben: 0, dan: 0 },
        { ana: 0, ben: 0 },
        { ana: 0, ben: 0 },
        { ben: 0, dan: 0 },
        { ana: 0, 'dad-in-home': 0 },
      ]);
      const owed = revisions.flat().filter(({ holds }) => holds.startsWith('shared '));
      expect(sums(owed, ({ ownerId, holds }) => `${ownerId}: ${holds}`)).toEqual({
        'ana: shared ben-in-trip': 980,
        'ben: shared ana-in-trip': -980,
        'ana: shared dan-in-trip': 730,
        'dan: shared ana-in-trip': -730,
        'dan: shared ben-in-trip': 1800,
        'ben: shared dan-in-trip': -1800,
        'ben: shared ana-in-flat': 600,
        'ana: shared ben-in-flat': -600,
        'dad-in-home: shared ana-in-home': 500,
        'ana: shared dad-in-home': -500,
      });
    });
  });

  describe('that another Member paid', () => {
    it("takes the amount from the Payer's Untracked money, though they have a Default Account", async () => {
      const { recordInTrip, postings, ledger } = await setUp();

      const expense = await recordInTrip('ana', {
        amount: 3690,
        payerMemberId: 'ben-in-trip',
        split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'] },
      });

      expect(expense).toMatchObject({
        recordedBy: { id: 'ana-in-trip' },
        payer: { id: 'ben-in-trip' },
        myAccount: null,
        canChange: true,
      });
      expect(postings()).toEqual([
        {
          ana: ['category trip-groceries: 1230', 'shared ben-in-trip: -1230'],
          ben: [
            'account ben-untracked: -3690',
            'category trip-groceries: 1230',
            'shared ana-in-trip: 1230',
            'shared dan-in-trip: 1230',
          ],
          dan: ['category trip-groceries: 1230', 'shared ben-in-trip: -1230'],
        },
      ]);
      await expect(ledger.balancesOf(['bank', 'savings', 'ben-untracked'])).resolves.toEqual(
        new Map([
          ['bank', { balance: 15000, openingBalance: 15000 }],
          ['savings', { balance: 0, openingBalance: 0 }],
          ['ben-untracked', { balance: -3690, openingBalance: null }],
        ]),
      );
    });

    it("takes the amount from a Placeholder Member's own Untracked money", async () => {
      const { record, postings } = await setUp();

      const expense = await record({
        amount: 45000,
        groupId: 'home',
        categoryId: 'home-rent',
        payerMemberId: 'dad-in-home',
        split: { kind: 'equal', member_ids: ['ana-in-home', 'dad-in-home'] },
      });

      expect(expense).toMatchObject({ payer: { id: 'dad-in-home', name: 'Dad' }, myAccount: null });
      expect(postings()).toEqual([
        {
          ana: ['category home-rent: 22500', 'shared dad-in-home: -22500'],
          'dad-in-home': [
            'account dad-untracked: -45000',
            'category home-rent: 22500',
            'shared ana-in-home: 22500',
          ],
        },
      ]);
    });

    it('puts nothing in the Book of a sender who has no Share', async () => {
      const { recordInTrip, postings } = await setUp();

      const expense = await recordInTrip('ana', {
        amount: 900,
        payerMemberId: 'ben-in-trip',
        split: { kind: 'equal', member_ids: ['ben-in-trip', 'dan-in-trip'] },
      });

      expect(expense).toMatchObject({
        recordedBy: { id: 'ana-in-trip' },
        myAccount: null,
        canChange: true,
      });
      expect(postings()).toEqual([
        {
          ben: [
            'account ben-untracked: -900',
            'category trip-groceries: 450',
            'shared dan-in-trip: 450',
          ],
          dan: ['category trip-groceries: 450', 'shared ben-in-trip: -450'],
        },
      ]);
    });

    it("has no correction when it happened before the Payer's Accounts opened", async () => {
      const { recordInTrip, postings } = await setUp();

      await recordInTrip('ana', {
        amount: 450,
        payerMemberId: 'ben-in-trip',
        split: { kind: 'equal', member_ids: ['ana-in-trip'] },
        happenedAt: new Date('2020-01-01T09:00:00.000Z'),
      });

      expect(postings()).toEqual([
        {
          ana: ['category trip-groceries: 450', 'shared ben-in-trip: -450'],
          ben: ['account ben-untracked: -450', 'shared ana-in-trip: 450'],
        },
      ]);
    });

    it("has the Transaction date of the sender's time zone, not the Payer's", async () => {
      // Ana records it at 23:30 in Lisbon. For Ben, in Berlin, it is 1 December already.
      const { recordInTrip, transactions } = await setUp({ timeZone: 'Europe/Lisbon' });

      const expense = await recordInTrip('ana', {
        amount: 450,
        payerMemberId: 'ben-in-trip',
        split: { kind: 'equal', member_ids: ['ana-in-trip', 'ben-in-trip'] },
        happenedAt: new Date('2026-11-30T23:30:00.000Z'),
      });

      expect(expense.happenedOn).toBe('2026-11-30');
      expect(transactions.all()).toMatchObject([{ revision: { happenedOn: '2026-11-30' } }]);
    });

    it.each([
      { which: 'an open Account', accountId: 'cash' },
      { which: 'a Closed Account', accountId: 'old' },
      { which: 'Untracked money', accountId: 'ana-untracked' },
    ])('is refused when the sender names $which of theirs', async ({ accountId }) => {
      const { recordInTrip, transactions } = await setUp();

      await expect(
        recordInTrip('ana', {
          amount: 450,
          payerMemberId: 'ben-in-trip',
          split: { kind: 'equal', member_ids: ['ana-in-trip'] },
          accountId,
        }),
      ).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field: 'account_id', code: 'sender_has_no_side' }],
      });

      expect(transactions.all()).toEqual([]);
    });

    it.each([
      { whose: 'the Payer has', accountId: 'savings' },
      { whose: 'is the Untracked money of the Payer', accountId: 'ben-untracked' },
      { whose: 'the sender deleted', accountId: 'gone' },
    ])('finds no Account that $whose', async ({ accountId }) => {
      const { recordInTrip, transactions } = await setUp();

      await expect(
        recordInTrip('ana', {
          amount: 450,
          payerMemberId: 'ben-in-trip',
          split: { kind: 'equal', member_ids: ['ana-in-trip'] },
          accountId,
        }),
      ).rejects.toThrow(NotFound);

      expect(transactions.all()).toEqual([]);
    });
  });

  describe('that breaks several rules', () => {
    const invalid = {
      amount: 0,
      note: 'n'.repeat(201),
      happenedAt: new Date('2026-12-25T10:00:00.000Z'),
      categoryId: 'flat-rent',
      payerMemberId: 'ben-member',
      split: { kind: 'exact', shares: [{ member_id: 'ana-member', amount: 450 }] },
    } as const;

    it('is refused with every field that fails', async () => {
      const { record } = await setUp();

      const refusal = await record({ ...invalid, accountId: 'ana-untracked' }).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(ValidationFailed);
      const { errors } = refusal as ValidationFailed;
      expect(errors).toHaveLength(7);
      expect(errors).toEqual(
        expect.arrayContaining([
          { field: 'amount', code: 'amount_not_positive' },
          { field: 'note', code: 'note_too_long' },
          { field: 'happened_at', code: 'happened_at_in_future' },
          { field: 'category_id', code: 'category_not_in_group' },
          { field: 'payer_member_id', code: 'member_not_in_group' },
          { field: 'split', code: 'split_does_not_add_up' },
          { field: 'account_id', code: 'sender_has_no_side' },
        ]),
      );
    });

    it.each([
      { what: 'a Group', field: { groupId: 'ben-personal' } },
      { what: 'a Category', field: { categoryId: 'ben-eating-out' } },
      { what: 'an Account', field: { accountId: 'savings' } },
    ])('is refused first for $what the sender does not see', async ({ field }) => {
      const { record } = await setUp();

      await expect(record({ ...invalid, accountId: 'old', ...field })).rejects.toThrow(NotFound);
    });

    it('is refused for its fields before its Closed Account', async () => {
      const { record } = await setUp();

      await expect(
        record({ ...invalid, payerMemberId: 'ana-member', accountId: 'old' }),
      ).rejects.toThrow(ValidationFailed);
    });
  });
});
