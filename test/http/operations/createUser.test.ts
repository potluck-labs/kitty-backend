import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../../src/database/database.js';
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
  let database: Kysely<Database>;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    const databaseUrl = await appDatabaseUrl(postgres);
    app = await startApp({ databaseUrl });
    database = createDatabase(databaseUrl);
  });

  afterAll(async () => {
    await database.destroy();
    await app.close();
    await postgres.stop();
  });

  /** How many Users have this Telegram actor as a Channel identity. */
  async function usersWithActor(actor: string): Promise<number> {
    const rows = await database
      .selectFrom('channel_identities')
      .select('user_id')
      .where('channel', '=', 'telegram')
      .where('channel_user_id', '=', actor)
      .execute();
    return rows.length;
  }

  /** The username stored on this Telegram actor's Channel identity. */
  async function usernameOf(actor: string): Promise<string | null | undefined> {
    const row = await database
      .selectFrom('channel_identities')
      .select('username')
      .where('channel', '=', 'telegram')
      .where('channel_user_id', '=', actor)
      .executeTakeFirst();
    return row?.username;
  }

  /** The actor's headers with this username, or without one when it is undefined. */
  function headersAs(actor: string, username: string | undefined, idempotencyKey: string) {
    const headers = headersFor(actor, idempotencyKey);
    return username === undefined
      ? without(headers, 'Kitty-Actor-Username')
      : { ...headers, 'Kitty-Actor-Username': username };
  }

  describe("the actor's username", () => {
    it('moves to the actor who signs up with it, off the one who had it before', async () => {
      const [ana, bea] = [String(nextActor++), String(nextActor++)];

      await callOperation(app, 'createUser', {
        headers: headersAs(ana, 'ana', `tg:${ana}:1`),
        body: anaAgrees,
      });
      const signedUp = await callOperation(app, 'createUser', {
        headers: headersAs(bea, 'ana', `tg:${bea}:1`),
        body: anaAgrees,
      });

      expect(signedUp.status).toBe(201);
      expect(await usernameOf(ana)).toBeNull();
      expect(await usernameOf(bea)).toBe('ana');
    });

    it('is kept even when the request then fails, such as a second sign-up', async () => {
      const ana = String(nextActor++);

      await callOperation(app, 'createUser', {
        headers: headersAs(ana, 'ana', `tg:${ana}:1`),
        body: anaAgrees,
      });
      const again = await callOperation(app, 'createUser', {
        headers: headersAs(ana, 'ana2', `tg:${ana}:2`),
        body: anaAgrees,
      });

      expect(again.status).toBe(409);
      expect(await usernameOf(ana)).toBe('ana2');
    });

    it('is kept even when the body breaks the contract, which gets 400', async () => {
      const ana = String(nextActor++);

      await callOperation(app, 'createUser', {
        headers: headersAs(ana, 'ana', `tg:${ana}:1`),
        body: anaAgrees,
      });
      const broken = await callOperation(app, 'createUser', {
        headers: headersAs(ana, 'ana2', `tg:${ana}:2`),
        body: { first_name: 'Ana' },
      });

      expect(broken.status).toBe(400);
      expect(await usernameOf(ana)).toBe('ana2');
    });

    it('is not kept when the headers break the contract', async () => {
      const ana = String(nextActor++);

      await callOperation(app, 'createUser', {
        headers: headersAs(ana, 'ana', `tg:${ana}:1`),
        body: anaAgrees,
      });
      const broken = await callOperation(app, 'createUser', {
        headers: without(headersAs(ana, 'ana2', `tg:${ana}:2`), 'Idempotency-Key'),
        body: anaAgrees,
      });

      expect(broken.status).toBe(400);
      expect(await usernameOf(ana)).toBe('ana');
    });

    it('is cleared by a request without Kitty-Actor-Username', async () => {
      const ana = String(nextActor++);

      await callOperation(app, 'createUser', {
        headers: headersAs(ana, 'ana', `tg:${ana}:1`),
        body: anaAgrees,
      });
      await callOperation(app, 'createUser', {
        headers: headersAs(ana, undefined, `tg:${ana}:2`),
        body: anaAgrees,
      });

      expect(await usernameOf(ana)).toBeNull();
    });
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
    expect(await usernameOf(actor)).toBeNull();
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

  describe('with an Idempotency-Key used before', () => {
    it('replays the first response to a retry with the same key and body, and signs up once', async () => {
      const actor = String(nextActor++);

      const first = await callOperation(app, 'createUser', {
        headers: headersFor(actor),
        body: anaAgrees,
      });
      const retry = await callOperation(app, 'createUser', {
        headers: headersFor(actor),
        body: anaAgrees,
      });

      expect(first.status).toBe(201);
      expect(retry.status).toBe(201);
      expect(retry.text).toBe(first.text);
      expect(await usersWithActor(actor)).toBe(1);
    });

    it('refuses the same key with a different body with 422 idempotency_key_reused', async () => {
      const actor = String(nextActor++);

      await callOperation(app, 'createUser', { headers: headersFor(actor), body: anaAgrees });
      const reused = await callOperation(app, 'createUser', {
        headers: headersFor(actor),
        body: { ...anaAgrees, first_name: 'Anna' },
      });

      expect(reused.status).toBe(422);
      expect(reused.body).toMatchObject({ status: 422, code: 'idempotency_key_reused' });
    });

    it('refuses a key whose first request still runs with 409 request_in_progress', async () => {
      const actor = String(nextActor++);
      // A request that has claimed the key and not finished. Over HTTP, a request can't be
      // held open at that point.
      await database
        .insertInto('idempotent_responses')
        .values({
          channel: 'telegram',
          idempotency_key: `tg:${actor}:1`,
          fingerprint: Buffer.alloc(32),
          state: 'in_progress',
          created_at: new Date(),
        })
        .execute();

      const response = await callOperation(app, 'createUser', {
        headers: headersFor(actor),
        body: anaAgrees,
      });

      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({ status: 409, code: 'request_in_progress' });
      expect(await usersWithActor(actor)).toBe(0);
    });
  });
});
