import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { NotBuilt } from '../../shared/not-built.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { newBook } from '../domain/book.js';
import { checkExpense, type ExpenseFields, newExpense, sharesOf } from '../domain/expense.js';
import type { SenderAccount } from '../domain/sender.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { CATEGORY_REPOSITORY, type CategoryRepository } from './category-repository.js';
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
      // What one Member owes another needs Postings that come in milestone 4. No Group has a second
      // Member before milestone 3, so until then no request gets here.
      const partyIds = [checked.payer.id, ...shares.map(({ memberId }) => memberId)];
      if (partyIds.some((id) => id !== checked.recordedBy.id)) throw new NotBuilt();

      const book = await this.books.addIfMissing(newBook(userId, this.newId));
      const paidFromLedgerAccountId = await this.ledgerAccountOf(checked.account, book.id);
      const categoryTotalLedgerAccountId = await this.books.addCategoryTotalLedgerAccountIfMissing({
        id: this.newId(),
        bookId: book.id,
        categoryId: checked.category.id,
      });
      const expense = newExpense(
        fields,
        checked,
        {
          categoryTotalLedgerAccountId,
          paidFromLedgerAccountId,
          correctionLedgerAccountId: book.correctionLedgerAccountId,
          timeZone: sender.timeZone,
          now,
        },
        this.newId,
      );
      await this.transactions.add(expense);
      return expenseView(expense, checked, { amount: fields.amount, split: fields.split, shares });
    });
  }

  /** Only Untracked money can have none yet, because every other Account gets it on opening. */
  private ledgerAccountOf({ id: accountId, isUntracked }: SenderAccount, bookId: Id): Promise<Id> {
    return isUntracked
      ? this.books.addUntrackedMoneyLedgerAccountIfMissing({ id: this.newId(), bookId, accountId })
      : this.books.ledgerAccountOf(accountId);
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
