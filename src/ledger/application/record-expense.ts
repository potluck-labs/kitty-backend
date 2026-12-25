import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { newBook } from '../domain/book.js';
import { checkExpense, type ExpenseFields, newExpense, sharesOf } from '../domain/expense.js';
import type { SenderAccount } from '../domain/sender.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
import { NotBuilt } from './not-built.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import { type ExpenseView, expenseView } from './transaction-view.js';

export interface RecordExpenseRequest extends ExpenseFields {
  readonly userId: Id;
}

/** Records an Expense that the sender paid and has the only Share of, all or nothing. */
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
      const parties = checkExpense(
        fields,
        sender,
        {
          userId,
          groups: await this.groups.currentGroupsOf(userId),
          category: await this.categories.findById(fields.categoryId),
        },
        now,
      );
      const shares = sharesOf(fields, parties, this.random);
      // What one Member owes another needs Postings that nothing makes yet. No Group has a second
      // Member before milestone 4, so no request gets here.
      const involved = [parties.payer.id, ...shares.map(({ memberId }) => memberId)];
      if (involved.some((id) => id !== parties.recordedBy.id)) throw new NotBuilt();

      const book = await this.books.addIfMissing(newBook(userId, this.newId));
      const paidFrom = await this.ledgerAccountOf(parties.account, book.id);
      const categoryTotal = await this.books.addCategoryTotalIfMissing({
        id: this.newId(),
        bookId: book.id,
        categoryId: parties.category.id,
      });
      const expense = newExpense(
        fields,
        parties,
        { paidFrom, categoryTotal, timeZone: sender.timeZone, now },
        this.newId,
      );
      await this.transactions.add(expense);
      return expenseView(expense, parties, { split: fields.split, shares, paidFrom });
    });
  }

  /** Only Untracked money can have none yet, because every other Account gets it on opening. */
  private ledgerAccountOf({ id: accountId, isUntracked }: SenderAccount, bookId: Id): Promise<Id> {
    return isUntracked
      ? this.books.addUntrackedMoneyIfMissing({ id: this.newId(), bookId, accountId })
      : this.books.ledgerAccountOf(accountId);
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
