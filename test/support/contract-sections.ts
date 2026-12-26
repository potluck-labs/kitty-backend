// Readers for values the sections of the contract's description name: the name-matching table,
// the Unicode version, the date table, and the IANA time zone data release.

export interface NameMatchingRow {
  input: string;
  key: string;
}

/** A row of the date table, without the local date and time, which only the bot checks. */
export interface DateRow {
  timeZone: string;
  moment: string;
  transactionDate: string;
}

const NAME_MATCHING = '## Name matching';
const DATES = '## Dates';

/**
 * Reads the Input and Key of every row in the table of the "Name matching" section of the
 * contract's description. "(empty)" is the empty key. Throws when there is no table to run.
 */
export function readNameMatchingTable(description: string): NameMatchingRow[] {
  return readTable(description, NAME_MATCHING, ['Input', 'Key']).map((row) => ({
    input: row.Input,
    key: row.Key === '(empty)' ? '' : row.Key,
  }));
}

/**
 * Reads the time zone, the moment, and the Transaction date of every row in the table of the
 * "Dates" section of the contract's description. Throws when there is no table to run.
 */
export function readDateTable(description: string): DateRow[] {
  const columns = ['Time zone', 'Moment (UTC)', 'Transaction date'] as const;
  return readTable(description, DATES, columns).map((row) => ({
    timeZone: row['Time zone'],
    moment: row['Moment (UTC)'],
    transactionDate: row['Transaction date'],
  }));
}

/**
 * Reads a table for `it.each`, which needs the rows while the test file loads. A table that can't
 * be read gives no rows and its error, so that a test can fail instead of the file's loading.
 */
export function loadTable<Row>(read: () => Row[]): { rows: Row[]; tableError?: Error } {
  try {
    return { rows: read() };
  } catch (error) {
    return { rows: [], tableError: error instanceof Error ? error : new Error(String(error)) };
  }
}

/**
 * Reads the exact value `process.versions.unicode` must report, from the backticked string after
 * "`process.versions.unicode` (Node) is not " in the "Name matching" section. Throws when the
 * section doesn't name that value.
 */
export function readUnicodeVersion(description: string): string {
  return readNodeValue(description, NAME_MATCHING, 'process.versions.unicode');
}

/**
 * Reads the exact value `process.versions.tz` must report, from the first backticked string after
 * "`process.versions.tz` (Node)" and "is not " in the "Dates" section. Throws when the section
 * doesn't name that value.
 */
export function readTimeZoneDataVersion(description: string): string {
  return readNodeValue(description, DATES, 'process.versions.tz');
}

/** The value in "`<property>` (Node) ... is not `<value>`" in one sentence of the section. */
function readNodeValue(description: string, heading: string, property: string): string {
  const text = section(description, heading).join(' ');
  const clause = `\`${property}\` (Node)`;
  const start = text.indexOf(clause);
  // A dot that ends the sentence is followed by a space; a dot inside `a.b` is not.
  const value =
    start === -1 ? undefined : /^(?:[^.]|\.(?=\S))*? is not `([^`]+)`/.exec(text.slice(start));
  if (value?.[1] === undefined) {
    throw new Error(`The "${heading}" section names no value that ${clause} must not differ from.`);
  }
  return value[1];
}

/**
 * The named columns of every row in the first table of one section. It finds the columns by their
 * headings, so it doesn't depend on the row count, the column order, or where the section sits.
 * Throws when the section has no table, or the table lacks a column, a cell, or any row.
 */
function readTable<Column extends string>(
  description: string,
  heading: string,
  columns: readonly Column[],
): Record<Column, string>[] {
  const lines = section(description, heading);
  const headerIndex = lines.findIndex((line) => line.startsWith('|'));
  if (headerIndex === -1) {
    throw new Error(`The "${heading}" section has no table.`);
  }
  const headings = cells(lines[headerIndex] ?? '');
  const missing = columns.filter((column) => !headings.includes(column));
  if (missing.length > 0) {
    throw new Error(`The "${heading}" table has no column ${missing.join(' or ')}.`);
  }
  const separator = lines[headerIndex + 1] ?? '';
  if (!/^\|(\s*:?-+:?\s*\|)+$/.test(separator)) {
    throw new Error(`The "${heading}" table's header is not followed by a |---| separator.`);
  }

  const rows: Record<Column, string>[] = [];
  for (const line of lines.slice(headerIndex + 2)) {
    if (!line.startsWith('|')) break;
    const row = cells(line);
    const entries = columns.map((column) => {
      const cell = row[headings.indexOf(column)];
      if (cell === undefined) throw new Error(`A row of the "${heading}" table is missing a cell.`);
      return [column, cellText(cell)];
    });
    rows.push(Object.fromEntries(entries) as Record<Column, string>);
  }
  if (rows.length === 0) {
    throw new Error(`The "${heading}" table has no rows.`);
  }
  return rows;
}

/** The trimmed lines of one section of the description, without its heading. */
function section(description: string, heading: string): string[] {
  const lines = description.split('\n').map((line) => line.trim());
  const start = lines.indexOf(heading);
  if (start === -1) {
    throw new Error(`The contract's description has no "${heading}" section.`);
  }
  const end = lines.findIndex((line, index) => index > start && line.startsWith('## '));
  return lines.slice(start + 1, end === -1 ? undefined : end);
}

function cells(line: string): string[] {
  return line
    .split('|')
    .slice(1, -1)
    .map((cell) => cell.trim());
}

/** A cell's text without its backticks. */
function cellText(cell: string): string {
  return /^`(.*)`$/.exec(cell)?.[1] ?? cell;
}
