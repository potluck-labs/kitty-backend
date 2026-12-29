import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

const NOW = '2026-11-20T14:00:07.000Z';
/** When Ana opens her Accounts. */
const OPENED_AT = '2026-11-01T09:00:00.000Z';
/** An id that nothing has. */
const NO_ID = '019aa0b5-7c00-7000-8000-000000000000';

describe('GET /v1/transactions/{transaction_id}', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let now = NOW;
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

  function getTransaction(actor: string, transactionId: Id) {
    return callOperation(app, 'getTransaction', {
      params: { transaction_id: transactionId },
      headers: headersFor(actor),
    });
  }

  /** Ana, whose Default Account is Bank at 15000, and who also has Cash at 0. */
  async function ana() {
    const { actor, userId } = await signedUpActor(app);
    now = OPENED_AT;
    const addAccount = get(AddAccount);
    const { id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 15000 });
    const { id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    now = NOW;
    return { actor, userId, bank, cash };
  }

  /** The Group Trip of Ana, Ben, and Cara. */
  async function trip() {
    const [maker, ben, cara] = [await ana(), await signedUpActor(app), await signedUpActor(app)];
    const { groupId, categoryId, memberOf } = await groupWithDad(get, [
      maker.userId,
      { userId: ben.userId, firstName: 'Ben' },
      { userId: cara.userId, firstName: 'Cara' },
    ]);
    const members = {
      ana: { id: memberOf(maker.userId), name: 'Ana' },
      ben: { id: memberOf(ben.userId), name: 'Ben' },
      cara: { id: memberOf(cara.userId), name: 'Cara' },
    };
    return { ana: maker, ben, cara, groupId, categoryId, members };
  }

  /** That Group, with an Expense that Ana paid and all three share. */
  async function tripWithExpense({ fromCash = false } = {}) {
    const { ana: maker, ben, cara, groupId, categoryId, members } = await trip();
    const split = {
      kind: 'equal' as const,
      member_ids: [members.cara.id, members.ana.id, members.ben.id],
    };
    const { id } = await get(RecordExpense).execute({
      userId: maker.userId,
      amount: 3690,
      groupId,
      categoryId,
      payerMemberId: members.ana.id,
      accountId: fromCash ? maker.cash : undefined,
      split,
      merchant: 'lidl',
      note: 'team lunch',
      happenedAt: new Date('2026-11-20T14:00:00.000Z'),
      channel: 'telegram',
      originChatId: undefined,
    });
    /** What every Member sees of it. */
    const shown = {
      id,
      kind: 'expense',
      revision: 1,
      group: { id: groupId, name: 'Trip' },
      recorded_by: members.ana,
      recorded_at: NOW,
      happened_at: '2026-11-20T14:00:00.000Z',
      happened_on: '2026-11-20',
      amount: 3690,
      category: { id: categoryId, name: 'Groceries' },
      payer: members.ana,
      merchant: 'lidl',
      note: 'team lunch',
      split,
      shares: [members.cara, members.ana, members.ben].map((member) => ({ member, amount: 1230 })),
      can_change: true,
      deleted_at: null,
    };
    return { ana: maker, ben, cara, id, shown };
  }

  it('shows an Expense to three Members, and only the Payer an own side', async () => {
    const { ana, ben, cara, id, shown } = await tripWithExpense();

    const [toAna, toBen, toCara] = [
      await getTransaction(ana.actor, id),
      await getTransaction(ben.actor, id),
      await getTransaction(cara.actor, id),
    ];

    for (const { status, headers } of [toAna, toBen, toCara]) {
      expect(status).toBe(200);
      expect(headers.etag).toBe('"1"');
    }
    // The whole bodies, because the contract lets a leaked field through.
    const bank = { id: ana.bank, name: 'Bank', is_untracked: false, is_closed: false };
    expect(toAna.body).toEqual({ ...shown, my_account: bank });
    expect(toBen.body).toEqual({ ...shown, my_account: null });
    expect(toCara.body).toEqual({ ...shown, my_account: null });
  });

  it('shows that the Account it was paid from is now closed, to its owner only', async () => {
    const { ana, ben, id, shown } = await tripWithExpense({ fromCash: true });
    // Cash can close only at zero.
    await get(RecordTransfer).execute({
      userId: ana.userId,
      amount: 3690,
      fromAccountId: ana.bank,
      toAccountId: ana.cash,
      note: null,
      happenedAt: undefined,
    });
    await get(CloseAccount).execute({ userId: ana.userId, accountId: ana.cash });

    const [toAna, toBen] = [
      await getTransaction(ana.actor, id),
      await getTransaction(ben.actor, id),
    ];

    const cash = { id: ana.cash, name: 'Cash', is_untracked: false, is_closed: true };
    expect(toAna.body).toEqual({ ...shown, my_account: cash });
    expect(toBen.body).toEqual({ ...shown, my_account: null });
  });

  it.each([
    {
      what: 'a Loan',
      request: (ana: Id, ben: Id) =>
        ({ kind: 'loan', lenderMemberId: ana, borrowerMemberId: ben }) as const,
      shown: (ana: object, ben: object) => ({ kind: 'loan', lender: ana, borrower: ben }),
    },
    ...(['shared', 'loan'] as const).map((balance) => ({
      what: `a Settlement of the ${balance} balance`,
      request: (ana: Id, ben: Id) =>
        ({ kind: 'settlement', payerMemberId: ben, payeeMemberId: ana, balance }) as const,
      shown: (ana: object, ben: object) => ({
        kind: 'settlement',
        payer: ben,
        payee: ana,
        balance,
      }),
    })),
  ])(
    'shows $what to each side with their own Account, and to a third Member with none',
    async ({ request, shown }) => {
      const { ana, ben, cara, groupId, members } = await trip();
      const { id } = await get(RecordLoanOrSettlement).execute({
        ...request(members.ana.id, members.ben.id),
        userId: ana.userId,
        amount: 5000,
        groupId,
        accountId: ana.cash,
        note: 'for the train',
        happenedAt: new Date('2026-11-20T14:00:00.000Z'),
        channel: 'telegram',
        originChatId: undefined,
      });

      const responses = [
        await getTransaction(ana.actor, id),
        await getTransaction(ben.actor, id),
        await getTransaction(cara.actor, id),
      ];

      for (const { status, headers } of responses) {
        expect(status).toBe(200);
        expect(headers.etag).toBe('"1"');
      }
      const toAll = {
        id,
        ...shown(members.ana, members.ben),
        revision: 1,
        group: { id: groupId, name: 'Trip' },
        recorded_by: members.ana,
        recorded_at: NOW,
        happened_at: '2026-11-20T14:00:00.000Z',
        happened_on: '2026-11-20',
        amount: 5000,
        note: 'for the train',
        deleted_at: null,
      };
      const cash = { id: ana.cash, name: 'Cash', is_untracked: false, is_closed: false };
      const untracked = {
        id: expect.any(String) as string,
        name: 'Untracked',
        is_untracked: true,
        is_closed: false,
      };
      // The whole bodies, because the contract lets a leaked field through.
      expect(responses.map(({ body }) => body as unknown)).toEqual([
        { ...toAll, my_account: cash, can_change: true },
        { ...toAll, my_account: untracked, can_change: true },
        { ...toAll, my_account: null, can_change: false },
      ]);
    },
  );

  it("refuses a User outside an Expense's Group with 404 not_found", async () => {
    const { id } = await tripWithExpense();
    const { actor: other } = await signedUpActor(app);

    const response = await getTransaction(other, id);

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
  });

  it("refuses another User's Transfer and Income as it does an unknown id, with 404", async () => {
    // Ben shares a Group with Ana, and that doesn't show him what is only hers.
    const { ana, ben } = await tripWithExpense();
    const own = { userId: ana.userId, amount: 4000, note: null, happenedAt: undefined };
    const transfer = await get(RecordTransfer).execute({
      ...own,
      fromAccountId: ana.bank,
      toAccountId: ana.cash,
    });
    const income = await get(RecordIncome).execute({ ...own, accountId: undefined });

    const unknown = await getTransaction(ben.actor, NO_ID);

    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ status: 404, code: 'not_found' });
    for (const { id } of [transfer, income]) {
      expect((await getTransaction(ana.actor, id)).status).toBe(200);
      const refused = await getTransaction(ben.actor, id);
      expect(refused.status).toBe(404);
      expect(refused.body).toEqual(unknown.body);
    }
  });

  it('refuses an id that is not a UUID with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    const response = await getTransaction(actor, 'lunch');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const response = await getTransaction(newActor(), NO_ID);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () => getTransaction(actor, NO_ID));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
