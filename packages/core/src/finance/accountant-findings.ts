/**
 * What Finance finds comparing the accountant's documents of one business with its own books (docs/architecture/
 * finance.md, “The accountant's documents”): per filing, the books' figures beside the accountant's, and what the owner
 * may do about a difference. Pure: the server reads the books and the facts and hands them here.
 *
 * Nothing here changes anything. A finding offers at most one press (`suggestion`), which the owner makes; a finding the
 * owner put away stays away until what it shows changes (`accountantMarked`, by its `digest`).
 *
 * A difference is the books' figure minus the accountant's, as everywhere Finance compares with the accountant.
 *
 * Amounts are in minor units. Where the accountant's figure is in whole euros (as a return and most accounts are), the
 * books' figure is compared in whole euros too: the VAT return as the books' own return rounds it, the accounts' totals
 * to the nearest euro, with a euro's room for the rounding of their parts.
 */
import { sha256Hex } from '../audit/crypto.js';
import type { FinanceDate, PeriodKey, VatRubric } from '../domain/finance.js';
import type {
  AccountantDocKind,
  AccountantFactValue,
  AccountantFileRole,
  AccountantFindingKind,
  AccountantFindingRow,
  AccountantPeriod,
  AccountantReadSource,
  AccountantSuggestionAction,
  AccountantTopic,
  FinanceAccountantFinding,
} from '../domain/finance-accountant.js';
import { accountantNewestFirst, accountantStampKey, accountantVatKey } from './accountant-groups.js';
import { passesElevenCheck, VAT_RETURN_CONCEPTS } from './accountant-taxonomy.js';
import { normalizeIban } from './fields.js';
import { addMinor, currencyExponent, sumMinor } from './money.js';
import {
  addDays,
  addMonths,
  daysInMonth,
  fiscalYearOf,
  fiscalYearRange,
  isCalendarDate,
  monthOf,
  periodRange,
} from './periods.js';
import { DUTCH_DIVIDEND_TAX_IBANS, readDividendTaxMonth } from './sure-answers.js';
import { rubricColumns } from './vat-nl.js';

/** The VAT return's boxes in their order. */
const RUBRICS: readonly VatRubric[] = [
  '1a',
  '1b',
  '1c',
  '1d',
  '1e',
  '2a',
  '3a',
  '3b',
  '3c',
  '4a',
  '4b',
  '5a',
  '5b',
  '5c',
  '5d',
  '5e',
  '5f',
  '5g',
];

/** One file of a group as the comparisons read it. */
export interface AccountantFindingFile {
  id: string;
  kind: AccountantDocKind;
  role: AccountantFileRole;
  /** Where what Finance knows of it came from (a filing's own format, the gateway, rules, AI, the owner). */
  readSource?: AccountantReadSource | null | undefined;
  supersededBy: string | null;
  reference: string | null;
  stampedAt: string | null;
  addedAt: string;
  /** Its facts by key (the first of a key when a file gives it twice). */
  facts: ReadonlyMap<string, AccountantFactValue>;
}

/** One group (one filing) of the business. */
export interface AccountantFindingGroup {
  id: string;
  groupKey: string;
  topic: AccountantTopic;
  period: AccountantPeriod | null;
  periodKey: PeriodKey | null;
  fiscalYear: number | null;
  mainFileId: string | null;
  files: readonly AccountantFindingFile[];
}

/**
 * A file's amount in the books' currency. A figure in another currency (an XBRL unit, what AI read) is left out: it is
 * never compared with the books, shown as theirs or written into them.
 */
const amountOf = (file: AccountantFindingFile | undefined, key: string, currency: string): number | null => {
  const v = file?.facts.get(key);
  return v?.type === 'amount' && v.currency.toUpperCase() === currency.toUpperCase() ? v.amount : null;
};
const dayOf = (file: AccountantFindingFile | undefined, key: string): string | null => {
  const v = file?.facts.get(key);
  if (v?.type === 'date') return v.date;
  if (v?.type === 'text' && /^\d{4}-\d{2}-\d{2}/.test(v.text)) return v.text.slice(0, 10);
  return null;
};
const textOf = (file: AccountantFindingFile | undefined, key: string): string | null => {
  const v = file?.facts.get(key);
  return v?.type === 'text' ? v.text : null;
};

/** The books' figure minus the accountant's. */
const diff = (ours: number | null, theirs: number | null): number | null =>
  ours === null || theirs === null ? null : ours - theirs;

/**
 * The current version of a kind of filing in a group, as grouping chose it (`accountantVersions`): the one its other
 * versions give way to, else its one version, else its print where the filing is known only from a print.
 */
function currentOf(
  group: AccountantFindingGroup,
  kind: AccountantDocKind,
): AccountantFindingFile | undefined {
  const versions = group.files.filter((f) => f.kind === kind && (f.role === 'main' || f.role === 'copy'));
  const replacedBy = versions.find((f) => f.supersededBy !== null)?.supersededBy;
  const chosen = replacedBy ? versions.find((f) => f.id === replacedBy) : undefined;
  if (chosen) return chosen;
  const live = versions.filter((f) => f.supersededBy === null);
  return live.find((f) => f.role === 'main') ?? live.find((f) => f.role === 'copy');
}

interface Base {
  administrationId: string;
  group: AccountantFindingGroup;
  currency: string;
}

/**
 * A finding's fingerprint: what it shows (its figures, every row, its period) and the days its press stands on, so a
 * press or a dismissal holds only for exactly what the owner saw.
 */
