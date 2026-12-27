import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GroupsFrontDesk } from '../../../src/groups/application/front-desk.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('POST /v1/groups', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres) });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Sends the actor's request with an `Idempotency-Key` of its own. */
  function createGroup(actor: string, body: object) {
    return callOperation(app, 'createGroup', {
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
      body,
    });
  }

  it('makes a Group with 201, with the sender as its Group owner and only Member', async () => {
    const { actor } = await signedUpActor(app);

    const response = await createGroup(actor, { name: 'Lisbon trip' });

    expect(response.status).toBe(201);
    const { members } = response.body as { members: { id: string }[] };
    const id = expect.any(String) as string;
    expect(response.body).toEqual({
      id,
      name: 'Lisbon trip',
      is_personal: false,
      owner_member_id: members[0]?.id,
      members: [{ id, name: 'Ana', is_placeholder: false }],
      chat: null,
      name_from_fallback: false,
    });
  });

  it.each([
    ['🏠🏠', 'name_invalid'],
    ['Personal', 'name_reserved'],
  ])('refuses the name %j with 422 %s', async (name, code) => {
    const { actor } = await signedUpActor(app);

    const response = await createGroup(actor, { name });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'name', code }],
    });
  });

  it('refuses the 51st Group with 409 limit_reached', async () => {
    const { actor, userId } = await signedUpActor(app);
    const useCase = app.get(CreateGroup, { strict: false });
    // The Personal Group is the first of the 50.
    for (let number = 2; number <= 50; number++) {
      await useCase.execute({ userId, channel: 'telegram', name: `Group ${number}` });
    }

    const response = await createGroup(actor, { name: 'One more' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      status: 409,
      code: 'limit_reached',
      limit: 'user_groups',
    });
  });

  it('refuses a body with neither form, or both, with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);
    const chat = { chat_id: '-1001', title: 'Flat 3B' };

    for (const body of [{}, { name: 'Flat 3B', chat }]) {
      const response = await createGroup(actor, body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });

  it('makes a Group from a chat with 201, named after its title, and shows the chat', async () => {
    const { actor } = await signedUpActor(app);
    const chat = { chat_id: '-1001', title: 'Flat 3B' };

    const response = await createGroup(actor, { chat });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      name: 'Flat 3B',
      is_personal: false,
      members: [{ name: 'Ana', is_placeholder: false }],
      chat,
      name_from_fallback: false,
    });
  });

  it('says that it named the Group "Group chat" when the title gives no name', async () => {
    const { actor } = await signedUpActor(app);
    const chat = { chat_id: '-1002', title: 'Personal' };

    const response = await createGroup(actor, { chat });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ name: 'Group chat', chat, name_from_fallback: true });
  });

  it('refuses a chat that has a link with 409 chat_already_linked, and makes no Group', async () => {
    const { actor: ben } = await signedUpActor(app);
    const { actor: ana, userId } = await signedUpActor(app);
    await createGroup(ben, { chat: { chat_id: '-1003', title: 'Flat 3B' } });

    const response = await createGroup(ana, { chat: { chat_id: '-1003', title: 'Trip' } });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'chat_already_linked' });
    const groups = await app.get(GroupsFrontDesk, { strict: false }).currentGroupsOf(userId);
    expect(groups).toMatchObject([{ name: 'Personal' }]);
  });

  it('refuses a title that cannot be stored with 422 name_invalid', async () => {
    const { actor } = await signedUpActor(app);

    for (const title of ['Trip\u0000', 'Trip\ud800']) {
      const response = await createGroup(actor, { chat: { chat_id: '-1004', title } });

      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({
        status: 422,
        code: 'validation_failed',
        errors: [{ field: 'title', code: 'name_invalid' }],
      });
    }
  });

  it('refuses a chat id that cannot be stored with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    for (const chatId of ['-1005\u0000', '-1005\ud800']) {
      const response = await createGroup(actor, { chat: { chat_id: chatId, title: 'Trip' } });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const response = await createGroup(newActor(), { name: 'Lisbon trip' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () =>
      createGroup(actor, { name: 'Lisbon trip' }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
