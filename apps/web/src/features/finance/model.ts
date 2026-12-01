/**
 * What Finance's screens show, worked out from what the box answers (Whombat finance.md), apart from the screens so it
 * is tested on its own: a business's rows of what waits, a document's status chip and the Documents filter, questions
 * grouped by business and reason, a dossier's fields with where each came from and its checks, a booking's totals, the
 * VAT return's rows, the months to close and a refusal's words. Pure: words are catalog keys with their values.
 */
import type { FinanceRefusal, FinanceTab } from '@whombat/client/finance';
import type {
  ComparisonRow,
  DossierStatus,
  FieldEvidence,
  FinanceCounts,
  FinanceDossier,
  FinanceDossierSummary,
  FinancePeriod,
  FinanceQuestion,
  QuestionReason,
  VatRubric,
  VatRubricRow,
} from '@whombat/core';
import { QuestionReason as Reasons, VatRubric as Rubrics } from '@whombat/core';
import { FINANCE_ERROR_CODES, type FinanceErrorCode } from '@whombat/core/contracts';
import type { DocumentFilter } from './search';

/* What waits ------------------------------------------------------------------------------------------------------ */

export interface WaitingRow {
  key: 'fin.ov.questions' | 'fin.ov.documents' | 'fin.ov.bank' | 'fin.ov.drafts' | 'fin.ov.differences';
  count: number;
  tab: FinanceTab;
  /** A question waits for the person: its count in the warning colour. */
  warn: boolean;
}

/** A business's rows of what waits, each opening its tab; rows with nothing are left out. */
export function waitingRows(counts: FinanceCounts): WaitingRow[] {
  const rows: WaitingRow[] = [
    { key: 'fin.ov.questions', count: counts.openQuestions, tab: 'questions', warn: true },
    { key: 'fin.ov.documents', count: counts.dossiersToReview, tab: 'documents', warn: false },
    { key: 'fin.ov.bank', count: counts.bankLinesToBook, tab: 'bank', warn: false },
    { key: 'fin.ov.drafts', count: counts.draftProposals, tab: 'journal', warn: false },
    { key: 'fin.ov.differences', count: counts.openDifferences, tab: 'reports', warn: false },
  ];
  return rows.filter((r) => r.count > 0);
}

/* A document's status --------------------------------------------------------------------------------------------- */

export type ChipTone = 'warn' | 'ok' | 'off' | 'plain';

export type ChipKey =
  | 'fin.st.check'
  | 'fin.st.business'
  | 'fin.st.sums'
  | 'fin.st.dup'
  | 'fin.st.unread'
  | 'fin.st.vat'
  | 'fin.st.paid'
  | 'fin.st.reading'
  | 'fin.st.ready'
  | 'fin.st.booked'
  | 'fin.st.not'
  | 'fin.st.duplicate';

const REASON_CHIP: Record<QuestionReason, ChipKey> = {
  choose_administration: 'fin.st.business',
  amounts_mismatch: 'fin.st.sums',
  possible_duplicate: 'fin.st.dup',
  unreadable: 'fin.st.unread',
  unknown_vat: 'fin.st.vat',
  check_fields: 'fin.st.check',
  paid_by_other: 'fin.st.paid',
};

/**
 * A document's chip: an open question says what it is about; otherwise its status (amber is for the person, green is
 * done, an outline is set aside).
 */
export function dossierChip(
  d: { status: DossierStatus; administrationId: string | null },
  reason?: QuestionReason | null,
): { tone: ChipTone; key: ChipKey } {
  if (reason) return { tone: 'warn', key: REASON_CHIP[reason] };
  switch (d.status) {
    case 'booked':
      return { tone: 'ok', key: 'fin.st.booked' };
    case 'not_invoice':
      return { tone: 'off', key: 'fin.st.not' };
    case 'duplicate':
      return { tone: 'off', key: 'fin.st.duplicate' };
    case 'error':
      return { tone: 'warn', key: 'fin.st.unread' };
    case 'new':
      return { tone: 'plain', key: 'fin.st.reading' };
    default:
      if (d.administrationId === null) return { tone: 'warn', key: 'fin.st.business' };
      return d.status === 'ready'
        ? { tone: 'plain', key: 'fin.st.ready' }
        : { tone: 'warn', key: 'fin.st.check' };
  }
}

