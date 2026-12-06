/**
 * Booking proposals by hand and what follows them (docs/architecture/finance.md): the owner or the assistant makes a
 * draft (a memorial entry, or one for a dossier or a bank line), changes it against its version, or rejects it.
 * Approving posts it (`ledger/approve.ts`); then its dossier and bank line are `booked`, and the counterparty learns
 * the account and VAT code the owner chose, for its next invoice. A reversal opens them again. A rejected draft gives
 * its bank line back as `new` and its dossier back to where its questions leave it. Only a checked dossier, with no
 * question open, gets a draft.
 */
import type {
  AccountRole,
  FinanceProposal,
  FinanceProposalCreateBody,
  FinanceProposalUpdateBody,
  JsonObject,
  ProposalLine,
  ProposalProblem,
  VatCode,
  VatFiling,
} from '@whombat/core';
import {
  creditNoteTakesNoInputVat,
  documentVatTotal,
  fitsSupplierAccount,
  isNoVatScheme,
  isReverseCharge,
  reverseChargeRateOf,
  vatSchemeOn,
} from '@whombat/core/finance';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeCounterparties,
  financeDossiers,
  financeEntries,
  financeItemWaits,
  financePeriods,
  financePostings,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, badRequest, conflict, notFound } from '../../lib/errors';
import { dayIn } from '../dates';
import { planDossier } from '../documents/plan';
import { syncQuestions } from '../documents/questions';
import { redraftLinkedCredits } from '../fx/credit-redraft';
import { bankLedgerAccountIds, checkedRole } from '../ledger/bank-accounts';
import { dossierInvoiceLines, type InvoiceLines } from '../ledger/invoice-lines';
import { type LinkedDraft, lineLinkMisfit } from '../ledger/links';
import { type ProblemAccount, proposalProblems } from '../ledger/problems';
import { inSnapshot } from '../ledger/snapshot';
import { financeError, publishFinanceChanged, staleError } from '../module';
import { followingReceipts, followReceiptPayment, receiptDraftRejected } from '../receipts/follow';
import { originAfterEdit } from '../receipts/fuel-terms';
import { endLineHold, forgetLineOfReceipts } from '../receipts/holds';
import type { ArrivalWait } from '../vat-filing/arrival';
import { arrivalRefuses, arrivalWaits } from '../vat-filing/late';
import {
  creditedInvoiceBooking,
  creditedInvoiceBookings,
  loadAdminVatSchemes,
  loadVatSchemes,
  vatSetUnderOn,
} from '../vat-schemes';
import { type ProposalRow, readsFinanceGuards, readsFinanceVatScheme, toFinanceProposal } from '../views';
import { setDossierStatus } from './dossiers';
import {
  dropNonItemRefs,
  nextDraftAuthorship,
  ruleDayOf,
  storeDraftProposal,
  vatOfLinesChanged,
} from './drafts';
import { openItems } from './facts';
import { keptFxDate, keptFxFrom, linesAtOwnersRate } from './fx-change';
import { FX_CHANGE_WORDS } from './fx-refusal';
import { learnPaymentIban } from './learn-iban';
import {
  evaluateDraftLook,
  type LookSnapshot,
  loadLookSnapshot,
  loadSingleDraftLookSnapshot,
  proposalItemInfo,
} from './look';
import { redraftCreditNotesOf, redraftForLearnedDefaults } from './vat-redraft';

type Reader = Db | Tx;

/**
 * What keeps each proposal from being approved, plus live `look` reasons and item labels on drafts (minor 36+). A draft
 * approval holds for the day its document arrived (`vat-filing/late.ts`) refuses, so no page offers what approval turns
 * down; `arrivalWaits` are those waits when the caller read them already.
 */
