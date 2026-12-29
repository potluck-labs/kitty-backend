import { describe, expect, it } from 'vitest';
import type { RecordLoanOrSettlementRequest } from '../../src/ledger/application/record-loan-or-settlement.js';
import {
  AccountClosed,
  NotFound,
  NotPermitted,
  ValidationFailed,
} from '../../src/shared/refusals.js';
import { balanceSums, bookSums, postingsByBook } from '../support/postings-by-book.js';
import { usersWhoRecord } from '../support/users-who-record.js';

type Loan = Extract<RecordLoanOrSettlementRequest, { kind: 'loan' }>;

/** The fields of either kind, with one name for the Member on each side. */
type Fields = Omit<Loan, 'kind' | 'lenderMemberId' | 'borrowerMemberId'> & {
  fromMemberId: string;
  toMemberId: string;
};

function loan({ fromMemberId, toMemberId, ...fields }: Fields): RecordLoanOrSettlementRequest {
  return { kind: 'loan', ...fields, lenderMemberId: fromMemberId, borrowerMemberId: toMemberId };
}

function settlementOf(balance: 'shared' | 'loan') {
  return ({ fromMemberId, toMemberId, ...fields }: Fields): RecordLoanOrSettlementRequest => ({
    kind: 'settlement',
    ...fields,
    payerMemberId: fromMemberId,
    payeeMemberId: toMemberId,
    balance,
  });
}

/** The Users of `usersWhoRecord`, with `record` for one of these Transactions. */
async function setUp(requestOf: (fields: Fields) => RecordLoanOrSettlementRequest) {
  const world = await usersWhoRecord();
  return {
    ...world,
    /** 4000 goes from Ana to Ben in their Group `flat`, with these fields in place of the usual ones. */
    record: (fields: Partial<Fields> = {}) =>
      world.recordLoanOrSettlement.execute(
        requestOf({
          userId: 'ana',
          amount: 4000,
          groupId: 'flat',
          fromMemberId: 'ana-in-flat',
          toMemberId: 'ben-in-flat',
          accountId: undefined,
          note: null,
          happenedAt: undefined,
          channel: 'telegram',
          originChatId: undefined,
          ...fields,
        }),
      ),
    /** The Postings of each Transaction, the oldest first, as `postingsByBook` gives them. */
    postings: () => world.transactions.all().map((stored) => postingsByBook(world.books, stored)),
  };
}

const toBen = {};
const fromBen = { fromMemberId: 'ben-in-flat', toMemberId: 'ana-in-flat' };
const toDad = { groupId: 'home', fromMemberId: 'ana-in-home', toMemberId: 'dad-in-home' };
const fromDad = { groupId: 'home', fromMemberId: 'dad-in-home', toMemberId: 'ana-in-home' };

