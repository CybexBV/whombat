/**
 * What a To do row says and offers (Whombat finance.md, docs/design-handoff/finance): its kind chip, title, line, amount,
 * the buttons that answer it in the row, and the page its title and Open lead to. Worked out from one `finance.todo`
 * item, apart from the screen so it is tested on its own. Pure: the words come from the formatter it is given.
 */
import { findingInferred } from '@whombat/client/finance';
import { groupSuggestion, invoiceAsks } from '@whombat/client/finance/payments';
import type {
  BankAnswerChoice,
  DeadlineKind,
  FinanceAccountantFinding,
  FinanceAdministration,
  FinanceBankLine,
  FinanceDossierSummary,
  FinanceNoDraftReason,
  FinanceProposal,
  FinancePurchasePairBody,
  FinanceSuggestedRate,
  FinanceSureAnswer,
  FinanceTodoItem,
  FinanceWhoFrom,
  PeriodKey,
  SamePurchaseReason,
  VatRubric,
} from '@whombat/core';
import {
  administrationActiveOn,
  bankLineName,
  extractTaxPaymentReference,
  readCardPayment,
  rubricColumns,
  suspenseAnswerFor,
} from '@whombat/core/finance';
import { findingFigures, findingTitle } from './accountantWords';
import { copyQuestion } from './copyModel';
import { deadlinePeriodLabel } from './format';
import {
  bankLineNoteText,
  draftOriginSubtitle,
  draftPaidInvoice,
  lookReasonText,
  readyNoteText,
} from './lookWords';
import { localDay, paymentRowWords } from './paymentRulesModel';
import { type ItemAnswerAction, itemAnswerActions, itemAskLine, type ReceiptBankLine } from './receiptModel';
import type { FinanceReport, FinanceSearch } from './search';
import { supplierHintLine } from './supplierHintModel';
import { privateMarksSupplier } from './whichBusinessModel';

/** The kind chip at a row's left. */
export type TodoChip =
  | 'invoice'
  | 'credit'
  | 'receipt'
  | 'bank'
  | 'booking'
  | 'accountant'
  | 'document'
  | 'deadline';

/** Where a row's title and Open lead: a document's page, a tab with its address, or a business's Finance settings. */
export type TodoTarget =
  | { dossierId: string }
  | { tab: 'bank' | 'reports'; search: FinanceSearch & { report?: FinanceReport } }
  | { settingsAdminId: string };

/** A button in the row; each answers the item with one call, or opens its page. */
export type TodoAction =
  | {
      kind: 'pays_item';
      bankLine: ReceiptBankLine;
      relatedDossier?: FinanceDossierSummary | null;
      /** The item the picker shows first: an open invoice whose payment this line may be. */
      itemRef?: string;
    }
  /** `label`: the button's own words where it adds an invoice rather than a receipt. */
  /** `invoice`: *Add the invoice* of a payment whose invoice is missing, `from` the supplier it is expected from. */
  | { kind: 'add_receipt'; bankLine: ReceiptBankLine; label?: string; invoice?: { from: string | null } }
  | { kind: 'type_receipt'; dossierId: string }
  | ItemAnswerAction
  /** `label`: the button's own words; `suggested`: the answer the menu offers first (the party's last, or no invoice). */
  | {
      kind: 'quick_answer';
      bankLine: FinanceBankLine;
      label?: string;
      suggested?: { answer: BankAnswerChoice['answer'] };
    }
  /** The answer the line's own words make sure of, filled in: one press drafts it. */
  | { kind: 'sure_answer'; bankLineId: string; sure: FinanceSureAnswer }
  | {
      kind: 'suspense_answer';
      bankLineId: string;
      answer: 'for_accountant' | 'decide_later';
      expectedDraft: { id: string; version: number } | null;
      businessName?: string;
    }
  | {
      kind: 'purchase_pair';
      answer: 'different' | 'same';
      administrationId: string;
      reason: SamePurchaseReason;
    }
  | { kind: 'book'; proposal: Pick<FinanceProposal, 'id' | 'version'> }
  /** A payment and the one invoice it pays, booked in one tap: the invoice's draft first when it isn't booked. */
  | {
      kind: 'book_pair';
      bankLineId: string;
      proposal: { id: string; expectedVersion: number } | null;
      item: { itemRef: string; side: 'receivable' | 'payable'; open: number } | null;
    }
  | { kind: 'reject'; proposal: Pick<FinanceProposal, 'id' | 'version'> }
  | { kind: 'route'; dossierId: string; administrationId: string; label: string; suggested: boolean }
  /** With the version To do showed (a newer box): sent back, so a document changed since refuses it. */
  | { kind: 'private'; dossierId: string; version?: number; laterNote?: boolean }
  /** The document isn't an invoice at all (a deed, a letter): put aside, kept in the archive, back with *Reopen*. */
  | { kind: 'not_invoice'; dossierId: string }
  | { kind: 'duplicate'; dossierId: string; of: string }
  | { kind: 'not_duplicate'; dossierId: string }
  | { kind: 'ready'; dossierId: string }
  | { kind: 'propose_dossier'; dossierId: string }
  | { kind: 'use_rate'; dossierId: string; suggestedRate: FinanceSuggestedRate; baseCurrency: string }
  /** The box's suggestion of who a purchase is from, saved as the owner's own name for its supplier. */
  | { kind: 'use_supplier'; dossierId: string; name: string }
  | { kind: 'settings'; administrationId: string }
  | { kind: 'propose'; bankLineId: string }
  | { kind: 'own_transfer'; bankLineId: string; expectedDraft: { id: string; version: number } | null }
  | { kind: 'ignore'; bankLineId: string }
  | { kind: 'deadline_done'; administrationId: string; deadlineKind: DeadlineKind; period: PeriodKey }
  /** A finding of the accountant's documents: its suggestion applied, or put away, with the figures To do showed. */
  | { kind: 'accountant_apply'; finding: FinanceAccountantFinding }
  | { kind: 'accountant_dismiss'; finding: FinanceAccountantFinding }
  /** The Bank tab's own: change a payment's draft by hand. */
  | { kind: 'edit_draft'; proposal: FinanceProposal }
  /** The Bank tab's own: put a payment that was left out back. */
  | { kind: 'restore'; bankLineId: string }
  /** `what`: where it leads when not the row's own page (a finding's payment on the Bank tab). */
  | { kind: 'open'; target: TodoTarget; what?: 'payment' };

/** A row's business answers, when none is the likely one: one *Choose…* that lists them. */
export type RouteAction = Extract<TodoAction, { kind: 'route' }>;
export type ChooseAction = { kind: 'choose'; routes: RouteAction[] };

/** A row's one main button and the rest, which its ⋯ menu holds. */
export interface RowButtons {
  primary: TodoAction | ChooseAction | null;
  more: TodoAction[];
}

/** The likeliest answers, in this order: when a row has one, it is the main button. */
const FIRST_KINDS: readonly TodoAction['kind'][] = [
  'book_pair',
  'sure_answer',
  'use_supplier',
  'use_rate',
  'book',
];
/** Answers that put something aside: never the main button while the row can be opened instead. */
const QUIET_KINDS: ReadonlySet<TodoAction['kind']> = new Set([
  'not_invoice',
  'private',
  'ignore',
  'reject',
  'accountant_dismiss',
]);