export async function withProblems(
  db: Reader,
  rows: readonly ProposalRow[],
  protocolMinor?: number,
  options: { lookSnapshot?: LookSnapshot | undefined; arrivalWaits?: ReadonlyMap<string, ArrivalWait> } = {},
): Promise<FinanceProposal[]> {
  if (rows.length === 0) return [];
  return inSnapshot(db, async (snap) => {
    const open = rows.filter((r) => r.status === 'draft' || r.status === 'approved');
    const drafts = rows.filter((r) => r.status === 'draft');
    const guards = readsFinanceGuards(protocolMinor);
    const adminIds = [...new Set(open.map((r) => r.adminId))];
    const openDossierIds = [...new Set(open.flatMap((r) => (r.dossierId ? [r.dossierId] : [])))];
    const [admins, accounts, closed, bank, invoiceLines, openCreditNotes, loadedLook, waits, documentDays] =
      await Promise.all([
        adminIds.length === 0
          ? []
          : snap
              .select({
                id: financeAdministrations.id,
                startDate: financeAdministrations.startDate,
                baseCurrency: financeAdministrations.baseCurrency,
                vatFiling: financeAdministrations.vatFiling,
              })
              .from(financeAdministrations)
              .where(inArray(financeAdministrations.id, adminIds)),
        adminIds.length === 0
          ? []
          : snap
              .select({
                adminId: financeAccounts.adminId,
                id: financeAccounts.id,
                code: financeAccounts.code,
                type: financeAccounts.type,
                role: financeAccounts.role,
                activeFrom: financeAccounts.activeFrom,
                activeUntil: financeAccounts.activeUntil,
              })
              .from(financeAccounts)
              .where(inArray(financeAccounts.adminId, adminIds)),
        adminIds.length === 0
          ? []
          : snap
              .select({
                adminId: financePeriods.adminId,
                startsOn: financePeriods.startsOn,
                endsOn: financePeriods.endsOn,
              })
              .from(financePeriods)
              .where(and(inArray(financePeriods.adminId, adminIds), eq(financePeriods.status, 'closed'))),
        adminIds.length === 0 ? new Set<string>() : bankLedgerAccountIds(snap, adminIds),
        // A sale's VAT may be rounded per line of its invoice.
        adminIds.length === 0 ? new Map<string, InvoiceLines>() : dossierInvoiceLines(snap, openDossierIds),
        openDossierIds.length === 0
          ? []
          : snap
              .select({
                id: financeDossiers.id,
                burrowId: financeDossiers.burrowId,
                adminId: financeDossiers.adminId,
                kind: financeDossiers.kind,
                counterpartyId: financeDossiers.counterpartyId,
                relatedDossierId: financeDossiers.relatedDossierId,
                fields: financeDossiers.fields,
              })
              .from(financeDossiers)
              .where(
                and(
                  inArray(financeDossiers.id, openDossierIds),
                  eq(financeDossiers.kind, 'purchase_credit_note'),
                ),
              ),
        !guards || drafts.length === 0 || options.lookSnapshot
          ? null
          : (drafts.length === 1
              ? loadSingleDraftLookSnapshot(snap, drafts[0] as ProposalRow)
              : loadLookSnapshot(snap, (drafts[0] as ProposalRow).burrowId, drafts)
            ).catch((error: unknown) => {
              // An overflowing item sum is refused at approval (`too_large`), not when reading or creating a draft.
              if (error instanceof ApiError && error.code === 'too_large') return null;
              throw error;
            }),
        !guards || drafts.length === 0
          ? new Map<string, ArrivalWait>()
          : (options.arrivalWaits ?? arrivalWaits(snap, drafts)),
        // Each document's invoice date: one from before the books' first day is never booked in them.
        openDossierIds.length === 0
          ? []
          : snap
              .select({
                id: financeDossiers.id,
                issueDate: sql<string | null>`${financeDossiers.fields}->>'issueDate'`,
              })
              .from(financeDossiers)
              .where(inArray(financeDossiers.id, openDossierIds)),
      ]);
    const documentDay = new Map(documentDays.map((d) => [d.id, d.issueDate]));
    const [vatSchemesByAdmin, creditedModes] = await Promise.all([
      loadVatSchemes(snap, admins),
      creditedInvoiceBookings(snap, openCreditNotes),
    ]);
    const lookSnap = options.lookSnapshot ?? loadedLook;
    const start = new Map(admins.map((a) => [a.id, a.startDate]));
    const books = new Map(admins.map((a) => [a.id, a.baseCurrency]));
    const filingByAdmin = new Map(admins.map((a) => [a.id, (a.vatFiling as VatFiling | null) ?? null]));
    const charts = new Map<string, Map<string, ProblemAccount>>();
    for (const a of accounts) {
      const chart = charts.get(a.adminId) ?? new Map<string, ProblemAccount>();
      // An account a bank account books on is the bank in the checks, as at posting.
      chart.set(a.code, { ...a, role: checkedRole(a, bank) });
      charts.set(a.adminId, chart);
    }
    return rows.map((row) => {
      if (row.status !== 'draft' && row.status !== 'approved')
        return toFinanceProposal(row, [], protocolMinor);
      const schemeOnDate = vatSchemeOn(
        vatSchemesByAdmin.get(row.adminId),
        row.entryDate,
        filingByAdmin.get(row.adminId) ?? null,
      );
      const creditedBooking = row.dossierId !== null ? creditedModes.get(row.dossierId) : undefined;
      // Either way of booking reverse charge passes where no input VAT may be due: the day's scheme, or a credit note
      // of an invoice that deducted none.
      const noInputVat = isNoVatScheme(schemeOnDate) || creditNoteTakesNoInputVat(creditedBooking);
      const credited =
        creditedBooking !== undefined && readsFinanceVatScheme(protocolMinor) ? { creditedBooking } : {};
      const problems: ProposalProblem[] = proposalProblems(
        row.lines,
        {
          entryDate: row.entryDate,
          startDate: start.get(row.adminId) ?? row.entryDate,
          accounts: charts.get(row.adminId) ?? new Map(),
          closed: closed.some(
            (p) => p.adminId === row.adminId && p.startsOn <= row.entryDate && p.endsOn >= row.entryDate,
          ),
          baseCurrency: books.get(row.adminId) ?? 'EUR',
          invoiceLines: row.dossierId ? invoiceLines.get(row.dossierId) : undefined,
          noInputVat,
          documentDate: row.dossierId ? (documentDay.get(row.dossierId) ?? null) : null,
        },
        row,
      );
      if (row.status === 'draft' && guards && lookSnap) {
        const look = evaluateDraftLook(row, lookSnap);
        const items = proposalItemInfo(row, lookSnap);
        return {
          ...toFinanceProposal(row, problems, protocolMinor, {
            reasons: look.reasons,
            readyNotes: look.readyNotes,
            refuses: look.refuses || arrivalRefuses(waits.get(row.id), protocolMinor),
            items,
          }),
          ...credited,
        };
      }
      return { ...toFinanceProposal(row, problems, protocolMinor), ...credited };
    });
  });
}

export async function proposalView(
  db: Reader,
  row: ProposalRow,
  protocolMinor?: number,
): Promise<FinanceProposal> {
  return (await withProblems(db, [row], protocolMinor))[0] as FinanceProposal;
}

