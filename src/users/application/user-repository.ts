import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { User } from '../domain/user.js';

/** Saves and loads Users whole (ADR 0007). */
export interface UserRepository {
  /**
   * Saves a new User with their Channel identities, accepted notice records, and Accounts.
   * Throws `AlreadyRegistered` when another User has one of the Channel identities.
   *
   * A username names one Channel identity at a time, so `add` and `save` remove each username
   * they store, ignoring case, from every other Channel identity in that Channel. Run them in a
   * unit of work, so that happens together with the save.
   */
  add(user: User): Promise<void>;
  /**
   * Saves the changes to a User that `add` saved before: their time zone, their Channel
   * identities' usernames, and their new accepted notice records. The change that lets a User
   * change something else saves that here too.
   *
   * Only a time zone or a username that changed since `findById` loaded the User is written. So
   * saving a User loaded before another request set their time zone does not set it back, and
   * saving one loaded before someone else took one of their usernames does not take it back.
   */
  save(user: User): Promise<void>;
  findById(id: Id): Promise<User | undefined>;
  /**
   * The usernames these Users have in this Channel, by User id. A User with no username there
   * is not in the map.
   */
  usernamesOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>>;
  /** The id of the User who has this Channel identity, if any. */
  idOfChannelIdentity(channel: Channel, channelUserId: string): Promise<Id | undefined>;
}

export const USER_REPOSITORY = Symbol('UserRepository');
