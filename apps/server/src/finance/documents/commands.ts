/**
 * What the owner does with a dossier (docs/architecture/finance.md): correct its fields, choose its administration,
 * and the dossier's actions (ready, not an invoice, private, a duplicate or not, link a credit note, reopen). Each answers the
 * questions it settles and lets the dossier carry on: a dossier that has everything becomes `ready` and goes to
 * booking. Every change carries `expectedVersion`; a stale device gets `stale` with the dossier as it is now.
 */
import {
  type DossierKind,
  type DossierStatus,
  type FieldEvidence,
  FinanceAdministrationId,
  FinanceDossierActBody,
  FinanceDossierFieldsBody,
  FinanceDossierId,
  type FinanceRouting,
  type InvoiceFields,
  type JsonValue,
  type RoutingRule,
} from '@whombat/core';
import {
  applyAiSuggestions,
  hasUnconfirmedAiFields,
  isFxRate,
  normalizeInvoiceNumber,
  openReceiptDay,
  ourParty,
  routedAdministration,
  withoutAiSuggestions,
} from '@whombat/core/finance';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Tx } from '../../db/client';
import {
  financeAdministrations,
  financeCounterparties,
  financeDocumentSources,
  financeDossierDocuments,
  financeDossiers,
  financeProposals,
} from '../../db/schema/index';
import { badRequest, notFound } from '../../lib/errors';
import { dossierNeedsAutoAiRead } from '../ai-reading/commands';
import { askDossierAct, askRoute } from '../assistant/cards';
import { draftAtOwnersRate } from '../booking/dossiers';
import { creditItem, postingBounds } from '../booking/facts';
import { fxRefusal } from '../booking/fx-refusal';
import { dayIn } from '../dates';
import { emitFinanceHook } from '../hooks';
import { financeCommand, financeError, publishFinanceChanged, staleError } from '../module';
import { receiptDecidedAgain, shopMoved } from '../receipts/decide';
import { followReceiptPayment, withoutLine } from '../receipts/follow';
import { receiptRefusal } from '../receipts/refusals';
import { untypedReceiptUpload } from '../receipts/untyped';
import { routeFor, routingAdministrations, sourceHints } from '../routing/facts';
import {
  closeCopyQuestions,
  copyOutcome,
  oneNumberPair,
  ownBusiness,
  recordPersonsCopy,
  recordPersonsNotCopy,
} from './copies';
import { keptInOldDecimals } from './currency';
import { checkFieldSources, FieldSource, sourceOf } from './field-sources';
import { dossierSources, invoiceFacts, meantForDossier } from './intake';
import {
  counterpartyFor,
  creditedInvoice,
  fieldsKey,
  linkFits,
  linkWaitingCreditNotes,
  liveTwins,
  type PlanOptions,
} from './plan';
import { closeQuestions, openQuestionsOf } from './questions';
import { routed, saveDossier, wentLive } from './save';
import { areTwins, isSameKindNumberedTwin, NOT_LIVE_DOSSIER_STATUSES, recordAcceptedTwinPair } from './twins';
import { type DossierRow, isSetAside, toFinanceDossier } from './views';

/** The dossier, locked for this change, or not found. */
export async function lockDossier(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow'>,
  id: string,
): Promise<DossierRow> {
  const [row] = await tx
    .select()
    .from(financeDossiers)
    .where(and(eq(financeDossiers.id, id), eq(financeDossiers.burrowId, ctx.burrow.id)))
    .for('update');
  if (!row) throw notFound('Dossier');
  return row;
}

/** A change against another version than the dossier's: refused with the dossier as it is now. */
export async function expectVersion(tx: Tx, row: DossierRow, expected: number): Promise<void> {
  if (row.version !== expected) throw staleError((await toFinanceDossier(tx, row)) as unknown as JsonValue);
}

function refuseBooked(row: DossierRow): void {
  if (row.status === 'booked')
    throw financeError('in_use', 'This invoice is booked. Reverse its entry before changing it.');
}

const HAS_DRAFT = 'This invoice has a booking draft. Reject the draft first.';

/**
 * A change to a dossier that may hold a draft booking: the draft must not outlive it, or it would post what the dossier
 * no longer is, in the business it may have left. A draft Whombat made by itself is superseded here, in the same
 * transaction (booking drafts again once the dossier is ready); one the owner or the assistant made is theirs, so the
 * change waits until they reject it. Tells the owner's apps when a draft went.
 */
