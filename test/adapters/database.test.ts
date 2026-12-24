import type { StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { type Kysely, sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, type Database } from '../../src/database/database.js';
import { startPostgres } from '../support/postgres.js';

describe('the database', () => {
  let postgres: StartedPostgreSqlContainer;
  let database: Kysely<Database>;

  beforeAll(async () => {
    postgres = await startPostgres();
    database = createDatabase(postgres.getConnectionUri());
  });

  afterAll(async () => {
    await database.destroy();
    await postgres.stop();
  });

  it('reads int8, such as a sum of integers, as a JS number', async () => {
    const { rows } = await sql<{
      total: unknown;
    }>`select sum(x)::int8 as total from (values (1250), (50)) as t(x)`.execute(database);

    expect(rows).toEqual([{ total: 1300 }]);
  });

  it('refuses an int8 that is not a safe integer', async () => {
    await expect(sql`select 9007199254740993::int8 as total`.execute(database)).rejects.toThrow(
      /safe integer/,
    );
  });
});
