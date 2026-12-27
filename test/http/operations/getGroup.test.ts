import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('GET /v1/groups/{group_id}', () => {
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

  function getGroup(actor: string, groupId: string) {
    return callOperation(app, 'getGroup', {
      params: { group_id: groupId },
      headers: headersFor(actor),
    });
  }

  it('returns the Group to a Member with 200', async () => {
    const { actor, userId } = await signedUpActor(app);
    const trip = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', name: 'Lisbon trip' });

    const response = await getGroup(actor, trip.id);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: trip.id,
      name: 'Lisbon trip',
      is_personal: false,
      owner_member_id: trip.ownerMemberId,
      members: [{ id: trip.ownerMemberId, name: 'Ana', is_placeholder: false }],
      chat: null,
    });
  });

  it('returns the chat that the Group is linked to', async () => {
    const { actor, userId } = await signedUpActor(app);
    const flat = await app.get(CreateGroup, { strict: false }).execute({
      userId,
      channel: 'telegram',
      chat: { chatId: '-1001', title: 'Flat 3B' },
    });

    const response = await getGroup(actor, flat.id);

    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({
      name: 'Flat 3B',
      chat: { chat_id: '-1001', title: 'Flat 3B' },
    });
  });

  it("returns the User's Personal Group with is_personal, owned by its User", async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const response = await getGroup(actor, personalGroup.id);

    expect(response.status).toBe(200);
    const { members } = response.body as { members: { id: string }[] };
    expect(response.body).toMatchObject({
      name: 'Personal',
      is_personal: true,
      owner_member_id: members[0]?.id,
      members: [{ name: 'Ana' }],
      chat: null,
    });
  });

  it('refuses a User who is not a Member, and an unknown id, with 404 not_found', async () => {
    const { userId } = await signedUpActor(app);
    const { actor: other } = await signedUpActor(app);
    const trip = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', name: 'Lisbon trip' });

    for (const groupId of [trip.id, '01930000-0000-7000-8000-000000000000']) {
      const response = await getGroup(other, groupId);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses an id that is not a UUID with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    const response = await getGroup(actor, 'lisbon');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { personalGroup } = await signedUpActor(app);

    const response = await getGroup(newActor(), personalGroup.id);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () => getGroup(actor, personalGroup.id));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
