import { describe, expect, it } from 'vitest';
import { NotBuilt } from '../../src/shared/not-built.js';
import { RecordLoan } from '../../src/ledger/application/record-loan.js';
import { RecordSettlement } from '../../src/ledger/application/record-settlement.js';
import {
  AccountClosed,
  NotFound,
  NotPermitted,
  ValidationFailed,
} from '../../src/shared/refusals.js';
import { usersWhoRecord } from '../support/users-who-record.js';

type Backend = Awaited<ReturnType<typeof usersWhoRecord>>;

/** The fields of either kind, with one name for the Member on each side. */
type Fields = Omit<Parameters<RecordLoan['execute']>[0], 'lenderMemberId' | 'borrowerMemberId'> & {
  fromMemberId: string;
  toMemberId: string;
};

// The two kinds have the same rules. Only the names of their Members differ.
describe.each([
  {
    kind: 'Loan',
    from: 'lender_member_id',
    to: 'borrower_member_id',
    execute: (
      { users, groups, unitOfWork, clock }: Backend,
      { fromMemberId, toMemberId, ...fields }: Fields,
    ) =>
      new RecordLoan(users, groups, unitOfWork, clock).execute({
        ...fields,
        lenderMemberId: fromMemberId,
        borrowerMemberId: toMemberId,
      }),
  },
  {
    kind: 'Settlement',
    from: 'payer_member_id',
    to: 'payee_member_id',
    execute: (
      { users, groups, unitOfWork, clock }: Backend,
      { fromMemberId, toMemberId, ...fields }: Fields,
    ) =>
      new RecordSettlement(users, groups, unitOfWork, clock).execute({
        ...fields,
        payerMemberId: fromMemberId,
        payeeMemberId: toMemberId,
      }),
  },
])('recording a $kind', ({ from, to, execute }) => {
  /** 4000 goes from Ana to Ben in their Group `flat`, with these fields in place of the usual ones. */
  async function record(fields: Partial<Fields> = {}) {
    return execute(await usersWhoRecord(), {
      userId: 'ana',
      amount: 4000,
      groupId: 'flat',
      fromMemberId: 'ana-in-flat',
      toMemberId: 'ben-in-flat',
      accountId: undefined,
      note: null,
      happenedAt: undefined,
      ...fields,
    });
  }

  // Its Postings come in milestone 4.
  it.each([
    { side: 'gives', fields: {} },
    { side: 'gets', fields: { fromMemberId: 'ben-in-flat', toMemberId: 'ana-in-flat' } },
    {
      side: 'gives a Placeholder Member',
      fields: { groupId: 'home', fromMemberId: 'ana-in-home', toMemberId: 'dad-in-home' },
    },
    {
      side: 'gets from a Placeholder Member',
      fields: { groupId: 'home', fromMemberId: 'dad-in-home', toMemberId: 'ana-in-home' },
    },
  ])('is not built yet when the sender $side the money', async ({ fields }) => {
    await expect(record(fields)).rejects.toThrow(NotBuilt);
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

    it('is not built yet on an open one', async () => {
      await expect(record({ accountId: 'cash' })).rejects.toThrow(NotBuilt);
    });
  });

  it('needs no Account, so a sender who has none is not refused for that', async () => {
    const fromDan = { groupId: 'trip', fromMemberId: 'dan-in-trip', toMemberId: 'ana-in-trip' };

    await expect(record({ userId: 'dan', ...fromDan })).rejects.toThrow(NotBuilt);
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
