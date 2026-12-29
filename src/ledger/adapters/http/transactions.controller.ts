import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import { InvalidRequest } from '../../../http/problems.js';
import type { Id } from '../../../shared/ids.js';
import { canBeStoredAsSent } from '../../../shared/stored-text.js';
import { isTooEarlyForTransactionDate } from '../../../shared/transaction-date.js';
import { RecordExpense } from '../../application/record-expense.js';
import { RecordIncome } from '../../application/record-income.js';
import { RecordLoan } from '../../application/record-loan.js';
import { RecordSettlement } from '../../application/record-settlement.js';
import { RecordTransfer } from '../../application/record-transfer.js';
import type {
  ExpenseView,
  IncomeView,
  TransactionView,
  TransferView,
} from '../../application/transaction-view.js';
import type { SenderAccount } from '../../domain/sender.js';
import type { Split } from '../../domain/split.js';
import type { TransactionFields } from '../../domain/transaction.js';

/** The fields that every kind has in the body of `POST /v1/transactions`. */
interface TransactionFieldsRequest {
  /** In cents. */
  amount: number;
  note?: string | null;
  /** The moment it happened. Now when it is left out. */
  happened_at?: string;
}

interface ExpenseRequest extends TransactionFieldsRequest {
  kind: 'expense';
  group_id: Id;
  category_id: Id;
  payer_member_id: Id;
  account_id?: Id;
  /** It can hold fields that the contract doesn't name. */
  split: Split;
  merchant?: string | null;
  /** Only for Notifications, which nothing writes yet. */
  origin_chat_id?: string;
}

interface IncomeRequest extends TransactionFieldsRequest {
  kind: 'income';
  account_id?: Id;
}

interface TransferRequest extends TransactionFieldsRequest {
  kind: 'transfer';
  from_account_id: Id;
  to_account_id: Id;
}

interface LoanRequest extends TransactionFieldsRequest {
  kind: 'loan';
  group_id: Id;
  lender_member_id: Id;
  borrower_member_id: Id;
  account_id?: Id;
  /** Only for Notifications, which nothing writes yet. */
  origin_chat_id?: string;
}

interface SettlementRequest extends TransactionFieldsRequest {
  kind: 'settlement';
  group_id: Id;
  payer_member_id: Id;
  payee_member_id: Id;
  /** The balance it reduces. No rule needs it until a Settlement can be recorded. */
  balance: 'shared' | 'loan';
  account_id?: Id;
  /** Only for Notifications, which nothing writes yet. */
  origin_chat_id?: string;
}

/** The body of `POST /v1/transactions`. The request check has held it to `TransactionRequest`. */
type TransactionRequest =
  ExpenseRequest | IncomeRequest | TransferRequest | LoanRequest | SettlementRequest;

/** `/v1/transactions`: records a Transaction for the acting User. */
@Controller('v1/transactions')
export class TransactionsController {
  constructor(
    private readonly recordExpense: RecordExpense,
    private readonly recordIncome: RecordIncome,
    private readonly recordTransfer: RecordTransfer,
    private readonly recordLoan: RecordLoan,
    private readonly recordSettlement: RecordSettlement,
  ) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async create(
    @ActingUser() userId: Id,
    @Body() body: TransactionRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const transaction = await this.record(userId, body);
    response.setHeader('ETag', `"${String(transaction.revision)}"`);
    return transaction;
  }

  /** Records it with the use case of its kind, and gives the contract's `Transaction`. */
  private async record(userId: Id, body: TransactionRequest) {
    switch (body.kind) {
      case 'expense':
        return expenseBody(
          await this.recordExpense.execute({
            userId,
            ...fieldsOf(body),
            groupId: body.group_id,
            categoryId: body.category_id,
            payerMemberId: body.payer_member_id,
            accountId: body.account_id,
            split: splitOf(body.split),
            merchant: storableText('merchant', body.merchant),
          }),
        );
      case 'income':
        return incomeBody(
          await this.recordIncome.execute({
            userId,
            ...fieldsOf(body),
            accountId: body.account_id,
          }),
        );
      case 'transfer':
        return transferBody(
          await this.recordTransfer.execute({
            userId,
            ...fieldsOf(body),
            fromAccountId: body.from_account_id,
            toAccountId: body.to_account_id,
          }),
        );
      case 'loan':
        return this.recordLoan.execute({
          userId,
          ...fieldsOf(body),
          groupId: body.group_id,
          lenderMemberId: body.lender_member_id,
          borrowerMemberId: body.borrower_member_id,
          accountId: body.account_id,
        });
      case 'settlement':
        return this.recordSettlement.execute({
          userId,
          ...fieldsOf(body),
          groupId: body.group_id,
          payerMemberId: body.payer_member_id,
          payeeMemberId: body.payee_member_id,
          accountId: body.account_id,
        });
    }
  }
}

