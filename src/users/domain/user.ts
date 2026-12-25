import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import { matchKey } from '../../shared/match-key.js';
import {
  AccountClosed,
  Conflict,
  LimitReached,
  NotFound,
  ValidationFailed,
} from '../../shared/refusals.js';
import { canBeStoredAsSent } from '../../shared/stored-text.js';
import { currentNotice, type PrivacyNotice } from './privacy-notice.js';
import { isTimeZoneName } from './time-zone.js';

/** Every User starts in this time zone until they set their own. */
export const DEFAULT_TIME_ZONE = 'Europe/Berlin';

/** The name of Untracked money. The contract reserves "untracked" for it. */
export const UNTRACKED_MONEY_NAME = 'Untracked';

/** The most characters an Account name has, counted as code points, as `char_length` does. */
const MAX_ACCOUNT_NAME_LENGTH = 64;

/** The most Accounts a User has. Closed ones count, but Untracked money and deleted ones don't. */
const MAX_ACCOUNTS = 20;

/** A User's account in one Channel, such as a Telegram account. */
export interface ChannelIdentity {
  readonly id: Id;
  readonly channel: Channel;
  /** The Channel's own user id, such as a Telegram user id. */
  readonly channelUserId: string;
  /** The latest username, without the `@`, or `null` if the person has none. */
  readonly username: string | null;
}

/** An accepted notice record: the User accepted this privacy notice version at this time. */
export interface NoticeAcceptance {
  readonly version: number;
  readonly acceptedAt: Date;
}

/** A place that holds the User's money. Untracked money is one too. */
export interface Account {
  readonly id: Id;
  readonly name: string;
  readonly nameKey: string;
  /**
   * When the Account opened, which never changes. `null` only for Untracked money, which has no
   * opening balance (ADR 0012).
   */
  readonly openedAt: Date | null;
  /** When the User closed it, or `null` while it is open. */
  readonly closedAt: Date | null;
}

/** An Account that its User deleted. Its row stays, because its Postings do (ADR 0004). */
export interface DeletedAccount {
  readonly id: Id;
  readonly deletedAt: Date;
}

/** A person in Kitty, independent of any Channel (ADR 0001). The aggregate root of the module. */
export interface User {
  readonly id: Id;
  /** An IANA time zone name. */
  readonly timeZone: string;
  readonly personalGroupId: Id;
  /** The Account that is Untracked money. It is in `accounts` too. */
  readonly untrackedMoneyId: Id;
  /** `null` until the User adds an Account. It is never Untracked money. */
  readonly defaultAccountId: Id | null;
  readonly channelIdentities: readonly ChannelIdentity[];
  readonly noticeAcceptances: readonly NoticeAcceptance[];
  /** Open and Closed, the oldest first. An Account the User deleted is not in here. */
  readonly accounts: readonly Account[];
  /**
   * The Accounts deleted since the User was loaded, which a save marks as deleted. A User who was
   * just loaded has none, whatever they deleted before.
   */
  readonly newlyDeletedAccounts: readonly DeletedAccount[];
}

export interface NewUser {
  readonly ids: {
    readonly user: Id;
    readonly channelIdentity: Id;
    readonly untrackedMoney: Id;
    /** The Personal Group, which the groups module creates with this id. */
    readonly personalGroup: Id;
  };
  readonly channel: Channel;
  readonly channelUserId: string;
  /** The username as the Channel sent it, or undefined when the person has none. */
  readonly username: string | undefined;
  readonly noticeVersion: number;
  readonly acceptedAt: Date;
}

/**
 * A new User, as sign-up creates them: one Channel identity, the accepted notice, and Untracked
 * money as their only Account, so they have no Default Account.
 */
export function newUser({
  ids,
  channel,
  channelUserId,
  username,
  noticeVersion,
  acceptedAt,
}: NewUser): User {
  return {
    id: ids.user,
    timeZone: DEFAULT_TIME_ZONE,
    personalGroupId: ids.personalGroup,
    untrackedMoneyId: ids.untrackedMoney,
    defaultAccountId: null,
    channelIdentities: [
      { id: ids.channelIdentity, channel, channelUserId, username: storedUsername(username) },
    ],
    noticeAcceptances: [{ version: noticeVersion, acceptedAt }],
    accounts: [
      {
        id: ids.untrackedMoney,
        name: UNTRACKED_MONEY_NAME,
        nameKey: matchKey(UNTRACKED_MONEY_NAME),
        openedAt: null,
        closedAt: null,
      },
    ],
    newlyDeletedAccounts: [],
  };
}

