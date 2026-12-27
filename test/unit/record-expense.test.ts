import { describe, expect, it } from 'vitest';
import { NotBuilt } from '../../src/shared/not-built.js';
import { RecordExpense } from '../../src/ledger/application/record-expense.js';
import { AccountClosed, NotFound, ValidationFailed } from '../../src/shared/refusals.js';
import { NOW, OPENED_AT, usersWhoRecord } from '../support/users-who-record.js';

/** The Users of `usersWhoRecord`, with `record` for an Expense in a Personal Group. */
async function setUp({ timeZone }: { timeZone?: string } = {}) {
  const world = await usersWhoRecord({ timeZone });
  const { users, groups, categories, books, transactions, unitOfWork, clock, random } = world;
  const recordExpense = new RecordExpense(
    users,
    groups,
    categories,
    books,
    transactions,
    unitOfWork,
    clock,
    random,
  );
  /**
   * This User spends 450 on Eating out in their Personal Group, and the Share is all theirs, with
   * these fields in place of the usual ones.
   */
  const recordBy = (
    userId: 'ana' | 'cleo',
    fields: Partial<Parameters<RecordExpense['execute']>[0]> = {},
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
      ...fields,
    });
  return {
    ...world,
    recordBy,
    record: (fields?: Parameters<typeof recordBy>[1]) => recordBy('ana', fields),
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

  // Postings between Members come in milestone 4. Until then, nothing wrong may be stored.
  describe('with another Member', () => {
    const inFlat = { groupId: 'flat', categoryId: 'flat-rent', payerMemberId: 'ana-in-flat' };

    it.each([
      {
        who: 'who paid it',
        fields: {
          payerMemberId: 'ben-in-flat',
          split: { kind: 'equal', member_ids: ['ana-in-flat'] },
        } as const,
      },
      {
        who: 'who has a Share',
        fields: { split: { kind: 'equal', member_ids: ['ana-in-flat', 'ben-in-flat'] } } as const,
      },
      {
        who: 'who has the only Share',
        fields: { split: { kind: 'equal', member_ids: ['ben-in-flat'] } } as const,
      },
    ])('$who is not built yet, and stores nothing', async ({ fields }) => {
      const { record, transactions, books } = await setUp();

      await expect(record({ ...inFlat, ...fields })).rejects.toThrow(NotBuilt);

      expect(transactions.all()).toEqual([]);
      expect(books.categoryTotalOf('ana', 'flat-rent')).toBeUndefined();
    });

    it.each([
      { who: 'who paid it', payerMemberId: 'dad-in-home', member_ids: ['ana-in-home'] },
      {
        who: 'who has a Share',
        payerMemberId: 'ana-in-home',
        member_ids: ['ana-in-home', 'dad-in-home'],
      },
      {
        who: 'who is Payer and has the only Share',
        payerMemberId: 'dad-in-home',
        member_ids: ['dad-in-home'],
      },
    ])('a Placeholder Member $who, is not built yet', async ({ payerMemberId, member_ids }) => {
      const { record, transactions } = await setUp();
      const inHome = { groupId: 'home', categoryId: 'home-rent' };

      await expect(
        record({ ...inHome, payerMemberId, split: { kind: 'equal', member_ids } }),
      ).rejects.toThrow(NotBuilt);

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
          { field: 'account_id', code: 'account_is_untracked' },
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

      await expect(record({ ...invalid, accountId: 'old' })).rejects.toThrow(ValidationFailed);
    });
  });
});
