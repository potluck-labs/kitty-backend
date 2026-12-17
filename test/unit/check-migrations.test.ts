import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('../../scripts/check-migrations.ts', import.meta.url));

describe('the check that migrations already on main never change', () => {
  let repo: string;

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'kitty-check-migrations-'));
    git('init', '--quiet', '--initial-branch=main');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    mkdirSync(join(repo, 'db/migrations'), { recursive: true });
    writeFileSync(join(repo, 'db/migrations/1_first.sql'), 'create table a ();\n');
    commit('first migration');
    git('switch', '--quiet', '--create', 'feature');
  });

  afterEach(() => {
    rmSync(repo, { recursive: true, force: true });
  });

  it('passes when a branch only adds migrations', () => {
    writeFileSync(join(repo, 'db/migrations/2_second.sql'), 'create table b ();\n');
    commit('second migration');

    const result = check();

    expect(result.status).toBe(0);
  });

  it('fails and names the file when a migration on main was edited', () => {
    writeFileSync(join(repo, 'db/migrations/1_first.sql'), 'create table a (id int);\n');
    commit('edit');

    const result = check();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('db/migrations/1_first.sql');
  });

  it('fails when a migration on main was renamed', () => {
    renameSync(join(repo, 'db/migrations/1_first.sql'), join(repo, 'db/migrations/1_renamed.sql'));
    commit('rename');

    const result = check();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('db/migrations/1_first.sql');
  });

  it('fails when a migration on main was deleted', () => {
    rmSync(join(repo, 'db/migrations/1_first.sql'));
    commit('delete');

    const result = check();

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('db/migrations/1_first.sql');
  });

  function check() {
    return spawnSync(process.execPath, [script, 'main'], { cwd: repo, encoding: 'utf8' });
  }

  function commit(message: string) {
    git('add', '--all');
    git('commit', '--quiet', '--message', message);
  }

  function git(...args: string[]) {
    execFileSync('git', args, { cwd: repo });
  }
});
