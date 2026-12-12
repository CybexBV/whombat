/**
 * *Add the invoice* on the phone, from a payment whose invoice is missing (Whombat docs/decisions/finance.md, “Finance
 * on the phone”), as the web's form asks it: first the documents already in Finance that could be the payment's invoice
 * (`likelyInvoices`: its reference, or its amount from its supplier), the owner choosing when two could be; then a new
 * one from the camera, the photos or the files. An e-invoice or PDF goes up as an invoice in the payment's business, a
 * photo as a receipt there, and the card after it says what Whombat read and what happens next. Nothing is paired or
 * booked without the owner's press. Pure: no React Native imports, unit-tested with the other questions.
 */
import {
  type InvoiceUploadStep,
  invoiceFit,
  likelyInvoices,
  type PaymentClues,
} from '@whombat/client/finance/payments';
import type { BankPayItemChoice, FinanceBankLine, FinanceBankPayItems, InvoiceFields } from '@whombat/core';
import type { FinanceBankPayItemBody } from '@whombat/core/contracts';
import { bankLineName } from '@whombat/core/finance';
import { mobileTranslator } from '../i18n/translate';
import { financeDate, financeMoney } from './financeFormat';
import type { AnswerButton, QuestionCard } from './financeQuestions';

/** The payment an invoice is asked for, kept with every card of this flow so nobody has to find it again. */
export interface InvoiceAsk {
  bankLineId: string;
  administrationId: string;
  /** Who was paid, as the payment's card names them. */
  party: string;
  bookingDate: string;
  clues: PaymentClues;
}

/** Where a new invoice is taken from. */
export type InvoiceSource = 'camera' | 'photos' | 'files';

/** A payment's missing invoice, asked: the payment and the supplier Whombat expects it from. */
export function invoiceAskOf(
  line: Pick<
    FinanceBankLine,
    'id' | 'administrationId' | 'bookingDate' | 'amount' | 'currency' | 'counterpartyName' | 'description'
  >,
  expectedName: string | null,
): InvoiceAsk {
  return {
    bankLineId: line.id,
    administrationId: line.administrationId,
    party: bankLineName(line) ?? expectedName ?? '',
    bookingDate: line.bookingDate,
    clues: {
      amount: line.amount,
      currency: line.currency,
      counterpartyName: line.counterpartyName,
      description: line.description,
      expectedName,
    },
  };
}

/** What a payment's tap on a document sends: the document as the card showed it, against the payment's draft as read. */
export function payItemBody(
  choice: BankPayItemChoice,
  currentDraft: FinanceBankPayItems['currentDraft'],
): FinanceBankPayItemBody {
  return {
    itemRef: choice.itemRef,
    side: choice.side,
    dossierId: choice.dossierId,
    applied: choice.applied,
    open: choice.open,
    replacesDraft: currentDraft,
  };
}

const sourceButtons = (ask: InvoiceAsk, locale: string | null | undefined, main: boolean): AnswerButton[] => {
  const { t } = mobileTranslator(locale);
  return (['camera', 'photos', 'files'] as const).map((from, i) => ({
    id: `invoice:${from}`,
    label: t(`finance.inv.${from}`),
    answer: { kind: 'invoice_file', from, ask },
    main: main && i === 0,
  }));
};

function baseCard(ask: InvoiceAsk, key: string, locale: string | null | undefined) {
  const { t } = mobileTranslator(locale);
  return {
    key,
    review: {
      kind: 'offer' as const,
      clears: 1,
      date: ask.bookingDate,
      group: null,
      administrationId: ask.administrationId,
    },
    kicker: t('finance.kind.missingInvoice'),
    title: ask.party || t('finance.inv.add'),
    amount: financeMoney(ask.clues.amount, ask.clues.currency, locale),
    more: [] as AnswerButton[],
    web: `/finance/bank?admin=${encodeURIComponent(ask.administrationId)}&payment=${encodeURIComponent(ask.bankLineId)}`,
    native: true,
  };
}

/**
 * The card *Add the invoice* opens: the documents that could be the payment's invoice, each one press (the one alone
 * drawn as the main button; two or more alike, none), then the camera, the photos and the files, and *Not now*.
 */
export function invoiceAskCard(
  ask: InvoiceAsk,
  read: Pick<FinanceBankPayItems, 'items' | 'currentDraft'>,
  locale?: string | null,
): QuestionCard {
  const { t } = mobileTranslator(locale);
  const { likely, ask: which } = likelyInvoices(read.items, ask.clues);
  const docs: AnswerButton[] = likely.map((choice) => ({
    id: `doc:${choice.itemRef}`,
    label: t('finance.inv.isIt', {
      what: [
        choice.invoiceNumber ?? choice.counterpartyName ?? t('finance.inv.unnamed'),
        financeDate(choice.documentDate ?? choice.entryDate, locale),
      ].join(' · '),
    }),
    answer: { kind: 'pay_item', bankLineId: ask.bankLineId, body: payItemBody(choice, read.currentDraft) },
    main: likely.length === 1,
  }));
  return {
    ...baseCard(ask, `invoice:${ask.bankLineId}`, locale),
    kind: 'invoice',
    facts: [financeDate(ask.bookingDate, locale)],
    question: t(which ? 'finance.inv.askWhich' : likely.length ? 'finance.inv.askOne' : 'finance.inv.askNew'),
    answers: [
      ...docs,
      ...sourceButtons(ask, locale, docs.length === 0),
      { id: 'invoice:later', label: t('finance.inv.notNow'), answer: { kind: 'no' }, main: false },
    ],
    notes: [...(which ? [t('finance.inv.whichLine')] : []), t('finance.inv.filesLine')],
  };
}

