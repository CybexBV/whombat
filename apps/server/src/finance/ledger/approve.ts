/**
 * Approving a booking proposal posts it, in one command (docs/architecture/finance.md): the proposal is frozen as
 * approved (`approved_snapshot`, the approver, the time), posted to the administration's ledger of record with the
 * approval's idempotency key, and marked posted with its entry. Pressing again with the same key answers the first
 * result and writes nothing; a stale version is refused with the proposal as it is now. Reversing a posted entry is the
 * only way to undo one. Both emit their event (ids and versions only) and tell the owner's apps.
 */
import type { AccountRole, DraftLookReason, JsonObject, JsonValue, ProposalLine } from '@whombat/core';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import type { ApplyContext } from '../../commit/types';
import type { Db, Tx } from '../../db/client';
import {
  financeAccounts,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeDossiers,
  financeEntries,
  financeLines,
  financePostings,
  financeProposals,
  financeQuestions,
} from '../../db/schema/index';
import { publishHomeChanged } from '../../home/notify';
import { ApiError, conflict, notFound } from '../../lib/errors';
import { otherOwnAccount, ownBankAccounts } from '../bank/own-accounts';
import { answerDraftStillFits, isChartBoundAnswerDraft } from '../booking/answers';
import { checkPayrollBoundForApproval } from '../booking/answers-payroll';
import { isManualHandWork, ruleDated } from '../booking/drafts';
import { checkDraftLookForApproval, type DraftLookResult, LookTimeoutError } from '../booking/look';
import { korReasonsHoldingBook } from '../booking/look-kor';
import { checkPurchasePair } from '../booking/pairs';
import { untouchedInStoppedBusiness } from '../documents/stopped';
import { liveTwins } from '../documents/twins';
import { draftCreditItem } from '../fx/credit-check';
import { financeError, publishFinanceChanged, staleError } from '../module';
import { exactCents } from '../reports/balances';
import { arrivalRefuses, arrivalWaits } from '../vat-filing/late';
import { afterVatBooksChanged, checkVatSettlementFits } from '../vat-filing/refresh';
import { vatHoldForApproval } from '../vat-schemes';
import {
  filterLookReasonsForMinor,
  type ProposalRow,
  readsFinanceVatScheme,
  toFinanceProposal,
} from '../views';
import {
  bankDraftItemSettlements,
  checkBankDraftItem,
  checkBankLineFits,
  checkCreditLinkFits,
  checkDossierFits,
} from './fits';
import { lineLinkMisfit } from './links';
import { isBankBooking, problemFacts, proposalProblems } from './problems';
import { ledgerFor } from './whombat';

export interface ApproveInput {
  proposalId: string;
  expectedVersion: number;
  idempotencyKey: string;
  /** The card or decision the approval came through, when it came through one. */
  decisionRef?: string | null;
  /** The import whose booking this is (an opening balance), kept on the entry. */
  importId?: string | null;
  /** Sent by *Book all*: re-checks live `look` reasons under the write lock and keeps `pressId` in the signed event. */
  bookAll?: { pressId: string } | undefined;
  /**
   * Checks what *Book all* checks (the draft's problems, then its live `look` reasons) without being a press of it: the
   * one tap that books an invoice with its payment books only what *Book all* would.
   */
  checkAsBookAll?: boolean | undefined;
  /**
   * With `checkAsBookAll`: live `look` reasons the caller weighed already, more closely than `look` can, so they don't
   * refuse (the tap's own payment, which the pair weighed against its supplier's other bills, not every supplier's).
   */
  weighed?: readonly DraftLookReason['code'][] | undefined;
  /** Server-internal override for the live `look` check time budget (defaults to `LOOK_CHECK_BUDGET_MS`). */
  lookBudgetMs?: number | undefined;
  /** The approving app's session minor (absent for the assistant or tests): what its `needs_look` reasons may hold. */
  protocolMinor?: number | undefined;
}

