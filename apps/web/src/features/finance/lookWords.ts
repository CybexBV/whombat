/**
 * Plain words for live `look` reasons, bank-line notes, unedited bank-draft origins and *Edit draft*'s read-only item
 * labels (Whombat finance.md). Shared by To do, the Bank tab, the dossier screen, the Journal and *Edit draft*. Pure.
 */
import {
  type BankLineNote,
  DraftLookReason,
  type DraftReadyNote,
  type FinanceProposal,
  type ProposalItemInfo,
} from '@whombat/core';
import { formatFiscalYearLabel, invoiceNumberOfRef } from '@whombat/core/finance';

export type FinanceTranslate = (key: string, values?: Record<string, string | number>) => string;

export interface LookWordFormat {
  money?: (cents: number, currency?: string | null) => string;
  period?: (key: string) => string;
  day?: (date: string) => string;
  rate?: (rate: string) => string;
}

/** The formatters a screen's `useFinanceFormat` gives, as the look words take them: money, periods, days and rates. */
export function lookWordFormat(fmt: {
  money: (cents: number, currency?: string | null) => string;
  period: (key: string) => string;
  dayShort: (date: string) => string;
  rate?: (rate: string) => string;
}): LookWordFormat {
  return { money: fmt.money, period: fmt.period, day: fmt.dayShort, ...(fmt.rate ? { rate: fmt.rate } : {}) };
}

function fallbackMoney(cents: number, currency?: string | null): string {
  const code = (currency ?? 'EUR').toUpperCase();
  const abs = Math.abs(cents);
  const sign = cents < 0 ? '−' : '';
  const whole = abs % 100 === 0 ? String(abs / 100) : (abs / 100).toFixed(2);
  return code === 'EUR' ? `${sign}€${whole}` : `${sign}${code} ${whole}`;
}

function formatCents(cents: number, currency: string | null | undefined, fmt?: LookWordFormat): string {
  if (!fmt?.money) return fallbackMoney(cents, currency);
  const full = fmt.money(cents, currency);
  return cents % 100 === 0 ? full.replace(/[.,]00$/, '') : full;
}

