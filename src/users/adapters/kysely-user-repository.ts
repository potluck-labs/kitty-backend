import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { isUniqueViolation } from '../../database/errors.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { UserRepository } from '../application/user-repository.js';
import {
  type Account,
  AlreadyRegistered,
  type ChannelIdentity,
  type User,
} from '../domain/user.js';

/**
 * Users in `users`, `channel_identities`, `notice_acceptances`, and `accounts`, which also has
 * the Untracked money of Placeholder Members.
 */
@Injectable()
export class KyselyUserRepository implements UserRepository {
  /**
   * The username each Channel identity had when `findById` loaded it. The domain never changes a
   * loaded identity in place, so `save` writes only the usernames that are not in here.
   */
  private readonly usernamesAsLoaded = new WeakMap<ChannelIdentity, string | null>();

  constructor(private readonly database: CurrentDatabase) {}

  async add(user: User): Promise<void> {
    const db = this.database.get();
    // The User's row comes first, because the other rows name it. Its own keys to the Personal
    // Group and Untracked money are checked at commit (local ADR 0003).
    await db
      .insertInto('users')
      .values({
        id: user.id,
        time_zone: user.timeZone,
        personal_group_id: user.personalGroupId,
        untracked_money_id: user.untrackedMoneyId,
        default_account_id: user.defaultAccountId,
      })
      .execute();
    for (const identity of user.channelIdentities) await this.releaseUsername(identity);
    try {
      await db
        .insertInto('channel_identities')
        .values(
          user.channelIdentities.map((identity) => ({
            id: identity.id,
            user_id: user.id,
            channel: identity.channel,
            channel_user_id: identity.channelUserId,
            username: identity.username,
          })),
        )
        .execute();
    } catch (error) {
      // Another sign-up for the same person committed first, while this one waited on the key.
      // Postgres checks unique indexes in the order they were created, and this key comes before
      // the username index, so a double tap with the same username lands here and not on that.
      if (isUniqueViolation(error, 'channel_identities_channel_user_id_key')) {
        throw new AlreadyRegistered();
      }
      throw error;
    }
    await this.insertNoticeAcceptances(user).execute();
    await this.insertAccounts(user).execute();
  }

  async save(user: User): Promise<void> {
    for (const identity of user.channelIdentities) {
      // Another User may have taken this username since this one was loaded, which removed it
      // from this identity without the lock on this User. Writing it again would take it back,
      // so only a change is written.
      if (this.usernamesAsLoaded.get(identity) === identity.username) continue;
      await this.releaseUsername(identity);
      await this.database
        .get()
        .updateTable('channel_identities')
        .set({ username: identity.username })
        .where('id', '=', identity.id)
        .where('username', 'is distinct from', identity.username)
        .execute();
    }
    // Accepted notice records are only added here, so the ones already there are left out.
    await this.insertNoticeAcceptances(user)
      .onConflict((conflict) => conflict.columns(['user_id', 'version']).doNothing())
      .execute();
    // Before the other Accounts are written, because one of them may take a deleted one's name.
    for (const { id, deletedAt } of user.newlyDeletedAccounts) {
      await this.database
        .get()
        .updateTable('accounts')
        .set({ deleted_at: deletedAt })
        .where('id', '=', id)
        .execute();
    }
    await this.insertAccounts(user)
      // `opened_at` is left out, because it never changes.
      .onConflict((conflict) =>
        conflict.column('id').doUpdateSet((eb) => ({
          name: eb.ref('excluded.name'),
          name_key: eb.ref('excluded.name_key'),
          closed_at: eb.ref('excluded.closed_at'),
        })),
      )
      .execute();
    // It comes last, because the key of the Default Account needs the Account's row.
    await this.database
      .get()
      .updateTable('users')
      .set({ time_zone: user.timeZone, default_account_id: user.defaultAccountId })
      .where('id', '=', user.id)
      .execute();
  }

  /**
   * Removes the identity's username, ignoring case, from every other identity in its Channel,
   * which can be another User's (local ADR 0004).
   */
  private async releaseUsername(identity: ChannelIdentity): Promise<void> {
    const { username } = identity;
    if (username === null) return;
    const db = this.database.get();
    // Two saves that store the same username at once would each find no one else with it, and
    // the second would then break the username index. This lock, held until commit, makes the
    // second wait, so it then finds the first one's identity and removes the username from it.
    await sql`select pg_advisory_xact_lock(hashtext(${`${identity.channel}:${username.toLowerCase()}`}))`.execute(
      db,
    );
    await db
      .updateTable('channel_identities')
      .set({ username: null })
      .where('channel', '=', identity.channel)
      .where((eb) => eb(eb.fn('lower', ['username']), '=', eb.fn('lower', [eb.val(username)])))
      .where('id', '<>', identity.id)
      .execute();
  }

