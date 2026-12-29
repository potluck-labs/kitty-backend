import { Injectable } from '@nestjs/common';
import {
  type NotificationContent,
  NotificationsFrontDesk,
} from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import type { UserParty } from '../domain/party.js';
import { GetTransaction } from './get-transaction.js';
import { type TransactionBody, transactionBody } from './transaction-body.js';

/** A change to a Transaction, by the User who made it. */
interface TransactionChange {
  readonly transactionId: Id;
  /** The sender, who never gets a Notification about what they did. */
  readonly userId: Id;
  /** The Channel the sender used, which delivers the Notifications. */
  readonly channel: Channel;
}

export interface NewTransaction extends TransactionChange {
  /** Whether it was recorded in the Group's linked chat, where everyone sees the receipt. */
  readonly isInLinkedChat: boolean;
  readonly parties: readonly UserParty[];
}

/**
 * Tells the Parties of a Transaction about it, each in their private chat and never in a group
 * chat. The use case that writes the Transaction calls this in its unit of work, once the
 * Transaction is saved. This is part of that use case, so it looks up the recipients and passes
 * them to the notifications front desk (local ADR 0010).
 */
@Injectable()
export class NotifyParties {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly notifications: NotificationsFrontDesk,
    private readonly getTransaction: GetTransaction,
  ) {}

  /**
   * Tells about a new Transaction. A Party whose Untracked money it moved gets
   * `untracked_money_added`, wherever it was recorded, because they must pick an Account. Any other
   * Party gets `transaction_recorded`, but none when it was recorded in the linked chat.
   */
  async ofNew({ isInLinkedChat, parties, ...change }: NewTransaction): Promise<void> {
    await this.tell(
      change,
      parties.filter(({ onUntrackedMoney }) => onUntrackedMoney !== null || !isInLinkedChat),
      contentOfNew,
    );
  }

  /**
   * Writes one Notification to each of these Parties, with the Transaction as that Party sees it.
   * It leaves out the sender, and a User with no identity in the Channel.
   */
  private async tell(
    { transactionId, userId: sender, channel }: TransactionChange,
    parties: readonly UserParty[],
    contentFor: (party: UserParty, transaction: TransactionBody) => NotificationContent,
  ): Promise<void> {
    const others = parties.filter(({ userId }) => userId !== sender);
    const userIds = others.map(({ userId }) => userId);
    const externalIds = await this.users.channelUserIdsOf(userIds, channel);
    for (const party of others) {
      const { userId } = party;
      const externalId = externalIds.get(userId);
      if (externalId === undefined) continue;
      const seen = await this.getTransaction.execute({ userId, transactionId });
      await this.notifications.write({
        channel,
        recipients: [{ kind: 'user', userId, externalId }],
        content: contentFor(party, transactionBody(seen)),
      });
    }
  }
}

/** What a Party hears about a new Transaction, with the Transaction as they see it. */
function contentOfNew(
  { share, onUntrackedMoney }: UserParty,
  transaction: TransactionBody,
): NotificationContent {
  return onUntrackedMoney === null
    ? { type: 'transaction_recorded', data: { transaction, my_share: share } }
    : {
        type: 'untracked_money_added',
        data: { transaction, ...onUntrackedMoney, my_share: share },
      };
}
