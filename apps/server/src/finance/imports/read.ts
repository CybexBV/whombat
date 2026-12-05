/**
 * Reading an import's file into what it would post, outside any transaction: shared by the preview (which says what
 * would happen) and the runner (which cuts it into chunks). Reads the database, never writes it.
 */
import type { ImportKind, ImportProblem } from '@whombat/core';
import { periodRange, sumMinor } from '@whombat/core/finance';
import type { Db, Tx } from '../../db/client';
import { type CounterpartyFacts, findCounterparty, normalizeCounterpartyName } from '../counterparties';
import type { CsvCompany } from '../formats/csv-common';
import { placeAt } from '../formats/place';
import { parseXaf, XafError, type XafFile } from '../formats/xaf';
import { inClosedPeriod } from '../ledger/problems';
import { routingAdministrations } from '../routing/facts';
import type { AdministrationRow } from '../views';
import { chartOf, type ImportChart } from './chart';
import { type BusinessIdentity, companyProblems, csvCompanyProblems } from './company';
import { accountsToAdd, type FileAccount, type OpeningFile, openingFromCsv, openingFromXaf } from './opening';
import { type ReferenceBalances, referenceBalances } from './reference-balances';

/** The same counterparty facts twice are looked up once. */
export function factsKey(facts: CounterpartyFacts): string {
  return JSON.stringify([
    normalizeCounterpartyName(facts.name),
    facts.vatId ?? null,
    facts.registrationId ?? null,
    facts.iban ?? null,
  ]);
}

