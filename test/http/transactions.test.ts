import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../src/shared/ids.js';
import { AddAccount } from '../../src/users/application/add-account.js';
import { headersFor, signedUpActor } from '../support/actors.js';
import { callOperation } from '../support/api.js';
import { startApp } from '../support/app.js';
import { groupWithDad } from '../support/groups.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

/** `GET /v1/transactions/{transaction_id}` shows what the `POST` or the `PUT` before it answered. */
describe('reading a Transaction after a write', () => {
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

  /** Ana, with the Accounts Bank and Cash, and the Group Trip that she shares with Ben and Dad. */
  async function setUp() {
    const [{ actor, userId }, ben] = [await signedUpActor(app), await signedUpActor(app)];
    const addAccount = app.get(AddAccount, { strict: false });
    const { id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    const { id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    const trip = await groupWithDad(
      (token) => app.get(token, { strict: false }),
      [userId, { userId: ben.userId, firstName: 'Ben' }],
    );
    const [me, benInTrip] = [trip.memberOf(userId), trip.memberOf(ben.userId)];
    return { actor, bank, cash, trip, me, ben: benInTrip };
  }

  /** Records it, reads it, and checks that both responses are the same. */
  async function recordAndRead(actor: string, body: object) {
    const recorded = await callOperation(app, 'createTransaction', {
      headers: headersFor(actor, `tg:${actor}:${nextKey++}`),
      body,
    });
    expect(recorded.status).toBe(201);
    const read = await callOperation(app, 'getTransaction', {
      params: { transaction_id: (recorded.body as { id: Id }).id },
      headers: headersFor(actor),
    });

    expect(read.status).toBe(200);
    expect(read.body).toEqual(recorded.body);
    expect(read.headers.etag).toBe('"1"');
    expect(read.headers.etag).toBe(recorded.headers.etag);
    return read.body as unknown;
  }

  /** Records it, edits it into the second body, and checks that `GET` answers what the edit did. */
  async function editAndRead(actor: string, body: object, editedBody: object) {
    const { id } = (await recordAndRead(actor, body)) as { id: Id };
    const params = { transaction_id: id };
    const edited = await callOperation(app, 'replaceTransaction', {
      params,
      headers: { ...headersFor(actor, `tg:${actor}:${nextKey++}`), 'If-Match': '"1"' },
      body: editedBody,
    });
    expect(edited.status).toBe(200);
    const read = await callOperation(app, 'getTransaction', { params, headers: headersFor(actor) });

    expect(read.status).toBe(200);
    expect(read.body).toEqual(edited.body);
    expect(read.headers.etag).toBe('"2"');
    expect(read.headers.etag).toBe(edited.headers.etag);
    return read.body as unknown;
  }

  it('gives the same body and ETag for an Expense of each form of Split', async () => {
    const { actor, trip, me, ben } = await setUp();
    const expense = {
      kind: 'expense',
      amount: 1000,
      group_id: trip.groupId,
      category_id: trip.categoryId,
      payer_member_id: me,
      merchant: 'lidl',
      note: 'team lunch',
      // Before Bank opened, so its Postings include a correction.
      happened_at: '2026-11-20T23:30:00Z',
    };

    for (const split of [
      { kind: 'equal', member_ids: [trip.dad, ben, me] },
      {
        kind: 'exact',
        shares: [
          { member_id: ben, amount: 999 },
          { member_id: me, amount: 1 },
        ],
      },
      {
        kind: 'percent',
        shares: [
          { member_id: trip.dad, percent: 33.33 },
          { member_id: ben, percent: 66.67 },
        ],
      },
    ]) {
      const read = await recordAndRead(actor, { ...expense, split });

      expect(read).toMatchObject({ amount: 1000, happened_on: '2026-11-21', split });
    }
  });

  it('gives the same body and ETag for an Expense that another Member paid', async () => {
    const { actor, trip, me, ben } = await setUp();

    const read = await recordAndRead(actor, {
      kind: 'expense',
      amount: 1000,
      group_id: trip.groupId,
      category_id: trip.categoryId,
      payer_member_id: ben,
      split: { kind: 'equal', member_ids: [me, ben] },
    });

    expect(read).toMatchObject({ payer: { id: ben }, my_account: null, can_change: true });
  });

  it('gives the same body and ETag for a Loan and a Settlement, also from before the opening', async () => {
    const { actor, bank, trip, me, ben } = await setUp();
    const loan = {
      kind: 'loan',
      amount: 5000,
      group_id: trip.groupId,
      lender_member_id: ben,
      borrower_member_id: me,
      note: 'for the train',
    };
    const settlement = {
      kind: 'settlement',
      amount: 5000,
      group_id: trip.groupId,
      payer_member_id: me,
      payee_member_id: trip.dad,
      balance: 'loan',
    };

    for (const more of [{}, { happened_at: '2026-11-20T14:00:00Z' }]) {
      expect(await recordAndRead(actor, { ...loan, ...more })).toMatchObject({
        amount: 5000,
        lender: { id: ben },
        borrower: { id: me },
        my_account: { id: bank },
      });
      expect(await recordAndRead(actor, { ...settlement, ...more })).toMatchObject({
        amount: 5000,
        payer: { id: me },
        payee: { id: trip.dad },
        balance: 'loan',
        my_account: { id: bank },
      });
    }
  });

  it('gives the same body and ETag for a Transfer, also from before both openings', async () => {
    const { actor, bank, cash } = await setUp();
    const transfer = {
      kind: 'transfer',
      amount: 4000,
      from_account_id: bank,
      to_account_id: cash,
      note: 'for the market',
    };

    for (const body of [transfer, { ...transfer, happened_at: '2026-11-20T14:00:00Z' }]) {
      const read = await recordAndRead(actor, body);

      expect(read).toMatchObject({
        amount: 4000,
        from_account: { id: bank },
        to_account: { id: cash },
        my_account: { id: bank },
      });
    }
  });

  it('gives the same body and ETag for an Income', async () => {
    const { actor, bank } = await setUp();

    const read = await recordAndRead(actor, { kind: 'income', amount: 240000, note: 'salary' });

    expect(read).toMatchObject({ amount: 240000, account: { id: bank }, my_account: { id: bank } });
  });

  it('gives the new revision of an edited Transfer, also from before both openings', async () => {
    const { actor, bank, cash } = await setUp();
    const transfer = {
      kind: 'transfer',
      amount: 4000,
      from_account_id: bank,
      to_account_id: cash,
    };
    const edited = { ...transfer, amount: 500, from_account_id: cash, to_account_id: bank };
    const beforeBoth = { happened_at: '2026-11-20T14:00:00Z' };

    for (const [body, editedBody] of [
      [transfer, edited],
      [{ ...transfer, ...beforeBoth }, edited],
      [transfer, { ...edited, ...beforeBoth }],
    ] as const) {
      const read = await editAndRead(actor, body, editedBody);

      expect(read).toMatchObject({
        revision: 2,
        amount: 500,
        from_account: { id: cash },
        to_account: { id: bank },
        my_account: { id: cash },
      });
    }
  });

  it('gives the new revision of an edited Income', async () => {
    const { actor, cash } = await setUp();
    const income = { kind: 'income', amount: 240000 };

    const read = await editAndRead(actor, income, { ...income, account_id: cash, note: 'salary' });

    expect(read).toMatchObject({ revision: 2, note: 'salary', account: { id: cash } });
  });

  it('gives the new revision of an edited Expense, also from before the opening', async () => {
    const { actor, cash, trip, me, ben } = await setUp();
    const expense = {
      kind: 'expense',
      amount: 1000,
      group_id: trip.groupId,
      category_id: trip.categoryId,
      payer_member_id: ben,
      split: { kind: 'equal', member_ids: [me, ben, trip.dad] },
    };
    const edited = {
      ...expense,
      amount: 900,
      payer_member_id: me,
      account_id: cash,
      split: { kind: 'equal', member_ids: [trip.dad, me] },
      merchant: 'lidl',
    };
    const before = { happened_at: '2026-11-20T14:00:00Z' };

    for (const [body, editedBody, myAccount] of [
      [expense, edited, { id: cash }],
      [expense, { ...edited, ...before }, { id: cash }],
      [{ ...edited, ...before }, { ...expense, amount: 900, merchant: 'lidl' }, null],
    ] as const) {
      const read = await editAndRead(actor, body, editedBody);

      expect(read).toMatchObject({
        revision: 2,
        amount: 900,
        merchant: 'lidl',
        payer: { id: editedBody.payer_member_id },
        my_account: myAccount,
        split: editedBody.split,
      });
    }
  });

  it('shows a deleted Transaction at its last revision, and refuses every edit of it', async () => {
    const { actor, bank, cash } = await setUp();
    const income = { kind: 'income', amount: 240000 };
    const edited = { ...income, amount: 500, account_id: cash, note: 'salary' };
    const last = (await editAndRead(actor, income, edited)) as { id: Id };
    const params = { transaction_id: last.id };
    const ifMatch = (revision: number) => ({
      ...headersFor(actor, `tg:${actor}:${nextKey++}`),
      'If-Match': `"${revision}"`,
    });

    const deleted = await callOperation(app, 'deleteTransaction', { params, headers: ifMatch(2) });

    expect(deleted.status).toBe(204);
    const read = () => callOperation(app, 'getTransaction', { params, headers: headersFor(actor) });
    const afterDelete = await read();
    expect(afterDelete.status).toBe(200);
    expect(afterDelete.headers.etag).toBe('"2"');
    expect(afterDelete.body).toEqual({ ...last, deleted_at: expect.any(String) as string });
    expect(last).toMatchObject({ revision: 2, amount: 500, can_change: true, deleted_at: null });
    for (const revision of [2, 1, 3]) {
      const edit = await callOperation(app, 'replaceTransaction', {
        params,
        headers: ifMatch(revision),
        body: { ...income, account_id: bank },
      });

      expect(edit.status).toBe(409);
      expect(edit.body).toMatchObject({ status: 409, code: 'transaction_deleted' });
    }
    expect((await read()).text).toBe(afterDelete.text);
  });
});
