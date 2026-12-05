/**
 * What To do shows above its groups (docs/architecture/finance.md, “To do and the overview”): the days each document in
 * To do books on as the VAT return dates it (for the period filter and the next return's counts), each business's next
 * VAT return with how much of To do books in it, and the setup list of facts that stand in its way. Reads only, inside
 * To do's snapshot; core's `finance/setup.ts` holds the rules.
 */
import type { FinanceDate, FinanceSetupFact, FinanceTodoVatLine, PeriodKey } from '@whombat/core';
import {
  type DaySpan,
  nextVatReturn,
  periodRange,
  type SetupAccount,
  setupFacts,
  type TodoDatedPlace,
  vatLineCounts,
} from '@whombat/core/finance';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import {
  financeAdministrations,
  financeBankAccounts,
  financeBankLinkAccounts,
  financeBankStatements,
  financeEntries,
  financeReferenceVat,
  financeSetupDismissals,
  financeVatFilings,
} from '../db/schema/index';
import { rowBounds } from './bank/order';
import type { LoadedDeadlines } from './deadlines';
import { isDateBeforeStart } from './documents/before-start';
import {
  type ArrivalFacts,
  arrivalFacts,
  bookingDayOf,
  datingRules,
  LATE_DOSSIER_KINDS,
} from './vat-filing/arrival';
import { statementGaps } from './vat-filing/coverage';
import { REVERSED_SQL } from './vat-filing/facts';
import { DATING_ADMIN } from './vat-filing/late';

type Reader = Db | Tx;

/** A document in To do as its booking day is read. */
export interface DatedDossier {
  id: string;
  administrationId: string | null;
  kind: string;
  issueDate: FinanceDate | null;
  arrivedOn: FinanceDate | null;
}

/**
 * The days each document books on, by dossier id: its draft's day unless that draft waits on the day the document
 * arrived (`waits`), else the rule's (its invoice date, a late purchase's arrival, every day it may fall on while the
 * owner is still asked), as the VAT return counts the documents it waits on. One dated before its business's first day
 * is null: it books in none of the books' returns. A document no business has yet keeps its invoice date; one nothing
 * dates is left out, so its item keeps its own day.
 */
export async function dossierBookingDays(
  db: Reader,
  dossiers: readonly DatedDossier[],
  drafts: readonly { id: string; dossierId: string | null; entryDate: string }[],
  waits: ReadonlyMap<string, unknown>,
  timeZone: string,
): Promise<Map<string, DaySpan | null>> {
  const out = new Map<string, DaySpan | null>();
  const adminIds = [...new Set(dossiers.flatMap((d) => (d.administrationId ? [d.administrationId] : [])))];
  const admins =
    adminIds.length > 0
      ? await db
          .select(DATING_ADMIN)
          .from(financeAdministrations)
          .where(inArray(financeAdministrations.id, adminIds))
      : [];
  const adminOf = new Map(admins.map((a) => [a.id, a]));
  const draftOf = new Map(drafts.flatMap((d) => (d.dossierId ? [[d.dossierId, d] as const] : [])));
  const owned: DatedDossier[] = [];
  for (const d of dossiers) {
    const admin = d.administrationId ? adminOf.get(d.administrationId) : undefined;
    const draft = draftOf.get(d.id);
    // Filing and booking leave such a document out whatever day a draft someone made of it has, and so does To do.
    if (admin && isDateBeforeStart(d.issueDate, admin.startDate)) out.set(d.id, null);
    else if (draft && !waits.has(draft.id)) out.set(d.id, { from: draft.entryDate, to: draft.entryDate });
    else if (!admin) {
      if (d.issueDate) out.set(d.id, { from: d.issueDate, to: d.issueDate });
    } else owned.push(d);
  }
  if (owned.length === 0) return out;
  const ownedAdmins = new Set(owned.map((d) => d.administrationId));
  // Only a purchase, or a document without an invoice date, is dated by what says when it came in.
  const needFacts = owned.filter((d) => LATE_DOSSIER_KINDS.includes(d.kind) || d.issueDate === null);
  const [rules, facts] = await Promise.all([
    Promise.all(
      admins.filter((a) => ownedAdmins.has(a.id)).map(async (a) => [a.id, await datingRules(db, a)] as const),
    ).then((pairs) => new Map(pairs)),
    needFacts.length > 0 ? arrivalFacts(db, needFacts, timeZone) : new Map<string, ArrivalFacts>(),
  ]);
  for (const d of owned) {
    const r = rules.get(d.administrationId as string);
    if (!r) continue;
    const known = facts.get(d.id) ?? {
      ownerDay: d.arrivedOn,
      mailDays: [],
      storedDays: [],
      mailStoredDays: [],
      lookingUp: false,
    };
    const day = bookingDayOf({ kind: d.kind, issueDate: d.issueDate }, known, r);
    if (day)
      out.set(d.id, day.kind === 'day' ? { from: day.day, to: day.day } : { from: day.from, to: day.to });
  }
  return out;
}

