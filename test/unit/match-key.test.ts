import { describe, expect, it } from 'vitest';
import { matchKey } from '../../src/shared/match-key.js';
import { contract } from '../support/contract.js';
import {
  type NameMatchingRow,
  readNameMatchingTable,
  readUnicodeVersion,
} from '../support/contract-sections.js';

// The table in the "Name matching" section of `contracts/channel-api.yaml`. The bot runs the same
// table, so a row added in `kitty` becomes a case here with the next copy of the contract.
// A table that can't be read fails the first test below instead of the file's loading.
let rows: NameMatchingRow[] = [];
let tableError: Error | undefined;
try {
  rows = readNameMatchingTable(contract.description);
} catch (error) {
  tableError = error instanceof Error ? error : new Error(String(error));
}

describe('matchKey', () => {
  it('reads the table from the contract', () => {
    if (tableError !== undefined) throw tableError;
  });

  it.each(rows)('$input gives "$key"', ({ input, key }) => {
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