export function accountantFindingDigest(
  finding: Pick<
    FinanceAccountantFinding,
    'kind' | 'ours' | 'theirs' | 'rows' | 'period' | 'periodKey' | 'fiscalYear' | 'suggestion'
  >,
  days: readonly (string | null)[] = [],
): string {
  const shown = [
    finding.kind,
    finding.ours,
    finding.theirs,
    finding.rows.map((r) => [r.key, r.ours, r.theirs]),
    finding.period ? [finding.period.from, finding.period.to] : null,
    finding.periodKey,
    finding.fiscalYear,
    finding.suggestion,
    days,
  ];
  return sha256Hex(JSON.stringify(shown)).slice(0, 16);
}

function finding(
  base: Base,
  kind: AccountantFindingKind,
  key: string,
  main: { ours: number | null; theirs: number | null },
  rows: AccountantFindingRow[],
  fileIds: readonly string[],
  suggestion: AccountantSuggestionAction | null,
  /** The days the finding or its press stands on (a receipt's, a dividend's). */
  days: readonly (string | null)[] = [],
  /** The bank lines the finding stands on when comparing with the bank (omitted when empty). */
  bankLineIds: readonly string[] = [],
): FinanceAccountantFinding {
  const { group } = base;
  const lines = [...new Set(bankLineIds)].slice(0, 20);
  const made = {
    key: `${kind}:${key}`.slice(0, 60),
    administrationId: base.administrationId,
    kind,
    topic: group.topic,
    period: group.period,
    periodKey: group.periodKey,
    fiscalYear: group.fiscalYear,
    ours: main.ours,
    theirs: main.theirs,
    difference: diff(main.ours, main.theirs),
    currency: base.currency,
    rows: rows.slice(0, 60),
    fileIds: [...new Set(fileIds)].slice(0, 20),
    ...(lines.length > 0 ? { bankLineIds: lines } : {}),
    groupId: group.id,
    suggestion,
    state: 'open' as const,
  };
  return { ...made, digest: accountantFindingDigest(made, days) };
}

// ---------------------------------------------------------------------------------------------------------------
// VAT
// ---------------------------------------------------------------------------------------------------------------

/** The books' side of one VAT period. */
export interface AccountantVatBooks {
  /** The books' own return for the period (`VatRubricRow`s). */
  rubrics: readonly {
    rubric: VatRubric;
    base: number | null;
    vat: number | null;
    baseWhole: number | null;
    vatWhole: number | null;
  }[];
  /** The accountant's figures Reports compares with for the period (`finance_reference_vat`). */
  reference: readonly { rubric: VatRubric; base: number | null; vat: number | null }[];
  /** Whether the period is marked filed in Finance. */
  filed: boolean;
  currency: string;
}

/** The accountant's VAT boxes of a period: its return's, with what its current correction changed. */
export interface AccountantVatBoxes {
  boxes: Map<VatRubric, { base: number | null; vat: number | null }>;
  /** The total to pay (negative: to claim back): the correction's new total when there is one. */
  fiveG: number | null;
  correction: AccountantFindingFile | undefined;
  main: AccountantFindingFile | undefined;
  /** The filing gives VAT figures, all in another currency than `currency`: it says nothing of the books' boxes. */
  foreign: boolean;
}

/**
 * The accountant's VAT figures of a group in `currency`: its current return's boxes, and over them the boxes its current
 * correction gives (a correction gives a box's corrected figure, the whole period's), with the correction's new total
 * as 5g.
 */
export function accountantVatBoxes(group: AccountantFindingGroup, currency: string): AccountantVatBoxes {
  const main = currentOf(group, 'vat_return');
  const correction = currentOf(group, 'vat_correction');
  const boxes = new Map<VatRubric, { base: number | null; vat: number | null }>();
  for (const file of [main, correction]) {
    if (!file) continue;
    for (const rubric of RUBRICS) {
      const base = amountOf(file, `vat.${rubric}.base`, currency);
      const vat = amountOf(file, `vat.${rubric}.vat`, currency);
      if (base === null && vat === null) continue;
      const had = boxes.get(rubric);
      boxes.set(rubric, { base: base ?? had?.base ?? null, vat: vat ?? had?.vat ?? null });
    }
  }
  const corrected = correction ? amountOf(correction, 'vatcorr.total_new', currency) : null;
  const fiveG = corrected ?? boxes.get('5g')?.vat ?? null;
  if (fiveG !== null) boxes.set('5g', { base: null, vat: fiveG });
  // A nil return gives no figures at all; one whose figures are all in another currency gives none in the books'.
  const amounts = [main, correction].flatMap((f) =>
    f ? [...f.facts].filter(([key, v]) => /^vat(corr)?\./.test(key) && v.type === 'amount') : [],
  );
  const foreign =
    amounts.length > 0 &&
    amounts.every(([, v]) => v.type === 'amount' && v.currency.toUpperCase() !== currency.toUpperCase());
  return { boxes, fiveG, correction, main, foreign };
}

/** The books' figure of a box column as the accountant's is written: in cents when theirs has cents, else whole euros. */
function booksFigure(
  row: AccountantVatBooks['rubrics'][number] | undefined,
  column: 'base' | 'vat',
  theirs: number | null,
): number {
  const cents = column === 'vat' ? row?.vat : row?.base;
  const whole = column === 'vat' ? row?.vatWhole : row?.baseWhole;
  return theirs !== null && theirs % 100 !== 0 ? (cents ?? 0) : (whole ?? 0) * 100;
}

/** A group's receipts with the gateway's answer each gives, its time (as `stampedAt`) and its day. */
function receiptsOf(group: AccountantFindingGroup) {
  type Status = 'accepted' | 'refused' | 'on_its_way';
  return group.files.flatMap((f) => {
    if (f.kind !== 'submission_receipt') return [];
    const said = textOf(f, 'submission.status');
    if (said !== 'accepted' && said !== 'refused' && said !== 'on_its_way') return [];
    const status: Status = said;
    const at = textOf(f, 'submission.at') ?? f.stampedAt;
    return [
      {
        file: { ...f, stampedAt: at },
        status,
        day: at && /^\d{4}-\d{2}-\d{2}/.test(at) ? at.slice(0, 10) : null,
      },
    ];
  });
}

