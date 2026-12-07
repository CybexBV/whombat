/**
 * Finance's questions on the phone, one at a time (Whombat docs/decisions/finance.md, “Finance on the phone”): To do's
 * items and cards as one card each, with big buttons for the answers that need no form, in To do's own walk order
 * (`financeQuestionOrder.ts`). Each answer is one of the box's own commands, the same the web's To do sends; a
 * question that needs a form says so and opens the web. Pure: no React Native imports, unit-tested.
 *
 * What the phone answers in place:
 * - a ready suggestion: *Book* (with its payment when the two fit only each other), and *Book all*;
 * - “Which business?” for a document, and for a group of documents: the businesses and *Private* (for one document
 *   only when To do says the version the card shows);
 * - a supplier's card: its suggestion (*Use …*) or one of the plain choices; a guessed *Private* is no suggestion;
 * - a receipt or invoice the bank shows no payment of: how it was paid (the business card first on a newer box);
 * - a business's receipts that ask how they were paid, all at once: *Business card*, *My own money* or *Cash*;
 * - a supplier's invoices the bank's statements show no payment of, all at once: an invoice's own answers;
 * - a party's waiting payments, all at once: the party's last answer in one press, when it needs nothing more;
 * - a payment: the answer its own words make sure of, the invoice it pays, the party's last answer, and the quick
 *   answers that need nothing more;
 * - after an answer, the box's offer to answer the others the same way.
 */
import {
  answerName,
  cardShopName,
  groupMonths,
  groupName,
  groupOneTap,
  groupSuggestion,
  invoiceAsks,
  oneTapBody,
  type PaymentSuggestion,
  suggestedFirst,
} from '@whombat/client/finance/payments';
import {
  groupEntryKey,
  invoiceGroupAnswers,
  invoiceGroupEntryKey,
  invoiceGroupFacts,
  invoiceGroupItems,
  itemAnswerChoices,
  paymentGroupEntryKey,
  type ReviewEntry,
  receiptGroupEntryKey,
  receiptGroupItems,
  supplierAdvice,
  supplierEntryKey,
  waitsForLater,
} from '@whombat/client/finance/review';
import type {
  FinanceBankAnswerGroupDone,
  FinanceBankAnswers,
  FinanceBankLine,
  FinanceBusinessGroup,
  FinanceInvoiceGroup,
  FinanceItemAnswersDone,
  FinancePaymentGroup,
  FinancePaymentHint,
  FinanceReceiptGroup,
  FinanceSameSupplier,
  FinanceSameSupplierDone,
  FinanceSameWay,
  FinanceSameWayAnswer,
  FinanceSupplierCard,
  FinanceSureAnswer,
  FinanceTodoItem,
  FinanceTodoVatLine,
  ItemAnswerMany,
  OfficialFiler,
  SupplierChoiceKey,
} from '@whombat/core';
import type {
  FinanceAnswerGroupBody,
  FinanceBankAnswerBody,
  FinanceBankAnswerGroupBody,
  FinanceItemAnswerBody,
  FinanceItemAnswersBody,
  FinanceSameSupplierBody,
  FinanceSameWayBody,
  FinanceSupplierChoiceBody,
} from '@whombat/core/contracts';
import { readCardShop } from '@whombat/core/finance';
import { mobileTranslator } from '../i18n/translate';
import {
  financeDate,
  financeDay,
  financeMoney,
  financeMonth,
  financeMonthShort,
  financePeriod,
} from './financeFormat';
import type { PhoneBusiness } from './financePhone';
import { tradesOn } from './financePhone';
import { orderFinanceQuestions } from './financeQuestionOrder';

/** One answer: the command it sends, or the web page that asks the rest. */
export type PhoneAnswer =
  | { kind: 'book'; proposal: { id: string; version: number } }
  | {
      kind: 'book_pair';
      bankLineId: string;
      proposal: { id: string; expectedVersion: number } | null;
      item: { itemRef: string; side: 'receivable' | 'payable'; open: number } | null;
    }
  /** Every ready suggestion on the screen, each with the payments that wait for it. */
  | { kind: 'book_all' }
  | { kind: 'route'; dossierId: string; administrationId: string }
  /** At the version the card showed: a document that changed since refuses it, so later mail isn't left alone by it. */
  | { kind: 'private'; dossierId: string; expectedVersion: number }
  | { kind: 'not_invoice'; dossierId: string }
  | { kind: 'group'; body: FinanceAnswerGroupBody }
  | { kind: 'supplier'; counterpartyId: string; body: FinanceSupplierChoiceBody }
  | { kind: 'item'; body: FinanceItemAnswerBody }
  /** A business's receipts all paid the same way (`finance.itemAnswers`). */
  | { kind: 'items'; body: FinanceItemAnswersBody }
  /** A supplier's invoices all paid the same way (`finance.itemAnswers`); `names` says each, for one that changed. */
  | { kind: 'invoices'; body: FinanceItemAnswersBody; names: Readonly<Record<string, string>> }
  | { kind: 'bank'; bankLineId: string; body: FinanceBankAnswerBody }
  /** One answer for a party's waiting payments (`finance.bankAnswerGroup`); `name` is the party, for the notice. */
  | { kind: 'bank_group'; bankLineId: string; body: FinanceBankAnswerGroupBody; name: string | null }
  | { kind: 'same_way'; bankLineId: string; body: FinanceSameWayBody }
  | { kind: 'same_supplier'; dossierId: string; body: FinanceSameSupplierBody }
  /** *No* to an offer: nothing is sent or remembered. */
  | { kind: 'no' }
  | { kind: 'web'; path: string };

export interface AnswerButton {
  id: string;
  label: string;
  answer: PhoneAnswer;
  /** The card's likeliest answer: drawn as the main button. */
  main: boolean;
  /** A short line under the buttons about where this one comes from (“What you chose in your other business”). */
  hint?: string | undefined;
  /**
   * What a screen reader says with the button: the note under the buttons about what else the press does (*Private*'s
   * later mail), which it would otherwise reach only after the button.
   */
  spokenHint?: string | undefined;
  /** Shown but not pressable: one of the receipts can't take it yet (a note under the buttons says why). */
  disabled?: boolean | undefined;
}

export type QuestionKind =
  | 'ready'
  | 'which_business'
  | 'business_group'
  | 'supplier'
  | 'how_paid'
  | 'receipt_group'
  | 'invoice_group'
  | 'payment_group'
  | 'payment'
  | 'same_way'
  | 'same_supplier'
  | 'web';

/** One thing a card lists: a receipt by its shop and day, a payment by its day and what the bank says of it. */
export interface ListedRow {
  key: string;
  name: string;
  /** A quieter word after the name: a receipt's day, a payment's card moment or the bank's words. */
  note: string | null;
  amount: string;
}

export interface QuestionCard {
  /** To do's own key for it, the web's walk's too (a row's key, `supplier:…`, `business_group:…`, `receipt_group:…`). */
  key: string;
  kind: QuestionKind;
  /** Where it stands in To do's walk: its kind there, how many rows one answer settles, its day, section and business. */
  review: Omit<ReviewEntry, 'key'>;
  /** The small mono line above the title: what it is (“PAYMENT”, “WHICH BUSINESS?”). */
  kicker: string;
  title: string;
  amount: string | null;
  /** Short facts under the title: the day, the business, what Whombat sees. */
  facts: string[];
  /** The one question, in plain words. */
  question: string;
  answers: AnswerButton[];
  /** More plain answers, behind *Something else* (a supplier's other choices). */
  more: AnswerButton[];
  /**
   * The first few receipts a receipts' card stands for, or the newest payments of a party's group, and how many more it
   * answers with them (“and 1 more”), which opens `listAll`: every row its one answer changes, so the owner can see
   * them all before pressing it.
   */
  list?: ListedRow[] | undefined;
  listMore?: string | undefined;
  listAll?: ListedRow[] | undefined;
  /** Short lines under the buttons: what an answer does, why one can't be pressed. */
  notes?: string[] | undefined;
  /** Where the web takes everything the phone doesn't ask. */
  web: string;
  /** The words of the way to the web, where a card has its own (“Some paid another way? Open on the web”). */
  webLabel?: string | undefined;
  /** Whether the phone answers it in place; false: it says so and offers the web. */
  native: boolean;
  /** A payment whose quick answers the box lists (`finance.bankAnswers`), read once the card shows. */
  bankLineId?: string | undefined;
  /**
   * “Also for new payments from {party}” beside a group's one-press answer: off until the owner ticks it, and then that
   * answer is kept as their rule (`remember`). Only beside an answer that can be one.
   */
  remember?: { label: string; line: string } | undefined;
  /** A payment's party's last answer (or its rule's), which goes first of the box's answers once they are read. */
  suggested?: string | undefined;
  /**
   * That answer goes first but looks like the rest (`suggestionKnown`): the rule held this payment back, it was *Decide
   * later*, or the payment's invoice now asks.
   */
  suggestedPlain?: true | undefined;
}

