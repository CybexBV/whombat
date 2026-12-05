/**
 * Draft bookings from ready dossiers (docs/architecture/finance.md). When the documents part says dossiers are ready
 * (`dossiersReady`: checked fields and a known administration), each gets a draft built by core's
 * `buildInvoiceProposal` from its fields, with the counterparty's default account and VAT code in that administration
 * (or that account's own VAT code). Without a default account the draft books on the suspense account with VAT code
 * `review`, so it can't be approved before the owner chooses. The draft is stored as made by a rule and the dossier
 * becomes `proposed`; approving the draft makes it `booked`. A credit note linked to its invoice books on that invoice's
 * open item; one whose link can't settle it is handed back to the documents part, which asks the owner.
 *
 * An invoice in another currency than the books' euros is drafted at the ECB's rate of its invoice date when the box
 * has one, and a credit note linked to its invoice at the rate the invoice holds (`fx/dossier-rate.ts`), the rate's ECB
 * day kept on the draft (`fxDate`), and drafted again when that rate moves (`fx/credit-redraft.ts`); without one it
 * waits for the owner's rate, and booking asks for the rates of its currency (`ratesWanted`).
 *
 * Running twice drafts nothing new: only a `ready` dossier gets a draft, and the draft makes it `proposed`. A draft the
 * owner or the assistant made is never replaced by a rule's. A ready dossier a restart (or the switch) left without its
 * draft gets it when the server starts and when Finance is turned on (`draftStrandedDossiers`).
 */
import type {
  BookingAccountRole,
  FinanceDate,
  FinanceNoDraftReason,
  FinanceSuggestedRate,
  ProposalLine,
  VatFiling,
} from '@whombat/core';
import {
  type BookingCounterparty,
  type BookingMissing,
  buildInvoiceProposal,
  convertMinor,
  currencyExponent,
  dutchRateCode,
  evidencedCountry,
  type FxChoice,
  fitsSupplierAccount,
  hasUnconfirmedAiFields,
  isFxRate,
  MoneyRangeError,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, asc, desc, eq, inArray, isNotNull, notExists, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  burrows,
  financeAdministrations,
  financeDossierDocuments,
  financeDossiers,
  financeModule,
  financeProposals,
  type VatSetUnder,
} from '../../db/schema/index';
import type { Services } from '../../services';
import { dayIn } from '../dates';
import { saveDossier } from '../documents/save';
import { dossierUsesDossierKey } from '../documents/twins';
import { redraftLinkedCredits } from '../fx/credit-redraft';
import { draftRate } from '../fx/dossier-rate';
import { receiptNeedsEcbFetch, receiptSuggestedRate } from '../fx/rates';
import { emitFinanceHook, onFinanceHook } from '../hooks';
import { financeCommand, publishFinanceChanged } from '../module';
import { financeSigner } from '../principal';
import { receiptDraftFacts } from '../receipts/draft';
import { followingReceipts, followReceiptPayment } from '../receipts/follow';
import { lateInvoiceEntryDate } from '../vat-filing/late';
import { creditedInvoiceBooking, loadAdminVatSchemes } from '../vat-schemes';
import type { ProposalRow } from '../views';
import { type DraftProposalInput, storeDraftProposal } from './drafts';
import { type BookingChart, bookingChart, bookingCounterparty, creditItem, keptTildeKey } from './facts';
import { fxRefusal } from './fx-refusal';

export type DossierRow = typeof financeDossiers.$inferSelect;

/** Dossiers per command: each takes a few reads and two writes, so a chunk stays well under a second. */
const CHUNK = 50;

const PURCHASE_KINDS: ReadonlySet<string> = new Set(['purchase_invoice', 'receipt', 'purchase_credit_note']);

/** The documents a supplier card's choice drafts: purchase invoices and their credit notes, never receipts or sales. */
export const CHOICE_KINDS: ReadonlySet<string> = new Set(['purchase_invoice', 'purchase_credit_note']);