/**
 * A refusal the gateway gave after every acceptance in a group, or null. With a correction in the group the return's
 * acceptance doesn't answer for the correction, whose own receipt may be the refused one.
 */
export function accountantRefusalAfterAcceptance(
  group: AccountantFindingGroup,
): { day: string | null; fileId: string } | null {
  const read = receiptsOf(group);
  const accepted = read.filter((r) => r.status === 'accepted');
  const times = accepted.flatMap((r) => accountantStampKey(r.file.stampedAt) ?? []);
  // Only the time an answer says makes it later: an answer without one, or at the same time, isn't. When an
  // acceptance has no time, no refusal is known to come after it.
  if (accepted.length === 0 || times.length < accepted.length) return null;
  const last = times.reduce((a, b) => (b > a ? b : a));
  const later = read.filter((r) => {
    const at = accountantStampKey(r.file.stampedAt);
    return r.status === 'refused' && at !== null && at > last;
  });
  const [latest] = accountantNewestFirst(later.map((r) => ({ ...r.file, readSource: null })));
  const found = later.find((r) => r.file.id === latest?.id);
  return found ? { day: found.day, fileId: found.file.id } : null;
}

/**
 * The latest answer of the filing gateway among a group's receipts, with its day and where it was read from (the
 * gateway's own message before a print of it).
 */
export function accountantReceipt(group: AccountantFindingGroup): {
  status: 'accepted' | 'refused' | 'on_its_way';
  day: string | null;
  fileId: string;
  readSource: AccountantReadSource | null;
} | null {
  const read = receiptsOf(group);
  const accepted = read.filter((r) => r.status === 'accepted');
  // An accepted filing ends it: a refusal before or after it doesn't undo that.
  const pool = accepted.length > 0 ? accepted : read;
  const [newest] = accountantNewestFirst(pool.map((r) => r.file));
  const found = pool.find((r) => r.file.id === newest?.id);
  return found
    ? {
        status: found.status,
        day: found.day,
        fileId: found.file.id,
        readSource: found.file.readSource ?? null,
      }
    : null;
}

/** The boxes a filed return has a concept for: only these are 0 when it leaves them out (5c–5f never are). */
const FILED_BOXES: ReadonlySet<string> = new Set(
  Object.values(VAT_RETURN_CONCEPTS).map((c) => `${c.rubric}.${c.column}`),
);

/** A box the return leaves out: 0 on a filed return that has a concept for it, otherwise unknown. */
function omitted(filed: boolean, rubric: VatRubric, column: 'base' | 'vat'): number | null {
  return filed && FILED_BOXES.has(`${rubric}.${column}`) ? 0 : null;
}

/**
 * What a VAT period's documents show against the books: the boxes that differ (`vat_differs`), the accountant's return
 * not yet the figures Reports compares with (`vat_reference_missing`, offering to make it so), an accepted filing not
 * marked filed (`vat_not_marked_filed`, offering to mark it), a correction (`vat_correction`), a refusal with nothing
 * accepted, or a correction's refusal after the return was accepted (`vat_rejected`), and a return without a receipt
 * or a receipt without its return. `books` is null when the
 * books can't hold a Dutch return (not in euros): then only what the documents show among themselves.
 */