export interface ApproveResult {
  proposal: ProposalRow;
  entryId: string;
  /** The key was used before: this is the first press's result. */
  replay: boolean;
}

/** What an approval freezes: the booking exactly as it is posted. */
export interface ApprovedSnapshot {
  version: number;
  kind: string;
  entryDate: string;
  description: string;
  counterpartyId: string | null;
  invoiceNumber: string | null;
  lines: ProposalLine[];
}

async function proposalFor(tx: Tx, burrowId: string, id: string, lock: boolean): Promise<ProposalRow> {
  const q = tx
    .select()
    .from(financeProposals)
    .where(and(eq(financeProposals.id, id), eq(financeProposals.burrowId, burrowId)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw notFound('Proposal');
  return row;
}

/** Refuses an approval with the draft's `look` reasons as the saving app knows them (newer ones downgraded or left out). */
function refuseForLook(reasons: readonly DraftLookReason[], protocolMinor: number | undefined): never {
  const shown = filterLookReasonsForMinor(reasons, protocolMinor);
  throw financeError('needs_look', 'This draft needs a look before booking.', {
    ...(shown[0] ? { reason: shown[0] as unknown as JsonObject } : {}),
    reasons: shown as unknown as JsonValue,
  });
}

/** Approves and posts a proposal (see the header). `ownerId` is the approver: only the owner approves. */
export async function approveAndPost(
  tx: Tx,
  ctx: ApplyContext,
  input: ApproveInput,
  ownerId: string,
): Promise<ApproveResult> {
  const burrowId = ctx.burrow.id;
  const [earlier] = await tx
    .select({ proposalId: financePostings.proposalId, entryId: financePostings.ledgerRef })
    .from(financePostings)
    .where(
      and(eq(financePostings.burrowId, burrowId), eq(financePostings.idempotencyKey, input.idempotencyKey)),
    );
  if (earlier) {
    if (earlier.proposalId !== input.proposalId || !earlier.entryId)
      throw conflict('That key was used for something else.');
    return {
      proposal: await proposalFor(tx, burrowId, input.proposalId, false),
      entryId: earlier.entryId,
      replay: true,
    };
  }
  const row = await proposalFor(tx, burrowId, input.proposalId, true);
  const [admin] = await tx
    .select({
      id: financeAdministrations.id,
      startDate: financeAdministrations.startDate,
      baseCurrency: financeAdministrations.baseCurrency,
      vatFiling: financeAdministrations.vatFiling,
      ledgerOfRecord: financeAdministrations.ledgerOfRecord,
      korEndedOn: financeAdministrations.korEndedOn,
    })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, row.adminId));
  if (!admin) throw notFound('Administration');
  // In *Book all* a draft an earlier booking of the same run made again (a credit note following its invoice) is one
  // to skip, not a change on another device that stops the run.
  if (input.bookAll && row.status === 'superseded') throw financeError('draft_outdated', OUTDATED);
  if (row.version !== input.expectedVersion) {
    const facts = await problemFacts(
      tx,
      admin,
      row.entryDate,
      row.lines.map((l) => l.accountCode),
      row.dossierId,
    );
    throw staleError(
      toFinanceProposal(row, proposalProblems(row.lines, facts, row)) as unknown as JsonObject,
    );
  }
  if (row.status !== 'draft') throw conflict('Only a draft can be approved.');
  await checkDraftFits(tx, row, admin.baseCurrency, true, input.protocolMinor);
  // What the draft's VAT holds it on refuses every approval, not only *Book all*'s (which reads it with the rest of live
  // `look` below).
  const asBookAll = Boolean(input.bookAll || input.checkAsBookAll);
  if (!asBookAll) await checkVatHold(tx, row, input.protocolMinor);
  if (asBookAll) {
    // Hard draft problems refuse before live `look` reasons, so a draft that wouldn't post stops *Book all*.
    const facts = await problemFacts(
      tx,
      admin,
      row.entryDate,
      row.lines.map((l) => l.accountCode),
      row.dossierId,
    );
    const problems = proposalProblems(row.lines, facts, row);
    if (problems.length > 0)
      throw financeError('proposal_problems', 'This booking can’t be posted yet.', { problems });
    let look: DraftLookResult;
    try {
      look = await checkDraftLookForApproval(tx, row, { budgetMs: input.lookBudgetMs });
    } catch (error) {
      if (error instanceof LookTimeoutError) {
        throw new ApiError('unavailable', error.message, { details: { code: 'look_timeout' } });
      }
      throw error;
    }
    const weighed = new Set<string>(input.weighed ?? []);
    const left = look.reasons.filter((r) => !weighed.has(r.code));
    if (left.length > 0) refuseForLook(left, input.protocolMinor);
  } else {
    // *Book* (and the assistant's card) never posts a sale without VAT from the KOR crossing on or after KOR ended.
    const held = await korReasonsHoldingBook(tx, row, admin);
    if (held.length > 0) refuseForLook(held, input.protocolMinor);
  }
  const snapshot: ApprovedSnapshot = {
    version: row.version,
    kind: row.kind,
    entryDate: row.entryDate,
    description: row.description,
    counterpartyId: row.counterpartyId,
    invoiceNumber: row.invoiceNumber,
    lines: row.lines,
  };
  const posted = await ledgerFor(admin.ledgerOfRecord).post(tx, ctx, {
    administrationId: admin.id,
    proposalId: row.id,
    proposalVersion: row.version,
    kind: snapshot.kind,
    bankLineId: row.bankLineId,
    dossierId: row.dossierId,
    entryDate: snapshot.entryDate,
    description: snapshot.description,
    lines: snapshot.lines,
    idempotencyKey: input.idempotencyKey,
    importId: input.importId ?? null,
  });
  const [proposal] = await tx
    .update(financeProposals)
    .set({
      status: 'posted',
      version: row.version + 1,
      approvedSnapshot: snapshot as unknown as JsonObject,
      approvedAt: ctx.now,
      approvedBy: ownerId,
      decisionRef: input.decisionRef ?? null,
      entryId: posted.entryId,
      updatedAt: ctx.now,
    })
    .where(eq(financeProposals.id, row.id))
    .returning();
  if (!proposal) throw notFound('Proposal');
  await ctx.emit({
    type: 'finance.proposal_posted',
    kind: 'System',
    text: null,
    where: null,
    payload: {
      administrationId: admin.id,
      proposalId: row.id,
      version: proposal.version,
      entryId: posted.entryId,
      entryNumber: posted.entryNumber,
      lineCount: snapshot.lines.length,
      ...(input.bookAll ? { bookAllPressId: input.bookAll.pressId } : {}),
    },
  });
  publishFinanceChanged(ctx, ownerId, admin.id, [
    'proposals',
    'entries',
    'reports',
    ...(row.dossierId ? (['dossiers'] as const) : []),
    ...(row.bankLineId ? (['bank'] as const) : []),
  ]);
  // A filed VAT return's settlement draft follows what was booked (and a change to its figures is dated).
  await afterVatBooksChanged(tx, ctx, ownerId, admin.id, [snapshot.entryDate]);
  // *Book all* refreshes the Inbox once when it ends (the app asks for it), not once per draft.
  if (admin.baseCurrency === 'EUR' && !input.bookAll) publishHomeChanged(ctx, [ownerId], ['needsYou']);
  return { proposal, entryId: posted.entryId, replay: false };
}

