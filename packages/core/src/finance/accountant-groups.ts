/**
 * How the accountant's documents of one business go together (docs/architecture/finance.md, “The accountant's
 * documents”): the topic and part a kind of document has, which VAT period of the business's own a period is, which
 * filing a file belongs to (its group key), which business a file's numbers name, and which version of a filing is the
 * current one. Pure: the server reads the rows and writes what these say.
 *
 * Folder names and file names never decide anything here: a business is named by the numbers inside a file (VAT
 * number, RSIN, trade-register number), and a legal name is only the weakest hint.
 */
import type { PeriodKey, VatPeriod } from '../domain/finance.js';
import type {
  AccountantDocKind,
  AccountantFileProblem,
  AccountantFileRole,
  AccountantIdentifiers,
  AccountantPeriod,
  AccountantReadSource,
  AccountantTopic,
} from '../domain/finance-accountant.js';
import { passesElevenCheck } from './accountant-taxonomy.js';
import { fiscalYearOf, periodKind, periodRange, vatPeriodOf } from './periods.js';

// ---------------------------------------------------------------------------------------------------------------
// Kinds
// ---------------------------------------------------------------------------------------------------------------

const TOPIC_OF: Partial<Record<AccountantDocKind, AccountantTopic>> = {
  vat_return: 'vat',
  vat_correction: 'vat',
  icp_return: 'icp',
  corporate_tax_return: 'corporate_tax',
  corporate_tax_other: 'corporate_tax',
  dividend_tax_return: 'dividend_tax',
  income_tax_return: 'income_tax',
  annual_accounts: 'annual_accounts',
  annual_accounts_public: 'annual_accounts',
  accountant_report: 'annual_accounts',
  minutes: 'minutes',
};

/**
 * The topic a kind of document always has, or null for a kind that comes with any filing (an approval, a receipt, a
 * letter): such a file keeps the topic it was read with.
 */
export function accountantTopicOf(kind: AccountantDocKind): AccountantTopic | null {
  return TOPIC_OF[kind] ?? null;
}

