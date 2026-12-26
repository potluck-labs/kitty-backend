import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { changeUsername } from '../domain/user.js';
import { findActingUser, lockActingUser } from './acting-user.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

export interface KeepUsernameRequest {
  channel: Channel;
  /** The Channel's own user id, such as a Telegram user id. */
  channelUserId: string;
  /** The username as the Channel sent it, or undefined when the actor has none now. */
  username: string | undefined;
}

/**
 * Keeps the actor's latest username on their Channel identity, and clears it when they have none
 * now. Does nothing for an actor with no User.
 */
@Injectable()
export class KeepUsername {
  constructor(
    @Inject(USER_REPOSITORY) private readonly users: UserRepository,
    @Inject(UNIT_OF_WORK) private readonly unitOfWork: UnitOfWork,
  ) {}

  async execute({ channel, channelUserId, username }: KeepUsernameRequest): Promise<void> {
    const userId = await this.users.idOfChannelIdentity(channel, channelUserId);
    if (userId === undefined) return;
    // This runs on every request with an actor, and few of them have a new username. So it looks
    // without the lock first, and never waits when there is nothing to change.
    const seen = await findActingUser(this.users, userId);
    if (changeUsername(seen, channel, channelUserId, username) === seen) return;

    // The save moves the username off every other Channel identity too, so both happen or neither.
    await this.unitOfWork.allOrNothing(async () => {
      const user = await lockActingUser(this.users, userId);
      await this.users.save(changeUsername(user, channel, channelUserId, username));
    });
  }
}
