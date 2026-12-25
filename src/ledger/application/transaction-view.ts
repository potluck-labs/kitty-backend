import type { Id } from '../../shared/ids.js';
import type { SenderAccount } from '../domain/sender.js';
import type { Transaction } from '../domain/transaction.js';

/** An Income at its current revision, as its owner sees it. */
export interface IncomeView {
  id: Id;
  kind: 'income';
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
  /** The Account the money entered. */
  account: SenderAccount;
  /** The sender's own side, which on an Income is always `account`. */
  myAccount: SenderAccount;
  canChange: boolean;
  deletedAt: Date | null;
}

/** The view of an Income. `account` is the one the money entered, with its Ledger account. */
export function incomeView(
  { id, kind, recordedAt, revision }: Transaction,
  account: SenderAccount,
  ledgerAccountId: Id,
): IncomeView {
  // Amounts live only in Postings (ADR 0004).
  const posting = revision.postings.find((each) => each.ledgerAccountId === ledgerAccountId);
  if (posting === undefined) throw new Error('The Income has no Posting on its Account.');
  return {
    id,
    kind,
    revision: revision.number,
    recordedBy: null,
    recordedAt,
    happenedAt: revision.happenedAt,
    happenedOn: revision.happenedOn,
    amount: posting.amount,
    note: revision.note,
    account,
    myAccount: account,
    // Only its owner sees an Income, and they may always change it.
    canChange: true,
    deletedAt: null,
  };
}