describe.each([
  { what: 'a Loan', balance: 'loan', requestOf: loan },
  {
    what: 'a Settlement of the Shared balance',
    balance: 'shared',
    requestOf: settlementOf('shared'),
  },
  { what: 'a Settlement of the Loan balance', balance: 'loan', requestOf: settlementOf('loan') },
])('the Postings of $what', ({ balance, requestOf }) => {
  it.each([
    {
      side: 'gives it to a User',
      fields: toBen,
      expected: {
        ana: ['account bank: -4000', `${balance} ben-in-flat: 4000`],
        ben: ['account ben-untracked: 4000', `${balance} ana-in-flat: -4000`],
      },
    },
    {
      side: 'gets it from a User',
      fields: fromBen,
      expected: {
        ana: ['account bank: 4000', `${balance} ben-in-flat: -4000`],
        ben: ['account ben-untracked: -4000', `${balance} ana-in-flat: 4000`],
      },
    },
    {
      side: 'gives it to a Placeholder Member',
      fields: toDad,
      expected: {
        ana: ['account bank: -4000', `${balance} dad-in-home: 4000`],
        'dad-in-home': ['account dad-untracked: 4000', `${balance} ana-in-home: -4000`],
      },
    },
    {
      side: 'gets it from a Placeholder Member',
      fields: fromDad,
      expected: {
        ana: ['account bank: 4000', `${balance} dad-in-home: -4000`],
        'dad-in-home': ['account dad-untracked: -4000', `${balance} ana-in-home: 4000`],
      },
    },
  ])('are in both Books when the sender $side', async ({ fields, expected }) => {
    const { record, postings } = await setUp(requestOf);

    await record(fields);

    expect(postings()).toEqual([expected]);
  });

  it("move the money on the sender's named Account when there is one", async () => {
    const { record, postings } = await setUp(requestOf);

    const given = await record({ ...toBen, accountId: 'cash' });
    const got = await record({ ...fromBen, accountId: 'cash' });

    expect([given.myAccount, got.myAccount]).toMatchObject([{ id: 'cash' }, { id: 'cash' }]);
    expect(postings()).toMatchObject([
      { ana: ['account cash: -4000', `${balance} ben-in-flat: 4000`] },
      { ana: ['account cash: 4000', `${balance} ben-in-flat: -4000`] },
    ]);
  });

  it("move it on the sender's Untracked money when they have no Default Account", async () => {
    const { record, postings } = await setUp(requestOf);
    const byDan = { userId: 'dan', groupId: 'trip' };

    await record({ ...byDan, fromMemberId: 'dan-in-trip', toMemberId: 'ana-in-trip' });
    await record({ ...byDan, fromMemberId: 'ana-in-trip', toMemberId: 'dan-in-trip' });

    expect(postings()).toEqual([
      {
        ana: ['account ana-untracked: 4000', `${balance} dan-in-trip: -4000`],
        dan: ['account dan-untracked: -4000', `${balance} ana-in-trip: 4000`],
      },
      {
        ana: ['account ana-untracked: -4000', `${balance} dan-in-trip: 4000`],
        dan: ['account dan-untracked: 4000', `${balance} ana-in-trip: -4000`],
      },
    ]);
  });

  // Bank and Ben's Savings both opened on 1 November. Ben's side is on his Untracked money, which
  // has no opening.
  it("give the money back to the sender's Account alone when it happened before that opened", async () => {
    const { record, postings, ledger } = await setUp(requestOf);
    const happenedAt = new Date('2026-10-20T09:00:00.000Z');

    await record({ ...toBen, happenedAt });
    await record({ ...fromBen, amount: 300, happenedAt });

    expect(postings()).toEqual([
      {
        ana: [
          'account bank: -4000',
          'account bank: 4000',
          'correction: -4000',
          `${balance} ben-in-flat: 4000`,
        ],
        ben: ['account ben-untracked: 4000', `${balance} ana-in-flat: -4000`],
      },
      {
        ana: [
          'account bank: -300',
          'account bank: 300',
          'correction: 300',
          `${balance} ben-in-flat: -300`,
        ],
        ben: ['account ben-untracked: -300', `${balance} ana-in-flat: 300`],
      },
    ]);
    await expect(ledger.balancesOf(['bank'])).resolves.toEqual(
      new Map([['bank', { balance: 15000, openingBalance: 15000 }]]),
    );
  });
});

