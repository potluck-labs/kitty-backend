import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Res } from '@nestjs/common';
import type { Response } from 'express';
import { type ActingIdentity, ActingUser, Actor, NeedsUser } from '../../../http/actor.js';
import { IfMatchRevision } from '../../../http/if-match.js';
import { InvalidRequest } from '../../../http/problems.js';
import type { Channel } from '../../../shared/channel.js';
import type { Id } from '../../../shared/ids.js';
import { canBeStoredAsSent } from '../../../shared/stored-text.js';
import { isTooEarlyForTransactionDate } from '../../../shared/transaction-date.js';
import { DeleteTransaction } from '../../application/delete-transaction.js';
import { EditTransaction, type TransactionEdit } from '../../application/edit-transaction.js';
import { GetTransaction } from '../../application/get-transaction.js';
import { RecordExpense } from '../../application/record-expense.js';
import { RecordIncome } from '../../application/record-income.js';
import { RecordLoanOrSettlement } from '../../application/record-loan-or-settlement.js';
import { RecordTransfer } from '../../application/record-transfer.js';
import { transactionBody } from '../../application/transaction-body.js';
import type { TransactionView } from '../../application/transaction-view.js';
import type { ExpenseFields } from '../../domain/expense.js';
import type { IncomeFields } from '../../domain/income.js';
import type { LoanOrSettlementFields } from '../../domain/loan-and-settlement.js';
import type { Split } from '../../domain/split.js';
import type { TransactionFields } from '../../domain/transaction.js';
import type { TransferFields } from '../../domain/transfer.js';

/** The fields that every kind has in the body of a `POST` or a `PUT`. */
interface TransactionFieldsRequest {
  /** In cents. */
  amount: number;
  note?: string | null;
  /** The moment it happened. Left out, a `POST` takes now, and a `PUT` keeps the one it had. */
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
  /** The chat the command came from. Only for Notifications. */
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
  /** The chat the command came from. Only for Notifications. */
  origin_chat_id?: string;
}

interface SettlementRequest extends TransactionFieldsRequest {
  kind: 'settlement';
  group_id: Id;
  payer_member_id: Id;
  payee_member_id: Id;
  /** The one balance it changes. */
  balance: 'shared' | 'loan';
  account_id?: Id;
  /** The chat the command came from. Only for Notifications. */
  origin_chat_id?: string;
}

/**
 * The body of `POST /v1/transactions` and `PUT /v1/transactions/{transaction_id}`. The request check
 * has held it to `TransactionRequest`.
 */
type TransactionRequest =
  ExpenseRequest | IncomeRequest | TransferRequest | LoanRequest | SettlementRequest;

/** `/v1/transactions`: records Transactions for the acting User, and reads, edits, and deletes one. */
@Controller('v1/transactions')
export class TransactionsController {
  constructor(
    private readonly getTransaction: GetTransaction,
    private readonly editTransaction: EditTransaction,
    private readonly deleteTransaction: DeleteTransaction,
    private readonly recordExpense: RecordExpense,
    private readonly recordIncome: RecordIncome,
    private readonly recordTransfer: RecordTransfer,
    private readonly recordLoanOrSettlement: RecordLoanOrSettlement,
  ) {}

  @Post()
  @HttpCode(201)
  @NeedsUser()
  async create(
    @ActingUser() userId: Id,
    @Actor() { channel }: ActingIdentity,
    @Body() body: TransactionRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    return sendTransaction(response, await this.record({ userId, channel }, body));
  }

  @Get(':transaction_id')
  @NeedsUser()
  async read(
    @ActingUser() userId: Id,
    @Param('transaction_id') transactionId: Id,
    @Res({ passthrough: true }) response: Response,
  ) {
    return sendTransaction(response, await this.getTransaction.execute({ userId, transactionId }));
  }

