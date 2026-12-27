import { fileURLToPath } from 'node:url';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { GenericContainer } from 'testcontainers';

// `pnpm db:generate` runs this file with plain Node, so it imports nothing relative.

const IMAGE = 'kitty-backend-postgres:local';
const OWNER = 'kitty_owner';
const DATABASE = 'kitty';
const APP = 'kitty_app';
const APP_PASSWORD = 'kitty_app';
const MIGRATIONS_DIR = '/db/migrations';
const SCHEMA_FILE = '/db/schema.sql';

/**
 * A real, empty Postgres in Docker, built from `db/Dockerfile`, with `db/migrations` copied in.
 * Its first user is `kitty_owner`, as in production, so migrations log in as it (local ADR 0001).
 */
export async function startPostgres(): Promise<StartedPostgreSqlContainer> {
  // Docker caches the layers, so only the first build on a machine takes time.
  await GenericContainer.fromDockerfile(repoPath('db')).build(IMAGE, { deleteOnExit: false });
  return new PostgreSqlContainer(IMAGE)
    .withUsername(OWNER)
    .withDatabase(DATABASE)
    .withCopyDirectoriesToContainer([{ source: repoPath('db/migrations'), target: MIGRATIONS_DIR }])
    .start();
}

/**
 * Runs every migration with dbmate inside the container. With `dumpSchema`, dbmate then writes
 * the schema file, which `readSchemaFile` returns. With `before`, it stops before the migration
 * with that version, so a test can store rows for that migration to change.
 */
export async function migrate(
  postgres: StartedPostgreSqlContainer,
  { dumpSchema = false, before }: { dumpSchema?: boolean; before?: string } = {},
): Promise<void> {
  const url = `postgres://${OWNER}:${postgres.getPassword()}@127.0.0.1:5432/${DATABASE}?sslmode=disable`;
  let migrationsDir = MIGRATIONS_DIR;
  if (before !== undefined) {
    migrationsDir = `/tmp/migrations-before-${before}`;
    // The file names start with the version, so they compare as versions do.
    await execOrThrow(postgres, 'Copying the earlier migrations', [
      'bash',
      '-c',
      `mkdir "$2" && cd "$1" && for file in *.sql; do [[ "$file" > "$3" ]] || cp "$file" "$2"; done`,
      'bash',
      MIGRATIONS_DIR,
      migrationsDir,
      before,
    ]);
  }
  await execOrThrow(postgres, 'dbmate', [
    'dbmate',
    '--url',
    url,
    '--migrations-dir',
    migrationsDir,
    '--schema-file',
    SCHEMA_FILE,
    ...(dumpSchema ? [] : ['--no-dump-schema']),
    'up',
  ]);
}

/** The schema file dbmate wrote in `migrate`. */
export function readSchemaFile(postgres: StartedPostgreSqlContainer): Promise<string> {
  return execOrThrow(postgres, `Reading ${SCHEMA_FILE}`, ['cat', SCHEMA_FILE]);
}

/** A URL that logs in as `kitty_app`, the role the backend runs as. Call it after `migrate`. */
export async function appDatabaseUrl(postgres: StartedPostgreSqlContainer): Promise<string> {
  // The migration sets no password. In production it comes from a secret.
  await execOrThrow(postgres, `Setting the ${APP} password`, [
    'psql',
    `--username=${OWNER}`,
    `--dbname=${DATABASE}`,
    '--set=ON_ERROR_STOP=1',
    `--command=ALTER ROLE ${APP} PASSWORD '${APP_PASSWORD}'`,
  ]);
  const url = new URL(postgres.getConnectionUri());
  url.username = APP;
  url.password = APP_PASSWORD;
  return url.toString();
}

/** Runs a command in the container and returns its standard output. */
async function execOrThrow(
  postgres: StartedPostgreSqlContainer,
  what: string,
  command: string[],
): Promise<string> {
  const result = await postgres.exec(command);
  if (result.exitCode !== 0) {
    throw new Error(`${what} failed:\n${result.output}`);
  }
  return result.stdout;
}

function repoPath(path: string): string {
  return fileURLToPath(new URL(`../../${path}`, import.meta.url));
}
