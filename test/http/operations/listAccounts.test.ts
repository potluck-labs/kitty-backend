import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LedgerFrontDesk } from '../../../src/ledger/application/front-desk.js';
import { systemClock } from '../../../src/shared/clock.js';
import { type Id, newId } from '../../../src/shared/ids.js';
import { systemRandom } from '../../../src/shared/random.js';
import { UNIT_OF_WORK, type UnitOfWork } from '../../../src/shared/unit-of-work.js';
import { AddAccount } from '../../../src/users/application/add-account.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../../src/users/application/user-repository.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const CLOSED_AT = new Date('2026-12-25T09:00:00.000Z');

describe('GET /v1/me/accounts', () => {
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

  function listAccounts(actor: string, query: { include_closed?: string } = {}) {
    return callOperation(app, 'listAccounts', { headers: headersFor(actor), query });
  }

  /**
   * Adds a Closed Account through the repository, because closing one would need a balance of zero
   * and would give it the closing time of now.
   */
  async function addClosedAccount(userId: Id, name: string, openingBalance: number) {
    const users = app.get<UserRepository>(USER_REPOSITORY, { strict: false });
    const accountId = newId(systemClock, systemRandom);
    await app.get<UnitOfWork>(UNIT_OF_WORK, { strict: false }).allOrNothing(async () => {
      const user = await users.lockById(userId);
      if (user === undefined) throw new Error('The User was not signed up.');
      const closed = {
        id: accountId,
        name,
        nameKey: name.toLowerCase(),
        openedAt: new Date('2026-12-01T09:00:00.000Z'),
        closedAt: CLOSED_AT,
      };
      await users.save({ ...user, accounts: [...user.accounts, closed] });
      await app
        .get(LedgerFrontDesk, { strict: false })
        .openAccount({ userId, accountId, openedOn: '2026-12-01', openingBalance });
    });
  }

  it('leaves out a Closed Account unless include_closed is true', async () => {
    const { actor, userId } = await signedUpActor(app);
    await addClosedAccount(userId, 'Savings', 500);
    await app
      .get(AddAccount, { strict: false })
      .execute({ userId, name: 'Bank', openingBalance: 15000 });

    const byDefault = await listAccounts(actor);
    const withoutClosed = await listAccounts(actor, { include_closed: 'false' });
    const withClosed = await listAccounts(actor, { include_closed: 'true' });

    const open = [
      { name: 'Untracked', closed_at: null },
      { name: 'Bank', closed_at: null },
    ];
    expect(byDefault.status).toBe(200);
    expect(byDefault.body).toMatchObject(open);
    expect(withoutClosed.body).toMatchObject(open);
    expect(withClosed.body).toMatchObject([
      { name: 'Untracked', closed_at: null },
      {
        name: 'Savings',
        balance: 500,
        opening_balance: 500,
        is_default: false,
        is_untracked: false,
        closed_at: CLOSED_AT.toISOString(),
      },
      { name: 'Bank', closed_at: null },
    ]);
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const response = await listAccounts(newActor());

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () => listAccounts(actor));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
