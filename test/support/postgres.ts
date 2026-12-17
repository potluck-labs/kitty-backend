import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer } from 'testcontainers';

// `pnpm db:generate` runs this file with plain Node, so it imports nothing relative.

const IMAGE = 'kitty-backend-postgres:local';
const MIGRATIONS_DIR = '/db/migrations';
const SCHEMA_FILE = '/db/schema.sql';
const APP_PASSWORD = 'kitty_app';

/**
 * A real, empty Postgres in Docker, built from `db/Dockerfile`, with `db/migrations` copied in.
 * Its first user is `kitty_owner`, as in production, so migrations log in as it (local ADR 0001).
 */
export async function startPostgres(): Promise<StartedPostgreSqlContainer> {
  // Docker caches the layers, so only the first build on a machine takes time.
  await GenericContainer.fromDockerfile(repoPath('db')).build(IMAGE, { deleteOnExit: false });
  return new PostgreSqlContainer(IMAGE)
    .withUsername('kitty_owner')
    .withDatabase('kitty')
    .withCopyDirectoriesToContainer([{ source: repoPath('db/migrations'), target: MIGRATIONS_DIR }])
    .start();
}

/**
 * Runs every migration with dbmate inside the container. With `dumpSchema`, dbmate then writes
 * the schema file, which `readSchemaFile` returns.
 */
export async function migrate(
  postgres: StartedPostgreSqlContainer,
  { dumpSchema = false }: { dumpSchema?: boolean } = {},
): Promise<void> {
  const url = `postgres://kitty_owner:${postgres.getPassword()}@127.0.0.1:5432/kitty?sslmode=disable`;
  const result = await postgres.exec([
    'dbmate',
    '--url',
    url,
    '--migrations-dir',
    MIGRATIONS_DIR,
    '--schema-file',
    SCHEMA_FILE,
    ...(dumpSchema ? [] : ['--no-dump-schema']),
    'up',
  ]);
  if (result.exitCode !== 0) {
    throw new Error(`dbmate failed:\n${result.output}`);
  }
}

/** The schema file dbmate wrote in `migrate`. */
export async function readSchemaFile(postgres: StartedPostgreSqlContainer): Promise<string> {
  const result = await postgres.exec(['cat', SCHEMA_FILE]);
  if (result.exitCode !== 0) {
    throw new Error(`Reading ${SCHEMA_FILE} failed:\n${result.output}`);
  }
  return result.stdout;
}

/** A URL that logs in as `kitty_app`, the role the backend runs as. Call it after `migrate`. */
export async function appDatabaseUrl(postgres: StartedPostgreSqlContainer): Promise<string> {
  // The migration sets no password. In production it comes from a secret.
  const result = await postgres.exec([
    'psql',
    '--username=kitty_owner',
    '--dbname=kitty',
    '--set=ON_ERROR_STOP=1',
    `--command=ALTER ROLE kitty_app PASSWORD '${APP_PASSWORD}'`,
  ]);
  if (result.exitCode !== 0) {
    throw new Error(`Setting the kitty_app password failed:\n${result.output}`);
  }
  const url = new URL(postgres.getConnectionUri());
  url.username = 'kitty_app';
  url.password = APP_PASSWORD;
  return url.toString();
}

function repoPath(path: string): string {
  return fileURLToPath(new URL(`../../${path}`, import.meta.url));
}
