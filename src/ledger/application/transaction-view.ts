import type { Id } from '../../shared/ids.js';
import type { SenderAccount } from '../domain/sender.js';
import type { Transaction } from '../domain/transaction.js';

/**
 * What its owner sees of any Transaction with no Group, at its current revision. Each kind adds
 * its own fields.
 */
export interface TransactionView {
  id: Id;
  revision: number;
  /** It has no Group, so no Member recorded it. */
  recordedBy: null;
  recordedAt: Date;
  happenedAt: Date;
  /** `YYYY-MM-DD`. */
  happenedOn: string;
  /** In cents, above zero. */
  amount: number;
  note: string | null;
  /** The sender's own side. */
  myAccount: SenderAccount;
  canChange: boolean;
  deletedAt: Date | null;
}

export interface IncomeView extends TransactionView {
  kind: 'income';
  /** The Account the money entered, which is also `myAccount`. */
  account: SenderAccount;
}

/** The view of an Income. `account` is the one the money entered, with its Ledger account. */
export function incomeView(
  income: Transaction,
  account: SenderAccount,
  ledgerAccountId: Id,
): IncomeView {
  return { kind: 'income', ...transactionView(income, ledgerAccountId, account), account };
}

/** What every kind shows. The money entered the Ledger account `to`. */
function transactionView(
  { id, recordedAt, revision }: Transaction,
  to: Id,
  myAccount: SenderAccount,
): TransactionView {
  // Amounts live only in Postings (ADR 0004).
  const posting = revision.postings.find(({ ledgerAccountId }) => ledgerAccountId === to);
  if (posting === undefined) throw new Error('The Transaction has no Posting where it went.');
  return {
    id,
    revision: revision.number,
    recordedBy: null,
    recordedAt,
    happenedAt: revision.happenedAt,
    happenedOn: revision.happenedOn,
    amount: posting.amount,
    note: revision.note,
    myAccount,
    // Only its owner sees a Transaction with no Group, and they may always change it.
    canChange: true,
    deletedAt: null,
  };
}
