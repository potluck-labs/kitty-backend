import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CreateGroup } from '../../../src/groups/application/create-group.js';
import { GetInviteCode } from '../../../src/groups/application/get-invite-code.js';
import { JoinGroup } from '../../../src/groups/application/join-group.js';
import { NotificationsFrontDesk } from '../../../src/notifications/application/front-desk.js';
import { signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const JOINED_AT = '2026-11-21T09:20:11.000Z';

describe('GET /v1/notifications', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  /** What the backend's clock says. */
  let now = JOINED_AT;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({
      databaseUrl: await appDatabaseUrl(postgres),
      clock: { now: () => new Date(now) },
    });
  });

  // Each test starts with every earlier Notification under a lease.
  beforeEach(async () => {
    now = JOINED_AT;
    while (((await lease()).body as unknown[]).length > 0);
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** A pull, with the API key and no `Kitty-Actor`. */
  function lease(query: Record<string, string> = {}) {
    return callOperation(app, 'leaseNotifications', { query });
  }

  /** Ben joins the Group that Ana made. Not over HTTP, as in `signedUpActor`. */
  async function benJoinsAnasGroup() {
    const ana = await signedUpActor(app);
    const ben = await signedUpActor(app);
    const { id: groupId } = await app
      .get(CreateGroup, { strict: false })
      .execute({ userId: ana.userId, channel: 'telegram', name: 'Flat 3B' });
    const inviteCode = await app
      .get(GetInviteCode, { strict: false })
      .execute({ userId: ana.userId, groupId });
    const { member } = await app.get(JoinGroup, { strict: false }).execute({
      userId: ben.userId,
      channel: 'telegram',
      inviteCode,
      firstName: 'Ben',
      lastInitial: null,
    });
    return { ana, groupId, memberId: member.id };
  }

  it('returns member_joined for Ana when Ben joins the Group that Ana made', async () => {
    const { ana, groupId, memberId } = await benJoinsAnasGroup();

    const response = await lease();

    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      {
        id: expect.any(String) as string,
        type: 'member_joined',
        recipient: { kind: 'user', user_id: ana.userId, external_id: ana.actor },
        created_at: JOINED_AT,
        data: {
          group: { id: groupId, name: 'Flat 3B' },
          member: { id: memberId, name: 'Ben' },
        },
      },
    ]);
  });

  it('returns chat_linked for the Group, with the chat it goes to', async () => {
    const ana = await signedUpActor(app);
    const group = await app.get(CreateGroup, { strict: false }).execute({
      userId: ana.userId,
      channel: 'telegram',
      chat: { chatId: '-1001', title: 'Flat 3B' },
    });
    const data = {
      group: { id: group.id, name: 'Flat 3B' },
      chat_title: 'The flat',
      linked_by: { id: group.ownerMemberId, name: 'Ana' },
    };
    await app.get(NotificationsFrontDesk, { strict: false }).write({
      channel: 'telegram',
      recipients: [{ kind: 'group', groupId: group.id, externalChatId: '-1001' }],
      content: { type: 'chat_linked', data },
    });

    const response = await lease();

    expect(response.status).toBe(200);
    expect(response.body).toEqual([
      {
        id: expect.any(String) as string,
        type: 'chat_linked',
        recipient: { kind: 'group', group_id: group.id, external_chat_id: '-1001' },
        created_at: JOINED_AT,
        data,
      },
    ]);
  });

  it('returns nothing to a second pull, until the lease runs out after 5 minutes', async () => {
    await benJoinsAnasGroup();

    const first = await lease();
    const second = await lease();
    now = '2026-11-21T09:25:10.999Z';
    const almost = await lease();
    now = '2026-11-21T09:25:11.000Z';
    const third = await lease({ limit: '50' });

    expect(first.body).toHaveLength(1);
    expect(second.status).toBe(200);
    expect(second.body).toEqual([]);
    expect(almost.body).toEqual([]);
    expect(third.body).toEqual(expect.arrayContaining(first.body as unknown[]));
  });

  it('returns at most `limit`, the oldest first', async () => {
    const older = await benJoinsAnasGroup();
    now = '2026-11-21T09:20:12.000Z';
    const newer = await benJoinsAnasGroup();

    const first = await lease({ limit: '1' });
    const second = await lease({ limit: '1' });

    expect(first.body).toMatchObject([{ data: { group: { id: older.groupId } } }]);
    expect(second.body).toMatchObject([{ data: { group: { id: newer.groupId } } }]);
  });

  it.each(['0', '51', '1.5', 'ten', ''])(
    'refuses `limit` "%s" with 400 invalid_request',
    async (limit) => {
      const response = await lease({ limit });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    },
  );

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const response = await callOperation(app, 'leaseNotifications', { headers: {} });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });
});
