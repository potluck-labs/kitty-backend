import type { BalanceKind } from '../../src/ledger/domain/book.js';
import type { LoanFields } from '../../src/ledger/domain/loan-and-settlement.js';
import type { Id } from '../../src/shared/ids.js';

/** The fields of a Loan or a Settlement, with one name for the Member on each side. */
export interface FromTo extends Omit<LoanFields, 'kind' | 'lenderMemberId' | 'borrowerMemberId'> {
  /** The Member who gives the money. */
  readonly from: Id;
  /** The Member who gets it. */
  readonly to: Id;
}

/** These fields as those of a Loan. It keeps any others that the test sends with them. */
export function loan<Fields extends FromTo>({ from, to, ...fields }: Fields) {
  return { kind: 'loan' as const, ...fields, lenderMemberId: from, borrowerMemberId: to };
}

/** The same as `loan`, for a Settlement of this balance. */
export function settlementOf(balance: BalanceKind) {
  return <Fields extends FromTo>({ from, to, ...fields }: Fields) => ({
    kind: 'settlement' as const,
    ...fields,
    payerMemberId: from,
    payeeMemberId: to,
    balance,
  });
}