const OUTDATED =
  'This draft no longer fits: its invoice or what is still open changed since. Make the draft again.';

const INVOICE_NOT_BOOKED =
  'Book its invoice first: a credit note in another currency takes the rate its invoice is booked at.';

const ITEM_NOT_IN_BOOKS = 'Its invoice isn’t in the books yet: book it first, and this payment waits for it.';

type Reader = Db | Tx;

/**
 * Refuses a draft its VAT holds (`vatHoldForApproval`): `needs_look` with the hold from minor 61, and `draft_outdated`
 * for an older app, as making the draft again settles both holds. The assistant's post card asks it first.
 */
export async function checkVatHold(db: Reader, row: ProposalRow, protocolMinor?: number): Promise<void> {
  const hold = await vatHoldForApproval(db, row);
  if (!hold) return;
  if (!readsFinanceVatScheme(protocolMinor)) throw financeError('draft_outdated', OUTDATED);
  throw financeError('needs_look', 'This draft needs a look before booking.', {
    reason: hold as unknown as JsonObject,
    reasons: [hold] as unknown as JsonValue,
  });
}

/**
 * Whether a draft still fits what it books: its dossier, its bank line, what is open of the items it pays, and where
 * its lines point (`draft_outdated`, `bank_line_mismatch` otherwise). Approving checks it with the dossier locked; the assistant's
 * card checks it first, so the owner is never asked a yes that would only fail.
 */
