/**
 * What Finance's screens show, worked out from what the box answers (Whombat finance.md), apart from the screens so it
 * is tested on its own: a business's rows of what waits, a document's status chip and the Documents filter, questions
 * grouped by business and reason, a dossier's fields with where each came from and its checks, a booking's totals, a
 * draft's lines as the owner edits them, the VAT return's rows, the months to close and a refusal's words. Pure: words
 * are catalog keys with their values.
 */
import type { FinanceRefusal, FinanceTab } from '@whombat/client/finance';
import type {
  ComparisonRow,
  ComparisonSource,
  DossierStatus,
  FieldEvidence,
  FinanceAccount,
  FinanceAdministration,
  FinanceComparison,
  FinanceCounts,
  FinanceDossier,
  FinanceImport,
  FinancePeriod,
  FinanceProposal,
  FinanceQuestion,
  InvoiceFields,
  ProposalLine,
  QuestionReason,
  VatCode,
  VatPeriod,
  VatRubric,
  VatRubricRow,
} from '@whombat/core';
import { QuestionReason as Reasons, VatRubric as Rubrics, VatCode as VatCodes } from '@whombat/core';
import {
  FINANCE_ERROR_CODES,
  FINANCE_FX_REFUSALS,
  type FinanceErrorCode,
  type FinanceFxRefusal,
} from '@whombat/core/contracts';
import {
  type AmountNotation,
  addDays,
  currencyExponent,
  decimalToMinor,
  fiscalYearOf,
  isReverseCharge,
  minorToDecimal,
  parseAmount,
  parseDecimalText,
  periodRange,
  proposalLine,
  quarterOfDay,
  type ReverseChargeMissing,
  reverseChargeRelatedLines,
  vatPeriodOf,
  withReverseChargeVat,
} from '@whombat/core/finance';
import type { DocumentFilter, FinanceReport } from './search';

/* What waits ------------------------------------------------------------------------------------------------------ */

export interface WaitingRow {
  key: 'fin.ov.questions' | 'fin.ov.documents' | 'fin.ov.bank' | 'fin.ov.drafts' | 'fin.ov.differences';
  count: number;
  tab: FinanceTab;
  /** The report it opens on Reports (drafts wait in All bookings, differences beside the accountant's). */
  report?: FinanceReport;
  /** A question waits for the person: its count in the warning colour. */
  warn: boolean;
}

/**
 * A business's rows of what waits, each opening the page it is on, on a box without To do's own list (session minor
 * below 32); rows with nothing are left out. Questions are on To do, which shows the questions list there.
 */
