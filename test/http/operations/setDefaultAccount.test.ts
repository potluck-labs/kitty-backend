import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../../src/shared/ids.js';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { CloseAccount } from '../../../src/users/application/close-account.js';
import { ListAccounts } from '../../../src/users/application/list-accounts.js';
import { headersFor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('PUT /v1/me/default-account', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres) });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Sends the actor's request with an `Idempotency-Key` of its own. */
  function setDefaultAccount(actor: string, accountId: Id) {
    return callOperation(app, 'setDefaultAccount', {
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
      body: { account_id: accountId },
    });
  }

  async function add(userId: Id, name: string, openingBalance: number): Promise<Id> {
    const addAccount = app.get(AddAccount, { strict: false });
    return (await addAccount.execute({ userId, name, openingBalance })).id;
  }

  /** A new User, whose Default Account is Bank, at 150, and who has Cash, at 0. */
  async function userWithBankAndCash() {
    const { actor, userId } = await signedUpActor(app);
    await add(userId, 'Bank', 15000);
    return { actor, userId, cash: await add(userId, 'Cash', 0) };
  }

  it('makes Cash the Default Account with 200', async () => {
    const { actor, cash } = await userWithBankAndCash();

    const response = await setDefaultAccount(actor, cash);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: cash,
      name: 'Cash',
      balance: 0,
      opening_balance: 0,
      is_default: true,
      is_untracked: false,
      closed_at: null,
    });
  });

  it('refuses a Closed Account with 409 account_closed', async () => {
    const { actor, userId, cash } = await userWithBankAndCash();
    await app.get(CloseAccount, { strict: false }).execute({ userId, accountId: cash });

    const response = await setDefaultAccount(actor, cash);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'account_closed' });
  });

  it('refuses Untracked money with 409 untracked_money_restricted', async () => {
    const { actor, userId } = await signedUpActor(app);
    const listAccounts = app.get(ListAccounts, { strict: false });
    const [untrackedMoney] = await listAccounts.execute({ userId, includeClosed: false });

    const response = await setDefaultAccount(actor, untrackedMoney?.id ?? '');

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'untracked_money_restricted' });
  });

  it("refuses another User's Account with 404 not_found", async () => {
    const { actor } = await userWithBankAndCash();
    const bea = await userWithBankAndCash();

    const response = await setDefaultAccount(actor, bea.cash);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, cash } = await userWithBankAndCash();

    const response = await withNoticeVersion2(app, () => setDefaultAccount(actor, cash));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