export function accountantVatFindings(
  administrationId: string,
  group: AccountantFindingGroup,
  books: AccountantVatBooks | null,
): FinanceAccountantFinding[] {
  const base: Base = { administrationId, group, currency: books?.currency ?? 'EUR' };
  const out: FinanceAccountantFinding[] = [];
  const pk = group.periodKey ?? group.groupKey;
  const { boxes, fiveG, correction, main, foreign } = accountantVatBoxes(group, base.currency);
  const filings = [main, correction].flatMap((f) => (f ? [f.id] : []));
  const receipt = accountantReceipt(group);
  const evidence = group.files.filter((f) => f.kind === 'submission_receipt' || f.role === 'evidence');

  if (books && group.periodKey && (main || correction)) {
    const ourRow = new Map(books.rubrics.map((r) => [r.rubric, r]));
    const rows: AccountantFindingRow[] = [];
    let differs = false;
    // A filed return in its own format leaves out the boxes that are nil: there a box it lacks is 0, not unknown.
    const filed = main?.readSource === 'xbrl' || main?.readSource === 'ixbrl';
    for (const rubric of RUBRICS) {
      const columns = rubricColumns(rubric);
      for (const column of ['base', 'vat'] as const) {
        if (!columns[column]) continue;
        const theirs = boxes.get(rubric)?.[column] ?? omitted(filed, rubric, column);
        // A box a filed return has no concept for (5c–5f) can't be compared with it.
        if (filed && theirs === null) continue;
        const ours = booksFigure(ourRow.get(rubric), column, theirs);
        if (ours === 0 && (theirs === null || theirs === 0)) continue;
        if (theirs !== null && ours !== theirs) differs = true;
        rows.push({ key: `vat.${rubric}.${column}`, ours, theirs, difference: diff(ours, theirs) });
      }
    }
    const ours5g = booksFigure(ourRow.get('5g'), 'vat', fiveG);
    // A filed return whose figures are all in another currency would count every box as nil: it isn't compared.
    if (differs && !foreign)
      out.push(finding(base, 'vat_differs', pk, { ours: ours5g, theirs: fiveG }, rows, filings, null));

    // Reports compares with the figures kept for the period: the accountant's return should be those figures.
    const ref = new Map(books.reference.map((r) => [r.rubric, r]));
    const refRows: AccountantFindingRow[] = [];
    let same = true;
    for (const rubric of RUBRICS) {
      const columns = rubricColumns(rubric);
      for (const column of ['base', 'vat'] as const) {
        if (!columns[column]) continue;
        // A filed return leaves out its nil boxes, so there a missing box and an empty kept figure are both 0.
        const theirs = boxes.get(rubric)?.[column] ?? omitted(filed, rubric, column);
        const kept = ref.get(rubric)?.[column] ?? null;
        // On a filed return a box is unknown only when it has no concept for it (5c–5f): that box isn't compared.
        if (theirs === null && (kept === null || filed)) continue;
        if (filed && !theirs && !kept) continue;
        if (theirs !== kept) same = false;
        refRows.push({ key: `vat.${rubric}.${column}`, ours: kept, theirs, difference: diff(kept, theirs) });
      }
    }
    if (!same && boxes.size > 0)
      out.push(
        finding(
          base,
          'vat_reference_missing',
          pk,
          { ours: ref.get('5g')?.vat ?? null, theirs: fiveG },
          refRows,
          filings,
          'use_reference_vat',
        ),
      );
    if (receipt?.status === 'accepted' && !books.filed && main)
      out.push(
        finding(
          base,
          'vat_not_marked_filed',
          pk,
          { ours: ours5g, theirs: fiveG },
          [{ key: 'vat.5g.vat', ours: ours5g, theirs: fiveG, difference: diff(ours5g, fiveG) }],
          [...filings, receipt.fileId],
          // Marked filed only on the gateway's own answer, never on a status read from a print or by AI.
          receipt.day && receipt.readSource === 'digipoort' ? 'mark_vat_filed' : null,
          [receipt.day],
        ),
      );
  }
  if (correction) {
    const old = amountOf(correction, 'vatcorr.total_old', base.currency);
    const made = amountOf(correction, 'vatcorr.total_new', base.currency);
    // The correction's own change: its new total less its old one.
    const change =
      amountOf(correction, 'vatcorr.difference', base.currency) ??
      (old !== null && made !== null ? made - old : null);
    out.push(
      finding(
        base,
        'vat_correction',
        pk,
        { ours: null, theirs: made },
        [
          { key: 'vatcorr.total_old', ours: null, theirs: old, difference: null },
          { key: 'vatcorr.total_new', ours: null, theirs: made, difference: null },
          { key: 'vatcorr.difference', ours: null, theirs: change, difference: null },
        ],
        [correction.id],
        null,
      ),
    );
  }
  // A refused correction is refused even when the return it corrects was accepted.
  const refused =
    receipt?.status === 'refused' ? receipt : correction ? accountantRefusalAfterAcceptance(group) : null;
  if (refused)
    out.push(
      finding(base, 'vat_rejected', pk, { ours: null, theirs: null }, [], [refused.fileId], null, [
        refused.day,
      ]),
    );
  // A correction is a filing too: its receipt has its return.
  out.push(...receiptFindings(base, Boolean(main || correction), evidence));
  return out;
}

/** A filing without any receipt, or receipts and approvals whose filing isn't among the documents. */
function receiptFindings(
  base: Base,
  hasFiling: boolean,
  evidence: readonly AccountantFindingFile[],
): FinanceAccountantFinding[] {
  const { group } = base;
  const papers = group.files.filter((f) => f.role === 'approval' || f.role === 'evidence');
  if (hasFiling && evidence.length === 0 && group.mainFileId)
    return [
      finding(
        base,
        'return_without_receipt',
        group.groupKey,
        { ours: null, theirs: null },
        [],
        [group.mainFileId],
        null,
      ),
    ];
  if (!hasFiling && papers.length > 0)
    return [
      finding(
        base,
        'receipt_without_return',
        group.groupKey,
        { ours: null, theirs: null },
        [],
        papers.map((f) => f.id),
        null,
      ),
    ];
  return [];
}

// ---------------------------------------------------------------------------------------------------------------
// Annual accounts
// ---------------------------------------------------------------------------------------------------------------

/** The books' totals on a day: debit-positive sums turned into how the accounts write them (all positive). */
export interface AccountantBalanceTotals {
  assets: number;
  liabilities: number;
  /** Equity with the year's result in it. */
  equity: number;
  /** The year's result after tax; null for an opening (there is no year's result in it). */
  result: number | null;
}

export interface AccountantAnnualBooks {
  /** At the fiscal year's last day, when the books hold that day. */
  closing: AccountantBalanceTotals | null;
  /** The next year's opening balance, when the books start with one after this year. */
  opening: AccountantBalanceTotals | null;
  /**
   * Whether the business's minutes adopt this year's accounts: minutes are a filing of their own, grouped by the day
   * they were held, so the server finds them (`accountantMinutesAdopt`).
   */
  adoptedInMinutes?: boolean;
  /** Whether the year ended before the books start: its adoption was before Whombat's time, so it isn't asked for. */
  endedBeforeBooks?: boolean;
  currency: string;
}

/**
 * Whether two totals agree: a figure of theirs in whole units of the currency against ours to the nearest unit, with a
 * unit's room.
 */
function sameTotal(ours: number, theirs: number, currency: string): boolean {
  const unit = 10 ** currencyExponent(currency);
  if (theirs % unit !== 0) return ours === theirs;
  return Math.abs(Math.round(ours / unit) * unit - theirs) <= unit;
}

