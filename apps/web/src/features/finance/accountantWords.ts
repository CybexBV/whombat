/**
 * What the accountant's documents say on the owner's screens (Whombat finance.md, “The accountant's documents”): a
 * period, a finding's title, figures and why, a figure's name and value, where a figure stands in its file, a file's
 * state and a group's title. Pure: the words come from the formatter it is given. Never a file's own words, except a
 * quote, which the screen shows as a quote.
 */
import type {
  AccountantDocKind,
  AccountantFactEvidence,
  AccountantFactValue,
  AccountantPeriod,
  AccountantReadState,
  FinanceAccountantFile,
  FinanceAccountantFinding,
  FinanceAccountantGroup,
  VatRubric,
} from '@whombat/core';
import { ACCOUNTANT_FACT_KEYS, rubricColumns } from '@whombat/core/finance';

/** The formatter's parts the words need. */
export interface AccountantWordFormat {
  t: (key: string, values?: Record<string, string | number>) => string;
  tp: (key: string, count: number, values?: Record<string, string | number>) => string;
  money: (cents: number, currency?: string | null) => string;
  period: (key: string) => string;
  day: (date: string) => string;
  dayShort: (date: string) => string;
}

/** Something with a period: a VAT period's key, a fiscal year or days. */
export interface Dated {
  periodKey: string | null;
  fiscalYear: number | null;
  period: AccountantPeriod | null;
}

/** “Q3 2026”, “2025”, “1 Jul – 30 Sep 2026”, “12 May 2026”; empty when it names none. */
export function periodWords(
  x: Dated,
  fmt: Pick<AccountantWordFormat, 'period' | 'day' | 'dayShort'>,
): string {
  if (x.periodKey) return fmt.period(x.periodKey);
  if (x.fiscalYear) return String(x.fiscalYear);
  if (!x.period) return '';
  if (x.period.from === x.period.to) return fmt.day(x.period.from);
  return `${fmt.dayShort(x.period.from)} – ${fmt.day(x.period.to)}`;
}