/** Whether a document still asks something of the person (To do). */
export function isToDo(d: { status: DossierStatus }): boolean {
  return d.status !== 'booked' && d.status !== 'not_invoice' && d.status !== 'duplicate';
}

/** How many documents each filter chip holds, counted from the whole unfiltered list. */
export function documentCounts(rows: readonly { status: DossierStatus }[]): Record<DocumentFilter, number> {
  return {
    all: rows.length,
    todo: rows.filter(isToDo).length,
    booked: rows.filter((d) => d.status === 'booked').length,
    not: rows.filter((d) => d.status === 'not_invoice').length,
  };
}

/** The status the box filters on for a chip (To do is filtered here: it is several statuses). */
export function filterStatus(filter: DocumentFilter): DossierStatus | undefined {
  return filter === 'booked' ? 'booked' : filter === 'not' ? 'not_invoice' : undefined;
}

/** Documents for a chip and what was typed: a supplier's name, a number or an amount (`1391,50`, `1.391,50`). */
export function filterDocuments(
  rows: readonly FinanceDossierSummary[],
  filter: DocumentFilter,
  q: string | undefined,
): FinanceDossierSummary[] {
  const shown = filter === 'todo' ? rows.filter(isToDo) : [...rows];
  const needle = (q ?? '').trim().toLowerCase();
  if (!needle) return shown;
  const cents = amountOf(needle);
  return shown.filter(
    (d) =>
      (d.counterpartyName ?? '').toLowerCase().includes(needle) ||
      (d.invoiceNumber ?? '').toLowerCase().includes(needle) ||
      (cents !== null && d.totalGross !== null && Math.abs(d.totalGross) === cents),
  );
}

/** An amount typed in either language's way, in cents; null when it isn't one. */
export function amountOf(text: string): number | null {
  const t = text.replace(/[€\s]/g, '');
  if (!/^\d[\d.,]*$/.test(t)) return null;
  const last = Math.max(t.lastIndexOf(','), t.lastIndexOf('.'));
  const decimals = last >= 0 && t.length - last - 1 <= 2 ? t.slice(last + 1) : '';
  const whole = (decimals ? t.slice(0, last) : t).replace(/[.,]/g, '');
  if (!whole) return null;
  return Number(whole) * 100 + (decimals ? Number(decimals.padEnd(2, '0')) : 0);
}

/** The first open question's reason per document. */
export function reasonsByDossier(questions: readonly FinanceQuestion[]): Map<string, QuestionReason> {
  const out = new Map<string, QuestionReason>();
  for (const q of questions) {
    if (q.status !== 'open' || !q.dossierId || out.has(q.dossierId)) continue;
    out.set(q.dossierId, q.reason);
  }
  return out;
}

/* Questions ------------------------------------------------------------------------------------------------------- */

export interface QuestionGroup {
  /** Null for the documents that wait for a business. */
  administrationId: string | null;
  count: number;
  reasons: { reason: QuestionReason; questions: FinanceQuestion[] }[];
}

/**
 * Open questions by business (the ones waiting for a business first, then the businesses in their order) and by reason
 * within each, in the reasons' own order: a backfill of a hundred invoices is one group, not a hundred rows.
 */