/** What the cards are made from: To do's first pages and the businesses. */
export interface QuestionInput {
  items: readonly FinanceTodoItem[];
  supplierCards?: readonly FinanceSupplierCard[] | undefined;
  businessGroups?: readonly FinanceBusinessGroup[] | undefined;
  /** A business's receipts that ask how they were paid, one card each (a box from the document-guesses minor). */
  receiptGroups?: readonly FinanceReceiptGroup[] | undefined;
  /** A supplier's invoices that ask how they were paid, one card each (a box from the invoice-groups minor). */
  invoiceGroups?: readonly FinanceInvoiceGroup[] | undefined;
  /**
   * A party's waiting payments, one card each (a box from the payment-rules minor, as `paymentGroupsShown` reads them:
   * never beside a filter). The box leaves their payments out of the rows.
   */
  paymentGroups?: readonly FinancePaymentGroup[] | undefined;
  /** Each business's next VAT return, which the walk puts the rows of its period before the rest for. */
  vatLines?: readonly Pick<FinanceTodoVatLine, 'administrationId' | 'period' | 'due'>[] | undefined;
  /** The box knows *Business card* and receipts' cards (`financeCardOn`). */
  cardOn?: boolean | undefined;
  /** The box asks a supplier's invoices together (`financeInvoiceGroupsOn`). */
  invoiceGroupsOn?: boolean | undefined;
  businesses: readonly (PhoneBusiness & { officialFiler?: OfficialFiler | undefined })[];
  /** Today on the box's calendar (`YYYY-MM-DD`). */
  today: string;
  locale?: string | null;
}

const enc = encodeURIComponent;

/** Where the web asks an item's question: its document's page, the business's payments, else To do. */
export function itemWebPath(item: FinanceTodoItem): string {
  const dossierId = item.dossier?.id ?? item.itemAsk?.dossierId ?? item.overdueInvoice?.dossierId ?? null;
  if (dossierId) return `/finance/documents/${enc(dossierId)}`;
  const admin = item.administrationId ?? item.bankLine?.administrationId ?? null;
  if (item.bankLine && admin) return `/finance/bank?admin=${enc(admin)}`;
  return admin ? `/finance/todo?admin=${enc(admin)}` : '/finance/todo';
}

/** Who a payment was to or from: the bank's name for them, else the start of its own words. */
function party(line: Pick<FinanceBankLine, 'counterpartyName' | 'description'>, unknown: string): string {
  const name = line.counterpartyName?.trim();
  if (name) return name;
  const words = line.description?.trim();
  return words ? words.slice(0, 60) : unknown;
}

/** The answer for the accountant that fits who files: “for my accountant” when an accountant does, else “later”. */
export function suspenseAnswer(filer: OfficialFiler | undefined): 'for_accountant' | 'decide_later' {
  return (filer ?? 'accountant') === 'accountant' ? 'for_accountant' : 'decide_later';
}

/** What `finance.bankAnswer` takes for a sure answer, on a payment with no suggestion yet. */
export function sureAnswerBody(sure: FinanceSureAnswer): FinanceBankAnswerBody {
  switch (sure.answer) {
    case 'vat':
      return { answer: 'vat', vatPeriod: sure.vatPeriod, expectedDraft: null };
    case 'payroll':
      return { answer: 'payroll', part: sure.part, period: sure.period, expectedDraft: null };
    case 'vpb':
      return { answer: 'vpb', fiscalYear: sure.fiscalYear, expectedDraft: null };
    default:
      return { answer: sure.answer, expectedDraft: null };
  }
}

/** A sure answer's button: the tax or part and its period (`VAT · Q2 2026`). */
export function sureAnswerLabel(sure: FinanceSureAnswer, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  // Short, as on the web's button: `Q2 2026`, `Oct 2026`, `Period 3 2026`.
  const period = (key: string) => {
    if (/^\d{4}-\d{2}$/.test(key)) return financeMonth(key, locale);
    const weeks = /^(\d{4})-P(\d{2})$/.exec(key);
    return weeks
      ? t('finance.sure.fourWeeks', { n: Number(weeks[2]), year: weeks[1] as string })
      : financePeriod(key, locale);
  };
  switch (sure.answer) {
    case 'vat':
      return t(sure.refund ? 'finance.sure.vatRefund' : 'finance.sure.vat', {
        period: period(sure.vatPeriod),
      });
    case 'payroll':
      return t(`finance.sure.${sure.part}`, { period: period(sure.period) });
    case 'vpb':
      return t('finance.sure.vpb', { period: sure.fiscalYear.from.slice(0, 4) });
    case 'for_accountant':
    case 'decide_later':
      return t(`finance.sure.dividend.${sure.answer}`, { period: period(sure.period) });
  }
}

/** The answers that need nothing more than a press, of those `finance.bankAnswers` lists. */
const PLAIN_BANK_ANSWERS = new Set([
  'own_transfer',
  'money_to_you',
  'money_from_you',
  'current_account',
  'for_accountant',
  'decide_later',
]);

/**
 * A payment's quick answers as the box lists them for it, in its order, keeping only those that need nothing more than
 * a press: own transfers, money between the owner and the business, for the accountant, later; and VAT when the line
 * matches that period's return. The others (a period to pick, an account, payroll) are asked on the web.
 */
export function quickAnswerButtons(
  answers: Pick<FinanceBankAnswers, 'bankLineId' | 'administrationName' | 'currentDraft' | 'choices'>,
  locale?: string | null,
): AnswerButton[] {
  const { t } = mobileTranslator(locale);
  const expectedDraft = answers.currentDraft;
  return answers.choices.flatMap((choice): AnswerButton[] => {
    if (!choice.available) return [];
    if (choice.answer === 'vat') {
      if (!choice.matched5g) return [];
      return [
        {
          id: 'bank:vat',
          label: t('finance.sure.vat', { period: financePeriod(choice.defaultPeriod, locale) }),
          answer: {
            kind: 'bank',
            bankLineId: answers.bankLineId,
            body: { answer: 'vat', vatPeriod: choice.defaultPeriod, expectedDraft },
          },
          main: false,
        },
      ];
    }
    if (!PLAIN_BANK_ANSWERS.has(choice.answer)) return [];
    const answer = choice.answer as
      | 'own_transfer'
      | 'money_to_you'
      | 'money_from_you'
      | 'current_account'
      | 'for_accountant'
      | 'decide_later';
    return [
      {
        id: `bank:${answer}`,
        label: t(`finance.ans.${answer}`, { business: answers.administrationName }),
        answer: { kind: 'bank', bankLineId: answers.bankLineId, body: { answer, expectedDraft } },
        main: false,
      },
    ];
  });
}

/** Whether the box's list offers an answer for this payment: listed and available, a cost answer on one of its accounts. */
function answerOffered(choices: FinanceBankAnswers['choices'], body: FinanceBankAnswerBody): boolean {
  const choice = choices.find((c) => c.answer === body.answer);
  if (!choice?.available) return false;
  if ('accountCode' in body && 'accounts' in choice)
    return choice.accounts.some((a) => a.code === body.accountCode);
  return true;
}

/**
 * Whether the party's answer (its rule's, else its last) is advice the phone may draw as the main button: not when the
 * rule held this payment back (anything but its coming before the rule), not *Decide later*, and not once the payment's
 * invoice asks, where the web leads with *Add the invoice* because a cost without it gives up the VAT.
 */
function suggestionKnown(hint: FinancePaymentHint, suggestion: PaymentSuggestion, today: string): boolean {
  if (hint.rule && hint.rule.waits !== 'earlier') return false;
  if (suggestion.answer.answer === 'decide_later') return false;
  return !(hint.invoice && invoiceAsks(hint.invoice, today));
}