export interface NewAccount {
  readonly id: Id;
  /** As the User typed it. */
  readonly name: string;
  readonly openedAt: Date;
}

/**
 * The User adds an open Account. It becomes their Default Account if they have none. Throws a
 * named error when the name breaks a rule or the User has too many Accounts.
 */
export function addAccount(user: User, { id, name, openedAt }: NewAccount): User {
  const nameKey = accountNameKey(name, user.accounts);
  const counted = user.accounts.filter((account) => account.id !== user.untrackedMoneyId);
  if (counted.length >= MAX_ACCOUNTS) throw new LimitReached('user_accounts');
  return {
    ...user,
    defaultAccountId: user.defaultAccountId ?? id,
    accounts: [...user.accounts, { id, name, nameKey, openedAt, closedAt: null }],
  };
}

/**
 * The User's own Account with this id, open or Closed. Throws `NotFound` for any other id:
 * another User's Account, one the User deleted, or one that never existed.
 */
export function findAccount(user: User, id: Id): Account {
  const account = user.accounts.find((candidate) => candidate.id === id);
  if (account === undefined) throw new NotFound();
  return account;
}

/**
 * The same as `findAccount`, for a change that Untracked money can't have. Throws a `Conflict`
 * when the Account is the User's Untracked money.
 */
export function findRealAccount(user: User, id: Id): Account {
  const account = findAccount(user, id);
  if (account.id === user.untrackedMoneyId) {
    throw new Conflict('untracked_money_restricted', "Untracked money can't have this change.");
  }
  return account;
}

/**
 * The User renames one of their Accounts, open or Closed. Throws a named error when the Account
 * can't be renamed or the name breaks a rule. A name that matches only its own is fine.
 */
export function renameAccount(user: User, id: Id, name: string): User {
  const account = findRealAccount(user, id);
  const others = user.accounts.filter((other) => other !== account);
  return withAccount(user, account, { name, nameKey: accountNameKey(name, others) });
}

/**
 * The User closes one of their Accounts. `balance` is its Account balance now, in cents. One that
 * is closed already keeps its first closing time, whatever its balance is now. Throws a named
 * error for Untracked money, for the Default Account, and for an Account balance that isn't zero,
 * in this order.
 */
export function closeAccount(
  user: User,
  { id, balance, closedAt }: { id: Id; balance: number; closedAt: Date },
): User {
  const account = findRealAccount(user, id);
  if (account.closedAt !== null) return user;
  if (account.id === user.defaultAccountId) {
    throw new Conflict('default_account', "The Default Account can't be closed.");
  }
  if (balance !== 0) {
    throw new Conflict('account_not_empty', 'The Account balance is not zero.');
  }
  return withAccount(user, account, { closedAt });
}

/**
 * The User reopens one of their Closed Accounts exactly as it was. One that is open already stays
 * as it is, and so does Untracked money, which never closes.
 */
export function reopenAccount(user: User, id: Id): User {
  return withAccount(user, findAccount(user, id), { closedAt: null });
}

/**
 * The User deletes one of their Accounts, open or Closed. `hasTransactions` is whether any
 * Transaction has a Posting on it, which its sums can't tell, because Postings can cancel out.
 * Throws a named error for Untracked money, for the Default Account, and for an Account that has
 * Transactions, in this order.
 */
export function deleteAccount(
  user: User,
  { id, hasTransactions, deletedAt }: { id: Id; hasTransactions: boolean; deletedAt: Date },
): User {
  const account = findRealAccount(user, id);
  if (account.id === user.defaultAccountId) {
    throw new Conflict('default_account', "The Default Account can't be deleted.");
  }
  if (hasTransactions) {
    throw new Conflict('account_has_postings', 'The Account has Transactions.');
  }
  return {
    ...user,
    accounts: user.accounts.filter((candidate) => candidate !== account),
    newlyDeletedAccounts: [...user.newlyDeletedAccounts, { id: account.id, deletedAt }],
  };
}