export function groupQuestions(
  questions: readonly FinanceQuestion[],
  adminOrder: readonly string[],
  only?: { administrationId?: string | null | undefined; reason?: QuestionReason | undefined },
): QuestionGroup[] {
  const groups = new Map<string | null, Map<QuestionReason, FinanceQuestion[]>>();
  for (const q of questions) {
    if (q.status !== 'open') continue;
    if (only?.administrationId !== undefined && q.administrationId !== only.administrationId) continue;
    if (only?.reason && q.reason !== only.reason) continue;
    const byReason = groups.get(q.administrationId) ?? new Map<QuestionReason, FinanceQuestion[]>();
    groups.set(q.administrationId, byReason);
    byReason.set(q.reason, [...(byReason.get(q.reason) ?? []), q]);
  }
  const rank = (id: string | null) => {
    if (id === null) return -1;
    const i = adminOrder.indexOf(id);
    return i < 0 ? adminOrder.length : i;
  };
  return [...groups.entries()]
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([administrationId, byReason]) => {
      const reasons = Reasons.options
        .filter((r) => byReason.has(r))
        .map((reason) => ({ reason, questions: byReason.get(reason) ?? [] }));
      return {
        administrationId,
        count: reasons.reduce((n, r) => n + r.questions.length, 0),
        reasons,
      };
    });
}

/* A dossier ------------------------------------------------------------------------------------------------------- */

export type SourceMark = 'ubl' | 'pdf' | 'you' | 'assistant' | 'import';

export function sourceMark(evidence: FieldEvidence | undefined): SourceMark | null {
  if (!evidence) return null;
  switch (evidence.source) {
    case 'ubl':
      return 'ubl';
    case 'pdf_text':
      return 'pdf';
    case 'person':
      return 'you';
    case 'assistant':
      return 'assistant';
    case 'import':
      return 'import';
  }
}

export interface FieldRow {
  /** The field's path, as the evidence is keyed (`buyer.vatId`, `vat.0.vat`). */
  path: string;
  label:
    | 'fin.f.supplier'
    | 'fin.f.supplierVat'
    | 'fin.f.buyer'
    | 'fin.f.buyerVat'
    | 'fin.f.number'
    | 'fin.f.date'
    | 'fin.f.due'
    | 'fin.f.what'
    | 'fin.f.net'
    | 'fin.f.vatRate'
    | 'fin.f.vat'
    | 'fin.f.total'
    | 'fin.f.iban'
    | 'fin.f.reference';
  /** The rate, for `fin.f.vatRate`. */
  rate?: string;
  value:
    | { kind: 'text' | 'mono'; text: string }
    | { kind: 'date'; date: string }
    | { kind: 'money'; cents: number };
  source: SourceMark | null;
  evidence: FieldEvidence | null;
}

/** A dossier's fields that have a value, in the order an invoice is read, each with where it came from. */
export function fieldRows(d: Pick<FinanceDossier, 'fields' | 'evidence'>): FieldRow[] {
  const f = d.fields;
  const rows: FieldRow[] = [];
  const add = (path: string, label: FieldRow['label'], value: FieldRow['value'] | null, rate?: string) => {
    if (!value) return;
    const evidence = d.evidence[path] ?? null;
    rows.push({
      path,
      label,
      value,
      source: sourceMark(evidence ?? undefined),
      evidence,
      ...(rate ? { rate } : {}),
    });
  };
  const text = (v: string | null, mono = false): FieldRow['value'] | null =>
    v ? { kind: mono ? 'mono' : 'text', text: v } : null;
  const cents = (v: number | null): FieldRow['value'] | null =>
    v === null ? null : { kind: 'money', cents: v };
  add('supplier.name', 'fin.f.supplier', text(f.supplier.name));
  add('supplier.vatId', 'fin.f.supplierVat', text(f.supplier.vatId, true));
  add('buyer.name', 'fin.f.buyer', text(f.buyer.name));
  add('buyer.vatId', 'fin.f.buyerVat', text(f.buyer.vatId, true));
  add('invoiceNumber', 'fin.f.number', text(f.invoiceNumber, true));
  add('issueDate', 'fin.f.date', f.issueDate ? { kind: 'date', date: f.issueDate } : null);
  add('dueDate', 'fin.f.due', f.dueDate ? { kind: 'date', date: f.dueDate } : null);
  add('lines.0.description', 'fin.f.what', text(f.lines[0]?.description ?? null));
  add('totalNet', 'fin.f.net', cents(f.totalNet));
  f.vat.forEach((v, i) => {
    if (v.rate) add(`vat.${i}.vat`, 'fin.f.vatRate', cents(v.vat), v.rate);
    else add(`vat.${i}.vat`, 'fin.f.vat', cents(v.vat));
  });
  add('totalGross', 'fin.f.total', cents(f.totalGross));
  add('supplier.iban', 'fin.f.iban', text(f.supplier.iban, true));
  add('paymentReference', 'fin.f.reference', text(f.paymentReference, true));
  return rows;
}

