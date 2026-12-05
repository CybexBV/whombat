/**
 * Finance's To do (Whombat finance.md): everything that waits for the owner in one list, one item per subject, each in
 * the group of the effort it asks. `ready` is a draft one press books; `choice` is answered with a button in its row;
 * `look` needs its page opened. Pure, so the server's `finance.todo` and the web's fixture world place items alike.
 *
 * The input is what the server reads (or a fixture holds): the open questions, the dossiers not settled yet, the
 * drafts with their problems, the bank lines that wait (`new` or `proposed`) and the open differences. The contract's
 * own shapes fit each list (`FinanceQuestion`, a `FinanceDossierSummary` plus `checksOk`, `FinanceProposal`,
 * `FinanceBankLine`, `FinanceDifference`); anything settled in them is left out here, so a caller may pass whole lists.
 *
 * One item per subject: a question about a dossier hides that dossier's own item and its draft; a question about a bank
 * line hides the line and its draft; a dossier or a bank line with a draft is shown as that draft. With
 * `paymentsUnderInvoice`, a bank line that only waits for its invoice, while that invoice waits in To do itself, is
 * counted on the invoice's item (`paymentsHere`) instead of having one of its own; while a supplier's card stands for
 * that invoice, on the card (`underCards`); and a line a booked invoice or receipt points to as its payment, on that
 * item's row. With a filter (`shows`), each only while the filter shows the item or the card's invoice.
 */
import type {
  DossierKind,
  DossierStatus,
  DraftOrigin,
  FinanceBankLine,
  FinanceTodoCounts,
  PeriodKey,
  QuestionReason,
  TodoGroup,
  TodoKind,
} from '../domain/finance.js';
import { type BankLineFacts, type OpenItemFacts, scoreBankMatch } from './booking.js';
import { deadlineTodoKey, overdueInvoiceTodoKey } from './deadlines.js';
import { normalizeIban } from './fields.js';
import { periodRange } from './periods.js';

/** An open question (a `FinanceQuestion` fits; one that isn't open is left out). */
export interface TodoQuestionFacts {
  id: string;
  reason: QuestionReason;
  administrationId: string | null;
  dossierId: string | null;
  bankLineId?: string | null | undefined;
  /**
   * The day of the bank line it is about, for a line not among `bankLines` (another business's, outside the list's
   * scope): a question about a payment is dated by the payment, not by the invoice it names.
   */
  bankLineDate?: string | null | undefined;
  status?: string | undefined;
  createdAt: string;
}

/** A dossier (a `FinanceDossierSummary` with `checksOk` fits; a booked, set-aside or duplicate one is left out). */
export interface TodoDossierFacts {
  id: string;
  administrationId: string | null;
  status: DossierStatus;
  issueDate: string | null;
  createdAt: string;
  /** Whether every check of its fields passes. */
  checksOk: boolean;
  /** Whether Whombat couldn't read its document (the dossier's `problem`). */
  problem?: boolean | undefined;
  setAside?: boolean | undefined;
}

/** A draft booking (a `FinanceProposal` fits; one that isn't a draft is left out). */
export interface TodoDraftFacts {
  id: string;
  administrationId: string;
  dossierId: string | null;
  bankLineId: string | null;
  entryDate: string;
  status?: string | undefined;
  /** What keeps it from being booked; none when one press books it. */
  problems: readonly string[];
  /** Live `look` reasons; any reason places the draft in `look` rather than `ready`. */
  lookReasons?: readonly { code: string }[] | undefined;
  /** Whether approval would refuse the draft now; places the draft in `look`. */
  refuses?: boolean | undefined;
  /** Origin of the draft (e.g. a `for_accountant`/`decide_later` answer on a `paid_by_other` bank line). */
  origin?: DraftOrigin | null | undefined;
}

/** A bank line (a `FinanceBankLine` fits; only `new` and `proposed` ones wait). */
export interface TodoBankLineFacts {
  id: string;
  administrationId: string;
  status: FinanceBankLine['status'];
  proposalId: string | null;
  bookingDate: string;
  notes?: readonly { code: string }[] | undefined;
}

/** A difference with the accountant (a `FinanceDifference` fits; an explained one is left out). */
export interface TodoDifferenceFacts {
  id: string;
  administrationId: string;
  period: PeriodKey;
  status?: string | undefined;
}

/** An unpaid sales invoice past its term (item 11), placed in `look`. */
export interface TodoOverdueInvoiceFacts {
  administrationId: string;
  itemRef: string;
  dossierId: string | null;
  dueDate: string;
}

