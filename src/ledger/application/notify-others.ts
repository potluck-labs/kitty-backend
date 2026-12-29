import { Injectable } from '@nestjs/common';
import {
  type NotificationContent,
  NotificationsFrontDesk,
} from '../../notifications/application/front-desk.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { UsersFrontDesk } from '../../users/application/front-desk.js';
import { type ConcernedByEdit, hearsOfNew, type UserParty } from '../domain/party.js';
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

export interface EditedTransaction extends TransactionChange {
  /** The sender's Member in its Group. */
  readonly editedBy: { readonly id: Id; readonly name: string };
  /** The Users it concerns, who `withPrevious` gives. The sender can be one of them. */
  readonly concerned: readonly ConcernedWithPrevious[];
}

/** A User whom an edit concerns, with the Transaction as they saw it before. */
interface ConcernedWithPrevious extends ConcernedByEdit {
  readonly previous: TransactionBody;
}

export interface DeletedTransaction extends TransactionChange {
  /** The sender's Member in its Group. */
  readonly deletedBy: { readonly id: Id; readonly name: string };
  /** The Users it concerns, who `usersConcernedBy` gives. The sender can be one of them. */
  readonly userIds: readonly Id[];
}

/**
 * Tells the Users whom a Transaction concerns about it, but never the sender: its Parties, the
 * Member who recorded it, and anyone an edit took off it. Each hears in their private chat and
 * never in the Group's Channel chat.
 *
 * The use case that writes the Transaction calls this in its unit of work, once the Transaction is
 * saved. Only `withPrevious` comes before that. The class is part of that use case, so it looks up
 * the recipients and passes them to the notifications front desk (local ADR 0010).
 */
@Injectable()
export class NotifyOthers {
  constructor(
    private readonly users: UsersFrontDesk,
    private readonly notifications: NotificationsFrontDesk,
    private readonly getTransaction: GetTransaction,
  ) {}

  /**
   * Tells about a new Transaction, but only the Parties who `hearsOfNew` says hear of it. A Party
   * whose Untracked money it moved gets `untracked_money_added`, and any other Party gets
   * `transaction_recorded`.
   */
  async ofNew({ isInLinkedChat, parties, ...change }: NewTransaction): Promise<void> {
    await this.tell(
      change,
      parties.filter((party) => hearsOfNew(party, { isInLinkedChat })),
      contentOfNew,
    );
  }

  /**
   * Adds the Transaction as each of these Users sees it now. An edit calls this before it saves its
   * revision, because `GET` shows only the current one from then on.
   */
  async withPrevious(
    concerned: readonly ConcernedByEdit[],
    transactionId: Id,
  ): Promise<ConcernedWithPrevious[]> {
    const withPrevious: ConcernedWithPrevious[] = [];
    for (const user of concerned) {
      const seen = await this.getTransaction.execute({ userId: user.userId, transactionId });
      withPrevious.push({ ...user, previous: transactionBody(seen) });
    }
    return withPrevious;
  }

  /**
   * Tells the Users whom an edit concerns, wherever it came from. Call it once the new revision is
   * saved. A User who is new on a side of the money that goes to their Untracked money gets
   * `untracked_money_added`, and any other gets `transaction_edited`.
   */
  async ofEdited({ editedBy, concerned, ...change }: EditedTransaction): Promise<void> {
    const { id, name } = editedBy;
    await this.tell(change, concerned, ({ newOnUntrackedMoney, previous }, current) =>
      newOnUntrackedMoney === null
        ? {
            type: 'transaction_edited',
            data: { previous, current, edited_by: { id, name } },
          }
        : contentOfNew(newOnUntrackedMoney, current),
    );
  }

  /**
   * Tells the Users whom a delete concerns, wherever it came from. Call it once the Transaction is
   * deleted, so each of them gets it as `GET` shows it from then on.
   */
  async ofDeleted({ deletedBy, userIds, ...change }: DeletedTransaction): Promise<void> {
    const { id, name } = deletedBy;
    await this.tell(
      change,
      userIds.map((userId) => ({ userId })),
      (_user, transaction) => ({
        type: 'transaction_deleted',
        data: { transaction, deleted_by: { id, name } },
      }),
    );
  }

  /**
   * Writes one Notification to each of these Users, with the Transaction as that User sees it.
   * It leaves out the sender, and a User with no identity in the Channel.
   */
  private async tell<Told extends { readonly userId: Id }>(
    { transactionId, userId: sender, channel }: TransactionChange,
    users: readonly Told[],
    contentFor: (user: Told, transaction: TransactionBody) => NotificationContent,
  ): Promise<void> {
    const others = users.filter(({ userId }) => userId !== sender);
    const userIds = others.map(({ userId }) => userId);
    const externalIds = await this.users.channelUserIdsOf(userIds, channel);
    for (const user of others) {
      const { userId } = user;
      const externalId = externalIds.get(userId);
      if (externalId === undefined) continue;
      const seen = await this.getTransaction.execute({ userId, transactionId });
      await this.notifications.write({
        channel,
        recipients: [{ kind: 'user', userId, externalId }],
        content: contentFor(user, transactionBody(seen)),
      });
    }
  }
}

/** What a Party hears of a Transaction that is new to them, with the Transaction as they see it. */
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
