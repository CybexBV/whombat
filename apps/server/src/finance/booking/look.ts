/**
 * Shared live-`look` evaluation for Finance drafts (docs/architecture/finance.md): one pure function
 * (`evaluateDraftLook`) over a batched snapshot (`loadLookSnapshot`, or `loadSingleDraftLookSnapshot` under approval's
 * write lock) that To do, `finance.bankLines`, `finance.proposalsGet`, `finance.proposalsList`, *Book all*'s check and
 * the assistant's card all call.
 *
 * Output per draft:
 * - `refuses`: whether approval (`checkDraftFits`) would refuse the draft now (reservation notes excluded);
 * - `reasons`: structured reason codes with the facts the apps' words need (refusal reasons first, then `look` notes).
 *
 * Reasons evaluated here:
 * - approval refusals: `item_not_in_books`, `item_not_open`, `bank_line_mismatch`, `draft_outdated`,
 *   `dossier_not_ready`, `own_account_line`;
 * - non-refusal `look` notes: `another_draft_first`, `two_documents`, `batch_line`, `fee_names_party`,
 *   `other_counterparty_iban`, `other_counterparty_name`, `same_amount_other_item`, `part_payment_unlinked`,
 *   `overpayment_suspense`;
 * - non-blocking `ready` notes (`readyNotes`): `unseen_account`.
 */
import type {
  AccountRole,
  AccountType,
  DraftLookReason,
  DraftReadyNote,
  FormKind,
  ProposalItemInfo,
  VatFiling,
} from '@whombat/core';
import { draftTouchesVatReturn, itemRefFor, MoneyRangeError, normalizeIban } from '@whombat/core/finance';
import { FINANCE_NUMBERLESS_MINOR } from '@whombat/protocol/session';
import { and, asc, desc, eq, inArray, isNotNull, notInArray, or, sql } from 'drizzle-orm';
import type { Db, Tx } from '../../db/client';
import {
  financeAcceptedTwinPairs,
  financeAccounts,
  financeAdminChanges,
  financeAdministrations,
  financeBankAccounts,
  financeBankLines,
  financeBankStatements,
  financeCounterparties,
  financeDossierDocuments,
  financeDossiers,
  financeImports,
  financeLines,
  financePeriods,
  financeProposals,
  financeQuestions,
  financeReferenceVat,
} from '../../db/schema/index';
import { type OwnBankAccount, otherOwnAccount } from '../bank/own-accounts';
import {
  checkOtherLegBookedThroughTransit,
  isTransitDraft,
  loadOwnTransferSnapshot,
  type OwnTransferSnapshot,
} from '../bank/own-transfers';
import { dossiersUsingDossierKey, findTwinsInMemory, NOT_LIVE_DOSSIER_STATUSES } from '../documents/twins';
import {
  bankDraftItemSettlements,
  checkBankDraftItem,
  checkBankLineFits,
  checkCreditLinkFits,
  checkDossierFits,
} from '../ledger/fits';
import { checkLineLinksPure, partyOfItemRef } from '../ledger/links';
import { isBankBooking } from '../ledger/problems';
import { inSnapshot } from '../ledger/snapshot';
import { exactCents } from '../reports/balances';
import { filterLookReasonsForMinor, type ProposalRow } from '../views';
import { type AnswerChartAccount, answerDraftStillFits, isChartBoundAnswerDraft } from './answers';
import { isManualHandWork } from './drafts';
import { type CreditItem, creditItem, invoiceNumberOfRef, keptTildeKeys, openItems } from './facts';
import {
  bankFeeOtherParty,
  evaluatePaysItemChoice,
  financeDraftOnBatchLine,
  matchDraftOtherCounterpartyIban,
} from './match';
import {
  type ItemSide,
  itemReservationKey,
  PENDING_PROPOSAL_STATUSES,
  type ReservableItem,
  type ReservationDraft,
  type ReservationResult,
  reserveOpenItems,
} from './reservations';
import type { SettledItemFacts } from './settled';

type Reader = Db | Tx;

/** Maximum time approval's live `look` check may hold the write lock before refusing that approval. */
export const LOOK_CHECK_BUDGET_MS = 2_000;

/** Thrown when approval's live `look` check exceeds its time budget under the write lock. */
export class LookTimeoutError extends Error {
  constructor() {
    super('Checking this draft took too long. Try again.');
    this.name = 'LookTimeoutError';
  }
}

/** What `evaluateDraftLook` needs of a draft (`ProposalRow` satisfies this directly). */
export type LookDraft = Pick<
  ProposalRow,
  | 'id'
  | 'burrowId'
  | 'adminId'
  | 'dossierId'
  | 'bankLineId'
  | 'kind'
  | 'status'
  | 'version'
  | 'entryDate'
  | 'counterpartyId'
  | 'invoiceNumber'
  | 'lines'
  | 'madeBy'
  | 'origin'
  | 'edited'
  | 'linesBy'
>;

export interface LookBankLine {
  id: string;
  adminId: string;
  bankAccountId: string;
  bookingDate: string;
  amount: number;
  currency: string;
  counterpartyName: string | null;
  counterpartyIban: string | null;
  description: string;
  endToEndId: string | null;
  transactionCount: number | null;
  status: 'new' | 'proposed' | 'booked' | 'ignored';
  proposalId: string | null;
}

export interface LookBankAccount {
  id: string;
  adminId: string;
  iban: string;
  name: string;
  currency: string;
  accountId: string;
  accountCode: string;
  accountType: AccountType;
  accountRole: AccountRole | null;
  hasStatements: boolean;
}

/** One item in the journal (including items whose balance is now 0, so exists vs open === 0 is preserved). */
export interface LookJournalItem {
  adminId: string;
  side: ItemSide;
  itemRef: string;
  /** Signed open amount in the item's own direction (0 when settled or reversed). */
  open: number;
  counterpartyId: string | null;
  invoiceNumber?: string | null | undefined;
  paymentReference?: string | null | undefined;
  endToEndId?: string | null | undefined;
  /** Distinct non-reversed opening-direction documents booked on this item (`>= 2` triggers `two_documents`). */
  documentCount?: number | undefined;
}

/** Optional open-item facts passed in from a caller that already called `openItems()` (including `documentCount`). */
export interface LookOpenItemInput {
  administrationId: string;
  side: ItemSide;
  itemRef: string;
  open: number;
  counterpartyId: string | null;
  invoiceNumber?: string | null | undefined;
  paymentReference?: string | null | undefined;
  endToEndId?: string | null | undefined;
  documentCount?: number | undefined;
}

/** Settled-item facts from `booking/settled.ts`, carried on the snapshot for callers and predicates. */
export type LookSettledItem = SettledItemFacts;

/** Whether a caller's session minor knows the A1b numberless-document `look` reasons (`pending_twin`). */
export const readsFinanceNumberless = (minor: number | undefined): boolean =>
  minor === undefined || minor >= FINANCE_NUMBERLESS_MINOR;

/** Filters out `DraftLookReason` codes a caller's session minor doesn't know. */
export function filterDraftLookReasons(
  reasons: readonly DraftLookReason[],
  protocolMinor?: number,
): DraftLookReason[] {
  return filterLookReasonsForMinor(reasons, protocolMinor);
}

export interface LookDossier {
  id: string;
  adminId: string | null;
  status: string;
  kind: string;
  counterpartyId: string | null;
  relatedDossierId: string | null;
  hasOpenQuestion: boolean;
  /** Pre-computed `creditItem` result for credit notes (linked or unlinked). */
  creditItem: CreditItem | null;
  /** A non-accepted live twin of this dossier that is already booked (triggers `draft_outdated`). */
  bookedTwinId?: string | null | undefined;
  /** A non-accepted live twin of this dossier that is still pending (triggers `pending_twin` note). */
  pendingTwinId?: string | null | undefined;
}

export interface LookCounterparty {
  id: string;
  name: string;
  ibans: readonly string[];
}

export interface LookLinkFacts {
  knownCounterpartyIds: ReadonlySet<string>;
  itemAdminIds: ReadonlyMap<string, ReadonlySet<string>>;
  dossierDocumentIds: ReadonlyMap<string, ReadonlySet<string>>;
  businessDocumentIds: ReadonlyMap<string, ReadonlySet<string>>;
  /** Resolved own-item key per draft id (for `~` keys, cross-kind pairs and rebooked paid `~` items). */
  ownItemRefByDraft?: ReadonlyMap<string, string | null> | undefined;
}

