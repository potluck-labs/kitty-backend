import type { Id } from '../../shared/ids.js';
import type { BalanceKind } from '../domain/book.js';
import type { Category } from '../domain/category.js';
import {
  mayChange,
  moneyIn,
  moneyOut,
  type MovedMoney,
  type ReadExpense,
  type ReadLoanOrSettlement,
  type RecordedTransaction,
} from '../domain/recorded-transaction.js';
import type { GroupMember, OwnAccount, SeenGroup } from '../domain/sender.js';
import type { Split } from '../domain/split.js';

/** What one User, the reader, sees of a Transaction, at its current revision. */
export type TransactionView = ExpenseView | IncomeView | LoanView | SettlementView | TransferView;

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
  myAccount: OwnAccount | null;
  /** Whether the reader may edit or delete it. */
  canChange: boolean;
  deletedAt: Date | null;
}

export interface IncomeView extends CommonFields {
  kind: 'income';
  /** The Account the money entered, which is also `myAccount`. */
  account: OwnAccount;
}

export interface TransferView extends CommonFields {
  kind: 'transfer';
  fromAccount: OwnAccount;
  toAccount: OwnAccount;
}

/** The fields of every kind that has a Group. */
export interface GroupFields extends CommonFields {
  group: SeenGroup;
  recordedBy: GroupMember;
}

export interface LoanView extends GroupFields {
  kind: 'loan';
  lender: GroupMember;
  borrower: GroupMember;
}

export interface SettlementView extends GroupFields {
  kind: 'settlement';
  payer: GroupMember;
  payee: GroupMember;
  balance: BalanceKind;
}

export interface ExpenseView extends GroupFields {
  kind: 'expense';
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
  readonly accounts: readonly OwnAccount[];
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
  { paid, ...read }: ReadExpense & { group: SeenGroup; category: Category },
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
    myAccount: ownSideOf(reader, [paid]),
    canChange: mayChange(expense, reader),
  };
}

/** The view of a Loan, for a current Member of its Group. */
export function loanView(
  loan: RecordedTransaction,
  { from, to, ...read }: ReadLoanOrSettlement & { group: SeenGroup },
  reader: Reader,
): LoanView {
  return {
    kind: 'loan',
    ...betweenMembersFields(loan, read, reader),
    lender: from,
    borrower: to,
  };
}

/** The view of a Settlement, for a current Member of its Group. */
export function settlementView(
  settlement: RecordedTransaction,
  { from, to, ...read }: ReadLoanOrSettlement & { group: SeenGroup },
  reader: Reader,
): SettlementView {
  return {
    kind: 'settlement',
    ...betweenMembersFields(settlement, read, reader),
    payer: from,
    payee: to,
    balance: read.balance,
  };
}

/** What a Loan and a Settlement both show. */
function betweenMembersFields(
  transaction: RecordedTransaction,
  {
    group,
    recordedBy,
    paid,
    received,
  }: Pick<ReadLoanOrSettlement, 'recordedBy' | 'paid' | 'received'> & { group: SeenGroup },
  reader: Reader,
) {
  return {
    ...commonFields(transaction, paid.amount),
    group,
    recordedBy,
    myAccount: ownSideOf(reader, [paid, received]),
    canChange: mayChange(transaction, reader),
  };
}

/** The reader's own Account among these, or `null`. Another Member's Account never appears. */
function ownSideOf(reader: Reader, moved: readonly MovedMoney[]): OwnAccount | null {
  const own = moved.find(({ ownerId }) => ownerId === reader.userId);
  return own === undefined ? null : accountOf(reader, own);
}

/** The reader's Account that this money moved on. */
function accountOf({ accounts }: Reader, { accountId }: MovedMoney): OwnAccount {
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
