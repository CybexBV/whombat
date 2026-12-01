/**
 * The VAT return as the accountant filed it, as CSV: rubric; base; VAT. Amounts may be whole euros as the return
 * writes them or with cents. Rubrics without a base column (5a–5g) or without a VAT column (1e, 3a–3c) keep only the
 * column they have.
 */

import { type ImportProblem, VatRubric } from '@whombat/core';
import { rubricColumns } from '@whombat/core/finance';
import { amountCell, cell, headerColumns, ProblemList, readCsv } from './csv-common';

export interface ReferenceVatRow {
  line: number;
  rubric: VatRubric;
  base: number | null;
  vat: number | null;
}

export interface ReferenceVatCsv {
  rows: ReferenceVatRow[];
  problems: ImportProblem[];
}

const COLUMNS = {
  rubric: ['rubric', 'rubriek', 'box', 'vak'],
  base: ['base', 'grondslag', 'omzet', 'turnover', 'bedrag', 'amount'],
  vat: ['vat', 'btw', 'omzetbelasting', 'tax'],
} as const;

/** `1a`, `1A`, `rubriek 1a`, `1 a` → `1a`; null when it isn't a rubric of the return. */
export function rubricOf(text: string): VatRubric | null {
  const key = text
    .toLowerCase()
    .replace(/^(rubriek|rubric|box|vak)\s*/, '')
    .replace(/[\s.]/g, '');
  const parsed = VatRubric.safeParse(key);
  return parsed.success ? parsed.data : null;
}

/** Read the accountant's return. A rubric twice is a duplicate. */
export function parseReferenceVatCsv(input: string | Uint8Array): ReferenceVatCsv {
  const problems = new ProblemList();
  const csv = readCsv(input, problems);
  if (!csv) return { rows: [], problems: problems.list };
  const mapped =
    headerColumns(csv.rows, COLUMNS, ['rubric']) ??
    ((csv.rows[0]?.cells.length ?? 0) >= 2 && rubricOf(csv.rows[0]?.cells[0] ?? '')
      ? { columns: { rubric: 0, base: 1, vat: 2 }, data: csv.rows }
      : null);
  if (!mapped || (mapped.columns.base === undefined && mapped.columns.vat === undefined)) {
    problems.add('wrong_format', null);
    return { rows: [], problems: problems.list };
  }
  const { columns, data } = mapped;
  const rows: ReferenceVatRow[] = [];
  const seen = new Set<VatRubric>();
  for (const { line, cells } of data) {
    const at = `line ${line}`;
    const rubric = rubricOf(cell(cells, columns.rubric));
    if (!rubric) {
      problems.add('wrong_format', at);
      continue;
    }
    const base = amountCell(cell(cells, columns.base), csv.notation);
    const vat = amountCell(cell(cells, columns.vat), csv.notation);
    if (base === undefined || vat === undefined) {
      problems.add('unreadable', at);
      continue;
    }
    const has = rubricColumns(rubric);
    // A figure in a column the rubric doesn't have is left out and said, not added somewhere else.
    if ((!has.base && base !== null && base !== 0) || (!has.vat && vat !== null && vat !== 0)) {
      problems.add('wrong_format', at, false);
    }
    if (seen.has(rubric)) problems.add('duplicate', `rubric ${rubric}`);
    seen.add(rubric);
    rows.push({ line, rubric, base: has.base ? base : null, vat: has.vat ? vat : null });
  }
  return { rows, problems: problems.list };
}