/**
 * A row's one main button (the likeliest answer) and the rest, for its ⋯ menu, with *Open* last. The likeliest: a
 * payment booked with its invoice, the answer a payment's own words make sure of, the suggested supplier or rate, *Book*;
 * the business Whombat thinks likely (else *Choose…* with every business); on a payment nothing fits, “What was this
 * for?” before *Pays an invoice*; else the row's first answer, but *Open* before one that only puts it aside. A payment
 * to a supplier that sends invoices keeps *Add the invoice* first: the invoice most likely exists, and “There is no
 * invoice” would give up its VAT.
 */
export function rowButtons(actions: readonly TodoAction[]): RowButtons {
  const routes = actions.filter((a): a is RouteAction => a.kind === 'route');
  const open = actions.filter((a) => a.kind === 'open');
  const rest = actions.filter((a) => a.kind !== 'route' && a.kind !== 'open');
  if (routes.length > 0) {
    const likely = routes.find((r) => r.suggested) ?? (routes.length === 1 ? routes[0] : undefined);
    if (likely) return { primary: likely, more: [...routes.filter((r) => r !== likely), ...rest, ...open] };
    return { primary: { kind: 'choose', routes }, more: [...rest, ...open] };
  }
  const first = rest[0];
  const strong = FIRST_KINDS.map((k) => rest.find((a) => a.kind === k)).find((a) => a !== undefined);
  const quick = rest.find((a) => a.kind === 'quick_answer');
  const addsInvoice = first?.kind === 'add_receipt' && first.label !== undefined;
  const primary: TodoAction | null =
    strong ??
    (quick && !addsInvoice && (first?.kind === 'pays_item' || first?.kind === 'add_receipt')
      ? quick
      : null) ??
    (first && QUIET_KINDS.has(first.kind) && open[0] ? open[0] : null) ??
    first ??
    open[0] ??
    null;
  return { primary, more: [...rest, ...open].filter((a) => a !== primary) };
}

/** The walk's big buttons: the main answer and at most this many others. */
const REVIEW_OTHERS = 2;

/** A row as a card of the walk: the answers shown big, and the rest under *More answers*. */
export interface ReviewButtons {
  big: TodoAction[];
  more: TodoAction[];
}

/**
 * A row's answers in the walk, one card at a time: the main answer big (with no likely business, up to three
 * businesses), then at most two likely others; the rest under *More answers*, always with the ones that only put it
 * aside (*Reject*, *Not an invoice*, *Private*, *Not to book*), as the list keeps them off its main button. *Open* is
 * the card's own link and isn't among them; a second way out (a finding's payment) waits under *More answers*.
 */
export function reviewButtons(actions: readonly TodoAction[]): ReviewButtons {
  const { primary, more } = rowButtons(actions);
  const rest = more.filter((a) => a.kind !== 'open' || a.what);
  const main: TodoAction[] =
    primary?.kind === 'choose' ? primary.routes : primary && primary.kind !== 'open' ? [primary] : [];
  const routesBig = main.slice(0, REVIEW_OTHERS + 1);
  const routesLeft = main.slice(REVIEW_OTHERS + 1);
  const room = primary?.kind === 'choose' ? 0 : REVIEW_OTHERS;
  const others = rest.filter((a) => !QUIET_KINDS.has(a.kind) && a.kind !== 'open').slice(0, room);
  return {
    big: [...routesBig, ...others],
    more: [...routesLeft, ...rest.filter((a) => !others.includes(a))],
  };
}

/** What a payment on the Bank tab can take, as `bankLineActions` reads it. */
export interface BankLineFacts {
  line: FinanceBankLine;
  proposal: FinanceProposal | null;
  /** The invoice it probably pays, which *Pays an invoice* shows first. */
  invoice: FinanceDossierSummary | null;
  /** The suspense answer of its business (for the accountant, or decide later). */
  suspense: 'for_accountant' | 'decide_later';
  business: string;
  /** Its draft can be booked as it is. */
  ready: boolean;
  /** Book alone isn't enough: the draft is refused or has a live note, or there is none. */
  choices: boolean;
  canOwnTransfer: boolean;
  ownTransferNote: boolean;
  alreadyBookedNote: boolean;
  /** Before the books or in a closed month without a draft: nothing but *Not to book*. */
  blocked: boolean;
  paysItemOn: boolean;
  answersOn: boolean;
  receiptsOn: boolean;
}

/**
 * The same payment's answers on the Bank tab, in To do's order, for `rowButtons`: what To do offers its row (*Pays an
 * invoice*, *Add receipt*, “What was this for?”, the accountant's answer, *Book*), then the Bank tab's own ways out (own
 * transfer, change or reject the draft, make a booking, *Not to book*), which the ⋯ menu holds.
 */
export function bankLineActions(f: BankLineFacts): TodoAction[] {
  const { line, proposal } = f;
  if (line.status === 'ignored') return [{ kind: 'restore', bankLineId: line.id }];
  const expectedDraft = proposal ? { id: proposal.id, version: proposal.version } : null;
  const ownTransfer: TodoAction = { kind: 'own_transfer', bankLineId: line.id, expectedDraft };
  const ignore: TodoAction = { kind: 'ignore', bankLineId: line.id };
  const suspense = (businessName?: string): TodoAction => ({
    kind: 'suspense_answer',
    bankLineId: line.id,
    answer: f.suspense,
    expectedDraft,
    ...(businessName ? { businessName } : {}),
  });
  const out: TodoAction[] = [];
  if (f.paysItemOn && line.canPaysItem)
    out.push({ kind: 'pays_item', bankLine: line, relatedDossier: f.invoice });
  if (f.receiptsOn && f.paysItemOn && line.canPaysItem && line.amount < 0)
    out.push({ kind: 'add_receipt', bankLine: line });
  if (f.answersOn && line.canAnswer) out.push({ kind: 'quick_answer', bankLine: line });
  const inBiz = f.answersOn && line.paidByOtherAnswer && !proposal;
  if (inBiz) out.push(suspense(f.business));
  if (f.ready && proposal)
    out.push({ kind: 'book', proposal: { id: proposal.id, version: proposal.version } });
  if (!f.choices) return out;
  // The ways out that were the menu: a transfer booked already says *Not to book* first, as To do does.
  if (!proposal && f.alreadyBookedNote) out.push(ignore);
  if (f.canOwnTransfer && (f.ownTransferNote || f.alreadyBookedNote)) out.push(ownTransfer);
  const plainOwn = f.canOwnTransfer && !f.ownTransferNote && !f.alreadyBookedNote;
  if (proposal) {
    if (plainOwn) out.push(ownTransfer);
    out.push(
      { kind: 'edit_draft', proposal },
      { kind: 'reject', proposal: { id: proposal.id, version: proposal.version } },
    );
  } else if (!f.blocked) {
    if (f.answersOn && (line.canAnswer || line.paidByOtherAnswer) && !inBiz) out.push(suspense());
    out.push({ kind: 'propose', bankLineId: line.id });
    if (plainOwn) out.push(ownTransfer);
  }
  if (proposal || !f.alreadyBookedNote) out.push(ignore);
  return out;
}

export interface TodoRow {
  key: string;
  group: FinanceTodoItem['group'];
  chip: TodoChip;
  title: string;
  line: string;
  /** Cents in `currency`, signed as the money moved (a bank line out is negative). */
  amount: { cents: number; currency: string | null } | null;
  actions: TodoAction[];
  /** Where the title leads; null when the row has no page of its own. */
  target: TodoTarget | null;
  /** Set when this row waits on confirming how this business files VAT, so To do can link to its strip or Settings. */
  vatUnconfirmedAdminId?: string;
  /** How many payments wait under this row, off To do until it is booked. */
  paymentsHere?: number;
}