/** Each distinct counterparty's id, when one is there already. A read: finding never writes. */
export async function knownCounterparties(
  db: Db,
  burrowId: string,
  facts: readonly CounterpartyFacts[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  for (const f of facts) {
    const key = factsKey(f);
    if (out.has(key)) continue;
    // `findCounterparty` only selects, so it reads the same outside a transaction.
    out.set(key, (await findCounterparty(db as Tx, burrowId, f))?.id ?? null);
  }
  return out;
}

/** The distinct counterparties of open items, in the order they first appear. */
export function distinctFacts(facts: readonly CounterpartyFacts[]): CounterpartyFacts[] {
  const seen = new Map<string, CounterpartyFacts>();
  for (const f of facts) if (!seen.has(factsKey(f))) seen.set(factsKey(f), f);
  return [...seen.values()];
}

/** An audit file, or the problem that keeps it from being read. */
export function readXaf(bytes: Uint8Array): { file: XafFile | null; problems: ImportProblem[] } {
  try {
    return { file: parseXaf(bytes), problems: [] };
  } catch (error) {
    if (error instanceof XafError)
      return {
        file: null,
        problems: [
          {
            code:
              error.code === 'not_xaf'
                ? 'wrong_format'
                : error.code === 'too_large'
                  ? 'too_large'
                  : 'unreadable',
            at: null,
            blocking: true,
          },
        ],
      };
    throw error;
  }
}

/**
 * The business an audit file goes into, as `companyProblems` checks it: with the VAT ids it had before and the days it
 * had them, and the VAT ids the box's other businesses have or had. A read.
 */
export async function businessIdentity(db: Db, admin: AdministrationRow): Promise<BusinessIdentity> {
  const all = await routingAdministrations(db, admin.burrowId);
  const routing = all.find((a) => a.id === admin.id);
  return {
    name: admin.name,
    legalName: admin.legalName,
    tradeNames: admin.tradeNames,
    formerNames: admin.formerNames,
    registrationId: admin.registrationId,
    vatId: admin.vatId,
    vatTaxNumber: admin.vatTaxNumber,
    baseCurrency: admin.baseCurrency,
    earlierVatIds: routing?.earlierVatIds ?? [],
    othersVatIds: all
      .filter((a) => a.id !== admin.id)
      .flatMap((a) => [a.vatId, a.vatTaxNumber ?? null, ...(a.earlierVatIds ?? []).map((c) => c.vatId)]),
  };
}

/** Why an audit file isn't the business's own (another company, another currency); empty when it is. */
export async function xafCompanyProblems(
  db: Db,
  admin: AdministrationRow,
  file: XafFile,
): Promise<ImportProblem[]> {
  return companyProblems(file, await businessIdentity(db, admin));
}

/**
 * An audit file read as the accountant's figures, with every problem that keeps it from replacing them: the preview
 * says these and running it refuses on the same ones, so what the preview counts is what is kept. A read.
 */
export async function readXafReference(
  db: Db,
  admin: AdministrationRow,
  bytes: Uint8Array,
): Promise<
  { file: XafFile; reference: ReferenceBalances; problems: ImportProblem[] } | { problems: ImportProblem[] }
> {
  const read = readXaf(bytes);
  if (!read.file) return { problems: read.problems };
  const reference = referenceBalances(read.file);
  return {
    file: read.file,
    reference,
    problems: [...(await xafCompanyProblems(db, admin, read.file)), ...reference.problems],
  };
}

/**
 * Why a payroll file that names its employer isn't the business's own: checked over the months its runs are for. A
 * file that names none is the business it was uploaded for. A read.
 */
export async function payrollCompanyProblems(
  db: Db,
  admin: AdministrationRow,
  file: { company: CsvCompany | null; runs: readonly { period: string }[] },
): Promise<ImportProblem[]> {
  if (!file.company) return [];
  const periods = file.runs.map((r) => r.period).sort();
  const span =
    periods.length > 0
      ? { from: periodRange(periods[0] as string).from, to: periodRange(periods.at(-1) as string).to }
      : { from: admin.startDate, to: admin.startDate };
  return csvCompanyProblems(file.company, await businessIdentity(db, admin), span);
}

/** An opening balance read for the books, with the chart it would post on and what keeps it from posting. */
export interface OpeningRead {
  file: OpeningFile;
  /** The books' first day: an opening balance is always posted there. */
  date: string;
  chart: ImportChart;
  /** Accounts of the file's chart the administration lacks (an audit file's). */
  toAdd: FileAccount[];
  problems: ImportProblem[];
}

export async function readOpening(
  db: Db,
  admin: AdministrationRow,
  kind: ImportKind,
  bytes: Uint8Array,
): Promise<OpeningRead | { problems: ImportProblem[] }> {
  let file: OpeningFile;
  const problems: ImportProblem[] = [];
  if (kind === 'xaf') {
    const read = readXaf(bytes);
    if (!read.file) return { problems: read.problems };
    problems.push(...(await xafCompanyProblems(db, admin, read.file)));
    file = openingFromXaf(read.file);
  } else file = openingFromCsv(bytes, admin.baseCurrency);
  problems.push(...file.problems);
  const date = admin.startDate;
  if (file.date && file.date !== date) problems.push({ code: 'opening_date', at: file.date, blocking: true });
  // A CSV that names its company is checked against the business it was uploaded for, as of the opening day.
  if (file.company)
    problems.push(
      ...csvCompanyProblems(file.company, await businessIdentity(db, admin), { from: date, to: date }),
    );
  if (file.balances && file.balances.length === 0 && !file.items?.length)
    problems.push({ code: 'missing_field', at: 'opening balance', blocking: true });
  const chart = await chartOf(db, admin.id);
  const toAdd = file.chart ? accountsToAdd(file.chart, new Set(chart.byCode.keys())) : [];
  const usable = new Set([...chart.byCode.keys(), ...toAdd.map((a) => a.code)]);
  const unknown = new Set<string>();
  for (const b of file.balances ?? []) if (!usable.has(b.accountCode)) unknown.add(b.accountCode);
  for (const i of file.items ?? [])
    if (i.accountCode && !usable.has(i.accountCode)) unknown.add(i.accountCode);
  for (const code of [...unknown].sort())
    problems.push({ code: 'unknown_account', at: placeAt`account ${code}`, blocking: true });
  // An account of the file's chart under a code Whombat's chart can't take isn't added: said, never left out unseen.
  // (One with a balance or an item on it keeps the import from running, above.)
  const skipped = new Set((file.chart ?? []).filter((a) => !usable.has(a.code)).map((a) => a.code));
  for (const code of [...skipped].filter((c) => !unknown.has(c)).sort())
    problems.push({ code: 'unknown_account', at: placeAt`account ${code}`, blocking: false });
  if (file.balances?.length && !chart.opening)
    problems.push({ code: 'missing_field', at: 'opening_balance account', blocking: true });
  if (file.items?.some((i) => !i.accountCode && i.side === 'receivable') && !chart.receivables)
    problems.push({ code: 'missing_field', at: 'receivables account', blocking: true });
  if (file.items?.some((i) => !i.accountCode && i.side === 'payable') && !chart.payables)
    problems.push({ code: 'missing_field', at: 'payables account', blocking: true });
  // An audit file's items should add up to the balance of the account they are on; the rest stays on it unitemized.
  if (file.balances && file.items) {
    const itemSums = new Map<string, number>();
    for (const i of file.items) {
      const code =
        i.accountCode ?? (i.side === 'receivable' ? chart.receivables?.code : chart.payables?.code);
      if (code) itemSums.set(code, sumMinor([itemSums.get(code) ?? 0, i.amount]));
    }
    const balances = new Map(file.balances.map((b) => [b.accountCode, b.amount]));
    for (const [code, total] of [...itemSums].sort(([a], [b]) => (a < b ? -1 : 1)))
      if ((balances.get(code) ?? 0) !== total)
        problems.push({ code: 'balance_mismatch', at: placeAt`account ${code} open items`, blocking: false });
  }
  // `inClosedPeriod` only selects, so it reads the same outside a transaction.
  if (await inClosedPeriod(db as Tx, admin.id, date))
    problems.push({ code: 'closed_period', at: date, blocking: true });
  return { file, date, chart, toAdd, problems };
}