export interface LookAdminVatFacts {
  formKind: FormKind | null;
  vatFiling: VatFiling | null;
  vatCashScheme: boolean;
  /** Latest effectiveFrom of a change out of `kor`/`exempt` into `returns`/`mixed`/`unity`, if any. */
  returnedFromNoReturnsOn: string | null;
}

/**
 * Batched snapshot loaded once per read (never per draft) and passed to `evaluateDraftLook` for every draft on the
 * page or list.
 */
export interface LookSnapshot {
  baseCurrencyByAdmin: ReadonlyMap<string, string>;
  accountRolesByAdmin: ReadonlyMap<string, ReadonlyMap<string, string | null>>;
  /** Administration legal form & VAT filing facts (populated by `loadLookSnapshot`). */
  adminVatByAdmin?: ReadonlyMap<string, LookAdminVatFacts> | undefined;
  /** Chart accounts per administration with type/dates/name (populated by `loadLookSnapshot`). */
  accountsByAdmin?: ReadonlyMap<string, readonly AnswerChartAccount[]> | undefined;
  /** Keys `${adminId}\0${period}` that hold a non-null 5g row in `finance_reference_vat`. */
  referenceVat5g?: ReadonlySet<string> | undefined;
  /** Own-transfer live matching state (Direction 1 and Direction 2). */
  ownTransfers?: OwnTransferSnapshot | undefined;
  bankLines: ReadonlyMap<string, LookBankLine>;
  bankAccounts: ReadonlyMap<string, LookBankAccount>;
  /** Normalized IBAN -> own bank account, per `adminId`. */
  ownIbansByAdmin: ReadonlyMap<string, ReadonlyMap<string, LookBankAccount>>;
  /** Keyed by `itemReservationKey(adminId, side, itemRef)`. Includes settled items (open === 0) present in journal. */
  journalItems: ReadonlyMap<string, LookJournalItem>;
  /** Open-item reservations computed by `reservations.ts`. */
  reservations: ReservationResult;
  /** Settled items loaded once by caller (empty until wired with `booking/settled.ts`). */
  settledItems: readonly LookSettledItem[];
  /** Known counterparties on the box indexed by normalized IBAN. */
  counterpartiesByIban: ReadonlyMap<string, readonly LookCounterparty[]>;
  /** Known counterparties on the box by id. */
  counterpartiesById: ReadonlyMap<string, LookCounterparty>;
  /** All known counterparties on the box, loaded when any draft has origin `pays_item` (for counterparty-name checks). */
  allCounterparties?: readonly LookCounterparty[] | undefined;
  dossiers: ReadonlyMap<string, LookDossier>;
  links: LookLinkFacts;
}

/**
 * Slots for Builder X's predicates (wired by Builder Z into `DEFAULT_LOOK_PREDICATES` or passed explicitly):
 * - `ownAccountLine`: bank line names another of the business's own bank accounts (on a draft that settles an item -> `refuses: true`);
 * - `batchLine`: Finance's own draft on a batch bank line (`transactionCount > 1`);
 * - `feeNamesParty`: `bank_fee` draft whose line names a party other than the account's own bank;
 * - `otherCounterpartyIban`: `match` (or `pays_item`) draft whose line IBAN belongs to another counterparty on the box.
 */
export interface LookPredicates {
  ownAccountLine?:
    | ((
        draft: LookDraft,
        line: LookBankLine,
        snapshot: LookSnapshot,
      ) => { bankAccountId: string; bankAccountName: string; hasStatements: boolean } | null)
    | undefined;
  batchLine?:
    | ((draft: LookDraft, line: LookBankLine, snapshot: LookSnapshot) => { transactionCount: number } | null)
    | undefined;
  feeNamesParty?:
    | ((draft: LookDraft, line: LookBankLine, snapshot: LookSnapshot) => { partyName: string } | null)
    | undefined;
  otherCounterpartyIban?:
    | ((
        draft: LookDraft,
        line: LookBankLine,
        snapshot: LookSnapshot,
      ) => { counterpartyId: string; counterpartyName: string } | null)
    | undefined;
}

/**
 * Default predicates used by `evaluateDraftLook` and `checkDraftLookForApproval`:
 * - `ownAccountLine`: line names another own bank account of the same business (`refuses: true`);
 * - `batchLine`: Finance's own unedited draft on a known CAMT batch line (`transactionCount > 1`);
 * - `feeNamesParty`: unedited `bank_fee` draft whose line names a party other than the account's own bank;
 * - `otherCounterpartyIban`: `match` / `pays_item` draft whose line IBAN belongs to another counterparty on the box.
 */
export const DEFAULT_LOOK_PREDICATES: LookPredicates = {
  ownAccountLine: (_draft, line, snapshot) => {
    const byIban = snapshot.ownIbansByAdmin.get(line.adminId);
    const source =
      byIban && byIban.size > 0
        ? [...byIban.values()]
        : [...snapshot.bankAccounts.values()].filter((a) => a.adminId === line.adminId);
    const ownAccounts: OwnBankAccount[] = [];
    for (const a of source) {
      const iban = normalizeIban(a.iban);
      if (!iban) continue;
      ownAccounts.push({
        id: a.id,
        administrationId: a.adminId,
        iban,
        name: a.name,
        accountId: a.accountId,
        hasStatements: a.hasStatements,
      });
    }
    const own = otherOwnAccount(line, ownAccounts);
    return own
      ? { bankAccountId: own.id, bankAccountName: own.name, hasStatements: own.hasStatements }
      : null;
  },
  batchLine: (draft, line) => {
    const count = financeDraftOnBatchLine(line, draft);
    return count !== null ? { transactionCount: count } : null;
  },
  feeNamesParty: (draft, line, snapshot) => {
    const account = snapshot.bankAccounts.get(line.bankAccountId);
    const roles = snapshot.accountRolesByAdmin.get(draft.adminId);
    let costsAccountCode: string | null = null;
    if (roles) {
      for (const [code, role] of roles) {
        if (role === 'bank_costs') {
          costsAccountCode = code;
          break;
        }
      }
    }
    const partyName = bankFeeOtherParty(line, draft, account?.iban ?? null, costsAccountCode);
    return partyName !== null ? { partyName } : null;
  },
  otherCounterpartyIban: (draft, line, snapshot) => {
    const holder = matchDraftOtherCounterpartyIban(line, draft, snapshot.counterpartiesByIban);
    return holder ? { counterpartyId: holder.id, counterpartyName: holder.name } : null;
  },
};

export interface DraftLookResult {
  /** Whether approval (`checkDraftFits`) would refuse this draft right now (reservation notes never set this). */
  refuses: boolean;
  /** Structured `look` reasons, refusal reasons first, then non-refusal notes. Empty when the draft is clean. */
  reasons: DraftLookReason[];
  /** Non-blocking notes kept on `ready` drafts (such as `unseen_account` on a *Pays an invoice* draft). */
  readyNotes: DraftReadyNote[];
}

const EMPTY_SET: ReadonlySet<string> = new Set();
const EMPTY_ROLE_MAP: ReadonlyMap<string, string | null> = new Map();

/**
 * Evaluates live `look` reasons and whether approval would refuse `draft` right now, purely from `snapshot`.
 * `refuses` matches `checkDraftFits` (reservation notes and non-blocking checks leave `refuses` false).
 */