/** What the rows need from the screen: words, dates and amounts in the page's language, the businesses, a chart. */
export interface TodoContext {
  t: (key: string, values?: Record<string, string | number>) => string;
  tp?: (key: string, count: number, values?: Record<string, string | number>) => string;
  dayShort: (date: string) => string;
  money: (cents: number, currency?: string | null) => string;
  period: (key: string) => string;
  /** An exchange rate in the page's language. */
  rate?: (rate: string) => string;
  /** An exchange rate with the books' currency sign (e.g. `€0.87`). */
  rateIn?: (rate: string, base: string) => string;
  admins: readonly (Pick<FinanceAdministration, 'id' | 'name' | 'legalName' | 'baseCurrency'> & {
    officialFiler?: FinanceAdministration['officialFiler'];
    fiscalYearStartMonth?: FinanceAdministration['fiscalYearStartMonth'];
    endedOn?: FinanceAdministration['endedOn'];
  })[];
  /** The assistant's name, for a draft it made. */
  assistant: string;
  /** An account of a business's chart by its code, once the chart is read. */
  account?: (administrationId: string, code: string) => { name: string; type: string } | null;
  /** An account as the owner's screens name it (`accountNames.ts`); its own name when left out. */
  accountName?: (account: { code: string; name: string }) => string;
  /** This browser's *Show account numbers*: off (or left out) keeps account and box numbers off the rows. */
  accountNumbers?: boolean;
  /** Whether the box takes Private as the answer which business a document is for. */
  privateOn?: boolean;
  /** Whether the box speaks Finance guards (session minor 36+): false keeps the earlier subtitle. */
  guardsOn?: boolean;
  /** Whether the box offers *Pays an invoice* (session minor 37+): false hides the tap and its notes. */
  paysItemOn?: boolean;
  /** Whether the box speaks legal form, VAT filing, roles and Own transfer (session minor 39+). */
  formsOn?: boolean;
  /** Whether the box speaks quick answers and For your accountant (session minor 40+). */
  answersOn?: boolean;
  /** Whether the box takes receipts with their payment and asks how open ones were paid (session minor 62+). */
  receiptsOn?: boolean;
  /** Whether the box speaks overdue sales invoices and tax/KVK/handover dates (FINANCE_DEADLINES_MINOR+). */
  deadlinesOn?: boolean;
  /** Whether the box offers foreign receipt rate suggestions and before-start grouping. */
  ratesBeforeStartOn?: boolean;
  /** Whether a receipt's question offers *Business card* (session minor 108+). */
  cardOn?: boolean;
  /** The day it is (`YYYY-MM-DD`); the browser's own when absent. */
  today?: string;
}

/** The account a row's draft books on, as the owner's screens name it; null without one. */
function draftAccountName(item: Pick<FinanceTodoItem, 'draftAccount'>, ctx: TodoContext): string | null {
  const account = item.draftAccount;
  if (!account) return null;
  return ctx.accountName ? ctx.accountName(account) : account.name;
}

const KIND_CHIP: Record<FinanceDossierSummary['kind'], TodoChip> = {
  purchase_invoice: 'invoice',
  sales_invoice: 'invoice',
  purchase_credit_note: 'credit',
  sales_credit_note: 'credit',
  receipt: 'receipt',
  other: 'document',
};

export function todoChip(item: FinanceTodoItem): TodoChip {
  if (item.kind === 'overdue_invoice' || item.overdueInvoice) return 'invoice';
  if (item.kind === 'deadline' || item.deadline) return 'deadline';
  if (item.difference || item.accountantFinding) return 'accountant';
  if (item.itemAsk) return item.itemAsk.documentKind === 'receipt' ? 'receipt' : 'invoice';
  if (item.dossier) return KIND_CHIP[item.dossier.kind] ?? 'document';
  if (item.bankLine) return 'bank';
  return 'booking';
}

/** The invoice number in an open item's key (`<counterparty>:<number>`); none for one booked without a number. */
function itemNumber(itemRef: string | null | undefined): string {
  const number = itemRef?.slice(itemRef.indexOf(':') + 1) ?? '';
  return number.startsWith('~') ? '' : number;
}

function target(item: FinanceTodoItem): TodoTarget | null {
  if (item.overdueInvoice) {
    if (item.overdueInvoice.dossierId) return { dossierId: item.overdueInvoice.dossierId };
    return {
      tab: 'reports',
      search: { admin: item.overdueInvoice.administrationId, report: 'open' },
    };
  }
  if (item.deadline) {
    if (item.deadline.kind === 'vat') {
      return {
        tab: 'reports',
        search: { admin: item.deadline.administrationId, report: 'vat', period: item.deadline.period },
      };
    }
    if (item.deadline.kind === 'handover') {
      return {
        tab: 'reports',
        search: { admin: item.deadline.administrationId, report: 'accountant', period: item.deadline.period },
      };
    }
    return { settingsAdminId: item.deadline.administrationId };
  }
  if (item.dossier) return { dossierId: item.dossier.id };
  if (item.itemAsk) return { dossierId: item.itemAsk.dossierId };
  // A payment opens the invoice it pays: the one it pairs with (the Bank tab for one an import brought, which has no
  // document), else the one it probably pays.
  const pays = item.kind === 'bank_line' ? (item.pair ? item.pair.dossier : item.related?.dossier) : null;
  if (pays) return { dossierId: pays.id };
  if (item.bankLine) return { tab: 'bank', search: { admin: item.bankLine.administrationId } };
  if (item.difference)
    return {
      tab: 'reports',
      search: { admin: item.difference.administrationId, report: 'compare', period: item.difference.period },
    };
  // A finding opens the document it stands on, else the business's documents from its accountant.
  if (item.accountantFinding) {
    const fileId = item.accountantFinding.fileIds[0];
    return {
      tab: 'reports',
      search: {
        admin: item.accountantFinding.administrationId,
        report: 'from_accountant',
        ...(fileId ? { file: fileId } : {}),
      },
    };
  }
  if (item.proposal)
    return { tab: 'reports', search: { admin: item.proposal.administrationId, report: 'bookings' } };
  return null;
}

function amountOf(item: FinanceTodoItem): TodoRow['amount'] {
  if (item.deadline) return null;
  if (item.overdueInvoice) return { cents: item.overdueInvoice.open, currency: item.overdueInvoice.currency };
  if (item.difference) return { cents: item.difference.ours - item.difference.theirs, currency: 'EUR' };
  if (item.accountantFinding)
    return item.accountantFinding.difference
      ? { cents: item.accountantFinding.difference, currency: item.accountantFinding.currency }
      : null;
  if (item.itemAsk) return { cents: item.itemAsk.open, currency: item.itemAsk.currency };
  if (item.dossier && item.dossier.totalGross !== null)
    return { cents: item.dossier.totalGross, currency: item.dossier.currency };
  if (item.bankLine) return { cents: item.bankLine.amount, currency: item.bankLine.currency };
  if (item.proposal) return { cents: item.proposal.lines.reduce((n, l) => n + l.debit, 0), currency: null };
  return null;
}

/** The double check on costs' two answers for a draft it holds: *Same purchase* only where it can undo the cost. */
function purchasePairActions(
  reasons: readonly NonNullable<FinanceProposal['lookReasons']>[number][],
  administrationId: string,
): TodoAction[] {
  const reason = reasons.find((r): r is SamePurchaseReason => r.code === 'same_purchase');
  if (!reason) return [];
  return [
    { kind: 'purchase_pair', answer: 'different', administrationId, reason },
    ...(reason.canSame
      ? [{ kind: 'purchase_pair' as const, answer: 'same' as const, administrationId, reason }]
      : []),
  ];
}

