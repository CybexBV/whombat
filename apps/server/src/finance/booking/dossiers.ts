/**
 * Draft bookings from ready dossiers (docs/architecture/finance.md). When the documents part says dossiers are ready
 * (`dossiersReady`: checked fields and a known administration), each gets a draft built by core's
 * `buildInvoiceProposal` from its fields, with the counterparty's default account and VAT code in that administration
 * (or that account's own VAT code). Without a default account the draft books on the suspense account with VAT code
 * `review`, so it can't be approved before the owner chooses. The draft is stored as made by a rule and the dossier
 * becomes `proposed`; approving the draft makes it `booked`. A credit note linked to its invoice books on that invoice's
 * open item; one whose link can't settle it is handed back to the documents part, which asks the owner.
 *
 * Running twice drafts nothing new: only a `ready` dossier gets a draft, and the draft makes it `proposed`. A draft the
 * owner or the assistant made is never replaced by a rule's. A ready dossier a restart (or the switch) left without its
 * draft gets it when the server starts and when Finance is turned on (`draftStrandedDossiers`).
 */
import type { VatFiling } from '@whombat/core';
import { type BookingMissing, buildInvoiceProposal, type FxChoice, vatSchemeOn } from '@whombat/core/finance';
import { and, asc, desc, eq, inArray, isNotNull, notExists, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeDossierDocuments,
  financeDossiers,
  financeModule,
  financeProposals,
} from '../../db/schema/index';
import { badRequest } from '../../lib/errors';
import type { Services } from '../../services';
import { dayIn } from '../dates';
import { saveDossier } from '../documents/save';
import { dossierUsesDossierKey } from '../documents/twins';
import { onFinanceHook } from '../hooks';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import { creditedInvoiceBooking, loadAdminVatSchemes } from '../vat-schemes';
import type { ProposalRow } from '../views';
import { type DraftProposalInput, storeDraftProposal } from './drafts';
import { bookingChart, bookingCounterparty, creditItem, keptTildeKey } from './facts';

export type DossierRow = typeof financeDossiers.$inferSelect;

/** Dossiers per command: each takes a few reads and two writes, so a chunk stays well under a second. */
const CHUNK = 50;

const PURCHASE_KINDS: ReadonlySet<string> = new Set(['purchase_invoice', 'receipt', 'purchase_credit_note']);

/** Which of a dossier's documents a booking line points to as its evidence. */
const EVIDENCE_ORDER = ['original', 'ubl', 'pdf', 'copy', 'attachment'] as const;

async function evidenceDocument(tx: Tx, dossierId: string): Promise<string | null> {
  const docs = await tx
    .select({ documentId: financeDossierDocuments.documentId, role: financeDossierDocuments.role })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.dossierId, dossierId));
  docs.sort((a, b) => EVIDENCE_ORDER.indexOf(a.role) - EVIDENCE_ORDER.indexOf(b.role));
  return docs[0]?.documentId ?? null;
}

/**
 * Builds the draft of one dossier with an administration, without storing it. `missing` says why none could be built
 * (no issue date, no amounts, an account role the chart lacks, a foreign currency without a rate). `fx` is the rate of
 * an invoice in another currency than the books', which only the owner gives.
 */
export async function buildDossierDraft(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  dossier: DossierRow,
  madeBy: ProposalRow['madeBy'],
  fx: FxChoice | null = null,
): Promise<{ draft: DraftProposalInput } | { missing: BookingMissing[] }> {
  if (!dossier.adminId) return { missing: ['kind'] };
  // A credit note's link decides which invoice it reduces; one that can't settle safely is never drafted on the number
  // the credit note names instead.
  const credited = await creditItem(tx, dossier);
  if (credited.link === 'ask') return { missing: ['credit_link'] };
  const chart = await bookingChart(tx, ctx.burrow.id, dossier.adminId);
  const counterparty = await bookingCounterparty(tx, chart, dossier.counterpartyId);
  const [useDossierKey, kept, schemes, creditedBooking] = await Promise.all([
    dossierUsesDossierKey(tx, dossier),
    keptTildeKey(tx, dossier),
    loadAdminVatSchemes(tx, chart.administration),
    dossier.kind === 'purchase_credit_note' ? creditedInvoiceBooking(tx, dossier) : Promise.resolve(null),
  ]);
  const issueDay = dossier.fields.issueDate;
  const schemeOnIssue = issueDay
    ? vatSchemeOn(schemes, issueDay, (chart.administration.vatFiling as VatFiling | null) ?? null)
    : null;
  const purchaseMode =
    dossier.kind === 'purchase_credit_note'
      ? creditedBooking === 'gross'
        ? ('gross' as const)
        : creditedBooking === 'reverse_charge_no_input'
          ? ('reverse_charge_no_input' as const)
          : ('standard' as const)
      : undefined;
  const built = buildInvoiceProposal({
    kind: dossier.kind as Parameters<typeof buildInvoiceProposal>[0]['kind'],
    fields: dossier.fields,
    accounts: chart.booking,
    baseCurrency: chart.administration.baseCurrency,
    counterparty,
    documentId: await evidenceDocument(tx, dossier.id),
    fx,
    dossierId: dossier.id,
    useDossierKey,
    keptTildeKey: kept,
    vatScheme: schemeOnIssue,
    ...(purchaseMode !== undefined ? { purchaseMode } : {}),
    ...(credited.link === 'item' ? { creditedItemRef: credited.itemRef } : {}),
  });
  if (!built.ok) return { missing: built.missing };
  let lines = built.lines;
  if (built.notes.includes('fallback_account')) {
    // On the suspense account the owner still has to choose where it goes, and its VAT with it.
    const suspense = chart.role('suspense')?.code;
    lines = lines.map((l) =>
      l.accountCode === suspense && l.vatBase !== null ? { ...l, vatCode: 'review' as const } : l,
    );
  }
  return {
    draft: {
      burrowId: ctx.burrow.id,
      adminId: dossier.adminId,
      kind: built.kind,
      entryDate: built.entryDate,
      description: built.description,
      lines,
      madeBy,
      origin: null,
      linesBy: 'rule',
      dossierId: dossier.id,
      counterpartyId: built.counterpartyId,
      invoiceNumber: built.invoiceNumber,
      // A purchase's VAT is drafted by the scheme of its document's day: a later change of that day's scheme, or a
      // move of the draft to a day of another, leaves a draft that no longer fits.
      vatSetUnder:
        issueDay && PURCHASE_KINDS.has(dossier.kind) ? { scheme: schemeOnIssue, day: issueDay } : null,
    },
  };
}

