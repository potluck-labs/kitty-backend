// Runs every migration on an empty Postgres, then writes the two generated files that CI checks
// (ADR 0013): `db/schema.sql` from dbmate, and `src/database/tables.ts` from kysely-codegen with
// the settings in `.kysely-codegenrc.json`. Needs Docker, like the adapter tests.
//
// Usage: pnpm db:generate

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { migrate, readSchemaFile, startPostgres } from '../test/support/postgres.ts';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

const postgres = await startPostgres();
try {
  await migrate(postgres, { dumpSchema: true });
  writeFileSync(new URL('../db/schema.sql', import.meta.url), await readSchemaFile(postgres));

  const codegen = spawnSync(
    process.execPath,
    [
      createRequire(import.meta.url).resolve('kysely-codegen/dist/cli/bin.js'),
      '--url',
      postgres.getConnectionUri(),
    ],
    { cwd: repoRoot, stdio: 'inherit' },
  );
  if (codegen.status !== 0) {
    throw new Error('kysely-codegen failed.');
  }
} finally {
  await postgres.stop();
}
