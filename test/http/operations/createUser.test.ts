import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callOperation } from '../../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

/** Each test signs up its own actor, so the tests don't depend on each other. */
let nextActor = 5_000_001;

function headersFor(actor: string, idempotencyKey: string = `tg:${actor}:1`) {
  return {
    Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
    'Kitty-Actor': actor,
    'Kitty-Actor-Username': `user${actor}`,
    'Idempotency-Key': idempotencyKey,
  };
}

/** The headers without one of them. */
function without(headers: Record<string, string>, name: string): Record<string, string> {
  return Object.fromEntries(Object.entries(headers).filter(([key]) => key !== name));
}

const anaAgrees = { notice_version: 1, first_name: 'Ana' };

describe('POST /v1/users', () => {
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

  it('signs up the actor with 201, then refuses the same actor with 409 already_registered', async () => {
    const actor = String(nextActor++);

    const created = await callOperation(app, 'createUser', {
      headers: headersFor(actor),
      body: anaAgrees,
    });
    const again = await callOperation(app, 'createUser', {
      headers: headersFor(actor, `tg:${actor}:2`),
      body: anaAgrees,
    });

    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ personal_group: { name: 'Personal' } });
    expect(again.status).toBe(409);
    expect(again.body).toMatchObject({ status: 409, code: 'already_registered' });
  });

  it('signs up an actor with no username', async () => {
    const actor = String(nextActor++);
    const headers = without(headersFor(actor), 'Kitty-Actor-Username');

    const response = await callOperation(app, 'createUser', { headers, body: anaAgrees });

    expect(response.status).toBe(201);
  });

  it('refuses a notice version that is not the current one with 422 notice_version_outdated', async () => {
    const actor = String(nextActor++);

    const response = await callOperation(app, 'createUser', {
      headers: headersFor(actor),
      body: { ...anaAgrees, notice_version: 2 },
    });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'notice_version', code: 'notice_version_outdated' }],
    });
  });

  it('refuses a request without Kitty-Actor with 400 invalid_request', async () => {
    const headers = without(headersFor(String(nextActor++)), 'Kitty-Actor');

    const response = await callOperation(app, 'createUser', { headers, body: anaAgrees });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('creates one User for two sign-ups of the same actor at once, such as a double tap', async () => {
    const actor = String(nextActor++);

    const responses = await Promise.all(
      ['tg:cb:1', 'tg:cb:2'].map((key) =>
        callOperation(app, 'createUser', { headers: headersFor(actor, key), body: anaAgrees }),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    const refused = responses.find((response) => response.status === 409);
    expect(refused?.body).toMatchObject({ code: 'already_registered' });
  });
});
