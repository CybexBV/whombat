/**
 * A document's booking in plain words (Whombat finance.md; the redesign's document page): each line's account and
 * amount, the amount to pay or receive under a rule and named for the other party, who proposed it, the payment the
 * booking will be matched with, and the checks as chips. Change opens the draft's form; a line whose VAT waits has
 * Choose VAT. Without a draft yet it says what makes one: the fields looking right, the business, a rate. An invoice in
 * another currency is booked at the ECB's rate where the box has one, and a credit note linked to its invoice at the
 * invoice's rate, its rate shown and changeable on the draft (`DraftRate.tsx`); else the owner gives the rate, also when
 * the rate it would take can't book it (it comes to nothing), and the page says why. A rate the owner gave stays while
 * the box asks about the credit note's link: Looks right sends it, as they left it.
 */
import {
  useFinanceBankAccounts,
  useFinanceChange,
  useFinanceChart,
  useFinanceEntry,
  useFinancePeriods,
  useFinanceProposals,
} from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAccount,
  FinanceAdministration,
  FinanceBankLine,
  FinanceDossier,
  FinanceEcbRate,
  FinanceInvoiceRate,
  FinanceProposal,
  FinanceSuggestedRate,
  VatCode,
} from '@whombat/core';
import { api, type FinanceDossierAnswer } from '@whombat/core/contracts';
import {
  draftBooksNoInputVat,
  evidencedCountry,
  fiscalYearOf,
  isReverseCharge,
  monthOf,
  vatSchemeOn,
} from '@whombat/core/finance';
import { FINANCE_ECB_RATES_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { plainAccountName, useAccountNumbers } from './accountNames';
import { dossierHasUnconfirmedAi, receiptAiWaits } from './aiReadingModel';
import { DraftRateLine, EcbRateNote, InvoiceRateNote } from './DraftRate';
import { EditDraft } from './EditDraft';
import pg from './FinancePages.module.css';
import { type FinanceFormat, ibanGroups, useFinanceFormat } from './format';
import { bookingTotals, chooseVatLines, fxRateOf, rateFor, VAT_CHOICES } from './model';
import css from './Plain.module.css';
import { PlainDraftForm } from './PlainDraftForm';
import { bookedLines, checkChips, partyOf } from './pageModel';
import { ChoiceList, ChoiceOption, Dot, FinanceModal, fin, Refusal } from './parts';
import { readPlainDraft } from './plainDraft';

const f = api.finance;

/** The bank line that pays the document, and its draft or booking, as the box names it. */
export interface DossierPayment {
  bankLine: FinanceBankLine;
  proposal: FinanceProposal | null;
}

export function WhatGetsBooked({
  burrow,
  dossier,
  proposal,
  payment,
  admin,
  currency,
  ecbRate,
  invoiceRate,
  suggestedRate = null,
  rateRefused,
  startMonth,
  assistant,
  pending,
  onLooksRight,
  onTypeReceipt = null,
  arrivalAsked = false,
}: {
  burrow: string;
  dossier: FinanceDossier;
  proposal: FinanceProposal | null;
  payment: DossierPayment | null;
  admin?: Pick<FinanceAdministration, 'name' | 'startDate' | 'vatFiling' | 'vatSchemes'> | null;
  /** The business's own currency, which the booking's amounts are in. */
  currency: string | undefined;
  /** The ECB rate the document takes now, when it is in another currency and the box has one. */
  ecbRate: FinanceEcbRate | null;
  /** The rate a credit note linked to its invoice takes from it (named before the ECB's, which it may be too). */
  invoiceRate: FinanceInvoiceRate | null;
  /** One-tap suggested rate for a foreign receipt (linked bank line first, else stored ECB). */
  suggestedRate?: FinanceSuggestedRate | null;
  /** Why the rate it would take by itself can't book it: then it has neither, and the owner gives one. */
  rateRefused: FinanceDossierAnswer['rateRefused'];
  /** The month its fiscal year starts in, which the months are read by. */
  startMonth: number | undefined;
  assistant: string;
  pending: boolean;
  /** The fields are right: Whombat makes the draft, at the owner's rate when they give one. */
  onLooksRight: (fxRate?: string) => void;
  /**
   * Opens *Type receipt*: what a receipt nobody typed yet offers instead of *Looks right* (its VAT follows the form), and
   * where a receipt's AI suggestion is checked and confirmed.
   */
  onTypeReceipt?: (() => void) | null;
  /** The page asks when the invoice arrived: booking waits for the answer. */
  arrivalAsked?: boolean;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  // Change opens the plain form first when the booking reads plainly, else (or on request) the line editor.
  const [changing, setChanging] = useState<'plain' | 'lines' | null>(null);
  const numbers = useAccountNumbers();
  // The draft as it was when Choose VAT opened, and its line there: a newer draft makes the save stale.
  const [vatLine, setVatLine] = useState<{ proposal: FinanceProposal; index: number } | null>(null);
  const adminId = dossier.administrationId;
  const accounts = useFinanceChart(burrow, proposal ? adminId : null);
  const periods = useFinancePeriods(
    adminId && proposal
      ? {
          params: { burrow, administrationId: adminId },
          query: { year: fiscalYearOf(proposal.entryDate, startMonth ?? 1) },
        }
      : null,
  );
  const entry = useFinanceEntry(proposal?.entryId ? { params: { burrow, entryId: proposal.entryId } } : null);
  // Without a draft, the last one the owner turned down says why.
  const rejected = useFinanceProposals(
    proposal ? null : { params: { burrow }, query: { dossierId: dossier.id, status: 'rejected', limit: 1 } },
  );
  const lastRejected = rejected.data?.proposals[0] ?? null;
  // Saying the fields are right again hands a ready dossier to booking, which drafts it anew: after the owner rejected
  // its draft, or reversed its entry.
  const propose = useFinanceChange(burrow, f.dossiersAct);
  const beforeStartWait =
    !proposal &&
    !!admin?.startDate &&
    !!dossier.fields.issueDate &&
    dossier.fields.issueDate < admin.startDate;
  const canPropose =
    !beforeStartWait &&
    dossier.status === 'ready' &&
    !!adminId &&
    (!proposal || proposal.status === 'posted');
  // An invoice in another currency than the books' is booked at the ECB's rate where the box has one, a credit note
  // linked to its invoice at the invoice's (an ECB rate too, then, but the invoice's), else at a rate only the owner
  // gives.
  const invoiceCurrency = dossier.fields.currency;
  const foreign = !!invoiceCurrency && !!currency && invoiceCurrency !== currency;
  const atInvoice = foreign && invoiceRate?.currency === invoiceCurrency;
  const atEcb = foreign && !atInvoice && ecbRate?.currency === invoiceCurrency;
  const [fxText, setFxText] = useState('');
  const fxRate = fxRateOf(fxText);
  // After the owner turned down a draft at the rate the document takes, the booking may be proposed at their own rate
  // instead, which is then theirs.
  const ownOffered = (atEcb || atInvoice) && !!lastRejected;
  const ownRate = foreign && ((!atEcb && !atInvoice) || ownOffered) ? fxRate : null;
  const rateChangeOn = protocolAtLeast(useSessionProtocol(), FINANCE_ECB_RATES_MINOR);
  // While the box asks about a credit note's link, the rate the owner proposed it at stays with the question: they
  // change it or leave it, and Looks right sends it.
  const rateAsked =
    rateChangeOn &&
    foreign &&
    dossier.status === 'needs_review' &&
    dossier.questions.some((q) => q.status === 'open' && q.reason === 'credit_link');
  const party = partyOf(dossier) ?? t('fin.docs.unnamed');
  const chips = checkChips(dossier.checks, { arrivalAsked });
  // The business comes first: until it is chosen nothing else on the page moves the document on.
  const asksBusiness = !adminId || dossier.routing?.decision === 'ask';

  const proposeButton = canPropose ? (
    <button
      type="button"
      className={cx(fin.btn, fin.small)}
      data-propose=""
      disabled={
        propose.isPending ||
        (foreign && !atEcb && !atInvoice && !fxRate) ||
        (ownOffered && !!fxText.trim() && !fxRate)
      }
      onClick={() =>
        propose.mutate({
          params: { dossierId: dossier.id },
          body: {
            action: 'ready',
            expectedVersion: dossier.version,
            ...(ownRate ? { fxRate: ownRate } : {}),
          },
        })
      }
    >
      {t('fin.dos.propose')}
    </button>
  ) : null;
  const rateInput = (from: string, base: string) => (
    <div className={fin.fld}>
      <label htmlFor={`fin-fx-${dossier.id}`}>{t('fin.dos.fxRate', { currency: from, base })}</label>
      <input
        id={`fin-fx-${dossier.id}`}
        className={cx(fin.inp, fin.inpMono)}
        inputMode="decimal"
        value={fxText}
        onChange={(e) => setFxText(e.target.value)}
      />
    </div>
  );
  const rateField =
    canPropose && foreign && (atEcb || atInvoice) && currency ? (
      <>
        {atEcb && ecbRate ? <EcbRateNote ecbRate={ecbRate} base={currency} /> : null}
        {atInvoice && invoiceRate ? <InvoiceRateNote invoiceRate={invoiceRate} base={currency} /> : null}
        {ownOffered ? (
          <div className={fin.form} data-fx-rate="own">
            <p className={cx(fin.txt, fin.full)}>{t('fin.dos.fx.ownAfterReject')}</p>
            {rateInput(invoiceCurrency, currency)}
          </div>
        ) : null}
      </>
    ) : canPropose && foreign && currency ? (
      <div
        className={fin.form}
        data-fx-rate=""
        data-suggested-rate={
          !atEcb && !atInvoice && suggestedRate?.currency === invoiceCurrency
            ? suggestedRate.source
            : undefined
        }
      >
        <p className={cx(fin.txt, fin.full)} data-rate-refused={rateRefused ?? undefined}>
          {rateRefused
            ? t(rateRefused === 'fx_too_small' ? 'fin.dos.fx.autoTooSmall' : 'fin.dos.fx.autoTooLarge', {
                currency: invoiceCurrency,
                base: currency,
              })
            : suggestedRate && suggestedRate.currency === invoiceCurrency
              ? suggestedRate.source === 'bank_line'
                ? t('fin.dos.fx.bankTookHint', { amount: fmt.money(suggestedRate.bankAmount, currency) })
                : t('fin.dos.fx.ecbSuggestionHint', { currency: invoiceCurrency, base: currency })
              : t('fin.dos.fxNeeded', { currency: invoiceCurrency, base: currency })}
        </p>
        {suggestedRate && suggestedRate.currency === invoiceCurrency ? (
          <div className={fin.full}>
            <button
              type="button"
              className={cx(fin.btn, fin.small, fin.primary, fin.todoBtnWrap)}
              data-use-suggested-rate={suggestedRate.source}
              disabled={propose.isPending}
              onClick={() =>
                propose.mutate({
                  params: { dossierId: dossier.id },
                  body: {
                    action: 'ready',
                    expectedVersion: dossier.version,
                    fxRate: suggestedRate.rate,
                  },
                })
              }
            >
              {suggestedRate.source === 'bank_line'
                ? t('fin.dos.fx.useBankSuggestion', {
                    currency: suggestedRate.currency,
                    rate: fmt.rateIn(suggestedRate.rate, currency),
                  })
                : t('fin.dos.fx.useEcbSuggestion', {
                    date: fmt.dayShort(suggestedRate.date),
                    currency: suggestedRate.currency,
                    rate: fmt.rateIn(suggestedRate.rate, currency),
                  })}
            </button>
          </div>
        ) : null}
        {rateInput(invoiceCurrency, currency)}
      </div>
    ) : null;
  const tail = (
    <>
      {payment ? <PaymentRow burrow={burrow} dossier={dossier} payment={payment} fmt={fmt} /> : null}
      {chips.length ? (
        <>
          {/* Before a booking exists the checks are what was read from the document, not a booking's pass. */}
          {proposal ? null : (
            <p className={css.facts} data-finance-facts="">
              {t(dossier.kind === 'receipt' ? 'fin.plain.readReceipt' : 'fin.plain.readInvoice')}
            </p>
          )}
          <ul className={pg.chips} aria-label={t('fin.dos.checks')} data-finance-checks="">
            {chips.map((c) => (
              <li key={c.id} data-check={c.ok ? (proposal ? 'ok' : 'fact') : 'warn'} data-check-id={c.id}>
                <Dot tone={c.ok ? (proposal ? 'ok' : 'off') : 'warn'} />
                {t(c.key)}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </>
  );

  if (!proposal) {
    const waits = dossier.status === 'needs_review';
    const needsAiConfirm = dossierHasUnconfirmedAi(dossier);
    // A receipt's AI suggestion is confirmed in Type receipt, with its own questions: never by a yes here.
    const typeReceipt = needsAiConfirm && receiptAiWaits(dossier) ? onTypeReceipt : null;
    return (
      <section className={fin.card} data-finance-booking="none">
        <div className={fin.ch}>
          <h3>{t('fin.dos.gets')}</h3>
          {proposeButton ? <div className={fin.chRight}>{proposeButton}</div> : null}
        </div>
        {waits && asksBusiness ? (
          <p className={cx(fin.txt, fin.pad, fin.muted)} data-waits-business="">
            {t('fin.dos.noBooking')}
          </p>
        ) : waits && onTypeReceipt && dossier.typeFirst && !typeReceipt ? (
          <div className={pg.waits}>
            <p>{t('fin.rc.typeFirst')}</p>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-type-receipt-first=""
              onClick={onTypeReceipt}
            >
              {t('fin.rc.type')}
            </button>
          </div>
        ) : waits ? (
          <>
            {rateAsked && currency ? (
              <div className={fin.form} data-fx-rate="asked">
                <p className={cx(fin.txt, fin.full)}>{t('fin.dos.fx.withQuestion')}</p>
                {rateInput(invoiceCurrency, currency)}
              </div>
            ) : null}
            <div className={pg.waits}>
              <p>
                {t(
                  typeReceipt
                    ? 'fin.ai.waitsReceipt'
                    : needsAiConfirm
                      ? 'fin.ai.waitsConfirm'
                      : 'fin.dos.gets.waits',
                )}
              </p>
              {typeReceipt ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  data-ai-type-receipt=""
                  onClick={typeReceipt}
                >
                  {t('fin.rc.type')}
                </button>
              ) : (
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  data-looks-right=""
                  disabled={pending || (rateAsked && !!fxText.trim() && !fxRate)}
                  onClick={() => onLooksRight(rateAsked && fxRate ? fxRate : undefined)}
                >
                  {t(needsAiConfirm ? 'fin.ai.confirmFields' : 'fin.dos.looksRight')}
                </button>
              )}
            </div>
          </>
        ) : (
          <>
            {lastRejected ? (
              <p className={cx(fin.txt, fin.pad)} data-rejected={lastRejected.id}>
                {lastRejected.rejectReason
                  ? t('fin.dos.rejectedWhy', { reason: lastRejected.rejectReason })
                  : t('fin.dos.rejected')}
              </p>
            ) : null}
            {rateField}
            {beforeStartWait && admin ? (
              <p className={cx(fin.txt, fin.pad, fin.muted)} data-before-start-wait="">
                {t('fin.dos.beforeStartCantBook', { business: admin.name, date: fmt.day(admin.startDate) })}
              </p>
            ) : canPropose ? (
              lastRejected || foreign ? null : (
                <p className={cx(fin.txt, fin.pad, fin.muted)}>{t('fin.dos.noDraft')}</p>
              )
            ) : (
              <p className={cx(fin.txt, fin.pad, fin.muted)}>
                {adminId ? t('fin.dos.noProposal') : t('fin.dos.noBooking')}
              </p>
            )}
          </>
        )}
        <Refusal error={propose.error} />
        {tail}
      </section>
    );
  }

  const chart = accounts.data?.accounts ?? [];
  const lines = bookedLines(proposal.lines, chart);
  const draftNoInputVat = admin
    ? draftBooksNoInputVat({
        creditedBooking: proposal.creditedBooking,
        schemeOnDay: vatSchemeOn(admin.vatSchemes, proposal.entryDate, admin.vatFiling),
      })
    : false;
  const suspense = chart.find((a) => a.role === 'suspense')?.code ?? null;
  // The plain form takes a simple booking in the books' own currency, on a day with VAT returns. One whose VAT
  // depends on how the business files VAT (KOR, exempt, a scheme that changed) is changed line by line: the plain
  // choices could split off VAT this business can't claim back.
  const vatSchemeQuestion = (proposal.lookReasons ?? []).some(
    (r) => r.code.startsWith('vat_') || r.code.startsWith('kor_'),
  );
  const plain =
    proposal.status === 'draft' && chart.length > 0 && !draftNoInputVat && !vatSchemeQuestion
      ? readPlainDraft(proposal, chart, suspense)
      : null;
  const month = monthOf(proposal.entryDate);
  const period = periods.data?.periods.find((p) => p.period === month);
  const totals = bookingTotals(proposal.lines);
  const made =
    proposal.madeBy === 'rule'
      ? t('fin.dos.gets.rule', { party })
      : proposal.madeBy === 'assistant'
        ? t('fin.dos.gets.assistant', { assistant })
        : proposal.madeBy === 'person'
          ? t('fin.dos.gets.person')
          : t('fin.dos.gets.whombat');
  const when = t(period?.status === 'closed' ? 'fin.dos.bookingClosed' : 'fin.dos.bookingOpen', {
    date: fmt.dayShort(proposal.entryDate),
    month: fmt.monthOnly(month),
  });
  const draft = proposal.status === 'draft';
  return (
    <section className={fin.card} data-finance-booking={proposal.status}>
      <div className={fin.ch}>
        <div>
          <h3>{t('fin.dos.gets')}</h3>
          <small data-made-by={proposal.madeBy}>
            {made} · {when}
          </small>
        </div>
        <div className={fin.chRight}>
          {draft ? (
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-change-booking={plain ? 'plain' : 'lines'}
              onClick={() => setChanging(plain ? 'plain' : 'lines')}
            >
              {t('fin.change')}
            </button>
          ) : null}
          {proposeButton}
        </div>
      </div>
      <div className={pg.book}>
        {lines.map((l, i) => (
          <div
            key={l.index}
            className={cx(pg.bl, l.item && lines[i - 1] && !lines[i - 1]?.item && pg.blItem)}
            data-booked-line={l.code}
            data-item={l.item ?? undefined}
          >
            {numbers ? <span className={pg.blCode}>{l.code}</span> : null}
            <span className={pg.blName}>
              {l.item === 'pay'
                ? t('fin.dos.gets.toPay', { party })
                : l.item === 'receive'
                  ? t('fin.dos.gets.toReceive', { party })
                  : numbers
                    ? l.name
                    : plainAccountName(l, (k) => t(k as never))}
              {l.review && draft ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  data-choose-vat={l.index}
                  onClick={() => setVatLine({ proposal, index: l.index })}
                >
                  {t('fin.dos.chooseVat')}
                </button>
              ) : null}
            </span>
            <span className={pg.blAmount}>{fmt.money(l.amount, currency)}</span>
          </div>
        ))}
        {totals.balanced ? null : (
          <div className={cx(pg.bl, pg.blItem)} data-unbalanced="">
            {numbers ? <span className={pg.blCode} /> : null}
            <span className={cx(pg.blName, fin.warnText)}>
              <Dot tone="warn" />
              {t('fin.unbalanced')}
            </span>
            <span className={pg.blAmount}>
              {fmt.money(totals.debit, currency)} · {fmt.money(totals.credit, currency)}
            </span>
          </div>
        )}
      </div>
      {proposal.problems.length ? (
        <ul className={fin.problems} data-problems="">
          {proposal.problems.map((p) => (
            <li key={p}>{t(`fin.problem.${p}`)}</li>
          ))}
        </ul>
      ) : null}
      <DraftRateLine
        burrow={burrow}
        proposal={proposal}
        base={currency}
        ecbRate={ecbRate}
        suggestedRate={suggestedRate}
        canChange={rateChangeOn}
      />
      {proposal.status === 'posted' && entry.data ? (
        <p className={cx(fin.txt, fin.pad, fin.muted)}>
          {t('fin.dos.booked', { n: entry.data.entry.number })}
        </p>
      ) : null}
      {rateField}
      {proposeButton ? <Refusal error={propose.error} /> : null}
      {tail}
      {changing === 'plain' && plain ? (
        <PlainDraftForm
          burrow={burrow}
          proposal={proposal}
          draft={plain}
          accounts={chart}
          country={evidencedCountry(dossier.fields.supplier, null)}
          currency={currency}
          onLines={() => setChanging('lines')}
          onClose={() => setChanging(null)}
        />
      ) : changing ? (
        <EditDraft
          burrow={burrow}
          proposal={proposal}
          currency={currency}
          admin={admin}
          onClose={() => setChanging(null)}
        />
      ) : null}
      {vatLine !== null ? (
        <ChooseVat
          burrow={burrow}
          proposal={vatLine.proposal}
          index={vatLine.index}
          accounts={chart}
          noInputVat={draftBooksNoInputVat({
            creditedBooking: vatLine.proposal.creditedBooking,
            schemeOnDay: admin
              ? vatSchemeOn(admin.vatSchemes, vatLine.proposal.entryDate, admin.vatFiling)
              : null,
          })}
          base={currency ?? null}
          onClose={() => setVatLine(null)}
        />
      ) : null}
    </section>
  );
}

/**
 * The bank line that pays the document: when it went, how much from which of the business's accounts, and whether it
 * is booked, matched once the invoice is approved, or booked after it.
 */
function PaymentRow({
  burrow,
  dossier,
  payment,
  fmt,
}: {
  burrow: string;
  dossier: FinanceDossier;
  payment: DossierPayment;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const line = payment.bankLine;
  const banks = useFinanceBankAccounts({
    params: { burrow },
    query: { administrationId: line.administrationId },
  });
  const iban = banks.data?.bankAccounts.find((a) => a.id === line.bankAccountId)?.iban;
  const amount = fmt.money(line.amount, line.currency);
  const where = iban
    ? t(line.amount < 0 ? 'fin.dos.paid.from' : 'fin.dos.paid.into', { amount, iban: ibanGroups(iban) })
    : amount;
  const state =
    payment.proposal?.status === 'posted'
      ? t('fin.dos.paid.booked')
      : payment.proposal
        ? t('fin.dos.paid.match')
        : t('fin.dos.paid.waits');
  return (
    <div className={pg.pay} data-payment={line.id}>
      <div>
        <b>
          {t(dossier.status === 'booked' ? 'fin.dos.paid.on' : 'fin.dos.paid.earlier', {
            date: fmt.dayShort(line.bookingDate),
          })}
        </b>
        <small>
          {where} · {state}
        </small>
      </div>
      <Dot tone="ok" />
    </div>
  );
}

/**
 * The VAT of a draft's line Whombat couldn't decide on, chosen by the owner and saved on the draft. Under reverse
 * charge on a purchase the VAT the owner charges themselves comes in beside the line; when the invoice shows no rate
 * above 0%, the owner says which (the general rate first).
 */
function ChooseVat({
  burrow,
  proposal,
  index,
  accounts,
  noInputVat,
  base,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  index: number;
  accounts: readonly FinanceAccount[];
  noInputVat: boolean;
  /** The books' currency: a purchase in another one gets its reverse-charge pair in its own currency too. */
  base: string | null;
  onClose: () => void;
}) {
  const { t } = useFinanceFormat();
  const update = useFinanceChange(burrow, f.proposalsUpdate);
  const [code, setCode] = useState<VatCode | null>(null);
  const [ownRate, setOwnRate] = useState('21');
  const rate = proposal.lines[index]?.vatRate ?? null;
  const asked =
    code && isReverseCharge(code)
      ? chooseVatLines(proposal.lines, index, code, accounts, null, noInputVat, base)
      : null;
  const needsRate = !!asked && !asked.ok && asked.missing.includes('rate');
  const chosen = code
    ? chooseVatLines(proposal.lines, index, code, accounts, ownRate, noInputVat, base)
    : null;
  const noAccount = !!chosen && !chosen.ok && chosen.missing.some((m) => m.startsWith('role:'));
  const unchanged = !!chosen && !chosen.ok && chosen.missing.includes('unchanged');
  return (
    <FinanceModal onClose={onClose} title={t('fin.q.unknown_vat')} width="lg">
      <form
        className={cx(fin.modalBody, fin.vatGrid)}
        onSubmit={(e) => {
          e.preventDefault();
          if (!chosen?.ok) return;
          update.mutate(
            {
              params: { proposalId: proposal.id },
              body: { expectedVersion: proposal.version, lines: chosen.lines },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <ChoiceList label={t('fin.q.unknown_vat')} flush>
          {VAT_CHOICES.map((c) => (
            <ChoiceOption
              key={c}
              name={`vat-${proposal.id}-${index}`}
              checked={code === c}
              onChoose={() => setCode(c)}
            >
              {t(`fin.vat.${c}`, { rate: rateFor(c, rate) ?? '' })}
            </ChoiceOption>
          ))}
        </ChoiceList>
        {needsRate ? <p className={cx(fin.txt, fin.small13)}>{t('fin.dos.reverseRate')}</p> : null}
        {needsRate ? (
          <ChoiceList label={t('fin.dos.reverseRate')} flush>
            {(['21', '9'] as const).map((r) => (
              <ChoiceOption
                key={r}
                name={`vat-rate-${proposal.id}-${index}`}
                checked={ownRate === r}
                onChoose={() => setOwnRate(r)}
              >
                {t(r === '21' ? 'fin.vat.nl_high' : 'fin.vat.nl_low', { rate: r })}
              </ChoiceOption>
            ))}
          </ChoiceList>
        ) : null}
        {noAccount ? <p className={fin.formError}>{t('fin.dos.reverseNoAccount')}</p> : null}
        {unchanged ? (
          <p className={fin.formError} data-vat-unchanged="">
            {t('fin.dos.vatUnchanged')}
          </p>
        ) : null}
        <Refusal error={update.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="submit"
            className={cx(fin.btn, fin.primary)}
            disabled={!chosen?.ok || update.isPending}
          >
            {update.isPending ? t('fin.saving') : t('fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