/** An active tax, KVK or handover deadline reminder (item 13), placed in `look`. */
export interface TodoDeadlineFacts {
  administrationId: string;
  kind: 'vat' | 'handover' | 'ib' | 'vpb' | 'kvk';
  period: PeriodKey;
  dueDate: string;
}

export interface TodoFacts {
  questions: readonly TodoQuestionFacts[];
  dossiers: readonly TodoDossierFacts[];
  drafts: readonly TodoDraftFacts[];
  bankLines: readonly TodoBankLineFacts[];
  differences: readonly TodoDifferenceFacts[];
  /** Unpaid sales invoices past their payment term (omitted below FINANCE_DEADLINES_MINOR). */
  overdueInvoices?: readonly TodoOverdueInvoiceFacts[] | undefined;
  /** Active tax, KVK and handover deadline reminders (omitted below FINANCE_DEADLINES_MINOR). */
  deadlines?: readonly TodoDeadlineFacts[] | undefined;
  /**
   * For a bank line `new` without a draft: the invoice that waits for it (`relatedInvoice`), by the line's id. Such a
   * line needs that invoice opened first, so it needs a look rather than a choice.
   */
  relatedDossierOf?: ReadonlyMap<string, string> | undefined;
  /**
   * `new` bank lines that can't be answered right now (before the business's first day or in a closed month), by line
   * id: placed in `look` rather than `choice`.
   */
  blockedBankLineIds?: ReadonlySet<string> | undefined;
  /**
   * A `new` line whose invoice (`relatedDossierOf`) has an item of its own in the list waits under that item rather
   * than in `look` beside it; it comes back once the invoice is booked or set aside.
   */
  paymentsUnderInvoice?: boolean | undefined;
  /**
   * A filter on the list (To do's VAT period): whether it shows an item. A payment waits under its invoice's item only
   * when the filter shows that item; else it keeps a row of its own, which the filter weighs by the payment's own day.
   */
  shows?: ((item: TodoPlace) => boolean) | undefined;
  /**
   * The booked receipts and purchase invoices whose open item asks how it was paid (kind `item`, in `choice`), each with
   * the bank line it points to as its payment: with `paymentsUnderInvoice`, that line, when it waits for nothing else,
   * waits under the item's row.
   */
  itemAsks?: readonly TodoItemAskFacts[] | undefined;
  /**
   * The documents a supplier's card stands for while it waits for its first choice (they have no row of their own): with
   * `paymentsUnderInvoice`, a payment that only waits for one of them waits under its card.
   */
  cardDossiers?: readonly TodoCardDossierFacts[] | undefined;
}

/** An open item that asks how it was paid, as To do places it. */
export interface TodoItemAskFacts {
  /** `i:<dossier>`. */
  key: string;
  administrationId: string;
  dossierId: string;
  /** The document's day. */
  date: string | null;
  /** The bank line that may be its payment, when one fits it and no other item. */
  paymentLineId?: string | null | undefined;
}

/** A document a supplier's card stands for, by the card's key (`<business>|<supplier>`). */
export interface TodoCardDossierFacts {
  dossierId: string;
  administrationId: string | null;
  /** The document's day, as a filter weighs it. */
  date: string | null;
  card: string;
}

/** Where one item goes and what it is about, by id; the server fills in the objects. */
export interface TodoPlace {
  /** `q:<question>`, `d:<dossier>`, `b:<bank line>`, `p:<proposal>`, `f:<difference>`, `o:<overdue>`, `l:<deadline>`. */
  key: string;
  group: TodoGroup;
  kind: TodoKind;
  administrationId: string | null;
  date: string | null;
  questionId: string | null;
  dossierId: string | null;
  bankLineId: string | null;
  proposalId: string | null;
  differenceId: string | null;
  /** A bank line's invoice that waits for it, when the line's group depends on it. */
  relatedDossierId: string | null;
  /** An invoice's item: how many of its payments wait under it rather than in rows of their own. */
  paymentsHere?: number | undefined;
}

/** The groups in their order in the list. */
export const TODO_GROUPS: readonly TodoGroup[] = ['ready', 'choice', 'look'];

/** Questions answered with a button in the row: which business, and whether it is a copy. */
const CHOICE_REASONS: ReadonlySet<QuestionReason> = new Set(['choose_administration', 'possible_duplicate']);

