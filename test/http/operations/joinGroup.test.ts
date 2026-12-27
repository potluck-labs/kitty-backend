import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateChatLinkCode } from '../../../src/groups/application/create-chat-link-code.js';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetGroup } from '../../../src/groups/application/get-group.js';
import { GetInviteCode } from '../../../src/groups/application/get-invite-code.js';
import { JoinGroup } from '../../../src/groups/application/join-group.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('POST /v1/memberships', () => {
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
  function joinGroup(actor: string, body: object, idempotencyKey = `tg:${actor}:${nextKey++}`) {
    return callOperation(app, 'joinGroup', {
      headers: headersFor(actor, idempotencyKey),
      body,
    });
  }

  /** The body of Ben N.'s request with this code. */
  function asBen(inviteCode: string) {
    return { invite_code: inviteCode, first_name: 'Ben', last_initial: 'N' };
  }

  /** A Group that this User made, or a new one. */
  async function newGroup({ name = 'Flat 3B', maker }: { name?: string; maker?: string } = {}) {
    const userId = maker ?? (await signedUpActor(app)).userId;
    const { id } = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', name });
    const code = await app.get(GetInviteCode, { strict: false }).execute({ userId, groupId: id });
    return { id, code, maker: userId };
  }

  it('makes the sender a Member with 201', async () => {
    const group = await newGroup();
    const { actor } = await signedUpActor(app);

    const response = await joinGroup(actor, asBen(group.code));

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      group: { id: group.id, name: 'Flat 3B' },
      member: { id: expect.any(String) as string, name: 'Ben' },
      claimed: false,
      warnings: [],
    });
  });

  it('uses the initial for a taken name, and warns with same_group_name', async () => {
    const group = await newGroup();
    const { actor: first } = await signedUpActor(app);
    await joinGroup(first, asBen(group.code));
    const { actor, userId } = await signedUpActor(app);
    await newGroup({ name: 'FLAT 3b', maker: userId });

    const response = await joinGroup(actor, asBen(group.code));

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      member: { name: 'Ben N.' },
      warnings: ['same_group_name'],
    });
  });

  it('replays the first response to a retry with the same key, and joins once', async () => {
    const group = await newGroup();
    const { actor } = await signedUpActor(app);

    const first = await joinGroup(actor, asBen(group.code), `tg:${actor}:join`);
    const retry = await joinGroup(actor, asBen(group.code), `tg:${actor}:join`);

    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(first.body);
    const { members } = await app
      .get(GetGroup, { strict: false })
      .execute({ userId: group.maker, groupId: group.id, channel: 'telegram' });
    expect(members).toHaveLength(2);
  });

  it('refuses an unknown code with 404 invite_code_unknown', async () => {
    const { actor } = await signedUpActor(app);

    const response = await joinGroup(actor, asBen('lisbon'));

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'invite_code_unknown' });
  });

  it('refuses the Link code of a Group with 404 invite_code_unknown', async () => {
    const { id: groupId, maker } = await newGroup();
    const { code } = await app
      .get(CreateChatLinkCode, { strict: false })
      .execute({ userId: maker, channel: 'telegram', groupId });
    const { actor } = await signedUpActor(app);

    const response = await joinGroup(actor, asBen(code));

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'invite_code_unknown' });
  });

  it('refuses a current Member with 409 already_member', async () => {
    const group = await newGroup();
    const { actor } = await signedUpActor(app);
    await joinGroup(actor, asBen(group.code));

    const response = await joinGroup(actor, asBen(group.code));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'already_member' });
  });

  it('refuses the 51st Group of the sender with 409 limit_reached', async () => {
    const group = await newGroup();
    const { actor, userId } = await signedUpActor(app);
    const createGroup = app.get(CreateGroup, { strict: false });
    // The Personal Group is the first of the 50.
    for (let number = 2; number <= 50; number++) {
      await createGroup.execute({ userId, channel: 'telegram', name: `Group ${number}` });
    }

    const response = await joinGroup(actor, asBen(group.code));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      status: 409,
      code: 'limit_reached',
      limit: 'user_groups',
    });
  });

  it('refuses the 51st Member with 409 limit_reached', async () => {
    const group = await newGroup();
    const useCase = app.get(JoinGroup, { strict: false });
    // The maker is the first of the 50.
    for (let number = 2; number <= 50; number++) {
      const { userId } = await signedUpActor(app);
      await useCase.execute({
        userId,
        channel: 'telegram',
        inviteCode: group.code,
        firstName: `Person ${number}`,
        lastInitial: null,
      });
    }
    const { actor } = await signedUpActor(app);

    const response = await joinGroup(actor, asBen(group.code));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      status: 409,
      code: 'limit_reached',
      limit: 'group_members',
    });
  });

  it('refuses a body that breaks the contract with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    for (const body of [
      { invite_code: 'lisbon', first_name: 'Ben' },
      { ...asBen('lisbon'), last_initial: 'No' },
      asBen(''),
    ]) {
      const response = await joinGroup(actor, body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const group = await newGroup();

    const response = await joinGroup(newActor(), asBen(group.code));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const group = await newGroup();
    const { actor } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () => joinGroup(actor, asBen(group.code)));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
