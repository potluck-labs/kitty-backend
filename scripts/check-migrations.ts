// Fails when a migration that is already on `main` was edited, renamed, or deleted (ADR 0013).
// Production never reruns a migration it has applied, so a changed one would make tests and
// production differ without any error. Fix a mistake with a new migration instead.
//
// Usage: pnpm db:check-migrations [base], where base defaults to origin/main.

import { execFileSync } from 'node:child_process';

const base = process.argv[2] ?? 'origin/main';

// `--name-status` rather than `--name-only`, so a rename shows the path that is on the base.
// Each line is a status letter, a tab, and that path, then for a rename a tab and the new path.
const changed = execFileSync(
  'git',
  ['diff', '--name-status', '--diff-filter=MDR', base, '--', 'db/migrations/'],
  { encoding: 'utf8' },
)
  .split('\n')
  .filter((line) => line !== '')
  .map((line) => line.split('\t')[1]);

if (changed.length > 0) {
  console.error(
    `These migrations are on ${base} and must not change. Add a new migration instead.`,
  );
  for (const file of changed) {
    console.error(`  ${file}`);
  }
  process.exit(1);
}