export function waitingRows(counts: FinanceCounts): WaitingRow[] {
  const rows: WaitingRow[] = [
    { key: 'fin.ov.questions', count: counts.openQuestions, tab: 'todo', warn: true },
    { key: 'fin.ov.documents', count: counts.dossiersToReview, tab: 'documents', warn: false },
    { key: 'fin.ov.bank', count: counts.bankLinesToBook, tab: 'bank', warn: false },
    { key: 'fin.ov.drafts', count: counts.draftProposals, tab: 'reports', report: 'bookings', warn: false },
    {
      key: 'fin.ov.differences',
      count: counts.openDifferences,
      tab: 'reports',
      report: 'compare',
      warn: false,
    },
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
  | 'fin.st.aside'
  | 'fin.st.private'
  | 'fin.st.beforeStart'
  | 'fin.st.duplicate';

const REASON_CHIP: Record<QuestionReason, ChipKey> = {
  choose_administration: 'fin.st.business',
  amounts_mismatch: 'fin.st.sums',
  possible_duplicate: 'fin.st.dup',
  unreadable: 'fin.st.unread',
  unknown_vat: 'fin.st.vat',
  check_fields: 'fin.st.check',
  paid_by_other: 'fin.st.paid',
  credit_link: 'fin.st.check',
};

/**
 * A document's chip: an open question says what it is about; otherwise its status (amber is for the person, green is
 * done, an outline is set aside).
 */
export function dossierChip(
  d: {
    status: DossierStatus;
    administrationId: string | null;
    setAside?: boolean | undefined;
    private?: boolean | undefined;
    beforeStart?: boolean | undefined;
  },
  reason?: QuestionReason | null,
): { tone: ChipTone; key: ChipKey } {
  if (reason) return { tone: 'warn', key: REASON_CHIP[reason] };
  if (d.setAside) return { tone: 'off', key: d.private ? 'fin.st.private' : 'fin.st.aside' };
  if (d.beforeStart) return { tone: 'off', key: 'fin.st.beforeStart' };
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

/**
 * What the box filters on for a chip, before it cuts the list into pages: To do is several statuses (`isToDo`), so an
 * old document still to do is found however many newer ones were booked.
 */
export function documentQuery(filter: DocumentFilter): { status?: DossierStatus; todo?: true; aside?: true } {
  if (filter === 'todo') return { todo: true };
  if (filter === 'aside') return { aside: true };
  if (filter === 'booked') return { status: 'booked' };
  if (filter === 'not') return { status: 'not_invoice' };
  return {};
}

/**
 * An exchange rate as typed (`0.92`, `0,92` in Dutch) as the contract writes it, or null while it isn't one above
 * zero: what Propose booking sends for an invoice in another currency than the books'.
 */
export function fxRateOf(text: string): string | null {
  const rate = text.trim().replace(',', '.');
  return /^\d{1,9}(\.\d{1,10})?$/.test(rate) && Number(rate) > 0 ? rate : null;
}

/* Period pickers ------------------------------------------------------------------------------------------------- */

/** The most choices a period picker offers, so books kept for decades still open a short list quickly. */
const PERIOD_CHOICES_MAX = 400;

/**
 * The last day Reports offers periods up to: `day`, or the stop day once the business stopped (`endedOn`). Null when it
 * stopped before its books began, so no period falls inside them.
 */
export function reportsLastDay(
  admin: Pick<FinanceAdministration, 'startDate' | 'endedOn'>,
  day: string,
): string | null {
  if (admin.endedOn && admin.endedOn < admin.startDate) return null;
  return admin.endedOn && admin.endedOn < day ? admin.endedOn : day;
}

/**
 * The periods of `kind` to choose from, newest first: the one `day` is in back to the one the business's first day
 * (`since`) is in, so an older VAT quarter or month opens from the picker, not only by editing the address.
 */
export function periodsSince(kind: VatPeriod, day: string, since: string): string[] {
  const out: string[] = [];
  let at = day;
  while (out.length < PERIOD_CHOICES_MAX) {
    const key = vatPeriodOf(at, kind);
    out.push(key);
    const { from } = periodRange(key);
    if (from <= since) break;
    at = addDays(from, -1);
  }
  return out;
}

/**
 * The VAT report's periods, newest first: the business's periods begun by `day`, as the box lists them by the cadence
 * in force for each (`reportPeriods`), so an annual return from before a switch to quarters is there and a business on
 * KOR still opens its later periods; without them (an older box, or none begun yet), the periods of today's cadence.
 */
export function vatReportPeriods(
  datedPeriods: readonly string[] | undefined,
  kind: VatPeriod,
  day: string,
  since: string,
): string[] {
  const begun = (datedPeriods ?? []).filter((p) => periodRange(p).from <= day);
  return begun.length > 0 ? begun : periodsSince(kind, day, since);
}

/** The period a report opens on without a choice (newest first): the last one that is over, else the newest. */
export function lastFinishedPeriod(periods: readonly string[], day: string): string | undefined {
  return periods.find((p) => periodRange(p).to < day) ?? periods[0];
}

/**
 * `periods` with `more` added (the VAT periods the box names: those filed, and those the cadence of their day gave), each
 * once, newest first; of two that start on one day, the longer first.
 */
export function withPeriods(periods: readonly string[], more: readonly string[] | undefined): string[] {
  if (!more?.length) return [...periods];
  return [...new Set([...periods, ...more])]
    .map((p) => ({ p, ...periodRange(p) }))
    .sort((a, b) => (a.from !== b.from ? (a.from < b.from ? 1 : -1) : a.to < b.to ? 1 : a.to > b.to ? -1 : 0))
    .map((r) => r.p)
    .slice(0, PERIOD_CHOICES_MAX);
}

/**
 * The period of the newest ICP filing over by `day` since the books' first day and begun by a stopped business's last
 * day (`until`), or null when none of `filings` is (two months filed together open their quarter).
 */
export function latestFinishedFiling(
  filings: readonly { kind: string; from: string; to: string }[],
  day: string,
  since: string,
  until?: string | null,
): string | null {
  const over = filings
    .filter((f) => f.to < day && f.to >= since && (!until || f.from <= until))
    .sort((a, b) => b.to.localeCompare(a.to))[0];
  if (!over) return null;
  if (over.kind === 'month') return over.from.slice(0, 7);
  if (over.kind === 'year') return over.from.slice(0, 4);
  return quarterOfDay(over.from);
}

/** The fiscal years to choose from, newest first: the one `day` is in back to the one the first day is in. */
export function fiscalYearsSince(day: string, since: string, startMonth: number): string[] {
  const last = fiscalYearOf(day, startMonth);
  const first = Math.min(last, fiscalYearOf(since, startMonth));
  return Array.from({ length: Math.min(last - first + 1, PERIOD_CHOICES_MAX) }, (_, i) => String(last - i));
}

/* Questions ------------------------------------------------------------------------------------------------------- */

export interface QuestionGroup {
  /** Null for the documents that wait for a business. */
  administrationId: string | null;
  /** How many wait, as the box counts them over every page; null when it didn't say and some aren't read yet. */
  count: number | null;
  reasons: { reason: QuestionReason; questions: FinanceQuestion[] }[];
}

/**
 * Open questions by business (the ones waiting for a business first, then the businesses in their order) and by reason
 * within each, in the reasons' own order: a backfill of a hundred invoices is one group, not a hundred rows. Each
 * group's count is the box's (`counts`, over every page), or what was read once every page is (`complete`).
 */
export function groupQuestions(
  questions: readonly FinanceQuestion[],
  adminOrder: readonly string[],
  counts?: readonly { administrationId: string | null; count: number }[],
  complete = true,
): QuestionGroup[] {
  const groups = new Map<string | null, Map<QuestionReason, FinanceQuestion[]>>();
  for (const q of questions) {
    if (q.status !== 'open') continue;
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
      const told = counts?.find((c) => c.administrationId === administrationId)?.count;
      const read = reasons.reduce((n, r) => n + r.questions.length, 0);
      return { administrationId, count: told ?? (complete ? read : null), reasons };
    });
}

/* A dossier ------------------------------------------------------------------------------------------------------- */

export type SourceMark = 'ubl' | 'pdf' | 'you' | 'assistant' | 'import' | 'ai' | 'payment' | 'mail';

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
    case 'ai':
      return 'ai';
    case 'payment':
      return 'payment';
    case 'mail':
      return 'mail';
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
    | 'fin.f.supplyDate'
    | 'fin.f.due'
    | 'fin.f.what'
    | 'fin.f.net'
    | 'fin.f.netRate'
    | 'fin.f.vatRate'
    | 'fin.f.vat'
    | 'fin.f.vatTotal'
    | 'fin.f.total'
    | 'fin.f.iban'
    | 'fin.f.reference'
    | 'fin.f.currency';
  /** The rate, for `fin.f.vatRate` and `fin.f.netRate`. */
  rate?: string;
  value:
    | { kind: 'text' | 'mono'; text: string }
    | { kind: 'date'; date: string }
    | { kind: 'money'; cents: number };
  source: SourceMark | null;
  evidence: FieldEvidence | null;
}

/**
 * A dossier's fields that have a value, in the order an invoice is read, each with where it came from. What AI read
 * is shown whole, as Confirm fields takes it: its VAT total, and each VAT row's amount without VAT with its rate.
 */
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
  add('supplyDate', 'fin.f.supplyDate', f.supplyDate ? { kind: 'date', date: f.supplyDate } : null);
  add('dueDate', 'fin.f.due', f.dueDate ? { kind: 'date', date: f.dueDate } : null);
  add('lines.0.description', 'fin.f.what', text(f.lines[0]?.description ?? null));
  add('totalNet', 'fin.f.net', cents(f.totalNet));
  const byAi = (path: string) => d.evidence[path]?.source === 'ai';
  f.vat.forEach((v, i) => {
    if (v.rate && byAi(`vat.${i}.base`)) add(`vat.${i}.base`, 'fin.f.netRate', cents(v.base), v.rate);
    if (v.rate) add(`vat.${i}.vat`, 'fin.f.vatRate', cents(v.vat), v.rate);
    else add(`vat.${i}.vat`, 'fin.f.vat', cents(v.vat));
  });
  if (byAi('totalVat')) add('totalVat', f.vat.length > 0 ? 'fin.f.vatTotal' : 'fin.f.vat', cents(f.totalVat));
  add('totalGross', 'fin.f.total', cents(f.totalGross));
  add('supplier.iban', 'fin.f.iban', text(f.supplier.iban, true));
  add('paymentReference', 'fin.f.reference', text(f.paymentReference, true));
  // The amounts show their currency; one AI read gets a row of its own, so it is seen and confirmed like the rest.
  if (d.evidence.currency?.source === 'ai') add('currency', 'fin.f.currency', text(f.currency, true));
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

/** The VAT codes the owner can choose for a line Whombat couldn't decide on. */
export const VAT_CHOICES: readonly VatCode[] = VatCodes.options.filter((c) => c !== 'review');

/** Codes whose rate is fixed by the code itself; the others keep the line's own rate. */
const FIXED_RATE: Partial<Record<VatCode, string | null>> = {
  nl_high: '21',
  nl_low: '9',
  nl_zero: '0',
  nl_exempt: null,
  none: null,
};

/** The rate a line has once the owner chose this code for it. */
export function rateFor(code: VatCode, rate: string | null): string | null {
  return code in FIXED_RATE ? (FIXED_RATE[code] ?? null) : rate;
}

/**
 * A draft's lines with the VAT the owner chose for one of them. The other lines still to review with the same base
 * and rate (the VAT line Whombat made beside it) take the same code, so the draft doesn't wait on them too.
 */
export function chooseVat(lines: readonly ProposalLine[], index: number, code: VatCode): ProposalLine[] {
  const target = lines[index];
  if (!target) return [...lines];
  const base = (l: ProposalLine) => (l.vatBase === null ? null : Math.abs(l.vatBase));
  return lines.map((l, i) =>
    l.vatCode === 'review' && (i === index || (base(l) === base(target) && l.vatRate === target.vatRate))
      ? { ...l, vatCode: code, vatRate: rateFor(code, l.vatRate) }
      : l,
  );
}

const VAT_ACCOUNT_ROLES: readonly (FinanceAccount['role'] | undefined)[] = [
  'vat_receivable',
  'vat_payable',
  'vat_reverse_charge',
];

/** Why a VAT choice can't be saved: what reverse charge lacks, or the choice changes nothing in the draft. */
export type VatChoiceMissing = ReverseChargeMissing | 'unchanged';

/**
 * `chooseVat`, and under reverse charge on a purchase the VAT due and input VAT beside the line (at `rate` when the
 * line's own rate isn't a Dutch one): without them the return would show the purchase and no VAT. A reverse-charge code
 * is the purchase's, chosen on it or on the VAT line beside it: it goes onto the purchase line alone, whose VAT is
 * worked out there, and the supplier's VAT line keeps waiting for the owner (that VAT isn't the buyer's to deduct). A
 * choice that would leave the draft as it is (a VAT line whose purchase doesn't wait for its VAT) is `unchanged`, so
 * nothing is saved that looks like an answer. A purchase in another currency than the books' (`baseCurrency`) gets its
 * pair in that currency too, at the purchase's rate, so a new rate on the draft converts the pair with it.
 */
export function chooseVatLines(
  lines: readonly ProposalLine[],
  index: number,
  code: VatCode,
  accounts: readonly FinanceAccount[],
  rate: string | null,
  noInputVat = false,
  baseCurrency: string | null = null,
): { ok: true; lines: ProposalLine[] } | { ok: false; missing: VatChoiceMissing[] } {
  const out = chosenVatLines(lines, index, code, accounts, rate, noInputVat, baseCurrency);
  if (out.ok && JSON.stringify(out.lines) === JSON.stringify(lines))
    return { ok: false, missing: ['unchanged'] };
  return out;
}

function chosenVatLines(
  lines: readonly ProposalLine[],
  index: number,
  code: VatCode,
  accounts: readonly FinanceAccount[],
  rate: string | null,
  noInputVat: boolean,
  baseCurrency: string | null,
): { ok: true; lines: ProposalLine[] } | { ok: false; missing: ReverseChargeMissing[] } {
  const target = lines[index];
  if (!target || !isReverseCharge(code))
    return withReverseChargeVat(chooseVat(lines, index, code), index, {
      accounts,
      rate,
      noInputVat,
      baseCurrency,
    });
  const roles = new Map(accounts.map((a) => [a.code, a.role]));
  const onVat = (l: ProposalLine) => VAT_ACCOUNT_ROLES.includes(roles.get(l.accountCode));
  const base = (l: ProposalLine) => (l.vatBase === null ? null : Math.abs(l.vatBase));
  const main = !onVat(target)
    ? index
    : lines.findIndex(
        (l) =>
          !onVat(l) && l.vatCode === 'review' && base(l) === base(target) && l.vatRate === target.vatRate,
      );
  if (main < 0) return { ok: true, lines: [...lines] };
  const chosen = lines.map((l, i) =>
    i === main ? { ...l, vatCode: code, vatRate: rateFor(code, l.vatRate) } : l,
  );
  return withReverseChargeVat(chosen, main, { accounts, rate, noInputVat, baseCurrency });
}

/* A draft's lines, changed by the owner --------------------------------------------------------------------------- */

/** One line of a draft as the owner edits it: its amounts as typed, its account (empty while none is chosen). */
export interface DraftRow {
  key: number;
  /** The line as saved (its item, document and bank line stay with it); null for a line the owner added. */
  line: ProposalLine | null;
  account: string;
  debit: string;
  credit: string;
  vatCode: VatCode | '';
}

/** Whether a saved line is Whombat's own guess, still on the suspense account (any suspense line while unknown). */
export function isPlaceholder(line: ProposalLine, suspense: string | null): boolean {
  return line.placeholder === true && (suspense === null || line.accountCode === suspense);
}

/**
 * The line of a bank draft that books the statement line on its bank account: the one on a bank account that names the
 * statement line (a transfer between two of the business's accounts has a line on each), else the first on one of the
 * business's bank accounts, as Whombat makes it. It is what the bank says happened, so the editor keeps it as it is;
 * null for a draft that isn't a bank line's, or while the bank accounts aren't known.
 */
export function bankAccountLine(
  proposal: Pick<FinanceProposal, 'bankLineId' | 'lines'>,
  bankCodes: readonly string[] | undefined,
): number | null {
  if (!proposal.bankLineId || !bankCodes) return null;
  const onBank = (l: ProposalLine) => bankCodes.includes(l.accountCode);
  const own = proposal.lines.findIndex((l) => onBank(l) && l.bankLineId === proposal.bankLineId);
  const at = own >= 0 ? own : proposal.lines.findIndex(onBank);
  return at < 0 ? null : at;
}

/**
 * How the page's language writes an amount to type over: a decimal comma in Dutch, a decimal point otherwise. What a
 * form shows is read back the same way, so `12,500` dinars in Dutch and `12.500` in English stay 12.500, never 12 500.
 */
export function amountNotation(locale: string): Exclude<AmountNotation, 'auto'> {
  return locale.toLowerCase().startsWith('nl') ? 'nl' : 'en';
}

/**
 * Minor units as an amount to type over, with the currency's own decimals (`exponent`, `currencyExponent`): `1150.00`,
 * `1150,00` in Dutch, `1150` in yen, `0.00` for nothing.
 */
export function decimalText(cents: number, locale: string, exponent = 2): string {
  const text = minorToDecimal(cents, exponent);
  return amountNotation(locale) === 'nl' ? text.replace('.', ',') : text;
}

/** As `decimalText`, empty for none (a draft line's empty side). */
export function amountText(cents: number, locale: string, exponent = 2): string {
  return cents === 0 ? '' : decimalText(cents, locale, exponent);
}

/** An amount the owner typed, read in the page's notation with the currency's decimals; null when it isn't one. */
export function typedAmount(text: string, locale: string, exponent = 2): number | null {
  return parseAmount(text, { exponent, notation: amountNotation(locale) });
}

/**
 * A typed amount once its currency changes to one with other decimals: the same amount in the new currency's
 * decimals (`1500.00` euros read wrongly become `1500` yen), or the text as it was when it isn't one or doesn't fit.
 */
export function retypedAmount(text: string, locale: string, from: number, to: number): string {
  if (from === to || !text.trim()) return text;
  const decimal = parseDecimalText(text, amountNotation(locale));
  const cents = decimal === null ? null : decimalToMinor(withoutTrailingZeros(decimal), to);
  return cents === null ? text : decimalText(cents, locale, to);
}

/**
 * Minor units in one currency's decimals as the same amount in another's (`150000` cents as `1500` yen); null when the
 * amount has decimals the other currency can't hold.
 */
export function rescaledMinor(cents: number, from: number, to: number): number | null {
  return decimalToMinor(withoutTrailingZeros(minorToDecimal(cents, from)), to);
}

/**
 * An invoice's fields once the owner says it is in another currency: the amounts the form doesn't show (what is due,
 * the VAT per rate, the lines) kept as the same amounts in the new currency's decimals; null when one has decimals the
 * new currency can't hold.
 */
export function fieldsInCurrency(fields: InvoiceFields, currency: string | null): InvoiceFields | null {
  const from = currencyExponent(fields.currency);
  const to = currencyExponent(currency);
  if (from === to) return { ...fields, currency };
  const scale = (cents: number) => rescaledMinor(cents, from, to);
  const amountDue = fields.amountDue === null ? null : scale(fields.amountDue);
  const vat = fields.vat.map((v) => ({ ...v, base: scale(v.base), vat: scale(v.vat) }));
  const lines = fields.lines.map((l) => ({ ...l, net: scale(l.net) }));
  if (
    (fields.amountDue !== null && amountDue === null) ||
    vat.some((v) => v.base === null || v.vat === null) ||
    lines.some((l) => l.net === null)
  )
    return null;
  return {
    ...fields,
    currency,
    amountDue,
    vat: vat as InvoiceFields['vat'],
    lines: lines as InvoiceFields['lines'],
  };
}

const withoutTrailingZeros = (decimal: string) => decimal.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');

/** A draft's lines as rows to edit. A placeholder starts without an account, so the owner chooses one. */
export function draftRows(
  lines: readonly ProposalLine[],
  suspense: string | null,
  locale: string,
  exponent = 2,
): DraftRow[] {
  return lines.map((line, i) => ({
    key: i + 1,
    line,
    account: isPlaceholder(line, suspense) ? '' : line.accountCode,
    debit: amountText(line.debit, locale, exponent),
    credit: amountText(line.credit, locale, exponent),
    vatCode: line.vatCode ?? '',
  }));
}

/** A new, empty row after the others. */
export function newDraftRow(rows: readonly DraftRow[]): DraftRow {
  return {
    key: Math.max(0, ...rows.map((r) => r.key)) + 1,
    line: null,
    account: '',
    debit: '',
    credit: '',
    vatCode: '',
  };
}

/**
 * A debit or credit as typed on a booking line: empty is zero, and a negative amount isn't one (the other side is), so
 * it is refused rather than left out.
 */
export function lineAmount(text: string, locale: string, exponent: number): number | null {
  if (!text.trim()) return 0;
  const n = typedAmount(text, locale, exponent);
  return n === null || n < 0 ? null : n;
}

function isItemAccountRole(role: FinanceAccount['role'] | null | undefined): boolean {
  return role === 'receivables' || role === 'payables';
}

/**
 * One row as the line to save, or null while an amount can't be read or a new line has no account. A placeholder the
 * owner left without an account stays where Whombat put it, still a placeholder; one given an account (suspense too)
 * is the owner's. A changed amount no longer matches the foreign amount it came from, so that is let go, and a line
 * whose VAT base was its own amount no longer has that base (a VAT line keeps the base of the purchase it is on).
 * Moving a line off receivables or payables drops its open-item link so the edit never leaves an item on another
 * account.
 */
function rowLine(
  row: DraftRow,
  description: string,
  exponent: number,
  locale: string,
  accounts?: readonly Pick<FinanceAccount, 'code' | 'role'>[],
): ProposalLine | null {
  const debit = lineAmount(row.debit, locale, exponent);
  const credit = lineAmount(row.credit, locale, exponent);
  if (debit === null || credit === null || (!row.account && !row.line)) return null;
  const { placeholder, ...base } = row.line ?? proposalLine('', 0, { description });
  const accountCode = row.account || base.accountCode;
  const code = row.vatCode || null;
  const moved = debit !== base.debit || credit !== base.credit;
  const ownBase = base.vatBase !== null && Math.abs(base.vatBase) === base.debit + base.credit;
  const account = accounts?.find((a) => a.code === accountCode);
  const dropItem = base.itemRef !== null && account !== undefined && !isItemAccountRole(account.role);
  return {
    ...base,
    accountCode,
    debit,
    credit,
    vatCode: code,
    vatRate: code === base.vatCode ? base.vatRate : code ? rateFor(code, base.vatRate) : null,
    ...(dropItem ? { itemRef: null } : {}),
    ...(moved ? { sourceCurrency: null, sourceAmount: null, fxRate: null, fxSource: null } : {}),
    ...(moved && ownBase ? { vatBase: null } : {}),
    ...(placeholder && !row.account ? { placeholder: true } : {}),
  };
}

/**
 * The rows as the lines to save, without lines that have no amount; null while one can't be saved or none is left.
 * `exponent` is the decimals of the books' currency, which the amounts are typed in, and `locale` the page's language,
 * whose notation the rows show them in (`draftRows`). When `accounts` is passed, moving a line off receivables or
 * payables drops its `itemRef`.
 */
export function rowsToLines(
  rows: readonly DraftRow[],
  description: string,
  exponent = 2,
  locale = 'en-GB',
  accounts?: readonly Pick<FinanceAccount, 'code' | 'role'>[],
): ProposalLine[] | null {
  const lines = rows.map((r) => rowLine(r, description, exponent, locale, accounts));
  if (lines.some((l) => l === null)) return null;
  const kept = (lines as ProposalLine[]).filter((l) => l.debit !== 0 || l.credit !== 0);
  return kept.length > 0 ? kept : null;
}

/**
 * The rows that carry a row's self-charged VAT under its reverse-charge code: found among the lines as saved or as
 * added here, so a changed amount doesn't hide them.
 */
function vatPairKeys(rows: readonly DraftRow[], key: number, accounts: readonly FinanceAccount[]): number[] {
  const known = rows.filter((r): r is DraftRow & { line: ProposalLine } => r.line !== null);
  const index = known.findIndex((r) => r.key === key);
  if (index < 0) return [];
  const lines = known.map((r) => ({ ...r.line, vatCode: r.vatCode || null }));
  return reverseChargeRelatedLines(lines, index, accounts).map((i) => known[i]?.key ?? -1);
}

/**
 * The rows once the owner gave one a VAT code. Under reverse charge on a purchase, the VAT due and input VAT (or
 * non-deductible VAT cost line under KOR/exempt) come in as rows right after it, at the line's rate or else the
 * general 21%, for the owner to see and change; the VAT the supplier charged on it goes to review. The rows of an
 * earlier reverse-charge code go: another such code makes them again from the line as it is now, any other code leaves
 * them out. A row that can't be read yet (a blank one, an amount half typed) takes no part and keeps nothing out. A row
 * still in another currency than the books' (`baseCurrency`) gets its VAT rows in that currency too.
 */
export function rowsWithVat(
  rows: readonly DraftRow[],
  key: number,
  code: VatCode | '',
  accounts: readonly FinanceAccount[],
  locale: string,
  exponent = 2,
  noInputVat = false,
  baseCurrency: string | null = null,
): DraftRow[] {
  const pair = vatPairKeys(rows, key, accounts);
  const next = rows
    .filter((r) => !pair.includes(r.key))
    .map((r) => (r.key === key ? { ...r, vatCode: code } : r));
  if (!code || !isReverseCharge(code)) return next;
  const readable = next.flatMap((row) => {
    const line = rowLine(row, '', exponent, locale, accounts);
    return line ? [{ row, line }] : [];
  });
  const index = readable.findIndex((x) => x.row.key === key);
  if (index < 0) return next;
  const out = withReverseChargeVat(
    readable.map((x) => x.line),
    index,
    { accounts, rate: '21', noInputVat, baseCurrency },
  );
  if (!out.ok) return next;
  const added = out.lines.length - readable.length;
  const target = out.lines[index] as ProposalLine;
  let last = Math.max(...rows.map((r) => r.key));
  const vatRows = out.lines.slice(index + 1, index + 1 + added).map(
    (line): DraftRow => ({
      key: ++last,
      line,
      account: line.accountCode,
      debit: amountText(line.debit, locale, exponent),
      credit: amountText(line.credit, locale, exponent),
      vatCode: line.vatCode ?? '',
    }),
  );
  // What the VAT changed on the other readable rows: only a code sent to review.
  const after = new Map(readable.map((x, i) => [x.row.key, out.lines[i > index ? i + added : i]]));
  return next.flatMap((r): DraftRow[] => {
    // The line goes with the rate and base its VAT was worked out at, so they are saved with it.
    if (r.key === key) return added > 0 ? [{ ...r, line: target }, ...vatRows] : [r];
    const line = after.get(r.key);
    return [line && line.vatCode === 'review' && r.vatCode !== 'review' ? { ...r, vatCode: 'review' } : r];
  });
}

/**
 * The rows once the owner typed a row's amount. A row under reverse charge has its VAT due and input VAT worked out
 * again from the amount as it is now, so its VAT never stays at an amount the line no longer has.
 */
export function rowsWithAmount(
  rows: readonly DraftRow[],
  key: number,
  amount: Partial<Pick<DraftRow, 'debit' | 'credit'>>,
  accounts: readonly FinanceAccount[],
  locale: string,
  exponent = 2,
  noInputVat = false,
  baseCurrency: string | null = null,
): DraftRow[] {
  return rowsWithVatAgain(
    rows.map((r) => (r.key === key ? { ...r, ...amount } : r)),
    key,
    accounts,
    locale,
    exponent,
    noInputVat,
    baseCurrency,
  );
}

/**
 * The rows once the owner chose a row's account. Under reverse charge its VAT rows are worked out again for the
 * account as it is now: they go when it is no purchase any more, and a code chosen before the account was gets them
 * once there is one.
 */
export function rowsWithAccount(
  rows: readonly DraftRow[],
  key: number,
  account: string,
  accounts: readonly FinanceAccount[],
  locale: string,
  exponent = 2,
  noInputVat = false,
  baseCurrency: string | null = null,
): DraftRow[] {
  return rowsWithVatAgain(
    rows.map((r) => (r.key === key ? { ...r, account } : r)),
    key,
    accounts,
    locale,
    exponent,
    noInputVat,
    baseCurrency,
  );
}

function rowsWithVatAgain(
  rows: DraftRow[],
  key: number,
  accounts: readonly FinanceAccount[],
  locale: string,
  exponent: number,
  noInputVat: boolean,
  baseCurrency: string | null,
): DraftRow[] {
  const code = rows.find((r) => r.key === key)?.vatCode;
  return code && isReverseCharge(code)
    ? rowsWithVat(rows, key, code, accounts, locale, exponent, noInputVat, baseCurrency)
    : rows;
}

/* Reports --------------------------------------------------------------------------------------------------------- */

/** The return's totals, shown even when they are zero. */
const TOTAL_RUBRICS: readonly VatRubric[] = ['5a', '5b', '5c', '5g'];

export interface VatLine {
  rubric: VatRubric;
  base: number | null;
  vat: number | null;
  lineCount: number;
  /** How much of the box Whombat fills from the books (`computed` when the box doesn't say). */
  coverage: NonNullable<VatRubricRow['coverage']>;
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
      coverage: r?.coverage ?? 'computed',
      zero: !base && !vat && !TOTAL_RUBRICS.includes(rubric),
      strong: rubric === '5g',
    };
  });
}

