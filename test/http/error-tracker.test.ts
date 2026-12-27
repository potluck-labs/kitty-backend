import type { NestExpressApplication } from '@nestjs/platform-express';
import * as Sentry from '@sentry/node';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { flushErrorTracker, startErrorTracker } from '../../src/error-tracker.js';
import type { Random } from '../../src/shared/random.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';
import { eventsIn, fakeSentry, SENTRY_DSN } from '../support/sentry.js';

/** Values no event has by chance, so finding one in an event means it leaked. */
const TELEGRAM_ID = '7319024586';
const USERNAME = 'quokka_zebulon';
const FIRST_NAME = 'Zebulonia';
const IDEMPOTENCY_KEY = `tg:${TELEGRAM_ID}:1`;

/** Fails as the sign-up makes the new User's ids, with a message that quotes the request. */
const brokenRandom: Random = {
  bytes: () => {
    throw new Error(`Could not sign up ${FIRST_NAME} (@${USERNAME}, ${TELEGRAM_ID})`);
  },
};

describe('the error tracker', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  const { sent, transport } = fakeSentry();

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    startErrorTracker({ dsn: SENTRY_DSN, transport });
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres), random: brokenRandom });

    // Not through `callOperation`: the contract has no 500 for this operation.
    const response = await request(app.getHttpServer())
      .post('/v1/users')
      .set({
        Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
        'Kitty-Actor': TELEGRAM_ID,
        'Kitty-Actor-Username': USERNAME,
        'Idempotency-Key': IDEMPOTENCY_KEY,
        Cookie: `session=${USERNAME}`,
      })
      .send({ notice_version: 1, first_name: FIRST_NAME });
    expect(response.status).toBe(500);
    await flushErrorTracker();
  });

  afterAll(async () => {
    await Sentry.close();
    await app.close();
    await postgres.stop();
  });

  it('reports a failed sign-up as an error event', () => {
    expect(eventsIn(sent)).toEqual([
      expect.objectContaining({
        exception: { values: [expect.objectContaining({ type: 'Error' })] },
      }),
    ]);
  });

  it('never names the User by Telegram id, username, or first name', () => {
    const envelopes = sent.join('\n');

    expect(envelopes).not.toContain(TELEGRAM_ID);
    expect(envelopes).not.toContain(USERNAME);
    expect(envelopes).not.toContain(FIRST_NAME);
  });

  it('holds neither the request body nor the Authorization, Kitty-Actor, or Kitty-Actor-Username headers', () => {
    // Header names and body keys can show up in the lines of source code around a stack
    // frame, so the check is on the request and on the values sent.
    expect(eventsIn(sent).map((event) => event.request)).toEqual([{ method: 'POST' }]);
    const envelopes = sent.join('\n');
    expect(envelopes).not.toContain(TEST_CHANNEL_API_KEY);
    expect(envelopes).not.toContain(IDEMPOTENCY_KEY);
    expect(envelopes).not.toContain(FIRST_NAME);
  });

  it('never names the User in a message, its extra data, tags, or contexts', async () => {
    const before = sent.length;

    Sentry.withScope((scope) => {
      scope.setTag('username', USERNAME);
      scope.setExtra('firstName', FIRST_NAME);
      scope.setContext('person', { telegramId: TELEGRAM_ID });
      Sentry.captureMessage(`Could not sign up ${FIRST_NAME} (@${USERNAME}, ${TELEGRAM_ID})`);
    });
    await flushErrorTracker();

    const envelopes = sent.slice(before).join('\n');
    expect(envelopes).toContain('"type":"event"');
    expect(envelopes).not.toContain(TELEGRAM_ID);
    expect(envelopes).not.toContain(USERNAME);
    expect(envelopes).not.toContain(FIRST_NAME);
  });
});
