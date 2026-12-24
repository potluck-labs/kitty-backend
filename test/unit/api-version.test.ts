import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readApiVersion } from '../../src/contract/api-version.js';

function contractFile(yaml: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'kitty-contract-')), 'channel-api.yaml');
  writeFileSync(path, yaml);
  return path;
}

describe('readApiVersion', () => {
  it('reads info.version from the contract file, so a new copy changes it with no code change', () => {
    const path = contractFile(
      'openapi: 3.1.0\ninfo:\n  title: Kitty\n  version: 2.3.4\npaths: {}\n',
    );

    expect(readApiVersion(path)).toBe('2.3.4');
  });

  it('refuses a contract whose info.version is not a semantic version', () => {
    const path = contractFile('openapi: 3.1.0\ninfo:\n  title: Kitty\n  version: latest\n');

    expect(() => readApiVersion(path)).toThrow(/info\.version/);
  });
});
