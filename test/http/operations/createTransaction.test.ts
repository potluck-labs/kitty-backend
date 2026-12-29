import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { CloseAccount } from '../../../src/users/application/close-account.js';
import { GetDirectory } from '../../../src/users/application/get-directory.js';
import { headersFor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import { groupWithDad } from '../../support/groups.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

const NOW = '2026-11-20T14:00:07.000Z';
/** When Ana opens her Accounts, so a Transaction of 20 November needs no correction (ADR 0012). */
const OPENED_AT = '2026-11-01T09:00:00.000Z';
/** An id that nothing has. */
const NO_ID = '019aa0b5-7c00-7000-8000-000000000000';

describe('POST /v1/transactions', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let now = NOW;
  let nextKey = 1;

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

  /** A new User with a Bank Account, which is their Default Account, and Cash. */
  async function ana() {
    const { actor, userId } = await signedUpActor(app);
    const addAccount = app.get(AddAccount, { strict: false });
    now = OPENED_AT;
    const { id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    const { id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    now = NOW;
    return { actor, userId, bank, cash };
  }

  /**
   * An Expense of 450 on Eating out in this User's Personal Group, with every field it must have,
   * and the ids it names.
   */
  async function personalExpense(userId: string) {
    const { groups } = await app
      .get(GetDirectory, { strict: false })
      .execute({ userId, channel: 'telegram' });
    const [group] = groups;
    const me = group?.members.find(({ isMe }) => isMe)?.id ?? '';
    const category = group?.categories.find(({ name }) => name === 'Eating out')?.id ?? '';
    return {
      me,
      category,
      group: group?.id ?? '',
      expense: {
        kind: 'expense',
        amount: 450,
        group_id: group?.id,
        category_id: category,
        payer_member_id: me,
        split: { kind: 'equal', member_ids: [me] },
      },
    };
  }

  /** Ana, and the Group Trip that she made, with Ben and the Placeholder Member Dad. */
  async function tripWithBen() {
    const [{ actor, userId, bank, cash }, ben] = [await ana(), await ana()];
    const trip = await groupWithDad(
      (token) => app.get(token, { strict: false }),
      [userId, { userId: ben.userId, firstName: 'Ben' }],
    );
    const [anaInTrip, benInTrip] = [trip.memberOf(userId), trip.memberOf(ben.userId)];
    return { actor, bank, cash, trip, anaInTrip, benInTrip };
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

  it('records an Expense with 201 and the ETag of revision 1', async () => {
    const { actor, userId, cash } = await ana();
    const { me, category, group, expense } = await personalExpense(userId);

    const response = await createTransaction(actor, {
      ...expense,
      account_id: cash,
      merchant: 'lidl',
      note: 'team lunch',
      happened_at: '2026-11-20T14:00:00Z',
      origin_chat_id: '123456',
    });

    expect(response.status).toBe(201);
    expect(response.headers.etag).toBe('"1"');
    const member = { id: me, name: 'Ana' };
    // The whole body, so it shows nothing of a Member, a Group, or a Category but its id and name.
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      kind: 'expense',
      revision: 1,
      group: { id: group, name: 'Personal' },
      recorded_by: member,
      recorded_at: NOW,
      happened_at: '2026-11-20T14:00:00.000Z',
      happened_on: '2026-11-20',
      amount: 450,
      category: { id: category, name: 'Eating out' },
      payer: member,
      merchant: 'lidl',
      note: 'team lunch',
      split: { kind: 'equal', member_ids: [me] },
      shares: [{ member, amount: 450 }],
      my_account: { id: cash, name: 'Cash', is_untracked: false, is_closed: false },
      can_change: true,
      deleted_at: null,
    });
  });

  it('records an Expense that three Members share, with the Payer and every Share', async () => {
    const { actor, bank, trip, anaInTrip, benInTrip } = await tripWithBen();
    const split = { kind: 'equal', member_ids: [anaInTrip, benInTrip, trip.dad] };

    const response = await createTransaction(actor, {
      kind: 'expense',
      amount: 3690,
      group_id: trip.groupId,
      category_id: trip.categoryId,
      payer_member_id: anaInTrip,
      split,
      happened_at: '2026-11-20T14:00:00Z',
    });

    expect(response.status).toBe(201);
    expect(response.headers.etag).toBe('"1"');
    const payer = { id: anaInTrip, name: 'Ana' };
    // The whole body, so it shows no Account but the sender's own.
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      kind: 'expense',
      revision: 1,
      group: { id: trip.groupId, name: 'Trip' },
      recorded_by: payer,
      recorded_at: NOW,
      happened_at: '2026-11-20T14:00:00.000Z',
      happened_on: '2026-11-20',
      amount: 3690,
      category: { id: trip.categoryId, name: 'Groceries' },
      payer,
      merchant: null,
      note: null,
      split,
      shares: [
        { member: payer, amount: 1230 },
        { member: { id: benInTrip, name: 'Ben' }, amount: 1230 },
        { member: { id: trip.dad, name: 'Dad' }, amount: 1230 },
      ],
      my_account: { id: bank, name: 'Bank', is_untracked: false, is_closed: false },
      can_change: true,
      deleted_at: null,
    });
  });

  it('records an Expense that another Member paid, with no Account of the sender or the Payer', async () => {
    const { actor, trip, anaInTrip, benInTrip } = await tripWithBen();
    const split = { kind: 'equal', member_ids: [anaInTrip, benInTrip, trip.dad] };

    const response = await createTransaction(actor, {
      kind: 'expense',
      amount: 3690,
      group_id: trip.groupId,
      category_id: trip.categoryId,
      payer_member_id: benInTrip,
      split,
      happened_at: '2026-11-20T14:00:00Z',
    });

    expect(response.status).toBe(201);
    expect(response.headers.etag).toBe('"1"');
    const [recordedBy, payer] = [
      { id: anaInTrip, name: 'Ana' },
      { id: benInTrip, name: 'Ben' },
    ];
    // The whole body, so it shows nothing of the Payer's Account.
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      kind: 'expense',
      revision: 1,
      group: { id: trip.groupId, name: 'Trip' },
      recorded_by: recordedBy,
      recorded_at: NOW,
      happened_at: '2026-11-20T14:00:00.000Z',
      happened_on: '2026-11-20',
      amount: 3690,
      category: { id: trip.categoryId, name: 'Groceries' },
      payer,
      merchant: null,
      note: null,
      split,
      shares: [
        { member: recordedBy, amount: 1230 },
        { member: payer, amount: 1230 },
        { member: { id: trip.dad, name: 'Dad' }, amount: 1230 },
      ],
      my_account: null,
      can_change: true,
      deleted_at: null,
    });
  });

  it('refuses an Account of the sender when another Member paid with 422 validation_failed', async () => {
    const { actor, bank, trip, anaInTrip, benInTrip } = await tripWithBen();

    const response = await createTransaction(actor, {
      kind: 'expense',
      amount: 3690,
      group_id: trip.groupId,
      category_id: trip.categoryId,
      payer_member_id: benInTrip,
      account_id: bank,
      split: { kind: 'equal', member_ids: [anaInTrip, benInTrip] },
    });

    expect(response.status).toBe(422);
    expect(response.body).toMatchObject({
      status: 422,
      code: 'validation_failed',
      errors: [{ field: 'account_id', code: 'sender_has_no_side' }],
    });
  });

  it('records an Expense of only the fields it must have, now and from Untracked money', async () => {
    const { actor, userId } = await signedUpActor(app);
    const { expense } = await personalExpense(userId);

    const response = await createTransaction(actor, expense);

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({
      happened_at: NOW,
      merchant: null,
      note: null,
      my_account: { name: 'Untracked', is_untracked: true },
    });
  });

  it('returns a Merchant of any length as typed', async () => {
    const { actor, userId } = await ana();
    const { expense } = await personalExpense(userId);
    const merchant = ` Lidl  ${'é'.repeat(300)} `;

    const response = await createTransaction(actor, { ...expense, merchant });

    expect(response.status).toBe(201);
    expect(response.body).toMatchObject({ merchant });
  });

  // The contract's schema allows more fields in a Split than the ones it names. Postgres can't
  // store a NUL character in any of them.
  it.each([
    {
      kind: 'equal',
      splitOf: (me: string) => ({ member_ids: [me] }),
      extra: { shares: 'none\u0000' },
    },
    {
      kind: 'exact',
      splitOf: (me: string, more: object = {}) => ({
        shares: [{ member_id: me, amount: 450, ...more }],
      }),
      extra: { member_ids: 'none\u0000' },
    },
    {
      kind: 'percent',
      splitOf: (me: string, more: object = {}) => ({
        shares: [{ member_id: me, percent: 100, ...more }],
      }),
      extra: { member_ids: 'none\u0000' },
    },
  ])(
    'returns the $kind Split as sent, with only the fields the contract names',
    async ({ kind, splitOf, extra }) => {
      const { actor, userId } = await ana();
      const { me, expense } = await personalExpense(userId);

      const response = await createTransaction(actor, {
        ...expense,
        split: { kind, ...splitOf(me, { name: 'Ana\u0000' }), ...extra },
      });

      expect(response.status).toBe(201);
      expect((response.body as { split: unknown }).split).toEqual({ kind, ...splitOf(me) });
      expect(response.body).toMatchObject({ shares: [{ member: { id: me }, amount: 450 }] });
    },
  );

  // The first two are text that Postgres can't store. The last one is no plain UUID.
  it.each([
    { what: 'a Merchant with a NUL character', field: { merchant: 'lidl\u0000' } },
    { what: 'a Merchant with half of a surrogate pair', field: { merchant: 'lidl \ud83d' } },
    { what: 'a Category id written as a URN', field: { category_id: `urn:uuid:${NO_ID}` } },
  ])('refuses an Expense with $what with 400 invalid_request', async ({ field }) => {
    const { actor, userId } = await ana();
    const { expense } = await personalExpense(userId);

    const response = await createTransaction(actor, { ...expense, ...field });

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it("refuses an Expense with another User's Category with 404 not_found", async () => {
    const [{ actor, userId }, ben] = [await ana(), await ana()];
    const { expense } = await personalExpense(userId);
    const { category } = await personalExpense(ben.userId);

    const response = await createTransaction(actor, { ...expense, category_id: category });

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it('refuses an Expense with others as its Payer and in its Split with 422 validation_failed', async () => {
    const { actor, userId } = await ana();
    const { expense } = await personalExpense(userId);

    const response = await createTransaction(actor, {
      ...expense,
      payer_member_id: NO_ID,
      split: { kind: 'equal', member_ids: [NO_ID] },
    });

    expect(response.status).toBe(422);
    const { code, errors } = response.body as { code: string; errors: unknown[] };
    expect(code).toBe('validation_failed');
    expect(errors).toHaveLength(2);
    expect(errors).toEqual(
      expect.arrayContaining([
        { field: 'payer_member_id', code: 'member_not_in_group' },
        { field: 'split', code: 'member_not_in_group' },
      ]),
    );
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

  // The whole bodies, because the contract lets a leaked field through.
  it('records a Loan of the sender with 201 and the ETag of revision 1', async () => {
    const { actor, bank, trip, anaInTrip, benInTrip } = await tripWithBen();

    const response = await createTransaction(actor, {
      kind: 'loan',
      amount: 5000,
      group_id: trip.groupId,
      lender_member_id: anaInTrip,
      borrower_member_id: benInTrip,
      note: 'for the train',
      happened_at: '2026-11-20T14:00:00Z',
      origin_chat_id: '123456',
    });

    expect(response.status).toBe(201);
    expect(response.headers.etag).toBe('"1"');
    const lender = { id: anaInTrip, name: 'Ana' };
    expect(response.body).toEqual({
      id: expect.any(String) as string,
      kind: 'loan',
      revision: 1,
      group: { id: trip.groupId, name: 'Trip' },
      recorded_by: lender,
      recorded_at: NOW,
      happened_at: '2026-11-20T14:00:00.000Z',
      happened_on: '2026-11-20',
      amount: 5000,
      note: 'for the train',
      lender,
      borrower: { id: benInTrip, name: 'Ben' },
      my_account: { id: bank, name: 'Bank', is_untracked: false, is_closed: false },
      can_change: true,
      deleted_at: null,
    });
  });

  it.each(['shared', 'loan'])(
    'records a Settlement of the %s balance that a Placeholder Member paid with 201',
    async (balance) => {
      const { actor, cash, trip, anaInTrip } = await tripWithBen();

      const response = await createTransaction(actor, {
        kind: 'settlement',
        amount: 5000,
        group_id: trip.groupId,
        payer_member_id: trip.dad,
        payee_member_id: anaInTrip,
        balance,
        account_id: cash,
        happened_at: '2026-11-20T14:00:00Z',
      });

      expect(response.status).toBe(201);
      expect(response.headers.etag).toBe('"1"');
      const payee = { id: anaInTrip, name: 'Ana' };
      expect(response.body).toEqual({
        id: expect.any(String) as string,
        kind: 'settlement',
        revision: 1,
        group: { id: trip.groupId, name: 'Trip' },
        recorded_by: payee,
        recorded_at: NOW,
        happened_at: '2026-11-20T14:00:00.000Z',
        happened_on: '2026-11-20',
        amount: 5000,
        note: null,
        payer: { id: trip.dad, name: 'Dad' },
        payee,
        balance,
        my_account: { id: cash, name: 'Cash', is_untracked: false, is_closed: false },
        can_change: true,
        deleted_at: null,
      });
    },
  );

  describe.each([
    {
      fields: { kind: 'loan', amount: 450 },
      from: 'lender_member_id',
      to: 'borrower_member_id',
    },
    {
      fields: { kind: 'settlement', amount: 450, balance: 'shared' },
      from: 'payer_member_id',
      to: 'payee_member_id',
    },
  ])('with the kind $fields.kind', ({ fields, from, to }) => {
    it('refuses the sender on both sides with 422 validation_failed', async () => {
      const { actor, userId } = await ana();
      const { me, group } = await personalExpense(userId);

      const response = await createTransaction(actor, {
        ...fields,
        group_id: group,
        [from]: me,
        [to]: me,
      });

      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({
        code: 'validation_failed',
        errors: [{ field: to, code: 'same_member' }],
      });
    });

    it('refuses a Member who is not in the Group with 422 validation_failed', async () => {
      const { actor, userId } = await ana();
      const { me, group } = await personalExpense(userId);

      const response = await createTransaction(actor, {
        ...fields,
        group_id: group,
        [from]: NO_ID,
        [to]: me,
      });

      expect(response.status).toBe(422);
      expect(response.body).toMatchObject({
        code: 'validation_failed',
        errors: [{ field: from, code: 'member_not_in_group' }],
      });
    });

    it('refuses a sender who is on neither side with 403 not_permitted', async () => {
      const [{ actor, userId }, ben, dan] = [await ana(), await ana(), await ana()];
      const trip = await groupWithDad(
        (token) => app.get(token, { strict: false }),
        [
          userId,
          { userId: ben.userId, firstName: 'Ben' },
          { userId: dan.userId, firstName: 'Dan' },
        ],
      );

      const response = await createTransaction(actor, {
        ...fields,
        group_id: trip.groupId,
        [from]: trip.memberOf(ben.userId),
        [to]: trip.memberOf(dan.userId),
      });

      expect(response.status).toBe(403);
      expect(response.body).toMatchObject({ status: 403, code: 'not_permitted' });
    });
  });
});
