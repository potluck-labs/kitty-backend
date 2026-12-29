import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id } from '../../src/shared/ids.js';
import { headersFor, signedUpActor } from '../support/actors.js';
import { callOperation } from '../support/api.js';
import { startApp } from '../support/app.js';
import { groupWithDad } from '../support/groups.js';
import { appDatabaseUrl, migrate, startPostgres } from '../support/postgres.js';

interface Line {
  kind: string;
  debtor: { id: Id; name: string };
  creditor: { id: Id; name: string };
  amount: number;
}

/**
 * Both operations that read balances show the Expenses that `POST /v1/transactions` recorded. The
 * statistics module reads the ledger's tables, so this is where a change of the ledger that it
 * doesn't follow shows up (ADR 0007).
 */
describe('balances after recording Expenses', () => {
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

  /** A Group of the Users Ana, Ben, and Cem, whose ids sort in this order, and Dad. */
  async function trip() {
    const [ana, ben, cem] = [
      await signedUpActor(app),
      await signedUpActor(app),
      await signedUpActor(app),
    ];
    const { groupId, categoryId, memberOf } = await groupWithDad(
      (token) => app.get(token, { strict: false }),
      [
        ana.userId,
        { userId: ben.userId, firstName: 'Ben' },
        { userId: cem.userId, firstName: 'Cem' },
      ],
    );
    const person = ({ actor, userId }: typeof ana, name: string) => ({
      actor,
      member: { id: memberOf(userId), name },
    });
    return {
      group: { id: groupId, name: 'Trip' },
      categoryId,
      ana: person(ana, 'Ana'),
      ben: person(ben, 'Ben'),
      cem: person(cem, 'Cem'),
    };
  }
  type Trip = Awaited<ReturnType<typeof trip>>;
  type Person = Trip['ana'];

  /** Records an Expense that this person paid, split equally among the sharers. */
  async function pay(
    { group, categoryId }: Trip,
    payer: Person,
    amount: number,
    sharers: Person[],
  ) {
    const recorded = await callOperation(app, 'createTransaction', {
      headers: headersFor(payer.actor, `tg:${payer.actor}:${nextKey++}`),
      body: {
        kind: 'expense',
        amount,
        group_id: group.id,
        category_id: categoryId,
        payer_member_id: payer.member.id,
        split: { kind: 'equal', member_ids: sharers.map(({ member }) => member.id) },
      },
    });
    expect(recorded.status).toBe(201);
  }

  async function groupLinesFor({ actor }: Person, { group }: Trip): Promise<Line[]> {
    const response = await callOperation(app, 'getGroupBalances', {
      params: { group_id: group.id },
      headers: headersFor(actor),
    });
    return (response.body as { lines: Line[] }).lines;
  }

  async function ownLinesOf({ actor }: Person): Promise<Line[]> {
    const response = await callOperation(app, 'getMyBalances', { headers: headersFor(actor) });
    return (response.body as { lines: Line[] }).lines;
  }

  it('show each of three Members the same lines for the Group, and their own among them', async () => {
    const made = await trip();
    const { group, ana, ben, cem } = made;
    await pay(made, ana, 3690, [ana, ben, cem]);
    await pay(made, cem, 1000, [ben, cem]);

    const benOwesAna = { kind: 'shared', debtor: ben.member, creditor: ana.member, amount: 1230 };
    const benOwesCem = { kind: 'shared', debtor: ben.member, creditor: cem.member, amount: 500 };
    const cemOwesAna = { kind: 'shared', debtor: cem.member, creditor: ana.member, amount: 1230 };
    for (const person of [ana, ben, cem]) {
      expect(await groupLinesFor(person, made)).toEqual([benOwesAna, benOwesCem, cemOwesAna]);
    }
    expect(await ownLinesOf(ana)).toEqual([
      { ...benOwesAna, group },
      { ...cemOwesAna, group },
    ]);
    expect(await ownLinesOf(ben)).toEqual([
      { ...benOwesAna, group },
      { ...benOwesCem, group },
    ]);
    expect(await ownLinesOf(cem)).toEqual([
      { ...benOwesCem, group },
      { ...cemOwesAna, group },
    ]);
  });

  it('net Expenses in both directions to one line, and to none at zero', async () => {
    const made = await trip();
    const { group, ana, ben } = made;
    await pay(made, ana, 3000, [ana, ben]);
    await pay(made, ben, 5000, [ana, ben]);

    const anaOwesBen = { kind: 'shared', debtor: ana.member, creditor: ben.member, amount: 1000 };
    expect(await groupLinesFor(ana, made)).toEqual([anaOwesBen]);
    expect(await ownLinesOf(ana)).toEqual([{ ...anaOwesBen, group }]);
    expect(await ownLinesOf(ben)).toEqual([{ ...anaOwesBen, group }]);

    await pay(made, ana, 2000, [ana, ben]);

    expect(await groupLinesFor(ana, made)).toEqual([]);
    expect(await ownLinesOf(ana)).toEqual([]);
    expect(await ownLinesOf(ben)).toEqual([]);
  });
});