/** A line's VAT at a Dutch rate above 0% that its own rate names: what an invoice states, kept on suspense. */
function keepsDutchRate(line: ProposalLine): boolean {
  return (
    (line.vatCode === 'nl_high' || line.vatCode === 'nl_low') && dutchRateCode(line.vatRate) === line.vatCode
  );
}

/** Whether the other party is placed in the Netherlands: a purchase's supplier shown to be, a sale's buyer not elsewhere. */
function isDutchParty(
  dossier: Pick<DossierRow, 'kind' | 'fields'>,
  counterparty: Pick<BookingCounterparty, 'vatId' | 'country'> | null,
): boolean {
  const sale = dossier.kind === 'sales_invoice' || dossier.kind === 'sales_credit_note';
  const country = evidencedCountry(sale ? dossier.fields.buyer : dossier.fields.supplier, counterparty);
  return sale ? !country || country === 'NL' : country === 'NL';
}

/** Which of a dossier's documents a booking line points to as its evidence. */
const EVIDENCE_ORDER = ['original', 'ubl', 'pdf', 'copy', 'attachment'] as const;

async function evidenceDocument(tx: Db | Tx, dossierId: string): Promise<string | null> {
  const docs = await tx
    .select({ documentId: financeDossierDocuments.documentId, role: financeDossierDocuments.role })
    .from(financeDossierDocuments)
    .where(eq(financeDossierDocuments.dossierId, dossierId));
  docs.sort((a, b) => EVIDENCE_ORDER.indexOf(a.role) - EVIDENCE_ORDER.indexOf(b.role));
  return docs[0]?.documentId ?? null;
}

/**
 * A dossier's draft as booking would make it now: its lines, the ECB day they hold, and the VAT scheme a purchase's VAT
 * was set under. Stores nothing.
 */
export type DossierDraft =
  | {
      ok: true;
      built: Extract<ReturnType<typeof buildInvoiceProposal>, { ok: true }>;
      lines: ProposalLine[];
      fxDate: string | null;
      /** Where the rate it took by itself came from (`draftRate`); null for a rate given, or none. */
      fxFrom: 'ecb' | 'invoice' | null;
      vatSetUnder: VatSetUnder | null;
      /** The business, which dates a late purchase (`lateInvoiceEntryDate`). */
      administration: BookingChart['administration'];
      /** The loaded chart, reused when `buildDossierDraft` evaluates a late purchase on its booking day. */
      chart: BookingChart;
    }
  | {
      ok: false;
      missing: BookingMissing[];
      /** The given rate makes amounts too large to hold, or so small its lines come to nothing. */
      tooLarge?: true;
      tooSmall?: true;
      /** It waits for the ECB's rate (`takesEcbRate`): booking asks for its currency's rates. */
      wantsEcbRate?: true;
      /** When `fx_rate` is missing: the document's currency and the business's base currency. */
      currency?: string;
      baseCurrency?: string;
    };

/** Why a dossier got no draft (`DossierDraft`'s refusal without its flag). */
type NoDossierDraft = Omit<Extract<DossierDraft, { ok: false }>, 'ok'>;

/**
 * The draft of one dossier with an administration, as booking would make it now, or why none can be (no issue date, no
 * amounts, an account role the chart lacks, a foreign currency without a rate, a credit link that asks). `fx` is a rate
 * given for an invoice in another currency than the books' (the owner's); without it the document takes its own
 * (`draftRate`): a linked credit note its invoice's, else the ECB's of its date. A credit note at the owner's rate is
 * measured against what is open at that rate, as approval measures its draft; a rate whose lines would come to nothing
 * makes no draft, whoever's it is.
 */