/** Dossiers that wait for nobody (or are shown as their draft once they have one). */
const SETTLED: ReadonlySet<DossierStatus> = new Set(['booked', 'not_invoice', 'duplicate']);

const day = (iso: string): string => iso.slice(0, 10);

/**
 * Every item that waits, in the list's order (`compareTodo`), and how many documents are still being read (`new`, no
 * problem, nothing asked: not To do yet).
 */
export function placeTodo(facts: TodoFacts): {
  items: TodoPlace[];
  reading: number;
  /** By supplier card: how many payments wait under it. */
  underCards: Map<string, number>;
} {
  const questions = facts.questions.filter((q) => q.status === undefined || q.status === 'open');
  const dossiers = facts.dossiers.filter((d) => !SETTLED.has(d.status) && !d.setAside);
  const drafts = facts.drafts.filter((p) => p.status === undefined || p.status === 'draft');
  const lines = facts.bankLines.filter((l) => l.status === 'new' || l.status === 'proposed');
  const dossierOf = new Map(facts.dossiers.map((d) => [d.id, d]));
  const lineOf = new Map(facts.bankLines.map((l) => [l.id, l]));
  const asked = new Set(questions.flatMap((q) => (q.dossierId ? [q.dossierId] : [])));
  const askedLines = new Set(questions.flatMap((q) => (q.bankLineId ? [q.bankLineId] : [])));
  const drafted = new Set(drafts.flatMap((p) => [p.dossierId, p.bankLineId].filter((id) => id !== null)));
  const none = {
    questionId: null,
    dossierId: null,
    bankLineId: null,
    proposalId: null,
    differenceId: null,
    relatedDossierId: null,
  };
  const items: TodoPlace[] = [];
  let reading = 0;

  const draftByBankLine = new Map(drafts.flatMap((p) => (p.bankLineId ? [[p.bankLineId, p] as const] : [])));

  for (const q of questions) {
    const dossier = q.dossierId ? dossierOf.get(q.dossierId) : undefined;
    const line = q.bankLineId ? lineOf.get(q.bankLineId) : undefined;
    // A question about a payment books on the payment's day, as the line itself does, whatever invoice it names.
    const paymentDay = q.bankLineId ? (line?.bookingDate ?? q.bankLineDate ?? null) : null;
    const candidateDraft =
      q.reason === 'paid_by_other' && q.bankLineId ? (draftByBankLine.get(q.bankLineId) ?? null) : null;
    const paidByOtherDraft =
      candidateDraft &&
      candidateDraft.origin?.kind === 'answer' &&
      (candidateDraft.origin.answer === 'for_accountant' || candidateDraft.origin.answer === 'decide_later')
        ? candidateDraft
        : null;
    const draftNeedsLook =
      paidByOtherDraft !== null &&
      (paidByOtherDraft.problems.length > 0 ||
        Boolean(paidByOtherDraft.refuses) ||
        (paidByOtherDraft.lookReasons !== undefined && paidByOtherDraft.lookReasons.length > 0));
    items.push({
      ...none,
      key: `q:${q.id}`,
      group: paidByOtherDraft
        ? draftNeedsLook
          ? 'look'
          : 'ready'
        : CHOICE_REASONS.has(q.reason)
          ? 'choice'
          : 'look',
      kind: 'question',
      administrationId: q.administrationId,
      date: paidByOtherDraft?.entryDate ?? paymentDay ?? dossier?.issueDate ?? day(q.createdAt),
      questionId: q.id,
      dossierId: q.dossierId,
      bankLineId: q.bankLineId ?? null,
      proposalId: paidByOtherDraft?.id ?? null,
    });
  }

  for (const d of dossiers) {
    if (asked.has(d.id)) continue;
    // A dossier with a draft is that draft's item.
    if ((d.status === 'proposed' || d.status === 'ready') && drafted.has(d.id)) continue;
    if (d.status === 'new' && !d.problem) {
      reading += 1;
      continue;
    }
    const fieldsLookRight = d.status === 'needs_review' && d.checksOk && !d.problem;
    items.push({
      ...none,
      key: `d:${d.id}`,
      group: fieldsLookRight ? 'choice' : 'look',
      kind: 'dossier',
      administrationId: d.administrationId,
      date: d.issueDate ?? day(d.createdAt),
      dossierId: d.id,
    });
  }

  for (const p of drafts) {
    if ((p.dossierId && asked.has(p.dossierId)) || (p.bankLineId && askedLines.has(p.bankLineId))) continue;
    const dossier = p.dossierId ? dossierOf.get(p.dossierId) : undefined;
    const checked = !dossier || (dossier.checksOk && !dossier.problem);
    const needsLook = Boolean(p.refuses) || (p.lookReasons !== undefined && p.lookReasons.length > 0);
    items.push({
      ...none,
      key: `p:${p.id}`,
      group: p.problems.length === 0 && checked && !needsLook ? 'ready' : 'look',
      kind: 'draft',
      administrationId: p.administrationId,
      date: p.entryDate,
      dossierId: p.dossierId,
      bankLineId: p.bankLineId,
      proposalId: p.id,
    });
  }

  // Each document's own item, so a payment that only waits for it can wait under it.
  const itemOfDossier = new Map(items.flatMap((i) => (i.dossierId ? [[i.dossierId, i] as const] : [])));
  // A booked invoice or receipt asking how it was paid, and the line it points to as its payment.
  const askOfLine = new Map<string, TodoPlace>();
  for (const a of facts.itemAsks ?? []) {
    const place: TodoPlace = {
      ...none,
      key: a.key,
      group: 'choice',
      kind: 'item',
      administrationId: a.administrationId,
      date: a.date,
      dossierId: a.dossierId,
    };
    items.push(place);
    if (a.paymentLineId) askOfLine.set(a.paymentLineId, place);
  }
  // The documents behind a supplier's card, as a filter weighs them where they have no row.
  const cardOf = new Map(
    (facts.cardDossiers ?? []).map((c) => {
      const place: TodoPlace = {
        ...none,
        key: `d:${c.dossierId}`,
        group: 'look',
        kind: 'dossier',
        administrationId: c.administrationId,
        date: c.date,
        dossierId: c.dossierId,
      };
      return [c.dossierId, { card: c.card, place }] as const;
    }),
  );
  const underCards = new Map<string, number>();
  for (const l of lines) {
    if (askedLines.has(l.id) || drafted.has(l.id)) continue;
    const blocked =
      l.status === 'new' &&
      !l.proposalId &&
      Boolean(
        facts.blockedBankLineIds?.has(l.id) ||
          l.notes?.some((n) => n.code === 'before_start' || n.code === 'closed_period'),
      );
    // A line waiting on a draft that isn't there any more, or before the first day / in a closed month, waits in look.
    const related =
      l.status === 'new' && !l.proposalId && !blocked ? (facts.relatedDossierOf?.get(l.id) ?? null) : null;
    const invoiceItem = related && facts.paymentsUnderInvoice ? itemOfDossier.get(related) : undefined;
    if (invoiceItem && (!facts.shows || facts.shows(invoiceItem))) {
      invoiceItem.paymentsHere = (invoiceItem.paymentsHere ?? 0) + 1;
      continue;
    }
    const card = related && facts.paymentsUnderInvoice ? cardOf.get(related) : undefined;
    if (card && (!facts.shows || facts.shows(card.place))) {
      underCards.set(card.card, (underCards.get(card.card) ?? 0) + 1);
      continue;
    }
    // A payment nothing else claims, which a booked invoice or receipt points to: it waits under that item's row.
    const ask =
      facts.paymentsUnderInvoice && l.status === 'new' && !l.proposalId && !blocked && !related
        ? askOfLine.get(l.id)
        : undefined;
    if (ask && (!facts.shows || facts.shows(ask))) {
      ask.paymentsHere = (ask.paymentsHere ?? 0) + 1;
      continue;
    }
    items.push({
      ...none,
      key: `b:${l.id}`,
      group: l.status === 'new' && !l.proposalId && !related && !blocked ? 'choice' : 'look',
      kind: 'bank_line',
      administrationId: l.administrationId,
      date: l.bookingDate,
      bankLineId: l.id,
      relatedDossierId: related,
    });
  }

  for (const f of facts.differences) {
    if (f.status !== undefined && f.status !== 'open') continue;
    items.push({
      ...none,
      key: `f:${f.id}`,
      group: 'look',
      kind: 'difference',
      administrationId: f.administrationId,
      date: periodRange(f.period).to,
      differenceId: f.id,
    });
  }

  for (const inv of facts.overdueInvoices ?? []) {
    items.push({
      ...none,
      key: overdueInvoiceTodoKey(inv.administrationId, inv.itemRef, inv.dossierId),
      group: 'look',
      kind: 'overdue_invoice',
      administrationId: inv.administrationId,
      date: inv.dueDate,
    });
  }

  for (const dl of facts.deadlines ?? []) {
    items.push({
      ...none,
      key: deadlineTodoKey(dl.administrationId, dl.kind, dl.period),
      group: 'look',
      kind: 'deadline',
      administrationId: dl.administrationId,
      date: dl.dueDate,
    });
  }

  return { items: items.sort(compareTodo), reading, underCards };
}

