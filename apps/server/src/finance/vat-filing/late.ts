/**
 * The booking day of a purchase invoice or credit note (docs/architecture/finance.md, “VAT return: filed, settled,
 * paid”). Input VAT counts in the return of the period the invoice was received in, never before, so one that arrived
 * after the VAT period of its invoice date ended is drafted on the day it arrived (the first open day after, when that
 * month is closed), whether or not the earlier return is marked filed yet; one that arrived in a later fiscal year keeps
 * its invoice date. When only the day Whombat stored it says when it came in, it is drafted on the day the rule gives
 * for that day, and the draft waits until the owner gives the day on the document's page (`arrival.ts`).
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import { burrows, financeAdministrations, financeDossiers } from '../../db/schema/index';
import { type RuleDating, ruleDated } from '../booking/drafts';
import {
  type ArrivalWait,
  arrivalFacts,
  arrivalWait,
  bookingDayOf,
  type DatingAdmin,
  datingRules,
  LATE_DOSSIER_KINDS,
} from './arrival';

type Reader = Db | Tx;

/** The day the draft is dated: the rule's, and while the owner is still asked, the rule's for the day it was stored. */
export async function lateInvoiceEntryDate(
  tx: Tx,
  timeZone: string,
  admin: DatingAdmin,
  dossier: { id: string; kind: string; arrivedOn: string | null },
  entryDate: string,
): Promise<string> {
  if (!LATE_DOSSIER_KINDS.includes(dossier.kind)) return entryDate;
  const [rules, facts] = await Promise.all([datingRules(tx, admin), arrivalFacts(tx, [dossier], timeZone)]);
  const day = bookingDayOf({ kind: dossier.kind, issueDate: entryDate }, facts.get(dossier.id), rules);
  if (day === null) return entryDate;
  return day.kind === 'ask' ? day.draftDay : day.day;
}

/** A draft as `arrivalWaits` reads it. */
export interface DatedDraft extends RuleDating {
  id: string;
  adminId: string;
  dossierId: string | null;
}

const DATING_ADMIN = {
  id: financeAdministrations.id,
  vatPeriod: financeAdministrations.vatPeriod,
  startDate: financeAdministrations.startDate,
  vatFiling: financeAdministrations.vatFiling,
  baseCurrency: financeAdministrations.baseCurrency,
  fiscalYearStartMonth: financeAdministrations.fiscalYearStartMonth,
};

/**
 * The drafts among `drafts` that wait on the day their document arrived (`arrivalWait`), by proposal id. `timeZone` is
 * the burrow's; when left out it is read from the burrow of the first draft's business.
 */
export async function arrivalWaits(
  db: Reader,
  drafts: readonly DatedDraft[],
  timeZone?: string,
): Promise<Map<string, ArrivalWait>> {
  const out = new Map<string, ArrivalWait>();
  const candidates = drafts.filter((d) => d.dossierId !== null && ruleDated(d));
  if (candidates.length === 0) return out;
  const dossiers = await db
    .select({
      id: financeDossiers.id,
      adminId: financeDossiers.adminId,
      kind: financeDossiers.kind,
      arrivedOn: financeDossiers.arrivedOn,
      issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
    })
    .from(financeDossiers)
    .where(
      and(
        inArray(financeDossiers.id, [...new Set(candidates.map((d) => d.dossierId as string))]),
        inArray(financeDossiers.kind, [...LATE_DOSSIER_KINDS]),
      ),
    );
  if (dossiers.length === 0) return out;
  const adminIds = [...new Set(dossiers.flatMap((d) => (d.adminId ? [d.adminId] : [])))];
  const [admins, zone] = await Promise.all([
    adminIds.length > 0
      ? db
          .select(DATING_ADMIN)
          .from(financeAdministrations)
          .where(inArray(financeAdministrations.id, adminIds))
      : Promise.resolve([]),
    timeZone !== undefined
      ? Promise.resolve(timeZone)
      : db
          .select({ timeZone: burrows.timeZone })
          .from(financeAdministrations)
          .innerJoin(burrows, eq(burrows.id, financeAdministrations.burrowId))
          .where(eq(financeAdministrations.id, adminIds[0] ?? ''))
          .then((rows) => rows[0]?.timeZone ?? 'UTC'),
  ]);
  const [facts, rules] = await Promise.all([
    arrivalFacts(db, dossiers, zone),
    Promise.all(admins.map(async (a) => [a.id, await datingRules(db, a)] as const)).then((r) => new Map(r)),
  ]);
  const dossierOf = new Map(dossiers.map((d) => [d.id, d]));
  for (const d of candidates) {
    const dossier = dossierOf.get(d.dossierId as string);
    const r = rules.get(d.adminId);
    if (!dossier || !r || dossier.adminId !== d.adminId) continue;
    const wait = arrivalWait(
      d,
      bookingDayOf({ kind: dossier.kind, issueDate: dossier.issueDate }, facts.get(dossier.id), r),
    );
    if (wait) out.set(d.id, wait);
  }
  return out;
}