it('Expenses, Loans, and Settlements keep every Book at zero, and the Books of each pair mirrored', async () => {
  const { recordExpense, recordLoanOrSettlement, books, transactions } = await usersWhoRecord();
  const usual = {
    accountId: undefined,
    note: null,
    happenedAt: undefined,
    channel: 'telegram',
    originChatId: undefined,
  } as const;
  const [ana, ben, dan] = ['ana-in-trip', 'ben-in-trip', 'dan-in-trip'];
  const inTrip = { ...usual, groupId: 'trip' };
  const inHome = { ...usual, groupId: 'home', userId: 'ana' };

  // Ben and Dan each owe Ana 1230 on the Shared balance.
  await recordExpense.execute({
    ...inTrip,
    userId: 'ana',
    amount: 3690,
    categoryId: 'trip-groceries',
    payerMemberId: ana,
    split: { kind: 'equal', member_ids: [ana, ben, dan] },
    merchant: null,
  });
  // Dan lends Ana 5000, from before her Bank opened.
  await recordLoanOrSettlement.execute({
    ...inTrip,
    kind: 'loan',
    userId: 'ana',
    amount: 5000,
    lenderMemberId: dan,
    borrowerMemberId: ana,
    happenedAt: new Date('2026-10-20T09:00:00.000Z'),
  });
  // Ben pays 770 more than he owes, so Ana owes him that.
  await recordLoanOrSettlement.execute({
    ...inTrip,
    kind: 'settlement',
    userId: 'ben',
    amount: 2000,
    payerMemberId: ben,
    payeeMemberId: ana,
    balance: 'shared',
  });
  // Ana pays back 1500 of Dan's 5000, and what he owes her on the Shared balance stays.
  await recordLoanOrSettlement.execute({
    ...inTrip,
    kind: 'settlement',
    userId: 'dan',
    amount: 1500,
    payerMemberId: ana,
    payeeMemberId: dan,
    balance: 'loan',
  });
  await recordLoanOrSettlement.execute({
    ...inHome,
    kind: 'loan',
    amount: 700,
    lenderMemberId: 'dad-in-home',
    borrowerMemberId: 'ana-in-home',
  });
  await recordLoanOrSettlement.execute({
    ...inHome,
    kind: 'settlement',
    amount: 300,
    payerMemberId: 'ana-in-home',
    payeeMemberId: 'dad-in-home',
    balance: 'shared',
  });

  expect(transactions.all().map((stored) => bookSums(books, stored))).toEqual([
    { ana: 0, ben: 0, dan: 0 },
    { ana: 0, dan: 0 },
    { ana: 0, ben: 0 },
    { ana: 0, dan: 0 },
    { ana: 0, 'dad-in-home': 0 },
    { ana: 0, 'dad-in-home': 0 },
  ]);
  expect(balanceSums(books, transactions.all())).toEqual({
    'ben: shared ana-in-trip': 770,
    'ana: shared ben-in-trip': -770,
    'ana: shared dan-in-trip': 1230,
    'dan: shared ana-in-trip': -1230,
    'dan: loan ana-in-trip': 3500,
    'ana: loan dan-in-trip': -3500,
    'dad-in-home: loan ana-in-home': 700,
    'ana: loan dad-in-home': -700,
    'ana: shared dad-in-home': 300,
    'dad-in-home: shared ana-in-home': -300,
  });
});

