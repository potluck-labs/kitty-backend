import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../../src/shared/ids.js';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { ListAccounts } from '../../../src/users/application/list-accounts.js';
import { headersFor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('POST /v1/me/accounts/{account_id}/close', () => {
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
  function closeAccount(actor: string, accountId: Id) {
    return callOperation(app, 'closeAccount', {
      params: { account_id: accountId },
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
    });
  }

  async function add(userId: Id, name: string, openingBalance: number): Promise<Id> {
    const addAccount = app.get(AddAccount, { strict: false });
    return (await addAccount.execute({ userId, name, openingBalance })).id;
  }

  /** A new User, whose first Account is Bank, at 0. */
  async function userWithBank() {
    const { actor, userId } = await signedUpActor(app);
    return { actor, userId, bank: await add(userId, 'Bank', 0) };
  }

  it('closes an Account at 0 with 200, and again with the same closed_at', async () => {
    const { actor, userId } = await userWithBank();
    const cash = await add(userId, 'Cash', 0);

    const closed = await closeAccount(actor, cash);
    const closedAgain = await closeAccount(actor, cash);

    expect(closed.status).toBe(200);
    expect(closed.body).toEqual({
      id: cash,
      name: 'Cash',
      balance: 0,
      opening_balance: 0,
      is_default: false,
      is_untracked: false,
      closed_at: expect.any(String) as string,
    });
    expect(closedAgain.status).toBe(200);
    expect(closedAgain.body).toEqual(closed.body);
  });

  it('refuses an Account that is not at 0 with 409 account_not_empty', async () => {
    const { actor, userId } = await userWithBank();
    const revolut = await add(userId, 'Revolut', 4000);

    const response = await closeAccount(actor, revolut);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'account_not_empty' });
  });

  it('refuses the first Account, which is the Default Account, with 409 default_account', async () => {
    const { actor, bank } = await userWithBank();

    const response = await closeAccount(actor, bank);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'default_account' });
  });

  it('refuses Untracked money with 409 untracked_money_restricted', async () => {
    const { actor, userId } = await signedUpActor(app);
    const listAccounts = app.get(ListAccounts, { strict: false });
    const [untrackedMoney] = await listAccounts.execute({ userId, includeClosed: false });

    const response = await closeAccount(actor, untrackedMoney?.id ?? '');

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'untracked_money_restricted' });
  });

  it("refuses another User's Account with 404 not_found", async () => {
    const { actor } = await userWithBank();
    const bea = await userWithBank();
    const beasCash = await add(bea.userId, 'Cash', 0);

    const response = await closeAccount(actor, beasCash);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, bank } = await userWithBank();

    const response = await withNoticeVersion2(app, () => closeAccount(actor, bank));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