/**
 * A payment's answers with the first drawn as the main button only when Whombat knows it: the sure answer, the invoice
 * the payment pays, or the party's rule or last answer (`suggested`, also as the box lists it) when `suggestionKnown`
 * says it is advice. Otherwise every answer looks the same, as the web's menu has them: a quick answer the box happens
 * to list first is not advice.
 */
function knownFirst(answers: readonly AnswerButton[], suggested: string | undefined): AnswerButton[] {
  const known = (a: AnswerButton) =>
    a.id === 'sure' ||
    a.id === 'pair' ||
    (!!suggested && (a.id === 'last' || (a.answer.kind === 'bank' && a.answer.body.answer === suggested)));
  return answers.map((a, i) => ({ ...a, main: i === 0 && known(a) }));
}

/**
 * A payment's card with the box's own quick answers: the sure answer and the invoice it pays stay first, then the box's
 * list in its order in place of the answers the phone assumed while it was being read.
 */
export function withQuickAnswers(
  card: QuestionCard,
  answers: Pick<FinanceBankAnswers, 'bankLineId' | 'administrationName' | 'currentDraft' | 'choices'>,
  locale?: string | null,
): QuestionCard {
  if (card.kind !== 'payment' || card.bankLineId !== answers.bankLineId) return card;
  const first = card.answers.filter((a) => a.id === 'sure' || a.id === 'pair');
  const sure = first.find((a) => a.id === 'sure')?.answer;
  const sureKind = sure?.kind === 'bank' ? sure.body.answer : null;
  // The party's last answer stays next while the box still offers it for this payment, against its draft as read.
  const lastShown = card.answers.find((a) => a.id === 'last');
  const last =
    lastShown?.answer.kind === 'bank' && answerOffered(answers.choices, lastShown.answer.body)
      ? {
          ...lastShown,
          answer: {
            ...lastShown.answer,
            body: { ...lastShown.answer.body, expectedDraft: answers.currentDraft },
          },
        }
      : null;
  const lastKind = last?.answer.body.answer ?? null;
  const quick = quickAnswerButtons(answers, locale).filter(
    (a) =>
      a.answer.kind !== 'bank' || (a.answer.body.answer !== sureKind && a.answer.body.answer !== lastKind),
  );
  // An answer the phone gives only as the box lists it (VAT of the matching return) still comes first when it was the
  // party's last.
  const keyed = quick.map((button) => ({
    answer: button.answer.kind === 'bank' ? button.answer.body.answer : '',
    button,
  }));
  const ordered = suggestedFirst(keyed, card.suggested ? { answer: card.suggested } : null).map(
    (k) => k.button,
  );
  return {
    ...card,
    answers: knownFirst(
      [...first, ...(last ? [last] : []), ...ordered],
      card.suggestedPlain ? undefined : card.suggested,
    ),
  };
}

/** The businesses a document dated `day` can be for, the likeliest first. */
function businessesFor(
  businesses: QuestionInput['businesses'],
  day: string | null,
  today: string,
  first: readonly (string | null | undefined)[],
): QuestionInput['businesses'][number][] {
  const on = day ?? today;
  const rank = (id: string) => {
    const at = first.indexOf(id);
    return at < 0 ? first.length : at;
  };
  return businesses
    .filter((b) => tradesOn(b, on))
    .sort((a, b) => rank(a.id) - rank(b.id) || a.name.localeCompare(b.name));
}

/**
 * A supplier choice's name. The one left to sort out is named as a payment's is in that business: *Decide later* where
 * no accountant keeps the books, as the web says it.
 */
function supplierChoiceName(
  choice: SupplierChoiceKey,
  filer: OfficialFiler | undefined,
  t: ReturnType<typeof mobileTranslator>['t'],
): string {
  return choice === 'for_accountant' && suspenseAnswer(filer) === 'decide_later'
    ? t('finance.ans.decide_later')
    : t(`finance.supplier.c.${choice}`);
}

/** The plain supplier choices a card offers as buttons (*Something else…* picks from the chart: the web does). */
function supplierButtons(
  card: FinanceSupplierCard,
  filer: OfficialFiler | undefined,
  locale?: string | null,
): AnswerButton[] {
  const { t } = mobileTranslator(locale);
  return card.options
    .filter((o) => o.choice !== 'other')
    .map((o) => ({
      id: `supplier:${o.choice}`,
      label: supplierChoiceName(o.choice, filer, t),
      answer: {
        kind: 'supplier' as const,
        counterpartyId: card.counterpartyId,
        body: {
          administrationId: card.administrationId,
          choice: o.choice,
          expected: null,
          // *Private* takes out only the invoices the card listed as shown, never one that came or changed after.
          ...(o.choice === 'private' && card.dossiers ? { dossiers: card.dossiers } : {}),
        },
      },
      main: false,
    }));
}

function supplierCard(
  card: FinanceSupplierCard,
  input: QuestionInput,
  several: boolean,
): QuestionCard | null {
  // A choice made and not yet booked can still change, on the web: nothing waits for an answer here.
  if (card.chosen) return null;
  const { t, tp } = mobileTranslator(input.locale);
  const business = input.businesses.find((b) => b.id === card.administrationId);
  const plain = supplierButtons(card, business?.officialFiler, input.locale);
  // A *Private* that is only Whombat's guess is no suggestion: every choice shows alike, with Private's note.
  const advice = supplierAdvice(card);
  // Where the suggestion comes from, in the web's words; an older box only ever suggests the owner's own choice.
  const from = card.suggestedFrom
    ? t(`finance.supplier.from.${card.suggestedFrom}`, { word: card.suggestedWord ?? '' })
    : t('finance.supplier.suggested');
  const suggestion: AnswerButton | null =
    advice === 'other'
      ? card.suggestedAccountCode
        ? {
            id: 'supplier:suggested',
            label: t('finance.supplier.useSame'),
            answer: {
              kind: 'supplier',
              counterpartyId: card.counterpartyId,
              body: {
                administrationId: card.administrationId,
                choice: 'other',
                accountCode: card.suggestedAccountCode,
                expected: null,
              },
            },
            main: true,
            hint: from,
          }
        : null
      : advice
        ? {
            id: 'supplier:suggested',
            // *Private* by its own name, which already says what it is; the others as “Use …”.
            label:
              advice === 'private'
                ? t('finance.supplier.c.private')
                : t('finance.supplier.use', {
                    choice: supplierChoiceName(advice, business?.officialFiler, t),
                  }),
            answer: {
              kind: 'supplier',
              counterpartyId: card.counterpartyId,
              body: {
                administrationId: card.administrationId,
                choice: advice,
                expected: null,
                ...(advice === 'private' && card.dossiers ? { dossiers: card.dossiers } : {}),
              },
            },
            main: true,
            hint: from,
          }
        : null;
  const facts = [
    tp('finance.supplier.count', card.documents),
    card.payments ? tp('finance.supplier.payments', card.payments) : null,
    several && business ? business.name : null,
  ].filter((f): f is string => !!f);
  // *Private* also leaves the supplier's later mail alone: offered only where its note shows under the buttons (its own
  // suggestion, or every choice at once), never folded under *More* without it.
  const privateShown = !suggestion || advice === 'private';
  const offered = privateShown ? plain : plain.filter((p) => p.id !== 'supplier:private');
  const privateNote =
    privateShown && plain.some((p) => p.id === 'supplier:private')
      ? [tp('finance.supplier.privateNote', card.dossiers?.length ?? card.documents)]
      : [];
  // Private's own button carries its note, so a screen reader hears it before the press.
  const spoken = (b: AnswerButton): AnswerButton =>
    privateNote[0] && b.answer.kind === 'supplier' && b.answer.body.choice === 'private'
      ? { ...b, spokenHint: privateNote[0] }
      : b;
  return {
    key: supplierEntryKey(card),
    kind: 'supplier',
    review: {
      kind: 'supplier',
      clears: card.documents + (card.payments ?? 0),
      date: card.firstDay,
      group: null,
      administrationId: card.administrationId,
    },
    kicker: t('finance.kind.supplier'),
    title: card.name,
    amount: null,
    facts,
    question: t('finance.supplier.ask'),
    answers: (suggestion ? [suggestion] : offered).map(spoken),
    more: suggestion ? offered.filter((p) => p.id !== `supplier:${advice}`).map(spoken) : [],
    ...(privateNote.length ? { notes: privateNote } : {}),
    web: `/finance/todo?admin=${enc(card.administrationId)}`,
    native: true,
  };
}

