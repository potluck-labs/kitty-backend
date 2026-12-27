import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { leasedNotificationId } from '../../support/notifications.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const LEASED_AT = '2026-11-21T09:20:11.000Z';
const UNKNOWN_ID = '019aa5a1-2b3c-7d4e-8f50-61728394a5b6';

describe('POST /v1/notifications/acks', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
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

  /** Acks, with the API key, no `Kitty-Actor`, and no `Idempotency-Key`. */
  function ack(...acks: object[]) {
    return callOperation(app, 'ackNotifications', { body: { acks } });
  }

  it.each(['delivered', 'unreachable'])('acks as %s with 204, and once more', async (result) => {
    const id = await leasedNotificationId(app);

    const first = await ack({ id, result });
    const second = await ack({ id, result });

    expect(first.status).toBe(204);
    expect(second.status).toBe(204);
  });

  it('ignores an unknown id with 204, next to one it acks', async () => {
    const id = await leasedNotificationId(app);

    const response = await ack(
      { id: UNKNOWN_ID, result: 'delivered' },
      { id, result: 'delivered' },
    );
    const onlyUnknown = await ack({ id: UNKNOWN_ID, result: 'delivered' });

    expect(response.status).toBe(204);
    expect(onlyUnknown.status).toBe(204);
  });

  it('acks after the lease ran out with 204', async () => {
    const id = await leasedNotificationId(app);
    now = '2026-11-21T09:25:11.001Z';

    const response = await ack({ id, result: 'delivered' });

    expect(response.status).toBe(204);
  });

  it.each([
    ['no acks', {}],
    ['an empty list', { acks: [] }],
    ['an ack without a result', { acks: [{ id: UNKNOWN_ID }] }],
    ['an unknown result', { acks: [{ id: UNKNOWN_ID, result: 'read' }] }],
    ['an id that is not a UUID', { acks: [{ id: '42', result: 'delivered' }] }],
  ])('refuses %s with 400 invalid_request', async (_case, body) => {
    const response = await callOperation(app, 'ackNotifications', { body });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses a request without the API key with 401 invalid_api_key', async () => {
    const response = await callOperation(app, 'ackNotifications', {
      headers: {},
      body: { acks: [{ id: UNKNOWN_ID, result: 'delivered' }] },
    });

    expect(response.status).toBe(401);
    expect(response.body).toMatchObject({ status: 401, code: 'invalid_api_key' });
  });
});
