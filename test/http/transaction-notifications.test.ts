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
  data: { transaction?: { id: Id } };
}

/**
 * `GET /v1/notifications` hands out what `POST /v1/transactions` wrote for the other Parties.
 * `callOperation` checks each of them against the YAML.
 */
describe('Notifications after recording an Expense', () => {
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
    /** Ana records that Ben paid for all three, with these fields too. */
    const recordForBen = async (fields: object) => {
      const recorded = await callOperation(app, 'createTransaction', {
        headers: headersFor(ana.actor, `tg:${ana.actor}:${nextKey++}`),
        body: {
          kind: 'expense',
          amount: 3000,
          group_id: groupId,
          category_id: categoryId,
          payer_member_id: members.ben,
          split: { kind: 'equal', member_ids: Object.values(members) },
          ...fields,
        },
      });
      expect(recorded.status).toBe(201);
      return (recorded.body as { id: Id }).id;
    };
    return { ana, ben, cara, recordForBen };
  }

  /** What a pull hands out about this Transaction. */
  async function pull(transactionId: Id): Promise<Pulled[]> {
    const pulled = await callOperation(app, 'leaseNotifications');
    expect(pulled.status).toBe(200);
    return (pulled.body as Pulled[]).filter(({ data }) => data.transaction?.id === transactionId);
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
});