function groupCard(group: FinanceBusinessGroup, input: QuestionInput): QuestionCard {
  const { t, tp } = mobileTranslator(input.locale);
  const days = group.dossiers.map((d) => d.issueDate).filter((d): d is string => !!d);
  const oldest = days.length ? days.reduce((a, b) => (a < b ? a : b)) : null;
  const newest = days.length ? days.reduce((a, b) => (a > b ? a : b)) : null;
  // A business can take them all only when it traded on each one's day.
  const businesses = input.businesses
    .filter((b) => days.every((d) => tradesOn(b, d)) && tradesOn(b, newest ?? input.today))
    .sort((a, b) => a.name.localeCompare(b.name));
  const dossiers = group.dossiers.map((d) => ({ id: d.id, version: d.version }));
  const body = (answer: FinanceAnswerGroupBody['answer']): FinanceAnswerGroupBody => ({
    by: group.by,
    key: group.key,
    answer,
    dossiers,
  });
  const name = group.name ?? t('finance.group.someone');
  // A supplier's whole lot said private also leaves its later mail alone, as the web's card says.
  const privateNote = group.by === 'supplier' ? t('finance.group.privateNote', { name }) : null;
  return {
    key: groupEntryKey(group),
    kind: 'business_group',
    review: {
      kind: 'business_group',
      clears: group.waiting,
      date: oldest,
      group: null,
      administrationId: null,
    },
    kicker: t('finance.kind.which'),
    title: t(group.by === 'addressee' ? 'finance.group.addressee' : 'finance.group.supplier', { name }),
    amount: null,
    facts: [
      tp('finance.group.count', group.waiting),
      oldest && newest
        ? oldest === newest
          ? financeDate(oldest, input.locale)
          : t('finance.group.between', {
              from: financeDate(oldest, input.locale),
              to: financeDate(newest, input.locale),
            })
        : null,
    ].filter((f): f is string => !!f),
    question: tp('finance.group.ask', dossiers.length),
    answers: [
      ...businesses.map((b) => ({
        id: `group:${b.id}`,
        label: b.name,
        answer: { kind: 'group' as const, body: body({ to: 'business', administrationId: b.id }) },
        main: false,
      })),
      {
        id: 'group:private',
        label: t('finance.which.private'),
        answer: { kind: 'group', body: body({ to: 'private' }) },
        main: false,
        ...(privateNote ? { spokenHint: privateNote } : {}),
      },
    ],
    ...(privateNote ? { notes: [privateNote] } : {}),
    more: [],
    web: '/finance/todo',
    native: true,
  };
}

/** Receipts a receipts' card lists by name; the rest open under “and {n} more”. */
const LISTED = 3;

/**
 * A business's receipts that ask how they were paid, answered all at once as the web's card answers them: *Business
 * card*, *My own money* or *Cash*, all three alike, for every receipt it lists, each with its item and open amount. *My
 * own money* stays off while one of them can't take it. Leaving some out is the web's: the card says so and opens it
 * there.
 */
function receiptGroupCard(group: FinanceReceiptGroup, input: QuestionInput, several: boolean): QuestionCard {
  const { t, tp } = mobileTranslator(input.locale);
  const business = input.businesses.find((b) => b.id === group.administrationId);
  const { receipts, count } = group;
  const items = receiptGroupItems(group);
  const blocked = receipts.find((r) => r.ownMoney === null);
  const fuel = receipts.filter((r) => r.ownMoney !== null && r.fuelVat).length;
  const days = receipts.map((r) => r.documentDate).filter((d): d is string => !!d);
  const answer = (to: ItemAnswerMany, label: string): AnswerButton => ({
    id: `items:${to}`,
    label,
    answer: { kind: 'items', body: { answer: to, items } },
    // None is advice: the bank shows no payment of them, and the web's card gives the three one look.
    main: false,
    ...(to === 'own_money' && blocked ? { disabled: true } : {}),
  });
  const shown = receipts.slice(0, LISTED);
  const row = (r: FinanceReceiptGroup['receipts'][number]): ListedRow => ({
    key: r.dossierId,
    name: r.counterpartyName?.trim() || t('finance.q.unnamed'),
    note: r.documentDate ? financeDate(r.documentDate, input.locale) : null,
    amount: financeMoney(r.open, r.currency, input.locale),
  });
  return {
    key: receiptGroupEntryKey(group),
    kind: 'receipt_group',
    review: {
      kind: 'receipt_group',
      clears: count,
      date: days.length ? days.reduce((a, b) => (a < b ? a : b)) : null,
      group: null,
      administrationId: group.administrationId,
    },
    kicker: t('finance.kind.receipts'),
    // What one press answers: the receipts it sends, every one of which the card can show.
    title: tp('finance.rg.title', items.length),
    amount: null,
    facts: [several && business ? business.name : null, t('finance.rg.line')].filter((f): f is string => !!f),
    list: shown.map(row),
    ...(receipts.length > shown.length
      ? { listMore: tp('finance.rg.andMore', receipts.length - shown.length), listAll: receipts.map(row) }
      : {}),
    question: tp('finance.rg.ask', items.length),
    answers: [
      answer('card', t('finance.rg.card')),
      answer('own_money', t('finance.rg.own')),
      answer('cash', t('finance.rg.cash')),
    ],
    more: [],
    notes: [
      t('finance.rg.cardNote'),
      fuel > 0 ? tp('finance.rg.fuelVat', fuel) : null,
      blocked?.ownMoneyBlocked ? t(`finance.paid.blocked.${blocked.ownMoneyBlocked}`) : null,
      count > receipts.length ? tp('finance.rg.later', count - receipts.length) : null,
    ].filter((n): n is string => !!n),
    web: `/finance/todo?admin=${enc(group.administrationId)}`,
    webLabel: t('finance.rg.web'),
    native: true,
  };
}

/** How a supplier's invoices' card names one invoice: its number, else its day. */
function invoiceName(i: FinanceInvoiceGroup['invoices'][number], locale?: string | null): string {
  if (i.invoiceNumber) return i.invoiceNumber;
  return i.documentDate
    ? financeDate(i.documentDate, locale)
    : mobileTranslator(locale).t('finance.q.unnamed');
}

/**
 * A supplier's invoices that ask how they were paid and that no payment in the business's statements may pay, answered
 * all at once as the web's card answers them: the answers an invoice's own question gives (*Paid with my own money*,
 * the business's cash where it has a cash box, *Not paid yet*), all alike, for every invoice it lists, each with its
 * item and open amount. *Paid with my own money* stays off while one of them can't take it. Leaving some out is the
 * web's: the card says so and opens it there.
 */
function invoiceGroupCard(group: FinanceInvoiceGroup, input: QuestionInput): QuestionCard {
  const { t, tp } = mobileTranslator(input.locale);
  const business = input.businesses.find((b) => b.id === group.administrationId);
  const { invoices, count } = group;
  const items = invoiceGroupItems(group);
  const facts = invoiceGroupFacts(group);
  const blocked = invoices.find((i) => i.ownMoney === null);
  const names = Object.fromEntries(invoices.map((i) => [i.dossierId, invoiceName(i, input.locale)]));
  const label: Record<'own_money' | 'cash' | 'later', string> = {
    own_money: t('finance.paid.ownMoney'),
    cash: t('finance.paid.cash'),
    later: t('finance.paid.notPaidYet'),
  };
  const months =
    facts.from && facts.to
      ? groupMonths(facts.from, facts.to, { monthShort: (m) => financeMonthShort(m, input.locale) })
      : null;
  const shown = invoices.slice(0, LISTED);
  const row = (i: FinanceInvoiceGroup['invoices'][number]): ListedRow => ({
    key: i.dossierId,
    name: invoiceName(i, input.locale),
    note: i.invoiceNumber && i.documentDate ? financeDate(i.documentDate, input.locale) : null,
    amount: financeMoney(i.open, i.currency, input.locale),
  });
  return {
    key: invoiceGroupEntryKey(group),
    kind: 'invoice_group',
    review: {
      kind: 'invoice_group',
      clears: count,
      date: facts.from,
      group: null,
      administrationId: group.administrationId,
    },
    kicker: t('finance.kind.invoices'),
    title: group.name?.trim() || t('finance.q.unnamed'),
    amount: financeMoney(facts.total, facts.currency, input.locale),
    facts: [
      [tp('finance.ig.count', items.length), months].filter(Boolean).join(' · '),
      business ? t('finance.ig.line', { business: business.name }) : null,
    ].filter((f): f is string => !!f),
    list: shown.map(row),
    ...(invoices.length > shown.length
      ? { listMore: tp('finance.rg.andMore', invoices.length - shown.length), listAll: invoices.map(row) }
      : {}),
    question: tp('finance.ig.ask', items.length),
    answers: invoiceGroupAnswers(invoices).map((a) => ({
      id: `invoices:${a.answer}`,
      label: label[a.answer],
      answer: { kind: 'invoices', body: { answer: a.answer, items }, names },
      // None is advice: the bank shows no payment of them, and the web's card gives the answers one look.
      main: false,
      ...(a.disabled ? { disabled: true } : {}),
    })),
    more: [],
    notes: [
      t('finance.ig.laterNote'),
      blocked?.ownMoneyBlocked ? t(`finance.paid.blocked.${blocked.ownMoneyBlocked}`) : null,
    ].filter((n): n is string => !!n),
    web: `/finance/todo?admin=${enc(group.administrationId)}`,
    webLabel: t('finance.rg.web'),
    native: true,
  };
}