async function lockedProposal(tx: Tx, burrowId: string, id: string): Promise<ProposalRow> {
  const [row] = await tx
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.id, id), eq(financeProposals.burrowId, burrowId)))
    .for('update');
  if (!row) throw notFound('Proposal');
  return row;
}

async function checkVersion(tx: Tx, row: ProposalRow, expected: number): Promise<void> {
  if (row.version !== expected) throw staleError((await proposalView(tx, row)) as unknown as JsonObject);
}

async function checkCounterparty(tx: Tx, burrowId: string, id: string | null | undefined): Promise<void> {
  if (!id) return;
  const [row] = await tx
    .select({ id: financeCounterparties.id })
    .from(financeCounterparties)
    .where(and(eq(financeCounterparties.id, id), eq(financeCounterparties.burrowId, burrowId)));
  if (!row) throw notFound('Counterparty');
}

/**
 * The proposal's bank line is a booking's one link to a statement. A bank line's draft marks its lines on the
 * statement's bank account with that bank line, as Whombat's own drafts do, whoever wrote them: the entry then leads to
 * the statement line, and the line says what the money is. A line naming any other bank line loses that name: only the
 * proposal's own is checked and marked booked when it is posted.
 */
async function withBankLine(
  tx: Tx,
  bankLineId: string | null,
  lines: ProposalLine[],
): Promise<ProposalLine[]> {
  const own = lines.map((l) =>
    l.bankLineId && l.bankLineId !== bankLineId ? { ...l, bankLineId: null } : l,
  );
  if (!bankLineId) return own;
  const [bank] = await tx
    .select({ code: financeAccounts.code })
    .from(financeBankLines)
    .innerJoin(financeBankAccounts, eq(financeBankAccounts.id, financeBankLines.bankAccountId))
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
    .where(eq(financeBankLines.id, bankLineId));
  if (!bank) return own;
  return own.map((l) =>
    l.accountCode === bank.code && l.bankLineId !== bankLineId ? { ...l, bankLineId } : l,
  );
}

const LINK_REFUSED = {
  counterpartyId: (n: number) => `Line ${n} names a counterparty this Whombat doesn’t know.`,
  itemRef: (n: number) => `Line ${n} names an open item of another business or another counterparty.`,
  documentId: (n: number) => `Line ${n} names a document that isn’t this booking’s.`,
};

/** Refuses a draft whose lines point outside its business (`../ledger/links.ts`), as its header would be. */
async function checkLineLinks(tx: Tx, draft: LinkedDraft): Promise<void> {
  const misfit = await lineLinkMisfit(tx, draft);
  if (misfit) throw badRequest(LINK_REFUSED[misfit.field](misfit.line));
}

/** Dossiers that are done with (booked, a duplicate, not an invoice) take no new booking. */
const DOSSIER_DONE = new Set(['booked', 'duplicate', 'not_invoice']);

/**
 * The dossiers a draft may book: settled (`ready`), or waiting on a draft already (`proposed`), with no question open.
 * One the owner still has to check (`new`, `needs_review`, `error`) would be booked with its question open for good,
 * since a booked dossier takes no answer.
 */
const DOSSIER_DRAFTABLE = new Set(['ready', 'proposed']);

const NOT_SETTLED = 'Answer this document’s questions first: only a checked document gets a booking draft.';

/** Whether a question about the dossier is still open, whatever its reason. */
async function dossierAsks(db: Reader, dossierId: string): Promise<boolean> {
  const [open] = await db
    .select({ id: financeQuestions.id })
    .from(financeQuestions)
    .where(and(eq(financeQuestions.dossierId, dossierId), eq(financeQuestions.status, 'open')))
    .limit(1);
  return !!open;
}

/** The lines of the live drafts of a dossier or bank line: what a new draft for it supersedes. */
async function liveDraftLines(
  tx: Tx,
  source: { dossierId: string | null; bankLineId: string | null },
): Promise<ProposalLine[]> {
  const of = [
    ...(source.dossierId ? [eq(financeProposals.dossierId, source.dossierId)] : []),
    ...(source.bankLineId ? [eq(financeProposals.bankLineId, source.bankLineId)] : []),
  ];
  if (of.length === 0) return [];
  const live = await tx
    .select({ lines: financeProposals.lines })
    .from(financeProposals)
    .where(and(or(...of), eq(financeProposals.status, 'draft')));
  return live.flatMap((p) => p.lines);
}

