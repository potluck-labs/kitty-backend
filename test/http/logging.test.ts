import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { callOperation } from '../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/** Values no log line has by chance, so finding one in the log means it leaked. */
const TELEGRAM_ID = '7319024586';
const USERNAME = 'quokka_zebulon';
const FIRST_NAME = 'Zebulonia';

describe('logs', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  const lines: string[] = [];

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      return true;
    });
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres) });
    await callOperation(app, 'getHealth', {
      headers: {
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Kitty-Actor': TELEGRAM_ID,
        'Kitty-Actor-Username': USERNAME,
      },
    });
    const signedUp = await callOperation(app, 'createUser', {
      headers: {
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Kitty-Actor': TELEGRAM_ID,
        'Kitty-Actor-Username': USERNAME,
        'Idempotency-Key': `tg:${TELEGRAM_ID}:1`,
      },
      body: { notice_version: 1, first_name: FIRST_NAME },
    });
    expect(signedUp.status).toBe(201);
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await postgres.stop();
  });

  it('are JSON lines', () => {
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) {
      expect(() => JSON.parse(line) as unknown, line).not.toThrow();
    }
  });

  it('log each request by method, route, and status', () => {
    const requests = lines
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.context === 'HttpRequest');

    expect(requests).toEqual([
      expect.objectContaining({ method: 'GET', route: '/health', status: 200 }),
      expect.objectContaining({ method: 'POST', route: '/v1/users', status: 201 }),
    ]);
  });

  it('never name the User by Telegram id, username, or first name through a whole sign-up', () => {
    const log = lines.join('\n');

    expect(log).not.toContain(TELEGRAM_ID);
    expect(log).not.toContain(USERNAME);
    expect(log).not.toContain(FIRST_NAME);
  });

  it('never show the API key', () => {
    expect(lines.join('\n')).not.toContain(TEST_CHANNEL_API_KEY);
  });
});