export async function checkDraftFits(
  db: Reader,
  row: ProposalRow,
  baseCurrency: string,
  lock = false,
  protocolMinor?: number,
): Promise<void> {
  await checkDossier(db, row, lock);
  await checkStoppedBusiness(db, row);
  await checkArrival(db, row, protocolMinor);
  await checkDossierTwin(db, row);
  await checkCreditLink(db, row);
  const line = await checkBankLine(db, row, baseCurrency, lock);
  await checkOpenItems(db, row, line);
  // Its lines still point only into its business. An import's lines are Whombat's own reading of the business's file.
  if (row.madeBy !== 'import' && (await lineLinkMisfit(db, row)))
    throw financeError('draft_outdated', OUTDATED);
  // Unedited quick-answer and paired own-transfer drafts still fit the form and chart (edited drafts are the owner's work).
  if (isChartBoundAnswerDraft(row)) {
    const [[adminRow], chart] = await Promise.all([
      db
        .select({ formKind: financeAdministrations.formKind })
        .from(financeAdministrations)
        .where(eq(financeAdministrations.id, row.adminId)),
      db
        .select({
          code: financeAccounts.code,
          name: financeAccounts.name,
          type: financeAccounts.type,
          role: financeAccounts.role,
          activeFrom: financeAccounts.activeFrom,
          activeUntil: financeAccounts.activeUntil,
        })
        .from(financeAccounts)
        .where(eq(financeAccounts.adminId, row.adminId)),
    ]);
    if (
      !answerDraftStillFits(row, (adminRow?.formKind as 'bv' | 'eenmanszaak' | 'other' | null) ?? null, chart)
    ) {
      throw financeError('draft_outdated', OUTDATED);
    }
    // Recheck the live own-account rule for unedited private answers in case the counterparty IBAN was registered
    // as another bank account of this business after the draft was made.
    if (
      line?.counterpartyIban &&
      row.origin?.kind === 'answer' &&
      (row.origin.answer === 'money_to_you' || row.origin.answer === 'money_from_you')
    ) {
      const ownAccounts = await ownBankAccounts(db, [row.adminId]);
      const own = otherOwnAccount(line, ownAccounts);
      if (own) {
        throw financeError(
          'draft_outdated',
          `This payment is to your own ${own.name} account: reject this draft, then choose Own transfer or Not to book.`,
          {
            reason: 'own_account_line',
            bankAccountId: own.id,
            bankAccountName: own.name,
            hasStatements: own.hasStatements,
          },
        );
      }
    }
  }
  await checkPayrollBoundForApproval(db, row);
  await checkPurchasePair(db, row);
  // A VAT settlement still settles what its filed return needs, on a day it may be booked on.
  await checkVatSettlementFits(db, row);
}