/** The fields that every kind has, as the use cases take them. */
function fieldsOf(body: TransactionFieldsRequest): TransactionFields {
  return {
    amount: body.amount,
    note: storableText('note', body.note),
    happenedAt: happenedAtOf(body),
  };
}

/**
 * The free text of this field as sent, or `null` for none. The schema can't say that Postgres
 * refuses some text, and the contract has no code for it. Only a broken Channel sends such text.
 */
function storableText(field: 'note' | 'merchant', text: string | null = null): string | null {
  if (text !== null && !canBeStoredAsSent(text)) {
    throw new InvalidRequest(`/${field} holds a NUL character or half of a surrogate pair.`);
  }
  return text;
}

/**
 * The Split with only the fields the contract names. The schema lets others through, and they
 * would be stored and sent back with it.
 */
function splitOf(split: Split): Split {
  switch (split.kind) {
    case 'equal':
      return { kind: split.kind, member_ids: split.member_ids };
    case 'exact':
      return {
        kind: split.kind,
        shares: split.shares.map(({ member_id, amount }) => ({ member_id, amount })),
      };
    case 'percent':
      return {
        kind: split.kind,
        shares: split.shares.map(({ member_id, percent }) => ({ member_id, percent })),
      };
  }
}

/**
 * The moment it happened, or undefined for now. The schema lets through times that JavaScript has
 * no moment for, such as a leap second, and the year 0, which has no Transaction date. The
 * contract has no code for them. Only a broken Channel sends one.
 */
function happenedAtOf({ happened_at }: TransactionFieldsRequest): Date | undefined {
  if (happened_at === undefined) return undefined;
  // The schema takes any white space for the T. JavaScript would then read the years 0 to 99 as
  // 1950 to 2049.
  const happenedAt = new Date(happened_at.replace(/\s/, 'T'));
  if (Number.isNaN(happenedAt.getTime()) || isTooEarlyForTransactionDate(happenedAt)) {
    throw new InvalidRequest('/happened_at is no moment that a Transaction can have.');
  }
  return happenedAt;
}

/** The contract's `ExpenseTransaction`. */
function expenseBody(expense: ExpenseView) {
  return {
    kind: expense.kind,
    ...transactionBody(expense),
    group: refBody(expense.group),
    category: refBody(expense.category),
    payer: refBody(expense.payer),
    merchant: expense.merchant,
    split: expense.split,
    shares: expense.shares.map(({ member, amount }) => ({ member: refBody(member), amount })),
  };
}

/** The contract's `IncomeTransaction`. */
function incomeBody(income: IncomeView) {
  return { kind: income.kind, ...transactionBody(income), account: accountBody(income.account) };
}

/** The contract's `TransferTransaction`. */
function transferBody(transfer: TransferView) {
  return {
    kind: transfer.kind,
    ...transactionBody(transfer),
    from_account: accountBody(transfer.fromAccount),
    to_account: accountBody(transfer.toAccount),
  };
}

/** The fields that every kind has in the contract's `Transaction`. */
function transactionBody(transaction: TransactionView) {
  return {
    id: transaction.id,
    revision: transaction.revision,
    recorded_by: transaction.recordedBy && refBody(transaction.recordedBy),
    recorded_at: transaction.recordedAt,
    happened_at: transaction.happenedAt,
    happened_on: transaction.happenedOn,
    amount: transaction.amount,
    note: transaction.note,
    my_account: transaction.myAccount && accountBody(transaction.myAccount),
    can_change: transaction.canChange,
    deleted_at: transaction.deletedAt,
  };
}

/** The contract's `GroupRef`, `MemberRef`, or `Category`. All three are an id and a name. */
function refBody({ id, name }: { id: Id; name: string }) {
  return { id, name };
}

/** The contract's `TransactionAccount`. */
function accountBody({ id, name, isUntracked, isClosed }: SenderAccount) {
  return { id, name, is_untracked: isUntracked, is_closed: isClosed };
}
