import { describe, expect, it } from 'vitest';
import {
  isTooEarlyForTransactionDate,
  transactionDate,
} from '../../src/shared/transaction-date.js';
import { contract } from '../support/contract.js';
import { loadTable, readDateTable, readTimeZoneDataVersion } from '../support/contract-sections.js';

// The table in the "Dates" section of `contracts/channel-api.yaml`. The backend checks the moment
// and the time zone against the Transaction date, and the bot checks the rest of each row. A row
// added in `kitty` becomes a case here with the next copy of the contract.
const { rows, tableError } = loadTable(() => readDateTable(contract.description));

describe('transactionDate', () => {
  it('reads the table from the contract', () => {
    if (tableError !== undefined) throw tableError;
  });

  it.each(rows)('$moment in $timeZone gives $transactionDate', (row) => {
    expect(transactionDate(new Date(row.moment), row.timeZone)).toBe(row.transactionDate);
  });

  it('gives one moment a different date in two time zones', () => {
    const happenedAt = new Date('2026-11-30T23:30:00Z');
    expect(transactionDate(happenedAt, 'Europe/Lisbon')).toBe('2026-11-30');
    expect(transactionDate(happenedAt, 'Europe/Berlin')).toBe('2026-12-01');
  });

  it.each(['Mars/Olympus', ''])('refuses the unknown time zone "%s"', (timeZone) => {
    expect(() => transactionDate(new Date('2026-11-30T23:30:00Z'), timeZone)).toThrow(RangeError);
  });

  it('refuses an invalid moment', () => {
    expect(() => transactionDate(new Date('not a moment'), 'Europe/Berlin')).toThrow(RangeError);
  });

  it('gives the first and the last date with a four-digit year', () => {
    expect(transactionDate(new Date('0001-01-01T00:00:00Z'), 'UTC')).toBe('0001-01-01');
    expect(transactionDate(new Date('9999-12-31T22:59:59Z'), 'Europe/Berlin')).toBe('9999-12-31');
  });

  it.each([
    ['after the year 9999 in the time zone', '9999-12-31T23:00:00Z', 'Europe/Berlin'],
    ['before the year 1 in the time zone', '0001-01-01T00:00:00Z', 'America/New_York'],
    ['in the year 0', '0000-06-01T00:00:00Z', 'UTC'],
  ])('refuses a date %s', (_, moment, timeZone) => {
    expect(() => transactionDate(new Date(moment), timeZone)).toThrow(RangeError);
  });
});

describe('isTooEarlyForTransactionDate', () => {
  it('lets through only moments with a date in every time zone', () => {
    const first = new Date('0001-01-02T00:00:00.000Z');

    expect(isTooEarlyForTransactionDate(first)).toBe(false);
    for (const timeZone of Intl.supportedValuesOf('timeZone')) {
      expect(transactionDate(first, timeZone)).toMatch(/^0001-01-0[12]$/);
    }
    expect(isTooEarlyForTransactionDate(new Date('0001-01-01T23:59:59.999Z'))).toBe(true);
  });
});

describe('the IANA time zone data', () => {
  // Both services use the same release, so the bot and the backend give the same date for every
  // moment.
  it('is the release the contract names', () => {
    expect(process.versions.tz).toBe(readTimeZoneDataVersion(contract.description));
  });
});