/** The list's order: `ready`, `choice`, `look`; in a group the oldest day first (none last), then by key. */
export function compareTodo(a: Pick<TodoPlace, 'group' | 'date' | 'key'>, b: typeof a): number {
  return (
    TODO_GROUPS.indexOf(a.group) - TODO_GROUPS.indexOf(b.group) ||
    order(a.date ?? '~', b.date ?? '~') ||
    order(a.key, b.key)
  );
}

const order = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** How many items each group holds, and the documents still being read. */
export function todoCounts(items: readonly Pick<TodoPlace, 'group'>[], reading: number): FinanceTodoCounts {
  const counts: FinanceTodoCounts = { ready: 0, choice: 0, look: 0, reading };
  for (const item of items) counts[item.group] += 1;
  return counts;
}

/** An item's place in the list, as a page's cursor: `<group>|<day>|<key>`. */
export function todoCursor(item: Pick<TodoPlace, 'group' | 'date' | 'key'>): string {
  return `${item.group}|${item.date ?? '~'}|${item.key}`;
}

/** One page of the list after `cursor` (a cursor it never gave reads from the start of what follows it). */
export function todoPage<T extends Pick<TodoPlace, 'group' | 'date' | 'key'>>(
  items: readonly T[],
  cursor: string | null | undefined,
  limit: number,
): { items: T[]; nextCursor: string | null } {
  const after = cursor ? readCursor(cursor) : null;
  const rest = after ? items.filter((i) => compareTodo(i, after) > 0) : [...items];
  const page = rest.slice(0, limit);
  const last = page.at(-1);
  return { items: page, nextCursor: rest.length > limit && last ? todoCursor(last) : null };
}

