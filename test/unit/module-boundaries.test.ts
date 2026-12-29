import { ESLint } from 'eslint';
import { fileURLToPath } from 'node:url';
import tseslint from 'typescript-eslint';
import { beforeAll, describe, expect, it } from 'vitest';

// The layer and module rules of ADR 0007, run through the repo's own ESLint config. Each fixture
// is a file at a path in `src`, so the rule sees it where it would really live.

const REPO = fileURLToPath(new URL('../..', import.meta.url));
const RULE = 'kitty/module-boundaries';

interface Fixture {
  /** Where the file would live, from the repo root. */
  path: string;
  code: string;
}

let eslint: ESLint;

/** The module boundary errors ESLint reports for a fixture. */
async function boundaryErrors({ path, code }: Fixture): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath: path });
  const messages = result?.messages ?? [];
  const fatal = messages.find((message) => message.fatal === true);
  if (fatal !== undefined) throw new Error(`ESLint could not parse ${path}: ${fatal.message}`);
  return messages.filter((message) => message.ruleId === RULE).map((message) => message.message);
}

beforeAll(() => {
  // The fixtures aren't files on disk, so TypeScript can't type them. The rule needs no types.
  eslint = new ESLint({
    cwd: REPO,
    overrideConfig: { files: ['**/*.ts'], ...tseslint.configs.disableTypeChecked },
  });
});

describe('a domain file', () => {
  it.each([
    ['NestJS', "import { Injectable } from '@nestjs/common';"],
    ['Kysely', "import { Kysely } from 'kysely';"],
    ['a Kysely subpath', "import { PostgresDialect } from 'kysely/dist/esm/index.js';"],
    ['pg', "import pg from 'pg';"],
  ])('fails lint when it imports %s', async (_library, code) => {
    const errors = await boundaryErrors({ path: 'src/users/domain/fixture.ts', code });

    expect(errors).toEqual([expect.stringContaining('A domain file is plain TypeScript')]);
  });

  it.each([
    ["its own module's adapter", "import { x } from '../adapters/privacy-notice-files.js';"],
    ['the database adapter', "import { DATABASE } from '../../database/database.js';"],
    ['the HTTP edge', "import { InvalidRequest } from '../../http/problems.js';"],
    ['the contract reader', "import { Contract } from '../../contract/contract.js';"],
    ['its own application layer', "import { GetPrivacyNotice } from '../application/x.js';"],
  ])('fails lint when it imports %s', async (_target, code) => {
    const errors = await boundaryErrors({ path: 'src/users/domain/fixture.ts', code });

    expect(errors).toEqual([expect.stringContaining('A domain file may import only')]);
  });

  it('may import its own domain and the shared folder', async () => {
    const errors = await boundaryErrors({
      path: 'src/users/domain/fixture.ts',
      code: [
        "import { currentNotice } from './privacy-notice.js';",
        "import type { Clock } from '../../shared/clock.js';",
      ].join('\n'),
    });

    expect(errors).toEqual([]);
  });
});

