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

/** The view of an Income of this amount. `account` is the one the money entered. */
export function incomeView(
  income: Transaction,
  account: SenderAccount,
  amount: number,
): IncomeView {
  return {
    kind: 'income',
    ...transactionView(income, amount, account),
    recordedBy: null,
    account,
  };
}

/** The view of a Transfer of this amount. */
export function transferView(
  transfer: Transaction,
  accounts: TransferAccounts,
  amount: number,
): TransferView {
  return {
    kind: 'transfer',
    // Both sides are the sender's own, and the contract doesn't say which one `my_account` is.
    // It is the one the money left, as on an Expense, where a sender who paid sees the Account
    // they paid from.
    ...transactionView(transfer, amount, accounts.from),
    recordedBy: null,
    fromAccount: accounts.from,
    toAccount: accounts.to,
  };
}

/** The view of an Expense of this amount that the sender paid, with the Shares its Split gives. */
export function expenseView(
  expense: Transaction,
  { group, category, recordedBy, payer, account }: CheckedExpense,
  { amount, split, shares }: { amount: number; split: Split; shares: readonly Share[] },
): ExpenseView {
  return {
    kind: 'expense',
    ...transactionView(expense, amount, account),
    group,
    recordedBy,
    category,
    payer,
    merchant: expense.revision.merchant,
    split,
    shares: shares.map((share) => ({
      member: memberOf(group, share.memberId),
      amount: share.amount,
    })),
  };
}

/** The current Member with this id, whom a rule has already found in the Group. */
function memberOf(group: SenderGroup, memberId: Id): GroupMember {
  const member = group.members.find(({ id }) => id === memberId);
  if (member === undefined) throw new Error('The Group has no such Member.');
  return member;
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
    // The sender has just recorded it, so they may change it.
    canChange: true,
    deletedAt: null,
  };
}
