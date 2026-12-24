import { describe, expect, it } from 'vitest';
import { matchKey } from '../../src/shared/match-key.js';
import { contract } from '../support/contract.js';
import { readNameMatchingTable, readUnicodeVersion } from '../support/name-matching-table.js';

// The table in the "Name matching" section of `contracts/channel-api.yaml`. The bot runs the same
// table, so a row added in `kitty` becomes a case here with the next copy of the contract.
describe('matchKey', () => {
  it.each(readNameMatchingTable(contract.description))('$input gives "$key"', ({ input, key }) => {
    expect(matchKey(input)).toBe(key);
  });
});

describe('the Unicode version', () => {
  // Both services use the same Unicode version, so the bot and the backend give the same key for
  // every name.
  it('is the one the contract names', () => {
    expect(process.versions.unicode).toBe(readUnicodeVersion(contract.description));
  });
});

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

  it('fails when the table has no rows', () => {
    const description = '## Name matching\n\n| Input | Key | Note |\n|---|---|---|\n\nText.\n';
    expect(() => readNameMatchingTable(description)).toThrow(/no rows/);
  });
});
