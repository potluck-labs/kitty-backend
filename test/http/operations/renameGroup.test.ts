import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetGroup } from '../../../src/groups/application/get-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('PATCH /v1/groups/{group_id}', () => {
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

  /** Sends the actor's request, with an `Idempotency-Key` of its own. */
  function renameGroup(actor: string, groupId: string, body: object) {
    return callOperation(app, 'renameGroup', {
      params: { group_id: groupId },
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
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

  it('renames the Group with 200 and returns it', async () => {
    const { actor, userId, group } = await newGroup();

    const response = await renameGroup(actor, group.id, { name: 'Lisbon trip' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: group.id,
      name: 'Lisbon trip',
      is_personal: false,
      owner_member_id: group.ownerMemberId,
      members: [{ id: group.ownerMemberId, name: 'Ana', is_placeholder: false }],
      chat: null,
    });
    const stored = await app
      .get(GetGroup, { strict: false })
      .execute({ userId, groupId: group.id, channel: 'telegram' });
    expect(stored.name).toBe('Lisbon trip');
  });

  it('returns the Group with 200 when it has exactly that name already', async () => {
    const { actor, group } = await newGroup();

    const response = await renameGroup(actor, group.id, { name: 'Flat 3B' });

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ id: group.id, name: 'Flat 3B' });
  });

  it.each([
    ['name_reserved', 'personal'],
    ['name_invalid', '🏠'],
  ])('refuses a name with 422 validation_failed and %s', async (code, name) => {
    const { actor, group } = await newGroup();

    const response = await renameGroup(actor, group.id, { name });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'name', code }],
    });
  });

  it('refuses a Personal Group with 409 personal_group_restricted', async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const response = await renameGroup(actor, personalGroup.id, { name: 'Pocket money' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'personal_group_restricted' });
  });

  it('refuses a User who is not a Member, and an unknown id, with 404 not_found', async () => {
    const { group } = await newGroup();
    const { actor: other } = await signedUpActor(app);

    for (const groupId of [group.id, '01930000-0000-7000-8000-000000000000']) {
      const response = await renameGroup(other, groupId, { name: 'Lisbon trip' });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses a request that breaks the contract with 400 invalid_request', async () => {
    const { actor, group } = await newGroup();

    for (const [groupId, body] of [
      [group.id, {}],
      [group.id, { name: null }],
      [group.id, { name: 'Lisbon trip', emoji: '🏖' }],
      ['lisbon', { name: 'Lisbon trip' }],
    ] as const) {
      const response = await renameGroup(actor, groupId, body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { group } = await newGroup();

    const response = await renameGroup(newActor(), group.id, { name: 'Lisbon trip' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, group } = await newGroup();

    const response = await withNoticeVersion2(app, () =>
      renameGroup(actor, group.id, { name: 'Lisbon trip' }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