/**
 * The User chooses one of their open Accounts as their Default Account, and the old one becomes
 * an ordinary Account. Throws a named error for Untracked money and for a Closed Account.
 */
export function chooseDefaultAccount(user: User, id: Id): User {
  const account = findRealAccount(user, id);
  if (account.closedAt !== null) throw new AccountClosed();
  return { ...user, defaultAccountId: account.id };
}

/** The User with these changes to one of their Accounts, which must come from `user.accounts`. */
function withAccount(
  user: User,
  account: Account,
  changes: Partial<Omit<Account, 'id' | 'openedAt'>>,
): User {
  return {
    ...user,
    accounts: user.accounts.map((candidate) =>
      candidate === account ? { ...account, ...changes } : candidate,
    ),
  };
}

/** The match key of a name an Account may have next to the User's others. Any other name fails. */
function accountNameKey(name: string, others: readonly Account[]): string {
  const key = matchKey(name);
  if (key === '' || Array.from(name).length > MAX_ACCOUNT_NAME_LENGTH || !canBeStoredAsSent(name)) {
    throw new ValidationFailed([{ field: 'name', code: 'name_invalid' }]);
  }
  if (key === matchKey(UNTRACKED_MONEY_NAME)) {
    throw new ValidationFailed([{ field: 'name', code: 'name_reserved' }]);
  }
  if (others.some((account) => account.nameKey === key)) {
    throw new Conflict('name_taken', 'Another Account of the User has a name that matches.');
  }
  return key;
}

/**
 * The User accepts this notice version at this time. A version they accepted before keeps the
 * time they first accepted it. Whether the version is the one in force is the caller's to check.
 */
export function acceptNotice(user: User, version: number, acceptedAt: Date): User {
  if (user.noticeAcceptances.some((acceptance) => acceptance.version === version)) return user;
  return { ...user, noticeAcceptances: [...user.noticeAcceptances, { version, acceptedAt }] };
}

/**
 * The User is in this time zone now, stored as they sent it. Transaction dates that are already
 * stored stay (ADR 0014). Throws `ValidationFailed` when it is no time zone's name.
 */
export function changeTimeZone(user: User, timeZone: string): User {
  if (!isTimeZoneName(timeZone)) {
    throw new ValidationFailed([{ field: 'time_zone', code: 'time_zone_unknown' }]);
  }
  return { ...user, timeZone };
}

/**
 * The privacy notice version the User must accept before they act, or undefined when their
 * latest accepted version is the one in force. A User with no accepted notice must accept it.
 */
export function noticeToAccept(user: User, notices: readonly PrivacyNotice[]): number | undefined {
  const current = currentNotice(notices).version;
  const accepted = user.noticeAcceptances.map(({ version }) => version);
  // Math.max of no versions is -Infinity, so a User with none is handled first.
  const latestAccepted = accepted.length === 0 ? undefined : Math.max(...accepted);
  return latestAccepted === current ? undefined : current;
}

/**
 * The person behind this Channel identity has this username now, as the Channel sent it, or
 * undefined when they have none. Returns the same User when the stored username is already it.
 */
export function changeUsername(
  user: User,
  channel: Channel,
  channelUserId: string,
  username: string | undefined,
): User {
  const stored = storedUsername(username);
  // Compared as one key, because a Channel identity is one only together with its Channel.
  const wanted = `${channel}:${channelUserId}`;
  const identity = user.channelIdentities.find(
    (candidate) => `${candidate.channel}:${candidate.channelUserId}` === wanted,
  );
  if (identity === undefined) throw new Error('The User does not have this Channel identity.');
  if (identity.username === stored) return user;
  return {
    ...user,
    channelIdentities: user.channelIdentities.map((candidate) =>
      candidate === identity ? { ...candidate, username: stored } : candidate,
    ),
  };
}

/** A username is stored without the `@`. One that is only `@` is no username. */
function storedUsername(username: string | undefined): string | null {
  const stored = username?.replace(/^@+/, '') ?? '';
  return stored === '' ? null : stored;
}

/** A User already has the Channel identity that is signing up. */
export class AlreadyRegistered extends Conflict {
  constructor() {
    super('already_registered', 'A User already has this Channel identity.');
    this.name = 'AlreadyRegistered';
  }
}
