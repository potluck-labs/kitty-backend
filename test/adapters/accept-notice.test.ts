import type { TestingModule } from '@nestjs/testing';
import { Test } from '@nestjs/testing';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module.js';
import { Contract } from '../../src/contract/contract.js';
import { systemRandom } from '../../src/shared/random.js';
import { AcceptNotice } from '../../src/users/application/accept-notice.js';
import { PRIVACY_NOTICES } from '../../src/users/application/privacy-notices.js';
import { SignUp } from '../../src/users/application/sign-up.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../src/users/application/user-repository.js';
import type { PrivacyNotice } from '../../src/users/domain/privacy-notice.js';
import { fixedClock } from '../support/fakes.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

const NOW = new Date('2026-12-21T09:00:00.000Z');

/** Accepting a notice with the real database adapters, logged in as `kitty_app`. */
describe('accepting a notice against Postgres', () => {
  let postgres: StartedPostgreSqlContainer;
  let moduleRef: TestingModule;
  let users: UserRepository;
  // The notices that ship. A test adds version 2 to it, as a release with a newer notice would.
  const notices: PrivacyNotice[] = [{ version: 1, markdown: 'Version 1' }];

  function get<T>(token: symbol | (abstract new (...args: never[]) => T)): T {
    return moduleRef.get<T>(token, { strict: false });
  }

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    moduleRef = await Test.createTestingModule({
      imports: [
        AppModule.forRoot({
          databaseUrl: await appDatabaseUrl(postgres),
          contract: new Contract(),
          clock: fixedClock(NOW),
          random: systemRandom,
        }),
      ],
    })
      .overrideProvider(PRIVACY_NOTICES)
      .useValue(notices)
      .compile();
    await moduleRef.init();
    users = get(USER_REPOSITORY);
  });

  afterAll(async () => {
    await moduleRef.close();
    await postgres.stop();
  });

  it('Ana accepts a newer notice, and keeps the record of the one she signed up with', async () => {
    const { userId } = await get(SignUp).execute({
      channel: 'telegram',
      channelUserId: '8001',
      username: 'ana',
      noticeVersion: 1,
      firstName: 'Ana',
    });
    notices.push({ version: 2, markdown: 'Version 2' });

    await get(AcceptNotice).execute({ userId, version: 2 });
    await get(AcceptNotice).execute({ userId, version: 2 });

    const ana = await users.findById(userId);
    expect(ana?.noticeAcceptances).toEqual([
      { version: 1, acceptedAt: NOW },
      { version: 2, acceptedAt: NOW },
    ]);
  });
});
