import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { PRIVACY_NOTICES } from '../../../src/users/application/privacy-notices.js';
import type { PrivacyNotice } from '../../../src/users/domain/privacy-notice.js';
import { headersFor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('POST /v1/me/accounts', () => {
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
  function createAccount(actor: string, body: { name: string; opening_balance?: number }) {
    return callOperation(app, 'createAccount', {
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
      body,
    });
  }

  it('adds the first Account with 201, as the Default Account', async () => {
    const { actor } = await signedUpActor(app);

    const response = await createAccount(actor, { name: 'Bank', opening_balance: 15000 });

    expect(response.status).toBe(201);
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      name: 'Bank',
      balance: 15000,
      opening_balance: 15000,
      is_default: true,
      is_untracked: false,
      closed_at: null,
    });
  });

  it('takes an opening balance below zero, and 0 when there is none', async () => {
    const { actor } = await signedUpActor(app);

    const card = await createAccount(actor, { name: 'Credit card', opening_balance: -32000 });
    const cash = await createAccount(actor, { name: 'Cash' });

    expect(card.body).toMatchObject({ balance: -32000, opening_balance: -32000, is_default: true });
    expect(cash.body).toMatchObject({ balance: 0, opening_balance: 0, is_default: false });
  });

  it('refuses an amount beyond the limit with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    const largest = await createAccount(actor, { name: 'Bank', opening_balance: -99_999_999_999 });
    const beyond = await createAccount(actor, { name: 'Vault', opening_balance: 100_000_000_000 });

    expect(largest.body).toMatchObject({ balance: -99_999_999_999 });
    expect(beyond.status).toBe(400);
    expect(beyond.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it.each([
    ['🏠🏠', 'name_invalid'],
    ['Visa\u0000', 'name_invalid'],
    ['Untracked', 'name_reserved'],
  ])('refuses the name %j with 422 %s', async (name, code) => {
    const { actor } = await signedUpActor(app);

    const response = await createAccount(actor, { name });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'name', code }],
    });
  });

  it("refuses a name that matches another of the User's Accounts with 409 name_taken", async () => {
    const { actor } = await signedUpActor(app);
    await createAccount(actor, { name: 'Bank' });

    const response = await createAccount(actor, { name: 'bank' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'name_taken' });
  });

  it('refuses the 21st Account with 409 limit_reached', async () => {
    const { actor, userId } = await signedUpActor(app);
    const addAccount = app.get(AddAccount, { strict: false });
    for (let number = 1; number <= 20; number++) {
      await addAccount.execute({ userId, name: `Account ${number}`, openingBalance: 0 });
    }

    const response = await createAccount(actor, { name: 'One more' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({
      status: 409,
      code: 'limit_reached',
      limit: 'user_accounts',
    });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);
    const notices = app.get<PrivacyNotice[]>(PRIVACY_NOTICES, { strict: false });
    notices.push({ version: 2, markdown: 'Version 2' });
    try {
      const response = await createAccount(actor, { name: 'Bank' });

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