function totalsRows(
  main: AccountantFindingFile,
  totals: AccountantBalanceTotals,
  currency: string,
): { rows: AccountantFindingRow[]; differs: boolean } {
  const provisions = amountOf(main, 'annual.provisions', currency);
  const liabilities = amountOf(main, 'annual.liabilities', currency);
  const pairs: [string, number | null, number | null][] = [
    ['annual.assets', totals.assets, amountOf(main, 'annual.assets', currency)],
    ['annual.equity', totals.equity, amountOf(main, 'annual.equity', currency)],
    // The books' liabilities hold the provisions too.
    ['annual.liabilities', totals.liabilities, liabilities === null ? null : liabilities + (provisions ?? 0)],
    ['annual.result_after_tax', totals.result, amountOf(main, 'annual.result_after_tax', currency)],
  ];
  const rows: AccountantFindingRow[] = [];
  let differs = false;
  for (const [key, ours, theirs] of pairs) {
    if (ours === null || theirs === null) continue;
    if (!sameTotal(ours, theirs, currency)) differs = true;
    rows.push({ key, ours, theirs, difference: ours - theirs });
  }
  return { rows, differs };
}

/**
 * What a year's annual accounts show against the books: totals that differ at the year's end (`annual_differs`), an
 * opening of the next year that isn't what the accounts closed with (`opening_differs`), and accounts without the day
 * they were adopted (`annual_not_adopted`, not for a year that ended before the books start).
 */
export function accountantAnnualFindings(
  administrationId: string,
  group: AccountantFindingGroup,
  books: AccountantAnnualBooks,
): FinanceAccountantFinding[] {
  const base: Base = { administrationId, group, currency: books.currency };
  const main = group.files.find((f) => f.id === group.mainFileId);
  if (!main || group.fiscalYear === null) return [];
  const fy = String(group.fiscalYear);
  const out: FinanceAccountantFinding[] = [];
  const equity = (rows: AccountantFindingRow[]) =>
    rows.find((r) => r.key === 'annual.equity') ?? rows[0] ?? { ours: null, theirs: null };
  if (books.closing) {
    const { rows, differs } = totalsRows(main, books.closing, books.currency);
    if (differs) out.push(finding(base, 'annual_differs', fy, equity(rows), rows, [main.id], null));
  }
  if (books.opening) {
    const { rows, differs } = totalsRows(main, books.opening, books.currency);
    if (differs) out.push(finding(base, 'opening_differs', fy, equity(rows), rows, [main.id], null));
  }
  const adopted =
    books.adoptedInMinutes === true ||
    group.files.some((f) => dayOf(f, 'annual.adopted_on') !== null || f.kind === 'minutes');
  // The full accounts are what gets adopted, also when the published accounts' filed version leads the group.
  const full =
    main.kind === 'annual_accounts'
      ? main
      : group.files.find((f) => f.kind === 'annual_accounts' && f.supersededBy === null);
  if (full && !adopted && !books.endedBeforeBooks)
    out.push(finding(base, 'annual_not_adopted', fy, { ours: null, theirs: null }, [], [full.id], null));
  return out;
}

/** One of a business's minutes as `accountantMinutesAdopt` reads it. */
export interface AccountantMinutesFile {
  fiscalYear: number | null;
  facts: ReadonlyMap<string, AccountantFactValue>;
}

/**
 * Whether a business's minutes adopt the accounts of a fiscal year: minutes that say whose accounts they adopt
 * (`minutes.adopts_accounts_of` naming the year), else minutes about that fiscal year.
 */
