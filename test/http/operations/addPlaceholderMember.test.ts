import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddPlaceholderMember } from '../../../src/groups/application/add-placeholder-member.js';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetGroup } from '../../../src/groups/application/get-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('POST /v1/groups/{group_id}/members', () => {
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

  /** Sends the actor's request, with an `Idempotency-Key` of its own unless it gets one. */
  function addPlaceholderMember(
    actor: string,
    groupId: string,
    body: object,
    key = `tg:${actor}:${nextKey++}`,
  ) {
    return callOperation(app, 'addPlaceholderMember', {
      params: { group_id: groupId },
      headers: headersFor(actor, key),
      body,
    });
  }

  /** A new User, and the "Flat 3B" they made. */
  async function newGroup() {
    const { actor, userId } = await signedUpActor(app);
    const group = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', name: 'Flat 3B' });
    return { actor, userId, group };
  }

  it('adds the Placeholder Member with 201 and returns it', async () => {
    const { actor, userId, group } = await newGroup();

    const response = await addPlaceholderMember(actor, group.id, { name: 'Dad' });

    expect(response.status).toBe(201);
    const { id } = response.body as { id: string };
    expect(response.body).toEqual({ id, name: 'Dad', is_placeholder: true });
    const stored = await app
      .get(GetGroup, { strict: false })
      .execute({ userId, groupId: group.id, channel: 'telegram' });
    expect(stored.members).toEqual([
      { id: group.ownerMemberId, name: 'Ana', isPlaceholder: false },
      { id, name: 'Dad', isPlaceholder: true },
    ]);
  });

  it('adds one Placeholder Member for a retry with the same key', async () => {
    const { actor, userId, group } = await newGroup();
    const key = `tg:${actor}:dad`;

    const first = await addPlaceholderMember(actor, group.id, { name: 'Dad' }, key);
    const retry = await addPlaceholderMember(actor, group.id, { name: 'Dad' }, key);

    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(first.body);
    const stored = await app
      .get(GetGroup, { strict: false })
      .execute({ userId, groupId: group.id, channel: 'telegram' });
    expect(stored.members).toHaveLength(2);
  });

  it('refuses the same key with another request with 422 idempotency_key_reused', async () => {
    const { actor, group } = await newGroup();
    const key = `tg:${actor}:reused`;
    await addPlaceholderMember(actor, group.id, { name: 'Dad' }, key);

    const response = await addPlaceholderMember(actor, group.id, { name: 'Mum' }, key);

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ status: 422, code: 'idempotency_key_reused' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const { actor, group } = await newGroup();

    const response = await callOperation(app, 'addPlaceholderMember', {
      params: { group_id: group.id },
      headers: { 'Kitty-Actor': actor, 'Idempotency-Key': `tg:${actor}:no-api-key` },
      body: { name: 'Dad' },
    });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });

  it.each([
    ['name_reserved', 'me'],
    ['name_reserved', '@dad'],
    ['name_invalid', '👴'],
    // Postgres can't store this.
    ['name_invalid', 'Dad\u0000'],
  ])('refuses a name with 422 validation_failed and %s: "%s"', async (code, name) => {
    const { actor, group } = await newGroup();

    const response = await addPlaceholderMember(actor, group.id, { name });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'name', code }],
    });
  });

  it("refuses a name that matches a current Member's with 409 name_taken", async () => {
    const { actor, group } = await newGroup();

    const response = await addPlaceholderMember(actor, group.id, { name: 'ana' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'name_taken' });
  });

  it('refuses the 51st Member with 409 limit_reached', async () => {
    const { actor, userId, group } = await newGroup();
    const useCase = app.get(AddPlaceholderMember, { strict: false });
    // The maker is the first of the 50.
    for (let number = 2; number <= 50; number++) {
      await useCase.execute({ userId, groupId: group.id, name: `Person ${number}` });
    }

    const response = await addPlaceholderMember(actor, group.id, { name: 'Dad' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      status: 409,
      code: 'limit_reached',
      limit: 'group_members',
    });
  });

  it('refuses a Personal Group with 409 personal_group_restricted', async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const response = await addPlaceholderMember(actor, personalGroup.id, { name: 'Dad' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'personal_group_restricted' });
  });

  it('refuses a User who is not a Member, and an unknown id, with 404 not_found', async () => {
    const { group } = await newGroup();
    const { actor: other } = await signedUpActor(app);

    for (const groupId of [group.id, '01930000-0000-7000-8000-000000000000']) {
      const response = await addPlaceholderMember(other, groupId, { name: 'Dad' });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses a request that breaks the contract with 400 invalid_request', async () => {
    const { actor, group } = await newGroup();

    for (const [groupId, body] of [
      [group.id, {}],
      [group.id, { name: null }],
      [group.id, { name: 'Dad', username: 'dad' }],
      ['flat', { name: 'Dad' }],
    ] as const) {
      const response = await addPlaceholderMember(actor, groupId, body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { group } = await newGroup();

    const response = await addPlaceholderMember(newActor(), group.id, { name: 'Dad' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, group } = await newGroup();

    const response = await withNoticeVersion2(app, () =>
      addPlaceholderMember(actor, group.id, { name: 'Dad' }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
