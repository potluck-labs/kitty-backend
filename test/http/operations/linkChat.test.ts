import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CreateChatLinkCode } from '../../../src/groups/application/create-chat-link-code.js';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetInviteCode } from '../../../src/groups/application/get-invite-code.js';
import {
  GROUP_REPOSITORY,
  type GroupRepository,
} from '../../../src/groups/application/group-repository.js';
import { withChatLink } from '../../../src/groups/domain/group.js';
import type { Id } from '../../../src/shared/ids.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../src/shared/unit-of-work.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const ONE_HOUR_MS = 60 * 60 * 1000;

describe('POST /v1/chats', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;
  let nextChat = 1001;
  /** How far the backend's clock is ahead of the real time. */
  let ahead = 0;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({
      databaseUrl: await appDatabaseUrl(postgres),
      clock: { now: () => new Date(Date.now() + ahead) },
    });
  });

  afterEach(() => {
    ahead = 0;
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Sends the actor's request, with an `Idempotency-Key` of its own unless one is given. */
  function linkChat(actor: string, body: object, idempotencyKey = `tg:${actor}:${nextKey++}`) {
    return callOperation(app, 'linkChat', { headers: headersFor(actor, idempotencyKey), body });
  }

  /** The body of a request with this code, for a chat of its own unless one is given. */
  function chatWith(linkCode: string, chatId = `-${nextChat++}`) {
    return { link_code: linkCode, chat_id: chatId, title: 'The flat' };
  }

  function issue(userId: Id, groupId: Id) {
    return app
      .get(CreateChatLinkCode, { strict: false })
      .execute({ userId, channel: 'telegram', groupId });
  }

  /** A new User, the Group they made, and a Link code for it. */
  async function groupMaker() {
    const { actor, userId } = await signedUpActor(app);
    const { id: groupId } = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId, channel: 'telegram', name: 'Flat 3B' });
    const { code } = await issue(userId, groupId);
    return { actor, userId, groupId, code };
  }

  it('links the chat to the Group of the code with 201', async () => {
    const { actor, groupId, code } = await groupMaker();

    const response = await linkChat(actor, chatWith(code, '-1001234567890'));

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      chat_id: '-1001234567890',
      group: { id: groupId, name: 'Flat 3B' },
    });
  });

  it('replays the first response to a retry with the same key', async () => {
    const { actor, code } = await groupMaker();
    const body = chatWith(code);

    const first = await linkChat(actor, body, `tg:${actor}:link`);
    const retry = await linkChat(actor, body, `tg:${actor}:link`);

    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(first.body);
  });

  it('refuses the same key with a different body with 422 idempotency_key_reused', async () => {
    const { actor, code } = await groupMaker();
    const body = chatWith(code);
    await linkChat(actor, body, `tg:${actor}:link`);

    const reused = await linkChat(actor, { ...body, title: 'The house' }, `tg:${actor}:link`);

    expect(reused.status).toBe(422);
    expect(reused.body).toMatchObject({ status: 422, code: 'idempotency_key_reused' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const { actor, code } = await groupMaker();
    const headers = { 'Kitty-Actor': actor, 'Idempotency-Key': `tg:${actor}:no-api-key` };

    const response = await callOperation(app, 'linkChat', { headers, body: chatWith(code) });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });

  it('refuses an unknown, a cancelled, and an Invite code with 404 link_code_unknown', async () => {
    const { actor, userId, groupId, code: cancelled } = await groupMaker();
    await issue(userId, groupId);
    const inviteCode = await app.get(GetInviteCode, { strict: false }).execute({ userId, groupId });

    // Postgres can't store the last one, so no Link code has it.
    for (const code of ['lisbon', cancelled, inviteCode, 'lis\u0000bon']) {
      const response = await linkChat(actor, chatWith(code));

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'link_code_unknown' });
    }
  });

  it('refuses a used code with 409 link_code_used', async () => {
    const { actor, code } = await groupMaker();
    await linkChat(actor, chatWith(code));

    const response = await linkChat(actor, chatWith(code));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'link_code_used' });
  });

  it('refuses a code after 1 hour with 409 link_code_expired', async () => {
    const { actor, code } = await groupMaker();
    ahead = ONE_HOUR_MS;

    const response = await linkChat(actor, chatWith(code));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'link_code_expired' });
  });

  it('refuses a User who is not a Member with 403 not_permitted, and the code still works', async () => {
    const { actor, code } = await groupMaker();
    const { actor: other } = await signedUpActor(app);

    const refused = await linkChat(other, chatWith(code));
    const linked = await linkChat(actor, chatWith(code));

    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ status: 403, code: 'not_permitted' });
    expect(linked.status).toBe(201);
  });

  it('refuses a chat of another Group with 409 chat_already_linked', async () => {
    const [flat, trip] = [await groupMaker(), await groupMaker()];
    await linkChat(flat.actor, chatWith(flat.code, '-2001'));

    const response = await linkChat(trip.actor, chatWith(trip.code, '-2001'));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'chat_already_linked' });
  });

  it('refuses a Group that has a chat with 409 group_already_linked', async () => {
    const { actor, groupId, code } = await groupMaker();
    // No operation links a chat and leaves an older code open, so this does it on the repository.
    const groups = app.get<GroupRepository>(GROUP_REPOSITORY, { strict: false });
    await app.get<UnitOfWork>(UNIT_OF_WORK, { strict: false }).allOrNothing(async () => {
      const group = await groups.lockById(groupId);
      if (group === undefined) throw new Error('There is no such Group.');
      await groups.save(
        withChatLink(group, { channel: 'telegram', chatId: '-2002', title: 'Other' }),
      );
    });

    const response = await linkChat(actor, chatWith(code));

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'group_already_linked' });
  });

  it('refuses a body that breaks the contract with 400 invalid_request', async () => {
    const { actor, code } = await groupMaker();
    const valid = chatWith(code);

    for (const body of [
      { link_code: code, chat_id: '-2003' },
      { ...valid, link_code: '' },
      { ...valid, first_name: 'Ana' },
      // Postgres can't store these.
      { ...valid, chat_id: '-2003\u0000' },
      { ...valid, title: 'The \u0000 flat' },
    ]) {
      const response = await linkChat(actor, body);

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    }
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { code } = await groupMaker();

    const response = await linkChat(newActor(), chatWith(code));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, code } = await groupMaker();

    const response = await withNoticeVersion2(app, () => linkChat(actor, chatWith(code)));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