/** Makes a draft by hand: the owner's (`person`) or the assistant's in the owner's turn. */
export async function createProposal(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceProposalCreateBody,
  madeBy: 'person' | 'assistant',
  ownerId: string,
): Promise<ProposalRow> {
  const burrowId = ctx.burrow.id;
  const [admin] = await tx
    .select({ id: financeAdministrations.id, startDate: financeAdministrations.startDate })
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.id, input.administrationId),
        eq(financeAdministrations.burrowId, burrowId),
      ),
    );
  if (!admin) throw notFound('Administration');
  // An opening balance is what an import brings forward from the books before, and stays out of VAT for that reason:
  // a booking made by hand is never one, whatever it is called.
  if (input.kind === 'opening')
    throw badRequest('An opening balance comes in with an import. Book this as a memorial entry.');
  await checkCounterparty(tx, burrowId, input.counterpartyId);
  const [dossier] = input.dossierId
    ? await tx
        .select()
        .from(financeDossiers)
        .where(and(eq(financeDossiers.id, input.dossierId), eq(financeDossiers.burrowId, burrowId)))
        .for('update')
    : [];
  if (input.dossierId && (!dossier || dossier.adminId !== admin.id)) throw notFound('Dossier');
  if (dossier && DOSSIER_DONE.has(dossier.status))
    throw conflict('That document is booked or set aside already.');
  if (dossier && (!DOSSIER_DRAFTABLE.has(dossier.status) || (await dossierAsks(tx, dossier.id))))
    throw financeError('not_ready', NOT_SETTLED);
  // A document from before the books' first day is never booked in them, whatever day its draft would have.
  if (dossier?.fields.issueDate && dossier.fields.issueDate < admin.startDate)
    throw financeError('proposal_problems', 'Before this business’s first day.', {
      reason: 'before_start',
      problems: ['before_start'],
    });
  const [line] = input.bankLineId
    ? await tx
        .select()
        .from(financeBankLines)
        .where(and(eq(financeBankLines.id, input.bankLineId), eq(financeBankLines.burrowId, burrowId)))
        .for('update')
    : [];
  if (input.bankLineId && (!line || line.adminId !== admin.id)) throw notFound('Bank line');
  if (line && (line.status === 'booked' || line.status === 'ignored'))
    throw conflict('That bank line is booked or ignored already.');
  // A new draft of the assistant's for a source that has one keeps Whombat's guess as its change of that draft would:
  // otherwise a second draft would be the way round the owner's choice of an account.
  const kept =
    madeBy === 'assistant'
      ? await keepPlaceholders(
          tx,
          admin.id,
          await liveDraftLines(tx, { dossierId: dossier?.id ?? null, bankLineId: line?.id ?? null }),
          input.lines,
        )
      : input.lines;
  const lines = await dropNonItemRefs(tx, admin.id, await withBankLine(tx, line?.id ?? null, kept));
  await checkLineLinks(tx, {
    burrowId,
    adminId: admin.id,
    dossierId: dossier?.id ?? null,
    madeBy,
    counterpartyId: input.counterpartyId ?? null,
    invoiceNumber: input.invoiceNumber ?? null,
    lines,
  });
  const row = await storeDraftProposal(
    tx,
    {
      burrowId,
      adminId: admin.id,
      kind: input.kind,
      entryDate: input.entryDate,
      description: input.description,
      lines,
      madeBy,
      origin: line ? { kind: 'manual' } : null,
      linesBy: madeBy,
      dossierId: dossier?.id ?? null,
      bankLineId: line?.id ?? null,
      counterpartyId: input.counterpartyId,
      invoiceNumber: input.invoiceNumber,
      vatSetUnder: dossier ? await vatSetUnderOn(tx, admin.id, input.entryDate) : null,
    },
    ctx.now,
  );
  if (dossier) await setDossierStatus(tx, dossier, 'proposed', ctx.now);
  if (line) {
    await tx
      .update(financeBankLines)
      .set({ status: 'proposed', proposalId: row.id, updatedAt: ctx.now })
      .where(eq(financeBankLines.id, line.id));
    // A booking written by hand pairs the line with something else: a receipt added to it lets it go.
    await endLineHold(tx, ctx, line.id, ownerId, admin.id);
  }
  await emitSaved(ctx, row);
  publishFinanceChanged(ctx, ownerId, row.adminId, [
    'proposals',
    ...(dossier ? (['dossiers'] as const) : []),
    ...(line ? (['bank'] as const) : []),
  ]);
  if (line || lines.some((l) => l.itemRef !== null)) publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return row;
}

async function emitSaved(ctx: ApplyContext, row: ProposalRow): Promise<void> {
  await ctx.emit({
    type: 'finance.proposal_saved',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: row.adminId,
      proposalId: row.id,
      version: row.version,
      kind: row.kind,
      madeBy: row.madeBy,
      lineCount: row.lines.length,
    },
  });
}

/**
 * The assistant's lines with Whombat's guess kept: its tool writes no `placeholder` mark, so while the draft holds
 * Whombat's guess, a line it leaves on the suspense account is still that guess, and the owner still chooses where the
 * money goes. The suspense account is whichever has that role now (the chart may have moved it since the guess). Only
 * the owner makes such a line their own choice.
 */
async function keepPlaceholders(
  tx: Tx,
  adminId: string,
  before: readonly ProposalLine[],
  after: readonly ProposalLine[],
): Promise<ProposalLine[]> {
  if (!before.some((l) => l.placeholder)) return [...after];
  const suspense = await tx
    .select({ code: financeAccounts.code })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, adminId), eq(financeAccounts.role, 'suspense')));
  const parked = new Set(suspense.map((a) => a.code));
  return after.map((l) => (parked.has(l.accountCode) && !l.placeholder ? { ...l, placeholder: true } : l));
}

/**
 * Changes a draft made against `expectedVersion`. The draft becomes the changer's (`madeBy`): a draft the owner or the
 * assistant changed is no longer Whombat's own, so a later run of the rules keeps it.
 */
