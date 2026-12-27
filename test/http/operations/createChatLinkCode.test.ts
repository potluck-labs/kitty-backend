import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('POST /v1/groups/{group_id}/chat-link-codes', () => {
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

  /** Sends the actor's request, with an `Idempotency-Key` of its own unless one is given. */
  function createChatLinkCode(
    actor: string,
    groupId: string,
    idempotencyKey = `tg:${actor}:${nextKey++}`,
  ) {
    return callOperation(app, 'createChatLinkCode', {
      params: { group_id: groupId },
      headers: headersFor(actor, idempotencyKey),
    });
  }

  /** A new User and the Group they made. */
  async function groupMaker(
    from: { name: string } | { chat: { chatId: string; title: string } } = { name: 'Flat 3B' },
  ) {
    const { actor, userId } = await signedUpActor(app);
    const { id: groupId } = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', ...from });
    return { actor, groupId };
  }

  it('returns a code that expires in 1 hour, with 201', async () => {
    const { actor, groupId } = await groupMaker();
    const before = Date.now();

    const response = await createChatLinkCode(actor, groupId);

    const after = Date.now();
    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      code: expect.stringMatching(/^[A-Za-z0-9_-]{22,32}$/) as string,
      expires_at: expect.any(String) as string,
    });
    const { expires_at: expiresAt } = response.body as { expires_at: string };
    expect(Date.parse(expiresAt)).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(Date.parse(expiresAt)).toBeLessThanOrEqual(after + 3_600_000);
  });

  it('returns another code for another request, and the same one for a repeated request', async () => {
    const { actor, groupId } = await groupMaker();

    const first = await createChatLinkCode(actor, groupId, `tg:${actor}:first`);
    const repeated = await createChatLinkCode(actor, groupId, `tg:${actor}:first`);
    const second = await createChatLinkCode(actor, groupId, `tg:${actor}:second`);

    expect(repeated.body).toEqual(first.body);
    const codeOf = ({ body }: { body: unknown }) => (body as { code: string }).code;
    expect(codeOf(second)).not.toBe(codeOf(first));
  });

  it('refuses the same key for a different Group with 422 idempotency_key_reused', async () => {
    const { actor, groupId } = await groupMaker();
    const { groupId: otherGroupId } = await groupMaker();
    await createChatLinkCode(actor, groupId, `tg:${actor}:link-code`);

    const reused = await createChatLinkCode(actor, otherGroupId, `tg:${actor}:link-code`);

    expect(reused.status).toBe(422);
    expect(reused.body).toMatchObject({ status: 422, code: 'idempotency_key_reused' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const { actor, groupId } = await groupMaker();
    const headers = { 'Kitty-Actor': actor, 'Idempotency-Key': `tg:${actor}:no-api-key` };

    const response = await callOperation(app, 'createChatLinkCode', {
      params: { group_id: groupId },
      headers,
    });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });

  it('refuses a Personal Group with 409 personal_group_restricted', async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const response = await createChatLinkCode(actor, personalGroup.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'personal_group_restricted' });
  });

  it('refuses a Group that has a chat with 409 group_already_linked', async () => {
    const { actor, groupId } = await groupMaker({ chat: { chatId: '-1001', title: 'Flat 3B' } });

    const response = await createChatLinkCode(actor, groupId);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'group_already_linked' });
  });

  it('refuses a User who is not a Member, and an unknown id, with 404 not_found', async () => {
    const { groupId } = await groupMaker();
    const { actor: other } = await signedUpActor(app);

    for (const id of [groupId, '01930000-0000-7000-8000-000000000000']) {
      const response = await createChatLinkCode(other, id);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses an id that is not a UUID with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    const response = await createChatLinkCode(actor, 'flat');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { groupId } = await groupMaker();

    const response = await createChatLinkCode(newActor(), groupId);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, groupId } = await groupMaker();

    const response = await withNoticeVersion2(app, () => createChatLinkCode(actor, groupId));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