/** The part a kind of document plays in its filing when nothing else says. */
export function accountantRoleOf(kind: AccountantDocKind): AccountantFileRole {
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

/** The kinds that are a filing of their own: their versions replace each other, one of them is the current one. */
const FILINGS: ReadonlySet<AccountantDocKind> = new Set([
  'vat_return',
  'vat_correction',
  'icp_return',
  'corporate_tax_return',
  'corporate_tax_other',
  'dividend_tax_return',
  'income_tax_return',
  'annual_accounts',
  'annual_accounts_public',
  'minutes',
]);

/** Whether a file is a version of a filing (as opposed to a copy, an approval or a receipt around one). */
export function accountantIsFiling(file: { kind: AccountantDocKind; role: AccountantFileRole }): boolean {
  return file.role === 'main' && FILINGS.has(file.kind);
}

/**
 * Whether a file is a print of a filing (a PDF or page the rules read as a copy of a return or of accounts). It stands
 * in for the filing where the filing is known only from its prints, or where the owner made it the current version.
 */
export function accountantIsPrint(file: { kind: AccountantDocKind; role: AccountantFileRole }): boolean {
  return file.role === 'copy' && FILINGS.has(file.kind);
}

/**
 * The filing a group is about, by topic, best first: the group's main file is the current version of the first found.
 * A VAT correction without its return is a filing all the same.
 */
const PRIMARY: Readonly<Record<AccountantTopic, readonly AccountantDocKind[]>> = {
  vat: ['vat_return', 'vat_correction'],
  icp: ['icp_return'],
  corporate_tax: ['corporate_tax_return'],
  dividend_tax: ['dividend_tax_return'],
  income_tax: ['income_tax_return'],
  annual_accounts: ['annual_accounts', 'annual_accounts_public'],
  minutes: ['minutes'],
  other: [],
};

/**
 * Topics whose filing comes in more than one form, each a kind of its own: the full annual accounts and the version
 * published at the trade register are the same accounts. A VAT correction is another filing than its return.
 */
const ONE_FILING_IN_FORMS: ReadonlySet<AccountantTopic> = new Set(['annual_accounts']);

/** Whether a kind is personal: a person's own income tax, never read for a business or with AI. */
export function accountantKindIsPrivate(kind: AccountantDocKind): boolean {
  return kind === 'income_tax_return';
}

/**
 * Whether a file is a person's own by what it is: a person's income tax return, or any other paper of a person's
 * income tax (an approval, a receipt, an assessment, a mail about it). Never read for a business or with AI, and it
 * goes only in an eenmanszaak.
 */
export function accountantIsPersonal(file: { kind: AccountantDocKind; topic: AccountantTopic }): boolean {
  return accountantKindIsPrivate(file.kind) || file.topic === 'income_tax';
}

/** Kinds that go with any filing and stay with the one they were read with: an approval, a receipt, an assessment. */
const FILING_PAPERS: ReadonlySet<AccountantDocKind> = new Set([
  'client_approval',
  'submission_receipt',
  'tax_assessment',
  'audit_log',
]);

/**
 * The topic a file has once the owner says it is `kind`: the kind's own, else the filing it was read with. A letter
 * or other loose paper taken for a person's income tax by its words alone isn't about it once the owner says what it
 * is, unless a citizen service number in it names the person; a paper of that income tax (an approval, an
 * assessment) stays with it, and so stays a person's own.
 */
export function accountantDescribedTopic(
  file: { topic: AccountantTopic; privatePerson: boolean },
  kind: AccountantDocKind,
): AccountantTopic {
  const own = accountantTopicOf(kind);
  if (own) return own;
  if (file.topic === 'income_tax' && !file.privatePerson && !FILING_PAPERS.has(kind)) return 'other';
  return file.topic;
}

// ---------------------------------------------------------------------------------------------------------------
// Periods
// ---------------------------------------------------------------------------------------------------------------

/**
 * The business's own VAT period a period is (`2026-Q3`), or null when it isn't one: it must start and end where a
 * period of the cadence the business had then starts and ends. Such a file waits for the owner (`ambiguous_period`)
 * instead of being compared with a period it doesn't fit.
 */
export function accountantVatPeriodKey(
  period: AccountantPeriod,
  cadenceOn: (day: string) => VatPeriod,
): PeriodKey | null {
  if (period.from > period.to) return null;
  const kind = cadenceOn(period.to);
  if (cadenceOn(period.from) !== kind) return null;
  const key = vatPeriodOf(period.from, kind);
  if (periodKind(key) !== kind) return null;
  const range = periodRange(key);
  return range.from === period.from && range.to === period.to ? key : null;
}

/**
 * The fiscal year a file is about: the business's fiscal year its period starts in, else the year the file names. A
 * reader names the calendar year its period starts in, which for a fiscal year starting in April puts February in the
 * wrong year.
 */
export function accountantFiscalYear(
  file: { fiscalYear: number | null; period: AccountantPeriod | null },
  fiscalYearStartMonth: number,
): number | null {
  if (file.period) return fiscalYearOf(file.period.from, fiscalYearStartMonth);
  return file.fiscalYear;
}

// ---------------------------------------------------------------------------------------------------------------
// Group keys
// ---------------------------------------------------------------------------------------------------------------

/** What a group key is made of. */
export interface AccountantGroupFacts {
  topic: AccountantTopic;
  period: AccountantPeriod | null;
  /** The business's own VAT period (only for VAT). */
  periodKey: PeriodKey | null;
  fiscalYear: number | null;
  /** What it is: a VAT correction may cover several of the business's periods. */
  kind?: AccountantDocKind;
}

/**
 * The filing a file belongs to within its business (`vat:2026-Q3`, `annual_accounts:2025`, `dividend_tax:2026-05-01`),
 * or null when nothing places it yet: a VAT file whose period isn't one of the business's own, a file without a
 * period or a year. A correction of one period shares its return's key, so it sits beside the return it corrects; one
 * over several periods has a key of its own.
 */
export function accountantGroupKey(file: AccountantGroupFacts): string | null {
  const year = file.fiscalYear;
  switch (file.topic) {
    case 'vat':
      if (file.periodKey) return `vat:${file.periodKey}`;
      // A correction over several periods (a whole year, say) is a filing of its own, compared with no one period.
      return file.kind === 'vat_correction' && file.period
        ? `vat:${file.period.from}..${file.period.to}`
        : null;
    case 'icp':
      return file.period ? `icp:${file.period.from}` : null;
    case 'dividend_tax':
      return file.period ? `dividend_tax:${file.period.from}` : year !== null ? `dividend_tax:${year}` : null;
    case 'minutes':
      return file.period ? `minutes:${file.period.from}` : year !== null ? `minutes:${year}` : null;
    case 'corporate_tax':
    case 'income_tax':
    case 'annual_accounts':
    case 'other':
      return year !== null ? `${file.topic}:${year}` : null;
  }
}

/**
 * What a ZIP's review shows files together by, before any business is chosen: the topic with the period as written
 * (no business's cadence is known yet), else the year.
 */
export function accountantReviewKey(file: {
  topic: AccountantTopic;
  period: AccountantPeriod | null;
  fiscalYear: number | null;
}): string | null {
  if (file.period) return `${file.topic}:${file.period.from}_${file.period.to}`;
  return file.fiscalYear !== null ? `${file.topic}:${file.fiscalYear}` : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Which business
// ---------------------------------------------------------------------------------------------------------------

/** A business as its numbers name it. */
export interface AccountantBusiness {
  id: string;
  /** Its VAT ids, now and before, and its VAT tax number, as stored (any spacing). */
  vatIds: readonly (string | null)[];
  /** Its trade-register number. */
  kvk: string | null;
  /** Its legal name, short name, trade names and former names. */
  names: readonly string[];
  /** A sole trader: its VAT tax number holds the owner's citizen service number, never an RSIN to match on. */
  soleTrader?: boolean;
}

export type AccountantMatchedBy = 'vat' | 'rsin' | 'kvk' | 'name';

export interface AccountantMatch {
  administrationId: string;
  by: AccountantMatchedBy;
}

/** A VAT id as one string to compare: no spaces or dots, upper case, a bare Dutch VAT number with its `NL`. */
export function accountantVatKey(value: string): string {
  const id = value.replace(/[^0-9A-Za-z]/g, '').toUpperCase();
  return /^\d{9}B\d{2}$/.test(id) ? `NL${id}` : id;
}

/** A Dutch VAT number's nine digits are the entity's RSIN (or a person's number): the part that names the entity. */
function rsinOf(vatKey: string): string | null {
  const m = /^NL(\d{9})B\d{2}$/.exec(vatKey);
  return m?.[1] && passesElevenCheck(m[1]) ? m[1] : null;
}

const nameKey = (name: string): string =>
  name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

interface BusinessKeys {
  vat: Set<string>;
  rsin: Set<string>;
  kvk: Set<string>;
  names: Set<string>;
}

function keysOf(business: AccountantBusiness): BusinessKeys {
  const vat = new Set(
    business.vatIds.flatMap((v) => (v ? [accountantVatKey(v)] : [])).filter((v) => v.length > 0),
  );
  const rsin = new Set(business.soleTrader ? [] : [...vat].flatMap((v) => rsinOf(v) ?? []));
  const kvk = new Set(business.kvk && /^\d{8}$/.test(business.kvk.trim()) ? [business.kvk.trim()] : []);
  const names = new Set(business.names.map(nameKey).filter((n) => n.length > 2));
  return { vat, rsin, kvk, names };
}

/**
 * The businesses a file's numbers name, each with the strongest number that names it: a VAT number, then an RSIN,
 * then a trade-register number. Names are not counted here.
 */
export function accountantBusinessesNamed(
  ids: AccountantIdentifiers,
  businesses: readonly AccountantBusiness[],
): Map<string, Exclude<AccountantMatchedBy, 'name'>> {
  const vats = ids.vatNumbers.map(accountantVatKey);
  const out = new Map<string, Exclude<AccountantMatchedBy, 'name'>>();
  for (const business of businesses) {
    const keys = keysOf(business);
    if (vats.some((v) => keys.vat.has(v))) out.set(business.id, 'vat');
    else if (ids.rsins.some((r) => keys.rsin.has(r))) out.set(business.id, 'rsin');
    else if (ids.kvks.some((k) => keys.kvk.has(k))) out.set(business.id, 'kvk');
  }
  return out;
}

/**
 * The one business a file names: by its numbers when they name exactly one, else by its legal name when nothing names
 * any and exactly one business has that name. Null for none, or for numbers that name more than one.
 */
export function accountantBusinessOf(
  ids: AccountantIdentifiers,
  businesses: readonly AccountantBusiness[],
): AccountantMatch | null {
  const named = accountantBusinessesNamed(ids, businesses);
  if (named.size === 1) {
    const [[administrationId, by]] = [...named] as [[string, Exclude<AccountantMatchedBy, 'name'>]];
    return { administrationId, by };
  }
  if (named.size > 1) return null;
  const names = new Set(ids.names.map(nameKey).filter((n) => n.length > 2));
  if (names.size === 0) return null;
  const byName = businesses.filter((b) => [...keysOf(b).names].some((n) => names.has(n)));
  return byName.length === 1 && byName[0] ? { administrationId: byName[0].id, by: 'name' } : null;
}

/**
 * Whether a file's numbers say it isn't this business's: it names a number of a kind the business has, and none of
 * them is the business's. A file without numbers, or with numbers of a kind the business has none of, doesn't. A
 * trade-register number of another doesn't either when a VAT number or RSIN of this business alone is in the file:
 * an accountant's letterhead carries the firm's own. A VAT number of a fiscal unity, which the other `businesses`
 * share, doesn't say whose the file is, so there the trade-register number still decides. Another business on the
 * box named by any number is the caller's to find (`accountantPlacement`).
 */
export function accountantContradicts(
  ids: AccountantIdentifiers,
  business: AccountantBusiness,
  businesses: readonly AccountantBusiness[],
): boolean {
  const keys = keysOf(business);
  const vats = ids.vatNumbers.map(accountantVatKey);
  if (vats.length > 0 && keys.vat.size > 0 && !vats.some((v) => keys.vat.has(v))) return true;
  if (ids.rsins.length > 0 && keys.rsin.size > 0 && !ids.rsins.some((r) => keys.rsin.has(r))) return true;
  const others = businesses.filter((b) => b.id !== business.id).map(keysOf);
  const alone =
    vats.some((v) => keys.vat.has(v) && !others.some((o) => o.vat.has(v))) ||
    ids.rsins.some((r) => keys.rsin.has(r) && !others.some((o) => o.rsin.has(r)));
  if (alone) return false;
  return ids.kvks.length > 0 && keys.kvk.size > 0 && !ids.kvks.some((k) => keys.kvk.has(k));
}

/** The numbers of a file that name a business, each as `<kind>:<number>`. */
function numbersNaming(ids: AccountantIdentifiers, business: AccountantBusiness): Set<string> {
  const keys = keysOf(business);
  const out = new Set<string>();
  for (const v of ids.vatNumbers.map(accountantVatKey)) if (keys.vat.has(v)) out.add(`vat:${v}`);
  for (const r of ids.rsins) if (keys.rsin.has(r)) out.add(`rsin:${r}`);
  for (const k of ids.kvks) if (keys.kvk.has(k)) out.add(`kvk:${k}`);
  return out;
}

/**
 * Where a file goes when the owner chose `chosen` for it (a folder's business, the business they uploaded it in), or
 * chose none: into the chosen business unless its numbers say otherwise. A file whose numbers name another business on
 * the box is held for the owner (`other_business`), also when they name the chosen one too by another number (a file
 * mixing two businesses' numbers; a VAT number two businesses of a fiscal unity share counts for both); one whose
 * numbers contradict the chosen business is held too (`unknown_business`). Without a choice, the one business its
 * numbers name, else held.
 */
export function accountantPlacement(
  ids: AccountantIdentifiers,
  chosen: string | null,
  businesses: readonly AccountantBusiness[],
): { administrationId: string | null; problem: 'other_business' | 'unknown_business' | null } {
  const named = accountantBusinessesNamed(ids, businesses);
  if (chosen) {
    if (named.has(chosen)) {
      const business = businesses.find((b) => b.id === chosen);
      const mine = business ? numbersNaming(ids, business) : new Set<string>();
      const elsewhere = businesses.some(
        (b) => b.id !== chosen && [...numbersNaming(ids, b)].some((n) => !mine.has(n)),
      );
      if (elsewhere) return { administrationId: null, problem: 'other_business' };
      if (business && accountantContradicts(ids, business, businesses))
        return { administrationId: null, problem: 'unknown_business' };
      return { administrationId: chosen, problem: null };
    }
    if (named.size > 0) return { administrationId: null, problem: 'other_business' };
    const business = businesses.find((b) => b.id === chosen);
    if (business && accountantContradicts(ids, business, businesses))
      return { administrationId: null, problem: 'unknown_business' };
    return { administrationId: chosen, problem: null };
  }
  if (named.size === 1) return { administrationId: [...named.keys()][0] as string, problem: null };
  if (named.size > 1) return { administrationId: null, problem: 'other_business' };
  return { administrationId: null, problem: 'unknown_business' };
}

/**
 * The business a ZIP's folder seems to be, from what its files name: the business named by the most files (a tie
 * suggests none), by the strongest number any of them names it with. Names count only when no file names a business by
 * its numbers.
 */
export function accountantFolderBusiness(
  files: readonly AccountantIdentifiers[],
  businesses: readonly AccountantBusiness[],
): AccountantMatch | null {
  const votes = new Map<string, { count: number; by: AccountantMatchedBy }>();
  const strength: Record<AccountantMatchedBy, number> = { vat: 0, rsin: 1, kvk: 2, name: 3 };
  let anyNumbers = false;
  for (const ids of files) {
    const named = accountantBusinessesNamed(ids, businesses);
    if (named.size > 0) anyNumbers = true;
    for (const [id, by] of named) {
      const had = votes.get(id);
      votes.set(id, {
        count: (had?.count ?? 0) + 1,
        by: had && strength[had.by] < strength[by] ? had.by : by,
      });
    }
  }
  if (!anyNumbers) {
    for (const ids of files) {
      const match = accountantBusinessOf({ ...ids, vatNumbers: [], rsins: [], kvks: [] }, businesses);
      if (!match) continue;
      const had = votes.get(match.administrationId);
      votes.set(match.administrationId, { count: (had?.count ?? 0) + 1, by: 'name' });
    }
  }
  const ranked = [...votes].sort((a, b) => b[1].count - a[1].count);
  const [first, second] = ranked;
  if (!first || (second && second[1].count === first[1].count)) return null;
  return { administrationId: first[0], by: first[1].by };
}

// ---------------------------------------------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------------------------------------------

/** What decides which version of a filing is newer. */
export interface AccountantVersionFacts {
  id: string;
  kind: AccountantDocKind;
  /** Where what Finance knows of it came from: a filing's own format goes before a print read by rules or AI. */
  readSource?: AccountantReadSource | null | undefined;
  reference: string | null;
  /** When the file says it was made or answered, as it writes it. */
  stampedAt: string | null;
  addedAt: string;
  /** When the owner said this version is the current one. */
  madeCurrentAt?: string | null | undefined;
}

const ZONED_STAMP =
  /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:[.,]\d+)?)?\s*(Z|[+-]\d{2}:?\d{2})$/i;

