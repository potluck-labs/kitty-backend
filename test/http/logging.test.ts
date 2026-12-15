import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { callOperation } from '../support/api.js';
import { startApp } from '../support/app.js';
import { startPostgres } from '../support/postgres.js';

describe('logs', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  const lines: string[] = [];

  beforeAll(async () => {
    postgres = await startPostgres();
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk: string | Uint8Array) => {
      lines.push(...String(chunk).split('\n').filter(Boolean));
      return true;
    });
    app = await startApp({ databaseUrl: postgres.getConnectionUri() });
    await callOperation(app, 'getHealth', {
      headers: {
        Authorization: 'Bearer secret-channel-key',
        'Kitty-Actor': '987654321',
        'Kitty-Actor-Username': 'ben_n',
      },
    });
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
    ]);
  });

  it('never name the actor by Telegram id or username, and never show the API key', () => {
    const log = lines.join('\n');

    expect(log).not.toContain('987654321');
    expect(log).not.toContain('ben_n');
    expect(log).not.toContain('secret-channel-key');
  });
});
