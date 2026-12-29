import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RenameMember } from '../../../src/groups/application/rename-member.js';
import { RecordExpense } from '../../../src/ledger/application/record-expense.js';
import type { Id } from '../../../src/shared/ids.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import type { Backend } from '../../support/backend.js';
import { groupWithDad } from '../../support/groups.js';
import { recordMemberBalance } from '../../support/member-balances.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('GET /v1/groups/{group_id}/balances', () => {
  let postgres: StartedPostgreSqlContainer;
  let app: NestExpressApplication;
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

  function getGroupBalances(actor: string, groupId: Id) {
    return callOperation(app, 'getGroupBalances', {
      params: { group_id: groupId },
      headers: headersFor(actor),
    });
  }

  /** A Group of Ana, Ben, and the Placeholder Member Dad, whose ids sort in this order. */
  async function trip() {
    const [maker, joiner] = [await signedUpActor(app), await signedUpActor(app)];
    const { groupId, categoryId, dad, memberOf } = await groupWithDad(get, [
      maker.userId,
      { userId: joiner.userId, firstName: 'Ben' },
    ]);
    const ana = { id: memberOf(maker.userId), name: 'Ana' };
    const ben = { id: memberOf(joiner.userId), name: 'Ben' };
    return { maker, joiner, groupId, categoryId, ana, ben, dad: { id: dad, name: 'Dad' } };
  }

  it('returns what each Member owes the Payer of an Expense, a Placeholder Member too', async () => {
    const { maker, groupId, categoryId, ana, ben, dad } = await trip();
    await get(RecordExpense).execute({
      userId: maker.userId,
      amount: 3690,
      groupId,
      categoryId,
      payerMemberId: ana.id,
      accountId: undefined,
      split: { kind: 'equal', member_ids: [ana.id, ben.id, dad.id] },
      merchant: null,
      note: null,
      happenedAt: undefined,
      channel: 'telegram',
      originChatId: undefined,
    });

    const response = await getGroupBalances(maker.actor, groupId);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      lines: [
        { kind: 'shared', debtor: ben, creditor: ana, amount: 1230 },
        { kind: 'shared', debtor: dad, creditor: ana, amount: 1230 },
      ],
    });
  });

  it('returns a Placeholder Member as the creditor', async () => {
    const { maker, groupId, ana, dad } = await trip();
    await recordMemberBalance(get, {
      groupId,
      balance: 'shared',
      owedTo: dad.id,
      owedBy: ana.id,
      amount: 2000,
    });

    const response = await getGroupBalances(maker.actor, groupId);

    expect(response.body).toEqual({
      lines: [{ kind: 'shared', debtor: ana, creditor: dad, amount: 2000 }],
    });
  });

  it('keeps Shared and Loan balances apart, in an order that no name changes', async () => {
    const { maker, groupId, ana, ben, dad } = await trip();
    const owe = (balance: 'shared' | 'loan', owedBy: Id, owedTo: Id, amount: number) =>
      recordMemberBalance(get, { groupId, balance, owedBy, owedTo, amount });
    await owe('loan', dad.id, ben.id, 100);
    await owe('loan', ana.id, ben.id, 200);
    await owe('shared', dad.id, ben.id, 300);
    await owe('shared', dad.id, ana.id, 400);
    await owe('shared', ben.id, ana.id, 500);
    const zoe = { ...ana, name: 'Zoe' };
    await get(RenameMember).execute({
      userId: maker.userId,
      groupId,
      memberId: ana.id,
      name: 'Zoe',
    });

    const response = await getGroupBalances(maker.actor, groupId);

    expect(response.body).toEqual({
      lines: [
        { kind: 'shared', debtor: ben, creditor: zoe, amount: 500 },
        { kind: 'shared', debtor: dad, creditor: zoe, amount: 400 },
        { kind: 'shared', debtor: dad, creditor: ben, amount: 300 },
        { kind: 'loan', debtor: zoe, creditor: ben, amount: 200 },
        { kind: 'loan', debtor: dad, creditor: ben, amount: 100 },
      ],
    });
  });

  it('leaves out what the same Users owe each other in another Group', async () => {
    const { maker, joiner, groupId, ana, ben } = await trip();
    const other = await groupWithDad(get, [
      maker.userId,
      { userId: joiner.userId, firstName: 'Ben' },
    ]);
    await recordMemberBalance(get, {
      groupId,
      balance: 'shared',
      owedTo: ana.id,
      owedBy: ben.id,
      amount: 700,
    });
    await recordMemberBalance(get, {
      groupId: other.groupId,
      balance: 'shared',
      owedTo: other.memberOf(maker.userId),
      owedBy: other.memberOf(joiner.userId),
      amount: 4000,
    });

    const response = await getGroupBalances(joiner.actor, groupId);

    expect(response.body).toEqual({
      lines: [{ kind: 'shared', debtor: ben, creditor: ana, amount: 700 }],
    });
  });

  it('returns no lines for a Group with no balances, nor for a Personal Group', async () => {
    const { maker, groupId } = await trip();

    for (const id of [groupId, maker.personalGroup.id]) {
      const response = await getGroupBalances(maker.actor, id);

      expect(response.status).toBe(200);
      expect(response.body).toEqual({ lines: [] });
    }
  });

  it('refuses a User who is not a Member, and an unknown id, with 404 not_found', async () => {
    const { groupId } = await trip();
    const { actor: other } = await signedUpActor(app);

    for (const id of [groupId, '01930000-0000-7000-8000-000000000000']) {
      const response = await getGroupBalances(other, id);

      expect(response.status).toBe(404);
      expect(response.body).toMatchObject({ status: 404, code: 'not_found' });
    }
  });

  it('refuses an id that is not a UUID with 400 invalid_request', async () => {
    const { actor } = await signedUpActor(app);

    const response = await getGroupBalances(actor, 'lisbon');

    expect(response.status).toBe(400);
    expect(response.body).toMatchObject({ status: 400, code: 'invalid_request' });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const { personalGroup } = await signedUpActor(app);

    const response = await getGroupBalances(newActor(), personalGroup.id);

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor, personalGroup } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () => getGroupBalances(actor, personalGroup.id));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
