/**
 * What AI reading of one accountant's file keeps (`finance_accountant_report`, docs/architecture/finance.md, “The
 * accountant's documents”). Pure: the server hands it the report, the file's text page by page and what the file already
 * knows, and stores what comes back.
 *
 * - A fact is kept only when its key is one Finance compares, its value has that key's type, and its quote is on the
 *   page it names (compared without case, accents and differences in spacing), with an amount, a date or (for a text
 *   copied from the file, such as a reference) the text itself written in that quote matching the fact. Every other
 *   fact is left out on its own; the rest of the report still counts.
 * - What the rules read of the file (its part, its period, its year) stays where AI says nothing of it, and a print of
 *   a filing the rules saw as a copy stays a copy: it is the filing only where nothing filed of it is there
 *   (`accountantVersions`).
 * - What the filing formats, the gateway's answer, Finance's own rules or the owner gave the file is never replaced.
 * - A file AI says is a person's own income tax keeps nothing of what AI read.
 * - The explanation is AI's words, kept as such and cut to its length; nothing here ever treats it as an instruction.
 */
import {
  type AccountantDocKind,
  type AccountantFact,
  type AccountantFileProblem,
  type AccountantFileRole,
  type AccountantPeriod,
  type AccountantTopic,
  FINANCE_ACCOUNTANT_FACTS_MAX,
} from '../domain/finance-accountant.js';
import {
  FINANCE_ACCOUNTANT_EXPLANATION_MAX,
  FINANCE_ACCOUNTANT_QUOTE_MAX,
  type FinanceAccountantReportFact,
  type FinanceAccountantReportInput,
} from '../domain/finance-accountant-ai.js';
import type { FinanceDate, PeriodKey, VatPeriod } from '../domain/finance-types.js';
import { accountantIsFiling } from './accountant-groups.js';
import { ACCOUNTANT_FACT_KEYS } from './accountant-taxonomy.js';
import { decimalToMinor, knownCurrencyExponent, parseDecimalText } from './money.js';
import { dateOf, periodRange, vatPeriodOf } from './periods.js';

// ---------------------------------------------------------------------------------------------------------------
// Quotes
// ---------------------------------------------------------------------------------------------------------------

/**
 * Text as quotes are compared: accents and case dropped, typographic quotes, dashes and ligatures made plain, soft
 * hyphens and zero-width characters left out, and every run of white space one space.
 */
export function quoteText(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/[\u2018\u2019\u201a\u201b\u2032\u0060\u00b4]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212\ufe63\uff0d]/g, '-')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Whether a quote is on a page: the whole quote, as `quoteText` compares it, somewhere in the page's text. */
export function quoteOnPage(quote: string, page: string): boolean {
  const q = quoteText(quote);
  return q.length >= 3 && quoteText(page).includes(q);
}