export async function updateProposal(
  tx: Tx,
  ctx: ApplyContext,
  input: FinanceProposalUpdateBody & { proposalId: string },
  madeBy: 'person' | 'assistant',
  ownerId: string,
): Promise<ProposalRow> {
  const row = await lockedProposal(tx, ctx.burrow.id, input.proposalId);
  await checkVersion(tx, row, input.expectedVersion);
  if (row.status !== 'draft') throw conflict('Only a draft can be changed.');
  await checkCounterparty(tx, ctx.burrow.id, input.counterpartyId);
  if (input.fxRate !== undefined && input.lines !== undefined) throw badRequest(FX_CHANGE_WORDS.notBoth);
  const atRate =
    input.fxRate !== undefined ? await linesAtOwnersRate(tx, ctx.burrow.id, row, input.fxRate) : null;
  const lines = atRate
    ? atRate.lines
    : input.lines === undefined
      ? undefined
      : await dropNonItemRefs(
          tx,
          row.adminId,
          await withBankLine(
            tx,
            row.bankLineId,
            madeBy === 'assistant'
              ? await keepPlaceholders(tx, row.adminId, row.lines, input.lines)
              : input.lines,
          ),
        );
  const nextEntryDate = input.entryDate ?? row.entryDate;
  const nextCounterpartyId = input.counterpartyId !== undefined ? input.counterpartyId : row.counterpartyId;
  const nextInvoiceNumber = input.invoiceNumber !== undefined ? input.invoiceNumber : row.invoiceNumber;
  const nextLines = lines ?? row.lines;
  await checkLineLinks(tx, {
    burrowId: row.burrowId,
    adminId: row.adminId,
    dossierId: row.dossierId,
    madeBy,
    counterpartyId: nextCounterpartyId,
    invoiceNumber: nextInvoiceNumber,
    lines: nextLines,
  });
  const authorship = nextDraftAuthorship(
    row,
    {
      entryDate: nextEntryDate,
      counterpartyId: nextCounterpartyId,
      invoiceNumber: nextInvoiceNumber,
      lines: nextLines,
    },
    madeBy,
  );
  // A receipt's payment edited onto other terms is another payment: its fuel VAT step goes, and it says where the
  // money now comes from.
  const roles =
    row.origin?.kind === 'item_answer'
      ? await tx
          .select({ code: financeAccounts.code, role: financeAccounts.role })
          .from(financeAccounts)
          .where(eq(financeAccounts.adminId, row.adminId))
      : [];
  const roleOf = new Map(roles.map((a) => [a.code, a.role as AccountRole | null]));
  const origin = originAfterEdit(row.origin, row.lines, nextLines, (code) => roleOf.get(code) ?? null);
  // Only a choice about the lines' VAT sets it for the day: changing it, or keeping it as it is. A document draft moved
  // to another day, or given other words or another account, keeps the scheme its VAT was set under, and live `look`
  // compares that with its day's.
  const vatSetUnder =
    row.dossierId !== null && (input.keepVat === true || vatOfLinesChanged(row.lines, nextLines))
      ? await vatSetUnderOn(tx, row.adminId, nextEntryDate)
      : undefined;
  const [updated] = await tx
    .update(financeProposals)
    .set({
      ...(input.entryDate !== undefined ? { entryDate: input.entryDate } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.counterpartyId !== undefined ? { counterpartyId: input.counterpartyId } : {}),
      ...(input.invoiceNumber !== undefined ? { invoiceNumber: input.invoiceNumber } : {}),
      ...(lines !== undefined
        ? {
            lines,
            fxDate: atRate ? atRate.fxDate : keptFxDate(row, lines),
            fxFrom: atRate ? atRate.fxFrom : keptFxFrom(row, lines),
          }
        : {}),
      ...(origin !== row.origin ? { origin } : {}),
      madeBy,
      edited: authorship.edited,
      linesBy: authorship.linesBy,
      // The day the rules gave it stays known, so their dating checks hold until someone picks another day.
      ruleDay: ruleDayOf(row),
      ...(vatSetUnder ? { vatSetUnder } : {}),
      version: row.version + 1,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, row.id))
    .returning();
  if (!updated) throw notFound('Proposal');
  await emitSaved(ctx, updated);
  // A receipt's draft edited: the line's payment of it follows its amount; a payment edited is the owner's, and the
  // receipt stops following it.
  const follows = row.dossierId ? await followingReceipts(tx, [row.dossierId]) : [];
  for (const dossierId of follows) await followReceiptPayment(tx, ctx, dossierId, ownerId);
  const ended =
    updated.origin?.kind === 'pays_item' && updated.bankLineId && updated.edited
      ? await forgetLineOfReceipts(tx, ctx, updated.bankLineId)
      : 0;
  publishFinanceChanged(ctx, ownerId, row.adminId, [
    'proposals',
    ...(follows.length > 0 ? (['bank'] as const) : []),
    ...(ended > 0 ? (['dossiers'] as const) : []),
  ]);
  // An invoice's draft whose lines changed may hold another rate: credit notes Whombat drafted at its old one follow.
  if (lines !== undefined) await redraftLinkedCredits(tx, ctx, row.dossierId, ownerId);
  if (row.lines.some((l) => l.itemRef !== null) || updated.lines.some((l) => l.itemRef !== null)) {
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
  }
  return updated;
}

/**
 * Rejects a draft: its dossier goes back to where its questions leave it and its bank line is `new`, for another
 * booking. The owner's reason stays on the proposal to read; the event carries none.
 */
