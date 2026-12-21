import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { KeepUsername, type KeepUsernameRequest } from './keep-username.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

/** What other modules and the HTTP edge may ask of the users module (ADR 0007). */
@Injectable()
export class UsersFrontDesk {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    private readonly keepUsername: KeepUsername,
  ) {}

  /** The User who has this Channel identity, or undefined when no User has it. */
  userIdOf(channel: Channel, channelUserId: string): Promise<Id | undefined> {
    return this.users.idOfChannelIdentity(channel, channelUserId);
  }

  /**
   * Keeps the username the actor has now, from `Kitty-Actor-Username`, on their Channel
   * identity. Does nothing for an actor with no User.
   */
  keepActorsUsername(request: KeepUsernameRequest): Promise<void> {
    return this.keepUsername.execute(request);
  }
}
