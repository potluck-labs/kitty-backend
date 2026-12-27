import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { Account, User } from '../domain/user.js';

/**
 * Saves and loads Users whole (ADR 0007). It also saves the Untracked money of a Placeholder
 * Member, an Account that no User has (local ADR 0003).
 */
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
   * identities' usernames, their new accepted notice records, their new Accounts, the names and
   * closing times of the Accounts they had, the deletion times of `newlyDeletedAccounts`, and
   * their Default Account. The change that lets a User change something else saves that here too.
   *
   * An Account that is missing from the User stays as it is, unless it is one of the newly
   * deleted ones. So a User from a stale load can't lose one without a trace.
   *
   * Save only a User that `lockById` loaded in the same unit of work (local ADR 0008). Another
   * request may have changed one that was loaded without the lock, and this would undo that.
   *
   * Only a username that changed since the User was loaded is written, because another User may
   * have taken one since, and that doesn't wait for this User's lock (local ADR 0004).
   */
  save(user: User): Promise<void>;
  /** Loads a User to read. To change them, use `lockById`. */
  findById(id: Id): Promise<User | undefined>;
  /**
   * Loads a User to change, and holds them until the unit of work ends. Another `lockById` of the
   * same User waits until then, and loads what this one saved. `findById` doesn't wait. Call it
   * before anything else in the unit of work, so a request that waits here holds nothing that
   * another one waits for.
   */
  lockById(id: Id): Promise<User | undefined>;
  /**
   * The usernames these Users have in this Channel, by User id. A User with no username there
   * is not in the map.
   */
  usernamesOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>>;
  /**
   * The Channel's own ids of these Users, by User id. A User with no identity in this Channel is
   * not in the map.
   */
  channelUserIdsOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>>;
  /**
   * Saves the Untracked money of a Placeholder Member, which the groups module saved before in
   * the same unit of work. No User has this Account, so no `User` here ever does.
   */
  addPlaceholderUntrackedMoney(memberId: Id, untrackedMoney: Account): Promise<void>;
  /** The id of the User who has this Channel identity, if any. */
  idOfChannelIdentity(channel: Channel, channelUserId: string): Promise<Id | undefined>;
}

export const USER_REPOSITORY = Symbol('UserRepository');
