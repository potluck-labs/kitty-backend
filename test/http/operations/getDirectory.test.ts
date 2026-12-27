import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('GET /v1/me/directory', () => {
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

  it('returns what a new User can name with 200', async () => {
    const { actor, userId, personalGroup } = await signedUpActor(app);

    const response = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(response.status).toBe(200);
    const id = expect.any(String) as string;
    expect(response.body).toEqual({
      user_id: userId,
      time_zone: 'Europe/Berlin',
      groups: [
        {
          id: personalGroup.id,
          name: 'Personal',
          is_personal: true,
          has_chat: false,
          members: [
            { id, name: 'Ana', username: `user${actor}`, is_me: true, is_placeholder: false },
          ],
          categories: [
            { id, name: 'Groceries' },
            { id, name: 'Eating out' },
            { id, name: 'Household' },
            { id, name: 'Rent' },
            { id, name: 'Utilities' },
            { id, name: 'Transport' },
            { id, name: 'Travel' },
            { id, name: 'Entertainment' },
            { id, name: 'Shopping' },
            { id, name: 'Gifts' },
            { id, name: 'Other' },
          ],
        },
      ],
      accounts: [
        { id, name: 'Untracked', is_default: false, is_untracked: true, is_closed: false },
      ],
    });
  });

  it('says which Groups have a chat', async () => {
    const { actor, userId } = await signedUpActor(app);
    const createGroup = app.get(CreateGroup, { strict: false });
    const chat = { chatId: '-1001', title: 'Flat 3B' };
    await createGroup.execute({ userId, channel: 'telegram', chat });
    await createGroup.execute({ userId, channel: 'telegram', name: 'Lisbon trip' });

    const response = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      groups: [
        { name: 'Personal', has_chat: false },
        { name: 'Flat 3B', has_chat: true },
        { name: 'Lisbon trip', has_chat: false },
      ],
    });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const actor = newActor();

    const response = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () =>
      callOperation(app, 'getDirectory', { headers: headersFor(actor) }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