export async function letDraftGo(tx: Tx, ctx: ApplyContext, row: DossierRow, ownerId: string): Promise<void> {
  refuseBooked(row);
  const live = await tx
    .select({ id: financeProposals.id, status: financeProposals.status, madeBy: financeProposals.madeBy })
    .from(financeProposals)
    .where(
      and(eq(financeProposals.dossierId, row.id), inArray(financeProposals.status, ['draft', 'approved'])),
    );
  if (live.length === 0) return;
  if (live.some((p) => p.status !== 'draft' || p.madeBy !== 'rule'))
    throw financeError('has_draft', HAS_DRAFT);
  await tx
    .update(financeProposals)
    .set({ status: 'superseded', version: sql`${financeProposals.version} + 1`, updatedAt: ctx.now })
    .where(
      inArray(
        financeProposals.id,
        live.map((p) => p.id),
      ),
    );
  // A receipt's payment waited for this draft: it goes with it, until the receipt is drafted again.
  await followReceiptPayment(tx, ctx, row.id, ownerId);
  publishFinanceChanged(ctx, ownerId, row.adminId, ['proposals', 'bank']);
}

/** The kinds whose other side is the one who sent the owner the invoice: what they buy, or a kind not told. */
function boughtKind(kind: string): boolean {
  return kind === 'other' || ourParty(kind as DossierKind) === 'buyer';
}

/** Marks suppliers as having sent the owner a private invoice, or takes the mark off. */
export async function markPrivate(
  tx: Tx,
  ctx: ApplyContext,
  ids: readonly string[],
  on: boolean,
): Promise<void> {
  if (ids.length === 0) return;
  await tx
    .update(financeCounterparties)
    .set({ privateAt: on ? ctx.now : null, updatedAt: ctx.now })
    .where(
      and(
        eq(financeCounterparties.burrowId, ctx.burrow.id),
        inArray(financeCounterparties.id, [...ids]),
        on ? isNull(financeCounterparties.privateAt) : isNotNull(financeCounterparties.privateAt),
      ),
    );
}

/** Who made a change, as evidence and routing say it. */
const madeBy = (ctx: Pick<ApplyContext, 'actor'>) => (ctx.actor.kind === 'person' ? 'person' : 'assistant');

const today = (ctx: Pick<ApplyContext, 'now' | 'burrow'>) => dayIn(ctx.now, ctx.burrow.timeZone);

/** A dossier's documents' sources meant for a dossier: what routing may use besides the fields. */
async function hintsOf(tx: Tx, dossierId: string) {
  const docs = await tx
    .select({ id: financeDossierDocuments.documentId })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.dossierId, dossierId));
  if (docs.length === 0) return sourceHints([]);
  const sources = await tx
    .select({ source: financeDocumentSources.source, sourceRef: financeDocumentSources.sourceRef })
    .from(financeDocumentSources)
    .where(
      inArray(
        financeDocumentSources.documentId,
        docs.map((d) => d.id),
      ),
    );
  return sourceHints(sources.filter(meantForDossier));
}

/** Every leaf of a set of fields by its path (`buyer.vatId`, `vat.0.base`), for telling what a person changed. */
export function fieldLeaves(fields: InvoiceFields): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (value: unknown, path: string) => {
    if (
      value !== null &&
      typeof value === 'object' &&
      !(path === 'buyer.address' || path === 'supplier.address')
    ) {
      for (const [key, inner] of Object.entries(value as Record<string, unknown>))
        walk(inner, path ? `${path}.${key}` : key);
      return;
    }
    // An address is one value; stored fields come back with their keys in the database's order, so they are compared
    // in one order.
    out.set(
      path,
      JSON.stringify(value ?? null, (_, v: unknown) =>
        v !== null && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(
              Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
            )
          : v,
      ),
    );
  };
  walk(fields, '');
  return out;
}

/** The paths whose values differ, and those that are gone. */
export function changedPaths(
  before: InvoiceFields,
  after: InvoiceFields,
): { changed: string[]; gone: string[] } {
  const a = fieldLeaves(before);
  const b = fieldLeaves(after);
  const changed = [...b].filter(([path, value]) => a.get(path) !== value).map(([path]) => path);
  const gone = [...a.keys()].filter((path) => !b.has(path));
  return { changed, gone };
}

