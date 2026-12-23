import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../shared/unit-of-work.js';
import { changeUsername } from '../domain/user.js';
import { findActingUser } from './acting-user.js';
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

  async execute(request: KeepUsernameRequest): Promise<void> {
    const userId = await this.users.idOfChannelIdentity(request.channel, request.channelUserId);
    if (userId === undefined) return;
    const user = await findActingUser(this.users, userId);

    const changed = changeUsername(user, request.channel, request.channelUserId, request.username);
    if (changed === user) return;
    // The save moves the username off every other Channel identity too, so both happen or neither.
    await this.unitOfWork.allOrNothing(() => this.users.save(changed));
  }
}