export async function rejectProposal(
  tx: Tx,
  ctx: ApplyContext,
  input: { proposalId: string; expectedVersion: number; reason?: string | undefined },
  ownerId: string,
): Promise<ProposalRow> {
  const row = await lockedProposal(tx, ctx.burrow.id, input.proposalId);
  await checkVersion(tx, row, input.expectedVersion);
  if (row.status !== 'draft' && row.status !== 'approved') throw conflict('Only a draft can be rejected.');
  const [updated] = await tx
    .update(financeProposals)
    .set({
      status: 'rejected',
      version: row.version + 1,
      rejectReason: input.reason?.trim() ? input.reason.trim().slice(0, 300) : null,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, row.id))
    .returning();
  if (!updated) throw notFound('Proposal');
  const freed = await freeSources(tx, ctx, row, 'proposed');
  // A receipt's draft rejected: the payment that waited for it goes too, and the receipt lets its line go. A payment
  // rejected: the receipt stops following that line.
  const follows = row.dossierId ? await followingReceipts(tx, [row.dossierId]) : [];
  for (const dossierId of follows) await receiptDraftRejected(tx, ctx, dossierId, ownerId);
  if (follows.length > 0 && !freed.includes('bank')) freed.push('bank');
  if (follows.length > 0 && !freed.includes('dossiers')) freed.push('dossiers');
  if (
    row.origin?.kind === 'pays_item' &&
    row.bankLineId &&
    (await forgetLineOfReceipts(tx, ctx, row.bankLineId)) > 0 &&
    !freed.includes('dossiers')
  )
    freed.push('dossiers');
  await ctx.emit({
    type: 'finance.proposal_rejected',
    kind: 'System',
    text: null,
    where: null,
    payload: { administrationId: row.adminId, proposalId: row.id, version: updated.version },
  });
  publishFinanceChanged(ctx, ownerId, row.adminId, ['proposals', ...freed]);
  if (freed.includes('questions') || freed.includes('bank') || row.lines.some((l) => l.itemRef !== null))
    publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return updated;
}

/** What giving a proposal's sources back changed, for the owner's apps. */
export type FreedArea = 'dossiers' | 'bank' | 'questions';

/**
 * Gives a proposal's dossier and bank line back, when they are still in the state `from` left them (`proposed` for a
 * rejected draft, `booked` for a reversed entry) and still point to this proposal: the bank line as `new`, the dossier
 * as its questions leave it (`giveDossierBack`).
 */
async function freeSources(
  tx: Tx,
  ctx: ApplyContext,
  proposal: Pick<ProposalRow, 'id' | 'dossierId' | 'bankLineId'>,
  from: 'proposed' | 'booked',
): Promise<FreedArea[]> {
  const areas: FreedArea[] = [];
  if (proposal.dossierId) {
    const back = await giveDossierBack(tx, ctx, proposal.dossierId, from);
    if (back) areas.push('dossiers', ...(back.questions ? (['questions'] as const) : []));
  }
  if (proposal.bankLineId) {
    const freed = await tx
      .update(financeBankLines)
      .set({ status: 'new', proposalId: null, waitingSince: ctx.now, updatedAt: ctx.now })
      .where(
        and(
          eq(financeBankLines.id, proposal.bankLineId),
          eq(financeBankLines.status, from),
          eq(financeBankLines.proposalId, proposal.id),
        ),
      )
      .returning({ id: financeBankLines.id });
    if (freed.length > 0) areas.push('bank');
  }
  return areas;
}

/**
 * A dossier whose draft went or whose booking was reversed goes back to where the planner puts it, never straight to
 * `ready`: `ready` when everything about it is settled, else `needs_review` with its questions open (a draft made before
 * drafts waited for them may have left some). It is planned as it stood with its draft, and its questions are brought in
 * line as any change of a dossier brings them. No draft follows by itself: the owner asks for one (`draftStrandedDossiers`
 * leaves a rejected or reversed one alone). Null when it isn't in the state `from` any more.
 */
async function giveDossierBack(
  tx: Tx,
  ctx: ApplyContext,
  dossierId: string,
  from: 'proposed' | 'booked',
): Promise<{ questions: boolean } | null> {
  const [dossier] = await tx
    .select()
    .from(financeDossiers)
    .where(eq(financeDossiers.id, dossierId))
    .for('update');
  if (dossier?.status !== from) return null;
  const plan = await planDossier(
    tx,
    { ...dossier, status: 'proposed' },
    { today: dayIn(ctx.now, ctx.burrow.timeZone), promote: true, duplicates: 'keep' },
  );
  const [row] = await tx
    .update(financeDossiers)
    .set({
      status: plan.status,
      checks: plan.checks,
      duplicateOf: plan.duplicateOf,
      version: dossier.version + 1,
      updatedAt: ctx.now,
    })
    .where(eq(financeDossiers.id, dossier.id))
    .returning();
  if (!row) return null;
  const changed = await syncQuestions(tx, ctx, row, plan.wanted, { by: null });
  // Signed as every change of a dossier is: ids, status and counts.
  await ctx.emit({
    type: 'finance.dossier_changed',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      dossierId: row.id,
      administrationId: row.adminId,
      version: row.version,
      status: row.status,
      created: false,
      questionsAsked: changed.asked,
      questionsClosed: changed.closed.length,
    },
  });
  return { questions: changed.asked > 0 || changed.closed.length > 0 };
}