export function accountantMinutesAdopt(
  minutes: readonly AccountantMinutesFile[],
  fiscalYear: number,
): boolean {
  const year = new RegExp(`(^|\\D)${fiscalYear}(\\D|$)`);
  return minutes.some((m) => {
    const of = m.facts.get('minutes.adopts_accounts_of');
    if (of?.type === 'text') return year.test(of.text);
    return m.fiscalYear === fiscalYear;
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Corporate tax and dividend
// ---------------------------------------------------------------------------------------------------------------

export interface AccountantCorporateBooks {
  /** The corporate tax recorded for that fiscal year (`finance_tax_assessments`, kind `vpb`), or null. */
  assessment: number | null;
  /** The books' result for the year, shown beside the taxable profit. */
  result: number | null;
  /** Whether the business can record a corporate tax bill (a BV). */
  canAssess: boolean;
  currency: string;
}

/** The tax a corporate tax return names, in `currency` (null when it names it in another). */
export function accountantCorporateTax(group: AccountantFindingGroup, currency: string): number | null {
  return amountOf(
    group.files.find((f) => f.id === group.mainFileId),
    'vpb.tax',
    currency,
  );
}

/**
 * A corporate tax return's tax against the tax bill recorded for the year: missing or another amount is
 * `corporate_tax_differs`, offering to record the return's tax as the bill for *Keep aside* (not for a refund).
 */
export function accountantCorporateTaxFindings(
  administrationId: string,
  group: AccountantFindingGroup,
  books: AccountantCorporateBooks,
): FinanceAccountantFinding[] {
  const main = group.files.find((f) => f.id === group.mainFileId);
  const theirs = accountantCorporateTax(group, books.currency);
  if (!main || theirs === null || group.fiscalYear === null || books.assessment === theirs) return [];
  // A year without tax (a loss) needs no tax bill recorded: nothing differs while none is.
  if (theirs === 0 && books.assessment === null) return [];
  const base: Base = { administrationId, group, currency: books.currency };
  const profit = amountOf(main, 'vpb.taxable_profit', books.currency);
  const rows: AccountantFindingRow[] = [
    { key: 'vpb.tax', ours: books.assessment, theirs, difference: diff(books.assessment, theirs) },
    ...(profit !== null || books.result !== null
      ? [
          {
            key: 'vpb.taxable_profit',
            ours: books.result,
            theirs: profit,
            difference: diff(books.result, profit),
          },
        ]
      : []),
  ];
  return [
    finding(
      base,
      'corporate_tax_differs',
      String(group.fiscalYear),
      { ours: books.assessment, theirs },
      rows,
      [main.id],
      books.canAssess && theirs >= 0 ? 'add_tax_assessment' : null,
    ),
  ];
}

/** A bank line as dividend-tax matching reads it (payments to or returned from the tax office's dividend tax accounts). */
export interface AccountantDividendBankLine {
  id: string;
  bookingDate: FinanceDate;
  /** Signed minor units: negative is money out, positive is money returned. */
  amount: number;
  currency: string;
  counterpartyIban: string | null;
  description: string;
  endToEndId?: string | null | undefined;
}

/** Net dividend tax payments recognised in the bank for one month, summed in the books' currency. */
export interface AccountantDividendMonthPayments {
  paid: number;
  lineIds: string[];
}

/**
 * Grace days after a dividend tax return's due day before raising `dividend_tax_unpaid` or an underpayment
 * `dividend_tax_paid_differs`: a due day on a weekend or Dutch holiday moves to the next working day, and a bank
 * transfer takes a day to settle.
 */
export const DIVIDEND_TAX_GRACE_DAYS = 5;

const DIVIDEND_TAX_IBAN_SET: ReadonlySet<string> = new Set(DUTCH_DIVIDEND_TAX_IBANS);
const DIVIDEND_RETURN_REF = /(?<![A-Z0-9])(\d{9})DIB(\d{8})(?![A-Z0-9])/gi;

/**
 * A business's known 9-digit RSINs derived from its Dutch VAT numbers, for checking dividend tax payment references.
 * A sole trader's VAT tax number holds the owner's citizen service number rather than an RSIN, and under a VAT fiscal
 * unity `vatId` may carry the unity's RSIN rather than the legal entity's own.
 */
export function dividendTaxBusinessRsins(business: {
  formKind: string | null;
  vatFiling?: string | null | undefined;
  vatId: string | null;
  vatTaxNumber?: string | null | undefined;
}): Set<string> {
  const out = new Set<string>();
  if (business.formKind === 'eenmanszaak') return out;
  const unity = business.vatFiling === 'unity';
  const unityKey = unity && business.vatId ? accountantVatKey(business.vatId) : null;
  const candidates = [unity ? null : business.vatId, business.vatTaxNumber ?? null];
  for (const raw of candidates) {
    if (!raw) continue;
    const key = accountantVatKey(raw);
    if (unityKey !== null && key === unityKey) continue;
    const m = /^NL(\d{9})B\d{2}$/.exec(key);
    if (m?.[1] && passesElevenCheck(m[1])) out.add(m[1]);
  }
  return out;
}

/**
 * The month and 9-digit RSINs carried by valid dividend tax return numbers in `text` on `day`. Delegates month
 * resolution to `readDividendTaxMonth` so payment matching stays aligned with quick answers.
 */
function readDividendTaxRef(text: string, day: FinanceDate): { month: PeriodKey; rsins: Set<string> } | null {
  const month = readDividendTaxMonth(text, day);
  if (!month) return null;
  const rsins = new Set<string>();
  for (const m of text.matchAll(DIVIDEND_RETURN_REF)) {
    const rsin = m[1] as string;
    const rest = m[2] as string;
    const digital = /^(\d{2})(0[1-9]|1[0-2])1\d{3}$/.exec(rest);
    const paper = /^(20\d{2})(0[1-9]|1[0-2])\d{2}$/.exec(rest);
    const reads = [digital ? `20${digital[1]}-${digital[2]}` : null, paper ? `${paper[1]}-${paper[2]}` : null]
      .filter((x): x is string => x !== null && `${x}-01` <= day)
      .filter((x) => x >= addMonths(monthOf(day), -60));
    if (new Set(reads).size === 1 && reads[0] === month) rsins.add(rsin);
  }
  return rsins.size > 0 ? { month, rsins } : null;
}

/**
 * Sums net dividend tax payments to the tax office's dividend tax accounts in `currency` by the month each line's
 * return number names (`readDividendTaxMonth`): outgoing lines add to `paid`, incoming lines (returned or bounced
 * payments from the same accounts naming the same month) subtract from `paid`. When `rsins` is non-empty, only lines
 * whose return number's 9-digit RSIN matches one of them count. Zero-amount lines, lines in another currency, lines
 * to other accounts, or lines whose words don't name a dividend month are ignored.
 */
export function dividendTaxPaymentsByMonth(
  lines: readonly AccountantDividendBankLine[],
  currency: string,
  rsins?: ReadonlySet<string> | readonly string[] | null,
): Map<PeriodKey, AccountantDividendMonthPayments> {
  const want = currency.toUpperCase();
  const allowedRsins = rsins
    ? new Set([...rsins].map((r) => r.trim()).filter((r) => /^\d{9}$/.test(r)))
    : null;
  const checkRsin = allowedRsins !== null && allowedRsins.size > 0;
  const byMonth = new Map<PeriodKey, AccountantDividendMonthPayments>();
  for (const line of lines) {
    if (line.amount === 0) continue;
    if (line.currency.toUpperCase() !== want) continue;
    const iban = normalizeIban(line.counterpartyIban);
    if (!iban || !DIVIDEND_TAX_IBAN_SET.has(iban)) continue;
    const text = [line.description, line.endToEndId ?? ''].join(' ');
    const ref = readDividendTaxRef(text, line.bookingDate);
    if (!ref) continue;
    if (checkRsin && ![...ref.rsins].every((r) => allowedRsins.has(r))) continue;
    const entry = byMonth.get(ref.month) ?? { paid: 0, lineIds: [] };
    entry.paid = addMinor(entry.paid, -line.amount);
    entry.lineIds.push(line.id);
    byMonth.set(ref.month, entry);
  }
  return byMonth;
}

/**
 * The day dividend tax falls due: one calendar month after the day the dividend was made available, clamped to the
 * next month's last day (e.g. 31 January → 28/29 February).
 */
export function dividendTaxDueDay(madeAvailableOn: FinanceDate): FinanceDate {
  const next = addMonths(monthOf(madeAvailableOn), 1);
  const year = Number(next.slice(0, 4));
  const month = Number(next.slice(5, 7));
  const day = Math.min(Number(madeAvailableOn.slice(8, 10)), daysInMonth(year, month));
  return `${next}-${String(day).padStart(2, '0')}`;
}

/**
 * The made-available day, month and payment due day of a dividend tax return group, or null when the return names
 * neither a made-available day nor a single month.
 */
export function accountantDividendTaxPeriod(
  group: AccountantFindingGroup,
): { day: FinanceDate; month: PeriodKey; dueDay: FinanceDate } | null {
  const main = group.files.find((f) => f.id === group.mainFileId);
  const made = dayOf(main, 'div.made_available_on');
  if (made && isCalendarDate(made)) {
    return { day: made, month: monthOf(made), dueDay: dividendTaxDueDay(made) };
  }
  const p = group.period;
  if (p && isCalendarDate(p.from) && isCalendarDate(p.to) && monthOf(p.from) === monthOf(p.to)) {
    return { day: p.from, month: monthOf(p.from), dueDay: dividendTaxDueDay(p.to) };
  }
  return null;
}

/** What the business's bank holds for one month of dividend tax returns. */
export interface AccountantDividendBankMonth {
  /** Net dividend tax paid in the bank for that month (whole cents, books' currency). */
  paid: number;
  /** The matching waiting bank lines to link in the Bank tab, in display order. */
  lineIds: readonly string[];
  /**
   * Whether the business's bank feed covers the payment window (earliest made-available day through the month's
   * latest due day plus grace): only then does net `paid <= 0` mean none was made (`dividend_tax_unpaid`).
   */
  covered: boolean;
}

export interface AccountantDividendBankOptions {
  currency: string;
  /** Today's calendar day (`YYYY-MM-DD`). */
  today: FinanceDate;
  /** The month the business's fiscal year starts in (1–12, default 1), for `fiscalYear` on each month's finding. */
  fiscalYearStartMonth?: number | undefined;
  /** Supplies what the bank shows for each taxable month and its payment window. */
  bankForMonth: (
    month: PeriodKey,
    window: { from: FinanceDate; dueDay: FinanceDate; graceUntil: FinanceDate },
  ) => AccountantDividendBankMonth;
}

export interface AccountantDividendBooks {
  /** The year-end checklist's dividend answers for the fiscal year the dividend was made available in. */
  answer: { dividend: boolean | null; date: string | null; amount: number | null } | null;
  /** Whether the checklist can take the answer (a BV whose checklist for that year is open). */
  canAnswer: boolean;
  currency: string;
}

/**
 * The dividend and dividend tax a dividend tax return names in `currency` (null when named in another currency),
 * with its made-available day.
 */
export function accountantDividend(
  group: AccountantFindingGroup,
  currency: string,
): {
  amount: number | null;
  tax: number | null;
  day: string | null;
} {
  const main = group.files.find((f) => f.id === group.mainFileId);
  return {
    amount: amountOf(main, 'div.dividend', currency),
    tax: amountOf(main, 'div.tax', currency),
    day: dayOf(main, 'div.made_available_on') ?? group.period?.from ?? null,
  };
}

/**
 * A dividend tax return against the year-end checklist (`dividend_answer_missing`, `dividend_differs`, each offering
 * to save the return's day and amount as the answer).
 */
export function accountantDividendFindings(
  administrationId: string,
  group: AccountantFindingGroup,
  books: AccountantDividendBooks,
): FinanceAccountantFinding[] {
  const main = group.files.find((f) => f.id === group.mainFileId);
  if (!main) return [];
  const { amount, day } = accountantDividend(group, books.currency);
  if (amount === null) return [];
  const base: Base = { administrationId, group, currency: books.currency };
  const key = day ?? String(group.fiscalYear ?? group.groupKey);
  const answer = books.answer;
  const suggestion = books.canAnswer && day ? 'save_dividend_answer' : null;
  const ours = answer?.dividend === true ? answer.amount : null;
  const rows: AccountantFindingRow[] = [
    { key: 'div.dividend', ours, theirs: amount, difference: diff(ours, amount) },
  ];
  if (answer?.dividend !== true || answer.amount === null) {
    return [
      finding(base, 'dividend_answer_missing', key, { ours, theirs: amount }, rows, [main.id], suggestion, [
        day,
      ]),
    ];
  }
  if (answer.amount !== amount || (day !== null && answer.date !== day)) {
    return [
      finding(base, 'dividend_differs', key, { ours, theirs: amount }, rows, [main.id], suggestion, [
        day,
        answer.date,
      ]),
    ];
  }
  return [];
}

/**
 * Compares a business's dividend tax return groups against dividend tax payments recognised in the bank, one finding
 * per made-available month (bank references identify the month, not an individual return):
 * - keyed by month (`dividend_tax_unpaid:YYYY-MM`, `dividend_tax_paid_differs:YYYY-MM`) with `period` set to that
 *   month's `{ from, to }` and `fileIds` carrying every taxable return in that month;
 * - exempt returns (`div.tax` = 0), returns without a made-available month, or tax in another currency expect none;
 * - `dividend_tax_unpaid` waits until `DIVIDEND_TAX_GRACE_DAYS` after the month's latest due day with bank coverage;
 * - `dividend_tax_paid_differs` raises at once on overpayment (`paid > expected`), and on underpayment
 *   (`0 < paid < expected`) only after the month's latest due day plus grace.
 */
export function accountantDividendBankFindings(
  administrationId: string,
  groups: readonly AccountantFindingGroup[],
  options: AccountantDividendBankOptions,
): FinanceAccountantFinding[] {
  interface MonthReturn {
    groupId: string;
    fileId: string;
    tax: number;
    day: FinanceDate;
    dueDay: FinanceDate;
  }
  const byMonth = new Map<PeriodKey, MonthReturn[]>();
  for (const group of groups) {
    const main = group.files.find((f) => f.id === group.mainFileId);
    if (!main) continue;
    const { tax } = accountantDividend(group, options.currency);
    if (tax === null || tax <= 0) continue;
    const win = accountantDividendTaxPeriod(group);
    if (!win) continue;
    let list = byMonth.get(win.month);
    if (!list) {
      list = [];
      byMonth.set(win.month, list);
    }
    list.push({ groupId: group.id, fileId: main.id, tax, day: win.day, dueDay: win.dueDay });
  }

  const out: FinanceAccountantFinding[] = [];
  const startMonth = options.fiscalYearStartMonth ?? 1;
  for (const month of [...byMonth.keys()].sort()) {
    const entries = [...(byMonth.get(month) ?? [])].sort((a, b) =>
      a.day < b.day ? -1 : a.day > b.day ? 1 : a.fileId < b.fileId ? -1 : a.fileId > b.fileId ? 1 : 0,
    );
    const first = entries[0];
    if (!first) continue;
    const expected = sumMinor(entries.map((e) => e.tax));
    const earliestDay = first.day;
    const latestDueDay = entries.reduce((latest, e) => (e.dueDay > latest ? e.dueDay : latest), first.dueDay);
    const graceUntil = addDays(latestDueDay, DIVIDEND_TAX_GRACE_DAYS);
    const bank = options.bankForMonth(month, {
      from: earliestDay,
      dueDay: latestDueDay,
      graceUntil,
    });
    const pastGrace = options.today > graceUntil;
    const fileIds = entries.map((e) => e.fileId);
    const days = entries.map((e) => e.day);
    const singleGroupId = entries.length === 1 ? first.groupId : null;
    const monthGroup: AccountantFindingGroup = {
      id: singleGroupId ?? '',
      groupKey: `dividend_tax:${month}`,
      topic: 'dividend_tax',
      period: periodRange(month),
      periodKey: null,
      fiscalYear: fiscalYearOf(`${month}-01`, startMonth),
      mainFileId: null,
      files: [],
    };
    const base: Base = { administrationId, group: monthGroup, currency: options.currency };

    if (bank.paid <= 0) {
      if (pastGrace && bank.covered) {
        const made = finding(
          base,
          'dividend_tax_unpaid',
          month,
          { ours: 0, theirs: expected },
          [{ key: 'div.tax', ours: 0, theirs: expected, difference: -expected }],
          fileIds,
          null,
          days,
        );
        out.push(singleGroupId !== null ? made : { ...made, groupId: null });
      }
    } else if (bank.paid > expected || (bank.paid < expected && pastGrace)) {
      const made = finding(
        base,
        'dividend_tax_paid_differs',
        month,
        { ours: bank.paid, theirs: expected },
        [{ key: 'div.tax', ours: bank.paid, theirs: expected, difference: bank.paid - expected }],
        fileIds,
        null,
        days,
        bank.lineIds,
      );
      out.push(singleGroupId !== null ? made : { ...made, groupId: null });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Files that wait, and the owner's marks
// ---------------------------------------------------------------------------------------------------------------

/** A file of the business without a group that waits for the owner because its period isn't the business's own. */
export function accountantWaitingFindings(
  administrationId: string,
  files: readonly {
    id: string;
    topic: AccountantTopic;
    period: AccountantPeriod | null;
    problems: readonly { code: string }[];
  }[],
  currency: string,
): FinanceAccountantFinding[] {
  return files.flatMap((f) => {
    if (!f.problems.some((p) => p.code === 'ambiguous_period')) return [];
    const group: AccountantFindingGroup = {
      id: '',
      groupKey: '',
      topic: f.topic,
      period: f.period,
      periodKey: null,
      fiscalYear: null,
      mainFileId: null,
      files: [],
    };
    const made = finding(
      { administrationId, group, currency },
      'ambiguous_period',
      f.id,
      { ours: null, theirs: null },
      [],
      [f.id],
      null,
    );
    return [{ ...made, groupId: null }];
  });
}

/** The owner's mark on a finding, with what it showed then. */
export interface AccountantFindingMark {
  key: string;
  state: 'dismissed' | 'done';
  ours: number | null;
  theirs: number | null;
  /** The finding's `digest` when it was marked. */
  digest: string;
}

/**
 * The findings with the owner's marks: a dismissed or done finding keeps its mark while it shows what it showed when it
 * was marked (its `digest`: every row, not only its total), and opens again when anything moved.
 */
export function accountantMarked(
  findings: readonly FinanceAccountantFinding[],
  marks: readonly AccountantFindingMark[],
): FinanceAccountantFinding[] {
  const byKey = new Map(marks.map((m) => [m.key, m]));
  return findings.map((f) => {
    const mark = byKey.get(f.key);
    const holds = mark && mark.digest === f.digest;
    return { ...f, state: holds ? mark.state : 'open' };
  });
}

/** The order findings are listed in: oldest period or year first, then by kind. */
export function compareAccountantFindings(a: FinanceAccountantFinding, b: FinanceAccountantFinding): number {
  const when = (f: FinanceAccountantFinding) =>
    f.period?.from ?? (f.fiscalYear !== null ? fiscalYearRange(f.fiscalYear).from : '~');
  const order = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return order(when(a), when(b)) || order(a.kind, b.kind) || order(a.key, b.key);
}

/** A VAT period's dates, for a group that names only its key. */
export function accountantPeriodOf(key: PeriodKey): AccountantPeriod {
  return periodRange(key);
}
