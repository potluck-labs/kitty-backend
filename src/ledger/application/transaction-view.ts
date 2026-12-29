import type { Id } from '../../shared/ids.js';
import type { Category } from '../domain/category.js';
import {
  mayChange,
  moneyIn,
  moneyOut,
  type MovedMoney,
  type ReadExpense,
  type RecordedTransaction,
} from '../domain/recorded-transaction.js';
import type { GroupMember, SenderAccount, SenderGroup } from '../domain/sender.js';
import type { Split } from '../domain/split.js';

/** What one User, the reader, sees of a Transaction, at its current revision. */
export type TransactionView = ExpenseView | IncomeView | TransferView;

/** The fields that every kind has. */
interface CommonFields {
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
  /** The reader's own side, or `null` when no money of theirs moved. */
  myAccount: SenderAccount | null;
  /** Whether the reader may edit or delete it. */
  canChange: boolean;
  deletedAt: Date | null;
}

export interface IncomeView extends CommonFields {
  kind: 'income';
  /** The Account the money entered, which is also `myAccount`. */
  account: SenderAccount;
}

export interface TransferView extends CommonFields {
  kind: 'transfer';
  fromAccount: SenderAccount;
  toAccount: SenderAccount;
}

export interface ExpenseView extends CommonFields {
  kind: 'expense';
  group: SenderGroup;
  recordedBy: GroupMember;
  category: Category;
  payer: GroupMember;
  merchant: string | null;
  /** In the form it was sent. */
  split: Split;
  /** They sum to the amount. */
  shares: readonly { member: GroupMember; amount: number }[];
}

/** The User who the view is for. */
interface Reader {
  readonly userId: Id;
  /** Their Member in its Group, or `null` when it has no Group. */
  readonly ownMemberId: Id | null;
  /** Open and Closed. No one can delete an Account that has Postings. */
  readonly accounts: readonly SenderAccount[];
}

/** The view of an Income, for its owner. */
export function incomeView(income: RecordedTransaction, reader: Reader): IncomeView {
  const entered = moneyIn(income);
  const account = accountOf(reader, entered);
  return {
    kind: 'income',
    ...commonFields(income, entered.amount),
    recordedBy: null,
    account,
    myAccount: account,
    canChange: mayChange(income, reader),
  };
}

/** The view of a Transfer, for its owner. */
export function transferView(transfer: RecordedTransaction, reader: Reader): TransferView {
  const left = moneyOut(transfer);
  const fromAccount = accountOf(reader, left);
  return {
    kind: 'transfer',
    ...commonFields(transfer, left.amount),
    recordedBy: null,
    fromAccount,
    toAccount: accountOf(reader, moneyIn(transfer)),
    // Both sides are the owner's, and the contract doesn't say which one `my_account` is. It is
    // the one the money left, as on an Expense, where a Payer sees the Account they paid from.
    myAccount: fromAccount,
    canChange: mayChange(transfer, reader),
  };
}

/** The view of an Expense, for a current Member of its Group. */
export function expenseView(
  expense: RecordedTransaction,
  { paid, ...read }: ReadExpense & { group: SenderGroup; category: Category },
  reader: Reader,
): ExpenseView {
  const { group, category, recordedBy, payer, split, shares } = read;
  return {
    kind: 'expense',
    ...commonFields(expense, paid.amount),
    group,
    recordedBy,
    category,
    payer,
    merchant: expense.revision.merchant,
    split,
    shares,
    // Another Member's Account never appears.
    myAccount: paid.ownerId === reader.userId ? accountOf(reader, paid) : null,
    canChange: mayChange(expense, reader),
  };
}

/** The reader's Account that this money moved on. */
function accountOf({ accounts }: Reader, { accountId }: MovedMoney): SenderAccount {
  const account = accounts.find(({ id }) => id === accountId);
  if (account === undefined) throw new Error('The reader has no such Account.');
  return account;
}

/** What every kind shows, and every reader sees. */
function commonFields({ id, recordedAt, revision }: RecordedTransaction, amount: number) {
  return {
    id,
    revision: revision.number,
    recordedAt,
    happenedAt: revision.happenedAt,
    happenedOn: revision.happenedOn,
    amount,
    note: revision.note,
    // Nothing deletes Transactions yet.
    deletedAt: null,
  };
}