/** After a proposal is posted: its dossier and bank line are booked, and its counterparty learns the owner's choice. */
export async function afterPosting(
  tx: Tx,
  ctx: ApplyContext,
  proposal: ProposalRow,
  ownerId: string,
): Promise<void> {
  let bookedDossier: { id: string; adminId: string | null; kind: string } | null = null;
  if (proposal.dossierId) {
    const [dossier] = await tx
      .select({
        id: financeDossiers.id,
        status: financeDossiers.status,
        adminId: financeDossiers.adminId,
        kind: financeDossiers.kind,
      })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, proposal.dossierId))
      .for('update');
    if (dossier) {
      await setDossierStatus(tx, dossier, 'booked', ctx.now);
      bookedDossier = dossier;
    }
  }
  // Approving checked, under lock, that the line waits on this very draft.
  if (proposal.bankLineId) {
    await tx
      .update(financeBankLines)
      .set({ status: 'booked', proposalId: proposal.id, updatedAt: ctx.now })
      .where(
        and(
          eq(financeBankLines.id, proposal.bankLineId),
          eq(financeBankLines.status, 'proposed'),
          eq(financeBankLines.proposalId, proposal.id),
        ),
      );
  }
  const learned = await learnDefaults(tx, ctx, proposal);
  // A payment of one party's invoice teaches its account, so its next payment pairs by the account too.
  await learnPaymentIban(tx, ctx, proposal);
  if (bookedDossier) {
    // Its credit notes' drafts follow how it was booked now (and any defaults just learned).
    await redraftCreditNotesOf(tx, ctx, ownerId, bookedDossier);
  }
  if (learned) {
    // Untouched suspense rule drafts of this counterparty in this business follow its learned account.
    await redraftForLearnedDefaults(
      tx,
      ctx,
      ownerId,
      learned.adminId,
      learned.counterpartyId,
      learned.sale ? 'sale' : 'purchase',
    );
  }
  await forgetSettledWaits(tx, proposal);
}

/** A *Later* on an item this booking settled waits for nothing any more: its row goes. */
async function forgetSettledWaits(tx: Tx, proposal: ProposalRow): Promise<void> {
  const refs = [...new Set(proposal.lines.flatMap((l) => (l.itemRef ? [l.itemRef] : [])))];
  if (refs.length === 0) return;
  const waits = await tx
    .select({ itemRef: financeItemWaits.itemRef })
    .from(financeItemWaits)
    .where(and(eq(financeItemWaits.adminId, proposal.adminId), inArray(financeItemWaits.itemRef, refs)));
  if (waits.length === 0) return;
  const open = new Set(
    (await openItems(tx, [proposal.adminId], { side: 'payable', itemRefs: waits.map((w) => w.itemRef) })).map(
      (i) => i.itemRef,
    ),
  );
  const settled = waits.map((w) => w.itemRef).filter((ref) => !open.has(ref));
  if (settled.length > 0)
    await tx
      .delete(financeItemWaits)
      .where(and(eq(financeItemWaits.adminId, proposal.adminId), inArray(financeItemWaits.itemRef, settled)));
}

/**
 * The account an invoice of a counterparty was booked on, and its VAT code, become that counterparty's defaults in
 * the administration: the owner's latest approved choice is the best guess for the next invoice. Only a booking of an
 * invoice teaches, told by what it books rather than its label: it books a dossier of the counterparty's (an invoice,
 * credit note or receipt), no bank line, and its main line is on the dossier's own side (revenue for a sale, an expense
 * or asset for a purchase). A line on an account Whombat books by role (VAT, payables, suspense) is never the choice.
 * Reverse charge teaches the Dutch rate it was booked at too.
 */
async function learnDefaults(
  tx: Tx,
  ctx: Pick<ApplyContext, 'now'>,
  proposal: ProposalRow,
): Promise<{ adminId: string; counterpartyId: string; sale: boolean } | null> {
  if (!proposal.counterpartyId || !proposal.dossierId || proposal.bankLineId) return null;
  const [dossier] = await tx
    .select({
      id: financeDossiers.id,
      burrowId: financeDossiers.burrowId,
      adminId: financeDossiers.adminId,
      kind: financeDossiers.kind,
      counterpartyId: financeDossiers.counterpartyId,
      relatedDossierId: financeDossiers.relatedDossierId,
      fields: financeDossiers.fields,
    })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, proposal.dossierId));
  if (!dossier || dossier.counterpartyId !== proposal.counterpartyId || dossier.kind === 'other') return null;
  const sale = dossier.kind === 'sales_invoice' || dossier.kind === 'sales_credit_note';
  const codes = [...new Set(proposal.lines.map((l) => l.accountCode))];
  const chart = await tx
    .select({ code: financeAccounts.code, role: financeAccounts.role, type: financeAccounts.type })
    .from(financeAccounts)
    .where(and(eq(financeAccounts.adminId, proposal.adminId), inArray(financeAccounts.code, codes)));
  const accountOf = new Map(chart.map((a) => [a.code, a]));
  const onSide = (code: string) => {
    const account = accountOf.get(code);
    if (!account) return false;
    // A purchase may teach the bank-costs account too: a payment provider's invoices are bank costs.
    return sale ? account.role === null && account.type === 'revenue' : fitsSupplierAccount(account);
  };
  const main = proposal.lines
    .filter((l) => !l.itemRef && onSide(l.accountCode))
    .sort((a, b) => b.debit + b.credit - (a.debit + a.credit))[0];
  if (!main) {
    // Even if this invoice booked on a non-side account, any waiting suspense drafts can follow an already-learned account.
    const [party] = await tx
      .select({ defaultAccountCode: financeCounterparties.defaultAccountCode })
      .from(financeCounterparties)
      .where(eq(financeCounterparties.id, proposal.counterpartyId));
    return party?.defaultAccountCode[proposal.adminId]
      ? { adminId: proposal.adminId, counterpartyId: proposal.counterpartyId, sale }
      : null;
  }
  const [party] = await tx
    .select()
    .from(financeCounterparties)
    .where(eq(financeCounterparties.id, proposal.counterpartyId))
    .for('update');
  if (!party) return null;
  const [admin] = await tx
    .select({
      id: financeAdministrations.id,
      startDate: financeAdministrations.startDate,
      vatFiling: financeAdministrations.vatFiling,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, proposal.adminId));
  const schemes = admin ? await loadAdminVatSchemes(tx, admin) : [];
  const schemeOnEntry = admin
    ? vatSchemeOn(schemes, proposal.entryDate, (admin.vatFiling as VatFiling | null) ?? null)
    : null;
  const grossCredit =
    dossier.kind === 'purchase_credit_note' && (await creditedInvoiceBooking(tx, dossier)) === 'gross';
  // On KOR or wholly exempt (and credit notes of gross bookings), `none` is gross drafting: learn the supplier's
  // account, never store `none` as its VAT default so it drafts at its rate again after a switch back to returns. A
  // document that shows VAT booked as `none` on a standard day is such a draft too (made before the scheme's dates
  // changed): its `none` says nothing about the supplier.
  const rawVat: VatCode | null = main.vatCode && main.vatCode !== 'review' ? main.vatCode : null;
  const vat: VatCode | null =
    rawVat === 'none' &&
    (isNoVatScheme(schemeOnEntry) || grossCredit || documentVatTotal(dossier.fields) !== 0)
      ? null
      : rawVat;
  const account = { ...party.defaultAccountCode, [proposal.adminId]: main.accountCode };
  const vatCodes = { ...party.defaultVatCode };
  if (vat) vatCodes[proposal.adminId] = vat;
  // Reverse charge keeps the Dutch rate it was booked at beside its code, so the supplier's next invoice that shows
  // none (0%) drafts complete; another code leaves no rate behind.
  const rates = { ...party.defaultVatRate };
  const rate = vat && isReverseCharge(vat) ? reverseChargeRateOf(main.vatRate) : null;
  if (rate) rates[proposal.adminId] = rate;
  else if (vat && !isReverseCharge(vat)) delete rates[proposal.adminId];
  const changed =
    party.defaultAccountCode[proposal.adminId] !== main.accountCode ||
    (vat !== null && party.defaultVatCode[proposal.adminId] !== vat) ||
    party.defaultVatRate[proposal.adminId] !== rates[proposal.adminId];
  if (changed) {
    await tx
      .update(financeCounterparties)
      .set({
        defaultAccountCode: account,
        defaultVatCode: vatCodes,
        defaultVatRate: rates,
        updatedAt: ctx.now,
      })
      .where(eq(financeCounterparties.id, party.id));
  }
  return { adminId: proposal.adminId, counterpartyId: party.id, sale };
}