/** What *Different purchase* and *Same purchase* send (`finance.purchasePair`), echoing the versions the row showed. */
export function purchasePairBody(a: Extract<TodoAction, { kind: 'purchase_pair' }>): FinancePurchasePairBody {
  return {
    administrationId: a.administrationId,
    dossierId: a.reason.dossierId,
    dossierVersion: a.reason.dossierVersion,
    bankLineId: a.reason.bankLineId,
    cost: { proposalId: a.reason.costProposalId, version: a.reason.costVersion },
    answer: a.answer,
  };
}

/** The questions about a document whose row also offers *Not an invoice*: where it may be no invoice at all. */
const NOT_INVOICE_REASONS: ReadonlySet<string> = new Set([
  'choose_administration',
  'check_fields',
  'unreadable',
]);

/** A row of To do for one item. */
/**
 * A `check_fields` row of a purchase without a supplier: with the box's suggestion, “{name}? · invoice {number}”, what it
 * rests on and *Yes, {name}*; without one, while the supplier is all it waits for, the plain question. Null otherwise.
 */
function whoFromRow(
  d: FinanceDossierSummary,
  who: FinanceWhoFrom,
  ctx: TodoContext,
): { title: string | null; line: string; actions: TodoAction[] } | null {
  const { t } = ctx;
  const hint = who.hint;
  if (hint)
    return {
      title: d.invoiceNumber
        ? t('fin.who.title', { name: hint.name, number: d.invoiceNumber })
        : t('fin.who.titleNoNumber', { name: hint.name }),
      line: supplierHintLine(hint, ctx),
      actions: [{ kind: 'use_supplier', dossierId: d.id, name: hint.name }],
    };
  return who.onlySupplier ? { title: null, line: t('fin.who.ask'), actions: [] } : null;
}

