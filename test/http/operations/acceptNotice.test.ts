import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PRIVACY_NOTICES } from '../../../src/users/application/privacy-notices.js';
import type { PrivacyNotice } from '../../../src/users/domain/privacy-notice.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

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

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const actor = newActor();

    const response = await callOperation(app, 'acceptNotice', {
      headers: headersFor(actor, `tg:${actor}:notice`),
      body: { version: 1 },
    });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a version that is not the current one with 422 notice_version_outdated', async () => {
    const { actor } = await signedUpActor(app);

    const response = await callOperation(app, 'acceptNotice', {
      headers: headersFor(actor, `tg:${actor}:notice`),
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
    const { actor } = await signedUpActor(app);

    const response = await callOperation(app, 'acceptNotice', {
      headers: headersFor(actor, `tg:${actor}:notice`),
      body: { version: 1 },
    });

    expect(response.status).toBe(204);
  });

  // The route is exempt from notice_not_accepted, so a User whose notice is outdated can accept.
  it('accepts the new version from a User on an older version with 204', async () => {
    const { actor } = await signedUpActor(app);
    const notices = app.get<PrivacyNotice[]>(PRIVACY_NOTICES, { strict: false });
    notices.push({ version: 2, markdown: 'Version 2' });
    try {
      const response = await callOperation(app, 'acceptNotice', {
        headers: headersFor(actor, `tg:${actor}:notice`),
        body: { version: 2 },
      });

      expect(response.status).toBe(204);
    } finally {
      notices.pop();
    }
  });
});
