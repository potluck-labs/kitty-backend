import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import type { Kysely } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/database/database.js';
import { uuidv7 } from '../support/ids.js';
import { migrate, startPostgres } from '../support/postgres.js';

describe('the migration that adds Invite codes', () => {
  let postgres: StartedPostgreSqlContainer;
  let owner: Kysely<Database>;

  beforeAll(async () => {
    postgres = await startPostgres();
    await migrate(postgres, { before: '20261227120000' });
    owner = createDatabase(postgres.getConnectionUri());
  });

  afterAll(async () => {
    await owner.destroy();
    await postgres.stop();
  });

  it('gives each Group there is a code of its own, except a Personal Group', async () => {
    const userId = uuidv7();
    const [personal, flat, trip] = [uuidv7(), uuidv7(), uuidv7()];
    const untrackedMoneyId = uuidv7();
    await owner.transaction().execute(async (trx) => {
      await trx
        .insertInto('users')
        .values({ id: userId, personal_group_id: personal, untracked_money_id: untrackedMoneyId })
        .execute();
      await trx
        .insertInto('accounts')
        .values({ id: untrackedMoneyId, user_id: userId, name: 'Untracked', name_key: 'untracked' })
        .execute();
      for (const [id, name] of [
        [personal, 'Personal'],
        [flat, 'Flat 3B'],
        [trip, 'Lisbon trip'],
      ] as const) {
        const personalUserId = id === personal ? userId : null;
        await trx
          .insertInto('groups')
          .values({ id, name, owner_user_id: userId, personal_user_id: personalUserId })
          .execute();
        await trx
          .insertInto('members')
          .values({ id: uuidv7(), group_id: id, user_id: userId, name: 'Ana', name_key: 'ana' })
          .execute();
      }
    });

    await migrate(postgres);

    const codes = await owner.selectFrom('invite_codes').selectAll().execute();
    expect(codes.map((row) => row.group_id).sort()).toEqual([flat, trip].sort());
    expect(new Set(codes.map((row) => row.code)).size).toBe(2);
    for (const row of codes) {
      expect(row).toMatchObject({ expires_at: null, revoked_at: null });
      expect(row.code).toMatch(/^[A-Za-z0-9_-]{24}$/);
    }
  });
});
