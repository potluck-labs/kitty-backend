import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GroupsFrontDesk } from '../../../src/groups/application/front-desk.js';
import { RecordExpense } from '../../../src/ledger/application/record-expense.js';
import { RecordIncome } from '../../../src/ledger/application/record-income.js';
import { RecordLoanOrSettlement } from '../../../src/ledger/application/record-loan-or-settlement.js';
import { RecordTransfer } from '../../../src/ledger/application/record-transfer.js';
import type { Id } from '../../../src/shared/ids.js';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { CloseAccount } from '../../../src/users/application/close-account.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import type { Backend } from '../../support/backend.js';
import { groupWithDad } from '../../support/groups.js';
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

  /**
   * Ana and Ben, each with a Bank, and Cara in the Group Trip, and an Expense of 3690 that Ana paid
   * from hers and shares with Ben. `body` sends it again as it is.
   */
  async function trip() {
    const [one, ben, cara] = [await ana(), await ana(), await signedUpActor(app)];
    const { groupId, categoryId, memberOf } = await groupWithDad(get, [
      one.userId,
      { userId: ben.userId, firstName: 'Ben' },
      { userId: cara.userId, firstName: 'Cara' },
    ]);
    const [anaInTrip, benInTrip] = [memberOf(one.userId), memberOf(ben.userId)];
    const split = { kind: 'equal' as const, member_ids: [anaInTrip, benInTrip] };
    const { id } = await get(RecordExpense).execute({
      userId: one.userId,
      amount: 3690,
      groupId,
      categoryId,
      payerMemberId: anaInTrip,
      accountId: undefined,
      split,
      merchant: 'lidl',
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    });
    const body = {
      kind: 'expense',
      amount: 3690,
      group_id: groupId,
      category_id: categoryId,
      payer_member_id: anaInTrip,
      split,
      merchant: 'lidl',
    };
    return {
      ana: one,
      ben,
      cara,
      anaInTrip,
      benInTrip,
      caraInTrip: memberOf(cara.userId),
      id,
      body,
    };
  }

  /** The people of `trip`, and 5000 that went from Ana's Bank to Ben. `body` sends it as it is. */
  async function between(kind: 'loan' | 'settlement') {
    const people = await trip();
    const { anaInTrip: from, benInTrip: to } = people;
    const groupId = people.body.group_id;
    const { id } = await get(RecordLoanOrSettlement).execute({
      ...(kind === 'loan'
        ? { kind, lenderMemberId: from, borrowerMemberId: to }
        : { kind, payerMemberId: from, payeeMemberId: to, balance: 'shared' }),
      userId: people.ana.userId,
      amount: 5000,
      groupId,
      accountId: undefined,
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    });
    const body = {
      kind,
      amount: 5000,
      group_id: groupId,
      ...(kind === 'loan'
        ? { lender_member_id: from, borrower_member_id: to }
        : { payer_member_id: from, payee_member_id: to, balance: 'shared' }),
    };
    return { ...people, id, body };
  }

  it('edits an Expense that another Member paid with 200, and shows no Account of theirs', async () => {
    const { ben, anaInTrip, benInTrip, id, body } = await trip();
    const split = {
      kind: 'exact',
      shares: [
        { member_id: benInTrip, amount: 1000 },
        { member_id: anaInTrip, amount: 2960 },
      ],
    };

    const response = await put(
      ben.actor,
      id,
      { ...body, amount: 3960, split, merchant: 'aldi', note: 'team lunch' },
      { ifMatch: '"1"' },
    );

    expect(response.status).toBe(200);
    expect(response.headers.etag).toBe('"2"');
    expect(response.body).toEqual({
      id,
      kind: 'expense',
      revision: 2,
      group: { id: body.group_id, name: 'Trip' },
      recorded_by: { id: anaInTrip, name: 'Ana' },
      recorded_at: NOW,
      happened_at: NOW,
      happened_on: '2026-11-20',
      amount: 3960,
      note: 'team lunch',
      category: { id: body.category_id, name: 'Groceries' },
      payer: { id: anaInTrip, name: 'Ana' },
      merchant: 'aldi',
      split,
      shares: [
        { member: { id: benInTrip, name: 'Ben' }, amount: 1000 },
        { member: { id: anaInTrip, name: 'Ana' }, amount: 2960 },
      ],
      my_account: null,
      can_change: true,
      deleted_at: null,
    });
  });

  it('refuses a Member who was never on the Expense with 403 not_permitted', async () => {
    const { cara, id, body } = await trip();

    const response = await put(cara.actor, id, body, { ifMatch: '"1"' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'not_permitted' });
  });

  it('refuses anyone outside the Group of an Expense with 404 not_found', async () => {
    const [{ id, body }, other] = [await trip(), await signedUpActor(app)];

    const response = await put(other.actor, id, body, { ifMatch: '"1"' });

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses another Group with 422 validation_failed and only group_changed', async () => {
    const [{ ana: one, ben, id, body }, others] = [await trip(), await trip()];
    const own = (await get(GroupsFrontDesk).currentGroupsOf(ben.userId)).find(
      ({ isPersonal }) => isPersonal,
    );

    for (const [actor, groupId] of [
      [ben.actor, own?.id],
      [ben.actor, others.body.group_id],
      [one.actor, NO_ID],
    ] as const) {
      const response = await put(
        actor,
        id,
        { ...body, group_id: groupId, amount: 0, category_id: NO_ID },
        { ifMatch: '"1"' },
      );

      expect(response.status).toBe(422);
      expect((response.body as { errors: unknown }).errors).toEqual([
        { field: 'group_id', code: 'group_changed' },
      ]);
      expect(response.body).toMatchObject({ status: 422, code: 'validation_failed' });
    }
  });

  it('refuses an Account from a sender who is not the Payer with 422 sender_has_no_side', async () => {
    const { ben, id, body } = await trip();

    const response = await put(
      ben.actor,
      id,
      { ...body, account_id: ben.bank },
      { ifMatch: '"1"' },
    );

    expect(response.status).toBe(422);
    expect((response.body as { errors: unknown }).errors).toEqual([
      { field: 'account_id', code: 'sender_has_no_side' },
    ]);
    expect(response.body).toMatchObject({ status: 422, code: 'validation_failed' });
  });

  it.each(['loan', 'settlement'] as const)(
    'edits a %s with 200, on the Account that the other side picks',
    async (kind) => {
      const { ben, anaInTrip, benInTrip, id, body } = await between(kind);

      const response = await put(
        ben.actor,
        id,
        {
          ...body,
          amount: 5200,
          account_id: ben.bank,
          note: 'for the train',
          ...(kind === 'settlement' ? { balance: 'loan' } : {}),
        },
        { ifMatch: '"1"' },
      );

      expect(response.status).toBe(200);
      expect(response.headers.etag).toBe('"2"');
      const [one, other] = [
        { id: anaInTrip, name: 'Ana' },
        { id: benInTrip, name: 'Ben' },
      ];
      expect(response.body).toEqual({
        id,
        kind,
        revision: 2,
        group: { id: body.group_id, name: 'Trip' },
        recorded_by: one,
        recorded_at: NOW,
        happened_at: NOW,
        happened_on: '2026-11-20',
        amount: 5200,
        note: 'for the train',
        ...(kind === 'loan'
          ? { lender: one, borrower: other }
          : { payer: one, payee: other, balance: 'loan' }),
        my_account: { id: ben.bank, name: 'Bank', is_untracked: false, is_closed: false },
        can_change: true,
        deleted_at: null,
      });
    },
  );

  it.each(['loan', 'settlement'] as const)(
    'refuses a %s from a Member on neither side, before or after the edit, with 403 not_permitted',
    async (kind) => {
      const { ana: one, cara, benInTrip, caraInTrip, id, body } = await between(kind);
      const toCara =
        kind === 'loan'
          ? { lender_member_id: benInTrip, borrower_member_id: caraInTrip }
          : { payer_member_id: benInTrip, payee_member_id: caraInTrip };

      for (const [actor, sent] of [
        [cara.actor, body],
        [one.actor, { ...body, ...toCara }],
      ] as const) {
        const response = await put(actor, id, sent, { ifMatch: '"1"' });

        expect(response.status).toBe(403);
        expect(response.body).toMatchObject({ status: 403, code: 'not_permitted' });
      }
    },
  );

  it.each(['loan', 'settlement'] as const)(
    'refuses a %s from anyone outside its Group with 404 not_found',
    async (kind) => {
      const [{ id, body }, other] = [await between(kind), await signedUpActor(app)];

      const response = await put(other.actor, id, body, { ifMatch: '"1"' });

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    },
  );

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
