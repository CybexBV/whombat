/**
 * Invoices that wait for a business, looked at again when what routing reads changes (docs/architecture/finance.md):
 * a business added, a business's names, legal form, ids, addresses or whether its address decides changed, or the
 * businesses a mail folder reads for. Each waiting dossier is routed again over today's businesses, with the businesses
 * its mail folder reads for today, by one short command signed by Finance's own signer, and goes where it would have
 * gone had it come in now. One a person placed, set aside or called private, a duplicate or a booked one stays as it is,
 * and so does one whose fields the assistant changed: routing never moves a dossier on the assistant's word. The hourly
 * round does the same for every box, so an update whose routing places more reaches the invoices already waiting.
 */
import { type DossierKind, FinanceDossierId, type FinanceRouting, type JsonObject } from '@whombat/core';
import { administrationActiveOn, routedAdministration } from '@whombat/core/finance';
import { and, asc, eq, inArray, isNotNull, isNull, notInArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAdministrations,
  financeDocumentSources,
  financeDossierDocuments,
  financeDossiers,
  financeMailSources,
  financeModule,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import type { Services } from '../../services';
import { dayIn } from '../dates';
import { loggedError } from '../log';
import { financeCommand, financeEnabled, publishFinanceChanged } from '../module';
import { financePrincipal } from '../principal';
import { followReceiptPayment } from '../receipts/follow';
import { type RoutingAdministration, routeFor, routingAdministrations, sourceHints } from '../routing/facts';
import { lockDossier } from './commands';
import { meantForDossier } from './intake';
import { creditedInvoice, linkWaitingCreditNotes } from './plan';
import { closeQuestions } from './questions';
import { routed, saveDossier } from './save';
import type { DossierRow } from './views';

/** The most waiting dossiers one round looks at, oldest first. */
export const ROUTE_AGAIN_MAX = 2000;

/** Statuses that never wait for a business: booked, a copy of another, or no invoice. */
const SETTLED = ['booked', 'duplicate', 'not_invoice'];

type Reader = Pick<Db | Tx, 'select'>;

/** Whether a dossier still waits for routing to place it: in no business, asking, not set aside or private. */
function waits(row: DossierRow): boolean {
  return (
    row.adminId === null &&
    !SETTLED.includes(row.status) &&
    row.setAsideAt === null &&
    row.privateAt === null &&
    row.routing?.decision === 'ask' &&
    !Object.values(row.evidence).some((e) => e.source === 'assistant')
  );
}

/**
 * Whether a dossier is an untouched rule-routed document sitting in a stopped business on a day after its `endedOn`
 * (or without an issue date), so stopping that business routes it again. Anything answered, edited, typed, booked,
 * set aside or carrying an owner/assistant/edited draft stays as the owner left it.
 */
async function untouchedInStoppedBusiness(
  tx: Reader,
  row: DossierRow,
  admins: readonly RoutingAdministration[],
): Promise<{ ok: true; ruleDraftIds: string[] } | { ok: false }> {
  if (row.adminId === null) return { ok: false };
  const admin = admins.find((a) => a.id === row.adminId);
  if (!admin?.endedOn || administrationActiveOn(admin, row.fields.issueDate)) return { ok: false };
  if (
    SETTLED.includes(row.status) ||
    row.setAsideAt !== null ||
    row.privateAt !== null ||
    row.receipt !== null ||
    row.arrivedOn !== null ||
    row.routing?.decision !== 'assigned' ||
    row.routing.rule === null ||
    row.routing.rule === 'person' ||
    row.routing.rule === 'assistant' ||
    Object.values(row.evidence).some((e) => e.source === 'person' || e.source === 'assistant')
  ) {
    return { ok: false };
  }
  const [answered, proposals] = await Promise.all([
    tx
      .select({ id: financeQuestions.id })
      .from(financeQuestions)
      .where(and(eq(financeQuestions.dossierId, row.id), eq(financeQuestions.status, 'answered')))
      .limit(1),
    tx
      .select({
        id: financeProposals.id,
        status: financeProposals.status,
        madeBy: financeProposals.madeBy,
        edited: financeProposals.edited,
        version: financeProposals.version,
      })
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.dossierId, row.id),
          inArray(financeProposals.status, ['draft', 'approved', 'posted', 'rejected']),
        ),
      ),
  ]);
  if (answered.length > 0) return { ok: false };
  if (proposals.some((p) => p.status !== 'draft' || p.madeBy !== 'rule' || p.edited || p.version > 1)) {
    return { ok: false };
  }
  return { ok: true, ruleDraftIds: proposals.map((p) => p.id) };
}