/**
 * A draft for a dossier books it only while the dossier waits on it (`proposed`) in the draft's own business:
 * otherwise the dossier moved or changed after the draft was made, and posting would book the wrong thing. Nor while a
 * question about it is open (a draft made before drafts waited for the answers): a booked dossier takes no answer, so
 * the question would stay open for good.
 */
async function checkDossier(db: Reader, row: ProposalRow, lock: boolean): Promise<void> {
  if (!row.dossierId) return;
  const read = db
    .select({ adminId: financeDossiers.adminId, status: financeDossiers.status })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, row.dossierId));
  const [dossier] = lock ? await read.for('update') : await read;
  const [asks] =
    dossier?.adminId === row.adminId && dossier.status === 'proposed'
      ? await db
          .select({ id: financeQuestions.id })
          .from(financeQuestions)
          .where(and(eq(financeQuestions.dossierId, row.dossierId), eq(financeQuestions.status, 'open')))
          .limit(1)
      : [];
  const problem = checkDossierFits(
    row,
    dossier ? { adminId: dossier.adminId, status: dossier.status, hasOpenQuestion: Boolean(asks) } : null,
  );
  if (problem === 'draft_outdated') throw financeError('draft_outdated', OUTDATED);
  if (problem === 'dossier_not_ready')
    throw financeError('not_ready', 'Answer this document’s questions first, then post its booking.');
}

/**
 * A draft Whombat made for a document in a business that stopped before the document's day (or, undated, stopped at
 * all) is about to go: stopping the business routes such a document again, and approving its draft first would book it
 * in the stopped business. Whatever the owner answered, edited or made themselves stays bookable.
 */
async function checkStoppedBusiness(db: Reader, row: ProposalRow): Promise<void> {
  if (!row.dossierId) return;
  const [admin] = await db
    .select({ id: financeAdministrations.id, endedOn: financeAdministrations.endedOn })
    .from(financeAdministrations)
    .where(eq(financeAdministrations.id, row.adminId));
  if (!admin?.endedOn) return;
  const [dossier] = await db.select().from(financeDossiers).where(eq(financeDossiers.id, row.dossierId));
  if (dossier && (await untouchedInStoppedBusiness(db, dossier, [admin])).ok)
    throw financeError('draft_outdated', STOPPED_BEFORE, { reason: 'business_stopped' });
}

const STOPPED_BEFORE =
  'This business stopped before this invoice’s date. Whombat is checking which business it belongs to.';

/**
 * A draft dated by the rule for a purchase books on the day its document arrived says (`vat-filing/arrival.ts`), also
 * after new words or lines. One dated on a day the rule no longer gives (made before the rule, or before the day was
 * known) is refused until the owner says when it arrived, which dates it again, or dates it themselves. One whose
 * mail's own date Finance still looks up waits until it has, from any app. One drafted while the owner is still asked
 * waits for the answer, except from an app that can't ask it: there it books on the day the rule gives meanwhile.
 */
async function checkArrival(db: Reader, row: ProposalRow, protocolMinor: number | undefined): Promise<void> {
  if (!row.dossierId || !ruleDated(row)) return;
  const wait = (await arrivalWaits(db, [row])).get(row.id);
  if (!arrivalRefuses(wait, protocolMinor)) return;
  if (wait === 'stale')
    throw financeError(
      'not_ready',
      'This invoice goes in the VAT return of the day it reached you, and its booking has another day. Say when it arrived on its page, or change the booking’s date yourself.',
      { reason: 'arrival_day' },
    );
  if (wait === 'lookup')
    throw financeError(
      'not_ready',
      'Finance is still looking up in your mailbox when this invoice reached you. Try again later, or say when it arrived on its page.',
      { reason: 'arrival_lookup' },
    );
  throw financeError(
    'not_ready',
    'Say when this invoice reached you first, on its page: its VAT goes in the return of that day.',
    { reason: 'arrival' },
  );
}