/** The boxes Whombat fills only partly, and those it leaves to the owner or the accountant, as the return lists them. */
export function vatCoverage(lines: readonly VatLine[]): { partial: VatRubric[]; notCovered: VatRubric[] } {
  return {
    partial: lines.filter((l) => l.coverage === 'partial').map((l) => l.rubric),
    notCovered: lines.filter((l) => l.coverage === 'not_covered').map((l) => l.rubric),
  };
}

/** How many days an open invoice is past its due date; 0 while it isn't. */
export function daysLate(dueDate: string, today: string): number {
  const ms = Date.parse(`${today}T00:00:00Z`) - Date.parse(`${dueDate}T00:00:00Z`);
  return ms > 0 ? Math.round(ms / 86_400_000) : 0;
}

/* Imports --------------------------------------------------------------------------------------------------------- */

export type ImportSummaryPart =
  | { key: 'fin.imp.sum.opening' | 'fin.imp.sum.nothing' }
  | {
      key:
        | 'fin.imp.sum.openItems'
        | 'fin.imp.sum.lines'
        | 'fin.imp.sum.boxes'
        | 'fin.imp.sum.balances'
        | 'fin.imp.sum.payrollRuns'
        | 'fin.imp.sum.accounts'
        | 'fin.imp.sum.skipped'
        | 'fin.imp.sum.changedRuns';
      n: number;
    };

