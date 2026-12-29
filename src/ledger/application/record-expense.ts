import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { NotBuilt } from '../../shared/not-built.js';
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
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
import { placePostings } from './place-postings.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import { type ExpenseView, expenseView } from './transaction-view.js';

export interface RecordExpenseRequest extends ExpenseFields {
  readonly userId: Id;
}

/** Records an Expense that the sender paid, in the Book of every Party, all or nothing. */
@Injectable()
export class RecordExpense {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly groups: GroupsFrontDesk,
    @Inject(CATEGORY_REPOSITORY) private readonly categories: CategoryRepository,
    @Inject(BOOK_REPOSITORY) private readonly books: BookRepository,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ userId, ...fields }: RecordExpenseRequest): Promise<ExpenseView> {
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
      // What another Member paid goes to their Untracked money, which comes in issue #91.
      if (checked.payer.id !== checked.recordedBy.id) throw new NotBuilt();

      const postings = await placePostings(
        this.books,
        expensePostings(fields, checked, shares),
        this.newId,
      );
      const expense = newExpense(
        fields,
        checked,
        { postings, timeZone: sender.timeZone, now },
        this.newId,
      );
      await this.transactions.add(expense);
      return expenseView(expense, checked, { amount: fields.amount, split: fields.split, shares });
    });
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
