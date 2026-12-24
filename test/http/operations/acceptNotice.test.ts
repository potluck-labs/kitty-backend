import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRIVACY_NOTICES } from '../../../src/users/application/privacy-notices.js';
import { SignUp } from '../../../src/users/application/sign-up.js';
import type { PrivacyNotice } from '../../../src/users/domain/privacy-notice.js';
import { callOperation } from '../../support/api.js';
import { startApp, TEST_CHANNEL_API_KEY } from '../../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

/** Each test uses its own actor, so the tests don't depend on each other. */
let nextActor = 6_000_001;

function headersFor(actor: string, idempotencyKey: string = `tg:${actor}:notice`) {
  return {
    Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
    'Kitty-Actor': actor,
    'Kitty-Actor-Username': `user${actor}`,
    'Idempotency-Key': idempotencyKey,
  };
}

describe('POST /v1/me/notice-acceptances', () => {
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

  /**
   * Signs up a new actor who accepted notice version 1, the current one. Not over HTTP, because
   * this file may only call `acceptNotice`.
   */
  async function signedUpActor(): Promise<string> {
    const actor = String(nextActor++);
    await app.get(SignUp, { strict: false }).execute({
      channel: 'telegram',
      channelUserId: actor,
      username: `user${actor}`,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    return actor;
  }

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const actor = String(nextActor++);

    const response = await callOperation(app, 'acceptNotice', {
      headers: headersFor(actor),
      body: { version: 1 },
    });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a version that is not the current one with 422 notice_version_outdated', async () => {
    const actor = await signedUpActor();

    const response = await callOperation(app, 'acceptNotice', {
      headers: headersFor(actor),
      body: { version: 2 },
    });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'version', code: 'notice_version_outdated' }],
    });
  });

  // Only version 1 ships, and sign-up accepted it. The adapter test accepts a newer version.
  it('accepts the version the User already accepted with 204', async () => {
    const actor = await signedUpActor();

    const response = await callOperation(app, 'acceptNotice', {
      headers: headersFor(actor),
      body: { version: 1 },
    });

    expect(response.status).toBe(204);
  });

  // The route is exempt from notice_not_accepted, so a User whose notice is outdated can accept.
  it('accepts the new version from a User on an older version with 204', async () => {
    const actor = await signedUpActor();
    const notices = app.get<PrivacyNotice[]>(PRIVACY_NOTICES, { strict: false });
    notices.push({ version: 2, markdown: 'Version 2' });
    try {
      const response = await callOperation(app, 'acceptNotice', {
        headers: headersFor(actor),
        body: { version: 2 },
      });

      expect(response.status).toBe(204);
    } finally {
      notices.pop();
    }
  });
});
