import { Inject, Injectable } from '@nestjs/common';
import { GroupsFrontDesk } from '../../groups/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import { CLOCK, type Clock } from '../../shared/clock.js';
import { type Id, newId } from '../../shared/ids.js';
import { RANDOM, type Random } from '../../shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { deletionOf } from '../domain/deletion.js';
import { usersConcernedBy } from '../domain/party.js';
import type { RecordedTransaction } from '../domain/recorded-transaction.js';
import { ownGroup } from '../domain/transaction.js';
import { type ChangeRequest, lockForChange } from './lock-for-change.js';
import { NotifyParties } from './notify-parties.js';
import { TRANSACTION_REPOSITORY, type TransactionRepository } from './transaction-repository.js';

export interface DeleteTransactionRequest extends ChangeRequest {
  /** The Channel the User used. It delivers the Notifications to the others. */
  readonly channel: Channel;
}

/**
 * Takes back a Transaction of any kind, all or nothing, so every balance is as if it never
 * happened. It asks nothing about the Accounts it was on, so it moves money on a Closed Account
 * too, and on another User's.
 */
@Injectable()
export class DeleteTransaction {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly groups: GroupsFrontDesk,
    @Inject(TRANSACTION_REPOSITORY) private readonly transactions: TransactionRepository,
    private readonly notifyParties: NotifyParties,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(RANDOM) private readonly random: Random,
  ) {}

  execute({ channel, ...change }: DeleteTransactionRequest): Promise<void> {
    const { userId, transactionId } = change;
    return this.unitOfWork.allOrNothing(async () => {
      await this.users.lockUser(userId);
      const transaction = await lockForChange(this.transactions, this.groups, change);
      const seen = await this.groupOf(transaction, userId);
      const by = seen?.ownMember.id ?? null;
      const deletion = deletionOf(transaction, { by, now: this.clock.now() }, this.newId);
      await this.transactions.addDeletion(transactionId, deletion);
      if (seen === null) return;
      await this.notifyParties.ofDeleted({
        transactionId,
        userId,
        channel,
        deletedBy: seen.ownMember,
        userIds: usersConcernedBy(transaction, seen.group),
      });
    });
  }

  /** The Transaction's Group and the User's Member in it, or `null` when it has no Group. */
  private async groupOf({ groupId }: RecordedTransaction, userId: Id) {
    if (groupId === null) return null;
    return ownGroup({ userId, groups: await this.groups.currentGroupsOf(userId) }, groupId);
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
