/**
 * `finance.status` (docs/architecture/finance.md): whether Finance is on, whether the disk under its archive is
 * encrypted (a note on the settings page, never a refusal), each administration with the work waiting in it, and the
 * documents waiting in staging for an administration. Counts only. Read outside any transaction.
 */
import type { FinanceAdministrationSummary, FinanceCounts, FinanceStatus } from '@whombat/core';
import { and, asc, count, eq, inArray, isNull, lte, max, or, sql } from 'drizzle-orm';
import {
  financeAdministrations,
  financeBankLines,
  financeDifferences,
  financeDossiers,
  financePeriods,
  financeProposals,
  financeQuestions,
} from '../db/schema/index';
import type { Services } from '../services';
import { financeDir } from './archive';
import { notAboutLineAfterBusinessEnd } from './booking/facts';
import { diskEncrypted } from './disk';
import { financeEnabled } from './module';
import { readsFinanceBusinessStop } from './views';

/** Dossiers someone still has to look at: a document Whombat couldn't read waits for the owner's fields too. */
const TO_REVIEW = ['new', 'needs_review', 'error'];

async function countBy(
  rows: Promise<{ key: string | null; n: number }[]>,
): Promise<Map<string | null, number>> {
  return new Map((await rows).map((r) => [r.key, Number(r.n)]));
}

export async function financeStatus(
  services: Pick<Services, 'db' | 'config'>,
  burrowId: string,
  protocolMinor?: number,
): Promise<FinanceStatus> {
  const db = services.db;
  const [enabled, encrypted, admins] = await Promise.all([
    financeEnabled(db, burrowId),
    diskEncrypted(financeDir(services.config)),
    db
      .select()
      .from(financeAdministrations)
      .where(eq(financeAdministrations.burrowId, burrowId))
      .orderBy(asc(financeAdministrations.name)),
  ]);
  const [questions, dossiers, bankLines, drafts, differences, closed] = await Promise.all([
    countBy(
      db
        .select({ key: financeQuestions.adminId, n: count() })
        .from(financeQuestions)
        .where(
          and(
            eq(financeQuestions.burrowId, burrowId),
            eq(financeQuestions.status, 'open'),
            // Work about a bank line dated after its business stopped isn't counted, as the line isn't.
            notAboutLineAfterBusinessEnd(financeQuestions.bankLineId),
          ),
        )
        .groupBy(financeQuestions.adminId),
    ),
    countBy(
      db
        .select({ key: financeDossiers.adminId, n: count() })
        .from(financeDossiers)
        .where(and(eq(financeDossiers.burrowId, burrowId), inArray(financeDossiers.status, TO_REVIEW)))
        .groupBy(financeDossiers.adminId),
    ),
    countBy(
      db
        .select({ key: financeBankLines.adminId, n: count() })
        .from(financeBankLines)
        .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeBankLines.adminId))
        .where(
          and(
            eq(financeBankLines.burrowId, burrowId),
            eq(financeBankLines.status, 'new'),
            or(
              isNull(financeAdministrations.endedOn),
              lte(financeBankLines.bookingDate, financeAdministrations.endedOn),
            ),
          ),
        )
        .groupBy(financeBankLines.adminId),
    ),
    countBy(
      db
        .select({ key: financeProposals.adminId, n: count() })
        .from(financeProposals)
        .where(
          and(
            eq(financeProposals.burrowId, burrowId),
            eq(financeProposals.status, 'draft'),
            notAboutLineAfterBusinessEnd(financeProposals.bankLineId),
          ),
        )
        .groupBy(financeProposals.adminId),
    ),
    countBy(
      db
        .select({ key: financeDifferences.adminId, n: count() })
        .from(financeDifferences)
        .where(and(eq(financeDifferences.burrowId, burrowId), eq(financeDifferences.status, 'open')))
        .groupBy(financeDifferences.adminId),
    ),
    db
      .select({ key: financePeriods.adminId, last: max(financePeriods.startsOn) })
      .from(financePeriods)
      .where(and(eq(financePeriods.burrowId, burrowId), eq(financePeriods.status, 'closed')))
      .groupBy(financePeriods.adminId),
  ]);
  const closedThrough = new Map(closed.map((r) => [r.key, r.last ? r.last.slice(0, 7) : null]));
  const counts = (id: string | null): FinanceCounts => ({
    openQuestions: questions.get(id) ?? 0,
    dossiersToReview: dossiers.get(id) ?? 0,
    bankLinesToBook: bankLines.get(id) ?? 0,
    draftProposals: drafts.get(id) ?? 0,
    openDifferences: differences.get(id) ?? 0,
  });
  const [staging] = await db
    .select({ n: count() })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        isNull(financeDossiers.adminId),
        sql`${financeDossiers.status} not in ('duplicate', 'not_invoice', 'booked')`,
      ),
    );
  const knowsBusinessStop = readsFinanceBusinessStop(protocolMinor);
  const administrations: FinanceAdministrationSummary[] = admins.map((a) => ({
    id: a.id,
    name: a.name,
    legalName: a.legalName,
    baseCurrency: a.baseCurrency,
    officialFiler: a.officialFiler,
    ...(knowsBusinessStop ? { endedOn: a.endedOn ?? null } : {}),
    closedThrough: closedThrough.get(a.id) ?? null,
    counts: counts(a.id),
  }));
  return {
    enabled,
    diskEncrypted: encrypted,
    administrations,
    staging: { dossiers: Number(staging?.n ?? 0), openQuestions: questions.get(null) ?? 0 },
  };
}