/** Numbers as a quote writes them: digits with separators (`1.234,56`), and thousands set apart by spaces. */
const NUMBER_TOKENS = [/\d+(?:[.,']\d+)*/g, /\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?:[.,]\d+)?/g];

/**
 * Whether a quote writes an amount (minor units of a currency with `exponent` decimals), in either notation and without
 * its sign: a return may say *to claim back* in words where the fact is negative. Whole amounts count too, as returns
 * print whole euros.
 */
export function quoteNamesAmount(quote: string, amount: number, exponent = 2): boolean {
  const wanted = Math.abs(amount);
  for (const pattern of NUMBER_TOKENS) {
    for (const match of quote.matchAll(pattern)) {
      for (const notation of ['nl', 'en'] as const) {
        const decimal = parseDecimalText(match[0], notation);
        if (decimal === null) continue;
        const minor = decimalToMinor(decimal.replace(/^-/, ''), exponent);
        if (minor === wanted) return true;
      }
    }
  }
  return false;
}

const MONTHS: Readonly<Record<string, number>> = {
  januari: 1,
  january: 1,
  jan: 1,
  februari: 2,
  february: 2,
  feb: 2,
  maart: 3,
  march: 3,
  mrt: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mei: 5,
  may: 5,
  juni: 6,
  june: 6,
  jun: 6,
  juli: 7,
  july: 7,
  jul: 7,
  augustus: 8,
  august: 8,
  aug: 8,
  september: 9,
  sept: 9,
  sep: 9,
  oktober: 10,
  october: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  december: 12,
  dec: 12,
};

const year4 = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

/**
 * The days a quote writes: `2026-03-12`, `12-03-2026` (or `12/3/26`, read either way round), `12 maart 2026`,
 * `March 12, 2026`.
 */
export function quoteDates(quote: string): Set<FinanceDate> {
  const text = quoteText(quote);
  const out = new Set<FinanceDate>();
  const add = (y: number, m: number, d: number) => {
    const day = dateOf(y, m, d);
    if (day) out.add(day);
  };
  for (const m of text.matchAll(/(\d{4})-(\d{1,2})-(\d{1,2})/g))
    add(Number(m[1]), Number(m[2]), Number(m[3]));
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})[-./](\d{1,2})[-./](\d{4}|\d{2})(?!\d)/g)) {
    const y = year4(m[3] as string);
    add(y, Number(m[2]), Number(m[1]));
    add(y, Number(m[1]), Number(m[2]));
  }
  for (const m of text.matchAll(/(?<!\d)(\d{1,2})(?:e|ste|de|st|nd|rd|th)?\s+([a-z]+)\.?,?\s+(\d{4})/g)) {
    const month = MONTHS[m[2] as string];
    if (month) add(Number(m[3]), month, Number(m[1]));
  }
  for (const m of text.matchAll(/([a-z]+)\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})/g)) {
    const month = MONTHS[m[1] as string];
    if (month) add(Number(m[3]), month, Number(m[2]));
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// What a file is
// ---------------------------------------------------------------------------------------------------------------

/** The filing or event a kind of file is about; null for a paper whose topic is the filing it goes with. */
export function topicOfKind(kind: AccountantDocKind): AccountantTopic | null {
  switch (kind) {
    case 'vat_return':
    case 'vat_correction':
      return 'vat';
    case 'icp_return':
      return 'icp';
    case 'corporate_tax_return':
    case 'corporate_tax_other':
      return 'corporate_tax';
    case 'dividend_tax_return':
      return 'dividend_tax';
    case 'income_tax_return':
      return 'income_tax';
    case 'annual_accounts':
    case 'annual_accounts_public':
    case 'accountant_report':
      return 'annual_accounts';
    case 'minutes':
      return 'minutes';
    default:
      return null;
  }
}

/** A file's part in its filing when AI didn't say. */
export function defaultRoleOf(kind: AccountantDocKind): AccountantFileRole {
  switch (kind) {
    case 'client_approval':
      return 'approval';
    case 'submission_receipt':
    case 'tax_assessment':
      return 'evidence';
    case 'audit_log':
      return 'audit_log';
    case 'accountant_report':
      return 'report';
    case 'correspondence':
    case 'export_index':
    case 'other':
      return 'attachment';
    default:
      return 'main';
  }
}

/**
 * The business's own VAT period a period is (`2026-Q3`), when it is exactly one at the cadence the business filed at
 * then; else null.
 */
export function accountantPeriodKey(period: AccountantPeriod, cadence: VatPeriod): PeriodKey | null {
  const key = vatPeriodOf(period.from, cadence);
  const range = periodRange(key);
  return range.from === period.from && range.to === period.to ? key : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The report
// ---------------------------------------------------------------------------------------------------------------

/** Why a fact AI gave was left out. Only those about its quote are told the owner (`unchecked_fact`). */
export type AccountantAiDrop =
  | 'unknown_key'
  | 'wrong_type'
  | 'known_already'
  | 'twice'
  | 'no_page'
  | 'quote_too_long'
  | 'not_on_page'
  | 'value_not_in_quote'
  | 'too_many';

const UNCHECKED: ReadonlySet<AccountantAiDrop> = new Set([
  'no_page',
  'quote_too_long',
  'not_on_page',
  'value_not_in_quote',
]);

/** `unchecked_fact` problems one report adds at most; the facts themselves are all left out either way. */
const UNCHECKED_PROBLEMS_MAX = 10;

export interface AccountantAiApplyInput {
  report: FinanceAccountantReportInput;
  /** What the file is as the rules read it before, kept where AI says nothing of it. */
  current?:
    | {
        kind: AccountantDocKind;
        role: AccountantFileRole;
        period: AccountantPeriod | null;
        fiscalYear: number | null;
      }
    | undefined;
  /** The file's text by page: page `n` at index `n - 1`, empty where a page has none. */
  pages: readonly string[];
  /** The business's currency, for an amount given without one. */
  baseCurrency: string;
  /** How often the business filed VAT on a day, for a VAT return's period. */
  vatPeriodOn: (day: FinanceDate) => VatPeriod;
  /** Keys the file has from any other source (its filing, the gateway, Finance's rules, the owner): never replaced. */
  knownKeys: ReadonlySet<string>;
  /** How many facts the file keeps from those other sources, so all of them together stay within the limit. */
  otherFacts: number;
}

export interface AccountantAiApplied {
  /** AI couldn't tell what the file is: the file stays unread, saying so. */
  unreadable: boolean;
  /** AI says it is a person's own income tax: nothing it read is kept, and the file is held as private. */
  privatePerson: boolean;
  kind: AccountantDocKind | null;
  role: AccountantFileRole | null;
  topic: AccountantTopic | null;
  period: AccountantPeriod | null;
  periodKey: PeriodKey | null;
  fiscalYear: number | null;
  explanation: string | null;
  facts: AccountantFact[];
  dropped: { key: string; page: number; why: AccountantAiDrop }[];
  problems: AccountantFileProblem[];
}

const nothing = (
  over: Partial<AccountantAiApplied>,
  dropped: AccountantAiApplied['dropped'] = [],
): AccountantAiApplied => ({
  unreadable: false,
  privatePerson: false,
  kind: null,
  role: null,
  topic: null,
  period: null,
  periodKey: null,
  fiscalYear: null,
  explanation: null,
  facts: [],
  dropped,
  problems: [],
  ...over,
});

/** AI's explanation as it is kept: plain text on one line, without control characters, cut to its length. */
export function keptExplanation(text: string | undefined): string | null {
  if (!text) return null;
  const plain = text
    .replace(/[\p{Cc}\p{Cf}]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!plain) return null;
  if (plain.length <= FINANCE_ACCOUNTANT_EXPLANATION_MAX) return plain;
  return `${plain.slice(0, FINANCE_ACCOUNTANT_EXPLANATION_MAX - 1).trimEnd()}…`;
}

/** A period as AI gave it, when it is one: two days in order, at most two years apart. */
function keptPeriod(period: { from: string; to: string } | null | undefined): AccountantPeriod | null {
  if (!period) return null;
  const [fy, fm, fd] = period.from.split('-').map(Number);
  const [ty, tm, td] = period.to.split('-').map(Number);
  const from = dateOf(fy ?? 0, fm ?? 0, fd ?? 0);
  const to = dateOf(ty ?? 0, tm ?? 0, td ?? 0);
  if (!from || !to || from > to) return null;
  if ((ty ?? 0) * 12 + (tm ?? 0) - ((fy ?? 0) * 12 + (fm ?? 0)) > 24) return null;
  return { from, to };
}

/** Text keys whose value is copied from the file as written: it must stand in its quote. */
const VERBATIM_TEXT: ReadonlySet<string> = new Set([
  'annual.kvk',
  'annual.name',
  'message.reference',
  'submission.status_code',
  'submission.reference',
  'minutes.adopts_accounts_of',
]);
/** Text keys whose value is a moment: its day must stand in its quote. */
const DATED_TEXT: ReadonlySet<string> = new Set(['message.created_at', 'submission.at']);

/** Letters and digits only, as `quoteText` compares them: a reference or a number written with spaces or dots. */
const squash = (text: string) => quoteText(text).replace(/[^\p{L}\p{N}]+/gu, '');

/** Whether a text fact's value stands in its quote, for the keys whose value is the file's own words. */
function textInQuote(key: string, text: string, quote: string): boolean {
  if (VERBATIM_TEXT.has(key)) {
    const value = squash(text);
    return value.length > 0 && squash(quote).includes(value);
  }
  if (DATED_TEXT.has(key)) {
    const day = /^\d{4}-\d{2}-\d{2}/.exec(text)?.[0];
    return day !== undefined && quoteDates(quote).has(day);
  }
  return true;
}

/** The value of one fact as its key's type wants it, or null when it isn't one. */
function factValue(
  fact: FinanceAccountantReportFact,
  type: 'amount' | 'date' | 'text',
  baseCurrency: string,
): { value: AccountantFact['value']; exponent: number } | null {
  if (type === 'amount') {
    if (typeof fact.value !== 'number' || !Number.isSafeInteger(fact.value)) return null;
    const currency = (fact.currency ?? baseCurrency).trim().toUpperCase();
    const exponent = knownCurrencyExponent(currency);
    if (!/^[A-Z]{3}$/.test(currency) || exponent === null) return null;
    return { value: { type: 'amount', amount: fact.value, currency }, exponent };
  }
  if (typeof fact.value !== 'string') return null;
  if (type === 'date') {
    const [y, m, d] = fact.value.split('-').map(Number);
    const day = /^\d{4}-\d{2}-\d{2}$/.test(fact.value) ? dateOf(y ?? 0, m ?? 0, d ?? 0) : null;
    return day ? { value: { type: 'date', date: day }, exponent: 0 } : null;
  }
  const text = fact.value.replace(/\s+/g, ' ').trim().slice(0, 200);
  return text ? { value: { type: 'text', text }, exponent: 0 } : null;
}

/**
 * Turns a `finance_accountant_report` into what the file keeps (see the top of this file). A dropped fact never stops
 * the others; one whose quote didn't hold is told as `unchecked_fact` with its key and page, never the file's words.
 */
export function applyAccountantAiReport(input: AccountantAiApplyInput): AccountantAiApplied {
  const { report, pages, baseCurrency, knownKeys } = input;
  if (report.unreadable || !report.kind) return nothing({ unreadable: true });
  const kind = report.kind;
  const topic = topicOfKind(kind) ?? report.topic ?? 'other';
  // A person's own income tax is never a business's paper: what AI read of it is not kept.
  if (kind === 'income_tax_return' || topic === 'income_tax')
    return nothing({
      privatePerson: true,
      kind: 'income_tax_return',
      role: defaultRoleOf(kind),
      topic: 'income_tax',
    });

  const dropped: AccountantAiApplied['dropped'] = [];
  const facts: AccountantFact[] = [];
  const seen = new Set<string>();
  const room = Math.max(0, FINANCE_ACCOUNTANT_FACTS_MAX - input.otherFacts);
  for (const fact of report.facts ?? []) {
    const drop = (why: AccountantAiDrop) => dropped.push({ key: fact.key, page: fact.page, why });
    const type = Object.hasOwn(ACCOUNTANT_FACT_KEYS, fact.key) ? ACCOUNTANT_FACT_KEYS[fact.key] : undefined;
    if (!type) {
      drop('unknown_key');
      continue;
    }
    const read = factValue(fact, type, baseCurrency);
    if (!read) {
      drop('wrong_type');
      continue;
    }
    if (knownKeys.has(fact.key)) {
      drop('known_already');
      continue;
    }
    if (seen.has(fact.key)) {
      drop('twice');
      continue;
    }
    const page = pages[fact.page - 1];
    if (!page?.trim()) {
      drop('no_page');
      continue;
    }
    if (fact.quote.length > FINANCE_ACCOUNTANT_QUOTE_MAX) {
      drop('quote_too_long');
      continue;
    }
    if (!quoteOnPage(fact.quote, page)) {
      drop('not_on_page');
      continue;
    }
    const v = read.value;
    const inQuote =
      v.type === 'amount'
        ? quoteNamesAmount(fact.quote, v.amount, read.exponent)
        : v.type === 'date'
          ? quoteDates(fact.quote).has(v.date)
          : textInQuote(fact.key, v.text, fact.quote);
    if (!inQuote) {
      drop('value_not_in_quote');
      continue;
    }
    if (facts.length >= room) {
      drop('too_many');
      continue;
    }
    seen.add(fact.key);
    facts.push({ key: fact.key, value: v, evidence: { source: 'ai', page: fact.page, quote: fact.quote } });
  }

  const problems: AccountantFileProblem[] = [];
  const unchecked = dropped.filter((d) => UNCHECKED.has(d.why));
  for (const d of unchecked.slice(0, UNCHECKED_PROBLEMS_MAX))
    problems.push({ code: 'unchecked_fact', at: `${d.key} p.${d.page}`.slice(0, 80) });
  if (dropped.some((d) => d.why === 'too_many')) problems.push({ code: 'too_many_facts', at: null });

  const current = input.current;
  const period = keptPeriod(report.period) ?? current?.period ?? null;
  const filed = kind === 'vat_return' || kind === 'vat_correction';
  const periodKey = filed && period ? accountantPeriodKey(period, input.vatPeriodOn(period.from)) : null;
  // A VAT return whose period isn't one of the business's own waits for the owner before it is compared; a correction
  // may cover several periods and is a filing of its own.
  if (kind === 'vat_return' && period && !periodKey) problems.push({ code: 'ambiguous_period', at: null });

  // What it is to its filing: AI's word, else what the rules said of the same kind, else the kind's own part. AI reads
  // only prints: of a filing made in its own format (a return, the accounts; not minutes, whose paper is the filing)
  // its file is a copy whatever it says, and a print the rules saw as a copy stays one. Grouping lets a copy stand in
  // for the filing only where no version of its own is there.
  const said = report.role ?? (current?.kind === kind ? current.role : defaultRoleOf(kind));
  const filedElsewhere = kind !== 'minutes' && accountantIsFiling({ kind, role: 'main' });
  const role = filedElsewhere || (current?.role === 'copy' && said === 'main') ? 'copy' : said;

  return {
    unreadable: false,
    privatePerson: false,
    kind,
    role,
    topic,
    period,
    periodKey,
    fiscalYear: report.fiscalYear ?? current?.fiscalYear ?? null,
    explanation: keptExplanation(report.explanation),
    facts,
    dropped,
    problems,
  };
}