/**
 * Where a dossier's documents came from, with each mail source's businesses as its mail folder has them today: the
 * owner who adds a business to a folder means its waiting mail too. A folder Finance no longer reads keeps its list.
 */
export async function sourcesToday(db: Reader, dossierId: string) {
  const rows = (
    await db
      .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
      .from(financeDossierDocuments)
      .innerJoin(
        financeDocumentSources,
        eq(financeDocumentSources.documentId, financeDossierDocuments.documentId),
      )
      .where(eq(financeDossierDocuments.dossierId, dossierId))
  ).filter(meantForDossier);
  const folderIds = [
    ...new Set(
      rows.flatMap((r) =>
        r.source === 'mail' && typeof r.sourceRef.mailSourceId === 'string' ? [r.sourceRef.mailSourceId] : [],
      ),
    ),
  ];
  if (folderIds.length === 0) return rows;
  const folders = await db
    .select({ id: financeMailSources.id, adminIds: financeMailSources.adminIds })
    .from(financeMailSources)
    .where(inArray(financeMailSources.id, folderIds));
  return rows.map((r) => {
    const folder = r.source === 'mail' ? folders.find((f) => f.id === r.sourceRef.mailSourceId) : undefined;
    return folder ? { ...r, sourceRef: { ...r.sourceRef, adminIds: [...folder.adminIds] } as JsonObject } : r;
  });
}

/** What routing makes of a waiting dossier now. */
async function routingNow(
  db: Reader,
  row: DossierRow,
  admins: readonly RoutingAdministration[],
): Promise<FinanceRouting> {
  return routeFor(row.kind as DossierKind, row.fields, admins, sourceHints(await sourcesToday(db, row.id)));
}

/** A routing as compared: what it says, in one order (the database keeps an object's keys in an order of its own). */
const said = (r: FinanceRouting | null) =>
  r
    ? JSON.stringify([r.decision, r.rule, r.reason, r.candidates, r.evidence.map((e) => [e.field, e.value])])
    : null;
export const sameRouting = (a: FinanceRouting | null, b: FinanceRouting | null) => said(a) === said(b);
const same = sameRouting;

export const financeRouteAgain = financeCommand({
  name: 'finance_route_again',
  schema: z.object({ dossierId: FinanceDossierId }),
  async apply(tx, ctx, input, { ownerId }): Promise<{ moved: boolean }> {
    const row = await lockDossier(tx, ctx, input.dossierId);
    const admins = await routingAdministrations(tx, ctx.burrow.id);
    const waiting = waits(row);
    const fromStopped = waiting ? null : await untouchedInStoppedBusiness(tx, row, admins);
    if (!waiting && !fromStopped?.ok) return { moved: false };
    const routing = await routingNow(tx, row, admins);
    if (same(routing, row.routing)) return { moved: false };
    if (fromStopped?.ok) {
      if (fromStopped.ruleDraftIds.length > 0) {
        await tx
          .update(financeProposals)
          .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
          .where(inArray(financeProposals.id, fromStopped.ruleDraftIds));
        await followReceiptPayment(tx, ctx, row.id, ownerId);
        publishFinanceChanged(ctx, ownerId, row.adminId, ['proposals', 'bank']);
      }
      const oldVatQs = await tx
        .select()
        .from(financeQuestions)
        .where(
          and(
            eq(financeQuestions.dossierId, row.id),
            eq(financeQuestions.status, 'open'),
            eq(financeQuestions.reason, 'unknown_vat'),
          ),
        );
      if (oldVatQs.length > 0) await closeQuestions(tx, ctx, oldVatQs, { by: null });
    }
    const adminId = routedAdministration(routing);
    let next: DossierRow = { ...row, adminId, routing, version: row.version + 1 };
    if (adminId && !next.relatedDossierId)
      next = { ...next, relatedDossierId: await creditedInvoice(tx, next) };
    const saved = await saveDossier(tx, ctx, next, {
      ownerId,
      plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'keep' },
      settled: { by: null },
      from: row.adminId,
    });
    if (saved.row.adminId) {
      await routed(ctx, saved.row);
      await linkWaitingCreditNotes(tx, ctx, saved.row);
    }
    return { moved: saved.row.adminId !== row.adminId };
  },
});

