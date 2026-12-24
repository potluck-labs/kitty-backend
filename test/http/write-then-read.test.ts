import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { headersFor, newActor, signedUpActor } from '../support/actors.js';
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

  it('Ana starts the bot and taps "I agree"', async () => {
    const ana = newActor();

    const signedUp = await callOperation(app, 'createUser', {
      headers: headersFor(ana, `tg:${ana}:sign-up`),
      body: { notice_version: 1, first_name: 'Ana' },
    });
    const directory = await callOperation(app, 'getDirectory', { headers: headersFor(ana) });
    const accounts = await callOperation(app, 'listAccounts', { headers: headersFor(ana) });

    expect(signedUp.status).toBe(201);
    expect(directory.body).toMatchObject({ groups: [{ name: 'Personal', is_personal: true }] });
    expect(accounts.status).toBe(200);
    expect(accounts.body).toEqual([
      {
        id: expect.any(String) as string,
        name: 'Untracked',
        balance: 0,
        opening_balance: null,
        is_default: false,
        is_untracked: true,
        closed_at: null,
      },
    ]);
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

  it('GET /v1/me/accounts shows the Accounts that POST /v1/me/accounts made', async () => {
    const { actor } = await signedUpActor(app);

    for (const [name, openingBalance] of [
      ['Bank', 15000],
      ['Visa', -32000],
    ] as const) {
      const created = await callOperation(app, 'createAccount', {
        headers: headersFor(actor, `tg:${actor}:${name}`),
        body: { name, opening_balance: openingBalance },
      });
      expect(created.status).toBe(201);
    }
    const accounts = await callOperation(app, 'listAccounts', { headers: headersFor(actor) });

    const id = expect.any(String) as string;
    const open = { is_untracked: false, closed_at: null };
    expect(accounts.body).toEqual([
      {
        id,
        name: 'Untracked',
        balance: 0,
        opening_balance: null,
        is_default: false,
        is_untracked: true,
        closed_at: null,
      },
      { id, name: 'Bank', balance: 15000, opening_balance: 15000, is_default: true, ...open },
      { id, name: 'Visa', balance: -32000, opening_balance: -32000, is_default: false, ...open },
    ]);
  });
});