/**
 * Builds and stores the draft of one dossier with an administration (`buildDossierDraft`), making the dossier
 * `proposed`.
 */
export async function draftFromDossier(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  dossier: DossierRow,
  madeBy: ProposalRow['madeBy'],
  fx: FxChoice | null = null,
): Promise<{ proposal: ProposalRow } | { missing: BookingMissing[] }> {
  const out = await buildDossierDraft(tx, ctx, dossier, madeBy, fx);
  if ('missing' in out) return out;
  const proposal = await storeDraftProposal(tx, out.draft, ctx.now);
  await setDossierStatus(tx, dossier, 'proposed', ctx.now);
  return { proposal };
}

/**
 * Propose booking with the owner's rate: booking drafts nothing for an invoice in another currency than the books'
 * without one, so the owner's press drafts it at once (the rate is given, `manual`). The draft is the owner's own, or
 * the assistant's when the yes was to its card, which named the rate. The dossier as it is afterwards; still `ready`
 * when the draft can't be made (what else it lacks shows as before).
 */
export async function draftAtOwnersRate(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now' | 'emit' | 'publish'>,
  dossier: DossierRow,
  rate: string,
  ownerId: string,
  madeBy: 'person' | 'assistant',
): Promise<DossierRow> {
  if (!dossier.adminId || dossier.status !== 'ready') return dossier;
  if (!(Number(rate) > 0)) throw badRequest('The rate must be above zero.');
  const out = await draftFromDossier(tx, ctx, dossier, madeBy, { rate, source: 'manual' });
  if ('missing' in out) return dossier;
  await ctx.emit({
    type: 'finance.drafts_made',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      source: 'dossiers',
      administrationIds: [dossier.adminId],
      proposalIds: [out.proposal.id],
      drafts: 1,
      skipped: 0,
    },
  });
  publishFinanceChanged(ctx, ownerId, dossier.adminId, ['proposals', 'dossiers']);
  const [now] = await tx.select().from(financeDossiers).where(eq(financeDossiers.id, dossier.id));
  return now ?? dossier;
}

/** Moves a dossier to a status, raising its version (a device that showed it sees it changed). */
export async function setDossierStatus(
  tx: Tx,
  dossier: Pick<DossierRow, 'id' | 'status'>,
  status: DossierRow['status'],
  now: Date,
): Promise<void> {
  if (dossier.status === status) return;
  await tx
    .update(financeDossiers)
    .set({ status, version: sql`${financeDossiers.version} + 1`, updatedAt: now })
    .where(eq(financeDossiers.id, dossier.id));
}

