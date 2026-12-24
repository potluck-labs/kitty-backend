export interface NameMatchingRow {
  input: string;
  key: string;
}

const SECTION_HEADING = '## Name matching';

/**
 * Reads the Input and Key of every row in the table of the "Name matching" section of the
 * contract's description. It finds the columns by their headings, so it doesn't depend on the
 * row count, the column order, or where the section sits. Throws when there is no table to run.
 */
export function readNameMatchingTable(description: string): NameMatchingRow[] {
  const section = nameMatchingSection(description);
  const headerIndex = section.findIndex((line) => line.startsWith('|'));
  const header = section[headerIndex];
  if (header === undefined) {
    throw new Error(`The "${SECTION_HEADING}" section has no table.`);
  }
  const headings = cells(header);
  const inputColumn = headings.indexOf('Input');
  const keyColumn = headings.indexOf('Key');
  if (inputColumn === -1 || keyColumn === -1) {
    throw new Error(`The "${SECTION_HEADING}" table has no Input and Key columns.`);
  }

  // The row after the header is the |---| separator.
  const rows: NameMatchingRow[] = [];
  for (const line of section.slice(headerIndex + 2)) {
    if (!line.startsWith('|')) break;
    const row = cells(line);
    rows.push({ input: value(row[inputColumn]), key: value(row[keyColumn]) });
  }
  if (rows.length === 0) {
    throw new Error(`The "${SECTION_HEADING}" table has no rows.`);
  }
  return rows;
}

const NODE_VERSION_CLAUSE = '`process.versions.unicode` (Node) is not ';

/**
 * Reads the exact value `process.versions.unicode` must report, from the backticked string after
 * "`process.versions.unicode` (Node) is not " in the "Name matching" section. Throws when the
 * section doesn't name that value.
 */
export function readUnicodeVersion(description: string): string {
  const text = nameMatchingSection(description).join(' ');
  const start = text.indexOf(NODE_VERSION_CLAUSE);
  const version =
    start === -1 ? undefined : /^`([^`]+)`/.exec(text.slice(start + NODE_VERSION_CLAUSE.length));
  if (version?.[1] === undefined) {
    throw new Error(
      `The "${SECTION_HEADING}" section names no value after "${NODE_VERSION_CLAUSE}".`,
    );
  }
  return version[1];
}

/** The trimmed lines of the "Name matching" section, without its heading. */
function nameMatchingSection(description: string): string[] {
  const lines = description.split('\n').map((line) => line.trim());
  const start = lines.indexOf(SECTION_HEADING);
  if (start === -1) {
    throw new Error(`The contract's description has no "${SECTION_HEADING}" section.`);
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
function value(cell: string | undefined): string {
  if (cell === undefined) throw new Error('A row of the name-matching table is missing a cell.');
  if (cell === '(empty)') return '';
  return /^`(.*)`$/.exec(cell)?.[1] ?? cell;
}