export async function dossierDraft(
  tx: Db | Tx,
  burrowId: string,
  dossier: DossierRow,
  fx: (FxChoice & { date?: string | null }) | null = null,
  /** The day whose VAT scheme drafts it: its document's day, unless it books on another (a late purchase). */
  schemeDay: FinanceDate | null = null,
  /** Preloaded chart for `dossier.adminId` so batch callers load each business's chart once. */
  preloadedChart?: BookingChart,
): Promise<DossierDraft> {
  if (!dossier.adminId) return { ok: false, missing: ['kind'] };
  // Never draft from a dossier that still has unconfirmed AI-read fields.
  if (hasUnconfirmedAiFields(dossier)) return { ok: false, missing: ['amounts'] };
  const chart = preloadedChart ?? (await bookingChart(tx, burrowId, dossier.adminId));
  // A document dated before the business's first day can't be booked in these books: never draft it.
  if (dossier.fields.issueDate && dossier.fields.issueDate < chart.administration.startDate) {
    return { ok: false, missing: ['before_start'] };
  }
  const books = chart.administration.baseCurrency;
  const currency = dossier.fields.currency ?? books;
  const foreign = currency !== books;
  // The document's amount at a rate: what a credit note at that rate takes off its item.
  const gross = dossier.fields.totalGross ?? dossier.fields.amountDue;
  const inBooks = (rate: string) =>
    convertMinor(gross ?? 0, rate, { from: currencyExponent(currency), to: currencyExponent(books) });
  let atOwnersRate: number | undefined;
  try {
    atOwnersRate = fx && foreign && gross !== null ? inBooks(fx.rate) : undefined;
  } catch (err) {
    if (err instanceof MoneyRangeError)
      return { ok: false, missing: ['fx_rate'], tooLarge: true, currency, baseCurrency: books };
    throw err;
  }
  // A credit note's link decides which invoice it reduces; one that can't settle safely is never drafted on the number
  // the credit note names instead.
  const credited = await creditItem(
    tx,
    dossier,
    atOwnersRate !== undefined ? { heldCredit: atOwnersRate } : {},
  );
  if (credited.link === 'ask') return { ok: false, missing: ['credit_link'] };
  const own = fx ? null : await draftRate(tx, dossier, credited, books);
  const rate = fx ?? own?.rate ?? null;
  // A document that comes to nothing at the rate it takes (a few won at the ECB's, say) makes no draft, nor asks again.
  try {
    if (rate && foreign && gross && inBooks(rate.rate) === 0)
      return { ok: false, missing: ['fx_rate'], tooSmall: true, currency, baseCurrency: books };
  } catch (err) {
    if (err instanceof MoneyRangeError)
      return { ok: false, missing: ['fx_rate'], tooLarge: true, currency, baseCurrency: books };
    throw err;
  }
  const learned = await bookingCounterparty(tx, chart, dossier.counterpartyId);
  // A typed receipt books on the account for what was bought, on a day in an open month.
  const receipt = await receiptDraftFacts(tx, chart, dossier, learned);
  // The owner's *Let my accountant decide* for this supplier: its invoices and credit notes book on the suspense account
  // on purpose, with the VAT the choice took, until a booking teaches an account.
  const choice = learned?.supplierChoice ?? null;
  const learnedAccount = learned?.defaultAccountCode
    ? chart.byCode.get(learned.defaultAccountCode)
    : undefined;
  const onPurpose =
    !receipt &&
    choice?.choice === 'for_accountant' &&
    CHOICE_KINDS.has(dossier.kind) &&
    !(learnedAccount && fitsSupplierAccount(learnedAccount));
  // On purpose, an account learned here is never a purchase's (a sale's, or one with a role): it stays out, and the VAT
  // learned with it too, so the purchase keeps the choice's VAT rather than losing it with that account.
  const otherSide = !!learned?.defaultAccountCode;
  const counterparty = receipt
    ? receipt.counterparty
    : onPurpose && learned && choice
      ? {
          ...learned,
          defaultAccountCode: null,
          defaultVatCode: choice.vatCode ?? (otherSide ? null : learned.defaultVatCode),
          reverseChargeRate:
            choice.reverseChargeRate ?? (otherSide ? null : (learned.reverseChargeRate ?? null)),
        }
      : learned;
  const suspenseCode = chart.role('suspense')?.code ?? null;
  const fallbackAccountCode = receipt?.fallbackAccountCode ?? (onPurpose ? suspenseCode : null);
  const [useDossierKey, kept, schemes, creditedBooking] = await Promise.all([
    dossierUsesDossierKey(tx, dossier),
    keptTildeKey(tx, dossier),
    loadAdminVatSchemes(tx, chart.administration),
    dossier.kind === 'purchase_credit_note' ? creditedInvoiceBooking(tx, dossier) : Promise.resolve(null),
  ]);
  const issueDay = schemeDay ?? dossier.fields.issueDate;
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
  let built: ReturnType<typeof buildInvoiceProposal>;
  try {
    built = buildInvoiceProposal({
      kind: dossier.kind as Parameters<typeof buildInvoiceProposal>[0]['kind'],
      fields: dossier.fields,
      accounts: chart.booking,
      baseCurrency: books,
      counterparty,
      documentId: await evidenceDocument(tx, dossier.id),
      fx: rate ? { rate: rate.rate, source: rate.source } : null,
      dossierId: dossier.id,
      useDossierKey,
      keptTildeKey: kept,
      vatScheme: schemeOnIssue,
      ...(purchaseMode !== undefined ? { purchaseMode } : {}),
      ...(credited.link === 'item' ? { creditedItemRef: credited.itemRef } : {}),
      ...(fallbackAccountCode ? { fallbackAccountCode } : {}),
    });
  } catch (err) {
    // A rate whose amounts pass what a number holds makes no draft: the owner's question stays.
    if (err instanceof MoneyRangeError)
      return { ok: false, missing: ['fx_rate'], tooLarge: true, currency, baseCurrency: books };
    throw err;
  }
  if (!built.ok) {
    // An ECB rate the box doesn't have yet would draft it; a credit note whose invoice is booked at none waits for the
    // owner's instead.
    const fxMissing = built.missing.includes('fx_rate');
    const waits = fxMissing && !!own?.ecbHelps;
    return {
      ok: false,
      missing: built.missing,
      ...(waits ? { wantsEcbRate: true as const } : {}),
      ...(fxMissing ? { currency, baseCurrency: books } : {}),
    };
  }
  // Lines a rate leaves out make a draft of less than a booking: that rate can't be meant.
  if (rate && foreign && built.lines.length < 2)
    return { ok: false, missing: ['fx_rate'], tooSmall: true, currency, baseCurrency: books };
  let lines = built.lines;
  if (built.notes.includes('fallback_account') && !(receipt && dossier.receipt?.deductible === false)) {
    // On the suspense account the owner still has to choose where it goes. A Dutch rate the invoice shows, from a
    // party placed in the Netherlands, stays with it, so choosing the account is the only question left; any other VAT
    // (none known, or from abroad) is chosen with the account. A typed receipt with nothing deductible keeps its `none`.
    const dutchParty = isDutchParty(dossier, counterparty);
    lines = lines.map((l) =>
      l.accountCode === suspenseCode && l.vatBase !== null && !(dutchParty && keepsDutchRate(l))
        ? { ...l, vatCode: 'review' as const }
        : l,
    );
  }
  const fxDate =
    rate?.source === 'ecb' && lines.some((l) => l.fxSource === 'ecb') ? (rate.date ?? null) : null;
  const fxFrom = own?.rate && lines.some((l) => l.fxRate) ? own.rate.from : null;
  // A purchase's VAT is drafted by the scheme of its document's day (a receipt's own day, also when it is booked in
  // the next open month; or the day a late one books on): a later change of that day's scheme, or a move of the draft
  // to a day of another, leaves a draft that no longer fits.
  const vatSetUnder =
    issueDay && PURCHASE_KINDS.has(dossier.kind) ? { scheme: schemeOnIssue, day: issueDay } : null;
  return {
    ok: true,
    built: receipt ? { ...built, entryDate: receipt.entryDate } : built,
    lines,
    fxDate,
    fxFrom,
    vatSetUnder,
    administration: chart.administration,
    chart,
  };
}

