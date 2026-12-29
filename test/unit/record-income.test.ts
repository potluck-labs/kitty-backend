import { describe, expect, it } from 'vitest';
import { RecordIncome } from '../../src/ledger/application/record-income.js';
import { AccountClosed, NotFound, ValidationFailed } from '../../src/shared/refusals.js';
import { NOW, OPENED_AT, usersWhoRecord } from '../support/users-who-record.js';

/** The Users of `usersWhoRecord`, with `record` for an Income of Ana's. */
async function setUp({ timeZone }: { timeZone?: string } = {}) {
  const world = await usersWhoRecord({ timeZone });
  const { users, books, transactions, getTransaction, ledger, unitOfWork, clock, random } = world;
  const recordIncome = new RecordIncome(
    users,
    books,
    transactions,
    getTransaction,
    unitOfWork,
    clock,
    random,
  );
  return {
    books,
    transactions,
    ledger,
    /** Ana records an Income of 240000, with these fields in place of the usual ones. */
    record: (fields: Partial<Parameters<RecordIncome['execute']>[0]> = {}) =>
      recordIncome.execute({
        userId: 'ana',
        amount: 240000,
        accountId: undefined,
        note: null,
        happenedAt: undefined,
        ...fields,
      }),
  };
}

describe('recording an Income', () => {
  it('goes into the Default Account when it names none', async () => {
    const { record, transactions } = await setUp();
    const happenedAt = new Date('2026-11-20T14:00:00.000Z');

    const income = await record({ note: 'salary november', happenedAt });

    const bank = {
      id: 'bank',
      name: 'Bank',
      isUntracked: false,
      isClosed: false,
      openedAt: OPENED_AT,
    };
    expect(income).toEqual({
      id: transactions.all()[0]?.id,
      kind: 'income',
      revision: 1,
      recordedBy: null,
      recordedAt: NOW,
      happenedAt,
      happenedOn: '2026-11-20',
      amount: 240000,
      note: 'salary november',
      account: bank,
      myAccount: bank,
      canChange: true,
      deletedAt: null,
    });
  });

  it('goes into the Account it names, and comes from the Income Ledger account', async () => {
    const { record, transactions, books } = await setUp();

    const income = await record({ accountId: 'cash' });

    expect(income).toMatchObject({ account: { id: 'cash', name: 'Cash' } });
    const [stored, ...others] = transactions.all();
    expect(others).toEqual([]);
    expect(
      stored?.revision.postings.map(({ ledgerAccountId, amount }) => ({ ledgerAccountId, amount })),
    ).toEqual([
      { ledgerAccountId: await books.ledgerAccountOf('cash'), amount: 240000 },
      { ledgerAccountId: books.bookOf('ana')?.incomeLedgerAccountId, amount: -240000 },
    ]);
  });

  it('counts in the balance of its Account only, and not in the opening balance', async () => {
    const { record, ledger } = await setUp();

    await record({ accountId: 'bank' });

    await expect(ledger.balancesOf(['bank', 'cash'])).resolves.toEqual(
      new Map([
        ['bank', { balance: 255000, openingBalance: 15000 }],
        ['cash', { balance: 2000, openingBalance: 2000 }],
      ]),
    );
  });

  describe('dated around the opening of Bank', () => {
    it('takes the amount back off Bank when it happened before', async () => {
      const { record, transactions, books, ledger } = await setUp();
      const happenedAt = new Date('2026-11-01T08:59:59.999Z');

      await expect(record({ happenedAt })).resolves.toMatchObject({ amount: 240000 });

      const bank = await books.ledgerAccountOf('bank');
      const book = books.bookOf('ana');
      expect(transactions.all()).toMatchObject([
        {
          revision: {
            postings: [
              { ledgerAccountId: bank, amount: 240000 },
              { ledgerAccountId: book?.incomeLedgerAccountId, amount: -240000 },
              { ledgerAccountId: bank, amount: -240000 },
              { ledgerAccountId: book?.correctionLedgerAccountId, amount: 240000 },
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
          new Map([['bank', { balance: 255000, openingBalance: 15000 }]]),
        );
      },
    );
  });

  it('has no Group, so no Member recorded it or wrote its revision', async () => {
    const { record, transactions } = await setUp();

    await record();

    expect(transactions.all()).toMatchObject([
      { groupId: null, recordedByMemberId: null, revision: { authorMemberId: null } },
    ]);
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

  it('is refused for a sender with no Default Account when it names no Account', async () => {
    const { record, transactions } = await setUp();

    await expect(record({ userId: 'cleo' })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: 'account_id', code: 'no_account' }],
    });

    expect(transactions.all()).toEqual([]);
  });

  it('is refused on Untracked money', async () => {
    const { record, transactions } = await setUp();

    await expect(record({ accountId: 'ana-untracked' })).rejects.toMatchObject({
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

  it.each([
    { timeZone: 'Europe/Lisbon', happenedOn: '2026-11-30' },
    { timeZone: 'Europe/Berlin', happenedOn: '2026-12-01' },
  ])(
    'has the Transaction date $happenedOn for a sender in $timeZone',
    async ({ timeZone, happenedOn }) => {
      const { record, transactions } = await setUp({ timeZone });
      const happenedAt = new Date('2026-11-30T23:30:00.000Z');

      await expect(record({ happenedAt })).resolves.toMatchObject({ happenedAt, happenedOn });

      expect(transactions.all()).toMatchObject([{ revision: { happenedAt, happenedOn } }]);
    },
  );

  it('happened now when it says no time', async () => {
    const { record } = await setUp();

    await expect(record({ happenedAt: undefined })).resolves.toMatchObject({
      recordedAt: NOW,
      happenedAt: NOW,
      happenedOn: '2026-12-25',
    });
  });

  it('may have happened up to 5 minutes after the clock', async () => {
    const { record, transactions } = await setUp();

    const happenedAt = new Date('2026-12-25T09:05:00.000Z');
    await expect(record({ happenedAt })).resolves.toMatchObject({ recordedAt: NOW, happenedAt });

    await expect(
      record({ happenedAt: new Date('2026-12-25T09:05:01.000Z') }),
    ).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: 'happened_at', code: 'happened_at_in_future' }],
    });
    expect(transactions.all()).toHaveLength(1);
  });

  it.each([0, -1])('is refused with the amount %i', async (amount) => {
    const { record, transactions } = await setUp();

    await expect(record({ amount })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: 'amount', code: 'amount_not_positive' }],
    });

    expect(transactions.all()).toEqual([]);
  });

  // An emoji is one character for the User and for Postgres, but two in a JavaScript string.
  it.each(['n', '💶'])('may have a Note of 200 characters, such as "%s"', async (character) => {
    const { record, transactions } = await setUp();

    const note = character.repeat(200);
    await expect(record({ note })).resolves.toMatchObject({ note });

    await expect(record({ note: character.repeat(201) })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: 'note', code: 'note_too_long' }],
    });
    expect(transactions.all()).toMatchObject([{ revision: { note } }]);
  });

  describe('that breaks several rules', () => {
    const invalid = {
      amount: 0,
      note: 'n'.repeat(201),
      happenedAt: new Date('2026-12-25T10:00:00.000Z'),
    };

    it.each([
      { userId: 'ana', accountId: 'ana-untracked', code: 'account_is_untracked' },
      { userId: 'cleo', accountId: undefined, code: 'no_account' },
    ])('is refused with every field that fails, next to $code', async ({ code, ...sent }) => {
      const { record } = await setUp();

      const refusal = await record({ ...sent, ...invalid }).catch((error: unknown) => error);

      expect(refusal).toBeInstanceOf(ValidationFailed);
      const { errors } = refusal as ValidationFailed;
      expect(errors).toHaveLength(4);
      expect(errors).toEqual(
        expect.arrayContaining([
          { field: 'amount', code: 'amount_not_positive' },
          { field: 'note', code: 'note_too_long' },
          { field: 'happened_at', code: 'happened_at_in_future' },
          { field: 'account_id', code },
        ]),
      );
    });

    it('is refused first for an Account the sender does not have, then for its fields, then for a Closed Account', async () => {
      const { record } = await setUp();

      await expect(record({ accountId: 'savings', ...invalid })).rejects.toThrow(NotFound);
      await expect(record({ accountId: 'old', ...invalid })).rejects.toThrow(ValidationFailed);
      await expect(record({ accountId: 'old' })).rejects.toThrow(AccountClosed);
    });
  });
});
