import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { startPostgres } from '../../support/postgres.js';

describe('GET /health', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;

  beforeAll(async () => {
    postgres = await startPostgres();
    app = await startApp({ databaseUrl: postgres.getConnectionUri() });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  it('returns 200 with an empty body when the backend can reach Postgres', async () => {
    const response = await callOperation(app, 'getHealth');

    expect(response.status).toBe(200);
    expect(response.text).toBe('');
  });

  it('needs no Authorization header', async () => {
    const response = await callOperation(app, 'getHealth', { headers: {} });

    expect(response.status).toBe(200);
  });

  // The contract lists no 400 for GET /health, so the request check leaves it alone.
  it('ignores a query parameter, because it can only answer 200 or 503', async () => {
    const response = await callOperation(app, 'getHealth', { query: { probe: '1' } });

    expect(response.status).toBe(200);
  });

  // Stops the database, so it runs last.
  it('returns 503 with an empty body when the backend cannot reach Postgres', async () => {
    await postgres.stop();

    const response = await callOperation(app, 'getHealth');

    expect(response.status).toBe(503);
    expect(response.text).toBe('');
  });
});