/** What Whombat read of an added invoice that the card shows. */
export type InvoiceRead = Pick<
  InvoiceFields,
  'invoiceNumber' | 'totalGross' | 'currency' | 'paymentReference'
> & {
  supplier: string | null;
};

const STEP_TITLE = {
  sending: 'finance.inv.step.reading',
  reading: 'finance.inv.step.reading',
  pick: 'finance.inv.step.pick',
  approve: 'finance.inv.step.approve',
  booked: 'finance.inv.step.booked',
  not_invoice: 'finance.inv.step.not_invoice',
  problem: 'finance.inv.step.problem',
  receipt: 'finance.inv.step.receipt',
} as const satisfies Record<InvoiceUploadStep['step'] | 'receipt', string>;

const STEP_LINE = {
  sending: 'finance.inv.line.reading',
  reading: 'finance.inv.line.reading',
  approve: 'finance.inv.line.approve',
  booked: 'finance.inv.line.booked',
  not_invoice: 'finance.inv.line.not_invoice',
  problem: 'finance.inv.line.not_invoice',
  receipt: 'finance.inv.line.receipt',
} as const satisfies Partial<Record<InvoiceUploadStep['step'] | 'receipt', string>>;

/**
 * The card after an invoice was added for the payment: where it stands (`invoiceUploadStep`), what Whombat read and
 * what doesn't fit the payment, and the next press: the payment's tap once it can pay it, else *Done*, another file,
 * and the document on the web where it needs typing or a look there. `photo`: it went up as a receipt.
 */
export function invoiceAddedCard(input: {
  ask: InvoiceAsk;
  step: InvoiceUploadStep;
  photo: boolean;
  read: InvoiceRead | null;
  dossierId: string | null;
  currentDraft: FinanceBankPayItems['currentDraft'];
  locale?: string | null;
}): QuestionCard {
  const { ask, step, read, locale } = input;
  const { t } = mobileTranslator(locale);
  const shown = input.photo && step.step === 'approve' ? 'receipt' : step.step;
  const fit = read
    ? invoiceFit(
        {
          counterpartyName: read.supplier,
          invoiceNumber: read.invoiceNumber,
          paymentReference: read.paymentReference,
          amount: read.totalGross,
          currency: read.currency,
        },
        ask.clues,
      )
    : null;
  const facts = [
    ...(read
      ? [
          [
            read.supplier,
            read.invoiceNumber,
            read.totalGross === null
              ? null
              : financeMoney(read.totalGross, read.currency ?? ask.clues.currency, locale),
          ]
            .filter(Boolean)
            .join(' · '),
        ]
      : []),
    ...(fit?.supplier === 'differs' && read?.supplier
      ? [t('finance.inv.fitSupplier', { name: read.supplier, party: ask.party })]
      : []),
    ...(fit?.amount === 'differs'
      ? [
          t('finance.inv.fitAmount', {
            amount: financeMoney(Math.abs(ask.clues.amount), ask.clues.currency, locale),
          }),
        ]
      : []),
  ].filter((f) => f.length > 0);
  const another: AnswerButton = {
    id: 'invoice:another',
    label: t('finance.inv.another'),
    answer: { kind: 'add_invoice', ask },
    main: false,
  };
  const web: AnswerButton[] =
    input.dossierId && (shown === 'receipt' || shown === 'approve')
      ? [
          {
            id: 'web',
            label: t('finance.q.openWeb'),
            answer: {
              kind: 'web',
              path: `/finance/documents/${encodeURIComponent(input.dossierId)}?admin=${encodeURIComponent(ask.administrationId)}&payment=${encodeURIComponent(ask.bankLineId)}&from=todo`,
            },
            main: false,
          },
        ]
      : [];
  const answers: AnswerButton[] =
    step.step === 'pick'
      ? [
          {
            id: 'invoice:pays',
            label: t('finance.inv.pays'),
            answer: {
              kind: 'pay_item',
              bankLineId: ask.bankLineId,
              body: payItemBody(step.choice, input.currentDraft),
            },
            main: true,
          },
          another,
        ]
      : [
          { id: 'invoice:done', label: t('finance.inv.done'), answer: { kind: 'no' }, main: true },
          ...web,
          another,
        ];
  const line = shown in STEP_LINE ? STEP_LINE[shown as keyof typeof STEP_LINE] : null;
  return {
    ...baseCard(ask, `invoice-added:${ask.bankLineId}`, locale),
    kind: 'invoice_added',
    facts,
    question: t(STEP_TITLE[shown]),
    answers,
    notes: [...(step.already ? [t('finance.inv.already')] : []), ...(line ? [t(line)] : [])],
  };
}
