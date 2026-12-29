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
      const { transaction, inGroup } = await lockForChange(this.transactions, this.groups, change);
      const by = inGroup?.ownMember.id ?? null;
      const deletion = deletionOf(transaction, { by, now: this.clock.now() }, this.newId);
      await this.transactions.addDeletion(transactionId, deletion);
      if (inGroup === null) return;
      await this.notifyParties.ofDeleted({
        transactionId,
        userId,
        channel,
        deletedBy: inGroup.ownMember,
        userIds: usersConcernedBy(transaction, inGroup.group),
      });
    });
  }

  private readonly newId = (): Id => newId(this.clock, this.random);
}