/** Safely reads a structured `DraftLookReason` from a refusal's `details.reason`, or null if absent/unknown. */
export function parseDraftLookReason(value: unknown): DraftLookReason | null {
  const parsed = DraftLookReason.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** One plain sentence for a live `DraftLookReason`. */
export function lookReasonText(reason: DraftLookReason, t: FinanceTranslate, fmt?: LookWordFormat): string {
  const fmtPeriod = (p: string) => (fmt?.period ? fmt.period(p) : p);
  switch (reason.code) {
    case 'item_not_in_books':
      return t('fin.look.item_not_in_books');
    case 'item_not_open':
      return t('fin.look.item_not_open');
    case 'bank_line_mismatch':
      return t('fin.look.bank_line_mismatch');
    case 'draft_outdated':
      return t('fin.look.draft_outdated');
    case 'dossier_not_ready':
      return t('fin.look.dossier_not_ready');
    case 'business_stopped':
      return t('fin.look.business_stopped');
    case 'invoice_not_booked':
      return t('fin.look.invoice_not_booked');
    case 'own_account_line':
      return t(reason.hasStatements ? 'fin.look.own_account_line' : 'fin.look.own_account_line.fixIban', {
        account: reason.bankAccountName,
      });
    case 'another_draft_first':
      return t('fin.look.another_draft_first');
    case 'two_documents':
      return reason.documentCount === 2
        ? t('fin.look.two_documents')
        : t('fin.look.many_documents', { count: reason.documentCount });
    case 'batch_line':
      return t('fin.look.batch_line', { count: reason.transactionCount });
    case 'fee_names_party':
      return t('fin.look.fee_names_party', { party: reason.partyName });
    case 'other_counterparty_iban':
      return t('fin.look.other_counterparty_iban', { party: reason.counterpartyName });
    case 'pending_twin':
      return t('fin.look.pending_twin');
    case 'vat_unconfirmed':
      return t('fin.look.vat_unconfirmed');
    case 'vat_no_returns':
      return t('fin.look.vat_no_returns');
    case 'vat_sale_in_no_returns':
      return t(`fin.look.vat_sale_in_no_returns.${reason.vatScheme}`);
    case 'vat_eu_goods_threshold':
      return t('fin.look.vat_eu_goods_threshold');
    case 'vat_gross_in_returns':
      return t('fin.look.vat_gross_in_returns');
    case 'vat_credit_note_scheme':
      return t(`fin.look.vat_credit_note_scheme.${reason.why}`);
    case 'kor_threshold_crossed': {
      const values = {
        year: reason.effectiveFrom.slice(0, 4),
        limit: formatCents(reason.limit, 'EUR', fmt),
        before: formatCents(reason.turnoverBefore, 'EUR', fmt),
        sale: formatCents(reason.saleAmount, 'EUR', fmt),
        date: fmt?.day ? fmt.day(reason.effectiveFrom) : reason.effectiveFrom,
        entry: reason.crossingEntryNumber ?? '',
      };
      const how = reason.taxed ? 'taxed' : 'untaxed';
      if (reason.crossing === 'after') return t(`fin.look.kor_threshold_crossed.after_${how}`, values);
      if (reason.crossing === 'later') {
        return t(
          reason.crossingEntryNumber
            ? 'fin.look.kor_threshold_crossed.later'
            : 'fin.look.kor_threshold_crossed.laterDraft',
          values,
        );
      }
      return t(`fin.look.kor_threshold_crossed.${how}`, values);
    }
    case 'kor_ended_no_vat':
      return t('fin.look.kor_ended_no_vat', {
        date: fmt?.day ? fmt.day(reason.endedOn) : reason.endedOn,
      });
    case 'vat_credit_note_booking':
      return t(`fin.look.vat_credit_note_booking.${reason.why}`);
    case 'vat_before_returns':
      return t('fin.look.vat_before_returns');
    case 'vat_unity':
      return t('fin.look.vat_unity');
    case 'vat_cash_scheme':
      return t('fin.look.vat_cash_scheme');
    case 'transfer_already_booked':
      return t('fin.look.transfer_already_booked', {
        account: reason.bankAccountName,
        entry: reason.entryNumber,
      });
    case 'transfer_other_leg_booked':
      return t('fin.look.transfer_other_leg_booked');
    case 'other_counterparty_name':
      return t('fin.look.other_counterparty_name', { party: reason.counterpartyName });
    case 'same_amount_other_item':
      return t('fin.look.same_amount_other_item');
    case 'part_payment_unlinked':
      return t('fin.look.part_payment_unlinked');
    case 'overpayment_suspense':
      return t('fin.look.overpayment_suspense');
    case 'document_unbooked':
      return t('fin.look.document_unbooked');
    case 'invoice_booked_use_pays':
      return t('fin.look.invoice_booked_use_pays');
    case 'vat_not_eur':
      return t('fin.look.vat_not_eur');
    case 'vat_no_returns_answer':
      return t('fin.look.vat_no_returns_answer');
    case 'vat_period_before_start':
      return t('fin.look.vat_period_before_start');
    case 'vat_incomplete':
      return t('fin.look.vat_incomplete', { period: fmtPeriod(reason.period) });
    case 'vat_already_paid':
      return t('fin.look.vat_already_paid');
    case 'vat_amount_differs':
      return t('fin.look.vat_amount_differs', { period: fmtPeriod(reason.period) });
    case 'current_account_limit':
      return t('fin.look.current_account_limit', { limit: formatCents(reason.limit, reason.currency, fmt) });
    case 'payroll_exceeds_balance':
      return t('fin.look.payroll_exceeds_balance', { room: formatCents(reason.room, reason.currency, fmt) });
    case 'payroll_another_draft_first':
      return t('fin.look.payroll_another_draft_first');
    case 'payroll_period_paid':
      return t(`fin.look.payroll_period_paid.${reason.part}`);
    case 'payroll_period_exceeds':
      return t('fin.look.payroll_period_exceeds', { period: fmtPeriod(reason.period) });
    case 'same_purchase': {
      const values = {
        day: fmt?.day ? fmt.day(reason.lineDate) : reason.lineDate,
        kind: t(`fin.pair.kind.${reason.documentKind}`),
        party: reason.counterpartyName ?? '',
      };
      const asks = t(
        reason.counterpartyName ? 'fin.look.same_purchase' : 'fin.look.same_purchase.noParty',
        values,
      );
      return reason.canSame ? asks : `${asks} ${t('fin.look.same_purchase.byHand')}`;
    }
  }
}

/** One plain sentence for a non-blocking `DraftReadyNote` shown on `ready` drafts and in *Pays an invoice*. */
export function readyNoteText(note: DraftReadyNote, t: FinanceTranslate, fmt?: LookWordFormat): string {
  switch (note.code) {
    case 'unseen_account':
      if (note.side === 'payable') {
        return t(
          note.direction === 'to' ? 'fin.readyNote.unseen_supplier_to' : 'fin.readyNote.unseen_supplier_from',
        );
      }
      return t(
        note.direction === 'from' ? 'fin.readyNote.unseen_customer_from' : 'fin.readyNote.unseen_customer_to',
      );
    case 'current_account_balance': {
      const before = formatCents(Math.abs(note.before), note.currency, fmt);
      const after = formatCents(Math.abs(note.after), note.currency, fmt);
      const base =
        note.after > 0
          ? t('fin.readyNote.current_account_owe', { before, after })
          : note.after < 0
            ? t('fin.readyNote.current_account_owed', { before, after })
            : t('fin.readyNote.current_account_zero', { before, after });
      return note.interestNote ? `${base} · ${t('fin.readyNote.current_account_interest')}` : base;
    }
    case 'incoming_not_counted_vat':
      return t('fin.readyNote.incoming_not_counted_vat');
    case 'ecb_rate':
      // The ECB's rates are euros per unit: only books in euros take them.
      return t('fin.readyNote.ecb_rate', {
        currency: note.currency,
        rate: fmt?.rate ? fmt.rate(note.rate) : note.rate,
        date: fmt?.day ? fmt.day(note.date) : note.date,
      });
    case 'incidental_vat_return':
      return t('fin.readyNote.incidental_vat_return');
  }
}

/** One plain sentence for a live `BankLineNote`. */
export function bankLineNoteText(note: BankLineNote, lineAmount: number, t: FinanceTranslate): string {
  switch (note.code) {
    case 'before_start':
      return t(note.canChangeStartDate ? 'fin.lineNote.before_start.canChange' : 'fin.lineNote.before_start');
    case 'closed_period':
      return t('fin.lineNote.closed_period');
    case 'settled_reference':
      return t(lineAmount < 0 ? 'fin.lineNote.settled_out' : 'fin.lineNote.settled_in');
    case 'batch_line':
      return t('fin.lineNote.batch_line', { count: note.transactionCount });
    case 'own_account_transfer':
      return t('fin.lineNote.own_account_transfer', { account: note.bankAccountName });
    case 'transfer_already_booked':
      return t('fin.lineNote.transfer_already_booked', {
        account: note.bankAccountName,
        entry: note.entryNumber,
      });
    case 'other_business_account':
      return t('fin.lineNote.other_business_account', { business: note.administrationName });
    case 'missing_transit_role':
      return t(
        note.skipped ? 'fin.lineNote.missing_transit_role.skipped' : 'fin.lineNote.missing_transit_role',
      );
  }
}

/** The invoice number a draft's lines settle: the draft's own, else the open item one of its lines names. */
export function draftPaidInvoice(proposal: Pick<FinanceProposal, 'invoiceNumber' | 'lines'>): string | null {
  if (proposal.invoiceNumber) return proposal.invoiceNumber;
  // A document without a number has a `~` key, which names no number.
  return invoiceNumberOfRef(proposal.lines.find((l) => l.itemRef)?.itemRef);
}

/**
 * Subtitle under a bank-line draft on the Bank tab or To do from `origin` while unedited (`!edited && version === 1`),
 * and “changed by hand” once edited. Returns null when the box didn't send `origin` (below minor 36) or for an
 * unedited pre-A1 draft with `origin === null`, so callers keep their previous subtitle there.
 */
export function draftOriginSubtitle(
  proposal: Pick<FinanceProposal, 'origin' | 'edited' | 'version' | 'madeBy' | 'invoiceNumber' | 'lines'>,
  ctx: {
    place: 'bank' | 'todo';
    day?: string;
    assistant?: string;
    accountName?: string | null;
    paymentReference?: string | null;
    period?: (key: string) => string;
    /** The draft's business by name, for an answer that names it (“Money between me and {business}”). */
    business?: string | null | undefined;
    t: FinanceTranslate;
  },
): string | null {
  if (proposal.origin === undefined) return null;
  const {
    place,
    day = '',
    assistant = '',
    accountName,
    paymentReference,
    period: fmtPeriod,
    business,
    t,
  } = ctx;
  const unedited = !proposal.edited && proposal.version === 1;
  if (!unedited) {
    return place === 'todo' ? t('fin.todo.origin.edited', { day }) : t('fin.bank.origin.edited');
  }
  const origin = proposal.origin;
  if (!origin) return null;
  const withRef = (base: string) =>
    paymentReference ? `${base} · ${t('fin.ans.refLabel', { ref: paymentReference })}` : base;
  switch (origin.kind) {
    case 'match':
    case 'pays_item': {
      const number = draftPaidInvoice(proposal);
      if (place === 'todo') {
        return number
          ? t('fin.todo.paysInvoice', { day, number })
          : accountName
            ? t('fin.todo.origin.account', { day, account: accountName })
            : null;
      }
      if (origin.kind === 'pays_item' && origin.pairedBy === 'whombat') {
        return number ? t('fin.bank.origin.paired', { number }) : t('fin.bank.origin.pairedNoNumber');
      }
      return number ? t('fin.bank.origin.match', { number }) : t('fin.bank.origin.matchNoNumber');
    }
    case 'bank_fee':
      return place === 'todo'
        ? accountName
          ? t('fin.todo.origin.account', { day, account: accountName })
          : t('fin.todo.origin.bank_fee', { day })
        : t('fin.bank.origin.bank_fee');
    case 'own_transfer':
      return place === 'todo'
        ? t('fin.todo.origin.own_transfer', { day })
        : t('fin.bank.origin.own_transfer');
    case 'fallback':
      return place === 'todo' ? t('fin.todo.origin.fallback', { day }) : t('fin.bank.origin.fallback');
    case 'answer': {
      const wrap = (detail: string) =>
        place === 'todo' && day ? t('fin.todo.origin.answerDetail', { day, detail }) : detail;
      switch (origin.answer) {
        case 'own_transfer':
          return place === 'todo'
            ? accountName
              ? t('fin.todo.origin.account', { day, account: accountName })
              : t('fin.todo.origin.own_transfer', { day })
            : t('fin.bank.origin.own_transfer');
        case 'for_accountant':
          return place === 'todo'
            ? t('fin.todo.origin.for_accountant', { day })
            : t('fin.bank.origin.for_accountant');
        case 'decide_later':
          return place === 'todo'
            ? t('fin.todo.origin.decide_later', { day })
            : t('fin.bank.origin.decide_later');
        case 'vat':
          if (origin.vatPeriod) {
            const p = fmtPeriod ? fmtPeriod(origin.vatPeriod) : origin.vatPeriod;
            const label = [t('fin.ans.vat'), p, accountName].filter(Boolean).join(' · ');
            return wrap(withRef(label));
          }
          break;
        case 'vpb':
          if (origin.fiscalYear) {
            const fy = formatFiscalYearLabel(origin.fiscalYear);
            const label = [t('fin.ans.vpb'), fy, accountName].filter(Boolean).join(' · ');
            return wrap(withRef(label));
          }
          break;
        case 'payroll':
          if (origin.payroll) {
            const partLabel = t(`fin.ans.payroll.${origin.payroll.part}`);
            const p = fmtPeriod ? fmtPeriod(origin.payroll.period) : origin.payroll.period;
            const label = [partLabel, p, accountName].filter(Boolean).join(' · ');
            return wrap(withRef(label));
          }
          break;
        case 'money_to_you':
        case 'money_from_you': {
          const label = [t(`fin.ans.${origin.answer}`), accountName].filter(Boolean).join(' · ');
          return wrap(withRef(label));
        }
        case 'current_account': {
          const label = [
            t('fin.ans.current_account', { business: business || t('fin.ans.myBusiness') }),
            accountName,
          ]
            .filter(Boolean)
            .join(' · ');
          return wrap(label);
        }
        case 'receipt_lost':
        case 'no_receipt_kind': {
          const label = [t(`fin.ans.${origin.answer}`), accountName].filter(Boolean).join(' · ');
          return wrap(label);
        }
      }
      return place === 'todo'
        ? accountName
          ? t('fin.todo.origin.account', { day, account: accountName })
          : t('fin.todo.origin.answer', { day })
        : t('fin.bank.origin.answer');
    }
    case 'item_answer':
      return place === 'todo'
        ? t(`fin.todo.origin.item_answer.${origin.answer}`, { day })
        : t(`fin.bank.origin.item_answer.${origin.answer}`);
    case 'manual':
      if (proposal.madeBy === 'assistant') {
        return place === 'todo'
          ? t('fin.todo.origin.manualAssistant', { day, assistant })
          : t('fin.bank.origin.manualAssistant', { assistant });
      }
      return place === 'todo'
        ? t('fin.todo.origin.manualPerson', { day })
        : t('fin.bank.origin.manualPerson');
  }
}

/** Read-only item label for one receivables/payables line in *Edit draft*, or null when none applies. */
export function proposalItemLabel(
  item: ProposalItemInfo,
  isInvoiceDraft: boolean,
  t: FinanceTranslate,
): string | null {
  if (isInvoiceDraft) return null;
  if (!item.inBooks) return t('fin.edit.item.notInBooks');
  if (item.invoiceNumber && item.counterpartyName) {
    return t('fin.edit.item.paysOf', { number: item.invoiceNumber, party: item.counterpartyName });
  }
  if (item.invoiceNumber) return t('fin.edit.item.pays', { number: item.invoiceNumber });
  if (item.counterpartyName) return t('fin.edit.item.of', { party: item.counterpartyName });
  return null;
}
