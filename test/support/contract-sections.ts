// Readers for values the sections of the contract's description name: the name-matching table,
// the Unicode version, and the IANA time zone data release.

export interface NameMatchingRow {
  input: string;
  key: string;
}

const NAME_MATCHING = '## Name matching';
const DATES = '## Dates';

/**
 * Reads the Input and Key of every row in the table of the "Name matching" section of the
 * contract's description. It finds the columns by their headings, so it doesn't depend on the
 * row count, the column order, or where the section sits. Throws when there is no table to run.
 */
export function readNameMatchingTable(description: string): NameMatchingRow[] {
  const lines = section(description, NAME_MATCHING);
  const headerIndex = lines.findIndex((line) => line.startsWith('|'));
  if (headerIndex === -1) {
    throw new Error(`The "${NAME_MATCHING}" section has no table.`);
  }
  const headings = cells(lines[headerIndex] ?? '');
  const inputColumn = headings.indexOf('Input');
  const keyColumn = headings.indexOf('Key');
  if (inputColumn === -1 || keyColumn === -1) {
    throw new Error(`The "${NAME_MATCHING}" table has no Input and Key columns.`);
  }
  const separator = lines[headerIndex + 1] ?? '';
  if (!/^\|(\s*:?-+:?\s*\|)+$/.test(separator)) {
    throw new Error(`The "${NAME_MATCHING}" table's header is not followed by a |---| separator.`);
  }

  const rows: NameMatchingRow[] = [];
  for (const line of lines.slice(headerIndex + 2)) {
    if (!line.startsWith('|')) break;
    const row = cells(line);
    rows.push({ input: cellText(row[inputColumn]), key: cellText(row[keyColumn]) });
  }
  if (rows.length === 0) {
    throw new Error(`The "${NAME_MATCHING}" table has no rows.`);
  }
  return rows;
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

/** A cell's text without its backticks. "(empty)" is the empty key. */
function cellText(cell: string | undefined): string {
  if (cell === undefined) throw new Error('A row of the name-matching table is missing a cell.');
  if (cell === '(empty)') return '';
  return /^`(.*)`$/.exec(cell)?.[1] ?? cell;
}
