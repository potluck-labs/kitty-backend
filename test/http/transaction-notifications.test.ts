import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CreateChatLinkCode } from '../../src/groups/application/create-chat-link-code.js';
import { LinkChat } from '../../src/groups/application/link-chat.js';
import type { Id } from '../../src/shared/ids.js';
import type { Backend } from '../support/backend.js';
import { headersFor, signedUpActor } from '../support/actors.js';
import { callOperation } from '../support/api.js';
import { startApp } from '../support/app.js';
import { groupWithDad } from '../support/groups.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

interface Pulled {
  type: string;
  data: { transaction?: { id: Id }; current?: { id: Id } };
}

/**
 * `GET /v1/notifications` hands out what a write under `/v1/transactions` wrote for the others.
 * `callOperation` checks each of them against the YAML.
 */
describe('Notifications after recording, editing, or deleting a Transaction', () => {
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

  /** The Group Trip of Ana, Ben, Cara, and Dad, which is linked to this chat. */
  async function tripInChat(chatId: string) {
    const [ana, ben, cara] = [
      await signedUpActor(app),
      await signedUpActor(app),
      await signedUpActor(app),
    ];
    const { userId } = ana;
    const { groupId, categoryId, memberOf } = await groupWithDad(get, [
      userId,
      { userId: ben.userId, firstName: 'Ben' },
      { userId: cara.userId, firstName: 'Cara' },
    ]);
    const { code: linkCode } = await get(CreateChatLinkCode).execute({
      userId,
      channel: 'telegram',
      groupId,
    });
    await get(LinkChat).execute({ userId, channel: 'telegram', linkCode, chatId, title: 'Trip' });
    const members = {
      ana: memberOf(userId),
      ben: memberOf(ben.userId),
      cara: memberOf(cara.userId),
    };
    /** Ana records a Transaction in the Group. */
    const record = async (body: object) => {
      const recorded = await callOperation(app, 'createTransaction', {
        headers: headersFor(ana.actor, `tg:${ana.actor}:${nextKey++}`),
        body: { group_id: groupId, ...body },
      });
      expect(recorded.status).toBe(201);
      return (recorded.body as { id: Id }).id;
    };
    /** Ana records that Ben paid for all three, with these fields too. */
    const recordForBen = (fields: object) =>
      record({
        kind: 'expense',
        amount: 3000,
        category_id: categoryId,
        payer_member_id: members.ben,
        split: { kind: 'equal', member_ids: Object.values(members) },
        ...fields,
      });
    return { ana, ben, cara, members, groupId, categoryId, record, recordForBen };
  }

  /** What a pull hands out about these Transactions. */
  async function pull(...transactionIds: Id[]): Promise<Pulled[]> {
    const pulled = await callOperation(app, 'leaseNotifications');
    expect(pulled.status).toBe(200);
    return (pulled.body as Pulled[]).filter(({ data }) =>
      transactionIds.includes((data.transaction ?? data.current)?.id ?? ''),
    );
  }

  /** The Notification that this actor gets, with the Transaction as they read it themselves. */
  async function toActor(
    { actor, userId }: { actor: string; userId: Id },
    transactionId: Id,
    { type, data }: { type: string; data: object },
  ) {
    const read = await callOperation(app, 'getTransaction', {
      params: { transaction_id: transactionId },
      headers: headersFor(actor),
    });
    return {
      id: expect.any(String) as string,
      type,
      recipient: { kind: 'user', user_id: userId, external_id: actor },
      created_at: expect.any(String) as string,
      data: { transaction: read.body as unknown, ...data },
    };
  }

  it('gives Ben and Cara theirs, each with what they read themselves', async () => {
    const { ana, ben, cara, recordForBen } = await tripInChat('-5001');

    const id = await recordForBen({ origin_chat_id: ana.actor });

    const pulled = await pull(id);
    expect(pulled).toHaveLength(2);
    expect(pulled).toEqual(
      expect.arrayContaining([
        await toActor(ben, id, {
          type: 'untracked_money_added',
          data: { amount: 3000, direction: 'paid', my_share: 1000 },
        }),
        await toActor(cara, id, { type: 'transaction_recorded', data: { my_share: 1000 } }),
      ]),
    );
  });

  it('gives only Ben one when it was recorded in the linked chat', async () => {
    const { ben, recordForBen } = await tripInChat('-5002');

    const id = await recordForBen({ origin_chat_id: '-5002' });

    expect(await pull(id)).toEqual([
      await toActor(ben, id, {
        type: 'untracked_money_added',
        data: { amount: 3000, direction: 'paid', my_share: 1000 },
      }),
    ]);
  });

  it('gives Ben one for each Loan and Settlement with Ana, recorded in the linked chat too', async () => {
    const { ana, ben, members, record } = await tripInChat('-5003');

    const loan = await record({
      kind: 'loan',
      amount: 5000,
      lender_member_id: members.ana,
      borrower_member_id: members.ben,
      origin_chat_id: '-5003',
    });
    const settlement = await record({
      kind: 'settlement',
      amount: 2000,
      payer_member_id: members.ben,
      payee_member_id: members.ana,
      balance: 'loan',
      origin_chat_id: ana.actor,
    });

    const leased = await pull(loan, settlement);
    expect(leased).toEqual([
      await toActor(ben, loan, {
        type: 'untracked_money_added',
        data: { amount: 5000, direction: 'received', my_share: null },
      }),
      await toActor(ben, settlement, {
        type: 'untracked_money_added',
        data: { amount: 2000, direction: 'paid', my_share: null },
      }),
    ]);
  });

  it('tells Ana and Cara that Ben deleted an Expense from the linked chat', async () => {
    const { ana, ben, cara, members, recordForBen } = await tripInChat('-5004');
    // Ana recorded it and is no Party.
    const split = { kind: 'equal', member_ids: [members.ben, members.cara] };
    const id = await recordForBen({ origin_chat_id: '-5004', split });
    expect(await pull(id)).toHaveLength(1);

    const deleted = await callOperation(app, 'deleteTransaction', {
      params: { transaction_id: id },
      headers: { ...headersFor(ben.actor, `tg:${ben.actor}:${nextKey++}`), 'If-Match': '"1"' },
    });

    expect(deleted.status).toBe(204);
    const pulled = await pull(id);
    const told = {
      type: 'transaction_deleted',
      data: { deleted_by: { id: members.ben, name: 'Ben' } },
    };
    expect(pulled).toHaveLength(2);
    expect(pulled).toEqual(
      expect.arrayContaining([await toActor(ana, id, told), await toActor(cara, id, told)]),
    );
    for (const { data } of pulled) {
      expect(data.transaction).toMatchObject({
        deleted_at: expect.any(String) as string,
        my_account: null,
      });
    }
  });

  it('tells Ana that Ben edited an Expense she paid, also from the linked chat', async () => {
    const { ana, ben, members, groupId, categoryId, record } = await tripInChat('-5005');
    const paidByAna = {
      kind: 'expense',
      category_id: categoryId,
      payer_member_id: members.ana,
      split: { kind: 'equal', member_ids: [members.ana, members.ben] },
      origin_chat_id: '-5005',
    };
    const id = await record({ ...paidByAna, amount: 3000 });
    const readByAna = async () => {
      const read = await callOperation(app, 'getTransaction', {
        params: { transaction_id: id },
        headers: headersFor(ana.actor),
      });
      return read.body as unknown;
    };
    const previous = await readByAna();

    const edited = await callOperation(app, 'replaceTransaction', {
      params: { transaction_id: id },
      headers: { ...headersFor(ben.actor, `tg:${ben.actor}:${nextKey++}`), 'If-Match': '"1"' },
      body: { ...paidByAna, group_id: groupId, amount: 5000 },
    });

    expect(edited.status).toBe(200);
    const pulled = await pull(id);
    expect(pulled).toEqual([
      {
        id: expect.any(String) as string,
        type: 'transaction_edited',
        recipient: { kind: 'user', user_id: ana.userId, external_id: ana.actor },
        created_at: expect.any(String) as string,
        data: {
          previous,
          current: await readByAna(),
          edited_by: { id: members.ben, name: 'Ben' },
        },
      },
    ]);
    expect(pulled[0]?.data).toMatchObject({
      previous: { revision: 1, amount: 3000, my_account: { is_untracked: true } },
      current: { revision: 2, amount: 5000, my_account: { is_untracked: true } },
    });
  });
});
