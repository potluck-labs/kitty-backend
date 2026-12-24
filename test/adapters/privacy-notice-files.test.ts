import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPrivacyNotices } from '../../src/users/adapters/privacy-notice-files.js';

// This adapter reads files, not Postgres, so it needs no Docker.

function noticeFolder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'kitty-notices-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('readPrivacyNotices', () => {
  it('reads each vN.md file as notice version N, word for word', () => {
    const dir = noticeFolder({ 'v1.md': '# One\n', 'v12.md': '# Twelve\r\n\n' });

    expect(readPrivacyNotices(dir).sort((a, b) => a.version - b.version)).toEqual([
      { version: 1, markdown: '# One\n' },
      { version: 12, markdown: '# Twelve\r\n\n' },
    ]);
  });

  it.each(['v0.md', 'v01.md', 'v2.MD', 'notice-3.md', 'README.md'])(
    'refuses a file named %s, so a misnamed notice stops the backend from starting',
    (name) => {
      const dir = noticeFolder({ 'v1.md': '# One\n', [name]: 'text' });

      expect(() => readPrivacyNotices(dir)).toThrow('is not named like v1.md.');
    },
  );
});
