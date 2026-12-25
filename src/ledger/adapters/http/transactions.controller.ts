import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import { InvalidRequest } from '../../../http/problems.js';
import type { Id } from '../../../shared/ids.js';
import { canBeStoredAsSent } from '../../../shared/stored-text.js';
import { isTooEarlyForTransactionDate } from '../../../shared/transaction-date.js';
import { NotBuilt } from '../../application/not-built.js';
import { RecordIncome } from '../../application/record-income.js';
import { RecordTransfer } from '../../application/record-transfer.js';
import type {
  IncomeView,
  TransactionView,
  TransferView,
} from '../../application/transaction-view.js';
import type { SenderAccount } from '../../domain/sender.js';
import type { TransactionFields } from '../../domain/transaction.js';

/** The fields that every kind has in the body of `POST /v1/transactions`. */
interface TransactionFieldsRequest {
  /** In cents. */
  amount: number;
  note?: string | null;
  /** The moment it happened. Now when it is left out. */
  happened_at?: string;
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

/** A kind that has no use case yet. */
interface UnbuiltRequest {
  kind: 'expense' | 'loan' | 'settlement';
}

/** The body of `POST /v1/transactions`. The request check has held it to `TransactionRequest`. */
type TransactionRequest = IncomeRequest | TransferRequest | UnbuiltRequest;

/** `/v1/transactions`: records a Transaction for the acting User. */
@Controller('v1/transactions')
export class TransactionsController {
  constructor(
    private readonly recordIncome: RecordIncome,
    private readonly recordTransfer: RecordTransfer,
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
      default:
        throw new NotBuilt();
    }
  }
}

/** The fields that every kind has, as the use cases take them. */
function fieldsOf(body: TransactionFieldsRequest): TransactionFields {
  return { amount: body.amount, note: noteOf(body), happenedAt: happenedAtOf(body) };
}

/**
 * The Note as sent, or `null` for none. The schema can't say that Postgres refuses some text, and
 * the contract has no code for such a Note. Only a broken Channel sends one.
 */
function noteOf({ note = null }: TransactionFieldsRequest): string | null {
  if (note !== null && !canBeStoredAsSent(note)) {
    throw new InvalidRequest('/note holds a NUL character or half of a surrogate pair.');
  }
  return note;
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
    recorded_by: transaction.recordedBy,
    recorded_at: transaction.recordedAt,
    happened_at: transaction.happenedAt,
    happened_on: transaction.happenedOn,
    amount: transaction.amount,
    note: transaction.note,
    my_account: accountBody(transaction.myAccount),
    can_change: transaction.canChange,
    deleted_at: transaction.deletedAt,
  };
}

/** The contract's `TransactionAccount`. */
function accountBody({ id, name, isUntracked, isClosed }: SenderAccount) {
  return { id, name, is_untracked: isUntracked, is_closed: isClosed };
}
