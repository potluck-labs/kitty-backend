import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EditTransaction } from '../../../src/ledger/application/edit-transaction.js';
import { GetTransaction } from '../../../src/ledger/application/get-transaction.js';
import { RecordExpense } from '../../../src/ledger/application/record-expense.js';
import { RecordIncome } from '../../../src/ledger/application/record-income.js';
import { RecordLoanOrSettlement } from '../../../src/ledger/application/record-loan-or-settlement.js';
import { RecordTransfer } from '../../../src/ledger/application/record-transfer.js';
import type { Id } from '../../../src/shared/ids.js';
import { AddAccount } from '../../../src/users/application/add-account.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import type { Backend } from '../../support/backend.js';
import { groupWithDad } from '../../support/groups.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

/** An id that nothing has. */
const NO_ID = '019aa0b5-7c00-7000-8000-000000000000';

describe('DELETE /v1/transactions/{transaction_id}', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
  let nextKey = 1;
  const get: Backend['get'] = (token) => app.get(token, { strict: false });

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres);
    app = await startApp({ databaseUrl: await appDatabaseUrl(postgres) });
  });

  afterAll(async () => {
    await app.close();
    await postgres.stop();
  });

  /** Sends a delete with a new `Idempotency-Key`, unless it gets one. */
  function remove(
    actor: string,
    transactionId: Id,
    { ifMatch, key = `tg:${actor}:${nextKey++}` }: { ifMatch?: string; key?: string } = {},
  ) {
    return callOperation(app, 'deleteTransaction', {
      params: { transaction_id: transactionId },
      headers: {
        ...headersFor(actor, key),
        ...(ifMatch === undefined ? {} : { 'If-Match': ifMatch }),
      },
    });
  }

  const read = (userId: Id, transactionId: Id) =>
    get(GetTransaction).execute({ userId, transactionId });

  /** Ana, Ben, and Cara share a Group. Ana paid an Expense of 900 there, and shares it with Ben. */
  async function trip() {
    const [ana, ben, cara] = [
      await signedUpActor(app),
      await signedUpActor(app),
      await signedUpActor(app),
    ];
    const { groupId, categoryId, memberOf } = await groupWithDad(get, [
      ana.userId,
      { userId: ben.userId, firstName: 'Ben' },
      { userId: cara.userId, firstName: 'Cara' },
    ]);
    const inTrip = {
      userId: ana.userId,
      groupId,
      accountId: undefined,
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    } as const;
    const [anaInTrip, benInTrip] = [memberOf(ana.userId), memberOf(ben.userId)];
    const { id: expense } = await get(RecordExpense).execute({
      ...inTrip,
      amount: 900,
      categoryId,
      payerMemberId: anaInTrip,
      split: { kind: 'equal', member_ids: [anaInTrip, benInTrip] },
      merchant: null,
    });
    return { ana, ben, cara, inTrip, anaInTrip, benInTrip, expense };
  }

  /** An Income of 100 on a new Account of this User's. */
  async function income(userId: Id): Promise<Id> {
    const account = { userId, name: 'Jar', openingBalance: 0 };
    const { id: accountId } = await get(AddAccount).execute(account);
    const fields = { amount: 100, accountId, note: null, happenedAt: undefined };
    return (await get(RecordIncome).execute({ userId, ...fields })).id;
  }

  it('deletes a Transaction of any kind with 204 and no body', async () => {
    const { ana, inTrip, anaInTrip, benInTrip, expense } = await trip();
    const { actor, userId } = ana;
    const recordBetween = get(RecordLoanOrSettlement);
    const loan = await recordBetween.execute({
      ...inTrip,
      kind: 'loan',
      amount: 500,
      lenderMemberId: anaInTrip,
      borrowerMemberId: benInTrip,
    });
    const settlement = await recordBetween.execute({
      ...inTrip,
      kind: 'settlement',
      amount: 500,
      payerMemberId: benInTrip,
      payeeMemberId: anaInTrip,
      balance: 'loan',
    });
    const addAccount = get(AddAccount);
    const { id: bank } = await addAccount.execute({ userId, name: 'Bank', openingBalance: 100 });
    const { id: cash } = await addAccount.execute({ userId, name: 'Cash', openingBalance: 0 });
    const transfer = await get(RecordTransfer).execute({
      userId,
      amount: 100,
      fromAccountId: bank,
      toAccountId: cash,
      note: null,
      happenedAt: undefined,
    });

    for (const id of [expense, loan.id, settlement.id, transfer.id, await income(userId)]) {
      const response = await remove(actor, id, { ifMatch: '"1"' });

      expect(response.status).toBe(204);
      expect(response.text).toBe('');
      expect((await read(userId, id)).deletedAt).toBeInstanceOf(Date);
    }
  });

  it('replays the 204 to a retry with the same key, and refuses another key with 409 transaction_deleted', async () => {
    const { ana, ben, expense } = await trip();
    const key = `tg:${ana.actor}:delete`;

    const first = await remove(ana.actor, expense, { ifMatch: '"1"', key });
    const retry = await remove(ana.actor, expense, { ifMatch: '"1"', key });
    const withoutIfMatch = await remove(ana.actor, expense, { key });

    expect(first.status).toBe(204);
    for (const replayed of [retry, withoutIfMatch]) {
      expect(replayed.status).toBe(204);
      expect(replayed.text).toBe('');
    }
    for (const { actor, ifMatch } of [
      { actor: ana.actor, ifMatch: '"1"' },
      { actor: ana.actor, ifMatch: '"2"' },
      { actor: ben.actor, ifMatch: '"7"' },
    ]) {
      const again = await remove(actor, expense, { ifMatch });

      expect(again.status).toBe(409);
      expect(again.body).toMatchObject({ status: 409, code: 'transaction_deleted' });
    }
  });

  it('refuses a request with no If-Match with 428 if_match_required, whatever it is for', async () => {
    const { ana, expense } = await trip();
    const deleted = await income(ana.userId);
    await remove(ana.actor, deleted, { ifMatch: '"1"' });

    for (const id of [expense, deleted, NO_ID]) {
      const response = await remove(ana.actor, id);

      expect(response.status).toBe(428);
      expect(response.body).toMatchObject({ status: 428, code: 'if_match_required' });
    }
    expect((await read(ana.userId, expense)).deletedAt).toBeNull();
  });

  it('refuses a stale If-Match with 412 revision_conflict and the current revision', async () => {
    const { actor, userId } = await signedUpActor(app);
    const id = await income(userId);
    await get(EditTransaction).execute({
      userId,
      transactionId: id,
      revision: 1,
      channel: 'telegram',
      edit: {
        kind: 'income',
        amount: 200,
        accountId: undefined,
        note: null,
        happenedAt: undefined,
      },
    });

    const stale = await remove(actor, id, { ifMatch: '"1"' });
    const right = await remove(actor, id, { ifMatch: '"2"' });

    expect(stale.status).toBe(412);
    expect(stale.body).toMatchObject({
      status: 412,
      code: 'revision_conflict',
      current_revision: 2,
    });
    expect(right.status).toBe(204);
    expect(await read(userId, id)).toMatchObject({ revision: 2, amount: 200 });
  });

  it('refuses a User outside the Group with 404 not_found, as for an unknown id, also once deleted', async () => {
    const { ana, expense } = await trip();
    const outsider = await signedUpActor(app);
    const anasIncome = await income(ana.userId);
    const unknown = await remove(outsider.actor, NO_ID, { ifMatch: '"1"' });

    expect(unknown.status).toBe(404);
    expect(unknown.body).toMatchObject({ status: 404, code: 'not_found' });
    for (const id of [expense, anasIncome]) {
      const before = await remove(outsider.actor, id, { ifMatch: '"7"' });
      await remove(ana.actor, id, { ifMatch: '"1"' });
      const after = await remove(outsider.actor, id, { ifMatch: '"1"' });

      for (const response of [before, after]) {
        expect(response.status).toBe(404);
        expect(response.body).toEqual(unknown.body);
      }
    }
  });

  it('refuses a Member who may only read it with 403 not_permitted', async () => {
    const { ana, cara, expense } = await trip();

    // Stale too, and still not permitted.
    const response = await remove(cara.actor, expense, { ifMatch: '"7"' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'not_permitted' });
    expect((await read(ana.userId, expense)).deletedAt).toBeNull();
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const response = await remove(newActor(), NO_ID, { ifMatch: '"1"' });

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { ana, expense } = await trip();

    const response = await withNoticeVersion2(app, () =>
      remove(ana.actor, expense, { ifMatch: '"1"' }),
    );

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'notice_not_accepted', current_version: 2 });
  });
});
