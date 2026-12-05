/**
 * The shapes the live-`look` evaluation (`look.ts`) reads: a draft, its bank line, the batched snapshot and the
 * predicate slots. Kept apart from the evaluation so each file stays readable.
 */
import type {
  AccountRole,
  AccountType,
  DraftLookReason,
  DraftReadyNote,
  FormKind,
  SamePurchaseReason,
  VatFiling,
  VatSchemePeriod,
} from '@whombat/core';
import type { PurchaseBookingMode } from '@whombat/core/finance';
import type { OwnTransferSnapshot } from '../bank/own-transfers';
import type { ProposalRow } from '../views';
import type { AnswerChartAccount } from './answers';
import type { CreditItem } from './facts';
import type { AnswerLookSnapshot } from './look-answers';
import type { KorLookSnapshot } from './look-kor';
import type { ItemSide, ReservationResult } from './reservations';
import type { SettledItemFacts } from './settled';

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
> &
  // The ECB rate's day, on a document's draft that took one, and where its rate came from; older callers leave them out.
  // The scheme its VAT was set under: a full-amount draft set for a KOR or exempt day waits on a standard day.
  Partial<Pick<ProposalRow, 'fxDate' | 'fxFrom' | 'vatSetUnder'>>;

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
  /** How a purchase credit note's credited invoice was booked (`gross`, `standard`, `reverse_charge_no_input`, …). */
  creditedBooking?: PurchaseBookingMode | null | undefined;
  /** Whether that invoice booked reverse-charge VAT due, also beside input VAT. */
  creditedReverseChargeDue?: boolean | undefined;
  /** The VAT the dossier's document shows (0 when none), so a gross draft on a standard day waits for a look. */
  documentVat?: number | undefined;
  /** A non-accepted live twin of this dossier that is already booked (triggers `draft_outdated`). */
  bookedTwinId?: string | null | undefined;
  /** A non-accepted live twin of this dossier that is still pending (triggers `pending_twin` note). */
  pendingTwinId?: string | null | undefined;
  /**
   * Whether it sits untouched in a business that stopped before its day (`documents/stopped.ts`): routing moves it, and
   * approval refuses its draft meanwhile (`business_stopped`).
   */
  inStoppedBusiness?: boolean | undefined;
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
  /** Dated VAT scheme periods ordered by `startsOn` (reconstructed from `vat_filing` history when unstored). */
  vatSchemes?: readonly VatSchemePeriod[] | undefined;
  /** The books' first day: days before it belong to no return of these books. */
  startDate?: string | undefined;
  /** The day KOR ended from the sale that passed €20,000 (End KOR), kept when no KOR day is left before it. */
  korEndedOn?: string | null | undefined;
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
  /** Quick-answer and document-rule live `look` snapshot (release C1). */
  answerLook?: AnswerLookSnapshot | undefined;
  /** Calendar-year KOR turnover before candidate KOR-day sales drafts (item 16 part 2). */
  korLook?: KorLookSnapshot | undefined;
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
  /** A credit note's draft's link as approval checks it (its own euros and rate), by draft id; else its dossier's. */
  draftCreditItems?: ReadonlyMap<string, CreditItem> | undefined;
  links: LookLinkFacts;
  /** Pending document drafts that open items bank drafts pay before the journal has them (`look-receipts.ts`). */
  itemOpeners?: ReadonlyMap<string, string> | undefined;
  /** The double check on costs' holds, by draft id (`pairs.ts`). */
  purchasePairs?: ReadonlyMap<string, SamePurchaseReason> | undefined;
  /** The documents the owner answered *Different purchase* for, by cost draft id (`pairs.ts`). */
  differentPurchases?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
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

export interface DraftLookResult {
  /** Whether approval (`checkDraftFits`) would refuse this draft right now (reservation notes never set this). */
  refuses: boolean;
  /** Structured `look` reasons, refusal reasons first, then non-refusal notes. Empty when the draft is clean. */
  reasons: DraftLookReason[];
  /** Non-blocking notes kept on `ready` drafts (such as `unseen_account` on a *Pays an invoice* draft). */
  readyNotes: DraftReadyNote[];
}