/** The fields a typed receipt's VAT was decided from: they change only by typing the receipt again. */
const RECEIPT_AMOUNTS = /^(totalNet|totalVat|totalGross|amountDue|vat|lines|currency)(\.|$)/;

/**
 * A typed receipt's facts after a field edit, with the fields they book: they go when the dossier stops being a receipt;
 * its day and shop follow the fields (a day in a closed month marked again); its amounts are the receipt form's, so an
 * edit of them is refused; a VAT number or address that places its shop elsewhere decides its VAT again.
 */
async function receiptAfterEdit(
  tx: Tx,
  row: DossierRow,
  kind: DossierKind,
  fields: InvoiceFields,
  paths: readonly string[],
): Promise<{ receipt: DossierRow['receipt']; fields: InvoiceFields }> {
  const receipt = row.receipt;
  if (!receipt || kind !== 'receipt') return { receipt: null, fields };
  if (paths.some((p) => RECEIPT_AMOUNTS.test(p))) throw receiptRefusal('receipt_typed');
  const date = fields.issueDate ?? receipt.date;
  const shop = fields.supplier.name?.trim() || receipt.shop;
  const moved = row.adminId !== null && shopMoved(row.fields, fields);
  if (date === receipt.date && shop === receipt.shop && !moved) return { receipt, fields };
  // A shop moved abroad, or a receipt moved to a day of another VAT scheme, has its VAT decided again.
  const decided =
    row.adminId && (moved || date !== receipt.date)
      ? await receiptDecidedAgain(tx, row.adminId, receipt, fields)
      : { receipt, fields };
  const closed = row.adminId
    ? (await postingBounds(tx, [row.adminId])).get(row.adminId)?.closedMonths
    : undefined;
  const late = openReceiptDay(date, closed ?? new Set()) !== date;
  const checks = decided.receipt.checks.filter((c) => c !== 'late_month');
  return {
    receipt: { ...decided.receipt, date, shop, checks: late ? [...checks, 'late_month'] : checks },
    fields: decided.fields,
  };
}

/** The refusal of a second live invoice with one supplier, kind and number, naming the one that has them. */
function sameNumber(other: Pick<DossierRow, 'id' | 'fields'>) {
  const named = [other.fields.invoiceNumber, other.fields.issueDate].filter(Boolean).join(' of ');
  return financeError(
    'duplicate_number',
    `Another invoice here${named ? ` (${named})` : ''} has the same supplier and number. Change the number first.`,
    { dossierId: other.id },
  );
}

/**
 * Refuses `next`, the copy `row` about to be an invoice of its own, while another live invoice where it sits now or
 * where it goes has its supplier, kind and number (one waiting for its business would be placed beside it). The payment
 * receipt of its mail that may give way doesn't block it: planning it makes that receipt its copy in the same change
 * (the plan is asked here, so the two always agree).
 */
async function refuseSameNumber(tx: Tx, row: DossierRow, next: DossierRow): Promise<void> {
  const blocking = new Map<string, DossierRow>();
  for (const adminId of new Set([row.adminId, next.adminId]))
    for (const twin of await liveTwins(tx, { ...next, adminId }))
      if (isSameKindNumberedTwin(next, twin)) blocking.set(twin.id, twin);
  const [first] = blocking.values();
  if (!first) return;
  const outcome = blocking.size === 1 ? await copyOutcome(tx, next, { settles: true }) : null;
  if (outcome?.kind === 'displaces' && outcome.takesPlace && outcome.receipt.id === first.id) return;
  throw sameNumber(first);
}

