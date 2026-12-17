import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/database/database.js';
import { uuidv7 } from '../support/ids.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

// The schema rules from the first migration, checked as kitty_app, the role the backend runs as.

interface SignedUp {
  userId: string;
  personalGroupId: string;
  memberId: string;
  untrackedMoneyId: string;
}

describe('the schema', () => {
  let postgres: StartedPostgreSqlContainer;
  let owner: Kysely<Database>;
  let app: Kysely<Database>;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    owner = createDatabase(postgres.getConnectionUri());
    app = createDatabase(await appDatabaseUrl(postgres));
  });

  afterAll(async () => {
    await app.destroy();
    await owner.destroy();
    await postgres.stop();
  });

  describe('kitty_app', () => {
    it("can't alter a table", async () => {
      await expect(sql`alter table users add column note text`.execute(app)).rejects.toThrow(
        /must be owner of table users/,
      );
    });

    it("can't drop a table", async () => {
      await expect(sql`drop table categories`.execute(app)).rejects.toThrow(
        /must be owner of table categories/,
      );
    });

    it("can't create a table", async () => {
      await expect(sql`create table postings (id uuid)`.execute(app)).rejects.toThrow(
        /permission denied for schema public/,
      );
    });

    it("can't delete a User", async () => {
      const { userId } = await signUp();

      await expect(app.deleteFrom('users').where('id', '=', userId).execute()).rejects.toThrow(
        /permission denied for table users/,
      );
    });

    it("can't move an Account to another User", async () => {
      const ana = await signUp();
      const ben = await signUp();

      await expect(
        app
          .updateTable('accounts')
          .set({ user_id: ben.userId })
          .where('id', '=', ana.untrackedMoneyId)
          .execute(),
      ).rejects.toThrow(/permission denied for table accounts/);
    });
  });

  it('gives kitty_owner every table', async () => {
    const { rows } = await sql<{ tablename: string; tableowner: string }>`
      select tablename, tableowner from pg_tables
      where schemaname = 'public' and tablename <> 'schema_migrations'
      order by tablename
    `.execute(owner);

    expect(rows).toEqual(
      [
        'accounts',
        'categories',
        'channel_identities',
        'groups',
        'idempotent_responses',
        'members',
        'notice_acceptances',
        'users',
      ].map((tablename) => ({ tablename, tableowner: 'kitty_owner' })),
    );
  });

  it('signs up a User with everything sign-up writes, in Europe/Berlin by default', async () => {
    const { userId } = await signUp();

    const user = await app
      .selectFrom('users')
      .select(['time_zone', 'default_account_id'])
      .where('id', '=', userId)
      .executeTakeFirstOrThrow();
    expect(user).toEqual({ time_zone: 'Europe/Berlin', default_account_id: null });
  });

  it('refuses an id that is not a UUIDv7', async () => {
    const { personalGroupId } = await signUp();

    await expect(
      app
        .insertInto('categories')
        .values({
          id: '4f1c2a3e-8b7d-4c6a-9e5f-1a2b3c4d5e6f',
          group_id: personalGroupId,
          name: 'Pets',
          name_key: 'pets',
          sort_order: 20,
        })
        .execute(),
    ).rejects.toThrow(/categories_id_check/);
  });

  describe('Channel identities', () => {
    it('refuses a second Channel identity for the same Channel user id', async () => {
      await signUp({ channelUserId: '1001' });

      await expect(signUp({ channelUserId: '1001' })).rejects.toMatchObject({
        constraint: 'channel_identities_channel_user_id_key',
      });
    });

    it('refuses a second Channel identity of one User in the same Channel', async () => {
      const { userId } = await signUp();

      await expect(
        app
          .insertInto('channel_identities')
          .values({ id: uuidv7(), user_id: userId, channel: 'telegram', channel_user_id: '2002' })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'channel_identities_one_per_user_and_channel' });
    });

    it('refuses a username that another Channel identity has, ignoring case', async () => {
      await signUp({ username: 'AnaB' });

      await expect(signUp({ username: 'anab' })).rejects.toMatchObject({
        constraint: 'channel_identities_username_key',
      });
    });
  });

  it('records each accepted notice version once per User', async () => {
    const { userId } = await signUp();

    await expect(
      app
        .insertInto('notice_acceptances')
        .values({ user_id: userId, version: 1, accepted_at: new Date() })
        .execute(),
    ).rejects.toMatchObject({ constraint: 'notice_acceptances_pkey' });
  });

  describe('Accounts', () => {
    it("refuses an Account name that matches one of the User's open or Closed Accounts", async () => {
      const { userId } = await signUp();
      await addAccount(userId, { name: 'Cash', closed: true });

      await expect(addAccount(userId, { name: 'CASH' })).rejects.toMatchObject({
        constraint: 'accounts_name_key',
      });
    });

    it("frees a deleted Account's name", async () => {
      const { userId } = await signUp();
      const deleted = await addAccount(userId, { name: 'Cash' });
      await app
        .updateTable('accounts')
        .set({ deleted_at: new Date() })
        .where('id', '=', deleted)
        .execute();

      await expect(addAccount(userId, { name: 'Cash' })).resolves.toBeDefined();
    });

    it('lets two Users have Accounts with the same name', async () => {
      const ana = await signUp();
      const ben = await signUp();
      await addAccount(ana.userId, { name: 'Cash' });

      await expect(addAccount(ben.userId, { name: 'Cash' })).resolves.toBeDefined();
    });

    it('refuses Untracked money as the Default Account', async () => {
      const { userId, untrackedMoneyId } = await signUp();

      await expect(setDefaultAccount(userId, untrackedMoneyId)).rejects.toMatchObject({
        constraint: 'users_default_account_is_not_untracked_money',
      });
    });

    it("refuses another User's Account as the Default Account", async () => {
      const ana = await signUp();
      const ben = await signUp();
      const bensCash = await addAccount(ben.userId, { name: 'Cash' });

      await expect(setDefaultAccount(ana.userId, bensCash)).rejects.toMatchObject({
        constraint: 'users_default_account_fkey',
      });
    });

    it("takes one of the User's own Accounts as the Default Account", async () => {
      const { userId } = await signUp();
      const cash = await addAccount(userId, { name: 'Cash' });

      await expect(setDefaultAccount(userId, cash)).resolves.toBeDefined();
    });

    it('refuses a User whose Untracked money is missing', async () => {
      await expect(signUp({ skip: 'untracked money' })).rejects.toMatchObject({
        constraint: 'users_untracked_money_fkey',
      });
    });
  });

  describe('Groups and Members', () => {
    it('refuses a second Personal Group for a User', async () => {
      const { userId } = await signUp();

      await expect(
        app.transaction().execute(async (trx) => {
          const groupId = uuidv7();
          await trx
            .insertInto('groups')
            .values({
              id: groupId,
              name: 'Personal',
              owner_user_id: userId,
              personal_user_id: userId,
            })
            .execute();
          await trx
            .insertInto('members')
            .values({
              id: uuidv7(),
              group_id: groupId,
              user_id: userId,
              name: 'Ana',
              name_key: 'ana',
            })
            .execute();
        }),
      ).rejects.toMatchObject({ constraint: 'groups_one_personal_group_per_user' });
    });

    it('refuses a User whose Personal Group is missing', async () => {
      await expect(signUp({ skip: 'personal group' })).rejects.toMatchObject({
        constraint: 'users_personal_group_fkey',
      });
    });

    it('refuses a Group owner who is not a Member of the Group', async () => {
      const ana = await signUp();

      await expect(
        app
          .insertInto('groups')
          .values({ id: uuidv7(), name: 'Flat 3B', owner_user_id: ana.userId })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'groups_owner_is_a_member' });
    });

    it("refuses a Member name that matches a current Member's in the Group", async () => {
      const ana = await signUp();
      const ben = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');

      await expect(addMember(groupId, ben.userId, 'ana')).rejects.toMatchObject({
        constraint: 'members_name_key',
      });
    });

    it("frees a Former Member's name", async () => {
      const ana = await signUp();
      const ben = await signUp();
      const carl = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');
      const benMember = await addMember(groupId, ben.userId, 'Ben');
      await app
        .updateTable('members')
        .set({ left_at: new Date() })
        .where('id', '=', benMember)
        .execute();

      await expect(addMember(groupId, carl.userId, 'Ben')).resolves.toBeDefined();
    });

    it('refuses a second Member for the same User in a Group', async () => {
      const ana = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');

      await expect(addMember(groupId, ana.userId, 'Ana again')).rejects.toMatchObject({
        constraint: 'members_one_per_user_and_group',
      });
    });
  });

  describe('Categories', () => {
    it('refuses a Category name that matches another in the Group', async () => {
      const { personalGroupId } = await signUp();

      await expect(
        app
          .insertInto('categories')
          .values({
            id: uuidv7(),
            group_id: personalGroupId,
            name: 'GROCERIES',
            name_key: 'groceries',
            sort_order: 11,
          })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'categories_name_key' });
    });

    it('lists the Categories of a Group in their fixed order', async () => {
      const { personalGroupId } = await signUp();

      const categories = await app
        .selectFrom('categories')
        .select('name')
        .where('group_id', '=', personalGroupId)
        .orderBy('sort_order')
        .execute();

      expect(categories.map(({ name }) => name)).toEqual(['Groceries', 'Eating out', 'Other']);
    });
  });

  describe('stored idempotent responses', () => {
    it('refuses the same Idempotency-Key twice in one Channel', async () => {
      await storeInProgress('tg:42:7');

      await expect(storeInProgress('tg:42:7')).rejects.toMatchObject({
        constraint: 'idempotent_responses_pkey',
      });
    });

    it('stores a finished response with its status, headers, and body', async () => {
      await storeInProgress('tg:42:8');

      await app
        .updateTable('idempotent_responses')
        .set({
          state: 'done',
          status: 201,
          headers: JSON.stringify({ 'content-type': 'application/json' }),
          body: '{"user_id":"x"}',
        })
        .where('channel', '=', 'telegram')
        .where('idempotency_key', '=', 'tg:42:8')
        .execute();

      const stored = await app
        .selectFrom('idempotent_responses')
        .select(['state', 'status', 'headers', 'body'])
        .where('idempotency_key', '=', 'tg:42:8')
        .executeTakeFirstOrThrow();
      expect(stored).toEqual({
        state: 'done',
        status: 201,
        headers: { 'content-type': 'application/json' },
        body: '{"user_id":"x"}',
      });
    });

    it('refuses a finished response with no status', async () => {
      await storeInProgress('tg:42:9');

      await expect(
        app
          .updateTable('idempotent_responses')
          .set({ state: 'done' })
          .where('idempotency_key', '=', 'tg:42:9')
          .execute(),
      ).rejects.toMatchObject({ constraint: 'idempotent_responses_response_only_when_done' });
    });

    function storeInProgress(key: string) {
      return app
        .insertInto('idempotent_responses')
        .values({
          channel: 'telegram',
          idempotency_key: key,
          fingerprint: Buffer.alloc(32, 1),
          state: 'in_progress',
          created_at: new Date(),
        })
        .execute();
    }
  });

  let nextChannelUserId = 5000;

  /** Writes what sign-up writes, in one transaction, as kitty_app. */
  async function signUp({
    channelUserId = String(nextChannelUserId++),
    username,
    skip,
  }: {
    channelUserId?: string;
    username?: string;
    skip?: 'personal group' | 'untracked money';
  } = {}): Promise<SignedUp> {
    const ids: SignedUp = {
      userId: uuidv7(),
      personalGroupId: uuidv7(),
      memberId: uuidv7(),
      untrackedMoneyId: uuidv7(),
    };
    await app.transaction().execute(async (trx) => {
      await trx
        .insertInto('users')
        .values({
          id: ids.userId,
          personal_group_id: ids.personalGroupId,
          untracked_money_id: ids.untrackedMoneyId,
        })
        .execute();
      await trx
        .insertInto('channel_identities')
        .values({
          id: uuidv7(),
          user_id: ids.userId,
          channel: 'telegram',
          channel_user_id: channelUserId,
          username: username ?? null,
        })
        .execute();
      await trx
        .insertInto('notice_acceptances')
        .values({ user_id: ids.userId, version: 1, accepted_at: new Date() })
        .execute();
      if (skip !== 'personal group') {
        await trx
          .insertInto('groups')
          .values({
            id: ids.personalGroupId,
            name: 'Personal',
            owner_user_id: ids.userId,
            personal_user_id: ids.userId,
          })
          .execute();
        await trx
          .insertInto('members')
          .values({
            id: ids.memberId,
            group_id: ids.personalGroupId,
            user_id: ids.userId,
            name: 'Ana',
            name_key: 'ana',
          })
          .execute();
        await trx
          .insertInto('categories')
          .values(
            ['Groceries', 'Eating out', 'Other'].map((name, sortOrder) => ({
              id: uuidv7(),
              group_id: ids.personalGroupId,
              name,
              name_key: name.toLowerCase().replace(' ', ''),
              sort_order: sortOrder,
            })),
          )
          .execute();
      }
      if (skip !== 'untracked money') {
        await trx
          .insertInto('accounts')
          .values({
            id: ids.untrackedMoneyId,
            user_id: ids.userId,
            name: 'Untracked money',
            name_key: 'untrackedmoney',
          })
          .execute();
      }
    });
    return ids;
  }

  async function addAccount(
    userId: string,
    { name, closed = false }: { name: string; closed?: boolean },
  ): Promise<string> {
    const id = uuidv7();
    await app
      .insertInto('accounts')
      .values({
        id,
        user_id: userId,
        name,
        name_key: name.toLowerCase(),
        closed_at: closed ? new Date() : null,
      })
      .execute();
    return id;
  }

  function setDefaultAccount(userId: string, accountId: string) {
    return app
      .updateTable('users')
      .set({ default_account_id: accountId })
      .where('id', '=', userId)
      .execute();
  }

  /** A shared Group, with its owner as its first Member. */
  async function addGroup(ownerUserId: string, ownerName: string): Promise<string> {
    const groupId = uuidv7();
    await app.transaction().execute(async (trx) => {
      await trx
        .insertInto('groups')
        .values({ id: groupId, name: 'Flat 3B', owner_user_id: ownerUserId })
        .execute();
      await trx
        .insertInto('members')
        .values({
          id: uuidv7(),
          group_id: groupId,
          user_id: ownerUserId,
          name: ownerName,
          name_key: ownerName.toLowerCase(),
        })
        .execute();
    });
    return groupId;
  }

  async function addMember(groupId: string, userId: string, name: string): Promise<string> {
    const id = uuidv7();
    await app
      .insertInto('members')
      .values({ id, group_id: groupId, user_id: userId, name, name_key: name.toLowerCase() })
      .execute();
    return id;
  }
});