/**
 * Twins are checked again at approval under the write lock: if a non-accepted live twin of this draft's dossier is
 * already booked, posting this draft would book the same purchase twice, so refuse with `draft_outdated`.
 */
async function checkDossierTwin(db: Reader, row: ProposalRow): Promise<void> {
  if (!row.dossierId) return;
  const [dossier] = await db.select().from(financeDossiers).where(eq(financeDossiers.id, row.dossierId));
  if (!dossier || dossier.adminId !== row.adminId) return;
  const twins = await liveTwins(db, dossier);
  const bookedTwin = twins.find((t) => t.status === 'booked');
  if (bookedTwin) {
    throw financeError(
      'draft_outdated',
      'Another document for this purchase is already booked. Check if this is a duplicate.',
      { reason: 'twin_booked', dossierId: bookedTwin.id },
    );
  }
}

/**
 * A credit note linked to its invoice reduces that invoice and no other: every line of the draft on the receivables or
 * payables account names the invoice's item. Whoever made the draft (Whombat before the link changed, the assistant or
 * the owner by hand), one that names another item, or a link that can't settle its invoice any more (paid since, moved,
 * set aside, or in another currency the euros the draft takes off the item now pass what is open), is outdated:
 * posting it would leave the linked invoice open and reduce another, or turn what is owed round. So is a draft that
 * takes nothing off the item or adds to it, and one following its invoice's rate once the invoice holds another
 * (`draftCreditItem`). A credit note in another currency waits until its invoice is booked: it takes the rate the
 * invoice is booked at, which may still change.
 */
async function checkCreditLink(db: Reader, row: ProposalRow): Promise<void> {
  if (!row.dossierId) return;
  const [dossier] = await db
    .select({
      id: financeDossiers.id,
      burrowId: financeDossiers.burrowId,
      kind: financeDossiers.kind,
      adminId: financeDossiers.adminId,
      counterpartyId: financeDossiers.counterpartyId,
      fields: financeDossiers.fields,
      relatedDossierId: financeDossiers.relatedDossierId,
    })
    .from(financeDossiers)
    .where(eq(financeDossiers.id, row.dossierId));
  if (!dossier) return;
  const withItem = row.lines.filter((l) => l.itemRef);
  const items =
    withItem.length > 0
      ? await db
          .select({ code: financeAccounts.code, role: financeAccounts.role })
          .from(financeAccounts)
          .where(
            and(
              eq(financeAccounts.adminId, row.adminId),
              inArray(financeAccounts.code, [...new Set(withItem.map((l) => l.accountCode))]),
              inArray(financeAccounts.role, ['receivables', 'payables']),
            ),
          )
      : [];
  const roleOf = new Map(items.map((a) => [a.code, a.role]));
  const credited = await draftCreditItem(db, dossier, row, roleOf);
  if (credited.link === 'none') return;
  const problem = checkCreditLinkFits(row, credited, roleOf);
  if (problem) throw financeError('draft_outdated', OUTDATED);
  if (credited.link === 'item' && credited.waits)
    throw financeError('not_ready', INVOICE_NOT_BOOKED, {
      reason: 'invoice_not_booked',
      dossierId: dossier.relatedDossierId,
    });
}

/**
 * A bank line's draft books the line as the statement has it. The proposal's bank line is the one link to a statement:
 * a line naming another one would leave a trail to a statement line nobody checked or marked booked. The statement line
 * is the draft's business's and still waits on this very draft (`proposed`, pointing to it), read under lock when
 * approving, so a line another draft took over, or one booked or set aside since, is never booked twice. Its lines on
 * the bank account's ledger account add up to the statement line's signed amount. In another currency their amounts in
 * that currency do, and each one's amount in the books' currency is that amount at its own rate, rounded as drafting
 * rounds it, so a draft can't book other money than the bank moved. Approving marks the statement line booked, so a
 * draft changed to another amount, or off the bank account, would mark it booked for money that never moved. The bank
 * account's ledger account is still an asset with the bank role or none, as settings first allowed it.
 */