/** The periods each business marked filed, as they stand (a withdrawn filing isn't one). */
async function filedPeriods(db: Reader, adminIds: readonly string[]): Promise<Map<string, Set<PeriodKey>>> {
  const out = new Map<string, Set<PeriodKey>>();
  if (adminIds.length === 0) return out;
  const rows = await db
    .select({ adminId: financeVatFilings.adminId, period: financeVatFilings.periodKey })
    .from(financeVatFilings)
    .where(and(inArray(financeVatFilings.adminId, [...adminIds]), isNull(financeVatFilings.withdrawnAt)));
  for (const r of rows) out.set(r.adminId, (out.get(r.adminId) ?? new Set()).add(r.period));
  return out;
}

/** Each business's next return (`nextVatReturn`), for those `loaded` resolved, with the periods marked filed. */
export async function nextReturns(
  db: Reader,
  loaded: LoadedDeadlines,
  today: FinanceDate,
): Promise<{
  next: Map<string, { period: PeriodKey; due: FinanceDate } | null>;
  filed: Map<string, Set<PeriodKey>>;
}> {
  const adminIds = loaded.admins.map((a) => a.id);
  const filed = await filedPeriods(db, adminIds);
  const next = new Map(
    adminIds.map((id) => [
      id,
      nextVatReturn(loaded.byAdmin.get(id)?.deadlines ?? [], filed.get(id) ?? new Set(), today),
    ]),
  );
  return { next, filed };
}

/**
 * The next return's line of each business that files one, with what of To do books in its period: counted over what the
 * filter to that period lists (`placesIn`), so the line and the filter agree.
 */
export function vatLines(
  next: ReadonlyMap<string, { period: PeriodKey; due: FinanceDate } | null>,
  placesIn: (period: PeriodKey) => readonly TodoDatedPlace[],
  dossierDays: ReadonlyMap<string, DaySpan | null>,
): FinanceTodoVatLine[] {
  return [...next].flatMap(([administrationId, ret]) =>
    ret
      ? [
          {
            administrationId,
            period: ret.period,
            due: ret.due,
            ...vatLineCounts(placesIn(ret.period), administrationId, ret.period, dossierDays),
          },
        ]
      : [],
  );
}

/**
 * The setup list of the businesses `loaded` resolved (it was read with their return periods), in the businesses' order:
 * their bank accounts against the next return's days (accounts the bank link reads left to its own rows), whether an
 * opening balance is in, the earlier returns nobody settled, and what the owner left out or put off.
 */
