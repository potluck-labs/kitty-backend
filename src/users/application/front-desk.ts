import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { PrivacyNotice } from '../domain/privacy-notice.js';
import { newUntrackedMoney, noticeToAccept, type User } from '../domain/user.js';
import { lockActingUser } from './acting-user.js';
import { KeepUsername, type KeepUsernameRequest } from './keep-username.js';
import { PRIVACY_NOTICES } from './privacy-notices.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

/** A User who records, edits, or deletes a Transaction, as other modules see them. */
export interface Sender {
  /** An IANA time zone name. */
  readonly timeZone: string;
  /** `null` until the User adds an Account. It is never Untracked money. */
  readonly defaultAccountId: Id | null;
  /** Open and Closed. An Account the User deleted is not in here. */
  readonly accounts: readonly OwnAccount[];
}

/** A User's own Account, as other modules see it. Show it to nobody else. */
export interface OwnAccount {
  readonly id: Id;
  readonly name: string;
  readonly isUntracked: boolean;
  readonly isClosed: boolean;
  /** When it opened, or `null` for Untracked money, which has no opening. */
  readonly openedAt: Date | null;
}

/** What other modules and the HTTP edge may ask of the users module (ADR 0007). */
@Injectable()
export class UsersFrontDesk {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly keepUsername: KeepUsername,
    @Inject(PRIVACY_NOTICES) private readonly notices: readonly PrivacyNotice[],
  ) {}

  /** The User who has this Channel identity, or undefined when no User has it. */
  userIdOf(channel: Channel, channelUserId: string): Promise<Id | undefined> {
    return this.users.idOfChannelIdentity(channel, channelUserId);
  }

  /**
   * The id each of these Users has in this Channel, by User id. A User with no identity there is
   * not in the map.
   */
  channelUserIdsOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>> {
    return this.users.channelUserIdsOf(userIds, channel);
  }

  /**
   * The id of a User's Untracked money, which never changes. For a use case that moves money of a
   * User who isn't the sender (ADR 0012), so it holds no one. `lockSender` gives the sender's.
   */
  async untrackedMoneyIdOf(userId: Id): Promise<Id> {
    return (await this.userWith(userId)).untrackedMoneyId;
  }

  /**
   * The privacy notice version the User must accept before they act, or undefined when they
   * accepted the one in force.
   */
  async noticeToAccept(userId: Id): Promise<number | undefined> {
    return noticeToAccept(await this.userWith(userId), this.notices);
  }

  /**
   * Keeps the username the actor has now, as the Channel sent it, on their Channel identity.
   * Does nothing for an actor with no User.
   */
  keepActorsUsername(request: KeepUsernameRequest): Promise<void> {
    return this.keepUsername.execute(request);
  }

  /**
   * Holds the acting User until the unit of work ends (local ADR 0008), for a use case that needs
   * nothing of them back. It checks a rule on what they have, such as how many Groups they are in,
   * or it only has to take its locks in the same order as the others, as a delete of a Transaction
   * does. Call it before anything else in the unit of work.
   */
  async lockUser(userId: Id): Promise<void> {
    await lockActingUser(this.users, userId);
  }

  /**
   * Adds a Placeholder Member's own Untracked money (ADR 0012), which no User ever sees. The
   * caller picks its id, because the Member's row names it (local ADR 0003). Call this after the
   * Member is saved, in the same unit of work.
   */
  addPlaceholderUntrackedMoney(request: { memberId: Id; accountId: Id }): Promise<void> {
    const untrackedMoney = newUntrackedMoney(request.accountId);
    return this.users.addPlaceholderUntrackedMoney(request.memberId, untrackedMoney);
  }

  /**
   * The acting User, for a use case that records or edits a Transaction. Holds them until its unit
   * of work ends (local ADR 0008), so none of their Accounts closes or is deleted before the
   * Transaction or its new revision is there.
   */
  async lockSender(userId: Id): Promise<Sender> {
    const user = await lockActingUser(this.users, userId);
    return {
      timeZone: user.timeZone,
      defaultAccountId: user.defaultAccountId,
      accounts: ownAccounts(user),
    };
  }

  /**
   * A User's Accounts, Open and Closed, to show them on a Transaction that this User reads, or to
   * post again on the one their side is on. It holds no one, so a use case can ask it for a User
   * who isn't the sender. Show them to nobody else.
   */
  async accountsOf(userId: Id): Promise<OwnAccount[]> {
    return ownAccounts(await this.userWith(userId));
  }

  /** The User with this id, who must exist. It holds no one. */
  private async userWith(id: Id): Promise<User> {
    const user = await this.users.findById(id);
    if (user === undefined) throw new Error('No User has this id.');
    return user;
  }
}

function ownAccounts({ accounts, untrackedMoneyId }: User): OwnAccount[] {
  return accounts.map(({ id, name, openedAt, closedAt }) => ({
    id,
    name,
    isUntracked: id === untrackedMoneyId,
    isClosed: closedAt !== null,
    openedAt,
  }));
}