type CheckedBankLine = {
  adminId: string;
  bankAccountId: string;
  counterpartyIban: string | null;
};

async function checkBankLine(
  db: Reader,
  row: ProposalRow,
  baseCurrency: string,
  lock = false,
): Promise<CheckedBankLine | null> {
  const mismatch = () =>
    financeError(
      'bank_line_mismatch',
      'This draft doesn’t book the bank line as the statement has it. Put the bank account’s line back, or make the draft again.',
    );
  const read = row.bankLineId
    ? db
        .select({
          adminId: financeBankLines.adminId,
          status: financeBankLines.status,
          proposalId: financeBankLines.proposalId,
          amount: financeBankLines.amount,
          currency: financeBankLines.currency,
          bankAccountId: financeBankLines.bankAccountId,
          counterpartyIban: financeBankLines.counterpartyIban,
        })
        .from(financeBankLines)
        .where(eq(financeBankLines.id, row.bankLineId))
    : null;
  const [line] = read ? (lock ? await read.for('update') : await read) : [];
  const [account] = line
    ? await db
        .select({
          code: financeAccounts.code,
          type: financeAccounts.type,
          role: financeAccounts.role,
          adminId: financeBankAccounts.adminId,
        })
        .from(financeBankAccounts)
        .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
        .where(eq(financeBankAccounts.id, line.bankAccountId))
    : [];
  const problem = checkBankLineFits(
    row,
    line ?? null,
    account ? { ...account, role: account.role as AccountRole | null } : null,
    baseCurrency,
  );
  if (problem === 'draft_outdated') throw financeError('draft_outdated', OUTDATED);
  if (problem === 'bank_account_not_bank')
    throw financeError(
      'bank_line_mismatch',
      'The bank account is booked on a ledger account that isn’t a bank account any more. Choose a bank account in the chart for it first.',
    );
  if (problem === 'bank_line_mismatch') throw mismatch();
  return line
    ? { adminId: line.adminId, bankAccountId: line.bankAccountId, counterpartyIban: line.counterpartyIban }
    : null;
}

/**
 * A payment's draft fixed how much of each open item it settles when it was made. Before posting:
 * - every item the draft names on receivables or payables must exist in the journal in this business and side;
 * - settling past what is open refuses (`settlesPastOpen`);
 * - for any draft except `manual` hand work, the item must still have something open in the payment's direction
 *   (so a payment never pushes an item already open the wrong way further);
 * - any draft on an own-account bank line that still settles an item is refused (`draft_outdated`), whoever made it.
 * A payment is any booking of a bank line, whatever kind it was saved as.
 */