describe('an import from another module', () => {
  it.each([
    [
      'its domain',
      'src/users/application/fixture.ts',
      "import { Group } from '../../groups/domain/group.js';",
    ],
    [
      'its adapter',
      'src/users/application/fixture.ts',
      "import { x } from '../../groups/adapters/x.js';",
    ],
    [
      'its Nest module',
      'src/users/users.module.ts',
      "import { GroupsModule } from '../groups/groups.module.js';",
    ],
    [
      'a re-export',
      'src/users/application/fixture.ts',
      "export { Group } from '../../groups/domain/group.js';",
    ],
    [
      'a dynamic import',
      'src/users/application/fixture.ts',
      "await import('../../ledger/domain/posting.js');",
    ],
  ])('fails lint when it reaches %s, not the front desk', async (_target, path, code) => {
    const errors = await boundaryErrors({ path, code });

    expect(errors).toEqual([expect.stringContaining('only through its front desk')]);
  });

  it.each([
    ['an adapter', 'src/users/adapters/fixture.ts', '../../groups/application/front-desk.js'],
    ['a domain file', 'src/users/domain/fixture.ts', '../../groups/application/front-desk.js'],
    ['a Nest module', 'src/users/users.module.ts', '../groups/application/front-desk.js'],
  ])('fails lint when %s calls the front desk', async (_importer, path, frontDesk) => {
    const errors = await boundaryErrors({
      path,
      code: `import { createPersonalGroup } from '${frontDesk}';`,
    });

    expect(errors).toEqual([expect.stringContaining('Only the application layer may call')]);
  });

  it("passes when the application layer calls the other module's front desk", async () => {
    const errors = await boundaryErrors({
      path: 'src/users/application/fixture.ts',
      code: "import { createPersonalGroup } from '../../groups/application/front-desk.js';",
    });

    expect(errors).toEqual([]);
  });

  it('passes inside one module', async () => {
    const errors = await boundaryErrors({
      path: 'src/users/adapters/fixture.ts',
      code: "import { currentNotice } from '../domain/privacy-notice.js';",
    });

    expect(errors).toEqual([]);
  });
});

// Statistics may read the ledger's tables, but the code of the other modules is as closed to it as to
// any module.
describe('the statistics module', () => {
  it.each([
    ["the ledger's domain", 'src/statistics/application/fixture.ts', '../../ledger/domain/book.js'],
    [
      "the ledger's adapters",
      'src/statistics/adapters/fixture.ts',
      '../../ledger/adapters/kysely-account-balances.js',
    ],
    [
      "the groups module's repository",
      'src/statistics/application/fixture.ts',
      '../../groups/application/group-repository.js',
    ],
  ])('fails lint when it reaches %s', async (_target, path, target) => {
    const errors = await boundaryErrors({ path, code: `import { x } from '${target}';` });

    expect(errors).toEqual([expect.stringContaining('only through its front desk')]);
  });

  it('fails lint when an adapter of it calls a front desk', async () => {
    const errors = await boundaryErrors({
      path: 'src/statistics/adapters/http/fixture.ts',
      code: "import { GroupsFrontDesk } from '../../../groups/application/front-desk.js';",
    });

    expect(errors).toEqual([expect.stringContaining('Only the application layer may call')]);
  });

  it('fails lint when another module reaches its query', async () => {
    const errors = await boundaryErrors({
      path: 'src/ledger/application/fixture.ts',
      code: "import { MEMBER_BALANCES } from '../../statistics/application/member-balances.js';",
    });

    expect(errors).toEqual([expect.stringContaining('only through its front desk')]);
  });

  it('passes when its application layer calls the groups front desk', async () => {
    const errors = await boundaryErrors({
      path: 'src/statistics/application/fixture.ts',
      code: "import { GroupsFrontDesk } from '../../groups/application/front-desk.js';",
    });

    expect(errors).toEqual([]);
  });
});

// Outside the modules sit the app's wiring, the HTTP edge, and the shared folder. Each may use a
// module only through its Nest module, to wire it in, or its front desk, to call it.
describe('an import into a module from outside the modules', () => {
  it.each([
    ['the shared folder', 'src/shared/fixture.ts', '../users/domain/privacy-notice.js'],
    ['the HTTP edge', 'src/http/fixture.ts', '../users/adapters/privacy-notice-files.js'],
    ['the app wiring', 'src/fixture.ts', './users/application/get-privacy-notice.js'],
  ])('fails lint when %s reaches past the front desk', async (_importer, path, target) => {
    const errors = await boundaryErrors({ path, code: `import { x } from '${target}';` });

    expect(errors).toEqual([expect.stringContaining('only through its front desk')]);
  });

  it.each([
    ['the app wiring imports a Nest module', 'src/fixture.ts', './users/users.module.js'],
    [
      'the HTTP edge calls a front desk',
      'src/http/fixture.ts',
      '../users/application/front-desk.js',
    ],
  ])('passes when %s', async (_case, path, target) => {
    const errors = await boundaryErrors({ path, code: `import { x } from '${target}';` });

    expect(errors).toEqual([]);
  });
});
