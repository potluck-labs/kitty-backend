import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { CloseAccount } from '../../../src/users/application/close-account.js';
import { headersFor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { fixedClock } from '../../support/fakes.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const NOW = '2026-11-20T14:00:07.000Z';
/** An id that nothing has. */
const NO_ID = '019aa0b5-7c00-7000-8000-000000000000';

describe('POST /v1/transactions', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({
      databaseUrl: await appDatabaseUrl(postgres),
      clock: fixedClock(new Date(NOW)),
    });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** A new User with a Bank Account, which is their Default Account, and Cash. */
  async function ana() {
    const { actor, userId } = await signedUpActor(app);
    const addAccount = app.get(AddAccount, { strict: false });
    const { id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    const { id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    return { actor, userId, bank, cash };
  }

  /** Sends the actor's request, with an `Idempotency-Key` of its own unless one is given. */
  function createTransaction(
    actor: string,
    body: object,
    idempotencyKey = `tg:${actor}:${nextKey++}`,
  ) {
    return callOperation(app, 'createTransaction', {
      headers: headersFor(actor, idempotencyKey),
      body,
    });
  }

  it('records an Income with 201 and the ETag of revision 1', async () => {
    const { actor, bank } = await ana();

    const response = await createTransaction(actor, {
      kind: 'income',
      amount: 240000,
      account_id: bank,
      note: 'salary november',
      happened_at: '2026-11-20T14:00:00Z',
    });

    expect(response.status).toBe(201);
    expect(response.headers.etag).toBe('"1"');
    const account = { id: bank, name: 'Bank', is_untracked: false, is_closed: false };
    // The whole body, because the contract lets an Income through with a `group` it must not have.
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      kind: 'income',
      revision: 1,
      recorded_by: null,
      recorded_at: NOW,
      happened_at: '2026-11-20T14:00:00.000Z',
      happened_on: '2026-11-20',
      amount: 240000,
      note: 'salary november',
      account,
      my_account: account,
      can_change: true,
      deleted_at: null,
    });
  });

  it('records an Income of only an amount, now and into the Default Account', async () => {
    const { actor, bank } = await ana();

    const response = await createTransaction(actor, { kind: 'income', amount: 1 });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ happened_at: NOW, note: null, account: { id: bank } });
  });

  it('records the maximum amount, and refuses one cent more with 400 invalid_request', async () => {
    const { actor } = await ana();

    const maximum = await createTransaction(actor, { kind: 'income', amount: 99_999_999_999 });
    const above = await createTransaction(actor, { kind: 'income', amount: 100_000_000_000 });

    expect(maximum.status).toBe(201);
    expect(maximum.body).toMatchObject({ amount: 99_999_999_999 });
    expect(above.status).toBe(400);
    expect(above.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  // The contract's schema lets all of these through. After white space, JavaScript reads the year
  // 49 as 2049 and the year 50 as 1950.
  it.each([
    { what: 'a space for the T', sent: '0050-06-01 00:00:00Z', year: '0050' },
    { what: 'a tab for the T', sent: '0050-06-01\t00:00:00Z', year: '0050' },
    { what: 'a space and an offset', sent: '0049-06-01 02:00:00+0200', year: '0049' },
    { what: 'a lower-case t and z', sent: '0050-06-01t00:00:00z', year: '0050' },
  ])('keeps the year of a time with $what', async ({ sent, year }) => {
    const { actor } = await ana();

    const response = await createTransaction(actor, {
      kind: 'income',
      amount: 240000,
      happened_at: sent,
    });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      happened_at: `${year}-06-01T00:00:00.000Z`,
      happened_on: `${year}-06-01`,
    });
  });

  it('replays the first response to a retry with the same key and body, its ETag included', async () => {
    const { actor } = await ana();
    const income = { kind: 'income', amount: 240000 };
    const key = `tg:${actor}:retry`;

    const first = await createTransaction(actor, income, key);
    const retry = await createTransaction(actor, income, key);

    expect(first.status).toBe(201);
    expect(retry.status).toBe(201);
    expect(retry.text).toBe(first.text);
    expect(retry.headers.etag).toBe('"1"');
  });

  it('records a Transfer with 201 and the ETag of revision 1', async () => {
    const { actor, bank, cash } = await ana();

    const response = await createTransaction(actor, {
      kind: 'transfer',
      amount: 4000,
      from_account_id: bank,
      to_account_id: cash,
      note: 'for the market',
      happened_at: '2026-11-20T14:00:00Z',
    });

    expect(response.status).toBe(201);
    expect(response.headers.etag).toBe('"1"');
    const fromAccount = { id: bank, name: 'Bank', is_untracked: false, is_closed: false };
    // The whole body, because the contract lets a Transfer through with a `group` it must not have.
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      kind: 'transfer',
      revision: 1,
      recorded_by: null,
      recorded_at: NOW,
      happened_at: '2026-11-20T14:00:00.000Z',
      happened_on: '2026-11-20',
      amount: 4000,
      note: 'for the market',
      from_account: fromAccount,
      to_account: { id: cash, name: 'Cash', is_untracked: false, is_closed: false },
      my_account: fromAccount,
      can_change: true,
      deleted_at: null,
    });
  });

  it('refuses every field that breaks a rule with 422 validation_failed', async () => {
    const { actor } = await signedUpActor(app);

    const response = await createTransaction(actor, {
      kind: 'income',
      amount: 0,
      note: 'n'.repeat(201),
      happened_at: '2026-11-20T14:05:08Z',
    });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({ status: 422, code: 'validation_failed' });
    const { errors } = response.body as { errors: unknown[] };
    expect(errors).toHaveLength(4);
    expect(errors).toEqual(
      expect.arrayContaining([
        { field: 'amount', code: 'amount_not_positive' },
        { field: 'note', code: 'note_too_long' },
        { field: 'happened_at', code: 'happened_at_in_future' },
        { field: 'account_id', code: 'no_account' },
      ]),
    );
  });

  it("refuses another User's Account with 404 not_found", async () => {
    const [{ actor }, ben] = [await ana(), await ana()];

    const response = await createTransaction(actor, {
      kind: 'income',
      amount: 240000,
      account_id: ben.bank,
    });

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a Closed Account with 409 account_closed', async () => {
    const { actor, userId, cash } = await ana();
    await app.get(CloseAccount, { strict: false }).execute({ userId, accountId: cash });

    const response = await createTransaction(actor, {
      kind: 'income',
      amount: 240000,
      account_id: cash,
    });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'account_closed' });
  });

  // The contract's schema lets all of these through, but the backend can't store them.
  it.each([
    { what: 'a Note with a NUL character', field: { note: 'salary\u0000' } },
    { what: 'a Note with half of a surrogate pair', field: { note: 'salary \ud83d' } },
    { what: 'a leap second', field: { happened_at: '2016-12-31T23:59:60Z' } },
    { what: 'an offset with no minutes', field: { happened_at: '2026-11-20T14:00:00+01' } },
    {
      what: 'an offset with no minutes after a space',
      field: { happened_at: '2026-11-20 14:00:00+01' },
    },
    { what: 'the year 0', field: { happened_at: '0000-06-01T00:00:00Z' } },
    { what: 'the year 0 with a lower-case t', field: { happened_at: '0000-06-01t00:00:00z' } },
    { what: 'the year 0 with a space', field: { happened_at: '0000-06-01 00:00:00Z' } },
    { what: 'the year 0 with a tab', field: { happened_at: '0000-06-01\t00:00:00Z' } },
  ])('refuses $what with 400 invalid_request', async ({ field }) => {
    const { actor } = await ana();

    const response = await createTransaction(actor, { kind: 'income', amount: 240000, ...field });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await ana();

    const response = await withNoticeVersion2(app, () =>
      createTransaction(actor, { kind: 'income', amount: 240000 }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });

  // Each kind goes from this list with the ticket that builds it. Not through `callOperation`,
  // because the contract has no 500 for this operation.
  it.each([
    {
      kind: 'expense',
      group_id: NO_ID,
      category_id: NO_ID,
      payer_member_id: NO_ID,
      split: { kind: 'equal', member_ids: [NO_ID] },
    },
    { kind: 'loan', group_id: NO_ID, lender_member_id: NO_ID, borrower_member_id: NO_ID },
    {
      kind: 'settlement',
      group_id: NO_ID,
      payer_member_id: NO_ID,
      payee_member_id: NO_ID,
      balance: 'shared',
    },
  ])('answers the kind $kind, which is not built yet, with 500', async (transaction) => {
    const { actor } = await signedUpActor(app);

    const response = await request(app.getHttpServer())
      .post('/v1/transactions')
      .set(headersFor(actor, `tg:${actor}:${nextKey++}`))
      .send({ ...transaction, amount: 240000 });

    expect(response.status).toBe(500);
    expect(response.body).toMatchObject({ status: 500, code: 'internal_error' });
  });
});