// The two kinds have the same rules. Only the names of their Members differ.
describe.each([
  { kind: 'Loan', from: 'lender_member_id', to: 'borrower_member_id', requestOf: loan },
  {
    kind: 'Settlement',
    from: 'payer_member_id',
    to: 'payee_member_id',
    requestOf: settlementOf('shared'),
  },
])('recording a $kind', ({ kind, from, to, requestOf }) => {
  const record = async (fields?: Partial<Fields>) => (await setUp(requestOf)).record(fields);

  it('stores its kind, its Group, the Member who recorded it, and none of what only an Expense has', async () => {
    const { record, transactions } = await setUp(requestOf);

    await record({ ...fromBen, note: 'for the train' });

    expect(transactions.all()).toMatchObject([
      {
        kind: kind.toLowerCase(),
        groupId: 'flat',
        recordedByMemberId: 'ana-in-flat',
        revision: {
          number: 1,
          authorMemberId: 'ana-in-flat',
          note: 'for the train',
          categoryId: null,
          merchant: null,
          split: null,
        },
      },
    ]);
  });

  it.each([
    { what: 'only another User is in', groupId: 'ben-personal' },
    { what: 'nobody has', groupId: 'no-such-group' },
  ])('finds no Group that $what', async ({ groupId }) => {
    await expect(record({ groupId })).rejects.toThrow(NotFound);
  });

  it.each([
    { whose: "of another of the sender's Groups", memberId: 'ben-in-trip' },
    { whose: 'that nobody has', memberId: 'no-such-member' },
  ])('is refused on either side with a Member id $whose', async ({ memberId }) => {
    await expect(record({ fromMemberId: memberId })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: from, code: 'member_not_in_group' }],
    });
    await expect(record({ toMemberId: memberId })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: to, code: 'member_not_in_group' }],
    });
  });

  it('is refused with the same Member on both sides', async () => {
    await expect(record({ toMemberId: 'ana-in-flat' })).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [{ field: to, code: 'same_member' }],
    });
  });

  // The contract has one error for each field, and neither field may name this Member.
  it('is refused on each side, and not with same_member, when one stranger is on both', async () => {
    await expect(
      record({ fromMemberId: 'ben-in-trip', toMemberId: 'ben-in-trip' }),
    ).rejects.toMatchObject({
      name: 'ValidationFailed',
      errors: [
        { field: from, code: 'member_not_in_group' },
        { field: to, code: 'member_not_in_group' },
      ],
    });
  });

  it('is not permitted between two other Members', async () => {
    const between = { groupId: 'trip', fromMemberId: 'ben-in-trip', toMemberId: 'dan-in-trip' };

    await expect(record(between)).rejects.toThrow(NotPermitted);
  });

  describe('that names an Account', () => {
    it.each([
      { whose: 'another User has', accountId: 'savings' },
      { whose: 'the sender deleted', accountId: 'gone' },
      { whose: 'nobody has', accountId: 'no-such-account' },
    ])('finds no Account that $whose', async ({ accountId }) => {
      await expect(record({ accountId })).rejects.toThrow(NotFound);
    });

    it('is refused on Untracked money', async () => {
      await expect(record({ accountId: 'ana-untracked' })).rejects.toMatchObject({
        name: 'ValidationFailed',
        errors: [{ field: 'account_id', code: 'account_is_untracked' }],
      });
    });

    it('is refused on a Closed Account', async () => {
      await expect(record({ accountId: 'old' })).rejects.toThrow(AccountClosed);
    });
  });

  describe('that breaks several rules', () => {
    const invalid = {
      amount: 0,
      note: 'n'.repeat(201),
      happenedAt: new Date('2026-12-25T10:00:00.000Z'),
      toMemberId: 'ana-in-flat',
    };

    it('is refused with every field that fails', async () => {
      const refusal = await record({ ...invalid, accountId: 'ana-untracked' }).catch(
        (error: unknown) => error,
      );

      expect(refusal).toBeInstanceOf(ValidationFailed);
      const { errors } = refusal as ValidationFailed;
      expect(errors).toHaveLength(5);
      expect(errors).toEqual(
        expect.arrayContaining([
          { field: 'amount', code: 'amount_not_positive' },
          { field: 'note', code: 'note_too_long' },
          { field: 'happened_at', code: 'happened_at_in_future' },
          { field: to, code: 'same_member' },
          { field: 'account_id', code: 'account_is_untracked' },
        ]),
      );
    });

    it('is refused first for what the sender cannot see, then for its fields, then for its Members, then for a Closed Account', async () => {
      const others = { groupId: 'trip', fromMemberId: 'ben-in-trip', toMemberId: 'dan-in-trip' };

      await expect(record({ ...invalid, accountId: 'savings' })).rejects.toThrow(NotFound);
      await expect(record({ ...others, amount: 0, accountId: 'old' })).rejects.toThrow(
        ValidationFailed,
      );
      await expect(record({ ...others, accountId: 'old' })).rejects.toThrow(NotPermitted);
      await expect(record({ accountId: 'old' })).rejects.toThrow(AccountClosed);
    });
  });
});
