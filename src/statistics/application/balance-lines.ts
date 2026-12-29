import type { Id } from '../../shared/ids.js';
import type { BalanceKind, Debt } from './debts.js';

/** A Member as a balance names them. */
export interface NamedMember {
  readonly id: Id;
  readonly name: string;
}

/** What `debtor` owes `creditor`. */
export interface BalanceLine {
  readonly kind: BalanceKind;
  readonly debtor: NamedMember;
  readonly creditor: NamedMember;
  /** In cents, and always above zero. */
  readonly amount: number;
}

/**
 * The debts between these Members of one Group, with their names. The lines always come in one
 * order: Shared balances before Loan balances, then by the debtor's id, then by the creditor's id.
 * So a new name or a new amount never moves a line.
 */
export function balanceLines(
  debts: readonly Debt[],
  members: readonly NamedMember[],
): BalanceLine[] {
  const memberById = new Map(members.map(({ id, name }) => [id, { id, name }]));
  const named = (id: Id): NamedMember => {
    const member = memberById.get(id);
    if (member === undefined) throw new Error('A debt names someone who is not in the Group.');
    return member;
  };
  return debts.toSorted(inLineOrder).map(({ kind, debtorId, creditorId, amount }) => ({
    kind,
    debtor: named(debtorId),
    creditor: named(creditorId),
    amount,
  }));
}

function inLineOrder(a: Debt, b: Debt): number {
  const [first, second] = [sortKeyOf(a), sortKeyOf(b)];
  if (first === second) return 0;
  return first < second ? -1 : 1;
}

function sortKeyOf({ kind, debtorId, creditorId }: Debt): string {
  return `${kind === 'shared' ? '1' : '2'} ${debtorId} ${creditorId}`;
}
