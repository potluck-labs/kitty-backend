import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetChat } from '../../../src/groups/application/get-chat.js';
import { signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('PUT /v1/chats/{chat_id}', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres) });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** A Channel call, with no `Kitty-Actor`, and with an `Idempotency-Key` of its own by default. */
  function migrateChat(chatId: string, body: object, idempotencyKey = `tg:migrate:${nextKey++}`) {
    return callOperation(app, 'migrateChat', {
      params: { chat_id: chatId },
      headers: {
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Idempotency-Key': idempotencyKey,
      },
      body,
    });
  }

  /** The id of a Group that a new User made from this chat. */
  async function groupWithChat(chatId: string) {
    const { userId } = await signedUpActor(app);
    const { id } = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', chat: { chatId, title: 'Flat 3B' } });
    return id;
  }

  it('moves the link with 200, the new chat id, and the same Group', async () => {
    const id = await groupWithChat('-1001');

    const response = await migrateChat('-1001', { new_chat_id: '-1001234567890' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ chat_id: '-1001234567890', group: { id, name: 'Flat 3B' } });
  });

  it('answers 200 when the new id is the old one', async () => {
    const id = await groupWithChat('-1002');

    const response = await migrateChat('-1002', { new_chat_id: '-1002' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ chat_id: '-1002', group: { id, name: 'Flat 3B' } });
  });

  it('replays the first response to a retry with the same key', async () => {
    await groupWithChat('-1003');

    const first = await migrateChat('-1003', { new_chat_id: '-2003' }, 'tg:migrate:retry');
    const retry = await migrateChat('-1003', { new_chat_id: '-2003' }, 'tg:migrate:retry');

    expect(first.status).toBe(200);
    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(first.body);
  });

  it('refuses the same key with another request with 422 idempotency_key_reused', async () => {
    await groupWithChat('-1004');
    await migrateChat('-1004', { new_chat_id: '-2004' }, 'tg:migrate:reused');

    const response = await migrateChat('-1004', { new_chat_id: '-3004' }, 'tg:migrate:reused');

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ status: 422, code: 'idempotency_key_reused' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const response = await callOperation(app, 'migrateChat', {
      params: { chat_id: '-1001' },
      headers: { 'Idempotency-Key': 'tg:migrate:no-api-key' },
      body: { new_chat_id: '-2001' },
    });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });

  it('refuses a chat with no link with 404 chat_not_linked, also one that has moved', async () => {
    await groupWithChat('-1005');
    await migrateChat('-1005', { new_chat_id: '-2005' });

    // Postgres can't store the last one, so no link has it.
    for (const chatId of ['-3005', '-1005', '-10\u000005']) {
      const response = await migrateChat(chatId, { new_chat_id: '-2005' });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'chat_not_linked' });
    }
  });

  it('answers a logged 500 when the new chat id has a link already, and moves nothing', async () => {
    // Long, so that no log line has one of these by chance.
    const [chatId, takenChatId] = ['-1007319024586', '-1006481937254'];
    const flat = await groupWithChat(chatId);
    const trip = await groupWithChat(takenChatId);
    const lines: string[] = [];
    // The logger writes errors to stderr, and everything else to stdout.
    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, 'write').mockImplementation((chunk: string | Uint8Array) => {
        lines.push(String(chunk));
        return true;
      });
    }

    // Not through `callOperation`: the contract has no 500 for this operation.
    const response = await request(app.getHttpServer())
      .put(`/v1/chats/${chatId}`)
      .set({
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Idempotency-Key': 'tg:migrate:taken',
      })
      .send({ new_chat_id: takenChatId });

    expect(response.status).toBe(500);
    expect(response.headers['content-type']).toMatch(/^application\/problem\+json/);
    expect(response.body).toMatchObject({ status: 500, code: 'internal_error' });
    const log = lines.join('');
    expect(log).toContain('An unexpected error');
    // The database's error quotes the new id, and the Log rule keeps both out.
    for (const id of [chatId, takenChatId]) {
      expect(response.text).not.toContain(id);
      expect(log).not.toContain(id);
    }
    // What `getChat` reads, because a file here may call only its own operation.
    const getChat = app.get(GetChat, { strict: false });
    expect(await getChat.execute({ channel: 'telegram', chatId })).toMatchObject({ id: flat });
    expect(await getChat.execute({ channel: 'telegram', chatId: takenChatId })).toMatchObject({
      id: trip,
    });
  });

  it('refuses a body that breaks the contract with 400 invalid_request', async () => {
    await groupWithChat('-1006');

    for (const body of [
      {},
      { new_chat_id: '' },
      { new_chat_id: -2006 },
      { new_chat_id: '-2006', title: 'The flat' },
      // Postgres can't store this.
      { new_chat_id: '-2006\u0000' },
    ]) {
      const response = await migrateChat('-1006', body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });
});
