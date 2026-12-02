/**
 * A small CSV reader (RFC 4180) for the files Finance imports: opening balances, open items, payroll journals and
 * the accountant's VAT figures. Dutch software writes `;`, English `,`, some a tab; quotes, doubled quotes inside
 * them, line breaks inside quotes, a byte-order mark and CRLF are all taken. Pure.
 */

export type CsvDelimiter = ';' | ',' | '\t';

export class CsvError extends Error {
  constructor(
    readonly code: 'unterminated_quote' | 'too_large',
    /** The 1-based line the problem starts on. */
    readonly line: number,
  ) {
    super(`csv ${code} at line ${line}`);
    this.name = 'CsvError';
  }
}

export interface CsvParsed {
  delimiter: CsvDelimiter;
  /** The records, each with the 1-based line it starts on; blank lines are left out. */
  rows: { line: number; cells: string[] }[];
}

const CANDIDATES: readonly CsvDelimiter[] = [';', ',', '\t'];

/**
 * The delimiter a file uses: the candidate that splits the first lines into the same number of fields, more than
 * one, most often; quoted text doesn't count. Ties go to `;`, then `,` (Dutch files write decimal commas, so a `;`
 * file is often also full of commas).
 */
export function detectDelimiter(text: string): CsvDelimiter {
  const sample = stripBom(text).slice(0, 64 * 1024);
  let best: { delimiter: CsvDelimiter; score: number } = { delimiter: ';', score: -1 };
  for (const delimiter of CANDIDATES) {
    let rows: string[][];
    try {
      rows = records(sample, delimiter, 20, true).map((r) => r.cells);
    } catch {
      continue;
    }
    if (rows.length === 0) continue;
    const widths = rows.map((r) => r.length);
    const first = widths[0] ?? 1;
    if (first < 2) continue;
    const same = widths.filter((w) => w === first).length;
    const score = same * 100 + first;
    if (score > best.score) best = { delimiter, score };
  }
  return best.delimiter;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/** The records of a CSV text. Throws `CsvError` for a quote that never closes or more than `maxRows` records. */
export function parseCsv(
  text: string,
  options: { delimiter?: CsvDelimiter; maxRows?: number } = {},
): CsvParsed {
  const body = stripBom(text);
  const delimiter = options.delimiter ?? detectDelimiter(body);
  return { delimiter, rows: records(body, delimiter, options.maxRows ?? 1_000_000, false) };
}

function records(
  text: string,
  delimiter: CsvDelimiter,
  maxRows: number,
  sampling: boolean,
): { line: number; cells: string[] }[] {
  const out: { line: number; cells: string[] }[] = [];
  let cells: string[] = [];
  let cell = '';
  let quoted = false;
  let wasQuoted = false;
  let line = 1;
  let startLine = 1;
  let quoteLine = 1;
  const endRecord = () => {
    cells.push(wasQuoted ? cell : cell.trim());
    if (!(cells.length === 1 && cells[0] === '' && !wasQuoted)) {
      if (out.length >= maxRows) {
        if (sampling) return false;
        throw new CsvError('too_large', startLine);
      }
      out.push({ line: startLine, cells });
    }
    cells = [];
    cell = '';
    wasQuoted = false;
    return true;
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else {
        if (c === '\n' || (c === '\r' && text[i + 1] !== '\n')) line++;
        cell += c;
      }
      continue;
    }
    if (c === '"' && cell.trim() === '' && !wasQuoted) {
      quoted = true;
      wasQuoted = true;
      quoteLine = line;
      cell = '';
    } else if (c === delimiter) {
      cells.push(wasQuoted ? cell : cell.trim());
      cell = '';
      wasQuoted = false;
    } else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      if (!endRecord()) return out;
      line++;
      startLine = line;
    } else if (!wasQuoted) {
      // Text after a closing quote (`"a"b`) is not RFC 4180; it is dropped rather than glued on.
      cell += c;
    }
  }
  if (quoted) {
    if (sampling) return out;
    throw new CsvError('unterminated_quote', quoteLine);
  }
  if (cell !== '' || cells.length > 0 || wasQuoted) endRecord();
  return out;
}

/** A header cell made comparable: lower case, accents and punctuation gone, single spaces. */
export function normalizeHeader(cell: string): string {
  return cell
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim();
}

/**
 * Which column holds each wanted field, from a header row and the names each field may go by (already normalized
 * with `normalizeHeader`). A field no column names is left out.
 */
export function mapColumns<K extends string>(
  header: readonly string[],
  aliases: Readonly<Record<K, readonly string[]>>,
): Partial<Record<K, number>> {
  const names = header.map(normalizeHeader);
  const found: Partial<Record<K, number>> = {};
  for (const key of Object.keys(aliases) as K[]) {
    const index = names.findIndex((n) => aliases[key].includes(n));
    if (index >= 0) found[key] = index;
  }
  return found;
}
