import { describe, expect, it } from 'vitest';
import { matchKey } from '../../src/shared/match-key.js';
import { contract } from '../support/contract.js';
import { readNameMatchingTable } from '../support/name-matching-table.js';

// The table in the "Name matching" section of `contracts/channel-api.yaml`. The bot runs the same
// table, so a row added in `kitty` becomes a case here with the next copy of the contract.
describe('matchKey', () => {
  it.each(readNameMatchingTable(contract.description))('$input gives "$key"', ({ input, key }) => {
    expect(matchKey(input)).toBe(key);
  });
});

describe('the Unicode version', () => {
  // Both services use Unicode 16.0, so the bot and the backend give the same key for every name.
  it('is 16.0', () => {
    expect(process.versions.unicode).toBe('16.0');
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
