import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { NotFound } from '../../shared/refusals.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import {
  mayReadWithNoGroup,
  readExpense,
  readLoanOrSettlement,
  type RecordedTransaction,
} from '../domain/recorded-transaction.js';
import { ownGroup } from '../domain/transaction.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import {
  expenseView,
  incomeView,
  loanView,
  settlementView,
  type TransactionView,
  transferView,
} from './transaction-view.js';

export interface GetTransactionRequest {
  /** The reader, who can be anyone and not only the sender. */
  readonly userId: Id;
  readonly transactionId: Id;
}

/**
 * Reads a Transaction as one User sees it. Every current Member of its Group may read an Expense, a
 * Loan, or a Settlement, and only its owner a Transfer or an Income. Anyone else gets `NotFound`, as
 * for an unknown id.
 *
 * This is the only way to show a Transaction. The use cases that record or edit one, and
 * `NotifyOthers`, call it too, in the unit of work that changes it. There it sees what that has
 * written so far, so before the change it still shows the Transaction as it was. It locks nothing,
 * so it can run there for each of several Users.
 */
@Injectable()
export class GetTransaction {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly groups: GroupsFrontDesk,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
  ) {}

  async execute({ userId, transactionId }: GetTransactionRequest): Promise<TransactionView> {
    const transaction = await this.transactions.findById(transactionId);
    if (transaction === undefined) throw new NotFound();
    return transaction.groupId === null
      ? this.withNoGroup(transaction, userId)
      : this.inGroup(transaction, transaction.groupId, userId);
  }

  private async withNoGroup(
    transaction: RecordedTransaction,
    userId: Id,
  ): Promise<TransactionView> {
    if (!mayReadWithNoGroup(transaction, userId)) throw new NotFound();
    const reader = { userId, ownMemberId: null, accounts: await this.users.accountsOf(userId) };
    switch (transaction.kind) {
      case 'income':
        return incomeView(transaction, reader);
      case 'transfer':
        return transferView(transaction, reader);
      // Named one by one, so a new kind fails the type check here.
      case 'expense':
      case 'loan':
      case 'settlement':
        throw new Error(`The ${transaction.kind} has no Group.`);
    }
  }

  private async inGroup(
    transaction: RecordedTransaction,
    groupId: Id,
    userId: Id,
  ): Promise<TransactionView> {
    const groups = await this.groups.currentGroupsOf(userId);
    const { group, ownMember } = ownGroup({ userId, groups }, groupId);
    const accounts = await this.users.accountsOf(userId);
    const reader = { userId, ownMemberId: ownMember.id, accounts };
    switch (transaction.kind) {
      case 'expense': {
        const read = readExpense(transaction, group);
        const category = await this.categories.findById(read.categoryId);
        if (category === undefined) throw new Error('The Expense has no Category.');
        return expenseView(transaction, { ...read, group, category }, reader);
      }
      case 'loan':
        return loanView(
          transaction,
          { ...readLoanOrSettlement(transaction, group), group },
          reader,
        );
      case 'settlement':
        return settlementView(
          transaction,
          { ...readLoanOrSettlement(transaction, group), group },
          reader,
        );
      case 'income':
      case 'transfer':
        throw new Error(`The ${transaction.kind} has a Group.`);
    }
  }
}