/** What a finished import brought, in a few counted words (“opening balance · 5 open invoices”); none before it is done. */
export function importSummaryParts(imp: Pick<FinanceImport, 'kind' | 'summary'>): ImportSummaryPart[] {
  const s = imp.summary;
  if (!s) return [];
  const parts: ImportSummaryPart[] = [];
  if (s.entries > 0 && (imp.kind === 'xaf' || imp.kind === 'opening_csv'))
    parts.push({ key: 'fin.imp.sum.opening' });
  if (s.openItems) parts.push({ key: 'fin.imp.sum.openItems', n: s.openItems });
  if (s.bankLines) parts.push({ key: 'fin.imp.sum.lines', n: s.bankLines });
  if (s.payrollRuns) parts.push({ key: 'fin.imp.sum.payrollRuns', n: s.payrollRuns });
  if (s.referenceRows)
    parts.push({
      key: imp.kind === 'reference_vat_csv' ? 'fin.imp.sum.boxes' : 'fin.imp.sum.balances',
      n: s.referenceRows,
    });
  if (s.accountsAdded) parts.push({ key: 'fin.imp.sum.accounts', n: s.accountsAdded });
  const skipped = s.bankLinesSkipped + s.payrollRunsSkipped;
  if (skipped) parts.push({ key: 'fin.imp.sum.skipped', n: skipped });
  if (s.payrollRunsChanged) parts.push({ key: 'fin.imp.sum.changedRuns', n: s.payrollRunsChanged });
  return parts.length ? parts : [{ key: 'fin.imp.sum.nothing' }];
}