/**
 * What a supplier's invoices' answer did, in plain words: how many were answered (or put off), and each one that changed
 * meanwhile by its number or day, which stays in To do. Null when all were answered: a short notice says so instead.
 */
export function invoiceGroupRefusals(
  result: Pick<FinanceItemAnswersDone, 'done' | 'refused'>,
  answer: FinanceItemAnswersBody['answer'],
  names: Readonly<Record<string, string>>,
  locale?: string | null,
): { title: string; body: string } | null {
  const { tp } = mobileTranslator(locale);
  if (result.refused.length === 0) return null;
  return {
    title: tp(answer === 'later' ? 'finance.ig.laterDone' : 'finance.ig.done', result.done),
    body: [
      tp('finance.ig.refusedHead', result.refused.length),
      ...result.refused.map((r) => names[r.dossierId] ?? r.dossierId),
    ].join('\n'),
  };
}

/** An answer in the phone's words: a cost by its category, the others as the phone's buttons name them. */
export function paymentAnswerName(
  answer: FinanceSameWayAnswer,
  accountName: string | null,
  business: string,
  locale?: string | null,
): string {
  const { t } = mobileTranslator(locale);
  return answerName(answer, accountName, (key) => t(`finance.ans.${key}`, { business }));
}

/** A card payment's shop, place and moment: “Voorbeeld Print, Utrecht · card · 4 Nov 10:42”; null for other words. */
function cardWords(description: string | null | undefined, locale?: string | null): string | null {
  const card = readCardShop(description);
  if (!card) return null;
  return mobileTranslator(locale).t('finance.pg.card', {
    shop: card.place ? `${card.shop}, ${card.place}` : card.shop,
    day: financeDay(card.day, locale),
    time: card.time,
  });
}

/** A card payment under its day in a group's list: “card · 10:42”, with the card's own day when the bank booked it later. */
function cardMoment(description: string, bookedOn: string, locale?: string | null): string | null {
  const card = readCardShop(description);
  if (!card) return null;
  const when = card.day === bookedOn ? card.time : `${financeDay(card.day, locale)} ${card.time}`;
  return mobileTranslator(locale).t('finance.pg.cardMoment', { when });
}

/**
 * What Whombat knows of a party's payment, in the web's words: why its rule left it to the owner (or else its last
 * answer), and the invoice it probably pays, asking for it once the two weeks are over.
 */
export function paymentHintFacts(
  hint: FinancePaymentHint | null | undefined,
  business: string,
  today: string,
  locale?: string | null,
): string[] {
  if (!hint) return [];
  const { t } = mobileTranslator(locale);
  const name = (answer: FinanceSameWayAnswer, accountName: string | null) =>
    paymentAnswerName(answer, accountName, business, locale);
  const out: string[] = [];
  if (hint.rule)
    out.push(
      t(`finance.pg.ruleWaits.${hint.rule.waits}`, { answer: name(hint.rule.answer, hint.rule.accountName) }),
    );
  else if (hint.last)
    out.push(t('finance.pg.last', { answer: name(hint.last.answer, hint.last.accountName) }));
  if (hint.invoice)
    out.push(
      t(invoiceAsks(hint.invoice, today) ? 'finance.pg.noInvoiceYet' : 'finance.pg.probablyInvoice', {
        name: hint.invoice.name,
      }),
    );
  return out;
}

/** Payments a group's card lists by day, the newest; the rest open under “and {n} more”. */
const LISTED_PAYMENTS = 3;

/**
 * A party's waiting payments, answered all at once as the web's group answers them: the party's last answer (or its
 * rule's) in one press when it needs nothing more, sent for every payment the group lists (`finance.bankAnswerGroup`),
 * with “Also for new payments from {party}” beside it, off at first. Without such an answer, or to leave some out, the
 * card opens the group on the web's To do.
 */
function paymentGroupCard(group: FinancePaymentGroup, input: QuestionInput, several: boolean): QuestionCard {
  const { t, tp } = mobileTranslator(input.locale);
  const business = input.businesses.find((b) => b.id === group.administrationId);
  const businessName = business?.name ?? '';
  const party = groupName(group);
  const { lines, waiting } = group;
  const tap = groupOneTap(group);
  const span =
    group.from === group.to
      ? financeDate(group.from, input.locale)
      : t('finance.group.between', {
          from: financeDate(group.from, input.locale),
          to: financeDate(group.to, input.locale),
        });
  const shown = lines.slice(-LISTED_PAYMENTS);
  const row = (l: FinancePaymentGroup['lines'][number]): ListedRow => ({
    key: l.id,
    name: financeDay(l.bookingDate, input.locale),
    note: l.description
      ? (cardMoment(l.description, l.bookingDate, input.locale) ?? l.description.slice(0, 60))
      : null,
    amount: financeMoney(l.amount, group.currency, input.locale),
  });
  const web = `/finance/todo?admin=${enc(group.administrationId)}`;
  const answers: AnswerButton[] = tap
    ? [
        {
          id: `bank_group:${tap.suggestion.answer.answer}`,
          label: paymentAnswerName(
            tap.suggestion.answer,
            tap.suggestion.accountName,
            businessName,
            input.locale,
          ),
          answer: { kind: 'bank_group', bankLineId: tap.bankLineId, body: tap.body, name: party },
          // The main button only when it is advice, as a single payment's (`suggestionKnown`): first all the same.
          main: suggestionKnown(group.hint, tap.suggestion, input.today),
        },
      ]
    : [{ id: 'web', label: t('finance.q.openWeb'), answer: { kind: 'web', path: web }, main: true }];
  return {
    key: paymentGroupEntryKey(group),
    kind: 'payment_group',
    review: {
      kind: 'payment_group',
      clears: waiting,
      date: group.from,
      group: null,
      administrationId: group.administrationId,
    },
    kicker: t('finance.kind.payments'),
    title: party ?? tp('finance.pg.count', waiting),
    // Signed as the bank wrote it, as a single payment's card shows its amount.
    amount: financeMoney(group.total, group.currency, input.locale),
    facts: [
      party ? `${tp('finance.pg.count', waiting)} · ${span}` : span,
      several && business ? business.name : null,
      ...paymentHintFacts(group.hint, businessName, input.today, input.locale),
    ].filter((f): f is string => !!f),
    list: shown.map(row),
    // The rest of the payments the one press answers: the card holds only those (older ones are cards of their own).
    ...(lines.length > shown.length
      ? { listMore: tp('finance.pg.andMore', lines.length - shown.length), listAll: lines.map(row) }
      : {}),
    question: tp('finance.pg.ask', waiting),
    answers,
    more: [],
    notes: tap ? [tp('finance.pg.oneNote', tap.body.bankLineIds.length)] : [t('finance.pg.webOnly')],
    web,
    ...(tap ? { webLabel: t('finance.pg.web') } : {}),
    native: !!tap,
    ...(tap?.remember
      ? {
          remember: {
            label: party ? t('finance.pg.remember', { name: party }) : t('finance.pg.rememberNoName'),
            line: t('finance.pg.rememberLine'),
          },
        }
      : {}),
  };
}

/** Why a payment of a group wasn't answered, in words the phone has; any other reason reads as “couldn't”. */
const REFUSED_WHY = [
  'group_changed',
  'document_fits',
  'cannot_answer',
  'answer_unread',
  'not_found',
] as const;

