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

describe('POST /v1/me/accounts/{account_id}/reopen', () => {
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
  function reopenAccount(actor: string, accountId: Id) {
    return callOperation(app, 'reopenAccount', {
      params: { account_id: accountId },
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
    });
  }

  /** A new User, whose Default Account is Bank, at 15000, and who has Cash, at 0. */
  async function userWithBankAndCash() {
    const { actor, userId } = await signedUpActor(app);
    const addAccount = app.get(AddAccount, { strict: false });
    const bank = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    const cash = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    return { actor, userId, bank: bank.id, cash: cash.id };
  }

  it('reopens a Closed Account with 200', async () => {
    const { actor, userId, cash } = await userWithBankAndCash();
    await app.get(CloseAccount, { strict: false }).execute({ userId, accountId: cash });

    const response = await reopenAccount(actor, cash);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: cash,
      name: 'Cash',
      balance: 0,
      opening_balance: 0,
      is_default: false,
      is_untracked: false,
      closed_at: null,
    });
  });

  it('changes nothing on an open Account, and still answers 200', async () => {
    const { actor, userId, bank } = await userWithBankAndCash();
    const listAccounts = app.get(ListAccounts, { strict: false });
    const before = await listAccounts.execute({ userId, includeClosed: true });

    const response = await reopenAccount(actor, bank);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      id: bank,
      name: 'Bank',
      balance: 15000,
      opening_balance: 15000,
      is_default: true,
      is_untracked: false,
      closed_at: null,
    });
    expect(await listAccounts.execute({ userId, includeClosed: true })).toEqual(before);
  });

  it("refuses another User's Account with 404 not_found", async () => {
    const { actor } = await userWithBankAndCash();
    const bea = await userWithBankAndCash();

    const response = await reopenAccount(actor, bea.cash);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, cash } = await userWithBankAndCash();

    const response = await withNoticeVersion2(app, () => reopenAccount(actor, cash));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
