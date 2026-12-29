import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/database/database.js';
import { uuidv7 } from '../support/ids.js';
import { doneOrWaiting } from '../support/overlap.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

// The schema rules from the first migration, checked as kitty_app, the role the backend runs as.

/** The ids of the rows sign-up writes. */
interface SignUpIds {
  userId: string;
  personalGroupId: string;
  memberId: string;
  untrackedMoneyId: string;
}

/** A signed-up User's Book and the ids of its Ledger accounts. */
interface Book extends SignUpIds {
  bookId: string;
  openingBalanceId: string;
  incomeId: string;
  correctionId: string;
  bankId: string;
  bankLedgerAccountId: string;
  untrackedMoneyLedgerAccountId: string;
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

    it("can't make a Link code work for longer", async () => {
      await expect(
        app.updateTable('link_codes').set({ expires_at: new Date() }).execute(),
      ).rejects.toThrow(/permission denied for table link_codes/);
    });

    it("can't give a chat, or a Notification to it, to another Group", async () => {
      const { personalGroupId: group_id } = await signUp();

      await expect(app.updateTable('chat_links').set({ group_id }).execute()).rejects.toThrow(
        /permission denied for table chat_links/,
      );
      await expect(
        app.updateTable('notifications').set({ recipient_group_id: group_id }).execute(),
      ).rejects.toThrow(/permission denied for table notifications/);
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

    it.each([
      ['accounts', 'user_id'],
      ['accounts', 'placeholder_member_id'],
      ['books', 'user_id'],
      ['books', 'placeholder_member_id'],
      ['members', 'user_id'],
      ['members', 'untracked_money_id'],
    ])("can't change who a row belongs to: %s.%s", async (table, column) => {
      const change = sql`update ${sql.table(table)} set ${sql.ref(column)} = null`;

      await expect(change.execute(app)).rejects.toThrow(`permission denied for table ${table}`);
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
        'account_openings',
        'accounts',
        'books',
        'categories',
        'channel_identities',
        'chat_links',
        'groups',
        'idempotent_responses',
        'invite_codes',
        'ledger_accounts',
        'link_codes',
        'members',
        'notice_acceptances',
        'notifications',
        'postings',
        'transaction_revisions',
        'transactions',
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
          name_key: matchKey('Pets'),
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
        app
          .transaction()
          .execute((trx) =>
            insertGroupWithOwner(trx, { ownerUserId: userId, ownerName: 'Ana', personal: true }),
          ),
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

    it('refuses a second Invite code for a Group until the first is revoked', async () => {
      const ana = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');
      const [first, second] = ['a'.repeat(24), 'b'.repeat(24)];
      await app.insertInto('invite_codes').values({ code: first, group_id: groupId }).execute();
      const addSecond = () =>
        app.insertInto('invite_codes').values({ code: second, group_id: groupId }).execute();

      await expect(addSecond()).rejects.toMatchObject({
        constraint: 'invite_codes_one_active_per_group',
      });
      await app
        .updateTable('invite_codes')
        .set({ revoked_at: new Date() })
        .where('code', '=', first)
        .execute();
      await expect(addSecond()).resolves.toBeDefined();
    });

    it('refuses a second Link code for a Group until the first is used or cancelled', async () => {
      const ana = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');
      const add = (code: string) =>
        app
          .insertInto('link_codes')
          .values({ code, group_id: groupId, expires_at: new Date() })
          .execute();
      const update = (code: string, values: { used_at?: Date; cancelled_at?: Date }) =>
        app.updateTable('link_codes').set(values).where('code', '=', code).execute();
      const [first, second, third] = ['c'.repeat(24), 'd'.repeat(24), 'e'.repeat(24)];
      const refused = { constraint: 'link_codes_one_open_per_group' };

      await add(first);
      await expect(add(second)).rejects.toMatchObject(refused);
      await update(first, { used_at: new Date() });
      await add(second);
      await expect(add(third)).rejects.toMatchObject(refused);
      await update(second, { cancelled_at: new Date() });
      await expect(add(third)).resolves.toBeDefined();

      // A code is never both.
      await expect(update(first, { cancelled_at: new Date() })).rejects.toMatchObject({
        constraint: 'link_codes_not_used_and_cancelled',
      });
    });

    /** Links this chat to the Group. */
    async function linkChat(db: Kysely<Database>, groupId: string, chatId: string): Promise<void> {
      await db
        .insertInto('chat_links')
        .values({ group_id: groupId, channel: 'telegram', chat_id: chatId, title: 'Flat 3B' })
        .execute();
    }

    /** Writes both links at once: the second starts before the first commits, and waits for it. */
    async function linkAtOnce(
      first: [groupId: string, chatId: string],
      second: [groupId: string, chatId: string],
    ): Promise<unknown> {
      const { refusal } = await app.transaction().execute(async (transaction) => {
        await linkChat(transaction, ...first);
        const refusal = linkChat(app, ...second).then(
          () => 'It was linked.',
          (error: unknown) => error,
        );
        await doneOrWaiting(refusal, app);
        // In an object, so the commit doesn't wait for it.
        return { refusal };
      });
      return refusal;
    }

    it('refuses a second Group for a chat, also when both are linked at once', async () => {
      const ana = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');
      const otherGroupId = await addGroup(ana.userId, 'Ana');
      const refused = { constraint: 'chat_links_one_group_per_chat' };

      expect(await linkAtOnce([groupId, '-1001'], [otherGroupId, '-1001'])).toMatchObject(refused);
      await expect(linkChat(app, otherGroupId, '-1001')).rejects.toMatchObject(refused);
    });

    it('refuses a second chat for a Group in one Channel, also when both are linked at once', async () => {
      const ana = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');
      const refused = { constraint: 'chat_links_one_chat_per_group' };

      expect(await linkAtOnce([groupId, '-1002'], [groupId, '-1003'])).toMatchObject(refused);
      await expect(linkChat(app, groupId, '-1003')).rejects.toMatchObject(refused);
    });
  });

  describe('Placeholder Members', () => {
    it('takes one with its own Untracked money', async () => {
      const groupId = await addGroup((await signUp()).userId, 'Ana');

      await expect(addPlaceholderMember({ groupId })).resolves.toBeDefined();
    });

    it('refuses a Member with neither a User nor Untracked money', async () => {
      const groupId = await addGroup((await signUp()).userId, 'Ana');

      await expect(insertMember(app, { groupId })).rejects.toMatchObject({
        constraint: 'members_user_or_placeholder',
      });
    });

    it('refuses a Member with both a User and Untracked money', async () => {
      const groupId = await addGroup((await signUp()).userId, 'Ana');
      const ben = await signUp();

      await expect(
        insertMember(app, {
          groupId,
          userId: ben.userId,
          untrackedMoneyId: ben.untrackedMoneyId,
        }),
      ).rejects.toMatchObject({ constraint: 'members_user_or_placeholder' });
    });

    it('refuses one whose Untracked money is missing or belongs to someone else', async () => {
      const ana = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');
      const dad = await addPlaceholderMember({ groupId });
      const refused = { constraint: 'members_untracked_money_fkey' };

      for (const untrackedMoneyId of [uuidv7(), ana.untrackedMoneyId, dad.untrackedMoneyId]) {
        await expect(
          insertMember(app, { groupId, name: 'Mum', untrackedMoneyId }),
        ).rejects.toMatchObject(refused);
      }
    });

    it("refuses a name that matches a User Member's", async () => {
      const groupId = await addGroup((await signUp()).userId, 'Ana');

      await expect(addPlaceholderMember({ groupId, name: 'ANA' })).rejects.toMatchObject({
        constraint: 'members_name_key',
      });
    });

    it('refuses a second Account for one', async () => {
      const groupId = await addGroup((await signUp()).userId, 'Ana');
      const { memberId } = await addPlaceholderMember({ groupId });

      await expect(insertUntrackedMoney(app, { memberId })).rejects.toMatchObject({
        constraint: 'accounts_one_per_placeholder_member',
      });
    });

    it('refuses an Account that belongs to no one, or to a User and a Placeholder Member', async () => {
      const ana = await signUp();
      const refused = { constraint: 'accounts_one_owner' };

      await expect(insertUntrackedMoney(app, {})).rejects.toMatchObject(refused);
      await expect(
        insertUntrackedMoney(app, { userId: ana.userId, memberId: ana.memberId }),
      ).rejects.toMatchObject(refused);
    });

    it('takes one Book for one, and refuses a Book with no owner or two', async () => {
      const ana = await signUp();
      const groupId = await addGroup(ana.userId, 'Ana');
      const { memberId } = await addPlaceholderMember({ groupId });
      const addBook = (owner: { user_id?: string; placeholder_member_id?: string }) =>
        app
          .insertInto('books')
          .values({ id: uuidv7(), ...owner })
          .execute();
      const refused = { constraint: 'books_one_owner' };

      await expect(addBook({})).rejects.toMatchObject(refused);
      await expect(
        addBook({ user_id: ana.userId, placeholder_member_id: memberId }),
      ).rejects.toMatchObject(refused);
      await expect(addBook({ placeholder_member_id: memberId })).resolves.toBeDefined();
      await expect(addBook({ placeholder_member_id: memberId })).rejects.toMatchObject({
        constraint: 'books_one_per_placeholder_member',
      });
    });

    it('refuses one as the Group owner', async () => {
      const ana = await signUp();
      /** A Group whose only Member is a Placeholder Member. */
      const addGroupOf = (ownerUserId: string | null) =>
        app.transaction().execute(async (trx) => {
          const groupId = uuidv7();
          await sql`insert into groups (id, name, owner_user_id)
            values (${groupId}, 'Flat 3B', ${ownerUserId})`.execute(trx);
          await addPlaceholderMember({ groupId }, trx);
        });

      await expect(addGroupOf(null)).rejects.toMatchObject({ column: 'owner_user_id' });
      await expect(addGroupOf(ana.userId)).rejects.toMatchObject({
        constraint: 'groups_owner_is_a_member',
      });
    });

    /** A Placeholder Member with its Untracked money, in its own transaction unless it gets one. */
    async function addPlaceholderMember(
      { groupId, name = 'Dad' }: { groupId: string; name?: string },
      inTransaction?: Kysely<Database>,
    ): Promise<{ memberId: string; untrackedMoneyId: string }> {
      const untrackedMoneyId = uuidv7();
      const write = async (trx: Kysely<Database>) => {
        const memberId = await insertMember(trx, { groupId, name, untrackedMoneyId });
        await insertUntrackedMoney(trx, { id: untrackedMoneyId, memberId });
        return { memberId, untrackedMoneyId };
      };
      return inTransaction ? write(inTransaction) : app.transaction().execute(write);
    }

    async function insertMember(
      db: Kysely<Database>,
      row: { groupId: string; name?: string; userId?: string; untrackedMoneyId?: string },
    ): Promise<string> {
      const { groupId, name = 'Dad', userId = null, untrackedMoneyId = null } = row;
      const id = uuidv7();
      await db
        .insertInto('members')
        .values({
          id,
          group_id: groupId,
          user_id: userId,
          untracked_money_id: untrackedMoneyId,
          name,
          name_key: matchKey(name),
        })
        .execute();
      return id;
    }

    async function insertUntrackedMoney(
      db: Kysely<Database>,
      row: { id?: string; userId?: string; memberId?: string },
    ): Promise<void> {
      const { id = uuidv7(), userId = null, memberId = null } = row;
      await db
        .insertInto('accounts')
        .values({
          id,
          user_id: userId,
          placeholder_member_id: memberId,
          // Not "Untracked", because a User has an Account with that name already.
          name: 'Money',
          name_key: 'money',
        })
        .execute();
    }
  });

  describe('Notifications', () => {
    /** Two ids that exist, for the recipient of a Notification. */
    async function userAndGroup() {
      const { userId } = await signUp();
      return { user: userId, group: await addGroup(userId, 'Ana') };
    }

    /** A Notification whose recipient has this kind and names these ids. */
    function addNotification(kind: string, ids: { user?: string; group?: string }) {
      return app
        .insertInto('notifications')
        .values({
          id: uuidv7(),
          channel: 'telegram',
          type: 'chat_linked',
          recipient_kind: kind,
          recipient_user_id: ids.user ?? null,
          recipient_group_id: ids.group ?? null,
          recipient_external_id: '-1001',
          data: '{}',
          created_at: new Date(),
        })
        .execute();
    }

    it('takes a User or a Group as the recipient, each with its own id', async () => {
      const { user, group } = await userAndGroup();

      await expect(addNotification('user', { user })).resolves.toBeDefined();
      await expect(addNotification('group', { group })).resolves.toBeDefined();
    });

    it("refuses a recipient that names another kind's id, both ids, or none", async () => {
      const { user, group } = await userAndGroup();

      for (const [kind, ids] of [
        ['user', { group }],
        ['group', { user }],
        ['user', { user, group }],
        ['group', { user, group }],
        ['user', {}],
        ['group', {}],
      ] as const) {
        await expect(addNotification(kind, ids)).rejects.toMatchObject({
          constraint: 'notifications_recipient_names_only_what_its_kind_needs',
        });
      }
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
            name_key: matchKey('GROCERIES'),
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

  describe('the ledger', () => {
    it('lets kitty_app add a Posting, but never change or delete one', async () => {
      const book = await openBook(await signUp());
      const { postingIds } = await recordTransaction(book, 'income', [
        { ledgerAccountId: book.bankLedgerAccountId, amount: 250000 },
        { ledgerAccountId: book.incomeId, amount: -250000 },
      ]);
      const postingId = postingIds[0] ?? '';

      await expect(
        app.updateTable('postings').set({ amount: 1 }).where('id', '=', postingId).execute(),
      ).rejects.toThrow(/permission denied for table postings/);
      await expect(
        app.deleteFrom('postings').where('id', '=', postingId).execute(),
      ).rejects.toThrow(/permission denied for table postings/);
    });

    it("refuses a Ledger account for an Account that doesn't exist", async () => {
      const book = await openBook(await signUp());

      await expect(
        app
          .insertInto('ledger_accounts')
          .values({ id: uuidv7(), book_id: book.bookId, kind: 'account', account_id: uuidv7() })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'ledger_accounts_account_id_fkey' });
    });

    it("refuses a Posting on an Account that doesn't exist, since it names one only through a Ledger account", async () => {
      const book = await openBook(await signUp());
      const missingAccountId = uuidv7();

      await expect(
        recordTransaction(book, 'income', [
          { ledgerAccountId: missingAccountId, amount: 5000 },
          { ledgerAccountId: book.incomeId, amount: -5000 },
        ]),
      ).rejects.toMatchObject({ constraint: 'postings_ledger_account_id_fkey' });
    });

    it("records an opening balance as Postings on the Account's opening, not on a Transaction", async () => {
      const book = await openBook(await signUp());
      const { openingId } = await recordOpeningBalance(book, 15000);

      const postings = await app
        .selectFrom('postings')
        .select(['ledger_account_id', 'amount', 'transaction_id'])
        .where('account_opening_id', '=', openingId)
        .orderBy('amount')
        .execute();
      expect(postings).toEqual([
        { ledger_account_id: book.openingBalanceId, amount: -15000, transaction_id: null },
        { ledger_account_id: book.bankLedgerAccountId, amount: 15000, transaction_id: null },
      ]);
    });

    it('takes an opening balance of 0, but no Posting of 0 on a Transaction', async () => {
      const book = await openBook(await signUp());

      const { openingId } = await recordOpeningBalance(book, 0);

      const postings = await app
        .selectFrom('postings')
        .select('amount')
        .where('account_opening_id', '=', openingId)
        .execute();
      expect(postings).toEqual([{ amount: 0 }, { amount: 0 }]);
      await expect(recordIncome(book, 0)).rejects.toMatchObject({
        constraint: 'postings_zero_only_on_an_opening',
      });
    });

    it('refuses a second opening for one Account', async () => {
      const book = await openBook(await signUp());
      await recordOpeningBalance(book, 15000);

      await expect(recordOpeningBalance(book, 20000)).rejects.toMatchObject({
        constraint: 'account_openings_account_id_key',
      });
    });

    it("refuses an opening whose Postings don't sum to zero, at commit", async () => {
      const book = await openBook(await signUp());

      await expect(
        recordOpening(book, [
          { ledgerAccountId: book.bankLedgerAccountId, amount: 15000 },
          { ledgerAccountId: book.openingBalanceId, amount: -14000 },
        ]),
      ).rejects.toMatchObject({ constraint: 'postings_sum_to_zero_per_book' });
    });

    it('refuses a Posting that belongs to both a revision and an opening', async () => {
      const book = await openBook(await signUp());
      const { transactionId } = await recordTransaction(book, 'income', [
        { ledgerAccountId: book.bankLedgerAccountId, amount: 1000 },
        { ledgerAccountId: book.incomeId, amount: -1000 },
      ]);
      const { openingId } = await recordOpeningBalance(book, 15000);

      await expect(
        app
          .insertInto('postings')
          .values({
            id: uuidv7(),
            transaction_id: transactionId,
            revision_number: 1,
            account_opening_id: openingId,
            ledger_account_id: book.bankLedgerAccountId,
            amount: 1,
          })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'postings_one_parent' });
    });

    it('refuses a Posting that belongs to neither a revision nor an opening', async () => {
      const book = await openBook(await signUp());

      await expect(
        app
          .insertInto('postings')
          .values({ id: uuidv7(), ledger_account_id: book.bankLedgerAccountId, amount: 1 })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'postings_one_parent' });
    });

    it('refuses a Posting on an opening that says it is part of a correction', async () => {
      const book = await openBook(await signUp());
      const { openingId } = await recordOpeningBalance(book, 15000);

      await expect(
        app
          .insertInto('postings')
          .values({
            id: uuidv7(),
            account_opening_id: openingId,
            ledger_account_id: book.bankLedgerAccountId,
            amount: 1,
            is_correction: true,
          })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'postings_correction_only_on_a_transaction' });
    });

    it('refuses a Posting that cancels another on an opening, and on the first revision', async () => {
      const book = await openBook(await signUp());
      const { openingId } = await recordOpeningBalance(book, 15000);
      const { transactionId } = await recordIncome(book, 250000);
      const cancelling = {
        ledger_account_id: book.bankLedgerAccountId,
        amount: -1,
        is_cancelling: true,
      };

      for (const parent of [
        { account_opening_id: openingId },
        { transaction_id: transactionId, revision_number: 1 },
      ]) {
        await expect(
          app
            .insertInto('postings')
            .values({ id: uuidv7(), ...parent, ...cancelling })
            .execute(),
        ).rejects.toMatchObject({
          constraint: 'postings_cancelling_only_after_the_first_revision',
        });
      }
    });

    it("refuses a revision whose Postings in one Book don't sum to zero, at commit", async () => {
      const book = await openBook(await signUp());

      await expect(
        recordTransaction(book, 'income', [
          { ledgerAccountId: book.bankLedgerAccountId, amount: 250000 },
          { ledgerAccountId: book.incomeId, amount: -240000 },
        ]),
      ).rejects.toMatchObject({ constraint: 'postings_sum_to_zero_per_book' });
    });

    it("checks each Book's Postings on a revision on their own", async () => {
      const ana = await openBook(await signUp());
      const ben = await openBook(await signUp());

      await expect(
        recordTransaction(ana, 'income', [
          { ledgerAccountId: ana.bankLedgerAccountId, amount: 1000 },
          { ledgerAccountId: ben.incomeId, amount: -1000 },
        ]),
      ).rejects.toMatchObject({ constraint: 'postings_sum_to_zero_per_book' });
    });

    it('lets kitty_app mark a Transaction deleted, and change nothing else on it', async () => {
      const book = await openBook(await signUp());
      const { transactionId } = await recordIncome(book, 250000);

      await app
        .updateTable('transactions')
        .set({ deleted_at: new Date() })
        .where('id', '=', transactionId)
        .execute();
      await expect(
        app
          .updateTable('transactions')
          .set({ kind: 'income' })
          .where('id', '=', transactionId)
          .execute(),
      ).rejects.toThrow(/permission denied for table transactions/);
    });

    it("doesn't let kitty_app change a revision", async () => {
      const book = await openBook(await signUp());
      const { transactionId } = await recordIncome(book, 250000);

      await expect(
        app
          .updateTable('transaction_revisions')
          .set({ note: 'later' })
          .where('transaction_id', '=', transactionId)
          .execute(),
      ).rejects.toThrow(/permission denied for table transaction_revisions/);
    });

    it('records an Income with no Group, so no Member recorded it or wrote its revision', async () => {
      const book = await openBook(await signUp());

      const { transactionId } = await recordIncome(book, 250000);

      const recorded = await app
        .selectFrom('transactions')
        .innerJoin('transaction_revisions', 'transaction_id', 'id')
        .select(['kind', 'group_id', 'recorded_by_member_id', 'author_member_id'])
        .where('id', '=', transactionId)
        .execute();
      expect(recorded).toEqual([
        { kind: 'income', group_id: null, recorded_by_member_id: null, author_member_id: null },
      ]);
    });

    it.each(['income', 'transfer'])(
      'takes a Transaction of kind %s only with no Group and no Member',
      async (kind) => {
        const { personalGroupId, memberId } = await signUp();
        const refused = { constraint: 'transactions_no_group_only_on_transfers_and_income' };

        await insertTransaction({ kind });

        await expect(
          insertTransaction({ kind, groupId: personalGroupId, memberId }),
        ).rejects.toMatchObject(refused);
        await expect(insertTransaction({ kind, groupId: personalGroupId })).rejects.toMatchObject(
          refused,
        );
        await expect(insertTransaction({ kind, memberId })).rejects.toMatchObject(refused);
      },
    );

    it.each(['expense', 'loan', 'settlement'])(
      'takes a Transaction of kind %s only with its Group and the Member who recorded it',
      async (kind) => {
        const { personalGroupId, memberId } = await signUp();
        const refused = { constraint: 'transactions_no_group_only_on_transfers_and_income' };

        await insertTransaction({ kind, groupId: personalGroupId, memberId });

        await expect(insertTransaction({ kind })).rejects.toMatchObject(refused);
        await expect(insertTransaction({ kind, groupId: personalGroupId })).rejects.toMatchObject(
          refused,
        );
        await expect(insertTransaction({ kind, memberId })).rejects.toMatchObject(refused);
      },
    );

    it("doesn't let kitty_app change when an Account opened", async () => {
      const { untrackedMoneyId } = await signUp();

      await expect(
        app
          .updateTable('accounts')
          .set({ opened_at: new Date() })
          .where('id', '=', untrackedMoneyId)
          .execute(),
      ).rejects.toThrow(/permission denied for table accounts/);
    });

    it('refuses a second Opening balance Ledger account in a Book', async () => {
      const book = await openBook(await signUp());

      await expect(
        app
          .insertInto('ledger_accounts')
          .values({ id: uuidv7(), book_id: book.bookId, kind: 'opening_balance' })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'ledger_accounts_one_of_each_kind_per_book' });
    });

    describe.each(['shared', 'loan'])('for the %s balance with another Member', (kind) => {
      /** A Book with one such Ledger account, and what makes another in it. */
      async function bookWithBalance() {
        const { bookId } = await openBook(await signUp());
        const ben = await signUp();
        const addBalance = (other: { kind?: string; otherMemberId?: string } = {}) =>
          app
            .insertInto('ledger_accounts')
            .values({
              id: uuidv7(),
              book_id: bookId,
              kind: other.kind ?? kind,
              other_member_id: other.otherMemberId ?? ben.memberId,
            })
            .execute();
        await addBalance();
        return { bookId, addBalance };
      }

      it('refuses a second Ledger account in a Book for the same Member', async () => {
        const { addBalance } = await bookWithBalance();

        await expect(addBalance()).rejects.toMatchObject({
          constraint: 'ledger_accounts_one_per_other_member_and_kind',
        });
      });

      it('takes one for another Member and one for the other balance', async () => {
        const { addBalance } = await bookWithBalance();
        const dan = await signUp();

        await addBalance({ otherMemberId: dan.memberId });
        await addBalance({ kind: kind === 'shared' ? 'loan' : 'shared' });
      });

      it('refuses a Ledger account that names no other Member', async () => {
        const { bookId } = await bookWithBalance();

        await expect(
          app
            .insertInto('ledger_accounts')
            .values({ id: uuidv7(), book_id: bookId, kind })
            .execute(),
        ).rejects.toMatchObject({ constraint: 'ledger_accounts_names_only_what_its_kind_needs' });
      });
    });

    it('refuses another Member on a Ledger account that is no balance with one', async () => {
      const { bookId } = await openBook(await signUp());
      const { memberId } = await signUp();
      const [category] = await app.selectFrom('categories').select('id').limit(1).execute();

      await expect(
        app
          .insertInto('ledger_accounts')
          .values({
            id: uuidv7(),
            book_id: bookId,
            kind: 'category',
            category_id: category?.id ?? '',
            other_member_id: memberId,
          })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'ledger_accounts_names_only_what_its_kind_needs' });
    });

    it('refuses a balance with a Member who does not exist', async () => {
      const { bookId } = await openBook(await signUp());

      await expect(
        app
          .insertInto('ledger_accounts')
          .values({ id: uuidv7(), book_id: bookId, kind: 'shared', other_member_id: uuidv7() })
          .execute(),
      ).rejects.toMatchObject({ constraint: 'ledger_accounts_other_member_id_fkey' });
    });

    it('indexes the Transaction date, which statistics query by range', async () => {
      const { rows } = await sql<{ indexdef: string }>`
        select indexdef from pg_indexes
        where schemaname = 'public' and tablename = 'transaction_revisions'
      `.execute(owner);

      expect(rows.map(({ indexdef }) => indexdef)).toContainEqual(
        expect.stringMatching(/USING btree \(happened_on\)$/),
      );
    });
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
  } = {}): Promise<SignUpIds> {
    const ids: SignUpIds = {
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
        await insertGroupWithOwner(trx, {
          groupId: ids.personalGroupId,
          memberId: ids.memberId,
          ownerUserId: ids.userId,
          ownerName: 'Ana',
          personal: true,
        });
        await trx
          .insertInto('categories')
          .values(
            ['Groceries', 'Eating out', 'Other'].map((name, sortOrder) => ({
              id: uuidv7(),
              group_id: ids.personalGroupId,
              name,
              name_key: matchKey(name),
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
            name_key: matchKey('Untracked money'),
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
        name_key: matchKey(name),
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
  function addGroup(ownerUserId: string, ownerName: string): Promise<string> {
    return app
      .transaction()
      .execute((trx) => insertGroupWithOwner(trx, { ownerUserId, ownerName, personal: false }));
  }

  /** A Group and its Group owner's Member. Run it in a transaction: the owner key is deferred. */
  async function insertGroupWithOwner(
    trx: Kysely<Database>,
    {
      groupId = uuidv7(),
      memberId = uuidv7(),
      ownerUserId,
      ownerName,
      personal,
    }: {
      groupId?: string;
      memberId?: string;
      ownerUserId: string;
      ownerName: string;
      personal: boolean;
    },
  ): Promise<string> {
    await trx
      .insertInto('groups')
      .values({
        id: groupId,
        name: personal ? 'Personal' : 'Flat 3B',
        owner_user_id: ownerUserId,
        personal_user_id: personal ? ownerUserId : null,
      })
      .execute();
    await trx
      .insertInto('members')
      .values({
        id: memberId,
        group_id: groupId,
        user_id: ownerUserId,
        name: ownerName,
        name_key: matchKey(ownerName),
      })
      .execute();
    return groupId;
  }

  /**
   * A User's Book, with its Opening balance, Income, and Correction Ledger accounts, a Bank
   * Account, and a Ledger account for Bank and for Untracked money.
   */
  async function openBook(user: SignUpIds): Promise<Book> {
    const bankId = await addAccount(user.userId, { name: 'Bank' });
    const book: Book = {
      ...user,
      bookId: uuidv7(),
      openingBalanceId: uuidv7(),
      incomeId: uuidv7(),
      correctionId: uuidv7(),
      bankId,
      bankLedgerAccountId: uuidv7(),
      untrackedMoneyLedgerAccountId: uuidv7(),
    };
    await app.transaction().execute(async (trx) => {
      await trx.insertInto('books').values({ id: book.bookId, user_id: user.userId }).execute();
      await trx
        .insertInto('ledger_accounts')
        .values([
          { id: book.openingBalanceId, book_id: book.bookId, kind: 'opening_balance' },
          { id: book.incomeId, book_id: book.bookId, kind: 'income' },
          { id: book.correctionId, book_id: book.bookId, kind: 'correction' },
          {
            id: book.bankLedgerAccountId,
            book_id: book.bookId,
            kind: 'account',
            account_id: bankId,
          },
          {
            id: book.untrackedMoneyLedgerAccountId,
            book_id: book.bookId,
            kind: 'account',
            account_id: user.untrackedMoneyId,
          },
        ])
        .execute();
    });
    return book;
  }

  /** Bank's opening balance: a Posting on Bank and one against the Opening balance account. */
  function recordOpeningBalance(book: Book, amount: number) {
    return recordOpening(book, [
      { ledgerAccountId: book.bankLedgerAccountId, amount },
      { ledgerAccountId: book.openingBalanceId, amount: -amount },
    ]);
  }

  /** Bank's opening, with these Postings, in its own transaction. */
  async function recordOpening(
    book: Book,
    postings: { ledgerAccountId: string; amount: number }[],
  ): Promise<{ openingId: string }> {
    const openingId = uuidv7();
    await app.transaction().execute(async (trx) => {
      await trx
        .insertInto('account_openings')
        .values({ id: openingId, account_id: book.bankId, opened_on: '2026-12-24' })
        .execute();
      await trx
        .insertInto('postings')
        .values(
          postings.map(({ ledgerAccountId, amount }) => ({
            id: uuidv7(),
            account_opening_id: openingId,
            ledger_account_id: ledgerAccountId,
            amount,
          })),
        )
        .execute();
    });
    return { openingId };
  }

  /** Income into Bank. */
  function recordIncome(book: Book, amount: number) {
    return recordTransaction(book, 'income', [
      { ledgerAccountId: book.bankLedgerAccountId, amount },
      { ledgerAccountId: book.incomeId, amount: -amount },
    ]);
  }

  /** A Transaction alone, with no revision and no Postings. */
  function insertTransaction({
    kind,
    groupId = null,
    memberId = null,
  }: {
    kind: string;
    groupId?: string | null;
    memberId?: string | null;
  }) {
    return app
      .insertInto('transactions')
      .values({
        id: uuidv7(),
        kind,
        group_id: groupId,
        recorded_by_member_id: memberId,
        recorded_at: new Date(),
      })
      .execute();
  }

  /**
   * A Transaction with no Group, with its first revision and these Postings. It runs in its own
   * transaction unless it gets one.
   */
  async function recordTransaction(
    book: Book,
    kind: string,
    postings: { ledgerAccountId: string; amount: number }[],
    inTransaction?: Kysely<Database>,
  ): Promise<{ transactionId: string; postingIds: string[] }> {
    const transactionId = uuidv7();
    const postingIds = postings.map(() => uuidv7());
    const now = new Date();
    const write = async (trx: Kysely<Database>) => {
      await trx
        .insertInto('transactions')
        .values({
          id: transactionId,
          kind,
          recorded_at: now,
        })
        .execute();
      await trx
        .insertInto('transaction_revisions')
        .values({
          transaction_id: transactionId,
          number: 1,
          recorded_at: now,
          happened_at: now,
          happened_on: '2026-12-24',
        })
        .execute();
      await trx
        .insertInto('postings')
        .values(
          postings.map(({ ledgerAccountId, amount }, index) => ({
            id: postingIds[index] ?? '',
            transaction_id: transactionId,
            revision_number: 1,
            ledger_account_id: ledgerAccountId,
            amount,
          })),
        )
        .execute();
    };
    await (inTransaction ? write(inTransaction) : app.transaction().execute(write));
    return { transactionId, postingIds };
  }

  async function addMember(groupId: string, userId: string, name: string): Promise<string> {
    const id = uuidv7();
    await app
      .insertInto('members')
      .values({ id, group_id: groupId, user_id: userId, name, name_key: matchKey(name) })
      .execute();
    return id;
  }
});

/**
 * A stand-in for the match key, enough for these tests: lower case, letters, digits, and marks
 * only. The real function comes with sign-up.
 */
function matchKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]/gu, '');
}
