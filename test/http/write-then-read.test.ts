import { randomUUID } from 'node:crypto';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Kysely } from 'kysely';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../src/database/database.js';
import { headersFor, newActor, signedUpActor } from '../support/actors.js';
import { callOperation } from '../support/api.js';
import { startApp } from '../support/app.js';
import { TEST_CHANNEL_API_KEY } from '../support/channel-api-key.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/** Untracked money as `GET /v1/me/accounts` shows it before anything is recorded on it. */
const newUntrackedMoney = {
  id: expect.any(String) as string,
  name: 'Untracked',
  balance: 0,
  opening_balance: null,
  is_default: false,
  is_untracked: true,
  closed_at: null,
};

/** What one operation writes, another one reads back (ADR 0007). */
describe('write then read', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  /** What the backend's clock says, for a test that sets it. Undefined for the real time. */
  let now: string | undefined;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({
      databaseUrl: await appDatabaseUrl(postgres),
      clock: { now: () => (now === undefined ? new Date() : new Date(now)) },
    });
  });

  afterEach(() => {
    now = undefined;
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Ana and Ben sign up, Ana makes a Group with this name, and Ben joins it with its Invite code. */
  async function groupOfAnaAndBen(name: string) {
    const { actor: ana } = await signedUpActor(app);
    const { actor: ben } = await signedUpActor(app);
    const created = await callOperation(app, 'createGroup', {
      headers: headersFor(ana, `tg:${ana}:flat`),
      body: { name },
    });
    const { id: groupId, owner_member_id: anaId } = created.body as {
      id: string;
      owner_member_id: string;
    };
    const invite = await callOperation(app, 'getInviteCode', {
      params: { group_id: groupId },
      headers: headersFor(ana),
    });
    const { code } = invite.body as { code: string };
    const joined = await callOperation(app, 'joinGroup', {
      headers: headersFor(ben, `tg:${ben}:join`),
      body: { invite_code: code, first_name: 'Ben', last_initial: 'N' },
    });
    expect(joined.status).toBe(201);
    const { member } = joined.body as { member: { id: string } };
    return { ana, ben, groupId, anaId, benId: member.id };
  }

  it('Ana starts the bot and taps "I agree"', async () => {
    const ana = newActor();

    const signedUp = await callOperation(app, 'createUser', {
      headers: headersFor(ana, `tg:${ana}:sign-up`),
      body: { notice_version: 1, first_name: 'Ana' },
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(ana) });
    const accounts = await callOperation(app, 'listAccounts', { headers: headersFor(ana) });

    expect(signedUp.status).toBe(201);
    expect(directory.body).toMatchObject({ groups: [{ name: 'Personal', is_personal: true }] });
    expect(accounts.status).toBe(200);
    expect(accounts.body).toEqual([newUntrackedMoney]);
  });

  it('GET /v1/me/directory shows the time zone that PUT /v1/me/time-zone set', async () => {
    const { actor } = await signedUpActor(app);

    const set = await callOperation(app, 'setTimeZone', {
      headers: headersFor(actor, `tg:${actor}:time-zone`),
      body: { time_zone: 'Europe/Lisbon' },
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(set.status).toBe(204);
    expect(directory.body).toMatchObject({ time_zone: 'Europe/Lisbon' });
  });

  it('GET /v1/groups/{group_id} and GET /v1/me/directory show the Group that POST /v1/groups made', async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const created = await callOperation(app, 'createGroup', {
      headers: headersFor(actor, `tg:${actor}:trip`),
      body: { name: 'Lisbon trip' },
    });
    const { name_from_fallback: nameFromFallback, ...group } = created.body as {
      name_from_fallback: boolean;
      id: string;
      owner_member_id: string;
    };
    const read = await callOperation(app, 'getGroup', {
      params: { group_id: group.id },
      headers: headersFor(actor),
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(created.status).toBe(201);
    expect(nameFromFallback).toBe(false);
    expect(read.status).toBe(200);
    expect(read.body).toEqual(group);
    const { groups } = directory.body as { groups: { categories: { name: string }[] }[] };
    expect(groups).toMatchObject([
      { id: personalGroup.id, name: 'Personal', is_personal: true },
      {
        id: group.id,
        name: 'Lisbon trip',
        is_personal: false,
        has_chat: false,
        members: [{ id: group.owner_member_id, name: 'Ana', is_me: true }],
      },
    ]);
    const [personalNames, tripNames] = groups.map(({ categories }) =>
      categories.map(({ name }) => name),
    );
    expect(tripNames).toHaveLength(11);
    expect(tripNames).toEqual(personalNames);
  });

  it('GET /v1/chats/{chat_id}, the Group, and the directory show the chat that POST /v1/groups linked', async () => {
    const { actor: ana } = await signedUpActor(app);
    const { actor: ben } = await signedUpActor(app);
    const chat = { chat_id: '-1001234567890', title: 'Flat 3B' };

    const created = await callOperation(app, 'createGroup', {
      headers: headersFor(ana, `tg:${ana}:chat`),
      body: { chat },
    });
    const { id } = created.body as { id: string };
    // Ben is in the chat, but isn't a Member of its Group.
    const link = await callOperation(app, 'getChat', {
      params: { chat_id: chat.chat_id },
      headers: headersFor(ben),
    });
    const group = await callOperation(app, 'getGroup', {
      params: { group_id: id },
      headers: headersFor(ana),
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(ana) });
    const pulled = await callOperation(app, 'leaseNotifications');

    expect(created.status).toBe(201);
    expect(link.status).toBe(200);
    expect(link.body).toEqual({ chat_id: chat.chat_id, group: { id, name: 'Flat 3B' } });
    expect(group.body).toMatchObject({ id, name: 'Flat 3B', chat });
    expect(directory.body).toMatchObject({
      groups: [
        { name: 'Personal', has_chat: false },
        { id, has_chat: true },
      ],
    });
    // The bot answers in the chat itself, so no Notification tells anyone about the Group.
    expect(JSON.stringify(pulled.body)).not.toContain(id);
  });

  it('Ana makes a Group, Ben joins it with its Invite code, and a pull tells Ana', async () => {
    const { ana, ben, groupId, anaId, benId } = await groupOfAnaAndBen('Flat 3B');

    const pulled = await callOperation(app, 'leaseNotifications');
    expect(pulled.body).toMatchObject([
      {
        type: 'member_joined',
        recipient: { kind: 'user', external_id: ana },
        data: { group: { id: groupId, name: 'Flat 3B' }, member: { id: benId, name: 'Ben' } },
      },
    ]);
    for (const actor of [ana, ben]) {
      const read = await callOperation(app, 'getGroup', {
        params: { group_id: groupId },
        headers: headersFor(actor),
      });
      const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

      expect(read.body).toMatchObject({
        id: groupId,
        owner_member_id: anaId,
        members: [
          { id: anaId, name: 'Ana', is_placeholder: false },
          { id: benId, name: 'Ben', is_placeholder: false },
        ],
      });
      const { groups } = directory.body as { groups: { id: string; members: object[] }[] };
      expect(groups.find(({ id }) => id === groupId)?.members).toEqual([
        {
          id: anaId,
          name: 'Ana',
          username: `user${ana}`,
          is_me: actor === ana,
          is_placeholder: false,
        },
        {
          id: benId,
          name: 'Ben',
          username: `user${ben}`,
          is_me: actor === ben,
          is_placeholder: false,
        },
      ]);
    }
  });

  it.each(['delivered', 'unreachable'])(
    'a pull no longer returns a Notification that POST /v1/notifications/acks acked as %s',
    async (result) => {
      // By then, no Notification from an earlier test is under a lease, so this acks them too.
      const leasedAt = Date.now() + 60 * 60 * 1000;
      now = new Date(leasedAt).toISOString();
      const { ana } = await groupOfAnaAndBen('Flat 3B');

      const pulled = await callOperation(app, 'leaseNotifications');
      const notifications = pulled.body as { id: string; recipient: object }[];
      const acked = await callOperation(app, 'ackNotifications', {
        body: { acks: notifications.map(({ id }) => ({ id, result })) },
      });
      now = new Date(leasedAt + 5 * 60 * 1000).toISOString();
      const pulledAgain = await callOperation(app, 'leaseNotifications');

      expect(notifications.map(({ recipient }) => recipient)).toContainEqual(
        expect.objectContaining({ external_id: ana }),
      );
      expect(acked.status).toBe(204);
      expect(pulledAgain.body).toEqual([]);
    },
  );

  it('a renewed lease keeps a Notification from other pulls for 5 more minutes', async () => {
    // By then, no Notification from an earlier test is under a lease, so this renews them too.
    const leasedAt = Date.now() + 2 * 60 * 60 * 1000;
    const setMinute = (minute: number) =>
      (now = new Date(leasedAt + minute * 60 * 1000).toISOString());
    setMinute(0);
    const { ana } = await groupOfAnaAndBen('Flat 3B');

    const pulled = await callOperation(app, 'leaseNotifications');
    const ids = (pulled.body as { id: string }[]).map(({ id }) => id);
    setMinute(4);
    const renewal = await callOperation(app, 'renewNotificationLeases', {
      headers: {
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Idempotency-Key': 'renewal:write-then-read',
      },
      body: { ids },
    });
    setMinute(8);
    const pulledAt8 = await callOperation(app, 'leaseNotifications');
    setMinute(10);
    const pulledAt10 = await callOperation(app, 'leaseNotifications');

    expect(JSON.stringify(pulled.body)).toContain(ana);
    expect(renewal.status).toBe(200);
    expect(renewal.body).toEqual({ renewed: ids, lost: [] });
    expect(pulledAt8.body).toEqual([]);
    expect(pulledAt10.body).toEqual(pulled.body);
  });

  it('Ben renames the Group that Ana made, a pull tells Ana, and both read the new name', async () => {
    const { ana, ben, groupId, benId } = await groupOfAnaAndBen('flat 3b');
    // Leases what the join wrote, so the next pull has only what the rename writes.
    await callOperation(app, 'leaseNotifications');

    const rename = () =>
      callOperation(app, 'renameGroup', {
        params: { group_id: groupId },
        headers: headersFor(ben, `tg:${ben}:rename`),
        body: { name: 'Flat 3B' },
      });
    const renamed = await rename();
    const retried = await rename();
    const pulled = await callOperation(app, 'leaseNotifications');

    expect(renamed.status).toBe(200);
    expect(retried.text).toBe(renamed.text);
    expect(pulled.body).toEqual([
      {
        id: expect.any(String) as string,
        type: 'group_renamed',
        recipient: { kind: 'user', user_id: expect.any(String) as string, external_id: ana },
        created_at: expect.any(String) as string,
        data: {
          group: { id: groupId, name: 'Flat 3B' },
          old_name: 'flat 3b',
          new_name: 'Flat 3B',
          renamed_by: { id: benId, name: 'Ben' },
        },
      },
    ]);
    for (const actor of [ana, ben]) {
      const read = await callOperation(app, 'getGroup', {
        params: { group_id: groupId },
        headers: headersFor(actor),
      });
      const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

      expect(read.body).toEqual(renamed.body);
      const { groups } = directory.body as { groups: { id: string; name: string }[] };
      expect(groups.find(({ id }) => id === groupId)?.name).toBe('Flat 3B');
    }
  });

  it('Ben adds Dad to the Group that Ana made, both read him in it, and a pull tells no one', async () => {
    const { ana, ben, groupId, anaId, benId } = await groupOfAnaAndBen('Flat 3B');
    // Leases what the join wrote, so the next pull has only what adding Dad writes.
    await callOperation(app, 'leaseNotifications');

    const added = await callOperation(app, 'addPlaceholderMember', {
      params: { group_id: groupId },
      headers: headersFor(ben, `tg:${ben}:dad`),
      body: { name: 'Dad' },
    });
    const pulled = await callOperation(app, 'leaseNotifications');

    expect(added.status).toBe(201);
    const { id: dadId } = added.body as { id: string };
    expect(pulled.body).toEqual([]);
    for (const actor of [ana, ben]) {
      const read = await callOperation(app, 'getGroup', {
        params: { group_id: groupId },
        headers: headersFor(actor),
      });
      const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

      expect(read.body).toMatchObject({
        members: [
          { id: anaId, name: 'Ana', is_placeholder: false },
          { id: benId, name: 'Ben', is_placeholder: false },
          { id: dadId, name: 'Dad', is_placeholder: true },
        ],
      });
      const { groups } = directory.body as { groups: { id: string; members: object[] }[] };
      expect(groups.find(({ id }) => id === groupId)?.members).toContainEqual({
        id: dadId,
        name: 'Dad',
        username: null,
        is_me: false,
        is_placeholder: true,
      });
    }
  });

  it('Ben renames himself and Dad in the Group that Ana made, both read the new names, and a pull tells no one', async () => {
    const { ana, ben, groupId, anaId, benId } = await groupOfAnaAndBen('Flat 3B');
    const added = await callOperation(app, 'addPlaceholderMember', {
      params: { group_id: groupId },
      headers: headersFor(ana, `tg:${ana}:dad`),
      body: { name: 'Dad' },
    });
    const { id: dadId } = added.body as { id: string };
    // Leases what the join wrote, so the next pull has only what renaming writes.
    await callOperation(app, 'leaseNotifications');
    const rename = (memberId: string, name: string) =>
      callOperation(app, 'renameMember', {
        params: { group_id: groupId, member_id: memberId },
        headers: headersFor(ben, `tg:${ben}:rename:${name}`),
        body: { name },
      });

    const renamedBen = await rename(benId, 'Benny');
    const renamedDad = await rename(dadId, 'Father');
    const pulled = await callOperation(app, 'leaseNotifications');

    expect(renamedBen.status).toBe(200);
    expect(renamedDad.status).toBe(200);
    expect(pulled.body).toEqual([]);
    const members = [
      { id: anaId, name: 'Ana', is_placeholder: false },
      { id: benId, name: 'Benny', is_placeholder: false },
      { id: dadId, name: 'Father', is_placeholder: true },
    ];
    for (const actor of [ana, ben]) {
      const read = await callOperation(app, 'getGroup', {
        params: { group_id: groupId },
        headers: headersFor(actor),
      });
      const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

      expect(read.body).toMatchObject({ members });
      const { groups } = directory.body as { groups: { id: string; name: string }[] };
      expect(groups.find(({ id }) => id === groupId)).toMatchObject({ members });
    }
    // His name in his Personal Group stays the first name that he signed up with.
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(ben) });
    const { groups } = directory.body as { groups: { is_personal: boolean }[] };
    expect(groups.find((group) => group.is_personal)).toMatchObject({ members: [{ name: 'Ana' }] });
  });

  it('Ben links a chat to the Group that Ana made, and a pull tells that chat only', async () => {
    const { ana, ben, groupId, benId } = await groupOfAnaAndBen('Flat 3B');
    // Leases what the join wrote, so the next pull has only what the link writes.
    await callOperation(app, 'leaseNotifications');

    const issued = await callOperation(app, 'createChatLinkCode', {
      params: { group_id: groupId },
      headers: headersFor(ana, `tg:${ana}:link-code`),
    });
    const { code } = issued.body as { code: string };
    const chat = { chat_id: '-1002345678901', title: 'The flat' };
    const link = () =>
      callOperation(app, 'linkChat', {
        headers: headersFor(ben, `tg:${ben}:link`),
        body: { link_code: code, ...chat },
      });
    const linked = await link();
    const retried = await link();
    const pulled = await callOperation(app, 'leaseNotifications');

    expect(linked.status).toBe(201);
    expect(retried.text).toBe(linked.text);
    expect(pulled.body).toEqual([
      {
        id: expect.any(String) as string,
        type: 'chat_linked',
        recipient: { kind: 'group', group_id: groupId, external_chat_id: chat.chat_id },
        created_at: expect.any(String) as string,
        data: {
          group: { id: groupId, name: 'Flat 3B' },
          chat_title: 'The flat',
          linked_by: { id: benId, name: 'Ben' },
        },
      },
    ]);
    const read = await callOperation(app, 'getChat', {
      params: { chat_id: chat.chat_id },
      headers: headersFor(ana),
    });
    const group = await callOperation(app, 'getGroup', {
      params: { group_id: groupId },
      headers: headersFor(ana),
    });
    expect(read.body).toEqual(linked.body);
    expect(group.body).toMatchObject({ id: groupId, chat });
  });

  describe('DELETE /v1/chats/{chat_id}', () => {
    /** Links this chat to the Group with a new Link code, as this Member. */
    async function linkChat(actor: string, groupId: string, chat: object) {
      const issued = await callOperation(app, 'createChatLinkCode', {
        params: { group_id: groupId },
        headers: headersFor(actor, `tg:${actor}:code:${randomUUID()}`),
      });
      const { code } = issued.body as { code: string };
      const linked = await callOperation(app, 'linkChat', {
        headers: headersFor(actor, `tg:${actor}:link:${randomUUID()}`),
        body: { link_code: code, ...chat },
      });
      expect(linked.status).toBe(201);
    }

    /** Checks that no read shows the chat, and that the Group is still there. */
    async function expectNoChat(actor: string, groupId: string, chatId: string) {
      const headers = headersFor(actor);
      const chat = await callOperation(app, 'getChat', { params: { chat_id: chatId }, headers });
      expect(chat.status).toBe(404);
      expect(chat.body).toMatchObject({ code: 'chat_not_linked' });
      const group = await callOperation(app, 'getGroup', {
        params: { group_id: groupId },
        headers,
      });
      expect(group.body).toMatchObject({ id: groupId, chat: null });
      const directory = await callOperation(app, 'getDirectory', { headers });
      const { groups } = directory.body as { groups: { id: string }[] };
      expect(groups.find(({ id }) => id === groupId)).toMatchObject({ has_chat: false });
    }

    it('from Ben, a pull tells the old chat, which can then be linked again', async () => {
      const { ana, ben, groupId, benId } = await groupOfAnaAndBen('Flat 3B');
      const chat = { chat_id: '-1005001', title: 'The flat' };
      await linkChat(ana, groupId, chat);
      // Leases what the join and the link wrote, so the next pull has only what the unlink writes.
      await callOperation(app, 'leaseNotifications');

      const unlinked = await callOperation(app, 'unlinkChat', {
        params: { chat_id: chat.chat_id },
        headers: headersFor(ben, `tg:${ben}:unlink`),
      });

      expect(unlinked.status).toBe(204);
      await expectNoChat(ana, groupId, chat.chat_id);
      const pulled = await callOperation(app, 'leaseNotifications');
      expect(pulled.body).toEqual([
        {
          id: expect.any(String) as string,
          type: 'chat_unlinked',
          recipient: { kind: 'group', group_id: groupId, external_chat_id: chat.chat_id },
          created_at: expect.any(String) as string,
          data: {
            group: { id: groupId, name: 'Flat 3B' },
            chat_title: 'The flat',
            unlinked_by: { id: benId, name: 'Ben' },
            reason: null,
          },
        },
      ]);

      await linkChat(ana, groupId, chat);
      const again = await callOperation(app, 'getChat', {
        params: { chat_id: chat.chat_id },
        headers: headersFor(ben),
      });
      expect(again.body).toMatchObject({ group: { id: groupId } });
    });

    it('as a Channel call, a pull tells Ana and Ben privately', async () => {
      const { ana, ben, groupId } = await groupOfAnaAndBen('Flat 3B');
      const chat = { chat_id: '-1005002', title: 'The flat' };
      await linkChat(ana, groupId, chat);
      await callOperation(app, 'leaseNotifications');

      const unlinked = await callOperation(app, 'unlinkChat', {
        params: { chat_id: chat.chat_id },
        headers: {
          Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
          'Idempotency-Key': 'tg:unlink:-1005002',
        },
      });

      expect(unlinked.status).toBe(204);
      await expectNoChat(ben, groupId, chat.chat_id);
      const pulled = await callOperation(app, 'leaseNotifications');
      const notifications = pulled.body as { type: string; recipient: object; data: object }[];
      // Written at the same time, so in no fixed order.
      const toEach = [ana, ben].map((externalId) =>
        notifications.filter(
          ({ recipient }) => 'external_id' in recipient && recipient.external_id === externalId,
        ),
      );
      const expected = {
        type: 'chat_unlinked',
        recipient: { kind: 'user' },
        data: { chat_title: 'The flat', unlinked_by: null, reason: null },
      };
      expect(notifications).toHaveLength(2);
      expect(toEach).toMatchObject([[expected], [expected]]);
    });
  });

  describe('PUT /v1/chats/{chat_id}', () => {
    /** Moves the chat to the new id. */
    async function migrateChat(chatId: string, newChatId: string) {
      const moved = await callOperation(app, 'migrateChat', {
        params: { chat_id: chatId },
        headers: {
          Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
          'Idempotency-Key': `tg:migrate:${chatId}`,
        },
        body: { new_chat_id: newChatId },
      });
      expect(moved.status).toBe(200);
      return moved;
    }

    /** Ana makes a Group from this chat. Returns the Group's id and how others join it. */
    async function groupWithChat(chatId: string) {
      const { actor: ana } = await signedUpActor(app);
      const created = await callOperation(app, 'createGroup', {
        headers: headersFor(ana, `tg:${ana}:chat`),
        body: { chat: { chat_id: chatId, title: 'The flat' } },
      });
      const { id: groupId } = created.body as { id: string };
      const invite = await callOperation(app, 'getInviteCode', {
        params: { group_id: groupId },
        headers: headersFor(ana),
      });
      const { code } = invite.body as { code: string };
      /** A new User joins, which writes a `member_joined` to the chat. */
      const join = async () => {
        const { actor } = await signedUpActor(app);
        const joined = await callOperation(app, 'joinGroup', {
          headers: headersFor(actor, `tg:${actor}:join`),
          body: { invite_code: code, first_name: 'Ben', last_initial: null },
        });
        expect(joined.status).toBe(201);
      };
      return { ana, groupId, join };
    }

    /** Pulls, and returns the Notifications about this Group. */
    async function pull(groupId: string) {
      const pulled = await callOperation(app, 'leaseNotifications');
      const notifications = pulled.body as {
        id: string;
        type: string;
        recipient: object;
        data: { group: { id: string } };
      }[];
      return notifications.filter(({ data }) => data.group.id === groupId);
    }

    it('moves the chat that GET /v1/chats/{chat_id} and the Group show', async () => {
      const { ana, groupId } = await groupWithChat('-4001');
      const getChat = (chatId: string) =>
        callOperation(app, 'getChat', { params: { chat_id: chatId }, headers: headersFor(ana) });

      const moved = await migrateChat('-4001', '-1004001');

      const [oldChat, newChat] = [await getChat('-4001'), await getChat('-1004001')];
      expect(oldChat.status).toBe(404);
      expect(oldChat.body).toMatchObject({ code: 'chat_not_linked' });
      expect(newChat.status).toBe(200);
      expect(newChat.body).toEqual(moved.body);
      const group = await callOperation(app, 'getGroup', {
        params: { group_id: groupId },
        headers: headersFor(ana),
      });
      expect(group.body).toMatchObject({
        id: groupId,
        name: 'The flat',
        chat: { chat_id: '-1004001', title: 'The flat' },
      });
      // The move itself tells no one.
      expect(await pull(groupId)).toEqual([]);
    });

    it('makes a pull return a pending member_joined with the new chat id', async () => {
      const { groupId, join } = await groupWithChat('-4002');
      await join();

      await migrateChat('-4002', '-1004002');

      expect(await pull(groupId)).toMatchObject([
        {
          type: 'member_joined',
          recipient: { kind: 'group', group_id: groupId, external_chat_id: '-1004002' },
        },
      ]);
    });

    it('makes a pull return a leased one with the new chat id once its lease runs out', async () => {
      const { groupId, join } = await groupWithChat('-4003');
      // By then, no Notification from an earlier test is under a lease, so the pull gets them too.
      const leasedAt = Date.now() + 4 * 60 * 60 * 1000;
      now = new Date(leasedAt).toISOString();
      await join();
      const [leased] = await pull(groupId);

      await migrateChat('-4003', '-1004003');
      const underLease = await pull(groupId);
      now = new Date(leasedAt + 5 * 60 * 1000).toISOString();
      const again = await pull(groupId);

      expect(leased).toMatchObject({ recipient: { external_chat_id: '-4003' } });
      expect(underLease).toEqual([]);
      expect(again).toMatchObject([
        { id: leased?.id, recipient: { group_id: groupId, external_chat_id: '-1004003' } },
      ]);
    });

    it('leaves an acked one with the old chat id', async () => {
      const { groupId, join } = await groupWithChat('-4004');
      await join();
      const [acked] = await pull(groupId);
      if (acked === undefined) throw new Error('The join wrote no Notification.');
      await callOperation(app, 'ackNotifications', {
        body: { acks: [{ id: acked.id, result: 'delivered' }] },
      });

      await migrateChat('-4004', '-1004004');

      // No operation returns an acked Notification, so this reads the row.
      const row = await app
        .get<Kysely<Database>>(DATABASE, { strict: false })
        .selectFrom('notifications')
        .select('recipient_external_id')
        .where('id', '=', acked.id)
        .executeTakeFirst();
      expect(row).toEqual({ recipient_external_id: '-4004' });
    });
  });

  it('GET /v1/me/accounts shows the Accounts that POST /v1/me/accounts made', async () => {
    const { actor } = await signedUpActor(app);

    for (const [name, openingBalance] of [
      ['Bank', 15000],
      ['Visa', -32000],
    ] as const) {
      const created = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:${name}`),
        body: { name, opening_balance: openingBalance },
      });
      expect(created.status).toBe(201);
    }
    const accounts = await callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    const id = expect.any(String) as string;
    const open = { is_untracked: false, closed_at: null };
    expect(accounts.body).toEqual([
      newUntrackedMoney,
      { id, name: 'Bank', balance: 15000, opening_balance: 15000, is_default: true, ...open },
      { id, name: 'Visa', balance: -32000, opening_balance: -32000, is_default: false, ...open },
    ]);
  });

  it('GET /v1/me/accounts shows the Default Account that PUT /v1/me/default-account chose', async () => {
    const { actor } = await signedUpActor(app);
    const add = async (name: string) => {
      const created = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:${name}`),
        body: { name },
      });
      return (created.body as { id: string }).id;
    };
    const bank = await add('Bank');
    const cash = await add('Cash');

    const chosen = await callOperation(app, 'setDefaultAccount', {
      headers: headersFor(actor, `tg:${actor}:default-account`),
      body: { account_id: cash },
    });
    const accounts = await callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    expect(chosen.status).toBe(200);
    expect(accounts.body).toMatchObject([
      { is_untracked: true, is_default: false },
      { id: bank, name: 'Bank', is_default: false },
      { id: cash, name: 'Cash', is_default: true },
    ]);
  });

  it('GET /v1/me/accounts shows the opening balance that PATCH /v1/me/accounts/{account_id} set', async () => {
    const { actor } = await signedUpActor(app);

    const cash = await callOperation(app, 'createAccount', {
      headers: headersFor(actor, `tg:${actor}:cash`),
      body: { name: 'Cash' },
    });
    const { id } = cash.body as { id: string };
    const updated = await callOperation(app, 'updateAccount', {
      params: { account_id: id },
      headers: headersFor(actor, `tg:${actor}:cash-at-4000`),
      body: { opening_balance: 4000 },
    });
    const accounts = await callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    expect(cash.body).toMatchObject({ balance: 0, opening_balance: 0 });
    expect(updated.status).toBe(200);
    expect(accounts.body).toEqual([
      newUntrackedMoney,
      {
        id,
        name: 'Cash',
        balance: 4000,
        opening_balance: 4000,
        is_default: true,
        is_untracked: false,
        closed_at: null,
      },
    ]);
  });

  it('GET /v1/me/accounts leaves out Cash while it is closed, and lists it again once it is reopened', async () => {
    const { actor } = await signedUpActor(app);
    for (const name of ['Bank', 'Cash']) {
      await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:${name}`),
        body: { name },
      });
    }
    const list = () => callOperation(app, 'listAccounts', { headers: headersFor(actor) });
    const before = await list();
    const [, , cash] = before.body as { id: string; name: string }[];
    const params = { account_id: cash?.id ?? '' };

    const closed = await callOperation(app, 'closeAccount', {
      params,
      headers: headersFor(actor, `tg:${actor}:close`),
    });
    const whileClosed = await list();
    const reopened = await callOperation(app, 'reopenAccount', {
      params,
      headers: headersFor(actor, `tg:${actor}:reopen`),
    });
    const afterwards = await list();

    expect(closed.status).toBe(200);
    expect(whileClosed.body).toMatchObject([{ name: 'Untracked' }, { name: 'Bank' }]);
    expect(reopened.status).toBe(200);
    expect(afterwards.body).toMatchObject([
      { name: 'Untracked' },
      { name: 'Bank' },
      { name: 'Cash', closed_at: null },
    ]);
    expect(afterwards.body).toEqual(before.body);
  });

  it('GET /v1/me/accounts and GET /v1/me/directory leave out Cash for good once DELETE /v1/me/accounts/{account_id} deleted it', async () => {
    const { actor } = await signedUpActor(app);
    const add = async (name: string, key: string) => {
      const created = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:${key}`),
        body: { name, opening_balance: 4000 },
      });
      return { status: created.status, id: (created.body as { id: string }).id };
    };
    const bank = await add('Bank', 'bank');
    const cash = await add('Cash', 'cash');
    const params = { account_id: cash.id };

    const deleted = await callOperation(app, 'deleteAccount', {
      params,
      headers: headersFor(actor, `tg:${actor}:delete`),
    });
    const accounts = await callOperation(app, 'listAccounts', {
      query: { include_closed: 'true' },
      headers: headersFor(actor),
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });
    const closed = await callOperation(app, 'closeAccount', {
      params,
      headers: headersFor(actor, `tg:${actor}:close`),
    });
    const newCash = await add('Cash', 'new-cash');

    expect(deleted.status).toBe(204);
    const left = [{ name: 'Untracked' }, { id: bank.id, name: 'Bank' }];
    expect(accounts.body).toMatchObject(left);
    expect(directory.body).toMatchObject({ accounts: left });
    expect(closed.status).toBe(404);
    expect(closed.body).toMatchObject({ code: 'not_found' });
    expect(newCash.status).toBe(201);
    expect(newCash.id).not.toBe(cash.id);
  });

  it('GET /v1/me/accounts counts the Income that POST /v1/transactions recorded, once with a retry', async () => {
    const { actor } = await signedUpActor(app);
    const bank = await callOperation(app, 'createAccount', {
      headers: headersFor(actor, `tg:${actor}:bank`),
      body: { name: 'Bank', opening_balance: 15000 },
    });
    // With no `happened_at`, so the Income is never older than the Account.
    const recordIncome = () =>
      callOperation(app, 'createTransaction', {
        headers: headersFor(actor, `tg:${actor}:income`),
        body: { kind: 'income', amount: 240000, account_id: (bank.body as { id: string }).id },
      });
    const listAccounts = () => callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    const recorded = await recordIncome();
    const afterFirst = await listAccounts();
    const retried = await recordIncome();
    const afterRetry = await listAccounts();

    expect(recorded.status).toBe(201);
    expect(afterFirst.body).toEqual([
      newUntrackedMoney,
      { ...(bank.body as object), balance: 255000, opening_balance: 15000 },
    ]);
    expect(retried.text).toBe(recorded.text);
    expect(retried.headers.etag).toBe(recorded.headers.etag);
    expect(afterRetry.text).toBe(afterFirst.text);
  });

  it('GET /v1/me/accounts counts the Transfer that POST /v1/transactions recorded, once with a retry', async () => {
    const { actor } = await signedUpActor(app);
    const add = async (name: string, openingBalance: number) => {
      const created = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:${name}`),
        body: { name, opening_balance: openingBalance },
      });
      return created.body as { id: string };
    };
    const bank = await add('Bank', 15000);
    const cash = await add('Cash', 0);
    // With no `happened_at`, so the Transfer is never older than the Accounts.
    const recordTransfer = () =>
      callOperation(app, 'createTransaction', {
        headers: headersFor(actor, `tg:${actor}:transfer`),
        body: {
          kind: 'transfer',
          amount: 4000,
          from_account_id: bank.id,
          to_account_id: cash.id,
        },
      });
    const listAccounts = () => callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    const recorded = await recordTransfer();
    const afterFirst = await listAccounts();
    const retried = await recordTransfer();
    const afterRetry = await listAccounts();

    expect(recorded.status).toBe(201);
    expect(afterFirst.body).toEqual([
      newUntrackedMoney,
      { ...bank, balance: 11000, opening_balance: 15000 },
      { ...cash, balance: 4000, opening_balance: 0 },
    ]);
    expect(retried.status).toBe(201);
    expect(retried.text).toBe(recorded.text);
    expect(retried.headers.etag).toBe(recorded.headers.etag);
    expect(afterRetry.text).toBe(afterFirst.text);
  });

  describe('GET /v1/me/accounts and an Expense that POST /v1/transactions recorded', () => {
    /**
     * Records an Expense of 450 in the actor's Personal Group, with these fields in place of the
     * usual ones. Calls with the same `happened_at` have the same key, so the second is a retry.
     */
    async function recordExpense(
      actor: string,
      fields: { amount?: number; happened_at?: string } = {},
    ) {
      const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });
      const { groups } = directory.body as {
        groups: { id: string; members: { id: string }[]; categories: { id: string }[] }[];
      };
      const [group] = groups;
      const me = group?.members[0]?.id;
      return callOperation(app, 'createTransaction', {
        headers: headersFor(actor, `tg:${actor}:expense:${fields.happened_at ?? 'now'}`),
        // With no `happened_at` of its own, so the Expense is never older than the Account.
        body: {
          kind: 'expense',
          amount: 450,
          group_id: group?.id,
          category_id: group?.categories[0]?.id,
          payer_member_id: me,
          split: { kind: 'equal', member_ids: [me] },
          ...fields,
        },
      });
    }
    const listAccounts = (actor: string) =>
      callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    it('take it from the Default Account, once with a retry', async () => {
      const { actor } = await signedUpActor(app);
      const cash = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:cash`),
        body: { name: 'Cash', opening_balance: 1000 },
      });

      const recorded = await recordExpense(actor);
      const afterFirst = await listAccounts(actor);
      const retried = await recordExpense(actor);
      const afterRetry = await listAccounts(actor);

      expect(recorded.status).toBe(201);
      expect(afterFirst.body).toEqual([
        newUntrackedMoney,
        { ...(cash.body as object), is_default: true, balance: 550, opening_balance: 1000 },
      ]);
      expect(retried.status).toBe(201);
      expect(retried.text).toBe(recorded.text);
      expect(retried.headers.etag).toBe(recorded.headers.etag);
      expect(afterRetry.text).toBe(afterFirst.text);
    });

    it('take it from Bank only when it happened after Bank opened', async () => {
      now = '2026-11-20T10:00:00+01:00';
      const { actor } = await signedUpActor(app);
      now = '2026-11-20T15:00:00+01:00';
      const bank = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:bank`),
        body: { name: 'Bank', opening_balance: 15000 },
      });
      now = '2026-11-22T09:00:00+01:00';

      const before = await recordExpense(actor, {
        amount: 1200,
        happened_at: '2026-11-18T12:00:00+01:00',
      });
      const afterBefore = await listAccounts(actor);
      const after = await recordExpense(actor, {
        amount: 1200,
        happened_at: '2026-11-21T12:00:00+01:00',
      });
      const afterBoth = await listAccounts(actor);

      expect(bank.status).toBe(201);
      expect(before.status).toBe(201);
      expect(before.body).toMatchObject({ amount: 1200, my_account: { name: 'Bank' } });
      expect(afterBefore.body).toEqual([
        newUntrackedMoney,
        { ...(bank.body as object), balance: 15000, opening_balance: 15000 },
      ]);
      expect(after.status).toBe(201);
      expect(after.body).toMatchObject({ amount: 1200, my_account: { name: 'Bank' } });
      expect(afterBoth.body).toEqual([
        newUntrackedMoney,
        { ...(bank.body as object), balance: 13800, opening_balance: 15000 },
      ]);
    });

    it('take it from Untracked money when the User has no Account', async () => {
      const { actor } = await signedUpActor(app);

      const recorded = await recordExpense(actor);
      const accounts = await listAccounts(actor);

      expect(recorded.status).toBe(201);
      expect(accounts.body).toEqual([{ ...newUntrackedMoney, balance: -450 }]);
    });

    it("take it from the Payer's Untracked money when another Member recorded it", async () => {
      const { ana, ben, groupId, anaId, benId } = await groupOfAnaAndBen('Flat 3B');
      const bank = await callOperation(app, 'createAccount', {
        headers: headersFor(ben, `tg:${ben}:bank`),
        body: { name: 'Bank', opening_balance: 15000 },
      });
      const directory = await callOperation(app, 'getDirectory', { headers: headersFor(ana) });
      const { groups } = directory.body as {
        groups: { id: string; categories: { id: string }[] }[];
      };
      const group = groups.find(({ id }) => id === groupId);

      const recorded = await callOperation(app, 'createTransaction', {
        headers: headersFor(ana, `tg:${ana}:ben-paid`),
        body: {
          kind: 'expense',
          amount: 3690,
          group_id: groupId,
          category_id: group?.categories[0]?.id,
          payer_member_id: benId,
          split: { kind: 'equal', member_ids: [anaId, benId] },
        },
      });
      const [anas, bens] = [await listAccounts(ana), await listAccounts(ben)];

      expect(recorded.status).toBe(201);
      expect(recorded.body).toMatchObject({ payer: { id: benId }, my_account: null });
      expect(bens.body).toEqual([
        { ...newUntrackedMoney, balance: -3690 },
        { ...(bank.body as object), is_default: true, balance: 15000 },
      ]);
      expect(anas.body).toEqual([newUntrackedMoney]);
    });
  });

  it('GET /v1/groups/{group_id}/balances and GET /v1/me/balances show both Members a Loan and a Settlement as PUT /v1/transactions/{transaction_id} edited them', async () => {
    const { ana, ben, groupId, anaId, benId } = await groupOfAnaAndBen('Flat 3B');
    const bank = await callOperation(app, 'createAccount', {
      headers: headersFor(ben, `tg:${ben}:bank`),
      body: { name: 'Bank', opening_balance: 15000 },
    });
    const { id: bankId } = bank.body as { id: string };
    const record = async (kind: string, body: object) => {
      const recorded = await callOperation(app, 'createTransaction', {
        headers: headersFor(ana, `tg:${ana}:${kind}`),
        body: { kind, group_id: groupId, ...body },
      });
      expect(recorded.status).toBe(201);
      return (recorded.body as { id: string }).id;
    };
    /** Edits revision 1. */
    const edit = async (actor: string, id: string, kind: string, body: object) => {
      const edited = await callOperation(app, 'replaceTransaction', {
        params: { transaction_id: id },
        headers: { ...headersFor(actor, `tg:${actor}:edit-${kind}`), 'If-Match': '"1"' },
        body: { kind, group_id: groupId, ...body },
      });
      expect(edited.status).toBe(200);
    };
    /** The lines that both read, which are the same, without the Group. */
    const linesForBoth = async () => {
      const [anas, bens] = await Promise.all(
        [ana, ben].map(async (actor) => {
          const headers = headersFor(actor);
          const params = { group_id: groupId };
          const inGroup = await callOperation(app, 'getGroupBalances', { params, headers });
          const own = await callOperation(app, 'getMyBalances', { headers });
          const { lines } = inGroup.body as { lines: object[] };
          const group = { id: groupId, name: 'Flat 3B' };
          expect(own.body).toEqual({ lines: lines.map((line) => ({ ...line, group })) });
          return lines;
        }),
      );
      expect(bens).toEqual(anas);
      return anas;
    };
    const [one, other] = [
      { id: anaId, name: 'Ana' },
      { id: benId, name: 'Ben' },
    ];
    const lent = { lender_member_id: anaId, borrower_member_id: benId };
    const paidBack = { payer_member_id: benId, payee_member_id: anaId, amount: 2000 };
    const loan = await record('loan', { ...lent, amount: 5000 });
    // Against the wrong balance.
    const settlement = await record('settlement', { ...paidBack, balance: 'shared' });
    expect(await linesForBoth()).toEqual([
      { kind: 'shared', debtor: one, creditor: other, amount: 2000 },
      { kind: 'loan', debtor: other, creditor: one, amount: 5000 },
    ]);

    await edit(ben, loan, 'loan', { ...lent, amount: 6000, account_id: bankId });
    await edit(ana, settlement, 'settlement', { ...paidBack, balance: 'loan' });

    expect(await linesForBoth()).toEqual([
      { kind: 'loan', debtor: other, creditor: one, amount: 4000 },
    ]);
    const accounts = await callOperation(app, 'listAccounts', { headers: headersFor(ben) });
    // He borrowed 6000 on Bank. Ana recorded what he paid back, so that is still on Untracked money.
    expect(accounts.body).toEqual([
      { ...newUntrackedMoney, balance: -2000 },
      { ...(bank.body as object), is_default: true, balance: 21000 },
    ]);
  });

  describe('PUT /v1/transactions/{transaction_id} with an Expense', () => {
    const listAccounts = (actor: string) =>
      callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    async function addAccount(actor: string, name: string, openingBalance: number) {
      const added = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:${name}`),
        body: { name, opening_balance: openingBalance },
      });
      expect(added.status).toBe(201);
      return added.body as { id: string };
    }

    /** Edits revision 1. */
    async function edit(actor: string, transactionId: string, body: object) {
      const edited = await callOperation(app, 'replaceTransaction', {
        params: { transaction_id: transactionId },
        headers: { ...headersFor(actor, `tg:${actor}:edit`), 'If-Match': '"1"' },
        body,
      });
      expect(edited.status).toBe(200);
      return edited.body as unknown;
    }

    /**
     * Ana and Ben in a Group, and Ana records there an Expense of 3000 for the two of them. The
     * Payer has a Bank with this balance before that, or no Account.
     */
    async function flat(payer: 'ana' | 'ben', openingBalance?: number) {
      const { ana, ben, groupId, anaId, benId } = await groupOfAnaAndBen('Flat 3B');
      const bank =
        openingBalance === undefined
          ? undefined
          : await addAccount(payer === 'ana' ? ana : ben, 'Bank', openingBalance);
      const directory = await callOperation(app, 'getDirectory', { headers: headersFor(ana) });
      const { groups } = directory.body as {
        groups: { id: string; categories: { id: string }[] }[];
      };
      const body = {
        kind: 'expense',
        amount: 3000,
        group_id: groupId,
        category_id: groups.find(({ id }) => id === groupId)?.categories[0]?.id,
        payer_member_id: payer === 'ana' ? anaId : benId,
        split: { kind: 'equal', member_ids: [anaId, benId] },
      };
      const recorded = await callOperation(app, 'createTransaction', {
        headers: headersFor(ana, `tg:${ana}:expense`),
        body,
      });
      expect(recorded.status).toBe(201);
      const { id } = recorded.body as { id: string };
      return { ana, ben, groupId, anaId, benId, bank, body, id };
    }

    it('changes the balances that both Members read, and the Account of Ana', async () => {
      const { ana, ben, groupId, anaId, benId, bank, body, id } = await flat('ana', 15000);

      await edit(ben, id, { ...body, amount: 5000 });

      const line = {
        kind: 'shared',
        debtor: { id: benId, name: 'Ben' },
        creditor: { id: anaId, name: 'Ana' },
        amount: 2500,
      };
      for (const actor of [ana, ben]) {
        const inGroup = await callOperation(app, 'getGroupBalances', {
          params: { group_id: groupId },
          headers: headersFor(actor),
        });
        const own = await callOperation(app, 'getMyBalances', { headers: headersFor(actor) });

        expect(inGroup.body).toEqual({ lines: [line] });
        expect(own.body).toEqual({ lines: [{ ...line, group: { id: groupId, name: 'Flat 3B' } }] });
      }
      expect((await listAccounts(ana)).body).toEqual([
        newUntrackedMoney,
        { ...bank, is_default: true, balance: 10000 },
      ]);
    });

    it('moves a payment out of Untracked money to an Account added later, whose balance stays', async () => {
      now = '2026-11-20T10:00:00+01:00';
      const { ana, body, id } = await flat('ana');
      expect((await listAccounts(ana)).body).toEqual([{ ...newUntrackedMoney, balance: -3000 }]);
      now = '2026-11-21T10:00:00+01:00';
      const bank = await addAccount(ana, 'Bank', 15000);

      const edited = await edit(ana, id, { ...body, account_id: bank.id });

      expect(edited).toMatchObject({ my_account: { id: bank.id } });
      expect((await listAccounts(ana)).body).toEqual([
        newUntrackedMoney,
        { ...bank, is_default: true, balance: 15000 },
      ]);
    });

    it('takes what the Notification to Ben names, once he picks his Account', async () => {
      const { ana, ben, benId, id, bank } = await flat('ben', 10000);
      const pulled = await callOperation(app, 'leaseNotifications');
      const notification = (
        pulled.body as { type: string; data: { transaction?: Expense } }[]
      ).find(({ data }) => data.transaction?.id === id);
      expect(notification).toMatchObject({ type: 'untracked_money_added' });
      const told = notification?.data.transaction;
      if (told === undefined) throw new Error('The Notification has no Transaction.');

      // As a Channel does: every field as it was told, but `happened_at`, and his Account.
      const edited = await callOperation(app, 'replaceTransaction', {
        params: { transaction_id: told.id },
        headers: {
          ...headersFor(ben, `tg:${ben}:pick`),
          'If-Match': `"${String(told.revision)}"`,
        },
        body: {
          kind: told.kind,
          amount: told.amount,
          group_id: told.group.id,
          category_id: told.category.id,
          payer_member_id: told.payer.id,
          split: told.split,
          merchant: told.merchant,
          note: told.note,
          account_id: bank?.id,
        },
      });

      expect(edited.status).toBe(200);
      expect(edited.body).toEqual({
        ...(told as object),
        revision: 2,
        payer: { id: benId, name: 'Ben' },
        my_account: { id: bank?.id, name: 'Bank', is_untracked: false, is_closed: false },
      });
      expect((await listAccounts(ben)).body).toMatchObject([
        { is_untracked: true, balance: 0 },
        { id: bank?.id, balance: 7000 },
      ]);
      const seenByAna = await callOperation(app, 'getTransaction', {
        params: { transaction_id: id },
        headers: headersFor(ana),
      });
      expect(seenByAna.body).toMatchObject({ revision: 2, my_account: null });
    });

    it('takes a Closed Account away from zero when Ben edits what Ana paid from it', async () => {
      const { ana, ben, bank, body, id } = await flat('ana', 3000);
      // The Default Account can't be closed.
      const cash = await addAccount(ana, 'Cash', 0);
      await callOperation(app, 'setDefaultAccount', {
        headers: headersFor(ana, `tg:${ana}:default`),
        body: { account_id: cash.id },
      });
      const closed = await callOperation(app, 'closeAccount', {
        params: { account_id: bank?.id ?? '' },
        headers: headersFor(ana, `tg:${ana}:close`),
      });
      expect(closed.status).toBe(200);

      await edit(ben, id, { ...body, amount: 3200 });

      const accounts = await callOperation(app, 'listAccounts', {
        query: { include_closed: 'true' },
        headers: headersFor(ana),
      });
      expect(accounts.body).toMatchObject([
        { is_untracked: true, balance: 0 },
        { id: bank?.id, balance: -200, closed_at: expect.any(String) as string },
        { id: cash.id, balance: 0 },
      ]);
    });
  });

  it('Ana deletes the Expense and the Loan she shares with Ben, and every balance both of them read is back', async () => {
    const { ana, ben, groupId, anaId, benId } = await groupOfAnaAndBen('Flat 3B');
    await callOperation(app, 'createAccount', {
      headers: headersFor(ana, `tg:${ana}:bank`),
      body: { name: 'Bank', opening_balance: 15000 },
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(ana) });
    const { groups } = directory.body as {
      groups: { id: string; categories: { id: string }[] }[];
    };
    const loan = {
      kind: 'loan',
      group_id: groupId,
      amount: 1000,
      lender_member_id: anaId,
      borrower_member_id: benId,
    };
    const expense = {
      kind: 'expense',
      amount: 3690,
      group_id: groupId,
      category_id: groups.find(({ id }) => id === groupId)?.categories[0]?.id,
      payer_member_id: anaId,
      split: { kind: 'equal', member_ids: [anaId, benId] },
    };
    const record = async (body: object, key: string) => {
      const recorded = await callOperation(app, 'createTransaction', {
        headers: headersFor(ana, `tg:${ana}:${key}`),
        body,
      });
      expect(recorded.status).toBe(201);
      return (recorded.body as { id: string }).id;
    };
    /** Everything that a balance shows in, as each of the two reads it. */
    const balances = async () => {
      const read = [];
      for (const actor of [ana, ben]) {
        const headers = headersFor(actor);
        const ofGroup = { params: { group_id: groupId }, headers };
        read.push(
          (await callOperation(app, 'listAccounts', { headers })).body as unknown,
          (await callOperation(app, 'getGroupBalances', ofGroup)).body as unknown,
          (await callOperation(app, 'getMyBalances', { headers })).body as unknown,
        );
      }
      return read;
    };
    // This one stays, so the balances aren't zero before.
    await record({ ...loan, amount: 200 }, 'first-loan');
    const before = await balances();

    const ids = [await record(expense, 'expense'), await record(loan, 'loan')];
    const recorded = await balances();
    for (const id of ids) {
      const deleted = await callOperation(app, 'deleteTransaction', {
        params: { transaction_id: id },
        headers: { ...headersFor(ana, `tg:${ana}:delete:${id}`), 'If-Match': '"1"' },
      });
      expect(deleted.status).toBe(204);
    }

    expect(await balances()).toEqual(before);
    for (const [index, read] of recorded.entries()) expect(read).not.toEqual(before[index]);
  });
});

/** What a Channel reads from an Expense in a Notification. */
interface Expense {
  id: string;
  kind: string;
  revision: number;
  amount: number;
  group: { id: string };
  category: { id: string };
  payer: { id: string };
  split: object;
  merchant: string | null;
  note: string | null;
}
