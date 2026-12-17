import { Logger } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { DB } from './tables.js';

/** The tables Kysely knows, as `pnpm db:generate` writes them from the migrations (ADR 0013). */
export type Database = DB;

/** The injection token for the one `Kysely<Database>` of the backend. */
export const DATABASE = Symbol('Database');

export function createDatabase(databaseUrl: string): Kysely<Database> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    types: typeParsers(),
    // Fail fast when Postgres is down, so `GET /health` answers 503 quickly.
    connectionTimeoutMillis: 2_000,
  });
  // An idle client loses its connection when Postgres goes away. Without a listener,
  // the pool's `error` event would crash the process.
  const logger = new Logger('Database');
  pool.on('error', (error) => {
    logger.warn('An idle database connection failed', { error: error.message });
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

/**
 * Postgres returns sums over integers as `int8`, which `pg` hands back as strings. They become
 * JS numbers, and a value that isn't a safe integer throws (ADR 0013).
 */
function typeParsers(): pg.TypeOverrides {
  const types = new pg.TypeOverrides();
  types.setTypeParser(pg.types.builtins.INT8, 'text', parseInt8);
  return types;
}

function parseInt8(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number)) {
    // The value stays out of the message, because it can be an amount, and logs never show one.
    throw new RangeError('An int8 value from the database is not a safe integer.');
  }
  return number;
}