/**
 * Routes the burrow's waiting dossiers — and any untouched rule-routed dossiers sitting in a stopped business after
 * its `endedOn` (or without an issue date) — again (oldest first, at most `ROUTE_AGAIN_MAX`), each that routing now
 * sees otherwise by its own command; one that fails is logged and waits for the next change.
 */
export async function routeWaitingAgain(
  services: Services,
  burrowId: string,
): Promise<{ looked: number; changed: number; moved: number }> {
  const done = { looked: 0, changed: 0, moved: 0 };
  if (!(await financeEnabled(services.db, burrowId))) return done;
  const admins = await routingAdministrations(services.db, burrowId);
  const stoppedIds = admins.filter((a) => a.endedOn).map((a) => a.id);
  const [waitingRows, stoppedRows] = await Promise.all([
    services.db
      .select()
      .from(financeDossiers)
      .where(
        and(
          eq(financeDossiers.burrowId, burrowId),
          isNull(financeDossiers.adminId),
          isNull(financeDossiers.setAsideAt),
          isNull(financeDossiers.privateAt),
          notInArray(financeDossiers.status, SETTLED),
          sql`${financeDossiers.routing}->>'decision' = 'ask'`,
          sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' = 'assistant')`,
        ),
      )
      .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
      .limit(ROUTE_AGAIN_MAX),
    stoppedIds.length === 0
      ? []
      : services.db
          .select({ dossier: financeDossiers })
          .from(financeDossiers)
          .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeDossiers.adminId))
          .where(
            and(
              eq(financeDossiers.burrowId, burrowId),
              inArray(financeDossiers.adminId, stoppedIds),
              isNotNull(financeAdministrations.endedOn),
              isNull(financeDossiers.setAsideAt),
              isNull(financeDossiers.privateAt),
              isNull(financeDossiers.receipt),
              isNull(financeDossiers.arrivedOn),
              notInArray(financeDossiers.status, SETTLED),
              sql`${financeDossiers.routing}->>'decision' = 'assigned'`,
              sql`${financeDossiers.routing}->>'rule' not in ('person', 'assistant')`,
              sql`(${financeDossiers.fields}->>'issueDate' is null or ${financeDossiers.fields}->>'issueDate' > ${financeAdministrations.endedOn}::text)`,
              sql`not exists (select 1 from jsonb_each(${financeDossiers.evidence}) e where e.value->>'source' in ('person', 'assistant'))`,
            ),
          )
          .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
          .limit(ROUTE_AGAIN_MAX)
          .then((list) => list.map((x) => x.dossier)),
  ]);
  const rows = [...waitingRows, ...stoppedRows].slice(0, ROUTE_AGAIN_MAX);
  done.looked = rows.length;
  if (rows.length === 0) return done;
  const actorId = await financePrincipal.ensure(services, burrowId);
  for (const row of rows) {
    try {
      // Read first, so a round where nothing changed writes nothing; the command reads it again under its lock.
      if (same(await routingNow(services.db, row, admins), row.routing)) continue;
      const res = await services.pipeline.commit(
        financeRouteAgain,
        { dossierId: row.id },
        { burrowId, actorId },
      );
      if (res.status !== 'ok') continue;
      done.changed++;
      if (res.result.moved) done.moved++;
    } catch (err) {
      services.log.warn(
        { err: loggedError(err), dossierId: row.id },
        'finance: a waiting dossier wasn’t routed again',
      );
    }
  }
  if (done.changed > 0) services.log.info(done, 'finance: waiting dossiers routed again');
  return done;
}

/** Routes the waiting dossiers of every box with Finance on again: the hourly round, first soon after a start. */
export async function routeWaitingAgainEverywhere(services: Services, signal?: AbortSignal): Promise<number> {
  const boxes = await services.db
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(eq(financeModule.enabled, true));
  let moved = 0;
  for (const { burrowId } of boxes) {
    if (signal?.aborted) break;
    moved += (await routeWaitingAgain(services, burrowId)).moved;
  }
  return moved;
}

/**
 * After the change commits, routes the burrow's waiting dossiers again on Finance's serial lane. A round where nothing
 * changed only reads, so a few changes in a row cost little.
 */
export function routeWaitingAgainAfter(ctx: Pick<ApplyContext, 'background' | 'services' | 'burrow'>): void {
  const services = ctx.services;
  const burrowId = ctx.burrow.id;
  ctx.background(
    'finance waiting dossiers routed again',
    async () => {
      await routeWaitingAgain(services, burrowId);
    },
    `finance-hook:${burrowId}`,
  );
}