/** A sentence with an empty value closes up, so a finding without a period still reads. */
const tidy = (text: string) =>
  text
    .replace(/\s+([·,.])/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();

/** Findings that set the accountant's return beside what left the bank, not beside the books. */
const AGAINST_BANK: ReadonlySet<FinanceAccountantFinding['kind']> = new Set([
  'dividend_tax_unpaid',
  'dividend_tax_paid_differs',
]);

/** Whether a finding compares the return with payments in the bank (its “ours” is what was paid, not the books). */
export function findingAgainstBank(finding: Pick<FinanceAccountantFinding, 'kind'>): boolean {
  return AGAINST_BANK.has(finding.kind);
}

/**
 * The period a finding's title names. Dividend tax is paid per month a dividend was made available in, so a comparison
 * with the bank names that month (“January 2026”), not the year it fell in.
 */
function findingPeriod(finding: Pick<FinanceAccountantFinding, 'kind'> & Dated, fmt: AccountantWordFormat) {
  const p = finding.period;
  if (findingAgainstBank(finding) && p && p.from.slice(0, 7) === p.to.slice(0, 7))
    return fmt.period(p.from.slice(0, 7));
  return periodWords(finding, fmt);
}

/** A finding's title: what it is about and its period (“VAT Q3 2026 differs from your accountant’s return”). */
export function findingTitle(
  finding: Pick<FinanceAccountantFinding, 'kind'> & Dated,
  fmt: AccountantWordFormat,
): string {
  return tidy(fmt.t(`fin.acd.find.${finding.kind}`, { period: findingPeriod(finding, fmt) }));
}

/** Why the owner sees it and what they can do, in one plain sentence. */
export function findingWhy(
  finding: Pick<FinanceAccountantFinding, 'kind'>,
  fmt: AccountantWordFormat,
): string {
  return fmt.t(`fin.acd.why.${finding.kind}`);
}

/** The figures of a finding's main row, as far as it has them: in your books, your accountant's, the difference. */
export function findingFigures(
  finding: Pick<FinanceAccountantFinding, 'ours' | 'theirs' | 'difference' | 'currency'> &
    Partial<Pick<FinanceAccountantFinding, 'kind'>>,
  fmt: AccountantWordFormat,
): string {
  const m = (n: number) => fmt.money(n, finding.currency ?? 'EUR');
  // A return not used to compare yet sets their figures beside the ones kept to compare with, and dividend tax beside
  // what was paid from the bank, booked or not: neither is the books'.
  const oursKey =
    finding.kind === 'vat_reference_missing'
      ? 'fin.acd.kept'
      : finding.kind && findingAgainstBank({ kind: finding.kind })
        ? 'fin.acd.paid'
        : 'fin.acd.ours';
  return [
    finding.ours !== null ? fmt.t(oursKey, { amount: m(finding.ours) }) : null,
    finding.theirs !== null ? fmt.t('fin.acd.theirs', { amount: m(finding.theirs) }) : null,
    finding.difference ? fmt.t('fin.acd.diff', { amount: m(finding.difference) }) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** The heading of a finding's rows' first figures: the books', the ones kept to compare with, or the bank's. */
export function findingOursColumn(
  finding: Pick<FinanceAccountantFinding, 'kind'>,
): 'fin.acd.col.kept' | 'fin.acd.col.paid' | 'fin.cmp.col.ours' {
  if (finding.kind === 'vat_reference_missing') return 'fin.acd.col.kept';
  return findingAgainstBank(finding) ? 'fin.acd.col.paid' : 'fin.cmp.col.ours';
}

/** A VAT box key's parts (`vat.1a.vat` → 1a, vat), or null for any other key. */
export function vatBoxOf(key: string): { box: VatRubric; column: 'base' | 'vat' } | null {
  const m = /^vat\.([1-5][a-g])\.(base|vat)$/.exec(key);
  return m ? { box: m[1] as VatRubric, column: m[2] as 'base' | 'vat' } : null;
}

/** The short code a figure is listed by: a VAT box (`1a`), or nothing for the other figures. */
export function factCode(key: string): string {
  return vatBoxOf(key)?.box ?? '';
}

/** Figures the box keeps and the screens name, though Finance compares them with nothing. */
const NAMED_ONLY: ReadonlySet<string> = new Set(['submission.answers']);

/**
 * A figure's name: a VAT box by its plain name (with Turnover or VAT where the box has both), a known figure by its
 * own name, the annual accounts' figure of the year before (`annual.prev.equity`) by that figure's name and “previous
 * year”, and anything else by its key, as the file had it.
 */
export function factName(key: string, fmt: Pick<AccountantWordFormat, 't'>): string {
  const box = vatBoxOf(key);
  if (box) {
    const name = fmt.t(`fin.rub.${box.box}`);
    const columns = rubricColumns(box.box);
    if (!columns.base || !columns.vat) return name;
    return `${name} · ${fmt.t(box.column === 'base' ? 'fin.rep.col.turnover' : 'fin.rep.col.vat')}`;
  }
  if (Object.hasOwn(ACCOUNTANT_FACT_KEYS, key) || NAMED_ONLY.has(key)) return fmt.t(`fin.acd.fact.${key}`);
  const prev = /^annual\.prev\.(.+)$/.exec(key);
  if (prev && Object.hasOwn(ACCOUNTANT_FACT_KEYS, `annual.${prev[1]}`))
    return fmt.t('fin.acd.factPrev', { name: fmt.t(`fin.acd.fact.annual.${prev[1]}`) });
  return key;
}

/** A figure's value: an amount, a day, or its text as the file wrote it. */
export function factValue(
  value: AccountantFactValue,
  fmt: Pick<AccountantWordFormat, 'money' | 'day'>,
): string {
  if (value.type === 'amount') return fmt.money(value.amount, value.currency);
  if (value.type === 'date') return fmt.day(value.date);
  return value.text;
}

/** Where a figure stands in its file, for the screen: a filing's concept and context, the gateway's element, a page. */
export type EvidenceWords =
  | { kind: 'concept'; concept: string; context: string | null }
  | { kind: 'element'; element: string }
  | { kind: 'quote'; page: string | null; quote: string; ai: boolean }
  | { kind: 'owner'; text: string };

export function evidenceWords(
  evidence: AccountantFactEvidence,
  fmt: Pick<AccountantWordFormat, 't'>,
): EvidenceWords {
  switch (evidence.source) {
    case 'xbrl':
    case 'ixbrl':
      return { kind: 'concept', concept: evidence.concept, context: evidence.context };
    case 'digipoort':
      return { kind: 'element', element: evidence.element };
    case 'text':
    case 'ai':
      return {
        kind: 'quote',
        page: evidence.page ? fmt.t('fin.acd.ev.page', { page: evidence.page }) : null,
        quote: evidence.quote,
        ai: evidence.source === 'ai',
      };
    case 'owner':
      return { kind: 'owner', text: fmt.t('fin.acd.ev.owner') };
  }
}

/** A file's reading state as a chip: amber where the owner is needed, green once read, grey otherwise. */
export function readStateTone(state: AccountantReadState): 'ok' | 'warn' | 'off' {
  if (state === 'read') return 'ok';
  if (state === 'waits_for_ai' || state === 'unread' || state === 'refused') return 'warn';
  return 'off';
}

/** What a document is, in plain words. */
export function kindWords(kind: AccountantDocKind, fmt: Pick<AccountantWordFormat, 't'>): string {
  return fmt.t(`fin.acd.kind.${kind}`);
}

/** A group's title: its filing's kind (or topic) and its period (“VAT return · Q3 2026”). */
export function groupTitle(
  group: Pick<FinanceAccountantGroup, 'topic'> & Dated,
  main: Pick<FinanceAccountantFile, 'kind'> | null,
  fmt: AccountantWordFormat,
): string {
  const what = main ? kindWords(main.kind, fmt) : fmt.t(`fin.acd.topicName.${group.topic}`);
  const when = periodWords(group, fmt);
  return when ? `${what} · ${when}` : what;
}

/** A file's line: what it is, its period, and the problem the owner should know first. */
export function fileLine(
  file: Pick<FinanceAccountantFile, 'kind' | 'problems'> & Dated,
  fmt: AccountantWordFormat,
): string {
  const problem = file.problems[0];
  return [
    kindWords(file.kind, fmt),
    periodWords(file, fmt),
    problem ? fmt.t(`fin.acd.problem.${problem.code}`) : null,
  ]
    .filter(Boolean)
    .join(' · ');
}

/** Finance's formatter as these words take it (keys built from codes, so typed loosely here). */
export function accountantFormat(fmt: {
  t: (key: never, values?: Record<string, string | number>) => string;
  tp: (key: never, count: number, values?: Record<string, string | number>) => string;
  money: (cents: number, currency?: string | null) => string;
  period: (key: string) => string;
  day: (date: string) => string;
  dayShort: (date: string) => string;
}): AccountantWordFormat {
  return {
    t: (key, values) => fmt.t(key as never, values),
    tp: (key, count, values) => fmt.tp(key as never, count, values),
    money: fmt.money,
    period: fmt.period,
    day: fmt.day,
    dayShort: fmt.dayShort,
  };
}