function readCursor(cursor: string): Pick<TodoPlace, 'group' | 'date' | 'key'> | null {
  const [group, date, ...key] = cursor.split('|');
  if (!group || !TODO_GROUPS.includes(group as TodoGroup) || !date || key.length === 0) return null;
  return { group: group as TodoGroup, date: date === '~' ? null : date, key: key.join('|') };
}

/* The other half: which invoice a payment is for ------------------------------------------------------------------ */

/** An invoice that isn't booked yet (a `FinanceDossierSummary` fits), with what a payment of it may name. */
export interface TodoInvoiceFacts {
  id: string;
  administrationId: string | null;
  kind: DossierKind;
  status: DossierStatus;
  /** What it comes to, in `currency`: a credit note's as a positive amount. */
  totalGross: number | null;
  currency: string | null;
  invoiceNumber: string | null;
  counterpartyName: string | null;
  counterpartyIbans?: readonly string[] | undefined;
  paymentReference?: string | null | undefined;
  setAside?: boolean | undefined;
}

/** A bank line as a payment of an invoice is told from it (a `FinanceBankLine` fits). */
export type TodoPaymentFacts = Pick<
  BankLineFacts,
  'amount' | 'currency' | 'counterpartyName' | 'counterpartyIban' | 'description' | 'endToEndId'
> & { id: string; administrationId: string; bankAccountId?: string | undefined };

/**
 * The business's own bank accounts' IBANs: either a set of IBANs (any match excludes the line as an own-account
 * transfer), or a map from bank account id to IBAN (only another account's IBAN matches when `bankAccountId` is set).
 */
export type OwnAccountIbans = ReadonlySet<string> | ReadonlyMap<string, string>;

function isIbanMap(value: OwnAccountIbans): value is ReadonlyMap<string, string> {
  return 'get' in value && typeof value.get === 'function';
}

function namesOwnAccount(line: TodoPaymentFacts, ownIbans?: OwnAccountIbans): boolean {
  if (!ownIbans) return false;
  const lineIban = normalizeIban(line.counterpartyIban);
  if (!lineIban) return false;
  if (isIbanMap(ownIbans)) {
    for (const [accountId, iban] of ownIbans) {
      if (line.bankAccountId && accountId === line.bankAccountId) continue;
      if (normalizeIban(iban) === lineIban) return true;
    }
    return false;
  }
  for (const iban of ownIbans) {
    if (normalizeIban(iban) === lineIban) return true;
  }
  return false;
}

