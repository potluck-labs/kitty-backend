import { describe, expect, it } from 'vitest';
import {
  readNameMatchingTable,
  readTimeZoneDataVersion,
  readUnicodeVersion,
} from '../support/contract-sections.js';

describe('readUnicodeVersion', () => {
  const sentence =
    'Both services use Unicode 17.0: Node 26 in the backend and Python 3.15 in the bot. ' +
    "Each service's CI fails when `process.versions.unicode` (Node) is not `17.0`, or " +
    '`unicodedata.unidata_version` (Python) is not `17.0.0`.';

  it('reads the Node value from the "Name matching" section', () => {
    const description = `## Name matching\n\n${sentence}\n\n## Errors\n`;
    expect(readUnicodeVersion(description)).toBe('17.0');
  });

  it('ignores the value in another section', () => {
    const description = `## Name matching\n\nNo version.\n\n## Errors\n\n${sentence}\n`;
    expect(() => readUnicodeVersion(description)).toThrow(/process\.versions\.unicode/);
  });

  it('fails when the section names no Node value', () => {
    const description =
      '## Name matching\n\nBoth services use Unicode 17.0. ' +
      "Each service's CI fails when the version differs.\n";
    expect(() => readUnicodeVersion(description)).toThrow(/process\.versions\.unicode/);
  });

  it('fails when the section is missing', () => {
    expect(() => readUnicodeVersion(`## Errors\n\n${sentence}\n`)).toThrow(/Name matching/);
  });
});

describe('readTimeZoneDataVersion', () => {
  const sentence =
    "Each service's CI fails when `process.versions.tz` (Node) or `tzdata.IANA_VERSION` " +
    '(Python) is not `2026e`. A time zone data upgrade is then one change.';

  it('reads the Node value from the "Dates" section', () => {
    const description = `## Name matching\n\nText.\n\n## Dates\n\n${sentence}\n\n## Errors\n`;
    expect(readTimeZoneDataVersion(description)).toBe('2026e');
  });

  it('ignores the value in another section', () => {
    const description = `## Dates\n\nNo release.\n\n## Errors\n\n${sentence}\n`;
    expect(() => readTimeZoneDataVersion(description)).toThrow(/process\.versions\.tz/);
  });

  it('fails when the section names no Node value', () => {
    const description =
      "## Dates\n\nEach service's CI fails when `process.versions.tz` (Node) differs.\n";
    expect(() => readTimeZoneDataVersion(description)).toThrow(/process\.versions\.tz/);
  });

  it('fails when the section is missing', () => {
    expect(() => readTimeZoneDataVersion(`## Errors\n\n${sentence}\n`)).toThrow(/Dates/);
  });
});

describe('readNameMatchingTable', () => {
  const table = [
    '| Input | Key | Note |',
    '|---|---|---|',
    '| `Eating out` | `eatingout` | |',
    '| `!!!` | (empty) | No letter or digit. |',
  ].join('\n');

  it('reads the Input and Key of each row, with (empty) as the empty key', () => {
    const description = `# API\n\n## Name matching\n\nSome text.\n\n${table}\n\nMore text.\n\n## Errors\n`;
    expect(readNameMatchingTable(description)).toEqual([
      { input: 'Eating out', key: 'eatingout' },
      { input: '!!!', key: '' },
    ]);
  });

  it('ignores a table in another section', () => {
    const description = `## Errors\n\n${table}\n\n## Name matching\n\nNo table yet.\n`;
    expect(() => readNameMatchingTable(description)).toThrow(/table/);
  });

  it('fails when the section is missing', () => {
    expect(() => readNameMatchingTable(`## Errors\n\n${table}\n`)).toThrow(/Name matching/);
  });

  it('fails when the header is not followed by a separator', () => {
    const description = '## Name matching\n\n| Input | Key |\n| `a` | `a` |\n| `b` | `b` |\n';
    expect(() => readNameMatchingTable(description)).toThrow(/separator/);
  });

  it('fails when the table has no rows', () => {
    const description = '## Name matching\n\n| Input | Key | Note |\n|---|---|---|\n\nText.\n';
    expect(() => readNameMatchingTable(description)).toThrow(/no rows/);
  });
});