/**
 * What a group's answer did, in plain words: how many were answered, and each one it couldn't answer by its day and
 * amount with why. Null when every payment was answered: a short notice says so instead.
 */
export function paymentGroupRefusals(
  result: Pick<FinanceBankAnswerGroupDone, 'done' | 'refused'>,
  lines: readonly Pick<FinancePaymentGroup['lines'][number], 'id' | 'bookingDate' | 'amount'>[],
  currency: string,
  locale?: string | null,
): { title: string; body: string } | null {
  if (result.refused.length === 0) return null;
  const { t, tp } = mobileTranslator(locale);
  const byId = new Map(lines.map((l) => [l.id, l] as const));

  const rows = result.refused.map((r) => {
    const line = byId.get(r.bankLineId);
    const said = r.reason ?? r.code;
    const why = REFUSED_WHY.find((w) => w === said) ?? 'other';
    return t('finance.pg.refusedRow', {
      day: line ? financeDay(line.bookingDate, locale) : '',
      amount: line ? financeMoney(line.amount, currency, locale) : '',
      why: t(`finance.pg.why.${why}`),
    });
  });
  return {
    title: tp('finance.pg.done', result.done),
    body: [tp('finance.pg.refusedHead', result.refused.length), ...rows].join('\n'),
  };
}

/** The kicker of an item's card: what it is. */
function itemKicker(item: FinanceTodoItem, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  if (item.group === 'ready') return t('finance.kind.ready');
  if (item.deadline) return t('finance.kind.deadline');
  if (item.difference) return t('finance.kind.accountant');
  if (item.itemAsk)
    return t(item.itemAsk.documentKind === 'receipt' ? 'finance.kind.receipt' : 'finance.kind.invoice');
  if (item.dossier)
    return t(
      item.dossier.kind === 'receipt'
        ? 'finance.kind.receipt'
        : item.dossier.kind === 'other'
          ? 'finance.kind.document'
          : 'finance.kind.invoice',
    );
  if (item.bankLine) return t('finance.kind.payment');
  return t('finance.kind.suggestion');
}

/** Why an item needs the web, in a few plain words. */
function webQuestion(item: FinanceTodoItem, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  if (item.deadline) return t('finance.web.deadline');
  if (item.overdueInvoice) return t('finance.web.overdue');
  if (item.difference) return t('finance.web.difference');
  if (item.question?.reason === 'possible_duplicate') return t('finance.web.duplicate');
  if (item.question?.reason === 'unreadable' || item.dossier?.status === 'error')
    return t('finance.web.unreadable');
  if (item.kind === 'draft') return t('finance.web.draft');
  if (item.bankLine && !item.dossier) return t('finance.web.payment');
  if (item.dossier || item.itemAsk) return t('finance.web.document');
  return t('finance.web.other');
}

function itemTitle(item: FinanceTodoItem, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  const named = (name: string | null | undefined, number: string | null | undefined) =>
    [name?.trim() || t('finance.q.unnamed'), number].filter(Boolean).join(' · ');
  if (item.dossier) return named(item.dossier.counterpartyName, item.dossier.invoiceNumber);
  if (item.itemAsk) return named(item.itemAsk.counterpartyName, item.itemAsk.invoiceNumber);
  if (item.overdueInvoice)
    return named(item.overdueInvoice.counterpartyName, item.overdueInvoice.invoiceNumber);
  if (item.bankLine)
    return t(item.bankLine.amount < 0 ? 'finance.q.paidTo' : 'finance.q.from', {
      // A card payment by its shop, as the web's Bank tab names it, not by its terminal's words.
      party: cardShopName(item.bankLine) ?? party(item.bankLine, t('finance.q.someone')),
    });
  if (item.deadline) return t(`finance.deadline.${item.deadline.kind}`);
  return item.proposal?.description ?? t('finance.q.unnamed');
}

function itemAmount(item: FinanceTodoItem, locale?: string | null): string | null {
  const m = (minor: number, currency: string | null | undefined) => financeMoney(minor, currency, locale);
  if (item.deadline) return null;
  if (item.overdueInvoice) return m(item.overdueInvoice.open, item.overdueInvoice.currency);
  if (item.itemAsk) return m(item.itemAsk.open, item.itemAsk.currency);
  if (item.dossier && item.dossier.totalGross !== null)
    return m(item.dossier.totalGross, item.dossier.currency);
  if (item.bankLine) return m(item.bankLine.amount, item.bankLine.currency);
  if (item.proposal)
    return m(
      item.proposal.lines.reduce((n, l) => n + l.debit, 0),
      null,
    );
  return null;
}

/** The ready suggestions *Book all* books, each with the payments the box books right after it. */
export interface BookAllStep {
  key: string;
  name: string;
  proposal: { id: string; version: number };
  after: { id: string; version: number; description: string }[];
}

export function bookAllSteps(items: readonly FinanceTodoItem[], locale?: string | null): BookAllStep[] {
  return items.flatMap((item) =>
    item.group === 'ready' && item.proposal
      ? [
          {
            key: item.key,
            name: itemTitle(item, locale),
            proposal: { id: item.proposal.id, version: item.proposal.version },
            after: (item.bookAfter ?? []).map((a) => ({
              id: a.id,
              version: a.version,
              description: a.description,
            })),
          },
        ]
      : [],
  );
}

/** How many bookings *Book all* makes: each ready suggestion and the payments that follow it. */
export function bookAllCount(steps: readonly BookAllStep[]): number {
  return steps.reduce((n, s) => n + 1 + s.after.length, 0);
}

export interface BookAllOutcome {
  booked: number;
  /** Ready suggestions that need a look now: they stay in To do. */
  skipped: number;
  /** The suggestion that stopped the run, with the reason; null when it ran through. */
  stopped: { name: string; error: unknown } | null;
}

/**
 * *Book all*: each ready suggestion in turn, then the payments that wait for it. One that now needs a look (or that an
 * earlier booking of the run made again) is passed over; any other refusal stops the run there. A payment that can't
 * be booked after its receipt stays in To do; the run goes on.
 */
export async function runBookAll(
  steps: readonly BookAllStep[],
  approve: (proposal: { id: string; version: number }) => Promise<unknown>,
  passOver: (error: unknown) => boolean,
): Promise<BookAllOutcome> {
  const out: BookAllOutcome = { booked: 0, skipped: 0, stopped: null };
  for (const step of steps) {
    try {
      await approve(step.proposal);
      out.booked += 1;
    } catch (error) {
      if (passOver(error)) {
        out.skipped += 1;
        continue;
      }
      out.stopped = { name: step.name, error };
      break;
    }
    for (const next of step.after) {
      try {
        await approve({ id: next.id, version: next.version });
        out.booked += 1;
      } catch {
        // It stays in To do with its reason, for the owner.
      }
    }
  }
  return out;
}