  @Put(':transaction_id')
  @NeedsUser()
  async replace(
    @ActingUser() userId: Id,
    @Actor() { channel }: ActingIdentity,
    @Param('transaction_id') transactionId: Id,
    @IfMatchRevision() revision: number,
    @Body() body: TransactionRequest,
    @Res({ passthrough: true }) response: Response,
  ) {
    const edit = editOf(body);
    return sendTransaction(
      response,
      await this.editTransaction.execute({ userId, channel, transactionId, revision, edit }),
    );
  }

  @Delete(':transaction_id')
  @HttpCode(204)
  @NeedsUser()
  async delete(
    @ActingUser() userId: Id,
    @Actor() { channel }: ActingIdentity,
    @Param('transaction_id') transactionId: Id,
    @IfMatchRevision() revision: number,
  ): Promise<void> {
    await this.deleteTransaction.execute({ userId, channel, transactionId, revision });
  }

  /** Records it with the use case of its kind. */
  private record(
    { userId, channel }: { userId: Id; channel: Channel },
    body: TransactionRequest,
  ): Promise<TransactionView> {
    switch (body.kind) {
      case 'expense':
        return this.recordExpense.execute({
          userId,
          ...expenseFieldsOf(body),
          channel,
          originChatId: body.origin_chat_id,
        });
      case 'income':
        return this.recordIncome.execute({ userId, ...incomeFieldsOf(body) });
      case 'transfer':
        return this.recordTransfer.execute({ userId, ...transferFieldsOf(body) });
      case 'loan':
      case 'settlement':
        return this.recordLoanOrSettlement.execute({
          userId,
          ...loanOrSettlementFieldsOf(body),
          channel,
          originChatId: body.origin_chat_id,
        });
    }
  }
}

/** The body of a response with this Transaction, which gets the `ETag` that names its revision. */
function sendTransaction(response: Response, transaction: TransactionView) {
  response.setHeader('ETag', `"${String(transaction.revision)}"`);
  return transactionBody(transaction);
}

/** The body of a `PUT`, as the use case takes it. */
function editOf(body: TransactionRequest): TransactionEdit {
  switch (body.kind) {
    case 'income':
      return { kind: body.kind, ...incomeFieldsOf(body) };
    case 'transfer':
      return { kind: body.kind, ...transferFieldsOf(body) };
    case 'expense':
      return { kind: body.kind, ...expenseFieldsOf(body) };
    case 'loan':
    case 'settlement':
      return loanOrSettlementFieldsOf(body);
  }
}

function expenseFieldsOf(body: ExpenseRequest): ExpenseFields {
  return {
    ...fieldsOf(body),
    groupId: body.group_id,
    categoryId: body.category_id,
    payerMemberId: body.payer_member_id,
    accountId: body.account_id,
    split: splitOf(body.split),
    merchant: storableText('merchant', body.merchant),
  };
}

function loanOrSettlementFieldsOf(body: LoanRequest | SettlementRequest): LoanOrSettlementFields {
  const fields = { ...fieldsOf(body), groupId: body.group_id, accountId: body.account_id };
  switch (body.kind) {
    case 'loan':
      return {
        kind: body.kind,
        ...fields,
        lenderMemberId: body.lender_member_id,
        borrowerMemberId: body.borrower_member_id,
      };
    case 'settlement':
      return {
        kind: body.kind,
        ...fields,
        payerMemberId: body.payer_member_id,
        payeeMemberId: body.payee_member_id,
        balance: body.balance,
      };
  }
}

function incomeFieldsOf(body: IncomeRequest): IncomeFields {
  return { ...fieldsOf(body), accountId: body.account_id };
}

function transferFieldsOf(body: TransferRequest): TransferFields {
  return {
    ...fieldsOf(body),
    fromAccountId: body.from_account_id,
    toAccountId: body.to_account_id,
  };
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
 * The moment it happened, or undefined when it is left out. The schema lets through times that
 * JavaScript has no moment for, such as a leap second, and the year 0, which has no Transaction
 * date. The contract has no code for them. Only a broken Channel sends one.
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
