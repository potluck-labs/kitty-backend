import { Body, Controller, HttpCode, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ActingUser, NeedsUser } from '../../../http/actor.js';
import { InvalidRequest } from '../../../http/problems.js';
import type { Id } from '../../../shared/ids.js';
import { canBeStoredAsSent } from '../../../shared/stored-text.js';
import { NotBuilt } from '../../application/not-built.js';
import { RecordIncome } from '../../application/record-income.js';
import type { IncomeView } from '../../application/transaction-view.js';
import type { SenderAccount } from '../../domain/sender.js';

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

/** A kind that has no use case yet. */
interface UnbuiltRequest {
  kind: 'expense' | 'loan' | 'settlement' | 'transfer';
}

/** The body of `POST /v1/transactions`. The request check has held it to `TransactionRequest`. */
type TransactionRequest = IncomeRequest | UnbuiltRequest;

/**
 * A day after the year 1 starts in UTC, so every moment from here on has a Transaction date in
 * every time zone. One after the year 9999 has none either, but the future rule refuses it.
 */
const EARLIEST_HAPPENED_AT = new Date('0001-01-02T00:00:00.000Z');

/** `/v1/transactions`: records a Transaction for the acting User. */
@Controller('v1/transactions')
export class TransactionsController {
  constructor(private readonly recordIncome: RecordIncome) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async create(
    @ActingUser() userId: Id,
    @Body() body: TransactionRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    if (body.kind !== 'income') throw new NotBuilt();
    const income = await this.recordIncome.execute({
      userId,
      amount: body.amount,
      accountId: body.account_id,
      note: noteOf(body),
      happenedAt: happenedAtOf(body),
    });
    response.setHeader('ETag', `"${String(income.revision)}"`);
    return incomeBody(income);
  }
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
  // Every comparison with an Invalid Date is false, so this refuses one too.
  if (!(happenedAt >= EARLIEST_HAPPENED_AT)) {
    throw new InvalidRequest('/happened_at is no moment that a Transaction can have.');
  }
  return happenedAt;
}

/** The contract's `IncomeTransaction`. */
function incomeBody(income: IncomeView) {
  return {
    id: income.id,
    kind: income.kind,
    revision: income.revision,
    recorded_by: income.recordedBy,
    recorded_at: income.recordedAt,
    happened_at: income.happenedAt,
    happened_on: income.happenedOn,
    amount: income.amount,
    note: income.note,
    account: accountBody(income.account),
    my_account: accountBody(income.myAccount),
    can_change: income.canChange,
    deleted_at: income.deletedAt,
  };
}

/** The contract's `TransactionAccount`. */
function accountBody({ id, name, isUntracked, isClosed }: SenderAccount) {
  return { id, name, is_untracked: isUntracked, is_closed: isClosed };
}
