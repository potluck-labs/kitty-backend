import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('GET /v1/chats/{chat_id}', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres) });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  function getChat(actor: string, chatId: string) {
    return callOperation(app, 'getChat', {
      params: { chat_id: chatId },
      headers: headersFor(actor),
    });
  }

  it('returns the Group of the chat with 200, also to a User who is not a Member', async () => {
    const { actor: ana, userId } = await signedUpActor(app);
    const { actor: ben } = await signedUpActor(app);
    const flat = await app.get(CreateGroup, { strict: false }).execute({
      userId,
      channel: 'telegram',
      chat: { chatId: '-1001', title: 'Flat 3B' },
    });

    for (const actor of [ana, ben]) {
      const response = await getChat(actor, '-1001');

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        chat_id: '-1001',
        group: { id: flat.id, name: 'Flat 3B' },
      });
    }
  });

  it('refuses a chat with no link with 404 chat_not_linked', async () => {
    const { actor } = await signedUpActor(app);

    // Postgres can't store the second one, so no link has it.
    for (const chatId of ['-1002', '-1002\u0000']) {
      const response = await getChat(actor, chatId);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'chat_not_linked' });
    }
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const response = await getChat(newActor(), '-1001');

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () => getChat(actor, '-1001'));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