export function todoRow(item: FinanceTodoItem, ctx: TodoContext): TodoRow {
  const { t } = ctx;
  const admin = (id: string | null | undefined) => ctx.admins.find((a) => a.id === id);
  // A card payment the bank gave no name is named by the shop its words name.
  const party = (line: FinanceBankLine) => bankLineName(line) ?? t('fin.bank.unknownWho');
  const lineTitle = (line: FinanceBankLine) =>
    t(line.amount < 0 ? 'fin.todo.paid' : 'fin.todo.from', { party: party(line) });
  const dossierTitle = (d: FinanceDossierSummary) =>
    [d.counterpartyName ?? t('fin.docs.unnamed'), d.invoiceNumber].filter(Boolean).join(' · ');
  const day = (date: string | null | undefined) => (date ? ctx.dayShort(date) : '');
  const pair = item.pair;
  const pairAction: TodoAction | null = pair
    ? {
        kind: 'book_pair',
        bankLineId: pair.bankLine.id,
        proposal: pair.proposal ? { id: pair.proposal.id, expectedVersion: pair.proposal.version } : null,
        item: pair.item,
      }
    : null;
  // The invoice a pair's payment pays, as its row names it: its number, else the number it was booked on, else none (the
  // row says so in words; its party is on the row already).
  const pairNumber = pair ? (pair.dossier?.invoiceNumber ?? itemNumber(pair.item?.itemRef)) : '';
  const open = target(item);
  const openAction: TodoAction[] = open ? [{ kind: 'open', target: open }] : [];
  const p = item.proposal;
  const asked = item.itemAsk;
  const title = item.dossier
    ? dossierTitle(item.dossier)
    : asked
      ? [asked.counterpartyName ?? t('fin.docs.unnamed'), asked.invoiceNumber].filter(Boolean).join(' · ')
      : item.bankLine
        ? lineTitle(item.bankLine)
        : item.difference
          ? t('fin.todo.differs', { period: ctx.period(item.difference.period) })
          : (p?.description ?? '');
  // A receipt waiting for its fields (or a question) is typed from the row.
  const receipt = item.dossier?.kind === 'receipt' ? item.dossier : null;
  const typeReceipt: TodoAction[] =
    ctx.receiptsOn &&
    receipt &&
    item.kind !== 'draft' &&
    !['booked', 'not_invoice', 'duplicate'].includes(receipt.status)
      ? [{ kind: 'type_receipt', dossierId: receipt.id }]
      : [];
  const plural = (key: string, count: number, values?: Record<string, string | number>) =>
    ctx.tp ? ctx.tp(key, count, values) : t(key, { count, ...values });
  // Payments that wait only for this invoice stay off To do until it is booked; its row says they are here. A booked
  // invoice's or receipt's row names its one payment in its own words.
  const paymentsHere =
    item.paymentsHere && item.kind !== 'item' ? plural('fin.todo.paymentsHere', item.paymentsHere) : null;
  const row = (line: string, actions: TodoAction[], withTypeReceipt = true): TodoRow => ({
    key: item.key,
    group: item.group,
    chip: todoChip(item),
    title,
    line: paymentsHere ? [line, paymentsHere].filter(Boolean).join(' · ') : line,
    amount: amountOf(item),
    actions: withTypeReceipt ? [...typeReceipt, ...actions] : actions,
    target: open,
    ...(item.paymentsHere ? { paymentsHere: item.paymentsHere } : {}),
  });

  if (item.kind === 'overdue_invoice' && item.overdueInvoice) {
    const inv = item.overdueInvoice;
    const invTitle = [inv.counterpartyName ?? t('fin.docs.unnamed'), inv.invoiceNumber]
      .filter(Boolean)
      .join(' · ');
    const parts = [
      plural('fin.todo.overdueLine', inv.daysOverdue, { day: day(inv.dueDate) }),
      inv.open !== inv.original
        ? t('fin.todo.overduePart', {
            open: ctx.money(inv.open, inv.currency),
            original: ctx.money(inv.original, inv.currency),
          })
        : null,
      admin(inv.administrationId)?.name,
    ].filter(Boolean);
    return {
      key: item.key,
      group: item.group,
      chip: 'invoice',
      title: invTitle,
      line: parts.join(' · '),
      amount: { cents: inv.open, currency: inv.currency },
      actions: openAction,
      target: open,
    };
  }

  if (item.kind === 'accountant' && item.accountantFinding) {
    const f = item.accountantFinding;
    const words = {
      t,
      tp: plural,
      money: ctx.money,
      period: ctx.period,
      day: ctx.dayShort,
      dayShort: ctx.dayShort,
    };
    // The books' figure and the accountant's; the difference is the row's amount.
    const figures = findingFigures({ ...f, difference: null }, words);
    // Taking the accountant's figures replaces the ones Reports keeps, which the document's page warns about first:
    // To do opens it there instead of replacing them from the row.
    const replaces = f.suggestion === 'use_reference_vat';
    const answers: TodoAction[] =
      f.state !== 'open'
        ? []
        : f.suggestion && !replaces
          ? [
              { kind: 'accountant_apply', finding: f },
              { kind: 'accountant_dismiss', finding: f },
            ]
          : [{ kind: 'accountant_dismiss', finding: f }];
    // A comparison with the bank names the payment it found: the row opens the return, its menu the payment too.
    const paymentId = f.bankLineIds?.[0];
    const payment: TodoAction[] = paymentId
      ? [
          {
            kind: 'open',
            target: { tab: 'bank', search: { admin: f.administrationId, payment: paymentId } },
            what: 'payment',
          },
        ]
      : [];
    return {
      key: item.key,
      group: item.group,
      chip: 'accountant',
      title: findingTitle(f, words),
      // VAT boxes Whombat placed by their labels say so here too, before the owner presses.
      line: [figures, findingInferred(f) ? t('fin.acd.toCheck') : null, admin(f.administrationId)?.name]
        .filter(Boolean)
        .join(' · '),
      amount: amountOf(item),
      actions: replaces ? [...openAction, ...answers] : [...answers, ...openAction, ...payment],
      target: open,
    };
  }

  if (item.kind === 'deadline' && item.deadline) {
    const dl = item.deadline;
    const biz = admin(dl.administrationId);
    const dlPeriod = deadlinePeriodLabel(dl.kind, dl.period, biz?.fiscalYearStartMonth ?? 1, ctx.period);
    const dlTitle = `${t(`fin.dl.kind.${dl.kind}`)} · ${dlPeriod}`;
    const duePart = dl.overdue
      ? plural('fin.todo.deadlineOverdue', Math.abs(dl.daysUntil), { day: day(dl.dueDate) })
      : dl.daysUntil === 0
        ? t('fin.todo.deadlineDueToday', { day: day(dl.dueDate) })
        : t('fin.todo.deadlineDue', { day: day(dl.dueDate) });
    const parts = [
      duePart,
      dl.weekend && dl.kind === 'vat' ? t('fin.todo.deadlineWeekend', { payBy: day(dl.payByDate) }) : null,
      dl.dateSource === 'notice' ? t('fin.todo.deadlineNotice') : null,
      dl.kind !== 'handover' ? t(`fin.filer.${dl.filer}`) : null,
      biz?.name,
    ].filter(Boolean);
    return {
      key: item.key,
      group: item.group,
      chip: 'deadline',
      title: dlTitle,
      line: parts.join(' · '),
      amount: null,
      actions: [
        {
          kind: 'deadline_done',
          administrationId: dl.administrationId,
          deadlineKind: dl.kind,
          period: dl.period,
        },
        ...openAction,
      ],
      target: open,
    };
  }

  // An open receipt or invoice the bank shows no payment of: how was it paid? A line of its amount may be the payment.
  if (item.kind === 'item' && asked && item.administrationId) {
    // The payment waits under this row and certainly pays it: booked in one press, first.
    if (asked.paidBy && pairAction && pair?.item) {
      const card = readCardPayment(asked.paidBy.description);
      return row(
        card && card.day <= asked.paidBy.bookingDate
          ? t('fin.item.paidByCardOn', { day: day(card.day) })
          : t('fin.item.paidOn', { day: day(asked.paidBy.bookingDate) }),
        [
          pairAction,
          // Another invoice it pays instead is still chosen in the picker.
          ...(asked.documentKind === 'purchase_invoice'
            ? [{ kind: 'pays_item' as const, bankLine: asked.paidBy, itemRef: asked.itemRef }]
            : []),
          ...openAction,
        ],
      );
    }
    return row(
      itemAskLine(asked, ctx),
      asked.paidBy
        ? [
            // A receipt is added to the line; an invoice is paid from it, itself first in the picker.
            asked.documentKind === 'receipt'
              ? { kind: 'add_receipt', bankLine: asked.paidBy }
              : { kind: 'pays_item', bankLine: asked.paidBy, itemRef: asked.itemRef },
            ...openAction,
          ]
        : [...itemAnswerActions(asked, item.administrationId, ctx.cardOn), ...openAction],
    );
  }
  // *Add receipt* sits beside *Pays an invoice* on money going out.
  const withReceipt = (pays: TodoAction | null): TodoAction[] =>
    pays?.kind === 'pays_item'
      ? [
          pays,
          ...(ctx.receiptsOn && pays.bankLine.amount < 0
            ? [{ kind: 'add_receipt' as const, bankLine: pays.bankLine }]
            : []),
        ]
      : [];

  // A draft: ready to book in one press, or held by its problems or live `look` reasons.
  const wordFmt = { money: ctx.money, period: ctx.period, day: ctx.dayShort, rate: ctx.rate };
  const notesOn = Boolean(ctx.paysItemOn || ctx.answersOn);
  const paymentRef = item.bankLine ? extractTaxPaymentReference(item.bankLine) : null;
  if (item.kind === 'draft' && p) {
    const paysAction: TodoAction | null =
      ctx.paysItemOn && item.bankLine?.canPaysItem
        ? { kind: 'pays_item', bankLine: item.bankLine, relatedDossier: item.related?.dossier ?? null }
        : null;
    const readyNotes =
      notesOn && p.readyNotes?.length ? p.readyNotes.map((n) => readyNoteText(n, t, wordFmt)) : [];
    if (item.group === 'look') {
      const fallbackActions = (): TodoAction[] => {
        if (!item.bankLine) return [];
        if (ctx.answersOn && item.bankLine.canAnswer) {
          return [{ kind: 'quick_answer', bankLine: item.bankLine }];
        }
        if (!ctx.formsOn) return [];
        const uneditedFallback = !p.edited && p.version === 1 && p.origin?.kind === 'fallback';
        if (!uneditedFallback) return [];
        const lineNotes = item.bankLine.notes ?? [];
        const foreign = admin(item.bankLine.administrationId)?.baseCurrency !== item.bankLine.currency;
        if (
          foreign ||
          lineNotes.some(
            (n) =>
              n.code === 'before_start' ||
              n.code === 'closed_period' ||
              n.code === 'other_business_account' ||
              n.code === 'missing_transit_role',
          )
        ) {
          return [];
        }
        return [
          {
            kind: 'own_transfer',
            bankLineId: item.bankLine.id,
            expectedDraft: { id: p.id, version: p.version },
          },
        ];
      };
      const paysActions = withReceipt(paysAction);
      // Its VAT goes in the return of the day the document arrived: the document's page asks it.
      if (item.waitsOn === 'arrival') return row(t('fin.todo.arrival'), [...paysActions, ...openAction]);
      // Finance still looks up in the mailbox when its mail came in: wait, or open it to give the day.
      if (item.waitsOn === 'arrival_lookup')
        return row(t('fin.todo.arrivalLookup'), [...paysActions, ...openAction]);
      const reasons = p.lookReasons ?? [];
      const problem = p.problems[0];
      if (problem) {
        const overpay = reasons.some((r) => r.code === 'overpayment_suspense');
        // The double check's hold waits for its answer whatever else the draft lacks: say it and offer its buttons.
        const pair = reasons.find((r) => r.code === 'same_purchase');
        const text = overpay
          ? reasons.map((r) => lookReasonText(r, t, wordFmt)).join(' · ')
          : t('fin.todo.cantBook', { problem: t(`fin.problem.${problem}`) });
        const pairLine = pair && !overpay ? lookReasonText(pair, t, wordFmt) : null;
        return row([text, pairLine, ...readyNotes].filter(Boolean).join(' · '), [
          ...purchasePairActions(reasons, p.administrationId),
          ...paysActions,
          ...fallbackActions(),
          ...openAction,
        ]);
      }
      if (reasons.length > 0) {
        const reasonLine = reasons.map((r) => lookReasonText(r, t, wordFmt)).join(' · ');
        const originLine =
          ctx.answersOn && item.bankLine && p.origin?.kind === 'answer'
            ? draftOriginSubtitle(p, {
                place: 'todo',
                day: day(item.bankLine.bookingDate),
                assistant: ctx.assistant,
                accountName: draftAccountName(item, ctx),
                paymentReference: paymentRef,
                period: ctx.period,
                business: admin(p.administrationId)?.name,
                t,
              })
            : null;
        // A non-refusal note keeps Book usable; an unedited fallback bank line can also take Quick answer / Own transfer.
        const canBook = p.refuses !== true && item.checksOk !== false;
        const actions: TodoAction[] = [
          ...purchasePairActions(reasons, p.administrationId),
          ...paysActions,
          ...(canBook ? [{ kind: 'book' as const, proposal: { id: p.id, version: p.version } }] : []),
          ...fallbackActions(),
          ...openAction,
        ];
        const built = row([originLine, reasonLine, ...readyNotes].filter(Boolean).join(' · '), actions);
        if (reasons.some((r) => r.code === 'vat_unconfirmed')) {
          built.vatUnconfirmedAdminId = p.administrationId;
        }
        return built;
      }
      return row(t('fin.todo.checkFails'), [...paysActions, ...fallbackActions(), ...openAction]);
    }
    let line: string;
    if (item.bankLine) {
      const d = day(item.bankLine.bookingDate);
      const originLine =
        ctx.guardsOn !== false
          ? draftOriginSubtitle(p, {
              place: 'todo',
              day: d,
              assistant: ctx.assistant,
              accountName: draftAccountName(item, ctx),
              paymentReference: paymentRef,
              period: ctx.period,
              business: admin(p.administrationId)?.name,
              t,
            })
          : null;
      if (originLine) {
        line = originLine;
      } else {
        const number = draftPaidInvoice(p);
        line = number
          ? t('fin.todo.paysInvoice', { day: d, number })
          : p.madeBy === 'rule'
            ? t('fin.todo.everyMonth', { day: d })
            : `${d} · ${item.bankLine.description}`;
      }
    } else if (item.dossier) {
      const chartAccount = p.lines
        .map((l) => {
          const a = ctx.account?.(p.administrationId, l.accountCode);
          return a ? { ...a, code: l.accountCode } : null;
        })
        .find((a) => a && (a.type === 'expense' || a.type === 'revenue'));
      const accountName =
        draftAccountName(item, ctx) ??
        (chartAccount ? (ctx.accountName?.(chartAccount) ?? chartAccount.name) : undefined);
      line = [accountName, t('fin.todo.checksPass'), admin(p.administrationId)?.name]
        .filter(Boolean)
        .join(' · ');
    } else if (p.origin?.kind === 'item_answer') {
      // A payment booked from an answer to how a receipt or invoice was paid: what the answer was, on its day.
      line = [
        draftOriginSubtitle(p, { place: 'todo', day: day(p.entryDate), period: ctx.period, t }) ??
          day(p.entryDate),
        draftAccountName(item, ctx),
      ]
        .filter(Boolean)
        .join(' · ');
    } else {
      const by =
        p.madeBy === 'person'
          ? t('fin.todo.madeBy.person')
          : p.madeBy === 'assistant'
            ? t('fin.todo.madeBy.assistant', { assistant: ctx.assistant })
            : t('fin.todo.madeBy.whombat');
      line = `${day(p.entryDate)} · ${by}`;
    }
    const paidOn = pair ? t('fin.todo.pairPaid', { day: day(pair.bankLine.bookingDate) }) : null;
    const fullLine = [line, paidOn, ...readyNotes].filter(Boolean).join(' · ');
    return row(fullLine, [
      ...(pairAction ? [pairAction] : []),
      ...withReceipt(paysAction),
      { kind: 'book', proposal: { id: p.id, version: p.version } },
    ]);
  }

  const q = item.question;
  if (q && item.group === 'choice' && item.dossier) {
    const d = item.dossier;
    if (q.reason === 'choose_administration') {
      const suggested = admin(item.suggestedAdministrationId);
      // The business whose account paid it says the most: named once, it needs no “Probably”.
      const payer = item.paidFrom ? admin(item.paidFrom.administrationId) : undefined;
      const line = [
        t('fin.q.choose_administration'),
        payer && item.paidFrom
          ? t(item.paidFrom.bankLine.amount < 0 ? 'fin.todo.paidFrom' : 'fin.todo.paidInto', {
              business: payer.name,
              day: day(item.paidFrom.bankLine.bookingDate),
            })
          : null,
        suggested && suggested.id !== payer?.id ? t('fin.todo.probably', { business: suggested.name }) : null,
      ]
        .filter(Boolean)
        .join(' ');
      // A business that stopped before the invoice's day isn't one it can be for.
      const routes: TodoAction[] = ctx.admins
        .filter((a) => administrationActiveOn(a, d.issueDate))
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((a) => ({
          kind: 'route' as const,
          dossierId: d.id,
          administrationId: a.id,
          label: a.name,
          suggested: a.id === suggested?.id,
        }));
      // For none of the businesses: its supplier's next invoices that name none of them are left alone too. Or no
      // invoice at all.
      const aside: TodoAction[] = [
        ...(ctx.privateOn
          ? [
              {
                kind: 'private' as const,
                dossierId: d.id,
                ...(d.version ? { version: d.version } : {}),
                // A bought invoice's supplier is left alone from then on: the menu says so before the press. One whose
                // supplier wasn't read marks nobody, so it says nothing about later mail.
                ...(privateMarksSupplier(d.kind, !!d.counterpartyName?.trim()) ? { laterNote: true } : {}),
              },
            ]
          : []),
        { kind: 'not_invoice', dossierId: d.id },
      ];
      return row(line, [...routes, ...aside]);
    }
    if (q.reason === 'possible_duplicate' && item.duplicateOf) {
      const of = item.duplicateOf;
      // Only what the two share, and *No, keep both* only where the box takes it; else Open, to correct the number.
      const copy = copyQuestion(d, of, ctx);
      return row(t(copy.key, copy.values), [
        { kind: 'duplicate', dossierId: d.id, of: of.id },
        ...(copy.keepBoth ? [{ kind: 'not_duplicate' as const, dossierId: d.id }] : openAction),
      ]);
    }
  }
  if (q) {
    // A purchase whose text names no supplier: who it may be from, in one tap, or the plain question when only that waits.
    if (q.reason === 'check_fields' && item.whoFrom && item.dossier) {
      const who = whoFromRow(item.dossier, item.whoFrom, ctx);
      if (who) return { ...row(who.line, [...who.actions, ...openAction]), title: who.title ?? title };
    }
    // A `paid_by_other` question answered with *For my accountant* / *Decide later* shows the owner's draft on its row.
    const payer = admin(item.bankLine?.administrationId);
    if (q.reason === 'paid_by_other' && p) {
      const d = day(item.bankLine?.bookingDate ?? p.entryDate);
      const originLine = draftOriginSubtitle(p, {
        place: 'todo',
        day: d,
        assistant: ctx.assistant,
        accountName: draftAccountName(item, ctx),
        paymentReference: paymentRef,
        period: ctx.period,
        business: admin(p.administrationId)?.name,
        t,
      });
      const reasons = (p.lookReasons ?? []).map((r) => lookReasonText(r, t, wordFmt));
      const readyNotes =
        notesOn && p.readyNotes?.length ? p.readyNotes.map((n) => readyNoteText(n, t, wordFmt)) : [];
      const bizNote = payer ? t('fin.ans.draftOnQuestion', { business: payer.name }) : null;
      const line = [originLine, bizNote, ...reasons, ...readyNotes].filter(Boolean).join(' · ');
      const canBook = p.problems.length === 0 && p.refuses !== true && item.checksOk !== false;
      const actions: TodoAction[] = [
        ...(canBook ? [{ kind: 'book' as const, proposal: { id: p.id, version: p.version } }] : []),
        { kind: 'reject', proposal: { id: p.id, version: p.version } },
        ...openAction,
      ];
      return row(line, actions);
    }
    // A question that needs its page: its reason's words, and the payment that waits for it.
    let line =
      q.reason === 'paid_by_other' && payer
        ? t('fin.q.paid_by_other.lineFrom', { business: payer.legalName })
        : t(`fin.q.${q.reason}`);
    const paidOn = item.related?.bankLine?.bookingDate;
    if (paidOn && !paymentsHere) line = `${line} · ${t('fin.todo.paymentWaits', { day: day(paidOn) })}`;
    if (q.reason === 'paid_by_other' && ctx.answersOn && item.bankLine?.paidByOtherAnswer) {
      const answerKind = suspenseAnswerFor(payer?.officialFiler ?? 'accountant');
      return row(line, [
        {
          kind: 'suspense_answer',
          bankLineId: item.bankLine.id,
          answer: answerKind,
          expectedDraft: null,
          ...(payer ? { businessName: payer.name } : {}),
        },
        ...openAction,
      ]);
    }
    // A document Finance can't place or read may be no invoice at all: the row puts it aside without opening it.
    const notInvoice: TodoAction[] =
      item.dossier && NOT_INVOICE_REASONS.has(q.reason)
        ? [{ kind: 'not_invoice', dossierId: item.dossier.id }]
        : [];
    return row(line, [...notInvoice, ...openAction]);
  }
  if (item.kind === 'dossier' && item.dossier) {
    // A receipt the owner added is checked by typing it (*Type receipt*): the box refuses *Looks right* for it.
    if (item.group === 'choice')
      return row(t('fin.todo.fieldsLine'), [
        ...(item.dossier.typeFirst ? [] : [{ kind: 'ready' as const, dossierId: item.dossier.id }]),
        ...openAction,
      ]);
    if (item.dossier.status === 'ready' && item.noDraftReason) {
      const suggestedRate = ctx.ratesBeforeStartOn !== false ? (item.suggestedRate ?? null) : null;
      const { line, actions, omitTypeReceipt } = noDraftRow(
        item.noDraftReason,
        item.dossier.id,
        item.administrationId,
        suggestedRate,
        ctx,
        openAction,
      );
      return row(line, actions, !omitTypeReceipt);
    }
    return row(item.dossier.status === 'error' ? t('fin.todo.unread') : t('fin.todo.checkFails'), openAction);
  }
  if (item.kind === 'bank_line' && item.bankLine) {
    const line = item.bankLine;
    const notes = line.notes ?? [];
    const beforeStart = notes.find((n) => n.code === 'before_start');
    if (beforeStart) {
      return row(
        [day(line.bookingDate), bankLineNoteText(beforeStart, line.amount, t)].filter(Boolean).join(' · '),
        [{ kind: 'ignore', bankLineId: line.id }],
      );
    }
    const closedPeriod = notes.find((n) => n.code === 'closed_period');
    if (closedPeriod) {
      return row(
        [day(line.bookingDate), bankLineNoteText(closedPeriod, line.amount, t)].filter(Boolean).join(' · '),
        openAction,
      );
    }
    const alreadyBooked = notes.find((n) => n.code === 'transfer_already_booked');
    const ownTransfer = notes.find((n) => n.code === 'own_account_transfer');
    const otherBiz = notes.find((n) => n.code === 'other_business_account');
    const missingTransit = notes.find((n) => n.code === 'missing_transit_role');
    const extraNotes = notes
      .filter((n) => {
        if (n.code === 'settled_reference' || n.code === 'batch_line') return true;
        if (n.code === 'transfer_already_booked' || n.code === 'other_business_account') return true;
        if (n.code === 'own_account_transfer') return !alreadyBooked;
        if (n.code === 'missing_transit_role') return ctx.formsOn === true;
        return false;
      })
      .map((n) => bankLineNoteText(n, line.amount, t));
    // The invoice it pays wins over the one it probably pays, which may be another of the same amount.
    const invoice = item.related?.dossier;
    const paysAction: TodoAction | null =
      ctx.paysItemOn && line.canPaysItem
        ? { kind: 'pays_item', bankLine: line, relatedDossier: pair ? pair.dossier : (invoice ?? null) }
        : null;
    // Its invoice's draft is ready: the two are booked in one tap.
    if (pairAction && pair?.proposal) {
      return row(
        [
          pairNumber
            ? t('fin.todo.pairDraft', { day: day(line.bookingDate), number: pairNumber })
            : t('fin.todo.pairDraftUnnamed', { day: day(line.bookingDate) }),
          ...extraNotes,
        ].join(' · '),
        [pairAction, ...openAction],
      );
    }
    if (invoice && !(pairAction && pair?.item)) {
      const base = t(ctx.paysItemOn ? 'fin.todo.probablyInvoicePays' : 'fin.todo.probablyInvoice', {
        day: day(line.bookingDate),
        number: invoice.invoiceNumber ?? invoice.counterpartyName ?? '',
      });
      return row([base, ...extraNotes].join(' · '), openAction);
    }
    // A line in another currency than the books' is booked at a rate, which the Bank tab asks for.
    const biz = admin(line.administrationId);
    const foreign = biz?.baseCurrency !== line.currency;
    const canOwnTransfer = Boolean(ctx.formsOn && !foreign && !otherBiz && !missingTransit);
    const ownAction: TodoAction[] = canOwnTransfer
      ? [{ kind: 'own_transfer', bankLineId: line.id, expectedDraft: null }]
      : [];
    const ignoreAction: TodoAction = { kind: 'ignore', bankLineId: line.id };
    // A payment of a booked invoice in full is booked in one tap, before the other answers.
    const pairText = pair?.item
      ? pairNumber
        ? t('fin.todo.pairItem', { day: day(line.bookingDate), number: pairNumber })
        : t('fin.todo.pairItemUnnamed', { day: day(line.bookingDate) })
      : null;
    // What Whombat knows of the payment (a box from the payment rules minor): the card's shop, the party's rule or last
    // answer, the invoice it probably pays.
    const today = ctx.today ?? localDay();
    const known = paymentRowWords(line, item.paymentHint, today, ctx, biz?.name);
    const text =
      pairText || extraNotes.length > 0 || known.length > 0
        ? [pairText ?? day(line.bookingDate), ...extraNotes, ...known].filter(Boolean).join(' · ')
        : t('fin.todo.noMatch', { day: day(line.bookingDate) });
    const bankRow = (words: string, actions: TodoAction[]) =>
      row(words, pairAction && pair?.item ? [pairAction, ...actions] : actions);
    // *Pays an invoice* comes first where the line can pay one; own-account lines never can.
    const paysActions = withReceipt(paysAction);

    // From C1 (minor 40+): quick answers + For my accountant / Decide later replace Make a booking on eligible lines.
    if (ctx.answersOn && line.canAnswer) {
      const suspenseKind = suspenseAnswerFor(biz?.officialFiler ?? 'accountant');
      const suspenseAction: TodoAction = {
        kind: 'suspense_answer',
        bankLineId: line.id,
        answer: suspenseKind,
        expectedDraft: null,
      };
      if (alreadyBooked) {
        return bankRow(text, [ignoreAction, ...ownAction, suspenseAction]);
      }
      if (ownTransfer) {
        return bankRow(text, [...ownAction, ignoreAction, suspenseAction]);
      }
      const suggested = item.paymentHint ? groupSuggestion(item.paymentHint) : null;
      const quickAction: TodoAction = {
        kind: 'quick_answer',
        bankLine: line,
        ...(suggested ? { suggested: suggested.answer } : {}),
      };
      // Paid to a supplier that sends invoices, and two weeks on there is none: add it, say there is none, or leave it
      // to the accountant.
      const invoice = item.paymentHint?.invoice;
      if (invoice && invoiceAsks(invoice, today) && line.amount < 0 && !item.sureAnswer) {
        return bankRow(text, [
          ...(ctx.receiptsOn
            ? [
                {
                  kind: 'add_receipt' as const,
                  bankLine: line,
                  label: t('fin.pr.addInvoice'),
                  invoice: { from: invoice.name },
                },
              ]
            : []),
          {
            kind: 'quick_answer',
            bankLine: line,
            label: t('fin.pr.noInvoice'),
            suggested: { answer: 'no_receipt_kind' },
          },
          { kind: 'suspense_answer', bankLineId: line.id, answer: 'for_accountant', expectedDraft: null },
          ignoreAction,
        ]);
      }
      // The answer its own words make sure of comes first, the menu beside it; a sure answer for the accountant takes
      // the place of the plain one.
      const sure = item.sureAnswer;
      if (sure) {
        const sureAction: TodoAction = { kind: 'sure_answer', bankLineId: line.id, sure };
        const suspense =
          sure.answer === 'for_accountant' || sure.answer === 'decide_later' ? [] : [suspenseAction];
        return bankRow(text, [sureAction, quickAction, ...paysActions, ...suspense, ignoreAction]);
      }
      return bankRow(text, [...paysActions, quickAction, suspenseAction, ignoreAction]);
    }

    const proposeAction: TodoAction[] = foreign ? openAction : [{ kind: 'propose', bankLineId: line.id }];
    if (alreadyBooked) {
      return bankRow(text, [ignoreAction, ...ownAction, ...paysActions, ...proposeAction]);
    }
    if (ownTransfer) {
      return bankRow(text, [...ownAction, ignoreAction, ...paysActions, ...proposeAction]);
    }
    return bankRow(text, [...paysActions, ...proposeAction, ...ownAction, ignoreAction]);
  }
  if (item.difference) {
    const d = item.difference;
    const what = differenceWhat(d, ctx);
    const line = [
      t('fin.todo.diffLine', { what, difference: ctx.money(d.ours - d.theirs, 'EUR') }),
      admin(d.administrationId)?.name,
    ]
      .filter(Boolean)
      .join(' · ');
    return row(line, openAction);
  }
  return row('', openAction);
}