export interface CheckLine {
  ok: boolean;
  key:
    | 'fin.ck.linesAdd'
    | 'fin.ck.totalMatches'
    | 'fin.ck.sumsOff'
    | 'fin.ck.vatRate'
    | 'fin.ck.vatOff'
    | 'fin.ck.due'
    | 'fin.ck.datesOk'
    | 'fin.ck.datesOff'
    | 'fin.ck.requiredOk'
    | 'fin.ck.requiredOff'
    | 'fin.ck.creditOk'
    | 'fin.ck.creditOff'
    | 'fin.ck.vatIdOk'
    | 'fin.ck.vatIdOff'
    | 'fin.ck.ibanOk'
    | 'fin.ck.ibanOff'
    | 'fin.ck.currencyOk'
    | 'fin.ck.currencyOff';
  vars: Record<string, string | number>;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** A dossier's checks as lines to read, amounts written by `money`. */
export function checkLines(
  d: Pick<FinanceDossier, 'fields' | 'checks'>,
  money: (cents: number) => string,
): CheckLine[] {
  const f = d.fields;
  const out: CheckLine[] = [];
  for (const c of d.checks) {
    switch (c.id) {
      case 'sums':
        if (!c.ok) {
          out.push({ ok: false, key: 'fin.ck.sumsOff', vars: {} });
          break;
        }
        if (f.lines.length > 0 && f.totalNet !== null)
          out.push({ ok: true, key: 'fin.ck.linesAdd', vars: { amount: money(f.totalNet) } });
        if (f.totalGross !== null)
          out.push({ ok: true, key: 'fin.ck.totalMatches', vars: { amount: money(f.totalGross) } });
        break;
      case 'vat_per_rate': {
        const rated = f.vat.filter((v) => v.rate);
        if (!c.ok || rated.length === 0) {
          if (!c.ok) out.push({ ok: false, key: 'fin.ck.vatOff', vars: {} });
          break;
        }
        for (const v of rated)
          out.push({
            ok: true,
            key: 'fin.ck.vatRate',
            vars: { rate: v.rate ?? '', base: money(v.base), vat: money(v.vat) },
          });
        break;
      }
      case 'dates':
        if (c.ok && f.issueDate && f.dueDate)
          out.push({ ok: true, key: 'fin.ck.due', vars: { n: daysBetween(f.issueDate, f.dueDate) } });
        else out.push({ ok: c.ok, key: c.ok ? 'fin.ck.datesOk' : 'fin.ck.datesOff', vars: {} });
        break;
      case 'required':
        out.push({ ok: c.ok, key: c.ok ? 'fin.ck.requiredOk' : 'fin.ck.requiredOff', vars: {} });
        break;
      case 'credit_sign':
        out.push({ ok: c.ok, key: c.ok ? 'fin.ck.creditOk' : 'fin.ck.creditOff', vars: {} });
        break;
      case 'vat_id':
        out.push({ ok: c.ok, key: c.ok ? 'fin.ck.vatIdOk' : 'fin.ck.vatIdOff', vars: {} });
        break;
      case 'iban':
        out.push({ ok: c.ok, key: c.ok ? 'fin.ck.ibanOk' : 'fin.ck.ibanOff', vars: {} });
        break;
      case 'currency':
        out.push({ ok: c.ok, key: c.ok ? 'fin.ck.currencyOk' : 'fin.ck.currencyOff', vars: {} });
        break;
    }
  }
  return out;
}

/** A booking's two sides and whether they balance. */
export function bookingTotals(lines: readonly { debit: number; credit: number }[]): {
  debit: number;
  credit: number;
  balanced: boolean;
} {
  const debit = lines.reduce((n, l) => n + l.debit, 0);
  const credit = lines.reduce((n, l) => n + l.credit, 0);
  return { debit, credit, balanced: debit === credit && debit > 0 };
}

/* Reports --------------------------------------------------------------------------------------------------------- */

/** The return's totals, shown even when they are zero. */
const TOTAL_RUBRICS: readonly VatRubric[] = ['5a', '5b', '5c', '5g'];

export interface VatLine {
  rubric: VatRubric;
  base: number | null;
  vat: number | null;
  lineCount: number;
  /** Nothing in it: written quietly. */
  zero: boolean;
  /** The amount to pay: written in bold. */
  strong: boolean;
}

/** The VAT return's boxes in the return's order, in whole euros. */
export function vatLines(rows: readonly VatRubricRow[]): VatLine[] {
  const byRubric = new Map(rows.map((r) => [r.rubric, r]));
  return Rubrics.options.map((rubric) => {
    const r = byRubric.get(rubric);
    const base = r?.baseWhole ?? null;
    const vat = r?.vatWhole ?? null;
    return {
      rubric,
      base,
      vat,
      lineCount: r?.lineCount ?? 0,
      zero: !base && !vat && !TOTAL_RUBRICS.includes(rubric),
      strong: rubric === '5g',
    };
  });
}

/** The comparison's differences still to explain. */
export function openDifferences(rows: readonly ComparisonRow[]): number {
  return rows.filter((r) => r.status === 'open').length;
}

/** The last day VAT for a period is due: the end of the month after it. */
export function vatDueDate(periodTo: string): string {
  const y = Number(periodTo.slice(0, 4));
  const m = Number(periodTo.slice(5, 7));
  const next = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 };
  const last = new Date(Date.UTC(next.y, next.m, 0)).getUTCDate();
  return `${next.y}-${String(next.m).padStart(2, '0')}-${String(last).padStart(2, '0')}`;
}