export function evaluateDraftLook(
  draft: LookDraft,
  snapshot: LookSnapshot,
  predicates: LookPredicates = DEFAULT_LOOK_PREDICATES,
): DraftLookResult {
  const refusalReasons: DraftLookReason[] = [];
  const noteReasons: DraftLookReason[] = [];
  const roleOf = snapshot.accountRolesByAdmin.get(draft.adminId) ?? EMPTY_ROLE_MAP;
  let hasDraftOutdated = false;
  let hasBankLineMismatch = false;
  const refusedItemKeys = new Set<string>();

  const addDraftOutdated = () => {
    if (hasDraftOutdated) return;
    hasDraftOutdated = true;
    refusalReasons.push({ code: 'draft_outdated' });
  };

  const addBankLineMismatch = () => {
    if (hasBankLineMismatch) return;
    hasBankLineMismatch = true;
    refusalReasons.push({ code: 'bank_line_mismatch' });
  };

  // 1. Dossier check (mirrors `checkDossier` and `checkDossierTwin` in `ledger/approve.ts`).
  const dossier = draft.dossierId ? (snapshot.dossiers.get(draft.dossierId) ?? null) : null;
  const dossierProblem = checkDossierFits(draft, dossier);
  if (dossierProblem === 'draft_outdated') addDraftOutdated();
  else if (dossierProblem === 'dossier_not_ready') refusalReasons.push({ code: 'dossier_not_ready' });
  else if (dossier?.bookedTwinId) addDraftOutdated();
  else if (dossier?.pendingTwinId) {
    noteReasons.push({ code: 'pending_twin', twinDossierId: dossier.pendingTwinId });
  }

  // 2. Credit note link check (mirrors `checkCreditLink`).
  if (dossier && checkCreditLinkFits(draft, dossier.creditItem, roleOf)) addDraftOutdated();

  // 3. Bank line check (mirrors `checkBankLine`).
  const line = draft.bankLineId ? (snapshot.bankLines.get(draft.bankLineId) ?? null) : null;
  const bankAccount = line ? (snapshot.bankAccounts.get(line.bankAccountId) ?? null) : null;
  const baseCurrency = snapshot.baseCurrencyByAdmin.get(draft.adminId) ?? 'EUR';
  const bankProblem = checkBankLineFits(
    draft,
    line,
    bankAccount
      ? {
          adminId: bankAccount.adminId,
          code: bankAccount.accountCode,
          type: bankAccount.accountType,
          role: bankAccount.accountRole,
        }
      : null,
    baseCurrency,
  );
  if (bankProblem === 'draft_outdated') addDraftOutdated();
  else if (bankProblem === 'bank_line_mismatch' || bankProblem === 'bank_account_not_bank') {
    addBankLineMismatch();
  }

  // 4. Open-item checks on bank bookings (mirrors `checkOpenItems`, plus `two_documents` and `own_account_line`).
  let settles: ReturnType<typeof bankDraftItemSettlements> | null = null;
  if (isBankBooking(draft, draft.lines)) {
    try {
      settles = bankDraftItemSettlements(draft.lines, roleOf);
    } catch (error) {
      if (error instanceof MoneyRangeError) addDraftOutdated();
      else throw error;
    }
    if (settles && settles.size > 0) {
      const manualHandWork = isManualHandWork(draft);
      for (const settled of settles.values()) {
        const key = itemReservationKey(draft.adminId, settled.side, settled.itemRef);
        const journal = snapshot.journalItems.get(key);
        const problem = checkBankDraftItem(
          journal ? { exists: true, open: journal.open } : { exists: false, open: 0 },
          settled.take,
          manualHandWork,
        );
        if (problem === 'item_not_in_books') {
          refusedItemKeys.add(key);
          refusalReasons.push({
            code: 'item_not_in_books',
            itemRef: settled.itemRef,
            side: settled.side,
          });
        } else if (problem === 'item_not_open') {
          refusedItemKeys.add(key);
          refusalReasons.push({
            code: 'item_not_open',
            itemRef: settled.itemRef,
            side: settled.side,
          });
        }
        if (journal && (journal.documentCount ?? 0) >= 2) {
          noteReasons.push({
            code: 'two_documents',
            itemRef: settled.itemRef,
            side: settled.side,
            documentCount: journal.documentCount as number,
          });
        }
      }

      if (line && predicates.ownAccountLine) {
        const own = predicates.ownAccountLine(draft, line, snapshot);
        if (own) {
          refusalReasons.push({
            code: 'own_account_line',
            bankAccountId: own.bankAccountId,
            bankAccountName: own.bankAccountName,
            hasStatements: own.hasStatements,
          });
        }
      }
    }
  }

  // 5. Line links check (mirrors `lineLinkMisfit`).
  if (draft.madeBy !== 'import') {
    const allowedDocuments = draft.dossierId
      ? (snapshot.links.dossierDocumentIds.get(draft.dossierId) ?? EMPTY_SET)
      : draft.madeBy === 'person'
        ? (snapshot.links.businessDocumentIds.get(draft.adminId) ?? EMPTY_SET)
        : EMPTY_SET;
    const ownItemRef = snapshot.links.ownItemRefByDraft?.get(draft.id);
    const misfit = checkLineLinksPure(draft, {
      knownCounterpartyIds: snapshot.links.knownCounterpartyIds,
      itemAdminIds: snapshot.links.itemAdminIds,
      allowedDocuments,
      ...(ownItemRef !== undefined ? { ownItemRef } : {}),
    });
    if (misfit) addDraftOutdated();
  }

  // 5b. Unedited answer / paired own-transfer chart check (mirrors `checkDraftFits`).
  if (isChartBoundAnswerDraft(draft)) {
    const adminChart = snapshot.accountsByAdmin?.get(draft.adminId);
    if (adminChart) {
      const formKind = snapshot.adminVatByAdmin?.get(draft.adminId)?.formKind ?? null;
      if (!answerDraftStillFits(draft, formKind, adminChart)) addDraftOutdated();
    }
  }

  // 6. Reservation note (“Another draft takes this amount first”, never a refusal).
  const takenList = snapshot.reservations.takenByOlder.get(draft.id);
  if (takenList) {
    for (const taken of takenList) {
      const key = itemReservationKey(taken.adminId, taken.side, taken.itemRef);
      if (refusedItemKeys.has(key)) continue;
      const firstHolder = taken.by[0];
      if (!firstHolder) continue;
      noteReasons.push({
        code: 'another_draft_first',
        itemRef: taken.itemRef,
        side: taken.side,
        byProposalId: firstHolder.proposalId,
        byEntryDate: firstHolder.entryDate,
      });
    }
  }

  // 7. Non-refusal bank-line predicate slots (X items 6, 7, 8).
  if (line) {
    if (predicates.batchLine) {
      const batch = predicates.batchLine(draft, line, snapshot);
      if (batch) noteReasons.push({ code: 'batch_line', transactionCount: batch.transactionCount });
    }
    if (predicates.feeNamesParty) {
      const fee = predicates.feeNamesParty(draft, line, snapshot);
      if (fee) noteReasons.push({ code: 'fee_names_party', partyName: fee.partyName });
    }
    if (predicates.otherCounterpartyIban) {
      const otherIban = predicates.otherCounterpartyIban(draft, line, snapshot);
      if (otherIban) {
        noteReasons.push({
          code: 'other_counterparty_iban',
          counterpartyId: otherIban.counterpartyId,
          counterpartyName: otherIban.counterpartyName,
        });
      }
    }
  }

  // 8. *Pays an invoice* live reasons and `ready` notes (shared with the picker via `evaluatePaysItemChoice`).
  const readyNotes: DraftReadyNote[] = [];
  if (draft.origin?.kind === 'pays_item' && line && settles && settles.size > 0) {
    const lineCurr = line.currency.toUpperCase();
    const baseCurr = baseCurrency.toUpperCase();
    const allCps = snapshot.allCounterparties ?? [...snapshot.counterpartiesById.values()];
    for (const settled of settles.values()) {
      const key = itemReservationKey(draft.adminId, settled.side, settled.itemRef);
      const journal = snapshot.journalItems.get(key);
      if (!journal || refusedItemKeys.has(key)) continue;

      const res = snapshot.reservations.byItem.get(key);
      let availableOpen = res ? res.remaining : journal.open;
      if (res) {
        const holderIdx = res.holders.findIndex((h) => h.proposalId === draft.id);
        if (holderIdx >= 0) {
          let before = 0;
          for (let i = 0; i < holderIdx; i += 1) {
            before += res.holders[i]?.reserved ?? 0;
          }
          availableOpen = res.open - before;
        } else {
          const taken = snapshot.reservations.takenByOlder
            .get(draft.id)
            ?.find(
              (t) => t.adminId === draft.adminId && t.side === settled.side && t.itemRef === settled.itemRef,
            );
          if (taken) availableOpen = taken.available;
        }
      }

      const absLine = Math.abs(line.amount);
      let hasOtherExactAmountItem = false;
      if (lineCurr === baseCurr) {
        for (const other of snapshot.journalItems.values()) {
          if (other.adminId !== draft.adminId) continue;
          if (other.side === settled.side && other.itemRef === settled.itemRef) continue;
          if (other.open === 0) continue;
          const otherRes = snapshot.reservations.byItem.get(
            itemReservationKey(other.adminId, other.side, other.itemRef),
          );
          const otherRemaining = otherRes ? otherRes.remaining : other.open;
          if (otherRemaining === 0) continue;
          const otherSettles = other.side === 'receivable' ? line.amount : -line.amount;
          if (Math.sign(otherSettles) === Math.sign(otherRemaining) && Math.abs(otherRemaining) === absLine) {
            hasOtherExactAmountItem = true;
            break;
          }
        }
      }

      const itemLine = draft.lines.find((l) => l.itemRef === settled.itemRef);
      const cpId =
        journal.counterpartyId ??
        itemLine?.counterpartyId ??
        partyOfItemRef(settled.itemRef) ??
        draft.counterpartyId ??
        null;
      const itemCp = cpId
        ? (snapshot.counterpartiesById.get(cpId) ?? allCps.find((c) => c.id === cpId) ?? null)
        : null;

      const evalOut = evaluatePaysItemChoice({
        line,
        item: {
          itemRef: settled.itemRef,
          side: settled.side,
          counterpartyId: cpId,
          counterpartyName: itemCp?.name ?? null,
          counterpartyIbans: itemCp?.ibans ?? [],
          invoiceNumber: journal.invoiceNumber ?? draft.invoiceNumber ?? invoiceNumberOfRef(settled.itemRef),
          paymentReference: journal.paymentReference ?? null,
          endToEndId: journal.endToEndId ?? null,
          documentCount: journal.documentCount,
        },
        availableOpen,
        hasOtherExactAmountItem,
        holdersByIban: snapshot.counterpartiesByIban,
        allCounterparties: allCps,
        hasOverpaymentPlaceholder: draft.lines.some((l) => l.placeholder === true),
        includeSharedReasons: false,
      });
      noteReasons.push(...evalOut.lookReasons);
      readyNotes.push(...evalOut.readyNotes);
    }
  }

  // 9. VAT filing live `look` reasons (never refusals: owner can book on row, *Book all* skips).
  const adminVat = snapshot.adminVatByAdmin?.get(draft.adminId);
  if (adminVat) {
    const adminAccounts = snapshot.accountsByAdmin?.get(draft.adminId);
    if (adminAccounts) {
      const accountByCode = new Map(adminAccounts.map((a) => [a.code, a]));
      if (draftTouchesVatReturn(draft.lines, (l) => accountByCode.get(l.accountCode))) {
        if (adminVat.vatFiling === null) {
          noteReasons.push({ code: 'vat_unconfirmed' });
        } else if (adminVat.vatFiling === 'kor' || adminVat.vatFiling === 'exempt') {
          noteReasons.push({ code: 'vat_no_returns', vatFiling: adminVat.vatFiling });
        } else if (adminVat.returnedFromNoReturnsOn && draft.entryDate < adminVat.returnedFromNoReturnsOn) {
          noteReasons.push({
            code: 'vat_before_returns',
            effectiveFrom: adminVat.returnedFromNoReturnsOn,
          });
        }
      }
    }
    if (draft.origin?.kind === 'answer' && draft.origin.answer === 'vat') {
      if (adminVat.vatFiling === 'unity') {
        noteReasons.push({ code: 'vat_unity' });
      } else if (adminVat.vatCashScheme) {
        const period = draft.origin.vatPeriod;
        if (!period || !snapshot.referenceVat5g?.has(`${draft.adminId}\0${period}`)) {
          noteReasons.push({ code: 'vat_cash_scheme' });
        }
      }
    }
  }

  // 10. Own-transfer live `look` reasons both ways (never refusals).
  if (snapshot.ownTransfers) {
    if (line && isTransitDraft(draft, roleOf)) {
      const covered = snapshot.ownTransfers.coveredLegs.get(line.id);
      if (covered) {
        noteReasons.push({
          code: 'transfer_already_booked',
          bankAccountName: covered.bankAccountName,
          entryNumber: covered.entryNumber,
        });
      }
    }
    const otherBooked = checkOtherLegBookedThroughTransit(draft, line, snapshot.ownTransfers);
    if (otherBooked) {
      noteReasons.push({
        code: 'transfer_other_leg_booked',
        bankAccountName: otherBooked.bankAccountName,
        entryNumber: otherBooked.entryNumber,
      });
    }
  }

  return {
    refuses: refusalReasons.length > 0,
    reasons: [...refusalReasons, ...noteReasons],
    readyNotes,
  };
}