/**
 * What a difference with the accountant is about, as the owner's screens say it, with the side it is on: a VAT return's
 * line by its name on the return (“VAT you can claim back on your VAT return”, with its column when the line has two),
 * an account by its plain name once the chart is read (“VAT to claim back in your books”), so the two rows of one
 * difference don't read as one row twice. Numbers only with *Show account numbers* on; before the chart is read, “A
 * category”.
 */
function differenceWhat(d: NonNullable<FinanceTodoItem['difference']>, ctx: TodoContext): string {
  const { t } = ctx;
  return d.scope === 'vat_rubric'
    ? t('fin.todo.diff.return', { what: differenceName(d, ctx) })
    : t('fin.todo.diff.books', { what: differenceName(d, ctx) });
}

/** A difference's line on the return or account by name, without its side. */
function differenceName(d: NonNullable<FinanceTodoItem['difference']>, ctx: TodoContext): string {
  const { t } = ctx;
  if (d.scope === 'vat_rubric') {
    const rubric = d.key.split('.')[0] ?? d.key;
    const columns = rubricColumns(rubric as VatRubric);
    const name = t(`fin.rub.${rubric}`);
    const column =
      columns.base && columns.vat
        ? t(d.key.endsWith('.base') ? 'fin.rep.col.turnover' : 'fin.rep.col.vat')
        : null;
    const named = column ? `${name} · ${column}` : name;
    return ctx.accountNumbers ? `${rubric} ${named}` : named;
  }
  const chart = ctx.account?.(d.administrationId, d.key);
  if (chart) {
    const account = { code: d.key, name: chart.name };
    return ctx.accountName ? ctx.accountName(account) : chart.name;
  }
  return ctx.accountNumbers ? t('fin.todo.diff.account', { key: d.key }) : t('fin.todo.diff.category');
}

