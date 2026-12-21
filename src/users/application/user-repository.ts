import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { User } from '../domain/user.js';

/** Saves and loads Users whole (ADR 0007). */
export interface UserRepository {
  /**
   * Saves a new User with their Channel identities, accepted notice records, and Accounts.
   * Throws `AlreadyRegistered` when another User has one of the Channel identities.
   */
  add(user: User): Promise<void>;
  /**
   * Saves the changes to a User that `add` saved before. So far a User can change only by
   * accepting a notice, so this saves their new accepted notice records and nothing else.
   * The change that lets a User change something else saves that here too.
   */
  save(user: User): Promise<void>;
  findById(id: Id): Promise<User | undefined>;
  /** The id of the User who has this Channel identity, if any. */
  idOfChannelIdentity(channel: Channel, channelUserId: string): Promise<Id | undefined>;
}

export const USER_REPOSITORY = Symbol('UserRepository');
