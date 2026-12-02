/**
 * An import's file cut into chunks, outside any transaction (docs/architecture/finance.md, Imports). The chunks come
 * out the same each time the same file is read with the same chunk size, so after a restart the runner skips the ones
 * that were committed and goes on with the next. An opening balance's chunks of balances and items are cut once its
 * accounts and counterparties are there (their own chunks come first), because an item's key names its counterparty.
 */
import type { ImportKind, ImportProblem } from '@whombat/core';
import type { Db } from '../../db/client';
import { camtChunks, previewCamt, readCamt } from '../bank/camt';
import { parsePayrollCsv } from '../formats/payroll-csv';
import { parseReferenceVatCsv } from '../formats/reference-vat-csv';
import { xafDateProblems, xafMonthEndBalances } from '../formats/xaf';
import { financeError } from '../module';
import type { AdministrationRow } from '../views';
import { chartOf } from './chart';
import { uploadProblems } from './document';
import { ACCOUNT_CODE, itemFigures, itemKeyOf, sortedBalances } from './opening';
import { cutRanges } from './ranges';
import {
  businessIdentity,
  distinctFacts,
  factsKey,
  knownCounterparties,
  payrollCompanyProblems,
  readOpening,
  readXaf,
  xafCompanyProblems,
} from './read';
import { referenceVatFileProblems, referenceVatPeriodProblems } from './reference-vat';
import type { ChunkSizes } from './sizes';
import type { ImportRow } from './views';
import type { Chunk, ChunkWork, OpeningPart } from './work';

export interface ImportPlan {
  /** The file's rows, for progress. */
  total: number;
  chunks: AsyncIterable<Chunk>;
}

function refuse(problems: readonly ImportProblem[]): never {
  throw financeError('import_problems', 'This import has a problem that keeps it from running.', {
    problems: problems.filter((p) => p.blocking).slice(0, 200) as never,
  });
}

function slices<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

async function* fixed(chunks: readonly Chunk[]): AsyncIterable<Chunk> {
  yield* chunks;
}

export async function planImport(
  db: Db,
  imp: ImportRow,
  admin: AdministrationRow,
  bytes: Uint8Array,
  sizes: ChunkSizes,
  period: string | null,
): Promise<ImportPlan> {
  // Checked again here, not only on the preview: the file must still be one uploaded for this business.
  const upload = await uploadProblems(db, imp.kind as ImportKind, imp.documentId, admin.id);
  if (upload.length > 0) refuse(upload);
  if (imp.kind === 'camt053') {
    const { preview } = await previewCamt(db, imp.burrowId, admin.id, imp.documentId, bytes);
    if (preview.problems.some((p) => p.blocking)) refuse(preview.problems);
    const { file } = readCamt(bytes);
    if (!file) refuse([{ code: 'unreadable', at: null, blocking: true }]);
    return { total: preview.counts.bankLines, chunks: fixed(camtChunks(file, sizes.bank)) };
  }
  if (imp.kind === 'payroll_csv') {
    const parsed = parsePayrollCsv(bytes, admin.baseCurrency);
    if (parsed.problems.some((p) => p.blocking)) refuse(parsed.problems);
    // Checked again here: the business's identifiers may have changed since the preview.
    const employer = await payrollCompanyProblems(db, admin, parsed);
    if (employer.length > 0) refuse(employer);
    return {
      total: parsed.runs.length,
      chunks: fixed(
        slices(parsed.runs, sizes.payroll).map((runs) => ({
          work: {
            type: 'payroll',
            runs: runs.map((r) => ({
              runRef: r.runRef,
              line: r.line,
              period: r.period,
              lines: r.lines.map((l) => ({
                accountCode: l.accountCode,
                description: l.description,
                debit: l.debit,
                credit: l.credit,
              })),
            })),
          },
          rows: runs.length,
        })),
      ),
    };
  }
  if (imp.kind === 'reference_vat_csv') {
    const parsed = parseReferenceVatCsv(bytes);
    // The business may have changed since the preview (its currency, start or VAT period): the period is checked again.
    const wrong = referenceVatPeriodProblems(admin, period);
    if (wrong.length > 0 || !period) refuse(wrong);
    if (parsed.problems.some((p) => p.blocking)) refuse(parsed.problems);
    const said = referenceVatFileProblems(parsed, period, await businessIdentity(db, admin));
    if (said.length > 0) refuse(said);
    return {
      total: parsed.rows.length,
      chunks: fixed([
        {
          work: {
            type: 'reference_vat',
            period,
            rows: parsed.rows.map((r) => ({ rubric: r.rubric, base: r.base, vat: r.vat })),
          },
          rows: parsed.rows.length,
        },
      ]),
    };
  }
  if (imp.kind === 'xaf' && imp.target === 'reference') return planXafReference(db, admin, bytes, sizes);
  return planOpening(db, imp, admin, bytes, sizes);
}

