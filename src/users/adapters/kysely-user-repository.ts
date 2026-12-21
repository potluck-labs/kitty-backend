import { Injectable } from '@nestjs/common';
import { isUniqueViolation } from '../../database/errors.js';
import { CurrentDatabase } from '../../database/transactions.js';
import type { Channel } from '../../shared/channel.js';
import type { Id } from '../../shared/ids.js';
import type { UserRepository } from '../application/user-repository.js';
import { AlreadyRegistered, type User } from '../domain/user.js';

/** Users in `users`, `channel_identities`, `notice_acceptances`, and `accounts`. */
@Injectable()
export class KyselyUserRepository implements UserRepository {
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
    await db
      .insertInto('notice_acceptances')
      .values(
        user.noticeAcceptances.map((acceptance) => ({
          user_id: user.id,
          version: acceptance.version,
          accepted_at: acceptance.acceptedAt,
        })),
      )
      .execute();
    await db
      .insertInto('accounts')
      .values(
        user.accounts.map((account) => ({
          id: account.id,
          user_id: user.id,
          name: account.name,
          name_key: account.nameKey,
        })),
      )
      .execute();
  }

  async save(user: User): Promise<void> {
    // A record that is already there stays as it is, so the first time a User accepted a
    // version is kept, also when two requests accept it at once.
    await this.database
      .get()
      .insertInto('notice_acceptances')
      .values(
        user.noticeAcceptances.map((acceptance) => ({
          user_id: user.id,
          version: acceptance.version,
          accepted_at: acceptance.acceptedAt,
        })),
      )
      .onConflict((conflict) => conflict.columns(['user_id', 'version']).doNothing())
      .execute();
  }

  async findById(id: Id): Promise<User | undefined> {
    const db = this.database.get();
    const row = await db.selectFrom('users').selectAll().where('id', '=', id).executeTakeFirst();
    if (row === undefined) return undefined;

    const [identities, acceptances, accounts] = await Promise.all([
      db
        .selectFrom('channel_identities')
        .select(['id', 'channel', 'channel_user_id', 'username'])
        .where('user_id', '=', id)
        .orderBy('channel')
        .execute(),
      db
        .selectFrom('notice_acceptances')
        .select(['version', 'accepted_at'])
        .where('user_id', '=', id)
        .orderBy('version')
        .execute(),
      db
        .selectFrom('accounts')
        .select(['id', 'name', 'name_key'])
        .where('user_id', '=', id)
        .where('deleted_at', 'is', null)
        .orderBy('id')
        .execute(),
    ]);

    return {
      id: row.id,
      timeZone: row.time_zone,
      personalGroupId: row.personal_group_id,
      untrackedMoneyId: row.untracked_money_id,
      defaultAccountId: row.default_account_id,
      channelIdentities: identities.map((identity) => ({
        id: identity.id,
        channel: identity.channel as Channel,
        channelUserId: identity.channel_user_id,
        username: identity.username,
      })),
      noticeAcceptances: acceptances.map((acceptance) => ({
        version: acceptance.version,
        acceptedAt: acceptance.accepted_at,
      })),
      accounts: accounts.map((account) => ({
        id: account.id,
        name: account.name,
        nameKey: account.name_key,
      })),
    };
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
