import { Inject, Injectable } from '@nestjs/common';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { USER_REPOSITORY, type UserRepository } from './user-repository.js';

/** What other modules and the HTTP edge may ask of the users module (ADR 0007). */
@Injectable()
export class UsersFrontDesk {
  constructor(@Inject(USER_REPOSITORY) private readonly users: UserRepository) {}

  /** The User who has this Channel identity, or undefined when no User has it. */
  userIdOf(channel: Channel, channelUserId: string): Promise<Id | undefined> {
    return this.users.idOfChannelIdentity(channel, channelUserId);
  }
}