/** The comparison's differences still to explain. */
export function openDifferences(rows: readonly ComparisonRow[]): number {
  return rows.filter((r) => r.status === 'open').length;
}

/** What the comparison's header says: what is compared, what differs, and what can still change. */
export interface ComparisonState {
  /** Differences still to explain. */
  open: number;
  /** Differences explained: still differences, shown as explained. */
  explained: number;
  /** The accountant's figures that weren't supplied for the period, so that side isn't compared. */
  missing: ('vat' | 'balances')[];
  /**
   * Figures of a side that was supplied which the accountant's leave out (the turnover of a return of the VAT only, a
   * blank cell): not compared, so no match either. A side not supplied at all is in `missing` instead.
   */
  notCompared: ComparisonRow[];
  /** Lines the books' VAT return still waits on, said when the accountant's VAT figures are compared. */
  vatToReview: number;
  /** Only when every figure of both sides was compared, none differs and the VAT return waits on nothing. */
  allSame: boolean;
}

const sideOf = (row: Pick<ComparisonRow, 'scope'>) => (row.scope === 'vat_rubric' ? 'vat' : 'balances');

export function comparisonState(
  cmp: Pick<FinanceComparison, 'rows' | 'hasReference' | 'vatToReview'>,
): ComparisonState {
  const open = openDifferences(cmp.rows);
  const explained = cmp.rows.filter((r) => r.status === 'explained').length;
  const missing = (['vat', 'balances'] as const).filter((side) => !cmp.hasReference[side]);
  const notCompared = cmp.rows.filter((r) => r.status === 'no_reference' && cmp.hasReference[sideOf(r)]);
  const vatToReview = cmp.hasReference.vat ? (cmp.vatToReview ?? 0) : 0;
  return {
    open,
    explained,
    missing,
    notCompared,
    vatToReview,
    allSame:
      open === 0 && explained === 0 && missing.length === 0 && notCompared.length === 0 && vatToReview === 0,
  };
}

