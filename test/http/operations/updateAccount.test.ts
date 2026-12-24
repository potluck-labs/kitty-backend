import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddAccount } from '../../../src/users/application/add-account.js';
import {
  USER_REPOSITORY,
  type UserRepository,
} from '../../../src/users/application/user-repository.js';
import { headersFor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('PATCH /v1/me/accounts/{account_id}', () => {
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
  function updateAccount(
    actor: string,
    accountId: string,
    body: { name?: string; opening_balance?: number },
  ) {
    return callOperation(app, 'updateAccount', {
      params: { account_id: accountId },
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
      body,
    });
  }

  /** A new actor with Bank at 15000, their Default Account, and Cash at 0. */
  async function actorWithAccounts() {
    const { actor, userId } = await signedUpActor(app);
    const addAccount = app.get(AddAccount, { strict: false });
    const bank = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    const cash = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    return { actor, userId, bank, cash };
  }

  it('renames an Account and changes its opening balance with 200', async () => {
    const { actor, bank } = await actorWithAccounts();

    const renamed = await updateAccount(actor, bank.id, { name: 'bank' });
    const changed = await updateAccount(actor, bank.id, { opening_balance: -250 });
    const both = await updateAccount(actor, bank.id, { name: 'Giro', opening_balance: 0 });

    const account = { id: bank.id, is_default: true, is_untracked: false, closed_at: null };
    expect(renamed.status).toBe(200);
    expect(renamed.body).toEqual({
      ...account,
      name: 'bank',
      balance: 15000,
      opening_balance: 15000,
    });
    expect(changed.body).toEqual({
      ...account,
      name: 'bank',
      balance: -250,
      opening_balance: -250,
    });
    expect(both.body).toEqual({ ...account, name: 'Giro', balance: 0, opening_balance: 0 });
  });

  it.each([
    ['no field', {}],
    ['an amount beyond the limit', { opening_balance: 100_000_000_000 }],
  ])('refuses %s with 400 invalid_request', async (_case, body) => {
    const { actor, bank } = await actorWithAccounts();

    const response = await updateAccount(actor, bank.id, body);

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it.each([
    ['🏠🏠', 'name_invalid'],
    ['Untracked', 'name_reserved'],
  ])('refuses the name %j with 422 %s', async (name, code) => {
    const { actor, cash } = await actorWithAccounts();

    const response = await updateAccount(actor, cash.id, { name });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'name', code }],
    });
  });

  it("refuses a name that matches another of the User's Accounts with 409 name_taken", async () => {
    const { actor, cash } = await actorWithAccounts();

    const response = await updateAccount(actor, cash.id, { name: 'bank' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'name_taken' });
  });

  it.each([
    ['a new name', { name: 'Mystery' }],
    ['an opening balance', { opening_balance: 4000 }],
  ])('refuses %s for Untracked money with 409 untracked_money_restricted', async (_case, body) => {
    const { actor, userId } = await signedUpActor(app);
    const user = await app.get<UserRepository>(USER_REPOSITORY, { strict: false }).findById(userId);

    const response = await updateAccount(actor, user?.untrackedMoneyId ?? '', body);

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'untracked_money_restricted' });
  });

  it("refuses another User's Account with 404 not_found", async () => {
    const { actor } = await actorWithAccounts();
    const { bank } = await actorWithAccounts();

    const response = await updateAccount(actor, bank.id, { name: 'Mine now' });

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, cash } = await actorWithAccounts();

    const response = await withNoticeVersion2(app, () =>
      updateAccount(actor, cash.id, { opening_balance: 4000 }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
