import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Id } from '../../shared/ids.js';
import { NotFound } from '../../shared/refusals.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import {
  mayReadWithNoGroup,
  readExpense,
  type RecordedTransaction,
} from '../domain/recorded-transaction.js';
import { ownGroup } from '../domain/transaction.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import {
  type ExpenseView,
  expenseView,
  incomeView,
  type TransactionView,
  transferView,
} from './transaction-view.js';

export interface GetTransactionRequest {
  /** The reader, who can be anyone and not only the sender. */
  readonly userId: Id;
  readonly transactionId: Id;
}

/**
 * Reads a Transaction as one User sees it. A current Member of its Group may read an Expense, and
 * only its owner a Transfer or an Income. Anyone else gets `NotFound`, as for an unknown id.
 *
 * This is the only way to show a Transaction. The use cases that record one call it too, in their
 * unit of work, where it sees what they wrote. It locks nothing, so it can run there for each of
 * several Users.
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
    if (transaction.kind === 'expense') return this.expense(transaction, userId);

    if (!mayReadWithNoGroup(transaction, userId)) throw new NotFound();
    const reader = { userId, ownMemberId: null, accounts: await this.users.accountsOf(userId) };
    return transaction.kind === 'income'
      ? incomeView(transaction, reader)
      : transferView(transaction, reader);
  }

  private async expense(expense: RecordedTransaction, userId: Id): Promise<ExpenseView> {
    if (expense.groupId === null) throw new Error('The Expense has no Group.');
    const groups = await this.groups.currentGroupsOf(userId);
    const { group, ownMember } = ownGroup({ userId, groups }, expense.groupId);
    const read = readExpense(expense, group);
    const category = await this.categories.findById(read.categoryId);
    if (category === undefined) throw new Error('The Expense has no Category.');
    return expenseView(
      expense,
      { ...read, group, category },
      { userId, ownMemberId: ownMember.id, accounts: await this.users.accountsOf(userId) },
    );
  }
}
