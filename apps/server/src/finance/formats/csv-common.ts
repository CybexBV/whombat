/**
 * What the CSV imports share: the file's bytes as text, its rows with the header mapped by the names a column may go
 * by (Dutch and English), amounts read in the notation the delimiter suggests, and problems as codes with a line.
 */

import type { ImportProblem } from '@whombat/core';
import {
  type AmountNotation,
  CsvError,
  type CsvParsed,
  mapColumns,
  parseAmount,
  parseCsv,
} from '@whombat/core/finance';
import { decodeXmlBytes } from './xml';

export const CSV_PROBLEMS_MAX = 200;

export class ProblemList {
  readonly list: ImportProblem[] = [];
  add(code: ImportProblem['code'], at: string | null, blocking = true): void {
    if (this.list.length < CSV_PROBLEMS_MAX)
      this.list.push({ code, at: at ? at.slice(0, 80) : null, blocking });
  }
  get blocking(): boolean {
    return this.list.some((p) => p.blocking);
  }
}

/** A CSV file's text and rows, or a problem when it can't be read as CSV. */
export function readCsv(
  input: string | Uint8Array,
  problems: ProblemList,
): (CsvParsed & { notation: AmountNotation }) | null {
  // Bytes are decoded as UTF-8, or Windows-1252 when they aren't valid UTF-8, as older exports are.
  const text = typeof input === 'string' ? input : decodeXmlBytes(input);
  try {
    const parsed = parseCsv(text);
    // A semicolon file is Dutch (decimal commas); a comma file can only be English unless its amounts are quoted.
    const notation: AmountNotation =
      parsed.delimiter === ';' ? 'nl' : parsed.delimiter === ',' ? 'en' : 'auto';
    return { ...parsed, notation };
  } catch (error) {
    if (error instanceof CsvError) {
      problems.add(error.code === 'too_large' ? 'too_large' : 'unreadable', `line ${error.line}`);
      return null;
    }
    throw error;
  }
}

/**
 * The column of each field from the first row when it is a header (it names at least the `required` fields), with
 * the data rows after it; null columns when the first row isn't one.
 */
export function headerColumns<A extends Readonly<Record<string, readonly string[]>>>(
  rows: CsvParsed['rows'],
  aliases: A,
  required: readonly (keyof A & string)[],
): { columns: Partial<Record<keyof A & string, number>>; data: CsvParsed['rows'] } | null {
  const first = rows[0];
  if (!first) return null;
  const columns: Partial<Record<keyof A & string, number>> = mapColumns(first.cells, aliases);
  if (!required.every((k) => columns[k] !== undefined)) return null;
  return { columns, data: rows.slice(1) };
}

export function cell(cells: readonly string[], index: number | undefined): string {
  return index === undefined ? '' : (cells[index] ?? '').trim();
}

/** An amount cell: null when empty, `undefined` when it isn't an amount. */
export function amountCell(text: string, notation: AmountNotation): number | null | undefined {
  if (!text.trim()) return null;
  return parseAmount(text, { notation }) ?? undefined;
}