/**
 * Builds the draft of one dossier with an administration (`dossierDraft`), without storing it. `missing` says why none
 * could be built. Read-only: safe to call from To do as well as from booking commands.
 */
export async function buildDossierDraft(
  tx: Db | Tx,
  ctx: { burrow: Pick<ApplyContext['burrow'], 'id' | 'timeZone'> },
  dossier: DossierRow,
  madeBy: ProposalRow['madeBy'],
  fx: FxChoice | null = null,
  options: { chart?: BookingChart } = {},
): Promise<{ draft: DraftProposalInput } | NoDossierDraft> {
  let draft = await dossierDraft(tx, ctx.burrow.id, dossier, fx, null, options.chart);
  if (!draft.ok) {
    const { ok: _, ...why } = draft;
    return why;
  }
  // A purchase that arrived after its period counts in the period it was received in; asked, its draft waits for the
  // day (`arrivalWait`). It is drafted by the VAT scheme of that day: arriving under KOR or an exemption, its VAT is a
  // cost, as every draft of that day has it. A receipt drafted in the next open month because its own is closed keeps
  // its own day's scheme; one typed after its return was filed is a late purchase.
  const entryDate = await lateInvoiceEntryDate(
    tx,
    ctx.burrow.timeZone,
    draft.administration,
    dossier,
    draft.built.entryDate,
  );
  if (entryDate < draft.administration.startDate) {
    return { missing: ['before_start'] };
  }
  const filing = (draft.administration.vatFiling as VatFiling | null) ?? null;
  if (
    draft.vatSetUnder !== null &&
    entryDate !== draft.built.entryDate &&
    vatSchemeOn(await loadAdminVatSchemes(tx, draft.administration), entryDate, filing) !==
      draft.vatSetUnder.scheme
  ) {
    draft = await dossierDraft(tx, ctx.burrow.id, dossier, fx, entryDate, options.chart ?? draft.chart);
    if (!draft.ok) {
      const { ok: _, ...why } = draft;
      return why;
    }
  }
  const { built, lines } = draft;
  return {
    draft: {
      burrowId: ctx.burrow.id,
      adminId: dossier.adminId as string,
      kind: built.kind,
      entryDate,
      description: built.description,
      lines,
      madeBy,
      origin: null,
      linesBy: 'rule',
      dossierId: dossier.id,
      counterpartyId: built.counterpartyId,
      invoiceNumber: built.invoiceNumber,
      fxDate: draft.fxDate,
      // A rate given here is the owner's (or the assistant's on their yes), which a credit note keeps.
      fxFrom: fx && lines.some((l) => l.fxRate) ? 'person' : draft.fxFrom,
      vatSetUnder: draft.vatSetUnder,
    },
  };
}

