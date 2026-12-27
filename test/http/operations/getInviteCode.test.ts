import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('GET /v1/groups/{group_id}/invite-code', () => {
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

  function getInviteCode(actor: string, groupId: string) {
    return callOperation(app, 'getInviteCode', {
      params: { group_id: groupId },
      headers: headersFor(actor),
    });
  }

  /** A new User and the Group they made. */
  async function groupMaker() {
    const { actor, userId } = await signedUpActor(app);
    const { id: groupId } = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', name: 'Flat 3B' });
    return { actor, groupId };
  }

  it('returns the same code to a Member each time, with 200', async () => {
    const { actor, groupId } = await groupMaker();

    const response = await getInviteCode(actor, groupId);
    const again = await getInviteCode(actor, groupId);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      code: expect.stringMatching(/^[A-Za-z0-9_-]{22,32}$/) as string,
    });
    expect(again.body).toEqual(response.body);
  });

  it('refuses a Personal Group with 409 personal_group_restricted', async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const response = await getInviteCode(actor, personalGroup.id);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'personal_group_restricted' });
  });

  it('refuses a User who is not a Member, and an unknown id, with 404 not_found', async () => {
    const { groupId } = await groupMaker();
    const { actor: other } = await signedUpActor(app);

    for (const id of [groupId, '01930000-0000-7000-8000-000000000000']) {
      const response = await getInviteCode(other, id);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses an id that is not a UUID with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    const response = await getInviteCode(actor, 'flat');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { groupId } = await groupMaker();

    const response = await getInviteCode(newActor(), groupId);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, groupId } = await groupMaker();

    const response = await withNoticeVersion2(app, () => getInviteCode(actor, groupId));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