export const financeUpdateDossierFields = financeCommand({
  name: 'finance_update_dossier_fields',
  schema: FinanceDossierFieldsBody.extend({
    dossierId: FinanceDossierId,
    /** Per changed path, where its value was read (the assistant's); a path without one has none. */
    sources: z.record(z.string().max(60), FieldSource).optional(),
  }),
  // Fields book nothing: the assistant fills them in without a card, each marked as its own.
  assistant: 'direct',
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockDossier(tx, ctx, input.dossierId);
    await expectVersion(tx, row, input.expectedVersion);
    refuseBooked(row);
    const sources = input.sources ?? {};
    const kind = input.kind ?? (row.kind as DossierKind);
    // An app from before the supply date sends the fields without it: the date read from the document stays.
    const given =
      input.fields.supplyDate === undefined && row.fields.supplyDate !== undefined
        ? { ...input.fields, supplyDate: row.fields.supplyDate }
        : input.fields;
    const { changed, gone } = changedPaths(row.fields, given);
    const kindChanged = kind !== row.kind;
    const source = madeBy(ctx);
    // The owner saved the fields with what AI suggested in view: the suggestions are settled, as they took them or
    // changed them (what they sent is theirs). A receipt's suggestion is settled only by typing the receipt.
    const confirmingAi =
      source === 'person' &&
      input.confirmAi === true &&
      ((row.aiRead?.suggested?.length ?? 0) > 0 || (row.aiRead?.suggestedVat?.length ?? 0) > 0);
    if (changed.length === 0 && gone.length === 0 && !kindChanged && !row.problem && !confirmingAi)
      return toFinanceDossier(tx, row);
    // Amounts are in the currency's decimals: another currency with other decimals and the same amounts would read
    // each of them anew. Whoever corrects the currency gives every amount with it, moved or given anew.
    if (keptInOldDecimals(row.fields, given))
      throw badRequest(
        'The amounts are in the old currency’s decimals: give them again with the new currency.',
      );
    // Each value the assistant sets says where it read it, and the words must be there.
    const leaves = fieldLeaves(given);
    await checkFieldSources(
      tx,
      row.id,
      sources,
      source === 'assistant' ? changed.filter((path) => leaves.get(path) !== 'null') : [],
    );
    const { receipt, fields } = await receiptAfterEdit(tx, row, kind, given, [...changed, ...gone]);
    await letDraftGo(tx, ctx, row, ownerId);

    const evidence: Record<string, FieldEvidence> = { ...row.evidence };
    const setHere = (path: string) => {
      // Set as a whole (`supplier`), its leaves (`supplier.name`) were read where it was.
      const from = sourceOf(sources, path);
      evidence[path] = {
        source,
        documentId: from?.documentId ?? null,
        page: from?.page ?? null,
        path: null,
        text: from?.text ?? null,
      };
    };
    for (const path of gone) delete evidence[path];
    for (const path of changed) if (path.length <= 60) setHere(path);
    // The kind is read from the document type: whoever changes the kind set that, as they set a field.
    if (kindChanged && !changed.includes('documentType')) setHere('documentType');

    const touches = (prefix: string) =>
      changed.some((p) => p.startsWith(prefix)) || gone.some((p) => p.startsWith(prefix));
    const theirSide = ourParty(kind) === 'supplier' ? 'buyer' : 'supplier';
    const counterpartyId =
      kindChanged || touches(`${theirSide}.`) || !row.counterpartyId
        ? await counterpartyFor(tx, ctx, kind, fields)
        : row.counterpartyId;

    let adminId = row.adminId;
    let routing = row.routing;
    const chosen = routing?.rule === 'person' || routing?.rule === 'assistant';
    const ourSide = ourParty(kind);
    const ourSideTouched = ourSide !== null && touches(`${ourSide}.`);
    // The day counts too: a business is compared with the VAT id it had on the invoice's day.
    const dayTouched = touches('issueDate');
    if (!chosen && (kindChanged || ourSideTouched || dayTouched || !adminId)) {
      const admins = await routingAdministrations(tx, ctx.burrow.id);
      const found = routeFor(kind, fields, admins, await hintsOf(tx, row.id));
      const to = routedAdministration(found);
      // Which business an invoice is for is the owner's to choose, on a card when the assistant asks: fields the
      // assistant filled in never move it, and the routing question stays open for that card.
      if (source === 'person' || to === row.adminId) {
        routing = found;
        adminId = to;
      } else if (row.adminId && found.reason !== 'no_evidence') {
        // They point away from the business it is in: it stays there, and the owner is asked which it is for.
        routing = {
          decision: 'ask',
          rule: null,
          evidence: found.evidence,
          candidates: [...new Set([row.adminId, ...found.candidates])].slice(0, 50),
          reason: 'conflict',
        };
      }
    }

    const nextAiRead =
      row.aiRead && confirmingAi
        ? { ...row.aiRead, suggested: [], suggestedVat: [], unconfirmedFields: [] }
        : row.aiRead;

    let next: DossierRow = {
      ...row,
      kind,
      fields,
      evidence,
      aiRead: nextAiRead,
      counterpartyId,
      invoiceNumberNorm: normalizeInvoiceNumber(fields.invoiceNumber),
      adminId,
      routing,
      problem: null,
      receipt,
      version: row.version + 1,
    };
    if (
      !row.relatedDossierId ||
      kindChanged ||
      counterpartyId !== row.counterpartyId ||
      changed.includes('creditedInvoiceNumber')
    )
      next = { ...next, relatedDossierId: await creditedInvoice(tx, next) };
    const saved = await saveDossier(tx, ctx, next, {
      ownerId,
      plan: { today: today(ctx), promote: true, duplicates: 'recheck' },
      settled: { by: ctx.actor.id, answer: { fields: true } },
      from: row.adminId,
      // Whom it is from, as they left it, is theirs.
      fillSupplier: !touches('supplier.'),
    });
    if (saved.row.adminId !== row.adminId) await routed(ctx, saved.row);
    await linkWaitingCreditNotes(tx, ctx, saved.row);
    return toFinanceDossier(tx, saved.row);
  },
});