/**
 * Builds and stores the draft of one dossier with an administration (`buildDossierDraft`), and makes the dossier
 * `proposed`. `missing` says why none could be built.
 */
export async function draftFromDossier(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'now'>,
  dossier: DossierRow,
  madeBy: ProposalRow['madeBy'],
  fx: FxChoice | null = null,
): Promise<{ proposal: ProposalRow } | NoDossierDraft> {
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
  ctx: ApplyContext,
  dossier: DossierRow,
  rate: string,
  ownerId: string,
  madeBy: 'person' | 'assistant',
): Promise<DossierRow> {
  if (!dossier.adminId || dossier.status !== 'ready') return dossier;
  if (!isFxRate(rate)) throw fxRefusal('not_a_rate');
  const out = await draftFromDossier(tx, ctx, dossier, madeBy, { rate, source: 'manual' });
  if ('missing' in out) {
    if (out.tooLarge) throw fxRefusal('too_large');
    if (out.tooSmall) throw fxRefusal('too_small');
    return dossier;
  }
  // An invoice drafted at the owner's rate: its credit notes Whombat drafted at its earlier rate are drafted again.
  await redraftLinkedCredits(tx, ctx, dossier.id, ownerId);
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
  for (const id of await followingReceipts(tx, [dossier.id]))
    await followReceiptPayment(tx, ctx, id, ownerId);
  publishFinanceChanged(ctx, ownerId, dossier.adminId, ['proposals', 'dossiers', 'bank']);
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
    const wantRates = new Set<string>();
    for (const dossier of rows) {
      if (dossier.status !== 'ready' || !dossier.adminId || ownDraft.has(dossier.id)) {
        skipped++;
        continue;
      }
      const out = await draftFromDossier(tx, ctx, dossier, 'rule');
      if ('missing' in out) {
        // Invoices that take the ECB's rate and waiting foreign receipts in euro books both ask for their currency's
        // rates when missing; receipts still never auto-draft without the owner's tap.
        if (out.wantsEcbRate && dossier.fields.currency) {
          wantRates.add(dossier.fields.currency);
        } else if (
          dossier.kind === 'receipt' &&
          out.missing.includes('fx_rate') &&
          out.baseCurrency &&
          dossier.fields.currency &&
          (await receiptNeedsEcbFetch(tx, ctx.burrow.id, dossier, out.baseCurrency))
        ) {
          wantRates.add(dossier.fields.currency);
        }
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
      // An invoice drafted again (its date corrected, say) may hold another rate: its credit notes follow.
      if (out.proposal.lines.some((l) => l.fxRate)) await redraftLinkedCredits(tx, ctx, dossier.id, ownerId);
    }
    // A receipt added to a bank line: the line's payment follows its new draft.
    for (const dossierId of await followingReceipts(
      tx,
      made.map((m) => m.dossierId),
    ))
      await followReceiptPayment(tx, ctx, dossierId, ownerId);
    skipped += input.dossierIds.length - rows.length;
    if (wantRates.size > 0)
      emitFinanceHook(ctx, 'ratesWanted', { burrowId: ctx.burrow.id, currencies: [...wantRates].sort() });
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
    .innerJoin(financeAdministrations, eq(financeAdministrations.id, financeDossiers.adminId))
    .where(
      and(
        eq(financeModule.enabled, true),
        ...(burrowId ? [eq(financeDossiers.burrowId, burrowId)] : []),
        eq(financeDossiers.status, 'ready'),
        isNotNull(financeDossiers.adminId),
        // Skip documents dated before the business's first day so they never crowd out stranded open-day work.
        or(
          sql`${financeDossiers.fields}->>'issueDate' is null`,
          sql`not (${financeDossiers.fields}->>'issueDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$')`,
          sql`${financeDossiers.fields}->>'issueDate' >= ${financeAdministrations.startDate}::text`,
        ),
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

/**
 * Hands `ready` dossiers in a newly open start-date span (`[from, to]`) to booking when the business's first day moves
 * earlier, leaving dossiers with rejected, posted or live drafts alone (matching `reopenBankLinesForMatching`).
 */
export async function reopenDossiersForDrafting(
  tx: Tx,
  ctx: Pick<ApplyContext, 'burrow' | 'background' | 'services'>,
  adminId: string,
  range: { from: string; to: string },
): Promise<string[]> {
  if (range.from > range.to) return [];
  const rows = await tx
    .select({ id: financeDossiers.id })
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, ctx.burrow.id),
        eq(financeDossiers.adminId, adminId),
        eq(financeDossiers.status, 'ready'),
        sql`${financeDossiers.fields}->>'issueDate' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'`,
        sql`${financeDossiers.fields}->>'issueDate' >= ${range.from}`,
        sql`${financeDossiers.fields}->>'issueDate' <= ${range.to}`,
        sql`not exists (select 1 from ${financeProposals} p where p.dossier_id = ${financeDossiers.id} and p.status in ('rejected', 'posted', 'draft', 'approved'))`,
      ),
    )
    .orderBy(asc(financeDossiers.createdAt), asc(financeDossiers.id))
    .limit(STRANDED_MAX);
  const ids = rows.map((r) => r.id);
  if (ids.length > 0) emitFinanceHook(ctx, 'dossiersReady', { burrowId: ctx.burrow.id, dossierIds: ids });
  return ids;
}

export function listenForReadyDossiers(): () => void {
  return onFinanceHook('dossiersReady', async (services, event) => {
    await draftReadyDossiers(services, event);
  });
}

const BOOKING_ACCOUNT_ROLES: ReadonlySet<BookingAccountRole> = new Set([
  'receivables',
  'payables',
  'vat_payable',
  'vat_receivable',
  'vat_reverse_charge',
  'suspense',
]);

/** Turns a `buildDossierDraft` refusal into the structured reason To do shows for a `ready` dossier without a draft. */
export function noDraftReasonFromMissing(
  refusal: NoDossierDraft,
  fallbackCurrency: string | null = null,
): FinanceNoDraftReason {
  if (refusal.missing.includes('fx_rate')) {
    return {
      code: 'fx_rate',
      currency: refusal.currency ?? fallbackCurrency ?? 'EUR',
      baseCurrency: refusal.baseCurrency ?? 'EUR',
      ...(refusal.wantsEcbRate ? { wantsEcb: true } : {}),
      ...(refusal.tooLarge
        ? { rateProblem: 'too_large' as const }
        : refusal.tooSmall
          ? { rateProblem: 'too_small' as const }
          : {}),
    };
  }
  const missingRole = refusal.missing.find((m) => m.startsWith('role:'));
  if (missingRole) {
    const role = missingRole.slice('role:'.length) as BookingAccountRole;
    if (BOOKING_ACCOUNT_ROLES.has(role)) return { code: 'missing_role', role };
  }
  if (refusal.missing.includes('account')) return { code: 'missing_role', role: 'suspense' };
  if (refusal.missing.includes('credit_link')) return { code: 'credit_link' };
  if (refusal.missing.includes('kind')) return { code: 'kind' };
  if (refusal.missing.includes('issue_date')) return { code: 'issue_date' };
  return { code: 'amounts' };
}

/**
 * Why each `ready` dossier in `dossierIds` currently has no draft booking, and (when asked) any one-tap rate
 * suggestion for waiting foreign receipts. Evaluates the same `buildDossierDraft` builder booking uses (read-only,
 * with each business's chart cached once per call). Run only for `ready` dossiers on the requested To do page.
 */
export async function readyDossierTodoDetails(
  db: Db | Tx,
  burrowId: string,
  dossierIds: readonly string[],
  options: { timeZone?: string; loadChart?: typeof bookingChart; suggestReceiptRates?: boolean } = {},
): Promise<{
  reasons: Map<string, FinanceNoDraftReason>;
  suggestedRates: Map<string, FinanceSuggestedRate>;
}> {
  const reasons = new Map<string, FinanceNoDraftReason>();
  const suggestedRates = new Map<string, FinanceSuggestedRate>();
  if (dossierIds.length === 0) return { reasons, suggestedRates };
  const rows = await db
    .select()
    .from(financeDossiers)
    .where(
      and(
        eq(financeDossiers.burrowId, burrowId),
        eq(financeDossiers.status, 'ready'),
        inArray(financeDossiers.id, [...dossierIds]),
      ),
    );
  if (rows.length === 0) return { reasons, suggestedRates };
  const readyIds = rows.map((r) => r.id);
  const loadChart = options.loadChart ?? bookingChart;
  const adminIds = [
    ...new Set(rows.flatMap((r) => (!hasUnconfirmedAiFields(r) && r.adminId ? [r.adminId] : []))),
  ];
  const [proposals, chartEntries, resolvedTimeZone] = await Promise.all([
    db
      .select({ dossierId: financeProposals.dossierId, status: financeProposals.status })
      .from(financeProposals)
      .where(inArray(financeProposals.dossierId, readyIds))
      .orderBy(desc(financeProposals.createdAt), desc(financeProposals.id)),
    Promise.all(adminIds.map(async (id) => [id, await loadChart(db, burrowId, id)] as const)),
    options.timeZone !== undefined
      ? Promise.resolve(options.timeZone)
      : db
          .select({ timeZone: burrows.timeZone })
          .from(burrows)
          .where(eq(burrows.id, burrowId))
          .then((b) => b[0]?.timeZone ?? 'UTC'),
  ]);
  const charts = new Map<string, BookingChart>(chartEntries);
  const lastStatus = new Map<string, string>();
  for (const p of proposals) {
    if (p.dossierId && !lastStatus.has(p.dossierId)) lastStatus.set(p.dossierId, p.status);
  }
  const ctx = { burrow: { id: burrowId, timeZone: resolvedTimeZone } };
  for (const dossier of rows) {
    if (hasUnconfirmedAiFields(dossier)) {
      reasons.set(dossier.id, { code: 'ai_unconfirmed' });
      continue;
    }
    if (!dossier.adminId) {
      reasons.set(dossier.id, { code: 'kind' });
      continue;
    }
    const chart = charts.get(dossier.adminId);
    const built = await buildDossierDraft(db, ctx, dossier, 'rule', null, { chart });
    if ('missing' in built) {
      // Pre-start dossiers are grouped apart at minor 94+ and carry no unknown noDraftReason code on older apps.
      if (built.missing.includes('before_start')) continue;
      reasons.set(dossier.id, noDraftReasonFromMissing(built, dossier.fields.currency));
      if (
        options.suggestReceiptRates &&
        dossier.kind === 'receipt' &&
        built.missing.includes('fx_rate') &&
        chart
      ) {
        const candidate = await receiptSuggestedRate(
          db,
          burrowId,
          dossier,
          chart.administration.baseCurrency,
        );
        if (candidate) {
          const check = await buildDossierDraft(
            db,
            ctx,
            dossier,
            'rule',
            { rate: candidate.rate, source: 'manual' },
            { chart },
          );
          if ('draft' in check) suggestedRates.set(dossier.id, candidate);
        }
      }
      continue;
    }
    const prev = lastStatus.get(dossier.id);
    if (prev === 'rejected') reasons.set(dossier.id, { code: 'rejected' });
    else if (prev === 'posted') reasons.set(dossier.id, { code: 'reversed' });
    else reasons.set(dossier.id, { code: 'drafting' });
  }
  return { reasons, suggestedRates };
}

/**
 * Why each `ready` dossier in `dossierIds` currently has no draft booking, for Finance's To do: evaluates the same
 * `buildDossierDraft` builder booking uses (read-only, including late-purchase booking-day schemes, with each
 * business's chart cached once per call), and when drafting would succeed checks whether the last proposal was
 * rejected or its booking was reversed. Run only for `ready` dossiers on the requested To do page.
 */
export async function readyDossierNoDraftReasons(
  db: Db | Tx,
  burrowId: string,
  dossierIds: readonly string[],
  options: { timeZone?: string; loadChart?: typeof bookingChart } = {},
): Promise<Map<string, FinanceNoDraftReason>> {
  return (await readyDossierTodoDetails(db, burrowId, dossierIds, options)).reasons;
}
