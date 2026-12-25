import { Inject, Injectable } from '@nestjs/common';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { checkTransfer, newTransfer, type TransferFields } from '../domain/transfer.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import { type TransferView, transferView } from './transaction-view.js';

export interface RecordTransferRequest extends TransferFields {
  readonly userId: Id;
}

/** Records a Transfer in the sender's Book, all or nothing. */
@Injectable()
export class RecordTransfer {
  constructor(
    private readonly users: UsersFrontDesk,
    @Inject(BOOK_REPOSITORY) private readonly books: BookRepository,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ userId, ...fields }: RecordTransferRequest): Promise<TransferView> {
    return this.unitOfWork.allOrNothing(async () => {
      const sender = await this.users.lockSender(userId);
      const now = this.clock.now();
      const accounts = checkTransfer(fields, sender, now);

      // Both Accounts got their Ledger account, and the sender their Book, when they opened.
      const fromLedgerAccountId = await this.books.ledgerAccountOf(accounts.from.id);
      const toLedgerAccountId = await this.books.ledgerAccountOf(accounts.to.id);
      const transfer = newTransfer(
        fields,
        { fromLedgerAccountId, toLedgerAccountId, timeZone: sender.timeZone, now },
        this.newId,
      );
      await this.transactions.add(transfer);
      return transferView(transfer, accounts, toLedgerAccountId);
    });
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