export const financeRouteDossier = financeCommand({
  name: 'finance_route_dossier',
  schema: z.object({
    dossierId: FinanceDossierId,
    expectedVersion: z.number().int().min(1),
    administrationId: FinanceAdministrationId,
  }),
  assistant: askRoute,
  async apply(tx, ctx, input, { ownerId }) {
    const row = await lockDossier(tx, ctx, input.dossierId);
    await expectVersion(tx, row, input.expectedVersion);
    // A copy is in its invoice's business: it is placed only once it is reopened as an invoice of its own.
    if (row.status === 'duplicate')
      throw financeError('not_ready', 'This is a copy of another invoice. Reopen it first.');
    // One set aside as before the books stays put aside in any business: moved, it would wait in none of them.
    if (row.beforeStartAt !== null)
      throw financeError('not_ready', 'This document is from before the books began. Reopen it first.', {
        reason: 'before_start',
      });
    await letDraftGo(tx, ctx, row, ownerId);
    const [admin] = await tx
      .select({ id: financeAdministrations.id })
      .from(financeAdministrations)
      .where(
        and(
          eq(financeAdministrations.id, input.administrationId),
          eq(financeAdministrations.burrowId, ctx.burrow.id),
        ),
      );
    if (!admin) throw notFound('Administration');
    const rule: RoutingRule = madeBy(ctx);
    const routing: FinanceRouting = {
      decision: 'assigned',
      rule,
      evidence: [],
      candidates: [admin.id],
      reason: null,
    };
    let next: DossierRow = { ...row, adminId: admin.id, routing, version: row.version + 1 };
    if (!next.relatedDossierId) next = { ...next, relatedDossierId: await creditedInvoice(tx, next) };
    const saved = await saveDossier(tx, ctx, next, {
      ownerId,
      plan: { today: today(ctx), promote: true, duplicates: 'keep' },
      settled: { by: ctx.actor.id, answer: { administrationId: admin.id } },
      from: row.adminId,
    });
    await routed(ctx, saved.row);
    await linkWaitingCreditNotes(tx, ctx, saved.row);
    if (dossierNeedsAutoAiRead(saved.row))
      emitFinanceHook(ctx, 'dossierNeedsAiRead', { burrowId: ctx.burrow.id, dossierId: saved.row.id });
    return toFinanceDossier(tx, saved.row);
  },
});

/**
 * *Private* for one invoice, locked at its version: for none of the businesses, put aside, and out of the business it
 * was in (a household bill routed to a business by its address). Whombat's own draft of it goes in the same change; a
 * draft someone made waits until they reject it. The owner's own answer to it also marks its supplier
 * (`markSupplier`), so the supplier's next invoices by mail that name none of them are left alone (`leave-alone.ts`).
 * The same answer given to the supplier's other invoices at once doesn't: it puts those aside and nothing more, so it
 * never marks the supplier again after the owner took that back.
 */
export async function putAsidePrivate(
  tx: Tx,
  ctx: ApplyContext,
  row: DossierRow,
  ownerId: string,
  { markSupplier }: { markSupplier: boolean },
) {
  await letDraftGo(tx, ctx, row, ownerId);
  if (markSupplier && row.counterpartyId && boughtKind(row.kind))
    await markPrivate(tx, ctx, [row.counterpartyId], true);
  const saved = await saveDossier(
    tx,
    ctx,
    {
      ...row,
      adminId: null,
      version: row.version + 1,
      status: 'not_invoice',
      duplicateOf: null,
      setAsideAt: ctx.now,
      privateAt: ctx.now,
      beforeStartAt: null,
      receipt: withoutLine(row.receipt),
    },
    {
      ownerId,
      plan: { today: today(ctx), promote: true, duplicates: 'keep' },
      settled: { by: ctx.actor.id, answer: { action: 'private' } },
      from: row.adminId,
    },
  );
  return toFinanceDossier(tx, saved.row);
}