/** The card for one To do item: in place where its answer needs no form, else a card that sends it to the web. */
export function itemCard(
  item: FinanceTodoItem,
  input: QuestionInput,
  context: { readyCount: number; bookAllCount: number },
): QuestionCard {
  const { t } = mobileTranslator(input.locale);
  const several = input.businesses.length > 1;
  const adminId =
    item.administrationId ?? item.bankLine?.administrationId ?? item.proposal?.administrationId ?? null;
  const business = input.businesses.find((b) => b.id === adminId);
  const date = item.date ?? item.bankLine?.bookingDate ?? item.dossier?.issueDate ?? null;
  const base = {
    key: item.key,
    // Where the web's walk puts the row (`reviewEntries`): its own day, section and business.
    review: {
      kind: 'row',
      clears: 1 + (item.paymentsHere ?? 0),
      date: item.date,
      group: item.group,
      administrationId: item.administrationId,
    },
    kicker: itemKicker(item, input.locale),
    title: itemTitle(item, input.locale),
    amount: itemAmount(item, input.locale),
    web: itemWebPath(item),
    more: [] as AnswerButton[],
  };
  const dayFact = date ? financeDate(date, input.locale) : null;
  const facts = (...extra: (string | null | undefined)[]) =>
    [dayFact, ...extra, several && business ? business.name : null].filter((f): f is string => !!f);
  const pair = item.pair;
  const pairAnswer: PhoneAnswer | null = pair
    ? {
        kind: 'book_pair',
        bankLineId: pair.bankLine.id,
        proposal: pair.proposal ? { id: pair.proposal.id, expectedVersion: pair.proposal.version } : null,
        item: pair.item,
      }
    : null;
  const web = (question = webQuestion(item, input.locale)): QuestionCard => ({
    ...base,
    kind: 'web',
    facts: facts(),
    question,
    answers: [
      { id: 'web', label: t('finance.q.openWeb'), answer: { kind: 'web', path: base.web }, main: true },
    ],
    native: false,
  });

  // Ready to book: one press, with its payment when the two fit only each other; *Book all* beside it.
  if (item.group === 'ready' && item.proposal) {
    const p = item.proposal;
    const book: AnswerButton = pairAnswer
      ? { id: 'pair', label: t('finance.ready.bookPair'), answer: pairAnswer, main: true }
      : { id: 'book', label: t('finance.ready.book'), answer: { kind: 'book', proposal: p }, main: true };
    return {
      ...base,
      kind: 'ready',
      facts: facts(
        item.draftAccount ? t('finance.ready.bookedAs', { category: item.draftAccount.name }) : null,
      ),
      question: t('finance.ready.ask'),
      answers: [
        book,
        ...(context.readyCount > 1
          ? [
              {
                id: 'book_all',
                label: t('finance.ready.bookAll', { n: context.bookAllCount }),
                answer: { kind: 'book_all' as const },
                main: false,
              },
            ]
          : []),
      ],
      native: true,
    };
  }

  const q = item.question;
  // Which business is this document for?
  if (q?.reason === 'choose_administration' && item.dossier && item.group === 'choice') {
    const d = item.dossier;
    const payer = item.paidFrom
      ? input.businesses.find((b) => b.id === item.paidFrom?.administrationId)
      : undefined;
    const suggested = input.businesses.find((b) => b.id === item.suggestedAdministrationId);
    const likeliest = payer ?? suggested ?? null;
    const choices = businessesFor(input.businesses, d.issueDate, input.today, [likeliest?.id]);
    // *Private* goes against the version this card shows, and the note under the buttons says what it does to the
    // supplier's later mail (a sale's, or one whose supplier wasn't read, marks nobody). Without the version (an older
    // box) the document's page on the web, which explains it, has it.
    const privateAt = d.version;
    const bought = d.kind !== 'sales_invoice' && d.kind !== 'sales_credit_note';
    const privateNote =
      privateAt && bought && d.counterpartyName?.trim() ? t('finance.which.privateNote') : null;
    return {
      ...base,
      kind: 'which_business',
      facts: [
        dayFact,
        payer && item.paidFrom
          ? t(item.paidFrom.bankLine.amount < 0 ? 'finance.which.paidFrom' : 'finance.which.paidInto', {
              business: payer.name,
              day: financeDate(item.paidFrom.bankLine.bookingDate, input.locale),
            })
          : null,
        suggested && suggested.id !== payer?.id
          ? t('finance.which.probably', { business: suggested.name })
          : null,
      ].filter((f): f is string => !!f),
      kicker: t('finance.kind.which'),
      question: t('finance.which.ask'),
      answers: [
        ...choices.map((b) => ({
          id: `route:${b.id}`,
          label: b.name,
          answer: { kind: 'route' as const, dossierId: d.id, administrationId: b.id },
          main: b.id === likeliest?.id,
        })),
        ...(privateAt
          ? [
              {
                id: 'private',
                label: t('finance.which.private'),
                answer: { kind: 'private' as const, dossierId: d.id, expectedVersion: privateAt },
                main: false,
                ...(privateNote ? { spokenHint: privateNote } : {}),
              },
            ]
          : []),
        {
          id: 'not_invoice',
          label: t('finance.which.notInvoice'),
          answer: { kind: 'not_invoice', dossierId: d.id },
          main: false,
        },
      ],
      ...(privateNote ? { notes: [privateNote] } : {}),
      native: true,
    };
  }

  // A receipt or invoice the bank shows no payment of: how was it paid?
  if (item.kind === 'item' && item.itemAsk && item.administrationId) {
    const ask = item.itemAsk;
    const receipt = ask.documentKind === 'receipt';
    const question = t(receipt ? 'finance.paid.askReceipt' : 'finance.paid.askInvoice');
    if (ask.paidBy) {
      // The payment that waits under it certainly pays it: one press books it.
      if (!pairAnswer || !pair?.item) return web(question);
      return {
        ...base,
        kind: 'how_paid',
        facts: facts(),
        question: t('finance.paid.paidBy', { day: financeDate(ask.paidBy.bookingDate, input.locale) }),
        answers: [{ id: 'pair', label: t('finance.paid.yesBook'), answer: pairAnswer, main: true }],
        native: true,
      };
    }
    const one = (answer: FinanceItemAnswerBody['answer'], label: string, keepVat?: true): AnswerButton => ({
      id: `item:${answer}${keepVat ? ':vat' : ''}`,
      label,
      answer: {
        kind: 'item',
        body: {
          administrationId: item.administrationId as string,
          dossierId: ask.dossierId,
          itemRef: ask.itemRef,
          answer,
          open: ask.open,
          ...(keepVat ? { keepVat: true } : {}),
        },
      },
      main: false,
    });
    const label: Record<FinanceItemAnswerBody['answer'], string> = {
      card: t('finance.paid.card'),
      own_money: t('finance.paid.ownMoney'),
      cash: t('finance.paid.cash'),
      not_receipt: t('finance.paid.notReceipt'),
      later: t(receipt ? 'finance.paid.later' : 'finance.paid.notPaidYet'),
    };
    // The web's order: the business card first on a newer box, what the owner already said first of all.
    const answers = itemAnswerChoices(ask, input.cardOn).map((c) =>
      one(c.answer, c.keepVat ? t('finance.paid.ownMoneyKeepVat') : label[c.answer], c.keepVat),
    );
    return {
      ...base,
      kind: 'how_paid',
      facts: facts(
        ask.said ? t(`finance.paid.said.${ask.said}`) : null,
        ask.ownMoney && ask.fuelVat
          ? t('finance.paid.fuelVat', { vat: financeMoney(ask.fuelVat, ask.currency, input.locale) })
          : null,
        ask.ownMoneyBlocked ? t(`finance.paid.blocked.${ask.ownMoneyBlocked}`) : null,
      ),
      question,
      answers: answers.map((a, i) => ({ ...a, main: i === 0 })),
      native: true,
    };
  }

  // A payment the bank shows and nothing explains yet.
  if (item.kind === 'bank_line' && item.bankLine) {
    const line = item.bankLine;
    const notes = new Set((line.notes ?? []).map((n) => n.code));
    const foreign = !!business && business.baseCurrency !== line.currency;
    const question = t(line.amount < 0 ? 'finance.pay.askOut' : 'finance.pay.askIn');
    // Before the books, in a closed month, or in another currency (a rate to give): the web asks.
    if (notes.has('before_start') || notes.has('closed_period') || foreign) return web();
    const invoice = item.related?.dossier ?? null;
    // It probably pays an invoice the box isn't sure of: picking it is a form.
    if (invoice && !pair) return web();
    const answers: AnswerButton[] = [];
    if (pairAnswer) {
      const number = pair?.dossier?.invoiceNumber ?? null;
      answers.push({
        id: 'pair',
        label: number ? t('finance.pay.paysInvoice', { number }) : t('finance.pay.paysTheInvoice'),
        answer: pairAnswer,
        main: true,
      });
    }
    if (!line.canAnswer)
      return answers.length
        ? { ...web(), answers: knownFirst([...answers, ...web().answers], undefined) }
        : web();
    if (item.sureAnswer)
      answers.push({
        id: 'sure',
        label: sureAnswerLabel(item.sureAnswer, input.locale),
        answer: { kind: 'bank', bankLineId: line.id, body: sureAnswerBody(item.sureAnswer) },
        main: answers.length === 0,
      });
    // The party's last answer (or its rule's) next, in one press when it needs nothing more, as the web's menu has it
    // first; one that needs a form stays first of the box's list once read. It looks like the rest where the web keeps
    // the row neutral (`suggestionKnown`).
    const suggestion: PaymentSuggestion | null = item.paymentHint ? groupSuggestion(item.paymentHint) : null;
    const plain =
      !!suggestion && !!item.paymentHint && !suggestionKnown(item.paymentHint, suggestion, input.today);
    const lastBody = suggestion ? oneTapBody(suggestion.answer) : null;
    if (suggestion && lastBody)
      answers.push({
        id: 'last',
        label: paymentAnswerName(
          suggestion.answer,
          suggestion.accountName,
          business?.name ?? '',
          input.locale,
        ),
        answer: { kind: 'bank', bankLineId: line.id, body: lastBody },
        main: false,
      });
    const given = new Set(answers.flatMap((a) => (a.answer.kind === 'bank' ? [a.answer.body.answer] : [])));
    // Until the box's own list is read: the answers every such payment can take.
    const ownTransfer =
      !notes.has('other_business_account') && !notes.has('missing_transit_role')
        ? [
            {
              id: 'bank:own_transfer',
              label: t('finance.ans.own_transfer'),
              answer: {
                kind: 'bank' as const,
                bankLineId: line.id,
                body: { answer: 'own_transfer' as const, expectedDraft: null },
              },
              main: false,
            },
          ]
        : [];
    const suspense = suspenseAnswer(business?.officialFiler);
    answers.push(
      ...ownTransfer.filter((a) => !given.has(a.answer.body.answer)),
      ...(given.has(suspense)
        ? []
        : [
            {
              id: `bank:${suspense}`,
              label: t(`finance.ans.${suspense}`),
              answer: {
                kind: 'bank' as const,
                bankLineId: line.id,
                body: { answer: suspense, expectedDraft: null },
              },
              main: false,
            },
          ]),
    );
    // What Whombat knows of it (a box from the payment-rules minor): the card's shop and moment in place of the
    // terminal's words, the party's last answer or why its rule left it to the owner, the invoice it probably pays.
    const words =
      (item.paymentHint ? cardWords(line.description, input.locale) : null) ??
      (line.description?.trim() ? line.description.trim().slice(0, 80) : null);
    return {
      ...base,
      kind: 'payment',
      facts: facts(
        words,
        ...paymentHintFacts(item.paymentHint, business?.name ?? '', input.today, input.locale),
      ),
      question,
      answers: knownFirst(answers, plain ? undefined : suggestion?.answer.answer),
      native: true,
      bankLineId: line.id,
      ...(suggestion ? { suggested: suggestion.answer.answer } : {}),
      ...(plain ? { suggestedPlain: true as const } : {}),
    };
  }

  return web();
}

