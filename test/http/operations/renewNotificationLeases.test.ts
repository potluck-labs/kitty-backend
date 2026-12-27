import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AckNotifications } from '../../../src/notifications/application/ack-notifications.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { TEST_CHANNEL_API_KEY } from '../../support/channel-api-key.js';
import { leasedNotificationId } from '../../support/notifications.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const LEASED_AT = '2026-11-21T09:20:11.000Z';
const UNKNOWN_ID = '019aa5a1-2b3c-7d4e-8f50-61728394a5b6';

describe('POST /v1/notifications/lease-renewals', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;
  /** What the backend's clock says. */
  let now = LEASED_AT;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({
      databaseUrl: await appDatabaseUrl(postgres),
      clock: { now: () => new Date(now) },
    });
  });

  beforeEach(() => {
    now = LEASED_AT;
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Renews, with no `Kitty-Actor`, and with an `Idempotency-Key` of its own unless one is given. */
  function renew(body: object, idempotencyKey = `renewal:${nextKey++}`) {
    return callOperation(app, 'renewNotificationLeases', {
      headers: {
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Idempotency-Key': idempotencyKey,
      },
      body,
    });
  }

  it('puts a live id in `renewed`, and one that ran out, an acked, and an unknown one in `lost`', async () => {
    const ranOut = await leasedNotificationId(app);
    now = '2026-11-21T09:24:11.000Z';
    const live = await leasedNotificationId(app);
    const acked = await leasedNotificationId(app);
    await app
      .get(AckNotifications, { strict: false })
      .execute({ channel: 'telegram', acks: [{ id: acked, result: 'delivered' }] });
    now = '2026-11-21T09:25:11.000Z';

    const response = await renew({ ids: [ranOut, live, acked, UNKNOWN_ID] });

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ renewed: [live], lost: [ranOut, acked, UNKNOWN_ID] });
  });

  it('replays the first response to a retry with the same key, also after the lease ran out', async () => {
    const id = await leasedNotificationId(app);

    const first = await renew({ ids: [id] }, 'renewal:retried');
    now = '2026-11-21T09:25:11.000Z';
    const retry = await renew({ ids: [id] }, 'renewal:retried');
    const withNewKey = await renew({ ids: [id] });

    expect(first.body).toEqual({ renewed: [id], lost: [] });
    expect(retry.status).toBe(200);
    expect(retry.text).toBe(first.text);
    expect(withNewKey.body).toEqual({ renewed: [], lost: [id] });
  });

  it.each([
    ['no ids', {}],
    ['an empty list', { ids: [] }],
    ['an id that is not a UUID', { ids: ['42'] }],
  ])('refuses %s with 400 invalid_request', async (_case, body) => {
    const response = await renew(body);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses a request without an Idempotency-Key with 400 invalid_request', async () => {
    const response = await callOperation(app, 'renewNotificationLeases', {
      body: { ids: [UNKNOWN_ID] },
    });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const response = await callOperation(app, 'renewNotificationLeases', {
      headers: { 'Idempotency-Key': 'renewal:no-api-key' },
      body: { ids: [UNKNOWN_ID] },
    });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });
});
