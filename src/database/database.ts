import { Logger } from '@nestjs/common';
import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';

/**
 * The tables Kysely knows. `kysely-codegen` writes this type once the first migration
 * exists (ADR 0013).
 */
export type Database = Record<string, never>;

/** The injection token for the one `Kysely<Database>` of the backend. */
export const DATABASE = Symbol('Database');

export function createDatabase(databaseUrl: string): Kysely<Database> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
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