/**
 * A stamp as digits from its year on (`2026-10-15T10:30:00Z` and `20261015103000` compare alike), or null. One that
 * names its time zone is taken in UTC first: `10:30+02:00` was before `09:00Z`.
 */
export function accountantStampKey(stamp: string | null): string | null {
  if (!stamp) return null;
  const zoned = ZONED_STAMP.exec(stamp.trim());
  if (zoned) {
    const n = (i: number) => Number(zoned[i] ?? 0);
    const zone = (zoned[7] ?? 'Z').toUpperCase();
    const offset =
      zone === 'Z'
        ? 0
        : (zone.startsWith('-') ? -1 : 1) * (Number(zone.slice(1, 3)) * 60 + Number(zone.slice(-2)));
    const at = new Date(Date.UTC(n(1), n(2) - 1, n(3), n(4), n(5), n(6)) - offset * 60_000);
    const utc = Number.isNaN(at.getTime()) ? '' : at.toISOString().replace(/\D/g, '').slice(0, 14);
    if (/^(19|20)\d{2}/.test(utc)) return utc;
  }
  const digits = stamp.replace(/\D/g, '');
  return /^(19|20)\d{2}/.test(digits) ? digits.slice(0, 14).padEnd(14, '0') : null;
}

/** The sources that are the filing itself: its XBRL, its inline XBRL, the gateway's own answer. */
const FILED_SOURCES: ReadonlySet<AccountantReadSource> = new Set(['xbrl', 'ixbrl', 'digipoort']);