/** What a `ready` dossier without a draft says in To do, and the action that settles it when there is one. */
function noDraftRow(
  reason: FinanceNoDraftReason,
  dossierId: string,
  administrationId: string | null,
  suggestedRate: FinanceSuggestedRate | null,
  ctx: TodoContext,
  openAction: readonly TodoAction[],
): { line: string; actions: TodoAction[]; omitTypeReceipt?: boolean } {
  const { t } = ctx;
  const propose: TodoAction[] = [{ kind: 'propose_dossier', dossierId }, ...openAction];
  switch (reason.code) {
    case 'fx_rate': {
      if (suggestedRate && !reason.rateProblem && suggestedRate.currency === reason.currency) {
        const line =
          suggestedRate.source === 'bank_line'
            ? t('fin.dos.fx.bankTook', { amount: ctx.money(suggestedRate.bankAmount, reason.baseCurrency) })
            : t('fin.todo.noDraft.fxRateSuggest', {
                currency: reason.currency,
                base: reason.baseCurrency,
              });
        return {
          line,
          actions: [
            { kind: 'use_rate', dossierId, suggestedRate, baseCurrency: reason.baseCurrency },
            ...openAction,
          ],
          omitTypeReceipt: true,
        };
      }
      const line =
        reason.rateProblem === 'too_small'
          ? t('fin.todo.noDraft.fxTooSmall')
          : reason.rateProblem === 'too_large'
            ? t('fin.todo.noDraft.fxTooLarge')
            : t(reason.wantsEcb ? 'fin.todo.noDraft.fxEcb' : 'fin.todo.noDraft.fxRate', {
                currency: reason.currency,
                base: reason.baseCurrency,
              });
      return { line, actions: [...openAction] };
    }
    case 'missing_role':
      return {
        line: t('fin.todo.noDraft.missingRole', { role: t(`fin.acc.role.${reason.role}`) }),
        actions: [
          ...(administrationId ? [{ kind: 'settings' as const, administrationId }] : []),
          ...openAction,
        ],
      };
    case 'rejected':
      return { line: t('fin.todo.noDraft.rejected'), actions: propose };
    case 'reversed':
      return { line: t('fin.todo.noDraft.reversed'), actions: propose };
    case 'credit_link':
      return { line: t('fin.todo.noDraft.creditLink'), actions: [...openAction] };
    case 'kind':
      return { line: t('fin.todo.noDraft.kind'), actions: [...openAction] };
    case 'amounts':
      return { line: t('fin.todo.noDraft.amounts'), actions: [...openAction] };
    case 'issue_date':
      return { line: t('fin.todo.noDraft.issueDate'), actions: [...openAction] };
    case 'ai_unconfirmed':
      return { line: t('fin.todo.noDraft.aiUnconfirmed'), actions: [...openAction] };
    case 'drafting':
      return { line: t('fin.todo.noDraft.drafting'), actions: propose };
  }
}
