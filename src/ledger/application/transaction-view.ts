import type { Id } from '../../shared/ids.js';
import type { SenderAccount } from '../domain/sender.js';
import type { Transaction } from '../domain/transaction.js';
import type { TransferAccounts } from '../domain/transfer.js';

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

export interface TransferView extends TransactionView {
  kind: 'transfer';
  fromAccount: SenderAccount;
  toAccount: SenderAccount;
}

/** The view of an Income. `account` is the one the money entered, with its Ledger account. */
export function incomeView(
  income: Transaction,
  account: SenderAccount,
  ledgerAccountId: Id,
): IncomeView {
  return { kind: 'income', ...transactionView(income, ledgerAccountId, account), account };
}

/** The view of a Transfer. `to` is the Ledger account of the Account the money entered. */
export function transferView(
  transfer: Transaction,
  accounts: TransferAccounts,
  to: Id,
): TransferView {
  return {
    kind: 'transfer',
    // Both sides are the sender's own, and the contract doesn't say which one `my_account` is.
    // It is the one the money left, as on an Expense, where a sender who paid sees the Account
    // they paid from.
    ...transactionView(transfer, to, accounts.from),
    fromAccount: accounts.from,
    toAccount: accounts.to,
  };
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