/**
 * Versions of one filing, the current one first: the one the owner made current (the latest such choice), else one in
 * the filing's own format before one read from a print (a PDF of the same return read by rules or AI is no newer
 * version of it), else the newest by the time the file says it was made, else the one added last.
 */
export function accountantNewestFirst<T extends AccountantVersionFacts>(files: readonly T[]): T[] {
  const cmp = (a: string | null, b: string | null) =>
    a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? 1 : -1;
  const filed = (f: T) => (f.readSource && FILED_SOURCES.has(f.readSource) ? 0 : 1);
  return [...files].sort(
    (a, b) =>
      cmp(a.madeCurrentAt ?? null, b.madeCurrentAt ?? null) ||
      filed(a) - filed(b) ||
      cmp(accountantStampKey(a.stampedAt), accountantStampKey(b.stampedAt)) ||
      cmp(a.addedAt, b.addedAt) ||
      cmp(a.id, b.id),
  );
}

/** The problems grouping sets on a file itself; the rest of a file's problems stay as they were. */
const GROUPING_PROBLEMS: ReadonlySet<string> = new Set(['ambiguous_period', 'superseded', 'same_filing']);

/** The most problems a file keeps (the contract's). */
const PROBLEMS_MAX = 20;

/**
 * A file's problems after grouping: what grouping says of it now in place of what it said before, within the problems a
 * file keeps. Grouping's own stay, as they say where the file stands; the last of the rest make room for them.
 */
