import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { checkIncome, type IncomeFields, incomePostings, newIncome } from '../domain/income.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { GetTransaction } from './get-transaction.js';
import { placePostings } from './place-postings.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import type { TransactionView } from './transaction-view.js';

export interface RecordIncomeRequest extends IncomeFields {
  readonly userId: Id;
}

/** Records an Income in the sender's Book, all or nothing. */
@Injectable()
export class RecordIncome {
  constructor(
    private readonly users: UsersFrontDesk,
    @Inject(BOOK_REPOSITORY) private readonly books: BookRepository,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
    private readonly getTransaction: GetTransaction,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ userId, ...fields }: RecordIncomeRequest): Promise<TransactionView> {
    return this.unitOfWork.allOrNothing(async () => {
      const sender = await this.users.lockSender(userId);
      const now = this.clock.now();
      const account = checkIncome(fields, sender, now);

      const postings = await placePostings(
        this.books,
        incomePostings(fields, account, { kind: 'user', id: userId }),
        this.newId,
      );
      const income = newIncome(fields, { postings, timeZone: sender.timeZone, now }, this.newId);
      await this.transactions.add(income);
      return this.getTransaction.execute({ userId, transactionId: income.id });
    });
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