export const financeActOnDossier = financeCommand({
  name: 'finance_act_on_dossier',
  schema: z.object({
    dossierId: FinanceDossierId,
    act: FinanceDossierActBody,
    /** Whether the asking app shows what AI read (the session minor of AI reading on): its yes confirms that too. */
    seesAi: z.boolean().optional(),
  }),
  assistant: askDossierAct,
  async apply(tx, ctx, { dossierId, act: input, seesAi }, { ownerId }) {
    const row = await lockDossier(tx, ctx, dossierId);
    await expectVersion(tx, row, input.expectedVersion);
    const by = ctx.actor.id;
    const base: PlanOptions = { today: today(ctx), promote: true, duplicates: 'keep' };
    const save = (next: DossierRow, plan: Partial<PlanOptions>, answer: Record<string, JsonValue> | null) =>
      saveDossier(tx, ctx, next, {
        ownerId,
        plan: { ...base, ...plan },
        settled: answer ? { by, answer } : { by: null },
        from: row.adminId,
      });
    const bumped: DossierRow = { ...row, version: row.version + 1 };
    const open = await openQuestionsOf(tx, row.id);
    const answer = async (reasons: string[], said: Record<string, JsonValue>) =>
      closeQuestions(
        tx,
        ctx,
        open.filter((q) => reasons.includes(q.reason)),
        { by, answer: said },
      );
    // The person's answer to a copy question is kept after every decision before it, Finance's own too: theirs counts.
    const answerCopy = (said: Record<string, JsonValue>) =>
      closeCopyQuestions(tx, ctx, row.id, open, { by, answer: said });

    switch (input.action) {
      case 'ready': {
        // A rate the owner gives counts from the start: their credit note is measured at it, never at its invoice's.
        if (input.fxRate !== undefined && !isFxRate(input.fxRate)) throw fxRefusal('not_a_rate');
        const atRate = input.fxRate ? { atRate: input.fxRate } : {};
        await letDraftGo(tx, ctx, row, ownerId);
        if (row.status === 'not_invoice' || row.status === 'duplicate' || row.status === 'error')
          throw financeError('not_ready', 'Reopen it first.');
        // A yes from a place that doesn't show what AI read (To do's *Looks right*) never takes it.
        const aiWaits = hasUnconfirmedAiFields(row) && !!row.aiRead;
        const receiptWaits = row.kind === 'receipt' && !!row.aiRead?.receipt && !row.receipt;
        if (aiWaits && seesAi && !receiptWaits && input.confirmAi !== true)
          throw financeError('ai_unconfirmed', 'Check what AI read on the document’s page first.');
        if (!row.adminId) throw financeError('not_ready', 'Choose the business first.');
        // What AI read is the owner's to confirm, on the page that shows it: a receipt's through Type receipt (its
        // rules and VAT choices), a document's fields as Confirm fields shows them. An app from before AI reading
        // never saw them: its yes is for the fields it showed, and the suggestions are dropped.
        let confirmed: DossierRow = row;
        if (hasUnconfirmedAiFields(row) && row.aiRead) {
          if (ctx.actor.kind !== 'person')
            throw financeError('not_ready', 'Confirm the AI-read fields yourself first.');
          if (seesAi && receiptWaits)
            throw financeError('not_ready', 'Type the receipt first: it shows what AI read.');
          if (seesAi) {
            const applied = applyAiSuggestions(row.fields, row.evidence, row.aiRead, 'person', null);
            const theirSide = ourParty(row.kind as DossierKind) === 'supplier' ? 'buyer' : 'supplier';
            confirmed = {
              ...row,
              fields: applied.fields,
              evidence: applied.evidence,
              invoiceNumberNorm: normalizeInvoiceNumber(applied.fields.invoiceNumber),
              counterpartyId:
                !row.counterpartyId || applied.paths.some((p) => p.startsWith(`${theirSide}.`))
                  ? await counterpartyFor(tx, ctx, row.kind as DossierKind, applied.fields)
                  : row.counterpartyId,
            };
          }
          confirmed = { ...confirmed, aiRead: withoutAiSuggestions(row.aiRead) };
        }
        if (!confirmed.counterpartyId)
          throw financeError('not_ready', 'Fill in who the invoice is from or to first.');
        if (await untypedReceiptUpload(tx, row)) throw receiptRefusal('untyped_receipt');
        // The person checked the fields: what the checks found stays answered until the fields change.
        await answer(['check_fields', 'amounts_mismatch', 'unreadable'], {
          accepted: true,
          fieldsKey: fieldsKey(confirmed.fields),
        });
        // On a credit note asking about its link because its invoice has too little open, the owner's yes books it
        // there anyway. A link that can't settle it at all (another party or currency, no live invoice) stays asked.
        if (open.some((q) => q.reason === 'credit_link')) {
          const credited = await creditItem(tx, row, atRate);
          if (credited.link === 'ask' && credited.why === 'not_open')
            await answer(['credit_link'], { accepted: true, relatedDossierId: row.relatedDossierId });
        }
        const saved = await save(
          { ...confirmed, version: row.version + 1, problem: null },
          { promote: true, fxRate: input.fxRate },
          null,
        );
        if (!input.fxRate) return toFinanceDossier(tx, saved.row);
        return toFinanceDossier(
          tx,
          await draftAtOwnersRate(tx, ctx, saved.row, input.fxRate, ownerId, madeBy(ctx)),
        );
      }
      case 'not_invoice': {
        // Whombat's own draft goes with it; one someone made waits until they reject it.
        await letDraftGo(tx, ctx, row, ownerId);
        // Set aside, a receipt lets the bank line it was added to go.
        const saved = await save(
          {
            ...bumped,
            status: 'not_invoice',
            duplicateOf: null,
            beforeStartAt: null,
            receipt: withoutLine(row.receipt),
          },
          {},
          {
            action: 'not_invoice',
          },
        );
        return toFinanceDossier(tx, saved.row);
      }
      case 'private':
        return putAsidePrivate(tx, ctx, row, ownerId, { markSupplier: true });
      case 'duplicate': {
        await letDraftGo(tx, ctx, row, ownerId);
        if (input.of === row.id) throw financeError('not_ready', 'A dossier can’t be a duplicate of itself.');
        const [of] = await tx
          .select({
            id: financeDossiers.id,
            duplicateOf: financeDossiers.duplicateOf,
            adminId: financeDossiers.adminId,
          })
          .from(financeDossiers)
          .where(and(eq(financeDossiers.id, input.of), eq(financeDossiers.burrowId, ctx.burrow.id)));
        if (!of) throw notFound('Dossier');
        // A copy of an invoice is in the business the invoice is in (or still waits to be placed). One Finance asks
        // about in another business moves there with the person's yes.
        const asked = row.duplicateOf === of.id && open.some((q) => q.reason === 'possible_duplicate');
        const across = !!row.adminId && !!of.adminId && row.adminId !== of.adminId;
        if (across && !asked) throw financeError('not_ready', 'That invoice is in another business.');
        // A duplicate of a duplicate points to the original.
        const original = of.duplicateOf && of.duplicateOf !== row.id ? of.duplicateOf : of.id;
        // The person's word is kept, also without a question to answer, so the copy stays theirs.
        const said = await answerCopy({ duplicate: true });
        if (said.length === 0) await recordPersonsCopy(tx, ctx, bumped, original, by);
        const saved = await save(
          {
            ...bumped,
            status: 'duplicate',
            duplicateOf: original,
            beforeStartAt: null,
            receipt: withoutLine(row.receipt),
            ...(across ? { adminId: of.adminId } : {}),
          },
          { duplicates: 'confirmed' },
          null,
        );
        return toFinanceDossier(tx, saved.row);
      }
      case 'not_duplicate':
      case 'reopen': {
        if (input.action === 'reopen' && isSetAside(row)) {
          // It was put aside and the owner says it is an invoice of theirs: it is read as one now, as it would have
          // been on arrival, and its sender is one Finance knows from here on. One the owner called private brings its
          // supplier's invoices back too.
          const facts = await invoiceFacts(tx, ctx, row.fields, await dossierSources(tx, row.id));
          if (row.privateAt) {
            const suppliers = [row.counterpartyId, facts.counterpartyId].filter((id): id is string => !!id);
            await markPrivate(tx, ctx, suppliers, false);
          }
          let next: DossierRow = {
            ...bumped,
            ...facts,
            status: 'new',
            duplicateOf: null,
            setAsideAt: null,
            privateAt: null,
            beforeStartAt: null,
          };
          next = { ...next, relatedDossierId: await creditedInvoice(tx, next) };
          const saved = await save(next, { promote: true, duplicates: 'keep' }, null);
          await linkWaitingCreditNotes(tx, ctx, saved.row);
          return toFinanceDossier(tx, saved.row);
        }
        await letDraftGo(tx, ctx, row, ownerId);
        // Record the accepted twin pair before re-checking twins or planning again (also when *Duplicate* already
        // closed the question, or on *Reopen*). Never overrides two numbered documents of the same kind: those are
        // refused also while the copy waits for a business, where it would only be settled as the copy again.
        if (row.status === 'duplicate' && row.duplicateOf) {
          const [target] = await tx
            .select()
            .from(financeDossiers)
            .where(and(eq(financeDossiers.id, row.duplicateOf), eq(financeDossiers.burrowId, ctx.burrow.id)));
          if (target && oneNumberPair(row, target)) throw sameNumber(target);
          if (
            target &&
            !NOT_LIVE_DOSSIER_STATUSES.includes(target.status as DossierStatus) &&
            areTwins(row, target) &&
            !isSameKindNumberedTwin(row, target)
          ) {
            await recordAcceptedTwinPair(tx, ctx, row, target);
          }
        }
        // As an invoice of its own again it goes where its own routing puts it: the business it followed its original
        // into was nobody's choice for it.
        const status = row.status === 'error' ? 'error' : 'needs_review';
        const next: DossierRow = {
          ...bumped,
          status,
          duplicateOf: null,
          beforeStartAt: null,
          ...(row.status === 'duplicate' ? { adminId: ownBusiness(row) } : {}),
        };
        // Every live invoice there with its supplier, kind and number keeps it from going live, unless it is the
        // payment receipt of its mail that may give way to it: then it does, in this same change.
        if (row.status === 'duplicate') await refuseSameNumber(tx, row, next);
        if (row.status === 'duplicate' && row.duplicateOf) {
          // The owner's word is kept, also when Finance had settled it without a question: the two are never settled
          // as one again by themselves.
          const said = await answerCopy({ duplicate: false, of: row.duplicateOf });
          if (said.length === 0) await recordPersonsNotCopy(tx, ctx, bumped, row.duplicateOf, by);
        }
        const saved = await save(
          next,
          { promote: input.action === 'not_duplicate', duplicates: 'recheck' },
          null,
        );
        // A copy that goes live, in its own business or where it was, is treated as any that goes live.
        if (row.status === 'duplicate' && saved.row.status !== 'duplicate')
          await wentLive(tx, ctx, saved.row, row.adminId);
        else if (saved.row.status !== 'duplicate') await linkWaitingCreditNotes(tx, ctx, saved.row);
        return toFinanceDossier(tx, saved.row);
      }
      case 'link': {
        await letDraftGo(tx, ctx, row, ownerId);
        let related: string | null = null;
        if (input.relatedDossierId) {
          if (input.relatedDossierId === row.id)
            throw financeError('not_ready', 'A dossier can’t be linked to itself.');
          const [other] = await tx
            .select({ id: financeDossiers.id, kind: financeDossiers.kind, adminId: financeDossiers.adminId })
            .from(financeDossiers)
            .where(
              and(
                eq(financeDossiers.id, input.relatedDossierId),
                eq(financeDossiers.burrowId, ctx.burrow.id),
              ),
            );
          if (!other) throw notFound('Dossier');
          if (!linkFits(row, other))
            throw financeError(
              'not_ready',
              'A credit note links to an invoice of its own kind (bought or sold) in its own business.',
            );
          related = other.id;
        }
        // A credit note that waited only for its link carries on once the link fits; any other dossier keeps waiting
        // for the owner's own yes.
        const saved = await save(
          { ...bumped, relatedDossierId: related },
          { promote: open.some((q) => q.reason === 'credit_link') },
          { relatedDossierId: related },
        );
        return toFinanceDossier(tx, saved.row);
      }
    }
  },
});

export const FINANCE_DOSSIER_COMMANDS = [
  financeUpdateDossierFields,
  financeRouteDossier,
  financeActOnDossier,
];