export function accountantGroupedProblems(
  problems: readonly AccountantFileProblem[],
  grouping: readonly AccountantFileProblem[],
): AccountantFileProblem[] {
  const rest = problems.filter((p) => !GROUPING_PROBLEMS.has(p.code));
  return [...rest.slice(0, Math.max(0, PROBLEMS_MAX - grouping.length)), ...grouping];
}

/** What grouping says about one file of a group. */
export interface AccountantVersionOutcome {
  supersededBy: string | null;
  problem: 'superseded' | 'same_filing' | null;
}

/**
 * The versions in a group: per kind of filing, the current one and the others it replaces (`superseded`), or that are
 * the same filing by their reference (`same_filing`), kept beside it. A filing known only from its prints has them as
 * its versions; beside a version of its own a print stays a copy, unless the owner made it current. Files that aren't
 * a filing (approvals, receipts) are left as they are. The group's main file is the current version of its topic's
 * filing; of the annual accounts' two forms a filed one before a print of the other, unless the owner chose the print.
 */
export function accountantVersions<
  T extends AccountantVersionFacts & { role: AccountantFileRole; topic?: AccountantTopic },
>(
  topic: AccountantTopic,
  files: readonly T[],
): { mainFileId: string | null; outcomes: Map<string, AccountantVersionOutcome> } {
  const outcomes = new Map<string, AccountantVersionOutcome>();
  const byKind = new Map<AccountantDocKind, { own: T[]; prints: T[] }>();
  for (const f of files) {
    outcomes.set(f.id, { supersededBy: null, problem: null });
    const own = accountantIsFiling(f);
    if (!own && !accountantIsPrint(f)) continue;
    let list = byKind.get(f.kind);
    if (!list) {
      list = { own: [], prints: [] };
      byKind.set(f.kind, list);
    }
    (own ? list.own : list.prints).push(f);
  }
  const current = new Map<AccountantDocKind, string>();
  for (const [kind, { own, prints }] of byKind) {
    // A PDF of a return the rules read is no newer version of the filed return beside it; without one it is the return.
    const versions = own.length > 0 ? [...own, ...prints.filter((f) => f.madeCurrentAt)] : prints;
    const [newest, ...older] = accountantNewestFirst(versions);
    if (!newest) continue;
    current.set(kind, newest.id);
    for (const f of older)
      outcomes.set(f.id, {
        supersededBy: newest.id,
        problem: f.reference && f.reference === newest.reference ? 'same_filing' : 'superseded',
      });
  }
  const byId = new Map(files.map((f) => [f.id, f]));
  const currents = PRIMARY[topic].flatMap((k) => {
    const f = byId.get(current.get(k) ?? '');
    return f ? [f] : [];
  });
  if (ONE_FILING_IN_FORMS.has(topic)) {
    // Of one filing's forms a filed one leads, else one of its own, before a print of another form: a PDF of the
    // full accounts doesn't lead the published accounts' filed XBRL. The owner's choice picks among one form's
    // versions, so across forms it only breaks a tie.
    const rank = (f: T) =>
      f.readSource && FILED_SOURCES.has(f.readSource) ? 1 : accountantIsFiling(f) ? 2 : 3;
    currents.sort(
      (a, b) => rank(a) - rank(b) || (b.madeCurrentAt ?? '').localeCompare(a.madeCurrentAt ?? ''),
    );
  }
  return { mainFileId: currents[0]?.id ?? null, outcomes };
}
