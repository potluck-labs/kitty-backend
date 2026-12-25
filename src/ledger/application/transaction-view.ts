import type { Id } from '../../shared/ids.js';
import type { Category } from '../domain/category.js';
import type { CheckedExpense } from '../domain/expense.js';
import type { GroupMember, SenderAccount, SenderGroup } from '../domain/sender.js';
import type { Share, Split } from '../domain/split.js';
import type { Transaction } from '../domain/transaction.js';
import type { TransferAccounts } from '../domain/transfer.js';

/**
 * What the sender sees of any Transaction, at its current revision. Each kind adds its own
 * fields.
 */
export interface TransactionView {
  id: Id;
  revision: number;
  /** `null` when it has no Group, so no Member recorded it. */
  recordedBy: GroupMember | null;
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

export interface ExpenseView extends TransactionView {
  kind: 'expense';
  group: SenderGroup;
  recordedBy: GroupMember;
  category: Category;
  payer: GroupMember;
  merchant: string | null;
  /** In the form it was sent. */
  split: Split;
  /** They sum to the amount. */
  shares: { member: GroupMember; amount: number }[];
}

/** The view of an Income. `account` is the one the money entered, with its Ledger account. */
export function incomeView(
  income: Transaction,
  account: SenderAccount,
  ledgerAccountId: Id,
): IncomeView {
  const amount = amountOn(ledgerAccountId, income);
  return {
    kind: 'income',
    ...transactionView(income, amount, account),
    recordedBy: null,
    account,
  };
}

/** The view of a Transfer. `toLedgerAccountId` is that of the Account the money entered. */
export function transferView(
  transfer: Transaction,
  accounts: TransferAccounts,
  toLedgerAccountId: Id,
): TransferView {
  return {
    kind: 'transfer',
    // Both sides are the sender's own, and the contract doesn't say which one `my_account` is.
    // It is the one the money left, as on an Expense, where a sender who paid sees the Account
    // they paid from.
    ...transactionView(transfer, amountOn(toLedgerAccountId, transfer), accounts.from),
    recordedBy: null,
    fromAccount: accounts.from,
    toAccount: accounts.to,
  };
}

/**
 * The view of an Expense that the sender paid. `paidFromLedgerAccountId` is that of the Account it
 * left. The Shares are the ones its Split gives.
 */
export function expenseView(
  expense: Transaction,
  { group, category, recordedBy, payer, account }: CheckedExpense,
  {
    split,
    shares,
    paidFromLedgerAccountId,
  }: { split: Split; shares: readonly Share[]; paidFromLedgerAccountId: Id },
): ExpenseView {
  return {
    kind: 'expense',
    // The Payer's Account gives the whole amount, whoever has a Share.
    ...transactionView(expense, -amountOn(paidFromLedgerAccountId, expense), account),
    group,
    recordedBy,
    category,
    payer,
    merchant: expense.revision.merchant,
    split,
    shares: shares.map(({ memberId, amount }) => ({ member: memberOf(group, memberId), amount })),
  };
}

/** The current Member with this id, whom a rule has already found in the Group. */
function memberOf(group: SenderGroup, memberId: Id): GroupMember {
  const member = group.members.find(({ id }) => id === memberId);
  if (member === undefined) throw new Error('The Group has no such Member.');
  return member;
}

/** What a new Transaction puts on this Ledger account. Amounts live only in Postings (ADR 0004). */
function amountOn(ledgerAccountId: Id, { revision }: Transaction): number {
  const posting = revision.postings.find(
    (candidate) => candidate.ledgerAccountId === ledgerAccountId,
  );
  if (posting === undefined) throw new Error('The Transaction has no Posting there.');
  return posting.amount;
}

/** What every kind shows, but for who recorded it. */
function transactionView(
  { id, recordedAt, revision }: Transaction,
  amount: number,
  myAccount: SenderAccount,
): Omit<TransactionView, 'recordedBy'> {
  return {
    id,
    revision: revision.number,
    recordedAt,
    happenedAt: revision.happenedAt,
    happenedOn: revision.happenedOn,
    amount,
    note: revision.note,
    myAccount,
    // The one who recorded a Transaction may always change it.
    canChange: true,
    deletedAt: null,
  };
}