async function planXafReference(
  db: Db,
  admin: AdministrationRow,
  bytes: Uint8Array,
  sizes: ChunkSizes,
): Promise<ImportPlan> {
  const { file, problems } = readXaf(bytes);
  if (!file) refuse(problems);
  // Checked again here, not only on the preview: the business's identifiers may have changed since.
  const company = await xafCompanyProblems(db, admin, file);
  if (company.length > 0) refuse(company);
  if (file.problems.some((p) => p.blocking)) refuse(file.problems);
  const undated = xafDateProblems(file);
  if (undated.length > 0) refuse(undated);
  const { startDate, endDate } = file.header;
  if (!startDate || !endDate) refuse([{ code: 'missing_field', at: 'header dates', blocking: true }]);
  const accounts = new Map(file.accounts.map((a) => [a.code, a]));
  const rows = xafMonthEndBalances(file).flatMap(({ periodEnd, balances }) =>
    Object.entries(balances)
      .filter(([code]) => ACCOUNT_CODE.test(code))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([accountCode, balance]) => ({
        periodEnd,
        accountCode,
        accountName: accounts.get(accountCode)?.name ?? null,
        rgsCode: accounts.get(accountCode)?.leadCode ?? null,
        balance,
      })),
  );
  const parts = slices(rows, sizes.reference);
  if (parts.length === 0) parts.push([]);
  return {
    total: rows.length,
    chunks: fixed(
      parts.map((part, i) => ({
        work: {
          type: 'reference_balances',
          // The first chunk clears the year the file covers, so a newer file of it replaces the older one whole.
          clear: i === 0 ? { from: startDate, to: endDate } : null,
          span: { from: startDate, to: endDate },
          rows: part,
        },
        rows: part.length,
      })),
    ),
  };
}

async function planOpening(
  db: Db,
  imp: ImportRow,
  admin: AdministrationRow,
  bytes: Uint8Array,
  sizes: ChunkSizes,
): Promise<ImportPlan> {
  const read = await readOpening(db, admin, imp.kind as 'xaf' | 'opening_csv', bytes);
  if (!('file' in read)) refuse(read.problems);
  if (read.problems.some((p) => p.blocking)) refuse(read.problems);
  const { file, date } = read;
  // Every account of the file's chart is offered, whatever the chart has today: adding one that is there changes
  // nothing, and the chunks stay the same after a restart.
  const offered = (file.chart ?? []).filter((a) => ACCOUNT_CODE.test(a.code));
  const facts = distinctFacts((file.items ?? []).map((i) => i.counterparty));
  const total = offered.length + facts.length + (file.balances?.length ?? 0) + (file.items?.length ?? 0);
  async function* chunks(): AsyncIterable<Chunk> {
    for (const accounts of slices(offered, sizes.accounts))
      yield { work: { type: 'accounts', accounts }, rows: accounts.length };
    for (const part of slices(facts, sizes.counterparties))
      yield { work: { type: 'counterparties', facts: part }, rows: part.length };
    // From here the chart and the counterparties are there.
    const chart = await chartOf(db, admin.id);
    const balances =
      file.balances && chart.opening ? sortedBalances(file.balances, chart.opening.code) : null;
    if (file.balances && !chart.opening)
      refuse([{ code: 'missing_field', at: 'opening_balance account', blocking: true }]);
    let items = null;
    if (file.items) {
      const known = await knownCounterparties(
        db,
        admin.burrowId,
        file.items.map((i) => i.counterparty),
      );
      const found = itemFigures(
        file.items,
        { receivables: chart.receivables?.code ?? null, payables: chart.payables?.code ?? null },
        (f) => known.get(factsKey(f)) ?? null,
      );
      if (found.problems.length > 0) refuse(found.problems);
      if (found.unresolved > 0) refuse([{ code: 'missing_field', at: 'counterparty', blocking: true }]);
      items = found.figures;
    }
    yield* openingChunks(date, balances, items, sizes.opening);
  }
  return { total, chunks: chunks() };
}

type OpeningWork = Extract<ChunkWork, { type: 'opening' }>;

/**
 * An opening's figures in chunks: both parts in one when they fit, else the balances' ranges, then the items'. Each
 * chunk names the parts whose last range comes after it, a part not started yet included, so the first chunk that
 * posts keeps every part of the opening still due recorded as half posted until that part's last range is in: a stop
 * between the two parts never leaves the books looking whole. Pure.
 */
export function openingChunks(
  date: string,
  balances: NonNullable<OpeningWork['balances']>['figures'] | null,
  items: NonNullable<OpeningWork['items']>['figures'] | null,
  size: number,
): Chunk[] {
  const cut: { balances: OpeningWork['balances']; items: OpeningWork['items']; rows: number }[] = [];
  const keys = (balances?.length ?? 0) + (items?.length ?? 0);
  if (keys <= size)
    cut.push({
      balances: balances ? { lo: null, hi: null, figures: balances } : null,
      items: items ? { lo: null, hi: null, figures: items } : null,
      rows: keys,
    });
  else {
    if (balances)
      for (const range of cutRanges(balances, size, (b) => b.accountCode))
        cut.push({
          balances: { lo: range.lo, hi: range.hi, figures: range.items },
          items: null,
          rows: range.items.length,
        });
    if (items)
      for (const range of cutRanges(items, size, itemKeyOf))
        cut.push({
          balances: null,
          items: { lo: range.lo, hi: range.hi, figures: range.items },
          rows: range.items.length,
        });
  }
  // Where each part's last range (the one open at its end) is: a part is due in every chunk before it.
  const lastOf = (part: OpeningPart) => cut.findLastIndex((p) => p[part]?.hi === null);
  const last = { balances: lastOf('balances'), items: lastOf('items') };
  return cut.map(({ rows, ...ranges }, i) => ({
    work: {
      type: 'opening',
      date,
      ...ranges,
      due: (['balances', 'items'] as const).filter((part) => last[part] > i),
    },
    rows,
  }));
}