/** Which side an invoice's money is on, and which way it goes: a credit note's comes back. */
const SIDE: Partial<Record<DossierKind, { side: OpenItemFacts['side']; sign: 1 | -1 }>> = {
  sales_invoice: { side: 'receivable', sign: 1 },
  sales_credit_note: { side: 'receivable', sign: -1 },
  purchase_invoice: { side: 'payable', sign: 1 },
  purchase_credit_note: { side: 'payable', sign: -1 },
  receipt: { side: 'payable', sign: 1 },
};

/**
 * Whether a bank line pays an invoice that waits: the same business, an invoice that isn't booked, set aside or a copy,
 * not a line naming another of the business's own bank accounts, exactly its total moving the right way in its
 * currency, and the line naming it (its number, its payment reference) or its party (the IBAN, the name), as matching
 * weighs them (core's `scoreBankMatch`).
 */
export function paysInvoice(
  line: TodoPaymentFacts,
  invoice: TodoInvoiceFacts,
  ownIbans?: OwnAccountIbans,
): boolean {
  return payment(line, invoice, ownIbans) !== null;
}

/**
 * How a bank line pays an invoice, as `paysInvoice` weighs it: null when it doesn't, else whether the line names this
 * invoice's own number or payment reference (`byNumber`), which sets it apart from the supplier's other bills.
 */
function payment(
  line: TodoPaymentFacts,
  invoice: TodoInvoiceFacts,
  ownIbans?: OwnAccountIbans,
): { byNumber: boolean } | null {
  if (namesOwnAccount(line, ownIbans)) return null;
  const side = SIDE[invoice.kind];
  if (!side || invoice.totalGross === null || invoice.totalGross === 0 || !invoice.currency) return null;
  if (invoice.administrationId !== line.administrationId || invoice.setAside) return null;
  if (invoice.status === 'booked' || invoice.status === 'duplicate' || invoice.status === 'not_invoice')
    return null;
  const match = scoreBankMatch(
    { ...line, id: line.id, bookingDate: '1970-01-01' },
    {
      itemRef: invoice.id,
      side: side.side,
      counterpartyId: null,
      counterpartyName: invoice.counterpartyName,
      invoiceNumber: invoice.invoiceNumber,
      open: side.sign * Math.abs(invoice.totalGross),
      currency: invoice.currency,
      paymentReference: invoice.paymentReference ?? null,
      counterpartyIbans: invoice.counterpartyIbans ?? [],
    },
  );
  const has = (s: (typeof match.signals)[number]) => match.signals.includes(s);
  if (!has('amount_exact')) return null;
  const byNumber = has('invoice_number') || has('payment_reference');
  return byNumber || has('iban') || has('name') ? { byNumber } : null;
}

/**
 * The one of several fits that the line's own number or reference names. A supplier's same-amount bills (one every
 * month) all fit a payment by its name and amount; the bill number in the payment's text says which one it pays.
 */
function theOneByNumber<T>(fits: readonly { item: T; byNumber: boolean }[]): T | null {
  if (fits.length === 1) return fits[0]?.item ?? null;
  const named = fits.filter((f) => f.byNumber);
  return named.length === 1 ? (named[0]?.item ?? null) : null;
}

/**
 * The one invoice a bank line pays (`paysInvoice`), or null when none fits or several fit and its number doesn't
 * name exactly one of them.
 */
export function relatedInvoice(
  line: TodoPaymentFacts,
  invoices: readonly TodoInvoiceFacts[],
  ownIbans?: OwnAccountIbans,
): string | null {
  if (namesOwnAccount(line, ownIbans)) return null;
  const fits = invoices.flatMap((i) => {
    const how = payment(line, i, ownIbans);
    return how ? [{ item: i.id, byNumber: how.byNumber }] : [];
  });
  return theOneByNumber(fits);
}

/**
 * The one bank line that pays an invoice (`paysInvoice`), or null when none fits or several fit and not exactly one
 * of them names its number.
 */
export function relatedPayment(
  invoice: TodoInvoiceFacts,
  lines: readonly TodoPaymentFacts[],
  ownIbans?: OwnAccountIbans,
): string | null {
  const fits = lines.flatMap((l) => {
    const how = payment(l, invoice, ownIbans);
    return how ? [{ item: l.id, byNumber: how.byNumber }] : [];
  });
  return theOneByNumber(fits);
}
