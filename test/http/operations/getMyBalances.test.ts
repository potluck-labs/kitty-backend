import type { NestExpressApplication } from '@nestjs/platform-express';
import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATABASE, type Database } from '../../../src/database/database.js';
import { RenameGroup } from '../../../src/groups/application/rename-group.js';
import type { Id } from '../../../src/shared/ids.js';
import { headersFor, newActor, signedUpActor } from '../../support/actors.js';
import { callOperation } from '../../support/api.js';
import { startApp } from '../../support/app.js';
import type { Backend } from '../../support/backend.js';
import { groupWithDad } from '../../support/groups.js';
import { recordMemberBalance } from '../../support/member-balances.js';
import { withNoticeVersion2 } from '../../support/notices.js';
import { appDatabaseUrl, migrate, startPostgres } from '../../support/postgres.js';

describe('GET /v1/me/balances', () => {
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

  function getMyBalances(actor: string) {
    return callOperation(app, 'getMyBalances', { headers: headersFor(actor) });
  }

  async function anaAndBen() {
    return { maker: await signedUpActor(app), joiner: await signedUpActor(app) };
  }

  /**
   * A Group with this name of Ana, Ben, and the Placeholder Member Dad, whose ids sort in this
   * order. `owes` records what one owes another, on the Shared balance unless it says Loan.
   */
  async function groupOf({ maker, joiner }: Awaited<ReturnType<typeof anaAndBen>>, name: string) {
    const { groupId, dad, memberOf } = await groupWithDad(get, [
      maker.userId,
      { userId: joiner.userId, firstName: 'Ben' },
    ]);
    await get(RenameGroup).execute({ userId: maker.userId, channel: 'telegram', groupId, name });
    type Named = { id: Id; name: string };
    return {
      group: { id: groupId, name },
      ana: { id: memberOf(maker.userId), name: 'Ana' },
      ben: { id: memberOf(joiner.userId), name: 'Ben' },
      dad: { id: dad, name: 'Dad' },
      owes: (
        debtor: Named,
        creditor: Named,
        amount: number,
        balance: 'shared' | 'loan' = 'shared',
      ) =>
        recordMemberBalance(get, {
          groupId,
          balance,
          owedBy: debtor.id,
          owedTo: creditor.id,
          amount,
        }),
    };
  }

  it("returns the sender's own lines with each Member, whichever of them owes", async () => {
    const users = await anaAndBen();
    const { group, ana, ben, dad, owes } = await groupOf(users, 'Lisbon trip');
    await owes(ana, dad, 100, 'loan');
    await owes(dad, ana, 200);
    await owes(ana, ben, 300);
    await owes(dad, ben, 400);

    const response = await getMyBalances(users.maker.actor);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      lines: [
        { kind: 'shared', debtor: ana, creditor: ben, amount: 300, group },
        { kind: 'shared', debtor: dad, creditor: ana, amount: 200, group },
        { kind: 'loan', debtor: ana, creditor: dad, amount: 100, group },
      ],
    });
  });

  it('returns one line for each Group, with its Group, and never adds the two', async () => {
    const users = await anaAndBen();
    const flat = await groupOf(users, 'Flat 3B');
    const trip = await groupOf(users, 'Lisbon trip');
    await trip.owes(trip.ana, trip.ben, 4000);
    await flat.owes(flat.ben, flat.ana, 700);

    const response = await getMyBalances(users.maker.actor);

    expect(response.body).toEqual({
      lines: [
        { kind: 'shared', debtor: flat.ben, creditor: flat.ana, amount: 700, group: flat.group },
        { kind: 'shared', debtor: trip.ana, creditor: trip.ben, amount: 4000, group: trip.group },
      ],
    });
  });

  it('leaves out a Group that the sender was never in, and one they left', async () => {
    const users = await anaAndBen();
    const { ana, ben, owes } = await groupOf(users, 'Flat 3B');
    await owes(ben, ana, 700);
    const { actor: other } = await signedUpActor(app);
    const linesOf = async (actor: string) =>
      ((await getMyBalances(actor)).body as { lines: unknown[] }).lines;

    expect(await linesOf(users.joiner.actor)).toHaveLength(1);
    expect(await linesOf(other)).toEqual([]);

    // No endpoint lets a Member leave yet, so this writes the row.
    await get<Kysely<Database>>(DATABASE)
      .updateTable('members')
      .set({ left_at: new Date() })
      .where('id', '=', ben.id)
      .execute();

    expect(await linesOf(users.joiner.actor)).toEqual([]);
  });

  it('returns no lines for a new User', async () => {
    const { actor } = await signedUpActor(app);

    const response = await getMyBalances(actor);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ lines: [] });
  });

  it('refuses an actor who has not signed up with 403 actor_not_registered', async () => {
    const response = await getMyBalances(newActor());

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ status: 403, code: 'actor_not_registered' });
  });

  it('refuses a User who accepted only an older notice with 403 notice_not_accepted', async () => {
    const { actor } = await signedUpActor(app);

    const response = await withNoticeVersion2(app, () => getMyBalances(actor));

    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({
      status: 403,
      code: 'notice_not_accepted',
      current_version: 2,
    });
  });
});