/** The offer after a bank answer: the box's offer for that party's other waiting payments. */
export function sameWayCard(offer: FinanceSameWay, locale?: string | null): QuestionCard | null {
  if (!offer.bankLineIds.length) return null;
  const { t, tp } = mobileTranslator(locale);
  const n = offer.bankLineIds.length;
  return {
    key: `same-way:${offer.bankLineId}`,
    kind: 'same_way',
    review: { kind: 'offer', clears: n, date: null, group: null, administrationId: null },
    kicker: t('finance.kind.same'),
    title: offer.name
      ? tp('finance.same.wayAsk', n, { n, name: offer.name })
      : tp('finance.same.wayAskNoName', n, { n }),
    amount: null,
    facts: [],
    question: t('finance.same.wayLine'),
    answers: [
      {
        id: 'yes',
        label: tp('finance.same.yes', n, { n }),
        answer: {
          kind: 'same_way',
          bankLineId: offer.bankLineId,
          body: { answer: offer.answer, bankLineIds: offer.bankLineIds },
        },
        main: true,
      },
      { id: 'no', label: t('finance.same.no'), answer: { kind: 'no' }, main: false },
    ],
    more: [],
    web: '/finance/todo',
    native: true,
  };
}

/**
 * How many documents a yes to the offer for a supplier's others left because they changed since, when it did none and
 * the box offers them again as they are now; 0 otherwise.
 */
export function sameSupplierChanged(sent: readonly string[], reply: FinanceSameSupplierDone): number {
  return reply.done === 0 ? (reply.next?.dossierIds.filter((id) => sent.includes(id)).length ?? 0) : 0;
}

/**
 * The offer after “Which business?” for something bought: the supplier's other documents that still wait for it. Its yes
 * sends back the version of each document the box listed; *Private* only with them (a box from minor 108), so a
 * document read again since the offer is never set aside unseen. `changed`: offered again after a yes that left them
 * because they changed since, which its line says.
 */
export function sameSupplierCard(
  dossierId: string,
  offer: FinanceSameSupplier,
  locale?: string | null,
  changed = 0,
): QuestionCard | null {
  if (!offer.dossierIds.length) return null;
  if (offer.answer.to === 'private' && !offer.versions) return null;
  const { t, tp } = mobileTranslator(locale);
  const n = offer.dossierIds.length;
  return {
    key: `same-supplier:${dossierId}`,
    kind: 'same_supplier',
    review: { kind: 'offer', clears: n, date: null, group: null, administrationId: null },
    kicker: t('finance.kind.same'),
    title: offer.name
      ? tp('finance.same.supplierAsk', n, { n, name: offer.name })
      : tp('finance.same.supplierAskNoName', n, { n }),
    amount: null,
    facts: [],
    question: changed > 0 ? tp('finance.same.supplierChanged', changed) : t('finance.same.supplierLine'),
    answers: [
      {
        id: 'yes',
        label: tp('finance.same.yes', n, { n }),
        answer: {
          kind: 'same_supplier',
          dossierId,
          body: {
            counterpartyId: offer.counterpartyId,
            answer: offer.answer,
            dossierIds: offer.dossierIds,
            ...(offer.versions ? { versions: offer.versions } : {}),
          },
        },
        main: true,
      },
      { id: 'no', label: t('finance.same.no'), answer: { kind: 'no' }, main: false },
    ],
    more: [],
    web: '/finance/todo',
    native: true,
  };
}

/**
 * Every card To do's first pages hold, in the order the phone asks them: one per item, supplier card, “Which
 * business?” group, receipts' card, a supplier's invoices' card and party's payments (an item a group stands for is
 * asked once, in its group). Rows only a later statement or document settles (an unpaid invoice, one still to arrive)
 * stay out, as in the web's walk.
 */
export function financeQuestionCards(input: QuestionInput): QuestionCard[] {
  const steps = bookAllSteps(input.items, input.locale);
  const context = { readyCount: steps.length, bookAllCount: bookAllCount(steps) };
  const grouped = new Set((input.businessGroups ?? []).flatMap((g) => g.dossiers.map((d) => d.id)));
  const receiptGroups = input.cardOn ? (input.receiptGroups ?? []) : [];
  const invoiceGroups = input.invoiceGroupsOn ? (input.invoiceGroups ?? []) : [];
  const inItemCard = new Set([
    ...receiptGroups.flatMap((g) => g.receipts.map((r) => r.dossierId)),
    ...invoiceGroups.flatMap((g) => g.invoices.map((r) => r.dossierId)),
  ]);
  // The box leaves a group's payments out of its rows; a row that still names one (read between two changes) is asked
  // in its group.
  const inPaymentGroup = new Set((input.paymentGroups ?? []).flatMap((g) => g.lines.map((l) => l.id)));
  const several = input.businesses.length > 1;
  const seen = new Set<string>();
  const cards: QuestionCard[] = [];
  const add = (card: QuestionCard | null) => {
    if (!card || seen.has(card.key)) return;
    seen.add(card.key);
    cards.push(card);
  };
  for (const item of input.items) {
    if (item.dossier && grouped.has(item.dossier.id) && item.question?.reason === 'choose_administration')
      continue;
    if (item.itemAsk && inItemCard.has(item.itemAsk.dossierId)) continue;
    if (item.kind === 'bank_line' && item.bankLine && inPaymentGroup.has(item.bankLine.id)) continue;
    if (waitsForLater(item)) continue;
    add(itemCard(item, input, context));
  }
  for (const card of input.supplierCards ?? []) add(supplierCard(card, input, several));
  for (const group of input.businessGroups ?? []) add(groupCard(group, input));
  for (const group of receiptGroups) add(receiptGroupCard(group, input, several));
  for (const group of invoiceGroups) add(invoiceGroupCard(group, input));
  for (const group of input.paymentGroups ?? []) add(paymentGroupCard(group, input, several));
  return orderFinanceQuestions(cards, input.vatLines);
}

/** How many cards the phone answers in place, and how many need the web. */
export function questionCounts(cards: readonly QuestionCard[]): { here: number; web: number } {
  const here = cards.filter((c) => c.native).length;
  return { here, web: cards.length - here };
}
