import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import {
  checkLoanOrSettlement,
  type LoanOrSettlementFields,
  loanOrSettlementParties,
  loanOrSettlementPostings,
  newLoanOrSettlement,
} from '../domain/loan-and-settlement.js';
import { isLinkedChat } from '../domain/sender.js';
import { BOOK_REPOSITORY, type BookRepository } from './book-repository.js';
import { GetTransaction } from './get-transaction.js';
import { NotifyParties } from './notify-parties.js';
import { placePostings } from './place-postings.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';
import type { TransactionView } from './transaction-view.js';
import { untrackedMoneyOf } from './untracked-money-of.js';

export type RecordLoanOrSettlementRequest = LoanOrSettlementFields & {
  readonly userId: Id;
  /** The Channel the sender used. It delivers the Notification to the other Member. */
  readonly channel: Channel;
  /** The chat the command came from, or undefined when the Channel names none. */
  readonly originChatId: string | undefined;
};

/**
 * Records a Loan or a Settlement between the sender and another current Member, in both their
 * Books, all or nothing. One use case does both, because they differ only in what the contract
 * calls the two Members, and in which balance the money counts toward.
 */
@Injectable()
export class RecordLoanOrSettlement {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly groups: GroupsFrontDesk,
    @Inject(BOOK_REPOSITORY) private readonly books: BookRepository,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
    private readonly getTransaction: GetTransaction,
    private readonly notifyParties: NotifyParties,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({
    userId,
    channel,
    originChatId,
    ...fields
  }: RecordLoanOrSettlementRequest): Promise<TransactionView> {
    return this.unitOfWork.allOrNothing(async () => {
      const sender = await this.users.lockSender(userId);
      const groups = await this.groups.currentGroupsOf(userId);
      const now = this.clock.now();
      const checked = checkLoanOrSettlement(fields, sender, { userId, groups }, now);
      const othersMoney = await untrackedMoneyOf(this.users, checked.other);

      const postings = await placePostings(
        this.books,
        loanOrSettlementPostings(fields, checked, othersMoney),
        this.newId,
      );
      const recorded = newLoanOrSettlement(
        fields,
        checked,
        { postings, timeZone: sender.timeZone, now },
        this.newId,
      );
      await this.transactions.add(recorded);
      await this.notifyParties.ofNew({
        transactionId: recorded.id,
        userId,
        channel,
        isInLinkedChat: isLinkedChat(checked.group, { channel, chatId: originChatId }),
        parties: loanOrSettlementParties(fields, checked, othersMoney),
      });
      return this.getTransaction.execute({ userId, transactionId: recorded.id });
    });
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
