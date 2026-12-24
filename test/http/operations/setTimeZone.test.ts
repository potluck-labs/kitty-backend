import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GetDirectory } from '../../../src/users/application/get-directory.js';
import { PRIVACY_NOTICES } from '../../../src/users/application/privacy-notices.js';
import type { PrivacyNotice } from '../../../src/users/domain/privacy-notice.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('PUT /v1/me/time-zone', () => {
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

  it('sets the time zone the directory shows with 204', async () => {
    const { actor, userId } = await signedUpActor(app);

    const response = await callOperation(app, 'setTimeZone', {
      headers: headersFor(actor, `tg:${actor}:time-zone`),
      body: { time_zone: 'Europe/Lisbon' },
    });

    expect(response.status).toBe(204);
    // Not `GET /v1/me/directory`, because an operation's test file may only call its own operation.
    const directory = await app
      .get(GetDirectory, { strict: false })
      .execute({ userId, channel: 'telegram' });
    expect(directory.timeZone).toBe('Europe/Lisbon');
  });

  it.each(['Mars/Olympus', '+01:00', ''])(
    'refuses "%s" with 422 time_zone_unknown',
    async (timeZone) => {
      const { actor } = await signedUpActor(app);

      const response = await callOperation(app, 'setTimeZone', {
        headers: headersFor(actor, `tg:${actor}:time-zone`),
        body: { time_zone: timeZone },
      });

      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({
        status: 422,
        code: 'validation_failed',
        errors: [{ field: 'time_zone', code: 'time_zone_unknown' }],
      });
    },
  );

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const actor = newActor();

    const response = await callOperation(app, 'setTimeZone', {
      headers: headersFor(actor, `tg:${actor}:time-zone`),
      body: { time_zone: 'Europe/Lisbon' },
    });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);
    const notices = app.get<PrivacyNotice[]>(PRIVACY_NOTICES, { strict: false });
    notices.push({ version: 2, markdown: 'Version 2' });
    try {
      const response = await callOperation(app, 'setTimeZone', {
        headers: headersFor(actor, `tg:${actor}:time-zone`),
        body: { time_zone: 'Europe/Lisbon' },
      });

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({
        status: 403,
        code: 'notice_not_accepted',
        current_version: 2,
      });
    } finally {
      notices.pop();
    }
  });
});
