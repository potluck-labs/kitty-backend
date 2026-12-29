import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordIncome } from '../../../src/ledger/application/record-income.js';
import { RecordTransfer } from '../../../src/ledger/application/record-transfer.js';
import type { Id } from '../../../src/shared/ids.js';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { CloseAccount } from '../../../src/users/application/close-account.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import type { Backend } from '../../support/backend.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

/** When Ana records the Transactions. */
const NOW = '2026-11-20T14:00:07.000Z';
/** When she opens her Accounts, so a Transaction of 20 November needs no correction (ADR 0012). */
const OPENED_AT = '2026-11-01T09:00:00.000Z';
/** An id that nothing has. */
const NO_ID = '019aa0b5-7c00-7000-8000-000000000000';

describe('PUT /v1/transactions/{transaction_id}', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let now = NOW;
  let nextKey = 1;
  const get: Backend['get'] = (token) => app.get(token, { strict: false });

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({
      databaseUrl: await appDatabaseUrl(postgres),
      clock: { now: () => new Date(now) },
    });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Sends an edit with a new `Idempotency-Key`, unless it gets one. */
  function put(
    actor: string,
    transactionId: Id,
    body: object,
    { ifMatch, key = `tg:${actor}:${nextKey++}` }: { ifMatch?: string; key?: string } = {},
  ) {
    return callOperation(app, 'replaceTransaction', {
      params: { transaction_id: transactionId },
      headers: {
        ...headersFor(actor, key),
        ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }),
      },
      body,
    });
  }

  /** Ana, with a Transfer of 4000 from Bank to Cash and an Income of 240000 on Bank. */
  async function ana() {
    const { actor, userId } = await signedUpActor(app);
    now = OPENED_AT;
    const addAccount = get(AddAccount);
    const { id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    const { id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    now = NOW;
    const own = { userId, note: null, happenedAt: undefined };
    const { id: transfer } = await get(RecordTransfer).execute({
      ...own,
      amount: 4000,
      fromAccountId: bank,
      toAccountId: cash,
    });
    const { id: income } = await get(RecordIncome).execute({
      ...own,
      amount: 240000,
      accountId: undefined,
    });
    return {
      actor,
      userId,
      bank,
      cash,
      transfer,
      income,
      transferBody: {
        kind: 'transfer',
        amount: 4500,
        from_account_id: bank,
        to_account_id: cash,
      },
    };
  }

  it('edits a Transfer with 200 and the ETag of revision 2', async () => {
    const { actor, bank, cash, transfer } = await ana();

    const response = await put(
      actor,
      transfer,
      {
        kind: 'transfer',
        amount: 4500,
        from_account_id: cash,
        to_account_id: bank,
        note: 'for the market',
        happened_at: '2026-11-19T23:30:00+00:00',
      },
      { ifMatch: '"1"' },
    );

    expect(response.status).toBe(200);
    expect(response.headers.etag).toBe('"2"');
    const open = { is_untracked: false, is_closed: false };
    expect(response.body).toEqual({
      id: transfer,
      kind: 'transfer',
      revision: 2,
      recorded_by: null,
      recorded_at: NOW,
      happened_at: '2026-11-19T23:30:00.000Z',
      happened_on: '2026-11-20',
      amount: 4500,
      note: 'for the market',
      from_account: { id: cash, name: 'Cash', ...open },
      to_account: { id: bank, name: 'Bank', ...open },
      my_account: { id: cash, name: 'Cash', ...open },
      can_change: true,
      deleted_at: null,
    });
  });

  it('edits an Income with 200, on the Account it names', async () => {
    const { actor, cash, income } = await ana();

    const response = await put(
      actor,
      income,
      { kind: 'income', amount: 250000, account_id: cash },
      { ifMatch: '"1"' },
    );

    expect(response.status).toBe(200);
    expect(response.headers.etag).toBe('"2"');
    expect(response.body).toMatchObject({
      revision: 2,
      amount: 250000,
      happened_at: NOW,
      account: { id: cash },
    });
  });

  it('replays the first response to a retry with the same key, its ETag included', async () => {
    const { actor, transfer, transferBody } = await ana();
    const key = `tg:${actor}:edit`;

    const first = await put(actor, transfer, transferBody, { ifMatch: '"1"', key });
    // Its revision isn't the current one any more, and the stored response still comes first.
    const retry = await put(actor, transfer, transferBody, { ifMatch: '"1"', key });
    const withoutIfMatch = await put(actor, transfer, transferBody, { key });

    expect(first.status).toBe(200);
    for (const replayed of [retry, withoutIfMatch]) {
      expect(replayed.status).toBe(200);
      expect(replayed.text).toBe(first.text);
      expect(replayed.headers.etag).toBe('"2"');
    }
    const next = await put(actor, transfer, transferBody, { ifMatch: '"2"' });
    expect(next.headers.etag).toBe('"3"');
  });

  it('refuses a request with no If-Match with 428 if_match_required, also for an unknown id', async () => {
    const { actor, transfer, transferBody } = await ana();

    for (const id of [transfer, NO_ID]) {
      const response = await put(actor, id, transferBody);

      expect(response.status).toBe(428);
      expect(response.body).toMatchObject({ status: 428, code: 'if_match_required' });
    }
  });

  it('refuses a stale If-Match with 412 revision_conflict and the current revision', async () => {
    const { actor, transfer, transferBody } = await ana();
    await put(actor, transfer, transferBody, { ifMatch: '"1"' });

    const response = await put(actor, transfer, transferBody, { ifMatch: '"1"' });

    expect(response.status).toBe(412);
    expect(response.headers.etag).not.toBe('"2"');
    expect(response.body).toMatchObject({
      status: 412,
      code: 'revision_conflict',
      current_revision: 2,
    });
  });

  it.each(['1', 'W/"1"', '*', '"0"'])(
    'refuses the If-Match %s, which no ETag has, with 400 invalid_request',
    async (ifMatch) => {
      const { actor } = await signedUpActor(app);

      const response = await put(actor, NO_ID, { kind: 'income', amount: 100 }, { ifMatch });

      expect(response.status).toBe(400);
      expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
    },
  );

  it('refuses another User with 404 not_found, as for an unknown id', async () => {
    const [{ transfer, income, transferBody }, ben] = [await ana(), await ana()];
    const unknown = await put(ben.actor, NO_ID, transferBody, { ifMatch: '"1"' });

    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ status: 404, code: 'not_found' });
    for (const id of [transfer, income]) {
      // Stale too, and still not found.
      const response = await put(ben.actor, id, transferBody, { ifMatch: '"7"' });

      expect(response.status).toBe(404);
      expect(response.body).toEqual(unknown.body);
    }
  });

  it('refuses a body of another kind with 422 validation_failed and only kind_changed', async () => {
    const { actor, userId, income, transferBody } = await ana();
    const expense = {
      kind: 'expense',
      amount: 0,
      group_id: NO_ID,
      category_id: NO_ID,
      payer_member_id: NO_ID,
      split: { kind: 'equal', member_ids: [NO_ID] },
    };
    const settlement = {
      kind: 'settlement',
      amount: 100,
      group_id: NO_ID,
      payer_member_id: userId,
      payee_member_id: NO_ID,
      balance: 'shared',
    };

    for (const body of [{ ...transferBody, amount: 0 }, expense, settlement]) {
      const response = await put(actor, income, body, { ifMatch: '"1"' });

      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({
        code: 'validation_failed',
        errors: [{ field: 'kind', code: 'kind_changed' }],
      });
    }
  });

  it('refuses every field that breaks a rule with 422 validation_failed', async () => {
    const { actor, bank, transfer } = await ana();

    const response = await put(
      actor,
      transfer,
      {
        kind: 'transfer',
        amount: 0,
        from_account_id: bank,
        to_account_id: bank,
        note: 'n'.repeat(201),
        happened_at: '2026-11-21T14:00:00Z',
      },
      { ifMatch: '"1"' },
    );

    expect(response.status).toBe(422);
    const { code, errors } = response.body as { code: string; errors: unknown[] };
    expect(code).toBe('validation_failed');
    expect(errors).toHaveLength(4);
    expect(errors).toEqual(
      expect.arrayContaining([
        { field: 'amount', code: 'amount_not_positive' },
        { field: 'note', code: 'note_too_long' },
        { field: 'happened_at', code: 'happened_at_in_future' },
        { field: 'to_account_id', code: 'same_account' },
      ]),
    );
  });

  it("refuses another User's Account with 404 not_found", async () => {
    const [{ actor, transfer, transferBody }, ben] = [await ana(), await ana()];

    const response = await put(
      actor,
      transfer,
      { ...transferBody, to_account_id: ben.cash },
      { ifMatch: '"1"' },
    );

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses a Closed Account with 409 account_closed', async () => {
    const { actor, userId, bank, cash, transfer, transferBody } = await ana();
    // Cash can close only at zero.
    await get(RecordTransfer).execute({
      userId,
      amount: 4000,
      fromAccountId: cash,
      toAccountId: bank,
      note: null,
      happenedAt: undefined,
    });
    await get(CloseAccount).execute({ userId, accountId: cash });

    const response = await put(actor, transfer, transferBody, { ifMatch: '"1"' });

    expect(response.status).toBe(409);
    expect(response.body).toMatchObject({ status: 409, code: 'account_closed' });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const response = await put(
      newActor(),
      NO_ID,
      { kind: 'income', amount: 100 },
      { ifMatch: '"1"' },
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, transfer, transferBody } = await ana();

    const response = await withNoticeVersion2(app, () =>
      put(actor, transfer, transferBody, { ifMatch: '"1"' }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