/* Months ---------------------------------------------------------------------------------------------------------- */

/** The month to close next: the first one not closed whose last day is past. */
export function nextToClose(periods: readonly FinancePeriod[], today: string): FinancePeriod | null {
  return periods.find((p) => p.status === 'open' && p.endsOn < today) ?? null;
}

/** The last closed month of a year's months, as the months list says it. */
export function lastClosed(periods: readonly FinancePeriod[]): FinancePeriod | null {
  return [...periods].reverse().find((p) => p.status === 'closed') ?? null;
}

/* Refusals -------------------------------------------------------------------------------------------------------- */

export type RefusalKey =
  | `fin.err.${FinanceErrorCode}`
  | 'fin.err.not_found'
  | 'fin.err.invalid'
  | 'fin.err.failed';

/** The words for a refusal: its Finance code's own, else what the HTTP answer says, else “That didn’t work”. */
export function refusalKey(refusal: Pick<FinanceRefusal, 'code' | 'status'> | null): RefusalKey {
  if (!refusal) return 'fin.err.failed';
  if ((FINANCE_ERROR_CODES as readonly string[]).includes(refusal.code))
    return `fin.err.${refusal.code as FinanceErrorCode}`;
  if (refusal.status === 404) return 'fin.err.not_found';
  if (refusal.status === 400 || refusal.status === 422) return 'fin.err.invalid';
  return 'fin.err.failed';
}
