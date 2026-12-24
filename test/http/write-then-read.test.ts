import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { headersFor, signedUpActor } from '../support/actors.js';
import { callOperation } from '../support/api.js';
import { startApp } from '../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/** What one operation writes, another one reads back (ADR 0007). */
describe('write then read', () => {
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

  it('GET /v1/me/directory shows the time zone that PUT /v1/me/time-zone set', async () => {
    const { actor } = await signedUpActor(app);

    const set = await callOperation(app, 'setTimeZone', {
      headers: headersFor(actor, `tg:${actor}:time-zone`),
      body: { time_zone: 'Europe/Lisbon' },
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(set.status).toBe(204);
    expect(directory.body).toMatchObject({ time_zone: 'Europe/Lisbon' });
  });
});