export const financeDraftDossiers = financeCommand({
  name: 'finance_draft_dossiers',
  schema: z.object({ dossierIds: z.array(z.string().min(1).max(64)).min(1).max(CHUNK) }),
  async apply(tx, ctx, input, { ownerId }) {
    const rows = await tx
      .select()
      .from(financeDossiers)
      .where(and(eq(financeDossiers.burrowId, ctx.burrow.id), inArray(financeDossiers.id, input.dossierIds)))
      .for('update');
    // A draft the owner or the assistant made stays theirs.
    const live = await tx
      .select({ dossierId: financeProposals.dossierId, madeBy: financeProposals.madeBy })
      .from(financeProposals)
      .where(
        and(inArray(financeProposals.dossierId, input.dossierIds), eq(financeProposals.status, 'draft')),
      );
    const ownDraft = new Set(live.filter((p) => p.madeBy !== 'rule').map((p) => p.dossierId));
    const made: { dossierId: string; proposalId: string; adminId: string }[] = [];
    let skipped = 0;
    for (const dossier of rows) {
      if (dossier.status !== 'ready' || !dossier.adminId || ownDraft.has(dossier.id)) {
        skipped++;
        continue;
      }
      const out = await draftFromDossier(tx, ctx, dossier, 'rule');
      if ('missing' in out) {
        // What the invoice it is linked to became since it was ready (paid, moved, set aside) makes the dossier ask,
        // rather than sit ready without a draft.
        if (out.missing.includes('credit_link'))
          await saveDossier(
            tx,
            ctx,
            { ...dossier, version: dossier.version + 1 },
            {
              ownerId,
              plan: { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'keep' },
              settled: { by: null },
              from: dossier.adminId,
            },
          );
        skipped++;
        continue;
      }
      made.push({ dossierId: dossier.id, proposalId: out.proposal.id, adminId: dossier.adminId });
    }
    skipped += input.dossierIds.length - rows.length;
    if (made.length > 0) {
      const admins = [...new Set(made.map((m) => m.adminId))];
      await ctx.emit({
        type: 'finance.drafts_made',
        kind: 'System',
        text: null,
        where: null,
        payload: {
          source: 'dossiers',
          administrationIds: admins,
          proposalIds: made.map((m) => m.proposalId),
          drafts: made.length,
          skipped,
        },
      });
      for (const admin of admins) publishFinanceChanged(ctx, ownerId, admin, ['proposals', 'dossiers']);
    }
    return { made, skipped };
  },
});

/** The `dossiersReady` listener: drafts in chunks, signed by Finance's signer. */
export async function draftReadyDossiers(
  services: Services,
  event: { burrowId: string; dossierIds: string[] },
): Promise<{ drafts: number }> {
  if (event.dossierIds.length === 0) return { drafts: 0 };
  const signer = await financeSigner(services, event.burrowId);
  let drafts = 0;
  for (let i = 0; i < event.dossierIds.length; i += CHUNK) {
    const out = await services.pipeline.commit(
      financeDraftDossiers,
      { dossierIds: event.dossierIds.slice(i, i + CHUNK) },
      { burrowId: event.burrowId, actorId: signer },
    );
    if (out.status === 'ok') drafts += out.result.made.length;
  }
  return { drafts };
}

/** The most stranded dossiers one recovery looks at, so a box with many can't hold up the server's start. */
const STRANDED_MAX = 1000;

/**
 * Ready dossiers with a business and no draft, on boxes with Finance on (with `burrowId`, only that box's): what a
 * restart between a dossier becoming ready and booking drafting it left behind, or a hand-off the switch refused.
 * Each gets its draft on the box's hand-off queue. A dossier whose last draft the owner rejected, or whose entry was
 * reversed, is left alone: it waits for the owner, who asks for a new one with Propose booking.
 */
export async function draftStrandedDossiers(services: Services, burrowId?: string): Promise<number> {
  const p = financeProposals;
  const last = services.db
    .select({ status: p.status })
    .from(p)
    .where(eq(p.dossierId, financeDossiers.id))
    .orderBy(desc(p.createdAt), desc(p.id))
    .limit(1);
  const stranded = await services.db
    .select({ id: financeDossiers.id, burrowId: financeDossiers.burrowId })
    .from(financeDossiers)
    .innerJoin(financeModule, eq(financeModule.burrowId, financeDossiers.burrowId))
    .where(
      and(
        eq(financeModule.enabled, true),
        ...(burrowId ? [eq(financeDossiers.burrowId, burrowId)] : []),
        eq(financeDossiers.status, 'ready'),
        isNotNull(financeDossiers.adminId),
        // No proposal yet, or the last one went because the dossier changed (superseded): never one the owner
        // rejected, posted or still has.
        sql`coalesce((${last}), 'superseded') = 'superseded'`,
        notExists(
          services.db
            .select({ one: sql`1` })
            .from(p)
            .where(and(eq(p.dossierId, financeDossiers.id), inArray(p.status, ['draft', 'approved']))),
        ),
      ),
    )
    .orderBy(asc(financeDossiers.updatedAt), asc(financeDossiers.id))
    .limit(STRANDED_MAX);
  const byBurrow = new Map<string, string[]>();
  for (const d of stranded) byBurrow.set(d.burrowId, [...(byBurrow.get(d.burrowId) ?? []), d.id]);
  for (const [box, dossierIds] of byBurrow)
    services.background.serial(`finance-hook:${box}`, 'finance stranded dossiers', () =>
      draftReadyDossiers(services, { burrowId: box, dossierIds }),
    );
  return stranded.length;
}

export function listenForReadyDossiers(): () => void {
  return onFinanceHook('dossiersReady', async (services, event) => {
    await draftReadyDossiers(services, event);
  });
}
