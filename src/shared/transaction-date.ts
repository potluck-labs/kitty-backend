/**
 * The Transaction date of a moment, as `YYYY-MM-DD`: its calendar date in the time zone of the
 * User who sends the revision (ADR 0014). Compute it once, when the revision is written, and
 * store it. Throws a `RangeError` for an unknown time zone, an invalid moment, or a date outside
 * the years 1 to 9999, which `YYYY-MM-DD` can't hold.
 */
export function transactionDate(happenedAt: Date, timeZone: string): string {
  // `Intl` uses the time zone data that `process.versions.tz` names, and the contract fixes that
  // release. It throws the `RangeError` for an unknown time zone and for an invalid moment.
  const parts = new Intl.DateTimeFormat('en-US', {
    calendar: 'gregory',
    numberingSystem: 'latn',
    era: 'short',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone,
  }).formatToParts(happenedAt);
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((candidate) => candidate.type === type)?.value ?? '';

  const year = part('year');
  // `Intl` counts the years before 1 up again, as 1 BC, 2 BC, so the year alone can't show them.
  if (part('era') !== 'AD' || year.length > 4) {
    throw new RangeError('A Transaction date must be in the years 1 to 9999.');
  }
  return `${year.padStart(4, '0')}-${part('month')}-${part('day')}`;
}

/** A day after the year 1 starts in UTC, so by then it has started in every time zone. */
const EARLIEST_MOMENT = new Date('0001-01-02T00:00:00.000Z');

/**
 * Whether this moment is too early to have a Transaction date in every time zone. One after the
 * year 9999 has none either, but it needs no check here, because the rule against future
 * Transactions refuses it.
 */
export function isTooEarlyForTransactionDate(moment: Date): boolean {
  return moment < EARLIEST_MOMENT;
}
