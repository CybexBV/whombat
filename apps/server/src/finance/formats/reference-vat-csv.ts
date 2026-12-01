/**
 * The VAT return as the accountant filed it, as CSV: rubric; base; VAT. A Dutch return is in euros, so the amounts are
 * read as euros whatever the books keep, and a file naming another currency is refused. Amounts may be whole euros as
 * the return writes them or with cents. Rubrics without a base column (5a–5g) or without a VAT column (1e, 3a–3c) keep
 * only the column they have. A file may also say the period it is for and the VAT id it was filed under (a column
 * each); the import compares those with the period and business it is imported for.
 */

import { type ImportProblem, type PeriodKey, VatRubric } from '@whombat/core';
import { normalizeVatId, parseMonthText, rubricColumns } from '@whombat/core/finance';
import { amountTexts, cell, csvAmounts, csvMoney, headerColumns, ProblemList, readCsv } from './csv-common';

export interface ReferenceVatRow {
  line: number;
  rubric: VatRubric;
  base: number | null;
  vat: number | null;
}

export interface ReferenceVatCsv {
  rows: ReferenceVatRow[];
  /** The period the file says it is for, when it has a period column. */
  period: PeriodKey | null;
  /** The VAT ids the file says it was filed under, when it has a column for them. */
  vatIds: string[];
  problems: ImportProblem[];
}

const COLUMNS = {
  rubric: ['rubric', 'rubriek', 'box', 'vak'],
  base: ['base', 'grondslag', 'omzet', 'turnover', 'bedrag', 'amount'],
  vat: ['vat', 'btw', 'omzetbelasting', 'tax'],
  period: ['period', 'periode', 'tijdvak', 'aangifteperiode', 'aangiftetijdvak'],
  vatId: ['vat id', 'vat number', 'btw id', 'btw nummer', 'btw identificatienummer', 'omzetbelastingnummer'],
} as const;

/** A VAT period from text: `2026-Q1`, `Q1 2026`, `1e kwartaal 2026`, a month, or a year. Null when it isn't one. */
export function periodOf(text: string): PeriodKey | null {
  const s = text.trim().toLowerCase();
  let m = /^(\d{4})\s*[-/ ]?\s*[qk]([1-4])$/.exec(s);
  if (m) return `${m[1]}-Q${m[2]}`;
  m = /^(?:[qk]([1-4])|([1-4])e?\s*kwartaal)\s*[-/ ]?\s*(\d{4})$/.exec(s);
  if (m) return `${m[3]}-Q${m[1] ?? m[2]}`;
  if (/^\d{4}$/.test(s)) return s;
  return parseMonthText(s);
}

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
  const money = csvMoney('EUR');
  const csv = readCsv(input, problems);
  const none = { rows: [], period: null, vatIds: [], problems: problems.list };
  if (!csv) return none;
  const mapped =
    headerColumns(csv.rows, COLUMNS, ['rubric'], money, problems) ??
    ((csv.rows[0]?.cells.length ?? 0) >= 2 && rubricOf(csv.rows[0]?.cells[0] ?? '')
      ? { columns: { rubric: 0, base: 1, vat: 2 }, data: csv.rows }
      : null);
  if (!mapped || (mapped.columns.base === undefined && mapped.columns.vat === undefined)) {
    problems.add('wrong_format', null);
    return none;
  }
  const { data } = mapped;
  const columns: Partial<Record<keyof typeof COLUMNS | 'currency', number>> = mapped.columns;
  const amounts = csvAmounts(amountTexts(data, [columns.base, columns.vat]), money, problems);
  if (!amounts) return none;
  const rows: ReferenceVatRow[] = [];
  const seen = new Set<VatRubric>();
  const periods = new Set<string>();
  const vatIds = new Set<string>();
  for (const { line, cells } of data) {
    const at = `line ${line}`;
    const rubric = rubricOf(cell(cells, columns.rubric));
    if (!rubric) {
      problems.add('wrong_format', at);
      continue;
    }
    const periodText = cell(cells, columns.period);
    if (periodText) {
      const period = periodOf(periodText);
      if (period) periods.add(period);
      else problems.add('unreadable', `${at} period`);
    }
    const vatId = normalizeVatId(cell(cells, columns.vatId));
    if (vatId) vatIds.add(vatId);
    const base = amounts.read(cell(cells, columns.base));
    const vat = amounts.read(cell(cells, columns.vat));
    if (
      base === 'other_currency' ||
      vat === 'other_currency' ||
      !amounts.rowCurrencyFits(cell(cells, columns.currency))
    ) {
      problems.add('other_currency', at);
      continue;
    }
    if (typeof base === 'string' || typeof vat === 'string') {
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
  // One return is for one period: rows naming two can't both be it.
  if (periods.size > 1) problems.add('wrong_format', 'period');
  return {
    rows,
    period: periods.size === 1 ? ([...periods][0] as PeriodKey) : null,
    vatIds: [...vatIds],
    problems: problems.list,
  };
}
