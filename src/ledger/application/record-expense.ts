import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import {
  checkExpense,
  type ExpenseFields,
  expensePostings,
  newExpense,
  sharesOf,
} from '../domain/expense.js';
import { untrackedMoney } from '../domain/planned-posting.js';
import type { GroupMember } from '../domain/sender.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
import { GetTransaction } from './get-transaction.js';
import { placePostings } from './place-postings.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import type { TransactionView } from './transaction-view.js';

export interface RecordExpenseRequest extends ExpenseFields {
  readonly userId: Id;
}

/**
 * Records an Expense that any current Member paid, in the Book of every Party, all or nothing.
 */
@Injectable()
export class RecordExpense {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly groups: GroupsFrontDesk,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(BOOK_REPOSITORY) private readonly books: BookRepository,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
    private readonly getTransaction: GetTransaction,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ userId, ...fields }: RecordExpenseRequest): Promise<TransactionView> {
    return this.unitOfWork.allOrNothing(async () => {
      const sender = await this.users.lockSender(userId);
      const now = this.clock.now();
      const checked = checkExpense(
        fields,
        sender,
        {
          userId,
          groups: await this.groups.currentGroupsOf(userId),
          category: await this.categories.findById(fields.categoryId),
        },
        now,
      );
      const shares = sharesOf(fields, checked, this.random);
      const paidFrom =
        checked.account ?? untrackedMoney(await this.untrackedMoneyIdOf(checked.payer));

      const postings = await placePostings(
        this.books,
        expensePostings(fields, checked, shares, paidFrom),
        this.newId,
      );
      const expense = newExpense(
        fields,
        checked,
        { postings, timeZone: sender.timeZone, now },
        this.newId,
      );
      await this.transactions.add(expense);
      return this.getTransaction.execute({ userId, transactionId: expense.id });
    });
  }

  /** Holds no lock on another User, because Untracked money never closes and is never deleted. */
  private async untrackedMoneyIdOf(member: GroupMember): Promise<Id> {
    return member.userId === null
      ? member.untrackedMoneyId
      : this.users.untrackedMoneyIdOf(member.userId);
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