export async function setupList(
  db: Reader,
  burrowId: string,
  loaded: LoadedDeadlines,
  next: ReadonlyMap<string, { period: PeriodKey; due: FinanceDate } | null>,
  filed: ReadonlyMap<string, ReadonlySet<PeriodKey>>,
  today: FinanceDate,
): Promise<FinanceSetupFact[]> {
  const adminIds = loaded.admins.map((a) => a.id);
  if (adminIds.length === 0) return [];
  const [accounts, statements, openings, references, dismissals] = await Promise.all([
    db
      .select({
        id: financeBankAccounts.id,
        adminId: financeBankAccounts.adminId,
        name: financeBankAccounts.name,
        iban: financeBankAccounts.iban,
        currency: financeBankAccounts.currency,
      })
      .from(financeBankAccounts)
      .where(inArray(financeBankAccounts.adminId, adminIds))
      .orderBy(financeBankAccounts.name, financeBankAccounts.id),
    db
      .select({
        bankAccountId: financeBankStatements.bankAccountId,
        fromDate: financeBankStatements.fromDate,
        toDate: financeBankStatements.toDate,
        fromAt: financeBankStatements.fromAt,
        toAt: financeBankStatements.toAt,
        openingBalance: financeBankStatements.openingBalance,
        closingBalance: financeBankStatements.closingBalance,
      })
      .from(financeBankStatements)
      .where(inArray(financeBankStatements.adminId, adminIds)),
    // An opening balance in force: one not reversed, nor itself a reversal.
    db
      .selectDistinct({ adminId: financeEntries.adminId })
      .from(financeEntries)
      .where(
        and(
          inArray(financeEntries.adminId, adminIds),
          eq(financeEntries.kind, 'opening'),
          isNull(financeEntries.reversesEntryId),
          sql`not ${REVERSED_SQL}`,
        ),
      ),
    db
      .selectDistinct({ adminId: financeReferenceVat.adminId, period: financeReferenceVat.periodKey })
      .from(financeReferenceVat)
      .where(inArray(financeReferenceVat.adminId, adminIds)),
    db
      .select({
        adminId: financeSetupDismissals.adminId,
        key: financeSetupDismissals.key,
        until: financeSetupDismissals.until,
      })
      .from(financeSetupDismissals)
      .where(inArray(financeSetupDismissals.adminId, adminIds)),
  ]);
  const linked =
    accounts.length === 0
      ? []
      : await db
          .select({ iban: financeBankLinkAccounts.iban, currency: financeBankLinkAccounts.currency })
          .from(financeBankLinkAccounts)
          .where(
            and(
              eq(financeBankLinkAccounts.burrowId, burrowId),
              inArray(
                financeBankLinkAccounts.iban,
                accounts.map((a) => a.iban),
              ),
            ),
          );
  const isLinked = (a: (typeof accounts)[number]) =>
    linked.some((l) => l.iban === a.iban && l.currency === a.currency);
  const hasOpening = new Set(openings.map((o) => o.adminId));
  const given = new Set(references.map((r) => `${r.adminId}|${r.period}`));
  // Left out for good (no day), or put off with *Later* until a day.
  const dismissedOf = new Map<string, Set<string>>();
  const laterOf = new Map<string, Map<string, FinanceDate>>();
  for (const d of dismissals) {
    if (d.until === null) dismissedOf.set(d.adminId, (dismissedOf.get(d.adminId) ?? new Set()).add(d.key));
    else laterOf.set(d.adminId, (laterOf.get(d.adminId) ?? new Map()).set(d.key, d.until));
  }
  const returnPeriodsOf = new Map(loaded.businesses.map((b) => [b.administrationId, b.vatPeriods ?? []]));

  return loaded.admins.flatMap((admin) => {
    const period = next.get(admin.id)?.period ?? null;
    const range = period ? periodRange(period) : null;
    const own: SetupAccount[] = accounts
      .filter((a) => a.adminId === admin.id)
      .map((a) => {
        const bounds = statements.filter((s) => s.bankAccountId === a.id).map(rowBounds);
        const after = range
          ? statementGaps(bounds, range.from, range.to).find((g) => g.kind === 'after')
          : undefined;
        return {
          id: a.id,
          name: a.name,
          linked: isLinked(a),
          hasStatements: bounds.length > 0,
          stopsOn: after?.kind === 'after' ? after.lastDay : null,
        };
      });
    // The returns before the next one (or, with none to come, those ended by today), oldest first.
    const before = range ? range.from : today;
    const deadlines = loaded.byAdmin.get(admin.id)?.deadlines ?? [];
    const done = new Set(deadlines.flatMap((d) => (d.kind === 'vat' && d.doneAt !== null ? [d.period] : [])));
    const earlierReturns = (returnPeriodsOf.get(admin.id) ?? [])
      .filter((p) => periodRange(p).to < before)
      .sort((a, b) => (periodRange(a).from < periodRange(b).from ? -1 : 1))
      .map((p) => ({
        period: p,
        settled: Boolean(filed.get(admin.id)?.has(p)) || done.has(p) || given.has(`${admin.id}|${p}`),
      }));
    return setupFacts(
      {
        administrationId: admin.id,
        startDate: admin.startDate,
        endedOn: admin.endedOn ?? null,
        returnPeriod: period,
        accounts: own,
        hasOpening: hasOpening.has(admin.id),
        earlierReturns,
        dismissed: dismissedOf.get(admin.id) ?? new Set(),
        later: laterOf.get(admin.id) ?? new Map(),
      },
      today,
    );
  });
}