/**
 * Display facts for every open item named on `draft`'s receivables or payables lines (for *Edit draft*'s read-only
 * item label: "Pays invoice 2026-031 of <supplier>", or "Its invoice isn't in the books yet"). Pure from `snapshot`.
 */
export function proposalItemInfo(draft: LookDraft, snapshot: LookSnapshot): ProposalItemInfo[] {
  const roleOf = snapshot.accountRolesByAdmin.get(draft.adminId) ?? EMPTY_ROLE_MAP;
  const out: ProposalItemInfo[] = [];
  const seen = new Set<string>();
  for (const l of draft.lines) {
    if (!l.itemRef) continue;
    const role = roleOf.get(l.accountCode);
    if (role !== 'receivables' && role !== 'payables') continue;
    const side: ItemSide = role === 'receivables' ? 'receivable' : 'payable';
    const dedupe = `${side}\0${l.itemRef}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    const journal = snapshot.journalItems.get(itemReservationKey(draft.adminId, side, l.itemRef));
    const cpId =
      journal?.counterpartyId ??
      l.counterpartyId ??
      partyOfItemRef(l.itemRef) ??
      draft.counterpartyId ??
      null;
    const counterpartyName = cpId ? (snapshot.counterpartiesById.get(cpId)?.name ?? null) : null;
    const invoiceNumber = journal?.invoiceNumber ?? draft.invoiceNumber ?? invoiceNumberOfRef(l.itemRef);
    out.push({
      itemRef: l.itemRef,
      side,
      invoiceNumber,
      counterpartyName,
      inBooks: journal !== undefined,
    });
  }
  return out;
}

export interface LoadLookSnapshotOptions {
  /** Pre-loaded open items (e.g. from `openItems()`), merged into `journalItems` with their `documentCount`. */
  openItems?: readonly LookOpenItemInput[] | undefined;
  /** Pre-loaded settled items (from `booking/settled.ts`), carried on the snapshot. */
  settledItems?: readonly LookSettledItem[] | undefined;
  /** Exclude drafts of this bank line from reservations. */
  exceptBankLineId?: string | null | undefined;
  /** Exclude these proposal ids from reservations. */
  exceptProposalIds?: ReadonlySet<string> | undefined;
  /** Optional extra predicate for drafts that cannot reserve. */
  canReserve?: ((draft: ReservationDraft) => boolean) | undefined;
  /** Pre-loaded own-transfer snapshot (from `bank/own-transfers.ts`), reused so it isn't queried twice. */
  ownTransfers?: OwnTransferSnapshot | undefined;
  /**
   * Internal optimization for `loadSingleDraftLookSnapshot`: restricts pending-draft and account reads strictly
   * to the draft's own referenced items and accounts.
   */
  narrowToDraftItems?: boolean | undefined;
}

/**
 * Loads one batched `LookSnapshot` for all `drafts` inside a repeatable-read snapshot (or the caller's existing
 * transaction). Never queries per draft.
 */
export async function loadLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  options: LoadLookSnapshotOptions = {},
): Promise<LookSnapshot> {
  if (drafts.length === 0) {
    return emptyLookSnapshot(options.settledItems ?? []);
  }
  return inSnapshot(db, (snap) => readLookSnapshot(snap, burrowId, drafts, options));
}

/**
 * Loads a targeted `LookSnapshot` for a single draft (used by *Book all*'s check under the write lock): reads only
 * that draft's own administration, line, bank accounts, item(s), competing pending drafts on those item(s), dossier
 * and counterparty by index.
 */
export async function loadSingleDraftLookSnapshot(
  db: Reader,
  row: LookDraft,
  options: Omit<LoadLookSnapshotOptions, 'narrowToDraftItems'> = {},
): Promise<LookSnapshot> {
  return readLookSnapshot(db, row.burrowId, [row], { ...options, narrowToDraftItems: true });
}

function emptyLookSnapshot(settledItems: readonly LookSettledItem[]): LookSnapshot {
  return {
    baseCurrencyByAdmin: new Map(),
    accountRolesByAdmin: new Map(),
    bankLines: new Map(),
    bankAccounts: new Map(),
    ownIbansByAdmin: new Map(),
    journalItems: new Map(),
    reservations: { byItem: new Map(), takenByOlder: new Map() },
    settledItems,
    counterpartiesByIban: new Map(),
    counterpartiesById: new Map(),
    dossiers: new Map(),
    links: {
      knownCounterpartyIds: new Set(),
      itemAdminIds: new Map(),
      dossierDocumentIds: new Map(),
      businessDocumentIds: new Map(),
    },
  };
}

async function readLookSnapshot(
  db: Reader,
  burrowId: string,
  drafts: readonly LookDraft[],
  options: LoadLookSnapshotOptions,
): Promise<LookSnapshot> {
  const adminIds = [...new Set(drafts.map((d) => d.adminId))];
  const bankLineIds = [...new Set(drafts.flatMap((d) => (d.bankLineId ? [d.bankLineId] : [])))];
  const dossierIds = [...new Set(drafts.flatMap((d) => (d.dossierId ? [d.dossierId] : [])))];
  const narrow = Boolean(options.narrowToDraftItems);
  const paysItemAdmins = [
    ...new Set(drafts.filter((d) => d.origin?.kind === 'pays_item').map((d) => d.adminId)),
  ];
  const otherOpenAdmins = adminIds.filter((id) => !paysItemAdmins.includes(id));
  const needsFullChart = drafts.some((d) => isChartBoundAnswerDraft(d));

  const allItemRefs = new Set<string>();
  const linkItemRefs = new Set<string>();
  const linkCounterpartyIds = new Set<string>();
  const dossierDocPairs = new Map<string, Set<string>>();
  const personDocIdsByAdmin = new Map<string, Set<string>>();
  const referencedAccountCodes = new Set<string>();

  for (const d of drafts) {
    if (d.counterpartyId) linkCounterpartyIds.add(d.counterpartyId);
    for (const l of d.lines) {
      if (narrow) referencedAccountCodes.add(l.accountCode);
      if (l.itemRef) {
        allItemRefs.add(l.itemRef);
        const party = partyOfItemRef(l.itemRef);
        if (party) linkCounterpartyIds.add(party);
        if (d.madeBy !== 'import') {
          linkItemRefs.add(l.itemRef);
        }
      }
      if (l.counterpartyId) linkCounterpartyIds.add(l.counterpartyId);
      if (l.documentId && d.madeBy !== 'import') {
        if (d.dossierId) {
          const set = dossierDocPairs.get(d.dossierId) ?? new Set<string>();
          set.add(l.documentId);
          dossierDocPairs.set(d.dossierId, set);
        } else if (d.madeBy === 'person') {
          const set = personDocIdsByAdmin.get(d.adminId) ?? new Set<string>();
          set.add(l.documentId);
          personDocIdsByAdmin.set(d.adminId, set);
        }
      }
    }
  }
  const itemRefList = [...allItemRefs];
  const linkItemRefList = [...linkItemRefs];

  // Wave 1: all independent batched reads in parallel (each indexed by PK, adminId or itemRef).
  const [
    admins,
    allBurrowAdmins,
    accounts,
    closedPeriods,
    bankAccountRows,
    bankLineRows,
    dossierRows,
    openQuestionDossiers,
    loadedOpenItems,
    pendingDraftRows,
  ] = await Promise.all([
    db
      .select({
        id: financeAdministrations.id,
        startDate: financeAdministrations.startDate,
        baseCurrency: financeAdministrations.baseCurrency,
        formKind: financeAdministrations.formKind,
        vatFiling: financeAdministrations.vatFiling,
        vatCashScheme: financeAdministrations.vatCashScheme,
      })
      .from(financeAdministrations)
      .where(
        and(eq(financeAdministrations.burrowId, burrowId), inArray(financeAdministrations.id, adminIds)),
      ),
    linkItemRefList.length === 0
      ? []
      : db
          .select({ id: financeAdministrations.id })
          .from(financeAdministrations)
          .where(eq(financeAdministrations.burrowId, burrowId)),
    db
      .select({
        adminId: financeAccounts.adminId,
        code: financeAccounts.code,
        name: financeAccounts.name,
        type: financeAccounts.type,
        role: financeAccounts.role,
        activeFrom: financeAccounts.activeFrom,
        activeUntil: financeAccounts.activeUntil,
      })
      .from(financeAccounts)
      .where(
        narrow && !needsFullChart
          ? and(
              inArray(financeAccounts.adminId, adminIds),
              or(
                inArray(financeAccounts.role, ['receivables', 'payables', 'bank_costs', 'transit']),
                ...(referencedAccountCodes.size > 0
                  ? [inArray(financeAccounts.code, [...referencedAccountCodes])]
                  : []),
              ),
            )
          : inArray(financeAccounts.adminId, adminIds),
      ),
    itemRefList.length === 0 && (options.openItems?.length ?? 0) === 0 && paysItemAdmins.length === 0
      ? []
      : db
          .select({
            adminId: financePeriods.adminId,
            startsOn: financePeriods.startsOn,
            endsOn: financePeriods.endsOn,
          })
          .from(financePeriods)
          .where(and(inArray(financePeriods.adminId, adminIds), eq(financePeriods.status, 'closed'))),
    bankLineIds.length === 0
      ? []
      : db
          .select({
            id: financeBankAccounts.id,
            adminId: financeBankAccounts.adminId,
            iban: financeBankAccounts.iban,
            name: financeBankAccounts.name,
            currency: financeBankAccounts.currency,
            accountId: financeBankAccounts.accountId,
            accountCode: financeAccounts.code,
            accountType: financeAccounts.type,
            accountRole: financeAccounts.role,
            hasStatements: sql<boolean>`exists (select 1 from ${financeBankStatements} s where s.bank_account_id = ${financeBankAccounts.id})`,
          })
          .from(financeBankAccounts)
          .innerJoin(financeAccounts, eq(financeAccounts.id, financeBankAccounts.accountId))
          .where(
            and(eq(financeBankAccounts.burrowId, burrowId), inArray(financeBankAccounts.adminId, adminIds)),
          ),
    bankLineIds.length === 0
      ? []
      : db
          .select({
            id: financeBankLines.id,
            adminId: financeBankLines.adminId,
            bankAccountId: financeBankLines.bankAccountId,
            bookingDate: financeBankLines.bookingDate,
            amount: financeBankLines.amount,
            currency: financeBankLines.currency,
            counterpartyName: financeBankLines.counterpartyName,
            counterpartyIban: financeBankLines.counterpartyIban,
            description: financeBankLines.description,
            endToEndId: financeBankLines.endToEndId,
            transactionCount: financeBankLines.transactionCount,
            status: financeBankLines.status,
            proposalId: financeBankLines.proposalId,
          })
          .from(financeBankLines)
          .where(and(eq(financeBankLines.burrowId, burrowId), inArray(financeBankLines.id, bankLineIds))),
    dossierIds.length === 0
      ? []
      : db
          .select({
            id: financeDossiers.id,
            burrowId: financeDossiers.burrowId,
            adminId: financeDossiers.adminId,
            status: financeDossiers.status,
            kind: financeDossiers.kind,
            counterpartyId: financeDossiers.counterpartyId,
            invoiceNumberNorm: financeDossiers.invoiceNumberNorm,
            fields: financeDossiers.fields,
            relatedDossierId: financeDossiers.relatedDossierId,
            createdAt: financeDossiers.createdAt,
          })
          .from(financeDossiers)
          .where(and(eq(financeDossiers.burrowId, burrowId), inArray(financeDossiers.id, dossierIds))),
    dossierIds.length === 0
      ? []
      : db
          .selectDistinct({ dossierId: financeQuestions.dossierId })
          .from(financeQuestions)
          .where(and(inArray(financeQuestions.dossierId, dossierIds), eq(financeQuestions.status, 'open'))),
    options.openItems !== undefined || (itemRefList.length === 0 && paysItemAdmins.length === 0)
      ? []
      : Promise.all([
          paysItemAdmins.length > 0 ? openItems(db, paysItemAdmins) : [],
          otherOpenAdmins.length > 0 && itemRefList.length > 0
            ? openItems(db, otherOpenAdmins, { itemRefs: itemRefList })
            : [],
        ]).then(([a, b]) => [...a, ...b]),
    itemRefList.length === 0 && (options.openItems?.length ?? 0) === 0 && paysItemAdmins.length === 0
      ? []
      : db
          .select({
            id: financeProposals.id,
            adminId: financeProposals.adminId,
            status: financeProposals.status,
            entryDate: financeProposals.entryDate,
            bankLineId: financeProposals.bankLineId,
            dossierId: financeProposals.dossierId,
            lines: financeProposals.lines,
            createdAt: financeProposals.createdAt,
          })
          .from(financeProposals)
          .where(
            and(
              eq(financeProposals.burrowId, burrowId),
              inArray(financeProposals.adminId, adminIds),
              inArray(financeProposals.status, [...PENDING_PROPOSAL_STATUSES]),
              ...(narrow && itemRefList.length > 0 && paysItemAdmins.length === 0
                ? [
                    sql`exists (select 1 from jsonb_array_elements(${financeProposals.lines}) l where l->>'itemRef' in (${sql.join(
                      itemRefList.map((r) => sql`${r}`),
                      sql`, `,
                    )}))`,
                  ]
                : []),
            ),
          )
          .orderBy(asc(financeProposals.createdAt), asc(financeProposals.id)),
  ]);

  const accountRolesByAdmin = new Map<string, Map<string, string | null>>();
  const accountsByAdmin = new Map<string, AnswerChartAccount[]>();
  const itemSidesByAdmin = new Map<string, Map<string, ItemSide>>();
  for (const a of accounts) {
    const roles = accountRolesByAdmin.get(a.adminId) ?? new Map<string, string | null>();
    roles.set(a.code, a.role);
    accountRolesByAdmin.set(a.adminId, roles);
    const list = accountsByAdmin.get(a.adminId) ?? [];
    list.push({
      code: a.code,
      name: a.name,
      type: a.type,
      role: a.role,
      activeFrom: a.activeFrom,
      activeUntil: a.activeUntil,
    });
    accountsByAdmin.set(a.adminId, list);
    if (a.role === 'receivables' || a.role === 'payables') {
      const sides = itemSidesByAdmin.get(a.adminId) ?? new Map<string, ItemSide>();
      sides.set(a.code, a.role === 'receivables' ? 'receivable' : 'payable');
      itemSidesByAdmin.set(a.adminId, sides);
    }
  }

  // Build journal items map from `openItems` (carrying `documentCount` and `invoiceNumber`), then check only
  // referenced item refs absent from `openItems` to tell settled items (`open === 0`) from items not in the books.
  const journalItems = new Map<string, LookJournalItem>();
  for (const item of options.openItems ?? loadedOpenItems) {
    const key = itemReservationKey(item.administrationId, item.side, item.itemRef);
    journalItems.set(key, {
      adminId: item.administrationId,
      side: item.side,
      itemRef: item.itemRef,
      open: item.open,
      counterpartyId: item.counterpartyId,
      invoiceNumber: item.invoiceNumber ?? invoiceNumberOfRef(item.itemRef),
      paymentReference: item.paymentReference ?? null,
      endToEndId: item.endToEndId ?? null,
      ...(item.documentCount !== undefined ? { documentCount: item.documentCount } : {}),
    });
    if (item.counterpartyId && allItemRefs.has(item.itemRef)) linkCounterpartyIds.add(item.counterpartyId);
  }
  const missingJournalRefs = new Set<string>();
  for (const d of drafts) {
    const sides = itemSidesByAdmin.get(d.adminId);
    if (!sides) continue;
    for (const l of d.lines) {
      if (!l.itemRef) continue;
      const side = sides.get(l.accountCode);
      if (!side) continue;
      if (!journalItems.has(itemReservationKey(d.adminId, side, l.itemRef))) {
        missingJournalRefs.add(l.itemRef);
      }
    }
  }
  const missingJournalRefList = [...missingJournalRefs];

  // Distinct normalized IBANs from bank lines for counterparty IBAN lookup.
  const lineIbans = [
    ...new Set(
      bankLineRows.flatMap((l) => {
        const norm = normalizeIban(l.counterpartyIban);
        return norm ? [norm] : [];
      }),
    ),
  ];
  const counterpartyIdList = [...linkCounterpartyIds];
  const allBurrowAdminIds = allBurrowAdmins.map((a) => a.id);

  // Wave 2: settled-item existence check, counterparty lookups, cross-business item refs, document links, credit notes, twins and own-item keys.
  const creditDossiers = dossierRows.filter(
    (d) => d.kind === 'purchase_credit_note' || d.kind === 'sales_credit_note',
  );
  const twinEligibleDossiers = dossierRows.filter((d) => d.adminId !== null && d.counterpartyId !== null);
  const twinAdminIds = [...new Set(twinEligibleDossiers.map((d) => d.adminId as string))];
  const twinPartyIds = [...new Set(twinEligibleDossiers.map((d) => d.counterpartyId as string))];
  const twinDossierIds = twinEligibleDossiers.map((d) => d.id);
  const dossierById = new Map(dossierRows.map((d) => [d.id, d]));
  const ownKeyDrafts = drafts.filter((d) => {
    if (d.madeBy === 'import' || !d.dossierId) return false;
    const row = dossierById.get(d.dossierId);
    return row?.adminId === d.adminId;
  });
  const ownKeyDossiers = [...new Set(ownKeyDrafts.map((d) => d.dossierId as string))].map(
    (id) => dossierById.get(id) as (typeof dossierRows)[number],
  );
  const filingReturnAdmins = admins
    .filter((a) => a.vatFiling === 'returns' || a.vatFiling === 'mixed' || a.vatFiling === 'unity')
    .map((a) => a.id);
  const cashSchemeAdminIds = new Set(admins.filter((a) => a.vatCashScheme).map((a) => a.id));
  const vatAnswerPeriods = [
    ...new Set(
      drafts.flatMap((d) =>
        cashSchemeAdminIds.has(d.adminId) &&
        d.origin?.kind === 'answer' &&
        d.origin.answer === 'vat' &&
        d.origin.vatPeriod
          ? [d.origin.vatPeriod]
          : [],
      ),
    ),
  ];
  const needsOwnTransfers =
    options.ownTransfers === undefined && drafts.some((d) => d.bankLineId !== null || d.lines.length >= 2);
  const [
    settledJournalRows,
    counterpartiesByIbanRows,
    counterpartiesByIdRows,
    allCounterpartiesRows,
    itemAdminRows,
    dossierDocRows,
    businessDocsMap,
    creditItems,
    twinCandidateRows,
    acceptedTwinPairRows,
    useDossierKeySet,
    keptTildeMap,
    vatFilingChangeRows,
    referenceVat5gRows,
    loadedOwnTransfers,
  ] = await Promise.all([
    missingJournalRefList.length === 0
      ? []
      : db
          .select({
            adminId: financeLines.adminId,
            itemRef: sql<string>`${financeLines.itemRef}`,
            role: sql<string>`${financeAccounts.role}`,
            balance: sql<number>`coalesce(sum(${financeLines.debit} - ${financeLines.credit}), 0)`.mapWith(
              exactCents,
            ),
            counterpartyId: sql<string | null>`max(${financeLines.counterpartyId})`,
          })
          .from(financeLines)
          .innerJoin(financeAccounts, eq(financeAccounts.id, financeLines.accountId))
          .where(
            and(
              inArray(financeLines.adminId, adminIds),
              isNotNull(financeLines.itemRef),
              inArray(financeLines.itemRef, missingJournalRefList),
              inArray(financeAccounts.role, ['receivables', 'payables']),
            ),
          )
          .groupBy(financeLines.adminId, financeLines.itemRef, financeAccounts.role),
    lineIbans.length === 0
      ? []
      : lineIbans.length <= 50
        ? db
            .select({
              id: financeCounterparties.id,
              name: financeCounterparties.name,
              ibans: financeCounterparties.ibans,
            })
            .from(financeCounterparties)
            .where(
              and(
                eq(financeCounterparties.burrowId, burrowId),
                or(
                  ...lineIbans.map(
                    (iban) => sql`${financeCounterparties.ibans} @> ${JSON.stringify([iban])}::jsonb`,
                  ),
                ),
              ),
            )
            .orderBy(asc(financeCounterparties.createdAt), asc(financeCounterparties.id))
        : db
            .select({
              id: financeCounterparties.id,
              name: financeCounterparties.name,
              ibans: financeCounterparties.ibans,
            })
            .from(financeCounterparties)
            .where(
              and(
                eq(financeCounterparties.burrowId, burrowId),
                sql`jsonb_array_length(${financeCounterparties.ibans}) > 0`,
              ),
            )
            .orderBy(asc(financeCounterparties.createdAt), asc(financeCounterparties.id)),
    counterpartyIdList.length === 0
      ? []
      : db
          .select({
            id: financeCounterparties.id,
            name: financeCounterparties.name,
            ibans: financeCounterparties.ibans,
          })
          .from(financeCounterparties)
          .where(
            and(
              eq(financeCounterparties.burrowId, burrowId),
              inArray(financeCounterparties.id, counterpartyIdList),
            ),
          ),
    paysItemAdmins.length === 0
      ? undefined
      : db
          .select({
            id: financeCounterparties.id,
            name: financeCounterparties.name,
            ibans: financeCounterparties.ibans,
          })
          .from(financeCounterparties)
          .where(eq(financeCounterparties.burrowId, burrowId))
          .orderBy(asc(financeCounterparties.createdAt), asc(financeCounterparties.id)),
    linkItemRefList.length === 0 || allBurrowAdminIds.length === 0
      ? []
      : db
          .selectDistinct({ adminId: financeLines.adminId, itemRef: financeLines.itemRef })
          .from(financeLines)
          .where(
            and(
              inArray(financeLines.adminId, allBurrowAdminIds),
              isNotNull(financeLines.itemRef),
              inArray(financeLines.itemRef, linkItemRefList),
            ),
          ),
    dossierDocPairs.size === 0
      ? []
      : db
          .select({
            dossierId: financeDossierDocuments.dossierId,
            documentId: financeDossierDocuments.documentId,
          })
          .from(financeDossierDocuments)
          .where(inArray(financeDossierDocuments.dossierId, [...dossierDocPairs.keys()])),
    loadBusinessDocuments(db, personDocIdsByAdmin),
    Promise.all(creditDossiers.map(async (d) => [d.id, await creditItem(db, d)] as const)),
    twinEligibleDossiers.length === 0
      ? []
      : db
          .select({
            id: financeDossiers.id,
            burrowId: financeDossiers.burrowId,
            adminId: financeDossiers.adminId,
            status: financeDossiers.status,
            kind: financeDossiers.kind,
            counterpartyId: financeDossiers.counterpartyId,
            invoiceNumberNorm: financeDossiers.invoiceNumberNorm,
            fields: financeDossiers.fields,
            createdAt: financeDossiers.createdAt,
          })
          .from(financeDossiers)
          .where(
            and(
              eq(financeDossiers.burrowId, burrowId),
              inArray(financeDossiers.adminId, twinAdminIds),
              inArray(financeDossiers.counterpartyId, twinPartyIds),
              notInArray(financeDossiers.status, NOT_LIVE_DOSSIER_STATUSES),
            ),
          ),
    twinEligibleDossiers.length === 0
      ? []
      : db
          .select()
          .from(financeAcceptedTwinPairs)
          .where(
            and(
              inArray(financeAcceptedTwinPairs.adminId, twinAdminIds),
              or(
                inArray(financeAcceptedTwinPairs.dossierAId, twinDossierIds),
                inArray(financeAcceptedTwinPairs.dossierBId, twinDossierIds),
              ),
            ),
          ),
    ownKeyDossiers.length === 0 ? new Set<string>() : dossiersUsingDossierKey(db, ownKeyDossiers),
    ownKeyDrafts.length === 0
      ? new Map<string, string>()
      : keptTildeKeys(
          db,
          ownKeyDrafts.map((d) => ({
            id: d.dossierId as string,
            adminId: d.adminId,
            counterpartyId: d.counterpartyId,
            kind: (dossierById.get(d.dossierId as string) as (typeof dossierRows)[number]).kind,
          })),
        ),
    filingReturnAdmins.length === 0
      ? []
      : db
          .select({
            adminId: financeAdminChanges.adminId,
            effectiveFrom: financeAdminChanges.effectiveFrom,
            changed: financeAdminChanges.changed,
          })
          .from(financeAdminChanges)
          .where(
            and(
              inArray(financeAdminChanges.adminId, filingReturnAdmins),
              sql`${financeAdminChanges.changed} ? 'vatFiling'`,
            ),
          )
          .orderBy(desc(financeAdminChanges.version), desc(financeAdminChanges.at)),
    vatAnswerPeriods.length === 0 || cashSchemeAdminIds.size === 0
      ? []
      : db
          .select({
            adminId: financeReferenceVat.adminId,
            periodKey: financeReferenceVat.periodKey,
            vat: financeReferenceVat.vat,
          })
          .from(financeReferenceVat)
          .where(
            and(
              inArray(financeReferenceVat.adminId, [...cashSchemeAdminIds]),
              inArray(financeReferenceVat.periodKey, vatAnswerPeriods),
              eq(financeReferenceVat.rubric, '5g'),
            ),
          ),
    needsOwnTransfers ? loadOwnTransferSnapshot(db, burrowId, adminIds) : undefined,
  ]);

  for (const row of settledJournalRows) {
    const side: ItemSide = row.role === 'receivables' ? 'receivable' : 'payable';
    const key = itemReservationKey(row.adminId, side, row.itemRef);
    if (!journalItems.has(key)) {
      journalItems.set(key, {
        adminId: row.adminId,
        side,
        itemRef: row.itemRef,
        open: side === 'receivable' ? row.balance : -row.balance,
        counterpartyId: row.counterpartyId,
        invoiceNumber: invoiceNumberOfRef(row.itemRef),
      });
    }
  }

  const baseCurrencyByAdmin = new Map(admins.map((a) => [a.id, a.baseCurrency]));
  const startDateByAdmin = new Map(admins.map((a) => [a.id, a.startDate]));

  // Latest change out of `kor` or `exempt` into `returns`, `mixed` or `unity`: later edits between return kinds keep it.
  const returnedFromNoReturnsByAdmin = new Map<string, string>();
  for (const row of vatFilingChangeRows) {
    if (returnedFromNoReturnsByAdmin.has(row.adminId) || !row.effectiveFrom) continue;
    const delta = (row.changed as Record<string, { from?: unknown; to?: unknown }>).vatFiling;
    if (
      (delta?.from === 'kor' || delta?.from === 'exempt') &&
      (delta?.to === 'returns' || delta?.to === 'mixed' || delta?.to === 'unity')
    ) {
      returnedFromNoReturnsByAdmin.set(row.adminId, row.effectiveFrom);
    }
  }
  const adminVatByAdmin = new Map<string, LookAdminVatFacts>(
    admins.map((a) => [
      a.id,
      {
        formKind: (a.formKind as FormKind | null) ?? null,
        vatFiling: (a.vatFiling as VatFiling | null) ?? null,
        vatCashScheme: a.vatCashScheme ?? false,
        returnedFromNoReturnsOn: returnedFromNoReturnsByAdmin.get(a.id) ?? null,
      },
    ]),
  );
  const referenceVat5g = new Set<string>(
    referenceVat5gRows.flatMap((r) => (r.vat !== null ? [`${r.adminId}\0${r.periodKey}`] : [])),
  );
  const ownTransfers = options.ownTransfers ?? loadedOwnTransfers;

  const bankAccounts = new Map<string, LookBankAccount>();
  const ownIbansByAdmin = new Map<string, Map<string, LookBankAccount>>();
  for (const row of bankAccountRows) {
    const account: LookBankAccount = {
      id: row.id,
      adminId: row.adminId,
      iban: row.iban,
      name: row.name,
      currency: row.currency,
      accountId: row.accountId,
      accountCode: row.accountCode,
      accountType: row.accountType,
      accountRole: row.accountRole as AccountRole | null,
      hasStatements: Boolean(row.hasStatements),
    };
    bankAccounts.set(account.id, account);
    const norm = normalizeIban(account.iban);
    if (norm) {
      const byIban = ownIbansByAdmin.get(account.adminId) ?? new Map<string, LookBankAccount>();
      byIban.set(norm, account);
      ownIbansByAdmin.set(account.adminId, byIban);
    }
  }

  const bankLines = new Map<string, LookBankLine>(bankLineRows.map((l) => [l.id, l]));

  const counterpartiesById = new Map<string, LookCounterparty>();
  const counterpartiesByIban = new Map<string, LookCounterparty[]>();
  const seenIbanParty = new Set<string>();
  const indexCounterparty = (cp: LookCounterparty) => {
    if (!counterpartiesById.has(cp.id)) counterpartiesById.set(cp.id, cp);
    for (const rawIban of cp.ibans) {
      const norm = normalizeIban(rawIban);
      if (!norm) continue;
      const dedupe = `${norm}\0${cp.id}`;
      if (seenIbanParty.has(dedupe)) continue;
      seenIbanParty.add(dedupe);
      const list = counterpartiesByIban.get(norm) ?? [];
      list.push(cp);
      counterpartiesByIban.set(norm, list);
    }
  };
  for (const cp of counterpartiesByIdRows) indexCounterparty(cp);
  for (const cp of counterpartiesByIbanRows) indexCounterparty(cp);

  const openDossierSet = new Set(openQuestionDossiers.flatMap((q) => (q.dossierId ? [q.dossierId] : [])));
  const creditByDossier = new Map<string, CreditItem>(creditItems);
  const dossiers = new Map<string, LookDossier>(
    dossierRows.map((d) => {
      const twins =
        d.adminId && d.counterpartyId ? findTwinsInMemory(d, twinCandidateRows, acceptedTwinPairRows) : [];
      const bookedTwin = twins.find((t) => t.status === 'booked') ?? null;
      const pendingTwin = bookedTwin ? null : (twins[0] ?? null);
      return [
        d.id,
        {
          id: d.id,
          adminId: d.adminId,
          status: d.status,
          kind: d.kind,
          counterpartyId: d.counterpartyId,
          relatedDossierId: d.relatedDossierId,
          hasOpenQuestion: openDossierSet.has(d.id),
          creditItem: creditByDossier.get(d.id) ?? null,
          bookedTwinId: bookedTwin?.id ?? null,
          pendingTwinId: pendingTwin?.id ?? null,
        },
      ];
    }),
  );
  const ownItemRefByDraft = new Map<string, string | null>();
  for (const d of ownKeyDrafts) {
    const dossierId = d.dossierId as string;
    ownItemRefByDraft.set(
      d.id,
      itemRefFor(d.counterpartyId, d.invoiceNumber, {
        dossierId,
        useDossierKey: useDossierKeySet.has(dossierId),
        keptTildeKey: keptTildeMap.get(dossierId) ?? null,
      }),
    );
  }

  const itemAdminIds = new Map<string, Set<string>>();
  for (const row of itemAdminRows) {
    if (!row.itemRef) continue;
    const set = itemAdminIds.get(row.itemRef) ?? new Set<string>();
    set.add(row.adminId);
    itemAdminIds.set(row.itemRef, set);
  }
  const dossierDocumentIds = new Map<string, Set<string>>();
  for (const row of dossierDocRows) {
    const set = dossierDocumentIds.get(row.dossierId) ?? new Set<string>();
    set.add(row.documentId);
    dossierDocumentIds.set(row.dossierId, set);
  }

  // Reservations across all open (non-zero) journal items in the snapshot.
  const reservable: ReservableItem[] = [];
  for (const item of journalItems.values()) {
    if (item.open !== 0) {
      reservable.push({
        administrationId: item.adminId,
        side: item.side,
        itemRef: item.itemRef,
        open: item.open,
      });
    }
  }
  const reservations = reserveOpenItems(
    reservable,
    pendingDraftRows,
    { startDateByAdmin, closedPeriods, itemSidesByAdmin },
    {
      exceptBankLineId: options.exceptBankLineId,
      exceptProposalIds: options.exceptProposalIds,
      canReserve: options.canReserve,
    },
  );

  return {
    baseCurrencyByAdmin,
    accountRolesByAdmin,
    adminVatByAdmin,
    accountsByAdmin,
    referenceVat5g,
    ownTransfers,
    bankLines,
    bankAccounts,
    ownIbansByAdmin,
    journalItems,
    reservations,
    settledItems: options.settledItems ?? [],
    counterpartiesByIban,
    counterpartiesById,
    ...(allCounterpartiesRows !== undefined ? { allCounterparties: allCounterpartiesRows } : {}),
    dossiers,
    links: {
      knownCounterpartyIds: new Set(counterpartiesByIdRows.map((c) => c.id)),
      itemAdminIds,
      dossierDocumentIds,
      businessDocumentIds: businessDocsMap,
      ownItemRefByDraft,
    },
  };
}

/** Loads business-owned document ids for person-made non-dossier drafts that reference `documentId`. */
async function loadBusinessDocuments(
  db: Reader,
  byAdmin: ReadonlyMap<string, ReadonlySet<string>>,
): Promise<Map<string, Set<string>>> {
  const out = new Map<string, Set<string>>();
  if (byAdmin.size === 0) return out;
  const adminIds = [...byAdmin.keys()];
  const docIds = [...new Set([...byAdmin.values()].flatMap((s) => [...s]))];
  if (docIds.length === 0) return out;
  const [dossiers, statements, imports] = await Promise.all([
    db
      .select({ adminId: financeDossiers.adminId, id: financeDossierDocuments.documentId })
      .from(financeDossierDocuments)
      .innerJoin(financeDossiers, eq(financeDossiers.id, financeDossierDocuments.dossierId))
      .where(
        and(inArray(financeDossiers.adminId, adminIds), inArray(financeDossierDocuments.documentId, docIds)),
      ),
    db
      .select({ adminId: financeBankStatements.adminId, id: financeBankStatements.documentId })
      .from(financeBankStatements)
      .where(
        and(
          inArray(financeBankStatements.adminId, adminIds),
          inArray(financeBankStatements.documentId, docIds),
        ),
      ),
    db
      .select({ adminId: financeImports.adminId, id: financeImports.documentId })
      .from(financeImports)
      .where(and(inArray(financeImports.adminId, adminIds), inArray(financeImports.documentId, docIds))),
  ]);
  for (const r of [...dossiers, ...statements, ...imports]) {
    if (!r.adminId) continue;
    const set = out.get(r.adminId) ?? new Set<string>();
    set.add(r.id);
    out.set(r.adminId, set);
  }
  return out;
}

function isStatementTimeout(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; cause?: unknown };
  if (e.code === '57014') return true;
  return Boolean(e.cause && typeof e.cause === 'object' && (e.cause as { code?: unknown }).code === '57014');
}

/**
 * Checks a single draft's live `look` reasons inside approval's write-lock transaction, enforcing a time budget
 * (default `LOOK_CHECK_BUDGET_MS` = 2 s) via both Postgres `statement_timeout` and wall-clock elapsed time.
 */
export async function checkDraftLookForApproval(
  tx: Tx,
  row: LookDraft,
  options: { budgetMs?: number | undefined; predicates?: LookPredicates | undefined } = {},
): Promise<DraftLookResult> {
  const budgetMs = options.budgetMs ?? LOOK_CHECK_BUDGET_MS;
  if (budgetMs <= 0) throw new LookTimeoutError();
  const started = performance.now();
  const [prev] = await tx.execute<{ t: string }>(sql`select current_setting('statement_timeout') as t`);
  const previousTimeout = prev?.t ?? '0';
  const limit = `${Math.max(1, Math.ceil(budgetMs))}ms`;
  await tx.execute(sql`select set_config('statement_timeout', ${limit}, true)`);
  let snapshot: LookSnapshot;
  try {
    snapshot = await loadSingleDraftLookSnapshot(tx, row);
  } catch (error) {
    if (isStatementTimeout(error)) throw new LookTimeoutError();
    throw error;
  }
  await tx.execute(sql`select set_config('statement_timeout', ${previousTimeout}, true)`);
  const result = evaluateDraftLook(row, snapshot, options.predicates ?? DEFAULT_LOOK_PREDICATES);
  if (performance.now() - started > budgetMs) throw new LookTimeoutError();
  return result;
}