/** After an entry is reversed: the dossier and bank line its proposal booked are open for a new booking. */
export async function afterReversal(
  tx: Tx,
  ctx: ApplyContext,
  reversedEntryId: string,
  ownerId: string,
): Promise<FreedArea[]> {
  const [source] = await tx
    .select({
      id: financeProposals.id,
      dossierId: financeProposals.dossierId,
      bankLineId: financeProposals.bankLineId,
    })
    .from(financeEntries)
    .innerJoin(financePostings, eq(financePostings.id, financeEntries.postingId))
    .innerJoin(financeProposals, eq(financeProposals.id, financePostings.proposalId))
    .where(eq(financeEntries.id, reversedEntryId));
  if (!source) return [];
  const freed = await freeSources(tx, ctx, source, 'booked');
  if (source.dossierId) {
    const [dossier] = await tx
      .select({ id: financeDossiers.id, adminId: financeDossiers.adminId, kind: financeDossiers.kind })
      .from(financeDossiers)
      .where(eq(financeDossiers.id, source.dossierId));
    // Its credit notes' drafts no longer follow a booking it doesn't have.
    if (dossier) await redraftCreditNotesOf(tx, ctx, ownerId, dossier);
  }
  return freed;
}

/** Proposals of a burrow, newest first, `cursor` being the last one's `createdAt|id`. */
export async function listProposals(
  db: Reader,
  burrowId: string,
  query: {
    administrationId?: string;
    status?: ProposalRow['status'];
    dossierId?: string;
    bankLineId?: string;
    cursor?: string;
    limit: number;
  },
  protocolMinor?: number,
): Promise<{ proposals: FinanceProposal[]; nextCursor: string | null }> {
  const [at, id] = query.cursor ? query.cursor.split('|') : [];
  const when = at ? new Date(at) : null;
  // A cursor this list never gave can't name a page: refused, rather than failing in the database.
  if (query.cursor && (!when || Number.isNaN(when.getTime()) || !id))
    throw badRequest('That page doesn’t exist.');
  // The time goes in as text: a raw fragment doesn't convert a Date the way a column comparison does.
  const after =
    when && id
      ? sql`(${financeProposals.createdAt}, ${financeProposals.id}) < (${when.toISOString()}::timestamptz, ${id})`
      : undefined;
  return inSnapshot(db, async (snap) => {
    const rows = await snap
      .select()
      .from(financeProposals)
      .where(
        and(
          eq(financeProposals.burrowId, burrowId),
          query.administrationId ? eq(financeProposals.adminId, query.administrationId) : undefined,
          query.status ? eq(financeProposals.status, query.status) : undefined,
          query.dossierId ? eq(financeProposals.dossierId, query.dossierId) : undefined,
          query.bankLineId ? eq(financeProposals.bankLineId, query.bankLineId) : undefined,
          after,
        ),
      )
      .orderBy(sql`${financeProposals.createdAt} desc, ${financeProposals.id} desc`)
      .limit(query.limit + 1);
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    return {
      proposals: await withProblems(snap, page, protocolMinor),
      nextCursor: rows.length > query.limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
    };
  });
}
