import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { noticeToAccept, type PrivacyNotice } from '../domain/privacy-notice.js';
import { KeepUsername, type KeepUsernameRequest } from './keep-username.js';
import { PRIVACY_NOTICES } from './privacy-notices.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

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
   * The privacy notice version the User must accept before they act, or undefined when they
   * accepted the one in force.
   */
  async noticeToAccept(userId: Id): Promise<number | undefined> {
    const user = await this.users.findById(userId);
    if (user === undefined) throw new Error('No User has this id.');
    return noticeToAccept(
      this.notices,
      user.noticeAcceptances.map((acceptance) => acceptance.version),
    );
  }

  /**
   * Keeps the username the actor has now, as the Channel sent it, on their Channel identity.
   * Does nothing for an actor with no User.
   */
  keepActorsUsername(request: KeepUsernameRequest): Promise<void> {
    return this.keepUsername.execute(request);
  }
}
