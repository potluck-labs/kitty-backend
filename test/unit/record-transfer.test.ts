import { describe, expect, it } from 'vitest';
import { RecordTransfer } from '../../src/ledger/application/record-transfer.js';
import { AccountClosed, NotFound, ValidationFailed } from '../../src/shared/refusals.js';
import { CASH_OPENED_AT, NOW, OPENED_AT, usersWhoRecord } from '../support/users-who-record.js';

/** The Users of `usersWhoRecord`, with `record` for a Transfer of Ana's. */
async function setUp({ timeZone }: { timeZone?: string } = {}) {
  const world = await usersWhoRecord({ timeZone });
  const { users, books, transactions, getTransaction, ledger, unitOfWork, clock, random } = world;
  const recordTransfer = new RecordTransfer(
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
    /** Ana moves 4000 from Bank to Cash, with these fields in place of the usual ones. */
    record: (fields: Partial<Parameters<RecordTransfer['execute']>[0]> = {}) =>
      recordTransfer.execute({
        userId: 'ana',
        amount: 4000,
        fromAccountId: 'bank',
        toAccountId: 'cash',
        note: null,
        happenedAt: undefined,
        ...fields,
      }),
  };
}

describe('recording a Transfer', () => {
  it('shows both Accounts, and the one the money left as the side of the sender', async () => {
    const { record, transactions } = await setUp();
    const happenedAt = new Date('2026-11-20T14:00:00.000Z');

    const transfer = await record({ note: 'for the market', happenedAt });

    const open = { isUntracked: false, isClosed: false };
    const bank = { id: 'bank', name: 'Bank', ...open, openedAt: OPENED_AT };
    expect(transfer).toEqual({
      id: transactions.all()[0]?.id,
      kind: 'transfer',
      revision: 1,
      recordedBy: null,
      recordedAt: NOW,
      happenedAt,
      happenedOn: '2026-11-20',
      amount: 4000,
      note: 'for the market',
      fromAccount: bank,
      toAccount: { id: 'cash', name: 'Cash', ...open, openedAt: CASH_OPENED_AT },
      myAccount: bank,
      canChange: true,
      deletedAt: null,
    });
  });

  it('takes the amount from one Account and gives it to the other', async () => {
    const { record, transactions, books, ledger } = await setUp();

    await record();

    const [stored, ...others] = transactions.all();
    expect(others).toEqual([]);
    expect(
      stored?.revision.postings.map(({ ledgerAccountId, amount }) => ({ ledgerAccountId, amount })),
    ).toEqual([
      { ledgerAccountId: await books.ledgerAccountOf('cash'), amount: 4000 },
      { ledgerAccountId: await books.ledgerAccountOf('bank'), amount: -4000 },
    ]);
    await expect(ledger.balancesOf(['bank', 'cash'])).resolves.toEqual(
      new Map([
        ['bank', { balance: 11000, openingBalance: 15000 }],
        ['cash', { balance: 6000, openingBalance: 2000 }],
      ]),
    );
  });

  // Cash opened on 15 October, and Bank on 1 November.
  describe('from Cash to Bank, dated around their openings', () => {
    const cashToBank = { fromAccountId: 'cash', toAccountId: 'bank' };

    it('leaves both as they were when it happened before both', async () => {
      const { record, transactions, books, ledger } = await setUp();
      const happenedAt = new Date('2026-10-15T08:59:59.999Z');

      await expect(record({ ...cashToBank, happenedAt })).resolves.toMatchObject({ amount: 4000 });

      const bank = await books.ledgerAccountOf('bank');
      const cash = await books.ledgerAccountOf('cash');
      const correction = books.bookOf('ana')?.correctionLedgerAccountId;
      expect(transactions.all()).toMatchObject([
        {
          revision: {
            postings: [
              { ledgerAccountId: bank, amount: 4000, isCorrection: false },
              { ledgerAccountId: cash, amount: -4000, isCorrection: false },
              { ledgerAccountId: bank, amount: -4000, isCorrection: true },
              { ledgerAccountId: correction, amount: 4000, isCorrection: true },
              { ledgerAccountId: cash, amount: 4000, isCorrection: true },
              { ledgerAccountId: correction, amount: -4000, isCorrection: true },
            ],
          },
        },
      ]);
      await expect(ledger.balancesOf(['bank', 'cash'])).resolves.toEqual(
        new Map([
          ['bank', { balance: 15000, openingBalance: 15000 }],
          ['cash', { balance: 2000, openingBalance: 2000 }],
        ]),
      );
    });

    it.each(['2026-10-15T09:00:00.000Z', '2026-11-01T08:59:59.999Z'])(
      'leaves only Bank as it was when it happened between the two, at %s',
      async (happenedAt) => {
        const { record, transactions, books, ledger } = await setUp();

        await record({ ...cashToBank, happenedAt: new Date(happenedAt) });

        const bank = await books.ledgerAccountOf('bank');
        expect(transactions.all()).toMatchObject([
          {
            revision: {
              postings: [
                { ledgerAccountId: bank, amount: 4000 },
                { ledgerAccountId: await books.ledgerAccountOf('cash'), amount: -4000 },
                { ledgerAccountId: bank, amount: -4000 },
                { ledgerAccountId: books.bookOf('ana')?.correctionLedgerAccountId, amount: 4000 },
              ],
            },
          },
        ]);
        await expect(ledger.balancesOf(['bank', 'cash'])).resolves.toEqual(
          new Map([
            ['bank', { balance: 15000, openingBalance: 15000 }],
            ['cash', { balance: -2000, openingBalance: 2000 }],
          ]),
        );
      },
    );

    it.each(['2026-11-01T09:00:00.000Z', '2026-11-01T09:00:00.001Z'])(
      'has no correction when it happened at the later opening or after it, at %s',
      async (happenedAt) => {
        const { record, transactions, ledger } = await setUp();

        await record({ ...cashToBank, happenedAt: new Date(happenedAt) });

        expect(transactions.all()[0]?.revision.postings).toHaveLength(2);
        await expect(ledger.balancesOf(['bank', 'cash'])).resolves.toEqual(
          new Map([
            ['bank', { balance: 19000, openingBalance: 15000 }],
            ['cash', { balance: -2000, openingBalance: 2000 }],
          ]),
        );
      },
    );
  });

  it('has no Group, so no Member recorded it or wrote its revision', async () => {
    const { record, transactions } = await setUp();

    await record();

    expect(transactions.all()).toMatchObject([
      {
        kind: 'transfer',
        groupId: null,
        recordedByMemberId: null,
        revision: { authorMemberId: null },
      },
    ]);
  });

  it("has the Transaction date of the sender's time zone", async () => {
    const { record } = await setUp({ timeZone: 'Europe/Lisbon' });
    const happenedAt = new Date('2026-11-30T23:30:00.000Z');

    await expect(record({ happenedAt })).resolves.toMatchObject({ happenedOn: '2026-11-30' });
  });

  describe.each(['fromAccountId', 'toAccountId'] as const)('with a bad %s', (side) => {
    const field = side === 'fromAccountId' ? 'from_account_id' : 'to_account_id';

    it.each([
      { whose: 'another User has', accountId: 'savings' },
      { whose: 'is the Untracked money of another User', accountId: 'ben-untracked' },
      { whose: 'the sender deleted', accountId: 'gone' },
      { whose: 'nobody has', accountId: 'no-such-account' },
    ])('finds no Account that $whose', async ({ accountId }) => {
      const { record, transactions } = await setUp();

      await expect(record({ [side]: accountId })).rejects.toThrow(NotFound);

      expect(transactions.all()).toEqual([]);
    });

    it('is refused on Untracked money', async () => {
      const { record, transactions } = await setUp();

      await expect(record({ [side]: 'ana-untracked' })).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field, code: 'account_is_untracked' }],
      });

      expect(transactions.all()).toEqual([]);
    });

    it('is refused on a Closed Account', async () => {
      const { record, transactions } = await setUp();

      await expect(record({ [side]: 'old' })).rejects.toThrow(AccountClosed);

      expect(transactions.all()).toEqual([]);
    });
  });

  it('is refused with the same Account on both sides', async () => {
    const { record, transactions } = await setUp();

    await expect(record({ fromAccountId: 'cash', toAccountId: 'cash' })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: 'to_account_id', code: 'same_account' }],
    });

    expect(transactions.all()).toEqual([]);
  });

  // The contract has one error for each field, and neither field may be Untracked money.
  it('is refused on each side, and not with same_account, when both are Untracked money', async () => {
    const { record } = await setUp();

    await expect(
      record({ fromAccountId: 'ana-untracked', toAccountId: 'ana-untracked' }),
    ).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [
        { field: 'from_account_id', code: 'account_is_untracked' },
        { field: 'to_account_id', code: 'account_is_untracked' },
      ],
    });
  });

  describe('that breaks several rules', () => {
    const invalid = {
      amount: 0,
      note: 'n'.repeat(201),
      happenedAt: new Date('2026-12-25T10:00:00.000Z'),
    };

    it('is refused with every field that fails', async () => {
      const { record } = await setUp();

      const refusal = await record({ ...invalid, toAccountId: 'bank' }).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(ValidationFailed);
      const { errors } = refusal as ValidationFailed;
      expect(errors).toHaveLength(4);
      expect(errors).toEqual(
        expect.arrayContaining([
          { field: 'amount', code: 'amount_not_positive' },
          { field: 'note', code: 'note_too_long' },
          { field: 'happened_at', code: 'happened_at_in_future' },
          { field: 'to_account_id', code: 'same_account' },
        ]),
      );
    });

    it('is refused first for an Account the sender does not have, then for its fields, then for a Closed Account', async () => {
      const { record } = await setUp();
      const closed = { fromAccountId: 'old' };

      await expect(record({ ...invalid, ...closed, toAccountId: 'savings' })).rejects.toThrow(
        NotFound,
      );
      await expect(record({ ...closed, toAccountId: 'old' })).rejects.toThrow(ValidationFailed);
      await expect(record(closed)).rejects.toThrow(AccountClosed);
    });
  });
});
