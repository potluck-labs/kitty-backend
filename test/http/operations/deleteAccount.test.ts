import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordIncome } from '../../../src/ledger/application/record-income.js';
import type { Id } from '../../../src/shared/ids.js';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { ListAccounts } from '../../../src/users/application/list-accounts.js';
import { headersFor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('DELETE /v1/me/accounts/{account_id}', () => {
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

  /** Sends the actor's request with this `Idempotency-Key`, or one of its own. */
  function deleteAccount(actor: string, accountId: Id, key = `tg:${actor}:${nextKey++}`) {
    return callOperation(app, 'deleteAccount', {
      params: { account_id: accountId },
      headers: headersFor(actor, key),
    });
  }

  async function add(userId: Id, name: string, openingBalance: number): Promise<Id> {
    const addAccount = app.get(AddAccount, { strict: false });
    return (await addAccount.execute({ userId, name, openingBalance })).id;
  }

  /** A new User, whose Default Account is Bank, at 0, and who has Cash, at 4000. */
  async function userWithCash() {
    const { actor, userId } = await signedUpActor(app);
    const bank = await add(userId, 'Bank', 0);
    return { actor, userId, bank, cash: await add(userId, 'Cash', 4000) };
  }

  it('deletes an Account that has only its opening balance with 204, also for a retry', async () => {
    const { actor, cash } = await userWithCash();

    const deleted = await deleteAccount(actor, cash, `tg:${actor}:delete`);
    const retried = await deleteAccount(actor, cash, `tg:${actor}:delete`);
    const deletedAgain = await deleteAccount(actor, cash);

    expect(deleted.status).toBe(204);
    expect(deleted.text).toBe('');
    expect(retried.status).toBe(204);
    expect(deletedAgain.status).toBe(404);
    expect(deletedAgain.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses an Account with an Income with 409 account_has_postings', async () => {
    const { actor, userId, cash } = await userWithCash();
    await app.get(RecordIncome, { strict: false }).execute({
      userId,
      amount: 1250,
      accountId: cash,
      note: null,
      happenedAt: undefined,
    });

    const response = await deleteAccount(actor, cash);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'account_has_postings' });
  });

  it('refuses the Default Account with 409 default_account', async () => {
    const { actor, bank } = await userWithCash();

    const response = await deleteAccount(actor, bank);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'default_account' });
  });

  it('refuses Untracked money with 409 untracked_money_restricted', async () => {
    const { actor, userId } = await signedUpActor(app);
    const listAccounts = app.get(ListAccounts, { strict: false });
    const [untrackedMoney] = await listAccounts.execute({ userId, includeClosed: false });

    const response = await deleteAccount(actor, untrackedMoney?.id ?? '');

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'untracked_money_restricted' });
  });

  it("refuses another User's Account with 404 not_found", async () => {
    const { actor } = await userWithCash();
    const bea = await userWithCash();

    const response = await deleteAccount(actor, bea.cash);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, cash } = await userWithCash();

    const response = await withNoticeVersion2(app, () => deleteAccount(actor, cash));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