  private insertNoticeAcceptances(user: User) {
    return this.database
      .get()
      .insertInto('notice_acceptances')
      .values(
        user.noticeAcceptances.map((acceptance) => ({
          user_id: user.id,
          version: acceptance.version,
          accepted_at: acceptance.acceptedAt,
        })),
      );
  }

  private insertAccounts(user: User) {
    return this.database
      .get()
      .insertInto('accounts')
      .values(
        user.accounts.map((account) => ({
          id: account.id,
          user_id: user.id,
          ...accountColumns(account),
        })),
      );
  }

  async addPlaceholderUntrackedMoney(memberId: Id, untrackedMoney: Account): Promise<void> {
    await this.database
      .get()
      .insertInto('accounts')
      .values({
        id: untrackedMoney.id,
        placeholder_member_id: memberId,
        ...accountColumns(untrackedMoney),
      })
      .execute();
  }

  async lockById(id: Id): Promise<User | undefined> {
    // Not `for update`, which would also hold up every new row that names the User, such as an
    // accepted notice record.
    await this.database
      .get()
      .selectFrom('users')
      .select('id')
      .where('id', '=', id)
      .forNoKeyUpdate()
      .execute();
    // A query of its own, so it sees what the request before this one committed.
    return this.findById(id);
  }

  async findById(id: Id): Promise<User | undefined> {
    const db = this.database.get();
    const row = await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) return undefined;

    // One after the other, because in a unit of work they share one connection, and `pg` stops
    // taking a query while another one runs on it in its next major version.
    const identities = await db
      .selectFrom('channel_identities')
      .select(['id', 'channel', 'channel_user_id', 'username'])
      .where('user_id', '=', id)
      .orderBy('channel')
      .execute();
    const acceptances = await db
      .selectFrom('notice_acceptances')
      .select(['version', 'accepted_at'])
      .where('user_id', '=', id)
      .orderBy('version')
      .execute();
    const accounts = await db
      .selectFrom('accounts')
      .select(['id', 'name', 'name_key', 'opened_at', 'closed_at'])
      .where('user_id', '=', id)
      .where('deleted_at', 'is', null)
      .orderBy('id')
      .execute();

    const channelIdentities = identities.map((identity): ChannelIdentity => ({
      id: identity.id,
      channel: identity.channel as Channel,
      channelUserId: identity.channel_user_id,
      username: identity.username,
    }));
    for (const identity of channelIdentities) {
      this.usernamesAsLoaded.set(identity, identity.username);
    }

    return {
      id: row.id,
      timeZone: row.time_zone,
      personalGroupId: row.personal_group_id,
      untrackedMoneyId: row.untracked_money_id,
      defaultAccountId: row.default_account_id,
      channelIdentities,
      noticeAcceptances: acceptances.map((acceptance) => ({
        version: acceptance.version,
        acceptedAt: acceptance.accepted_at,
      })),
      accounts: accounts.map((account) => ({
        id: account.id,
        name: account.name,
        nameKey: account.name_key,
        openedAt: account.opened_at,
        closedAt: account.closed_at,
      })),
      newlyDeletedAccounts: [],
    };
  }

  async usernamesOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>> {
    // Postgres has no empty `in ()`.
    if (userIds.length === 0) return new Map();
    const rows = await this.database
      .get()
      .selectFrom('channel_identities')
      .select(['user_id', 'username'])
      .where('user_id', 'in', userIds)
      .where('channel', '=', channel)
      .where('username', 'is not', null)
      .$narrowType<{ username: string }>()
      .execute();
    return new Map(rows.map((row) => [row.user_id, row.username]));
  }

  async channelUserIdsOf(userIds: readonly Id[], channel: Channel): Promise<Map<Id, string>> {
    // Postgres has no empty `in ()`.
    if (userIds.length === 0) return new Map();
    const rows = await this.database
      .get()
      .selectFrom('channel_identities')
      .select(['user_id', 'channel_user_id'])
      .where('user_id', 'in', userIds)
      .where('channel', '=', channel)
      .execute();
    return new Map(rows.map((row) => [row.user_id, row.channel_user_id]));
  }

  async idOfChannelIdentity(channel: Channel, channelUserId: string): Promise<Id | undefined> {
    const row = await this.database
      .get()
      .selectFrom('channel_identities')
      .select('user_id')
      .where('channel', '=', channel)
      .where('channel_user_id', '=', channelUserId)
      .executeTakeFirst();
    return row?.user_id;
  }
}

/** What an Account's row says about the Account itself, and not about who it belongs to. */
function accountColumns(account: Account) {
  return {
    name: account.name,
    name_key: account.nameKey,
    opened_at: account.openedAt,
    closed_at: account.closedAt,
  };
}
