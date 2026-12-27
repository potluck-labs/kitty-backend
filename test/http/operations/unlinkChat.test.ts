import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetChat } from '../../../src/groups/application/get-chat.js';
import { GetInviteCode } from '../../../src/groups/application/get-invite-code.js';
import { JoinGroup } from '../../../src/groups/application/join-group.js';
import { ChatNotLinked } from '../../../src/shared/refusals.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('DELETE /v1/chats/{chat_id}', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;
  let nextChat = 1001;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres) });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Sends the actor's request, with an `Idempotency-Key` of its own unless one is given. */
  function unlinkAs(actor: string, chatId: string, idempotencyKey = `tg:${actor}:${nextKey++}`) {
    return callOperation(app, 'unlinkChat', {
      params: { chat_id: chatId },
      headers: headersFor(actor, idempotencyKey),
    });
  }

  /** The Channel call form, with no `Kitty-Actor`, and with any other headers that are given. */
  function unlinkAsChannel(chatId: string, headers: Record<string, string> = {}) {
    return callOperation(app, 'unlinkChat', {
      params: { chat_id: chatId },
      headers: {
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Idempotency-Key': `tg:unlink:${nextKey++}`,
        ...headers,
      },
    });
  }

  /** A Group that a new User, its Group owner, made from a chat of its own. */
  async function groupWithChat() {
    const { actor, userId } = await signedUpActor(app);
    const chatId = `-${nextChat++}`;
    const { id: groupId } = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', chat: { chatId, title: 'Flat 3B' } });
    return { actor, userId, groupId, chatId };
  }

  /** What `getChat` reads, because a file here may call only its own operation. */
  function linkOf(chatId: string) {
    return app.get(GetChat, { strict: false }).execute({ channel: 'telegram', chatId });
  }

  it('removes the link with 204 for a Member who is not the Group owner', async () => {
    const { userId, groupId, chatId } = await groupWithChat();
    const ben = await signedUpActor(app);
    const inviteCode = await app.get(GetInviteCode, { strict: false }).execute({ userId, groupId });
    await app.get(JoinGroup, { strict: false }).execute({
      userId: ben.userId,
      channel: 'telegram',
      inviteCode,
      firstName: 'Ben',
      lastInitial: null,
    });

    const response = await unlinkAs(ben.actor, chatId);

    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    await expect(linkOf(chatId)).rejects.toThrow(ChatNotLinked);
  });

  it('removes the link with 204 for a Channel call, whatever notice is in force', async () => {
    const { chatId } = await groupWithChat();

    const response = await withNoticeVersion2(app, () => unlinkAsChannel(chatId));

    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    await expect(linkOf(chatId)).rejects.toThrow(ChatNotLinked);
  });

  it('replays the 204 to a retry with the same key, in both forms', async () => {
    const [first, second] = [await groupWithChat(), await groupWithChat()];
    const asMember = () => unlinkAs(first.actor, first.chatId, 'tg:unlink:member-retry');
    const asChannel = () =>
      unlinkAsChannel(second.chatId, { 'Idempotency-Key': 'tg:unlink:channel-retry' });

    // The link is gone after the first one, so running it again would be a 404.
    for (const unlink of [asMember, asMember, asChannel, asChannel]) {
      expect((await unlink()).status).toBe(204);
    }
  });

  it('refuses the key of one form in the other with 422 idempotency_key_reused', async () => {
    const { actor, chatId } = await groupWithChat();
    await unlinkAs(actor, chatId, 'tg:unlink:reused');

    const response = await unlinkAsChannel(chatId, { 'Idempotency-Key': 'tg:unlink:reused' });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ status: 422, code: 'idempotency_key_reused' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const response = await callOperation(app, 'unlinkChat', {
      params: { chat_id: '-1001' },
      headers: { 'Idempotency-Key': 'tg:unlink:no-api-key' },
    });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });

  it('refuses a User who is not a Member with 403 not_permitted, and keeps the link', async () => {
    const { groupId, chatId } = await groupWithChat();
    const { actor: eve } = await signedUpActor(app);

    const response = await unlinkAs(eve, chatId);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'not_permitted' });
    expect(await linkOf(chatId)).toMatchObject({ id: groupId });
  });

  it('refuses a chat with no link with 404 chat_not_linked, in both forms', async () => {
    const { actor, chatId: unlinked } = await groupWithChat();
    await unlinkAsChannel(unlinked);

    // Postgres can't store the last one, so no link has it.
    for (const chatId of [unlinked, '-3005', '-10\u000005']) {
      for (const response of [await unlinkAs(actor, chatId), await unlinkAsChannel(chatId)]) {
        expect(response.status).toBe(404);
        expect(response.body).toMatchObject({ status: 404, code: 'chat_not_linked' });
      }
    }
  });

  it('refuses an empty Kitty-Actor with 400, and never takes it for a Channel call', async () => {
    const { groupId, chatId } = await groupWithChat();

    const response = await unlinkAsChannel(chatId, { 'Kitty-Actor': '' });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    expect(await linkOf(chatId)).toMatchObject({ id: groupId });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { groupId, chatId } = await groupWithChat();

    const response = await unlinkAs(newActor(), chatId);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
    expect(await linkOf(chatId)).toMatchObject({ id: groupId });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, groupId, chatId } = await groupWithChat();

    const response = await withNoticeVersion2(app, () => unlinkAs(actor, chatId));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
    expect(await linkOf(chatId)).toMatchObject({ id: groupId });
  });
});
