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
let nextActor = 7_000_001;

function headersFor(actor: string) {
  return {
    Authorization: `Bearer ${TEST_CHANNEL_API_KEY}`,
    'Kitty-Actor': actor,
    'Kitty-Actor-Username': `user${actor}`,
  };
}

describe('GET /v1/me/directory', () => {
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
   * this file may only call `getDirectory`.
   */
  async function signedUpActor() {
    const actor = String(nextActor++);
    const signedUp = await app.get(SignUp, { strict: false }).execute({
      channel: 'telegram',
      channelUserId: actor,
      username: `user${actor}`,
      noticeVersion: 1,
      firstName: 'Ana',
    });
    return { actor, ...signedUp };
  }

  it('returns what a new User can name with 200', async () => {
    const { actor, userId, personalGroup } = await signedUpActor();

    const response = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(response.status).toBe(200);
    const id = expect.any(String) as string;
    expect(response.body).toEqual({
      user_id: userId,
      time_zone: 'Europe/Berlin',
      groups: [
        {
          id: personalGroup.id,
          name: 'Personal',
          is_personal: true,
          has_chat: false,
          members: [
            { id, name: 'Ana', username: `user${actor}`, is_me: true, is_placeholder: false },
          ],
          categories: [
            { id, name: 'Groceries' },
            { id, name: 'Eating out' },
            { id, name: 'Household' },
            { id, name: 'Rent' },
            { id, name: 'Utilities' },
            { id, name: 'Transport' },
            { id, name: 'Travel' },
            { id, name: 'Entertainment' },
            { id, name: 'Shopping' },
            { id, name: 'Gifts' },
            { id, name: 'Other' },
          ],
        },
      ],
      accounts: [
        { id, name: 'Untracked', is_default: false, is_untracked: true, is_closed: false },
      ],
    });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const actor = String(nextActor++);

    const response = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor();
    const notices = app.get<PrivacyNotice[]>(PRIVACY_NOTICES, { strict: false });
    notices.push({ version: 2, markdown: 'Version 2' });
    try {
      const response = await callOperation(app, 'getDirectory', { headers: headersFor(actor) });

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