async function checkOpenItems(db: Reader, row: ProposalRow, line: CheckedBankLine | null): Promise<void> {
  // An own-money or cash answer pays its item as a bank line would, so it is held to the same checks.
  if (!isBankBooking(row, row.lines) && row.origin?.kind !== 'item_answer') return;
  const withItem = row.lines.filter((l) => l.itemRef);
  if (withItem.length === 0) return;
  const accounts = await db
    .select({ code: financeAccounts.code, role: financeAccounts.role })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.adminId, row.adminId),
        inArray(financeAccounts.code, [...new Set(withItem.map((l) => l.accountCode))]),
      ),
    );
  const settles = bankDraftItemSettlements(row.lines, new Map(accounts.map((a) => [a.code, a.role])));
  if (settles.size === 0) return;
  const items = await db
    .select({
      itemRef: sql<string>`${financeLines.itemRef}`,
      role: sql<string>`${financeAccounts.role}`,
      // Exact or refused (`too_large`): a rounded sum could let a payment settle more than is open.
      balance: sql<number>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)`.mapWith(
        exactCents,
      ),
    })
    .from(financeLines)
    .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
    .where(
      and(
        eq(financeLines.adminId, row.adminId),
        isNotNull(financeLines.itemRef),
        inArray(financeLines.itemRef, [...new Set(withItem.map((l) => l.itemRef as string))]),
        inArray(financeAccounts.role, ['receivables', 'payables']),
      ),
    )
    .groupBy(financeLines.itemRef, financeAccounts.role);
  const openByKey = new Map(
    items.map((item) => [
      `${item.role} ${item.itemRef}`,
      item.role === 'receivables' ? item.balance : -item.balance,
    ]),
  );
  const manualHandWork = isManualHandWork(row);
  for (const [key, settled] of settles) {
    const open = openByKey.get(key);
    const problem = checkBankDraftItem(
      open === undefined ? { exists: false, open: 0 } : { exists: true, open },
      settled.take,
      manualHandWork,
    );
    if (problem === 'item_not_in_books')
      throw financeError('draft_outdated', ITEM_NOT_IN_BOOKS, { reason: 'item_not_in_books' });
    if (problem === 'item_not_open')
      throw financeError('draft_outdated', OUTDATED, { reason: 'item_not_open' });
  }
  if (line?.counterpartyIban) {
    const ownAccounts = await ownBankAccounts(db, [row.adminId]);
    const own = otherOwnAccount(line, ownAccounts);
    if (own) {
      throw financeError(
        'draft_outdated',
        `This payment is to your own ${own.name} account: reject this draft, then choose Own transfer or Not to book.`,
        {
          reason: 'own_account_line',
          bankAccountId: own.id,
          bankAccountName: own.name,
          hasStatements: own.hasStatements,
        },
      );
    }
  }
}

export interface ReverseInput {
  administrationId: string;
  entryId: string;
  entryDate: string;
  reason: string;
  idempotencyKey: string;
}

/**
 * Reverses a posted entry with a new one dated `entryDate` (see the header). A caller that posts a corrected copy in the
 * same command passes `refreshVat: false` and refreshes the VAT returns once after both, so the moment between them,
 * when a filed return may look whole, never counts.
 */
export async function reverseEntry(
  tx: Tx,
  ctx: ApplyContext,
  input: ReverseInput,
  ownerId: string,
  { refreshVat = true }: { refreshVat?: boolean } = {},
): Promise<{ entryId: string; reversedEntryId: string; replay: boolean }> {
  const [admin] = await tx
    .select({
      id: financeAdministrations.id,
      ledgerOfRecord: financeAdministrations.ledgerOfRecord,
      baseCurrency: financeAdministrations.baseCurrency,
    })
    .from(financeAdministrations)
    .where(
      and(
        eq(financeAdministrations.id, input.administrationId),
        eq(financeAdministrations.burrowId, ctx.burrow.id),
      ),
    );
  if (!admin) throw notFound('Administration');
  const done = await ledgerFor(admin.ledgerOfRecord).reverse(tx, ctx, input);
  if (!done.replay) {
    await ctx.emit({
      type: 'finance.entry_reversed',
      kind: 'System',
      text: null,
      where: null,
      payload: {
        administrationId: admin.id,
        entryId: done.reversedEntryId,
        reversalId: done.entryId,
        reversalNumber: done.entryNumber,
      },
    });
    publishFinanceChanged(ctx, ownerId, admin.id, ['entries', 'reports']);
    if (admin.baseCurrency === 'EUR') publishHomeChanged(ctx, [ownerId], ['needsYou']);
    if (!refreshVat) return { entryId: done.entryId, reversedEntryId: done.reversedEntryId, replay: false };
    const [original] = await tx
      .select({ entryDate: financeEntries.entryDate })
      .from(financeEntries)
      .where(eq(financeEntries.id, done.reversedEntryId));
    await afterVatBooksChanged(tx, ctx, ownerId, admin.id, [
      input.entryDate,
      ...(original ? [original.entryDate] : []),
    ]);
  }
  return { entryId: done.entryId, reversedEntryId: done.reversedEntryId, replay: done.replay };
}
