import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddPlaceholderMember } from '../../../src/groups/application/add-placeholder-member.js';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetGroup } from '../../../src/groups/application/get-group.js';
import { GetInviteCode } from '../../../src/groups/application/get-invite-code.js';
import { JoinGroup } from '../../../src/groups/application/join-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const UNKNOWN_ID = '01930000-0000-7000-8000-000000000000';

describe('PATCH /v1/groups/{group_id}/members/{member_id}', () => {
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
  function renameMember(
    actor: string,
    { groupId, memberId }: { groupId: string; memberId: string },
    body: object,
    key = `tg:${actor}:${nextKey++}`,
  ) {
    return callOperation(app, 'renameMember', {
      params: { group_id: groupId, member_id: memberId },
      headers: headersFor(actor, key),
      body,
    });
  }

  /** A new User Ana, the "Flat 3B" they made, their Member in it, and the Placeholder Member Dad. */
  async function newGroup() {
    const { actor, userId, personalGroup } = await signedUpActor(app);
    const group = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', name: 'Flat 3B' });
    const dad = await app
      .get(AddPlaceholderMember, { strict: false })
      .execute({ userId, groupId: group.id, name: 'Dad' });
    return {
      actor,
      userId,
      groupId: group.id,
      personalGroupId: personalGroup.id,
      ana: { groupId: group.id, memberId: group.ownerMemberId },
      dad: { groupId: group.id, memberId: dad.id },
    };
  }

  /** The names of the Group's Members, as this User reads them. */
  async function namesIn(groupId: string, userId: string) {
    const { members } = await app
      .get(GetGroup, { strict: false })
      .execute({ userId, groupId, channel: 'telegram' });
    return members.map(({ name }) => name);
  }

  it("renames the User's own Member with 200 and returns it", async () => {
    const { actor, userId, groupId, ana } = await newGroup();

    const response = await renameMember(actor, ana, { name: 'Anna' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: ana.memberId, name: 'Anna', is_placeholder: false });
    expect(await namesIn(groupId, userId)).toEqual(['Anna', 'Dad']);
  });

  it('renames a Placeholder Member with 200 and returns it', async () => {
    const { actor, userId, groupId, dad } = await newGroup();

    const response = await renameMember(actor, dad, { name: 'Father' });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ id: dad.memberId, name: 'Father', is_placeholder: true });
    expect(await namesIn(groupId, userId)).toEqual(['Ana', 'Father']);
  });

  it("renames the User's Member in their Personal Group with 200", async () => {
    const { actor, userId, personalGroupId } = await newGroup();
    const { ownerMemberId } = await app
      .get(GetGroup, { strict: false })
      .execute({ userId, groupId: personalGroupId, channel: 'telegram' });

    const response = await renameMember(
      actor,
      { groupId: personalGroupId, memberId: ownerMemberId },
      { name: 'Anna' },
    );

    expect(response.status).toBe(200);
    expect(await namesIn(personalGroupId, userId)).toEqual(['Anna']);
  });

  it('answers a retry with the same key as it did the first time', async () => {
    const { actor, userId, groupId, ana } = await newGroup();
    const key = `tg:${actor}:anna`;

    const first = await renameMember(actor, ana, { name: 'Anna' }, key);
    await renameMember(actor, ana, { name: 'Annie' });
    const retry = await renameMember(actor, ana, { name: 'Anna' }, key);

    expect(retry.status).toBe(200);
    expect(retry.body).toEqual(first.body);
    // The retry didn't rename the Member again.
    expect(await namesIn(groupId, userId)).toEqual(['Annie', 'Dad']);
  });

  it('refuses the same key with another request with 422 idempotency_key_reused', async () => {
    const { actor, ana } = await newGroup();
    const key = `tg:${actor}:reused`;
    await renameMember(actor, ana, { name: 'Anna' }, key);

    const response = await renameMember(actor, ana, { name: 'Annie' }, key);

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ status: 422, code: 'idempotency_key_reused' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const { actor, ana } = await newGroup();

    const response = await callOperation(app, 'renameMember', {
      params: { group_id: ana.groupId, member_id: ana.memberId },
      headers: { 'Kitty-Actor': actor, 'Idempotency-Key': `tg:${actor}:no-api-key` },
      body: { name: 'Anna' },
    });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });

  it("refuses another User's Member with 403 not_permitted", async () => {
    const { actor, userId, groupId } = await newGroup();
    const { userId: ben } = await signedUpActor(app);
    const inviteCode = await app.get(GetInviteCode, { strict: false }).execute({ userId, groupId });
    const { member } = await app.get(JoinGroup, { strict: false }).execute({
      userId: ben,
      channel: 'telegram',
      inviteCode,
      firstName: 'Ben',
      lastInitial: null,
    });

    const response = await renameMember(actor, { groupId, memberId: member.id }, { name: 'Benny' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'not_permitted' });
  });

  it.each([
    ['name_reserved', 'me'],
    ['name_reserved', '@anna'],
    ['name_invalid', '👴'],
    // Postgres can't store this.
    ['name_invalid', 'Anna\u0000'],
  ])('refuses a name with 422 validation_failed and %s: "%s"', async (code, name) => {
    const { actor, ana } = await newGroup();

    const response = await renameMember(actor, ana, { name });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'name', code }],
    });
  });

  it("refuses a name that matches another Member's with 409 name_taken", async () => {
    const { actor, ana } = await newGroup();

    const response = await renameMember(actor, ana, { name: 'dad' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'name_taken' });
  });

  it('refuses a User who is not a Member, and an unknown Group, with 404 not_found', async () => {
    const { dad } = await newGroup();
    const { actor: other } = await signedUpActor(app);

    for (const groupId of [dad.groupId, UNKNOWN_ID]) {
      const response = await renameMember(other, { ...dad, groupId }, { name: 'Father' });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses a Member of another Group, and an unknown one, with 404 not_found', async () => {
    const { actor, groupId } = await newGroup();
    const { dad: dadElsewhere } = await newGroup();

    for (const memberId of [dadElsewhere.memberId, UNKNOWN_ID]) {
      const response = await renameMember(actor, { groupId, memberId }, { name: 'Father' });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses a request that breaks the contract with 400 invalid_request', async () => {
    const { actor, ana } = await newGroup();

    for (const [member, body] of [
      [ana, {}],
      [ana, { name: null }],
      [ana, { name: 'Anna', username: 'anna' }],
      [{ ...ana, groupId: 'flat' }, { name: 'Anna' }],
      [{ ...ana, memberId: 'ana' }, { name: 'Anna' }],
    ] as const) {
      const response = await renameMember(actor, member, body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { dad } = await newGroup();

    const response = await renameMember(newActor(), dad, { name: 'Father' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, ana } = await newGroup();

    const response = await withNoticeVersion2(app, () =>
      renameMember(actor, ana, { name: 'Anna' }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