/**
 * The files the accountant's figures for the period came from, each once, to name in the header: the import that
 * stored each side that was supplied. None when a supplied side has no one import behind it (typed in, or stored by
 * more than one) or the box doesn't say: a file named then would be said to hold figures it doesn't.
 */
export function comparisonSources(
  cmp: Pick<FinanceComparison, 'hasReference' | 'sources'>,
): ComparisonSource[] | null {
  if (!cmp.sources) return null;
  const found: ComparisonSource[] = [];
  for (const side of ['vat', 'balances'] as const) {
    if (!cmp.hasReference[side]) continue;
    const source = cmp.sources[side];
    if (!source) return null;
    if (!found.some((s) => s.importId === source.importId)) found.push(source);
  }
  return found.length > 0 ? found : null;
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

/** Receipts' refusals, named by `details.reason` (the server's `finance/receipts/refusals.ts`). */
const RECEIPT_REFUSALS = [
  'receipt_typed',
  'already_in_finance',
  'not_a_receipt',
  'untyped_receipt',
  'line_has_receipt',
  'receipt_on_other_line',
  'line_other_business',
  'line_money_in',
  'no_payment',
  'vat_over_total',
  'food_over_total',
  'food_needed',
  'hotel_one_rate',
  'still_reading',
  'currency_needed',
  'paid_by_line',
  'not_receipt_paid',
  'form_other',
  'no_own_money_account',
  'cash_box_closed',
] as const;

export type RefusalKey =
  | `fin.err.${FinanceErrorCode}`
  | `fin.err.${(typeof RECEIPT_REFUSALS)[number]}`
  | `fin.err.${FinanceFxRefusal}`
  | 'fin.err.look_timeout'
  | 'fin.err.before_start'
  | 'fin.err.closed_month'
  | 'fin.err.vat_role_in_use'
  | 'fin.err.year_end_saved'
  | 'fin.err.roles_not_ready'
  | 'fin.err.form_unconfirmed'
  | 'fin.err.role_account_type'
  | 'fin.err.role_not_for_form'
  | 'fin.err.other_business_account'
  | 'fin.err.own_account_line'
  | 'fin.err.own_account_line_answer'
  | 'fin.err.missing_transit_role'
  | `fin.err.kor_end_refused.${KorEndRefusal}`
  | 'fin.err.vat_period_mismatch'
  | 'fin.err.obligation_not_applicable'
  | 'fin.err.invoice_not_booked'
  | 'fin.err.arrival'
  | 'fin.err.arrival_day'
  | 'fin.err.arrival_lookup'
  | 'fin.err.business_stopped'
  | 'fin.err.same_supplier_changed'
  | 'fin.err.same_way_changed'
  | 'fin.err.vat_settlement_codes'
  | 'fin.err.vat_settlement_amounts'
  | 'fin.err.vat_settlement_day'
  | 'fin.err.vat_settled_elsewhere'
  | 'fin.err.not_found'
  | 'fin.err.invalid'
  | 'fin.err.failed';

const REASON_REFUSAL_KEYS: Readonly<Record<string, RefusalKey>> = {
  vat_role_in_use: 'fin.err.vat_role_in_use',
  year_end_saved: 'fin.err.year_end_saved',
  roles_not_ready: 'fin.err.roles_not_ready',
  form_unconfirmed: 'fin.err.form_unconfirmed',
  role_account_type: 'fin.err.role_account_type',
  role_not_for_form: 'fin.err.role_not_for_form',
  other_business_account: 'fin.err.other_business_account',
  own_account_line: 'fin.err.own_account_line',
  missing_transit_role: 'fin.err.missing_transit_role',
  vat_period_mismatch: 'fin.err.vat_period_mismatch',
  obligation_not_applicable: 'fin.err.obligation_not_applicable',
  // A credit note in another currency waits until its invoice is booked.
  invoice_not_booked: 'fin.err.invoice_not_booked',
  // Why a rate the owner gave was refused.
  ...Object.fromEntries(FINANCE_FX_REFUSALS.map((r) => [r, `fin.err.${r}` as const])),
  ...Object.fromEntries(RECEIPT_REFUSALS.map((reason) => [reason, `fin.err.${reason}` as const])),
  arrival: 'fin.err.arrival',
  arrival_day: 'fin.err.arrival_day',
  // Finance still looks up in the mailbox when the invoice's mail came in.
  arrival_lookup: 'fin.err.arrival_lookup',
  // Whombat's draft for an invoice dated after its business stopped: routing moves the invoice.
  business_stopped: 'fin.err.business_stopped',
  // The invoice a same-supplier offer came from changed since: answer it again for a fresh offer.
  same_supplier_changed: 'fin.err.same_supplier_changed',
  // The bank line a same-way offer came from changed since: answer it again for a fresh offer.
  same_way_changed: 'fin.err.same_way_changed',
  vat_settlement_codes: 'fin.err.vat_settlement_codes',
  vat_settlement_amounts: 'fin.err.vat_settlement_amounts',
  vat_settlement_day: 'fin.err.vat_settlement_day',
  vat_settled_elsewhere: 'fin.err.vat_settled_elsewhere',
};

/** Why ending KOR from the crossing sale was refused (`kor_end_refused`'s `details.reason`). */
const KOR_END_REFUSALS = ['not_kor', 'later_period', 'crossing_changed'] as const;
type KorEndRefusal = (typeof KOR_END_REFUSALS)[number];

/** The words for a refusal: its Finance code's own, else what the HTTP answer says, else “That didn’t work”. */
export function refusalKey(refusal: Pick<FinanceRefusal, 'code' | 'status' | 'reason'> | null): RefusalKey {
  if (!refusal) return 'fin.err.failed';
  if (refusal.code === 'in_use' && refusal.reason === 'own_account_line') {
    return 'fin.err.own_account_line_answer';
  }
  if (typeof refusal.reason === 'string' && refusal.reason in REASON_REFUSAL_KEYS) {
    return REASON_REFUSAL_KEYS[refusal.reason] as RefusalKey;
  }
  if (refusal.code === 'look_timeout') return 'fin.err.look_timeout';
  if (
    refusal.code === 'kor_end_refused' &&
    (KOR_END_REFUSALS as readonly unknown[]).includes(refusal.reason)
  ) {
    return `fin.err.kor_end_refused.${refusal.reason as KorEndRefusal}`;
  }
  if (refusal.code === 'proposal_problems' && refusal.reason === 'before_start')
    return 'fin.err.before_start';
  if (
    (refusal.code === 'closed_period' || refusal.code === 'proposal_problems') &&
    refusal.reason === 'closed_period'
  ) {
    return 'fin.err.closed_month';
  }
  if ((FINANCE_ERROR_CODES as readonly string[]).includes(refusal.code))
    return `fin.err.${refusal.code as FinanceErrorCode}`;
  if (refusal.status === 404) return 'fin.err.not_found';
  if (refusal.status === 400 || refusal.status === 422) return 'fin.err.invalid';
  return 'fin.err.failed';
}
