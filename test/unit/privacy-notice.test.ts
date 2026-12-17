import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPrivacyNotices } from '../../src/users/adapters/privacy-notice-files.js';
import { currentNotice } from '../../src/users/domain/privacy-notice.js';

function noticeFolder(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'kitty-notices-'));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

describe('currentNotice', () => {
  it('is the notice with the highest version, whatever order they come in', () => {
    const notices = [
      { version: 2, markdown: 'Two' },
      { version: 10, markdown: 'Ten' },
      { version: 1, markdown: 'One' },
    ];

    expect(currentNotice(notices)).toEqual({ version: 10, markdown: 'Ten' });
  });

  it('refuses an empty list, so the backend never runs without a notice', () => {
    expect(() => currentNotice([])).toThrow('There is no privacy notice.');
  });
});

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
