/**
 * The receipt form (Whombat docs/decisions/finance.md, receipts with their payment): what a receipt prints, typed by
 * the owner (`finance.receiptType`). From a money-out bank line (*Add receipt*) it first lists the business's open
 * receipts of the line's amount, one tap paying one as *Pays an invoice* does, and below them a new receipt: its photo
 * or PDF goes up as a receipt in the line's business (a photo without its metadata), and saving drafts the receipt
 * and the line's payment of it together; when the receipt's draft can't be made yet, the form says the payment follows
 * once it is. For a business that reads photos with AI, the photo goes up as soon as it is picked and the form fills in
 * from what AI read when that arrives, each such field marked AI's until the owner changes or saves it; typing goes on
 * meanwhile. What AI read belongs to that photo: another photo clears it (what the owner typed stays), and a photo
 * cancelled or replaced before saving is dropped with its reading, so it doesn't wait in To do. The bank line's total
 * and day stay as they are. From a receipt document (*Type receipt*) it types that document's receipt, in its own
 * currency, with what AI read filled in: this form is where a receipt's AI suggestion is confirmed.
 *
 * From a payment whose invoice is missing (*Add the invoice*) the same form asks for the invoice: first the documents
 * already in Finance that could be it (its reference, or its amount from its supplier), the owner choosing when two
 * could be; then a new one, an e-invoice or PDF going up as an invoice in the payment's business and a photo typed as a
 * receipt here. The card follows an invoice it sent up: what Whombat read, how it fits the payment, and once it is
 * booked the payment's tap to pay it. Nothing is paired or booked without the owner's press.
 */

import {
  type InvoiceUploadStep,
  invoiceFit,
  invoiceUploadStep,
  likelyInvoices,
  type PaymentClues,
} from '@whombat/client/finance/payments';
import {
  financeFileSource,
  INVOICE_FILE_ACCEPT,
  invoiceFileAllowed,
  RECEIPT_FILE_ACCEPT,
  receiptFileAllowed,
} from '@whombat/client/finance/photo';
import {
  type FinanceUploaded,
  useFinanceBankPayItems,
  useFinanceChange,
  useFinanceDocument,
  useFinanceDossier,
  useFinanceUpload,
} from '@whombat/client/finance/react';
import { useSessionProtocol, useWhombat } from '@whombat/client/react';
import {
  type BankPayItemChoice,
  FINANCE_DOCUMENT_MAX_BYTES,
  type FinanceAdministration,
  type FinanceAiReadState,
  type FinanceDossier,
  type ReceiptPaidWith,
  type ReceiptRate,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { bankLineName, CURRENCY_EXPONENTS } from '@whombat/core/finance';
import {
  FINANCE_AI_READING_MINOR,
  FINANCE_DOCUMENT_GUESSES_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import {
  keptReceiptSuggestion,
  receiptAiPrefill,
  receiptCurrencyChanged,
  receiptFormCleared,
  receiptKeyOf,
  receiptSuggestionArrived,
} from './aiReadingModel';
import type { FinanceFormat } from './format';
import { BusinessSelect, DossierLink, FinanceModal, fin, Notice, Refusal, useRefusalWords } from './parts';
import css from './ReceiptModal.module.css';
import {
  changeReceiptForm,
  RECEIPT_BOUGHT,
  RECEIPT_PROBLEM_KEY,
  RECEIPT_RATES,
  type ReceiptBankLine,
  type ReceiptForm,
  readReceiptForm,
  receiptFormFrom,
  receiptOutcomeKey,
  receiptQuestions,
} from './receiptModel';
import { useReviewSearch } from './reviewSearch';

import { isPhotoFile } from './uploadPurpose';
import { useUploadedInvoice } from './useUploadedInvoice';

const f = api.finance;

export function ReceiptModal({
  burrow,
  bankLine,
  invoice,
  dossierId,
  admin,
  admins,
  fmt,
  onClose,
}: {
  burrow: string;
  /** *Add receipt* on this money-out line. */
  bankLine?: ReceiptBankLine | undefined;
  /** *Add the invoice* on that line instead: `from` is the supplier Whombat expects it from. */
  invoice?: { from: string | null } | undefined;
  /** *Type receipt* on this receipt document. */
  dossierId?: string | undefined;
  /** The business the receipt is in, when known. */
  admin?: FinanceAdministration | undefined;
  /** Every business, to pick one for a receipt that waits for its business. */
  admins?: readonly FinanceAdministration[] | undefined;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const read = useFinanceDossier(dossierId ? { params: { burrow, dossierId } } : null);
  const dossier = read.data?.dossier;
  return (
    <FinanceModal
      title={t(bankLine ? (invoice ? 'fin.inv.title' : 'fin.rc.title.add') : 'fin.rc.title.type')}
      onClose={onClose}
      width="md"
    >
      {bankLine ? (
        <LineReceipt
          burrow={burrow}
          bankLine={bankLine}
          invoice={invoice}
          admin={admin}
          fmt={fmt}
          onClose={onClose}
        />
      ) : dossier ? (
        <DossierReceipt
          burrow={burrow}
          dossier={dossier}
          admin={admin ?? admins?.find((a) => a.id === dossier.administrationId)}
          admins={admins ?? []}
          fmt={fmt}
          onClose={onClose}
        />
      ) : (
        <Refusal error={read.error} />
      )}
    </FinanceModal>
  );
}

/**
 * *Add receipt* on a bank line: the receipts it may pay, then a new one. As *Add the invoice* (`invoice`): the documents
 * that could be its invoice, then a new one, an invoice file followed in place and a photo typed as a receipt.
 */
function LineReceipt({
  burrow,
  bankLine,
  invoice,
  admin,
  fmt,
  onClose,
}: {
  burrow: string;
  bankLine: ReceiptBankLine;
  invoice?: { from: string | null } | undefined;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const refusal = useRefusalWords();
  // A receipt is only one of the line's amount; an invoice may be any open item the payment could pay.
  const choices = useFinanceBankPayItems({
    params: { burrow, bankLineId: bankLine.id },
    query: invoice ? {} : { receipts: true },
  });
  // The payment as the clues an invoice is checked against, kept while the owner looks or adds one.
  const clues: PaymentClues = {
    amount: bankLine.amount,
    currency: bankLine.currency,
    counterpartyName: bankLine.counterpartyName,
    description: bankLine.description,
    expectedName: invoice?.from ?? null,
  };
  // An invoice file sent up from here: followed in this card until the owner closes it or picks another file.
  const [sentInvoice, setSentInvoice] = useState<{ sent: FinanceUploaded | null } | null>(null);
  const invoicePick = useRef<File | null>(null);
  const pay = useFinanceChange(burrow, f.bankPayItem);
  const type = useFinanceChange(burrow, f.receiptType);
  const { upload } = useFinanceUpload(burrow);
  // The picked file as it goes up (a photo cleaned, or drawn again as JPEG), made when it is picked.
  const [file, setFile] = useState<ReturnType<typeof financeFileSource> | null>(null);
  const picked = useRef<ReturnType<typeof financeFileSource> | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // Saved, but the receipt's draft isn't made yet: its payment follows once it is.
  const [follows, setFollows] = useState(false);
  // With AI reading on for the line's business, the photo goes up when picked, so its reading starts while the owner
  // types; the form fills in from it when it arrives.
  const aiOn =
    protocolAtLeast(useSessionProtocol(), FINANCE_AI_READING_MINOR) && admin?.aiReading?.enabled === true;
  const [early, setEarly] = useState<{
    source: ReturnType<typeof financeFileSource>;
    uploadId: string;
    documentId: string;
  } | null>(null);
  // Keep the in-flight early upload promise so Save awaits it instead of uploading the same photo twice.
  const earlyUpload = useRef<{
    source: ReturnType<typeof financeFileSource>;
    promise: Promise<{ uploadId: string; documentId: string } | null>;
  } | null>(null);
  // What AI read counts only for the photo picked now: a late answer for an earlier one is never shown.
  const photo = early && early.source === file ? early : null;
  const docRead = useFinanceDocument(photo ? { params: { burrow, documentId: photo.documentId } } : null);
  const earlyDossierId = docRead.data?.dossierIds[0] ?? null;
  const dossierRead = useFinanceDossier(
    earlyDossierId ? { params: { burrow, dossierId: earlyDossierId } } : null,
  );
  const aiRead = photo ? (dossierRead.data?.dossier.aiRead ?? null) : null;
  // A photo sent up early and not saved goes when the owner picks another or leaves the form, with its reading, so no
  // loose receipt waits in To do. Drops run one after another, before the next upload (the same file may come again).
  const { client } = useWhombat();
  const dropping = useRef<Promise<unknown>>(Promise.resolve());
  const saved = useRef(false);
  const left = useRef(early);
  left.current = early;
  // The upload is named: the same file sent up again (or already in To do) is the same document, and only what this
  // form sent up goes.
  const dropEarly = (sent: { uploadId: string; documentId: string }) => {
    if (saved.current) return;
    dropping.current = dropping.current.then(() =>
      client
        .request(f.receiptDropEarly, {
          params: { burrow, documentId: sent.documentId },
          body: { uploadId: sent.uploadId },
        })
        .catch(() => null),
    );
  };
  const dropOnLeave = useRef(dropEarly);
  dropOnLeave.current = dropEarly;
  useEffect(
    () => () => {
      picked.current = null;
      if (left.current) dropOnLeave.current(left.current);
    },
    [],
  );
  const data = choices.data;
  const party = bankLineName(bankLine) ?? t('fin.bank.unknownWho');
  const open = (data?.items ?? []).filter((i) => i.takenByDraft === null);
  const shown = invoice ? likelyInvoices(open, clues) : { likely: open, ask: false };
  const items = shown.likely;

  const pick = (item: BankPayItemChoice) => {
    if (!data || pay.isPending) return;
    pay.mutate(
      {
        params: { bankLineId: bankLine.id },
        body: {
          itemRef: item.itemRef,
          side: item.side,
          dossierId: item.dossierId,
          applied: item.applied,
          open: item.open,
          replacesDraft: data.currentDraft,
        },
      },
      { onSuccess: onClose },
    );
  };

  const choose = (next: File | null) => {
    setFile(null);
    setFileProblem(null);
    picked.current = null;
    earlyUpload.current = null;
    invoicePick.current = null;
    if (early) {
      dropEarly(early);
      setEarly(null);
    }
    if (!next) return;
    // As *Add the invoice*, an e-invoice or PDF is read as an invoice in the payment's business; a photo is typed below.
    if (invoice && !isPhotoFile(next)) {
      if (!invoiceFileAllowed(next.name, next.type)) return setFileProblem(t('fin.inv.fileWrong'));
      return sendInvoice(next);
    }
    if (!receiptFileAllowed(next.name, next.type)) return setFileProblem(t('fin.rc.fileWrong'));
    // A photo this browser can't draw (HEIC outside Safari) is refused now, before the receipt is typed.
    const source = financeFileSource(next);
    picked.current = source;
    source.catch(() => {
      if (picked.current === source) setFileProblem(t('fin.err.unsupported_photo'));
    });
    setFile(source);
    if (aiOn) uploadEarly(source);
  };

  // The invoice goes up with the payment's business as its hint; the card then follows it. The same file sent again is
  // the document Finance has, so it is never booked twice.
  const sendInvoice = (next: File) => {
    if (next.size > FINANCE_DOCUMENT_MAX_BYTES) return setFileProblem(t('fin.err.too_large'));
    invoicePick.current = next;
    setError(null);
    setSentInvoice({ sent: null });
    financeFileSource(next)
      .then((source) => upload(source, { purpose: 'dossier', administrationId: bankLine.administrationId }))
      .then(
        (sent) => {
          if (invoicePick.current === next) setSentInvoice({ sent });
        },
        (e) => {
          if (invoicePick.current !== next) return;
          setSentInvoice(null);
          setFileProblem(refusal(e));
        },
      );
  };

  // The picked photo goes up at once, so its reading starts; saving awaits this upload and only retries if it failed.
  const uploadEarly = (source: ReturnType<typeof financeFileSource>) => {
    const promise = (async (): Promise<{ uploadId: string; documentId: string } | null> => {
      const chunks = await source.catch(() => null);
      if (!chunks || picked.current !== source) return null;
      setError(null);
      try {
        await dropping.current;
        if (picked.current !== source) return null;
        const stored = await upload(chunks, {
          purpose: 'receipt',
          administrationId: bankLine.administrationId,
        });
        const documentId = stored.documentId;
        if (!documentId) return null;
        // Picked away from, or the form left, while it went up: it goes too.
        if (picked.current === source) {
          setEarly({ source, uploadId: stored.uploadId, documentId });
          return { uploadId: stored.uploadId, documentId };
        }
        dropEarly({ uploadId: stored.uploadId, documentId });
        return null;
      } catch (e) {
        if (picked.current === source) setError(e);
        return null;
      }
    })();
    earlyUpload.current = { source, promise };
    void promise;
  };

  const save = async (receipt: Parameters<typeof type.mutateAsync>[0]['body']['receipt']) => {
    if (!file) return setFileProblem(t('fin.rc.fileNeeded'));
    if (fileProblem) return;
    setBusy(true);
    setError(null);
    try {
      await dropping.current;
      let documentId: string | null = early?.source === file ? early.documentId : null;
      if (!documentId && earlyUpload.current?.source === file) {
        const inFlight = await earlyUpload.current.promise;
        if (inFlight && picked.current === file) documentId = inFlight.documentId;
      }
      if (picked.current !== file) return;
      if (!documentId) {
        documentId =
          (
            await upload(await file, {
              purpose: 'receipt',
              administrationId: bankLine.administrationId,
            })
          ).documentId ?? null;
      }
      if (picked.current !== file) return;
      if (!documentId) throw new Error(t('fin.loadFailed'));
      const done = await type.mutateAsync({
        body: {
          administrationId: bankLine.administrationId,
          documentId,
          receipt,
          bankLineId: bankLine.id,
          expectedDraft: data?.currentDraft ?? null,
        },
      });
      saved.current = true;
      if (done.payment) onClose();
      else setFollows(true);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  if (follows)
    return (
      <div data-receipt-line={bankLine.id} data-receipt-follows="">
        <p className={css.outcome}>{t('fin.rc.paymentFollows')}</p>
        <div className={fin.modalActions}>
          <button type="button" className={cx(fin.btn, fin.primary)} onClick={onClose}>
            {t('fin.close')}
          </button>
        </div>
      </div>
    );

  const summary = (
    <div className={fin.paysSummary}>
      <div className={fin.paysSummaryMain}>
        <b>{`${fmt.dayShort(bankLine.bookingDate)} · ${party}`}</b>
        {bankLine.description ? <small>{bankLine.description.slice(0, 120)}</small> : null}
      </div>
      <span className={fin.paysSummaryAmt}>{fmt.money(bankLine.amount, bankLine.currency)}</span>
    </div>
  );

  // A line that can't pay a receipt now (booked, a closed month, an open question…) says why, and offers no form.
  if (choices.error)
    return (
      <div data-receipt-line={bankLine.id} data-receipt-line-refused="">
        {summary}
        <Refusal error={choices.error} />
        <div className={fin.modalActions}>
          <button type="button" className={cx(fin.btn, fin.primary)} onClick={onClose}>
            {t('fin.close')}
          </button>
        </div>
      </div>
    );

  return (
    <div data-receipt-line={bankLine.id}>
      {summary}
      {items.length > 0 ? (
        <div className={css.existing} data-receipt-existing={items.length}>
          <p className={css.section}>
            {invoice ? t(shown.ask ? 'fin.inv.which' : 'fin.inv.existing') : t('fin.rc.existing')}
          </p>
          {shown.ask ? <p className={fin.hint}>{t('fin.inv.whichHint')}</p> : null}
          <div className={fin.paysList}>
            {items.map((item) => (
              <button
                key={item.itemRef}
                type="button"
                className={fin.paysItem}
                disabled={pay.isPending}
                data-receipt-pick={item.itemRef}
                onClick={() => pick(item)}
              >
                <span className={fin.paysItemTop}>
                  <span className={fin.paysItemTitle}>
                    <b>{item.counterpartyName ?? t('fin.docs.unnamed')}</b>
                    <span className={fin.paysItemSub}>
                      {[item.invoiceNumber, fmt.dayShort(item.documentDate ?? item.entryDate)]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                  <span className={fin.paysItemAmt}>{fmt.money(Math.abs(item.open), data?.currency)}</span>
                </span>
              </button>
            ))}
          </div>
          <Refusal error={pay.error} />
        </div>
      ) : null}
      {sentInvoice ? (
        <InvoiceAdded
          burrow={burrow}
          bankLine={bankLine}
          sent={sentInvoice.sent}
          clues={clues}
          choices={data?.items ?? null}
          picking={pay.isPending}
          error={pay.error}
          fmt={fmt}
          onPick={pick}
          onAnother={() => {
            invoicePick.current = null;
            setSentInvoice(null);
          }}
          onClose={onClose}
        />
      ) : (
        <>
          <p className={css.section}>
            {t(invoice ? (items.length ? 'fin.inv.newOr' : 'fin.inv.new') : 'fin.rc.new')}
          </p>
          <div className={cx(fin.fld, css.full)}>
            <label htmlFor="fin-rc-file">{t(invoice ? 'fin.inv.file' : 'fin.rc.file')}</label>
            <input
              id="fin-rc-file"
              type="file"
              accept={invoice ? INVOICE_FILE_ACCEPT : RECEIPT_FILE_ACCEPT}
              className={css.file}
              data-receipt-file=""
              onChange={(e) => choose(e.target.files?.[0] ?? null)}
            />
            {fileProblem ? (
              <p className={fin.formError} role="alert" data-receipt-file-problem="">
                {fileProblem}
              </p>
            ) : (
              <p className={fin.hint}>{t(invoice ? 'fin.inv.fileHint' : 'fin.rc.fileHint')}</p>
            )}
          </div>
        </>
      )}
      {sentInvoice || (invoice && !file) ? (
        invoice && !sentInvoice ? (
          <div className={fin.modalActions}>
            <button type="button" className={fin.btn} onClick={onClose}>
              {t('fin.cancel')}
            </button>
          </div>
        ) : null
      ) : (
        <ReceiptFields
          initial={receiptFormFrom({ bankLine })}
          held={LINE_HELD}
          lineCurrency={bankLine.currency}
          readFor={photo?.documentId ?? null}
          arriving={aiRead}
          aiModelLabel={aiRead?.modelLabel ?? aiRead?.model ?? null}
          aiReading={aiRead?.status === 'reading'}
          vatFiling={admin?.vatFiling}
          vatSchemes={admin?.vatSchemes}
          baseCurrency={admin?.baseCurrency}
          busy={busy}
          error={error}
          fmt={fmt}
          onCancel={onClose}
          onSave={(receipt) => void save(receipt)}
        />
      )}
    </div>
  );
}

/**
 * An invoice sent up for a payment, followed in the payment's card: going up, read, what it says against the payment
 * (supplier, reference, amount), and the next step: approve it where it waits, or, once booked, the payment's tap to
 * pay it. Finance having the file or the invoice already is said, and that invoice is the one offered.
 */
function InvoiceAdded({
  bankLine,
  burrow,
  sent,
  clues,
  choices,
  picking,
  error,
  fmt,
  onPick,
  onAnother,
  onClose,
}: {
  burrow: string;
  bankLine: ReceiptBankLine;
  sent: FinanceUploaded | null;
  clues: PaymentClues;
  choices: readonly BankPayItemChoice[] | null;
  picking: boolean;
  error: unknown;
  fmt: FinanceFormat;
  onPick: (item: BankPayItemChoice) => void;
  onAnother: () => void;
  onClose: () => void;
}) {
  const { t } = fmt;
  const { dossier, delayed } = useUploadedInvoice(burrow, sent);
  const { needs } = useReviewSearch();
  const step = invoiceUploadStep({ sent, dossier, choices });
  const fields = dossier && dossier.status !== 'new' ? dossier.fields : null;
  const fit = fields
    ? invoiceFit(
        {
          counterpartyName: fields.supplier.name,
          invoiceNumber: fields.invoiceNumber,
          paymentReference: fields.paymentReference,
          amount: fields.totalGross ?? fields.amountDue,
          currency: fields.currency,
        },
        clues,
      )
    : null;
  const readLine = fields
    ? [
        fields.supplier.name,
        fields.invoiceNumber,
        fields.totalGross !== null ? fmt.money(fields.totalGross, fields.currency ?? clues.currency) : null,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;
  const notes = fit && fields ? fitNotes(fit, fields.supplier.name, clues, fmt) : [];
  return (
    <div className={css.added} data-invoice-added={step.step} role="status">
      <p className={css.section}>{t(delayed ? 'fin.inv.readLater' : stepTitle(step))}</p>
      {step.already ? <p className={fin.hint}>{t('fin.inv.already')}</p> : null}
      {readLine ? (
        <p className={css.outcome} data-invoice-read="">
          {readLine}
        </p>
      ) : null}
      {notes.map((note) => (
        <p key={note} className={fin.hint} data-invoice-fit="">
          {note}
        </p>
      ))}
      {step.step === 'approve' && dossier ? (
        <p className={fin.hint}>
          {t('fin.inv.approveLine')}{' '}
          <DossierLink
            id={dossier.duplicateOf ?? dossier.id}
            search={{
              from: 'todo',
              admin: bankLine.administrationId,
              payment: bankLine.id,
              ...(needs ? { needs } : {}),
            }}
            className={fin.linkish}
          >
            {t('fin.inv.approve')}
          </DossierLink>
        </p>
      ) : step.step === 'not_invoice' || step.step === 'problem' || step.step === 'booked' ? (
        <p className={fin.hint}>{t(`fin.inv.line.${step.step}`)}</p>
      ) : null}
      <Refusal error={error} />
      <div className={fin.modalActions}>
        {step.step === 'pick' ? null : (
          <button type="button" className={fin.btn} onClick={onAnother}>
            {t('fin.inv.another')}
          </button>
        )}
        {step.step === 'pick' ? (
          <button
            type="button"
            className={cx(fin.btn, fin.primary)}
            disabled={picking}
            data-invoice-pays=""
            onClick={() => onPick(step.choice)}
          >
            {t('fin.inv.pays')}
          </button>
        ) : (
          <button type="button" className={cx(fin.btn, fin.primary)} onClick={onClose}>
            {t('fin.close')}
          </button>
        )}
      </div>
    </div>
  );
}

/** The card's heading for where an added invoice stands. */
function stepTitle(step: InvoiceUploadStep) {
  switch (step.step) {
    case 'sending':
      return 'fin.inv.step.sending' as const;
    case 'reading':
      return 'fin.inv.step.reading' as const;
    case 'pick':
      return 'fin.inv.step.pick' as const;
    case 'approve':
      return 'fin.inv.step.approve' as const;
    case 'booked':
      return 'fin.inv.step.booked' as const;
    case 'not_invoice':
      return 'fin.inv.step.not_invoice' as const;
    case 'problem':
      return 'fin.inv.step.problem' as const;
  }
}

/** What doesn't fit the payment, in a line each: another supplier, another amount. What fits says nothing. */
function fitNotes(
  fit: ReturnType<typeof invoiceFit>,
  supplier: string | null,
  clues: PaymentClues,
  fmt: FinanceFormat,
): string[] {
  const { t } = fmt;
  const out: string[] = [];
  if (fit.supplier === 'differs' && supplier)
    out.push(
      t('fin.inv.fit.supplier', {
        name: supplier,
        party: clues.expectedName ?? clues.counterpartyName ?? '',
      }),
    );
  if (fit.amount === 'differs')
    out.push(t('fin.inv.fit.amount', { amount: fmt.money(Math.abs(clues.amount), clues.currency) }));
  if (fit.reference === 'same') out.push(t('fin.inv.fit.reference'));
  return out;
}

/** *Type receipt* on a receipt document. */
function DossierReceipt({
  burrow,
  dossier,
  admin,
  admins,
  fmt,
  onClose,
}: {
  burrow: string;
  dossier: FinanceDossier;
  admin: FinanceAdministration | undefined;
  admins: readonly FinanceAdministration[];
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const type = useFinanceChange(burrow, f.receiptType);
  // From the guesses minor the form asks how it was paid, when the owner knows it.
  const paidWithOn = protocolAtLeast(useSessionProtocol(), FINANCE_DOCUMENT_GUESSES_MINOR);
  const [business, setBusiness] = useState<string | undefined>(dossier.administrationId ?? undefined);
  const [noBusiness, setNoBusiness] = useState(false);
  const chosen = admin ?? admins.find((a) => a.id === business);
  const prefill = receiptAiPrefill(dossier);
  return (
    <div data-receipt-dossier={dossier.id}>
      {dossier.administrationId ? null : (
        <div className={fin.fld}>
          <span className={fin.fldLabel}>{t('fin.rc.business')}</span>
          <BusinessSelect
            admins={admins}
            value={business}
            onChange={(id) => {
              setBusiness(id);
              setNoBusiness(false);
            }}
            label={t('fin.rc.business')}
          />
          {noBusiness ? (
            <p className={fin.formError} role="alert" data-receipt-no-business="">
              {t('fin.rc.businessNeeded')}
            </p>
          ) : null}
        </div>
      )}
      <ReceiptFields
        initial={prefill.form}
        aiFields={prefill.aiFields}
        arriving={
          dossier.receipt || !dossier.aiRead
            ? null
            : { ...dossier.aiRead, receipt: keptReceiptSuggestion(dossier) }
        }
        aiModelLabel={dossier.aiRead?.modelLabel ?? dossier.aiRead?.model ?? null}
        aiTotalsMismatch={!!dossier.aiRead?.totalsCheck && dossier.aiRead.totalsCheck !== 'ok'}
        aiReading={dossier.aiRead?.status === 'reading'}
        vatFiling={chosen?.vatFiling}
        vatSchemes={chosen?.vatSchemes}
        baseCurrency={chosen?.baseCurrency}
        busy={type.isPending}
        error={type.error}
        fmt={fmt}
        paidWith={paidWithOn ? (dossier.receipt?.paidWith ?? 'unknown') : undefined}
        onCancel={onClose}
        onSave={(receipt) => {
          if (!chosen) return setNoBusiness(true);
          type.mutate(
            {
              body: {
                administrationId: chosen.id,
                dossierId: dossier.id,
                expectedVersion: dossier.version,
                receipt,
              },
            },
            { onSuccess: onClose },
          );
        }}
      />
    </div>
  );
}

type Typed = Extract<ReturnType<typeof readReceiptForm>, { ok: true }>['receipt'];

/** What *Add receipt* takes from its bank line and a suggestion never writes over: the amount paid and its day. */
const LINE_HELD = ['total', 'date'] as const;

/** What the receipt prints, the choice's own questions, what happens to its VAT, and Save. */
function ReceiptFields({
  initial,
  aiFields,
  held,
  lineCurrency,
  readFor,
  arriving,
  aiModelLabel,
  aiTotalsMismatch,
  aiReading,
  vatFiling,
  vatSchemes,
  baseCurrency,
  busy,
  error,
  fmt,
  paidWith: paidWithFirst,
  onCancel,
  onSave,
}: {
  initial: ReceiptForm;
  aiFields?: ReadonlySet<string> | undefined;
  /** Keys filled from elsewhere that a suggestion leaves alone, as if typed. */
  held?: readonly string[] | undefined;
  /** *Add receipt*'s bank line's currency: a receipt in another one prints another amount than the line's. */
  lineCurrency?: string | undefined;
  /** The photo `arriving` belongs to: when it changes, what the last one's reading filled in goes. */
  readFor?: string | null | undefined;
  /** The AI read as it is now, while the form is open: a receipt suggestion that arrives fills in what isn't typed. */
  arriving?: FinanceAiReadState | null | undefined;
  aiModelLabel?: string | null | undefined;
  aiTotalsMismatch?: boolean | undefined;
  aiReading?: boolean | undefined;
  vatFiling: FinanceAdministration['vatFiling'] | undefined;
  /** The business's dated VAT schemes: the receipt's day decides whether its VAT is deducted. */
  vatSchemes: FinanceAdministration['vatSchemes'] | undefined;
  /** The books' currency, when the business is known. */
  baseCurrency: string | undefined;
  busy: boolean;
  error: unknown;
  fmt: FinanceFormat;
  /**
   * How it was paid, as the form starts: the question shows only with it (a receipt's own form on a box from the
   * guesses minor; *Add receipt* knows its bank line already).
   */
  paidWith?: ReceiptPaidWith | 'unknown' | undefined;
  onCancel: () => void;
  onSave: (receipt: Typed) => void;
}) {
  const { t } = fmt;
  const [paidWith, setPaidWith] = useState(paidWithFirst);
  const tr = (key: string, values?: Record<string, string>) => t(key as never, values);
  const [form, setForm] = useState(initial);
  const [unconfirmed, setUnconfirmed] = useState<ReadonlySet<string>>(() => new Set(aiFields ?? []));
  const [problem, setProblem] = useState<string | null>(null);
  // How long typing takes decides whether reading receipts by itself is worth building: only the seconds are sent,
  // said to be checking time when AI filled any of the form in.
  const opened = useRef(Date.now());
  const [aiUsed, setAiUsed] = useState((aiFields?.size ?? 0) > 0);
  // What the person typed in themselves: a suggestion arriving later never writes over it.
  const typed = useRef(new Set<string>());
  // The suggestion the form holds already (each read of the dossier brings it as a new object: compared by content).
  const filledFrom = useRef<string | null>(
    aiFields?.size && arriving?.receipt ? JSON.stringify(arriving.receipt) : null,
  );
  const suggestion = arriving?.status === 'done' ? (arriving.receipt ?? null) : null;
  const current = useRef(form);
  current.current = form;
  const marked = useRef(unconfirmed);
  marked.current = unconfirmed;
  // Another photo: the values the last one's reading filled in (still unchanged) go back to the form's first ones.
  const photoOf = useRef(readFor);
  useEffect(() => {
    if (photoOf.current === readFor) return;
    photoOf.current = readFor;
    if (marked.current.size > 0) setForm(receiptFormCleared(current.current, initial, marked.current));
    setUnconfirmed(new Set());
    setAiUsed(false);
    filledFrom.current = null;
  }, [readFor, initial]);
  useEffect(() => {
    const key = suggestion ? JSON.stringify(suggestion) : null;
    if (!suggestion || suggestion.fields.length === 0 || filledFrom.current === key) return;
    filledFrom.current = key;
    const filled = receiptSuggestionArrived(current.current, suggestion, {
      typed: typed.current,
      held: held ?? [],
      lineCurrency: lineCurrency ?? null,
    });
    if (filled.keys.length === 0 && filled.cleared.length === 0) return;
    setForm(filled.form);
    setUnconfirmed(
      (prev) => new Set([...[...prev].filter((k) => !filled.cleared.includes(k)), ...filled.keys]),
    );
    if (filled.keys.length > 0) setAiUsed(true);
  }, [suggestion, held, lineCurrency]);
  const set = <K extends keyof ReceiptForm>(key: K, value: ReceiptForm[K]) => {
    // Another currency: the amounts AI filled in were in the one it read, so they go; what the person typed stays.
    const changed =
      key === 'currency' ? receiptCurrencyChanged(current.current, value as string, marked.current) : null;
    setForm((prev) =>
      changed
        ? receiptCurrencyChanged(prev, value as string, marked.current).form
        : changeReceiptForm(prev, { [key]: value }),
    );
    const markKey = receiptKeyOf(key);
    typed.current.add(markKey);
    const unmark = [markKey, ...(changed?.cleared ?? [])];
    if (unmark.some((k) => unconfirmed.has(k))) {
      setUnconfirmed((prev) => {
        const next = new Set(prev);
        for (const k of unmark) next.delete(k);
        return next;
      });
    }
  };
  const aiTag = (key: string) =>
    unconfirmed.has(key) ? (
      <span className={cx(fin.src, fin.srcAi)} title={t('fin.srcTitle.ai')} data-ai-field={key}>
        {t('fin.src.ai')}
      </span>
    ) : null;
  const hasAiPrefill = aiUsed;
  const failed = arriving?.problem ?? null;
  const asks = receiptQuestions(form);
  // A receipt in another currency is typed in it, as printed, and booked at the rate its page asks for.
  const foreign = form.currency && baseCurrency && form.currency !== baseCurrency ? form.currency : null;
  const outcome = receiptOutcomeKey(form, vatFiling, foreign !== null, vatSchemes);
  // The currency as typed or read first, then the books' own, then every one Whombat knows; none is picked for the owner.
  const currencies = [
    ...new Set([initial.currency, baseCurrency ?? 'EUR', ...Object.keys(CURRENCY_EXPONENTS).sort()]),
  ].filter(Boolean);

  const submit = () => {
    const read = readReceiptForm(form, (Date.now() - opened.current) / 1000, aiUsed);
    if (!read.ok) return setProblem(tr(RECEIPT_PROBLEM_KEY[read.problem]));
    setProblem(null);
    onSave(paidWith && paidWith !== 'unknown' ? { ...read.receipt, paidWith } : read.receipt);
  };

  const seg = <V extends string>(
    label: string,
    value: V,
    options: readonly V[],
    words: (v: V) => string,
    on: (v: V) => void,
  ) => (
    // biome-ignore lint/a11y/useSemanticElements: a group of buttons, not form fields
    <div className={cx(fin.seg, css.seg)} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o} type="button" aria-pressed={value === o} onClick={() => on(o)}>
          {words(o)}
        </button>
      ))}
    </div>
  );
  const rate = (id: string, value: ReceiptRate | null, on: (r: ReceiptRate) => void) => (
    <div className={fin.fld}>
      <label htmlFor={id}>{t('fin.rc.rate')}</label>
      <select
        id={id}
        className={fin.inp}
        value={value ?? ''}
        data-receipt-rate={value ?? ''}
        onChange={(e) => on(e.target.value as ReceiptRate)}
      >
        {value === null ? <option value="">{t('fin.rc.pick')}</option> : null}
        {RECEIPT_RATES.map((r) => (
          <option key={r} value={r}>{`${r}%`}</option>
        ))}
      </select>
    </div>
  );
  const amount = (
    id: string,
    label: string,
    value: string,
    on: (v: string) => void,
    opts: { disabled?: boolean; aiKey?: string } = {},
  ) => (
    <div className={fin.fld}>
      <label htmlFor={id} className={fin.labelRow}>
        <span>{label}</span>
        {opts.aiKey ? aiTag(opts.aiKey) : null}
      </label>
      <input
        id={id}
        className={cx(fin.inp, fin.inpNum)}
        inputMode="decimal"
        value={value}
        disabled={opts.disabled}
        onChange={(e) => on(e.target.value)}
      />
    </div>
  );
  const check = (
    key: 'horeca' | 'deduct' | 'shopAddress' | 'abroad' | 'hotelFoodNone',
    label: string,
    hint?: string,
  ) => (
    <div className={css.full}>
      <label className={fin.checkLine}>
        <input
          type="checkbox"
          checked={form[key]}
          data-receipt-check={key}
          onChange={(e) => set(key, e.target.checked)}
        />
        <span className={fin.labelRow}>
          <span>{label}</span>
          {aiTag(key)}
        </span>
      </label>
      {hint ? <p className={fin.hint}>{hint}</p> : null}
    </div>
  );

  return (
    <form
      className={css.form}
      data-receipt-form=""
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {aiReading ? (
        <div className={css.full}>
          <Notice>{t('fin.ai.receiptReading', { model: aiModelLabel ?? 'AI' })}</Notice>
        </div>
      ) : null}
      {hasAiPrefill ? (
        <div className={css.full}>
          <Notice warn>
            <span data-receipt-ai-notice="">
              {t('fin.ai.receiptNotice', { model: aiModelLabel ?? 'AI' })}
              {aiTotalsMismatch || (arriving?.totalsCheck && arriving.totalsCheck !== 'ok')
                ? ` ${t('fin.ai.totalsOff')}`
                : ''}
              {arriving?.coverage ? (
                <span data-receipt-ai-coverage="partial">
                  {` ${t('fin.ai.coverage', { pages: String(arriving.coverage.pages), of: String(arriving.coverage.of) })}`}
                </span>
              ) : arriving?.coverageUnknown ? (
                <span data-receipt-ai-coverage="unknown">{` ${t('fin.ai.coverageUnknown')}`}</span>
              ) : null}
            </span>
          </Notice>
        </div>
      ) : failed && !hasAiPrefill && arriving?.status !== 'reading' ? (
        <div className={css.full}>
          <Notice warn>
            <span data-receipt-ai-problem={failed}>
              {tr(`fin.ai.failed.${failed}`, { model: aiModelLabel ?? 'AI' })}
            </span>
          </Notice>
        </div>
      ) : null}
      <div className={cx(fin.fld, css.full)}>
        <label htmlFor="fin-rc-shop" className={fin.labelRow}>
          <span>{t('fin.rc.shop')}</span>
          {aiTag('shop')}
        </label>
        <input
          id="fin-rc-shop"
          className={fin.inp}
          value={form.shop}
          maxLength={200}
          onChange={(e) => set('shop', e.target.value)}
        />
      </div>
      <div className={fin.fld}>
        <label htmlFor="fin-rc-date" className={fin.labelRow}>
          <span>{t('fin.rc.date')}</span>
          {aiTag('date')}
        </label>
        <input
          id="fin-rc-date"
          type="date"
          className={fin.inp}
          value={form.date}
          onChange={(e) => set('date', e.target.value)}
        />
      </div>
      <div className={fin.fld}>
        <label htmlFor="fin-rc-total" className={fin.labelRow}>
          <span>{t('fin.rc.total')}</span>
          {aiTag('total') ?? aiTag('currency')}
        </label>
        <div className={css.money}>
          <input
            id="fin-rc-total"
            className={cx(fin.inp, fin.inpNum)}
            inputMode="decimal"
            value={form.total}
            onChange={(e) => set('total', e.target.value)}
          />
          <select
            className={cx(fin.inp, fin.inpMono)}
            value={form.currency}
            aria-label={t('fin.f.currency')}
            data-receipt-currency-pick={form.currency}
            onChange={(e) => set('currency', e.target.value)}
          >
            {form.currency ? null : <option value="">{t('fin.rc.pick')}</option>}
            {currencies.map((code) => (
              <option key={code} value={code}>
                {code}
              </option>
            ))}
          </select>
        </div>
      </div>
      {paidWith ? (
        <div className={cx(fin.fld, css.full)} data-receipt-paid-with={paidWith}>
          <span className={fin.fldLabel}>{t('fin.rc.paidWith')}</span>
          {seg(
            t('fin.rc.paidWith'),
            paidWith,
            ['unknown', 'card', 'own_money', 'cash'] as const,
            (v) => tr(`fin.rc.paidWith.${v}`),
            setPaidWith,
          )}
          <small className={fin.hint}>{t('fin.rc.paidWithHint')}</small>
        </div>
      ) : null}
      {foreign ? (
        <p className={cx(fin.hint, css.full)} data-receipt-currency={foreign}>
          {t('fin.rc.currency', { currency: foreign })}
        </p>
      ) : null}
      <div className={cx(fin.fld, css.full)}>
        <label htmlFor="fin-rc-bought" className={fin.labelRow}>
          <span>{t('fin.rc.bought')}</span>
          {aiTag('bought')}
        </label>
        <select
          id="fin-rc-bought"
          className={fin.inp}
          value={form.bought}
          data-receipt-bought=""
          onChange={(e) => set('bought', e.target.value as ReceiptForm['bought'])}
        >
          {RECEIPT_BOUGHT.map((b) => (
            <option key={b} value={b}>
              {tr(`fin.rc.bought.${b}`)}
            </option>
          ))}
        </select>
      </div>
      {asks.horeca ? check('horeca', t('fin.rc.horeca')) : null}
      {asks.giftFor ? (
        <div className={cx(fin.fld, css.full)}>
          <span className={cx(fin.fldLabel, fin.labelRow)}>
            <span>{t('fin.rc.giftFor')}</span>
            {aiTag('giftFor')}
          </span>
          {seg(
            t('fin.rc.giftFor'),
            form.giftFor,
            ['relation', 'staff'] as const,
            (v) => tr(`fin.rc.giftFor.${v}`),
            (v) => set('giftFor', v),
          )}
        </div>
      ) : null}
      {asks.hotel ? (
        <>
          {amount('fin-rc-hotel-food', t('fin.rc.hotelFood'), form.hotelFood, (v) => set('hotelFood', v), {
            disabled: form.hotelFoodNone,
            aiKey: 'hotelFood',
          })}
          <div className={fin.fld}>
            <span className={cx(fin.fldLabel, fin.labelRow)}>
              <span>{t('fin.rc.stay')}</span>
              {aiTag('stay')}
            </span>
            {seg(
              t('fin.rc.stay'),
              form.stay,
              ['own', 'staff'] as const,
              (v) => tr(`fin.rc.stay.${v}`),
              (v) => set('stay', v),
            )}
          </div>
          {check('hotelFoodNone', t('fin.rc.hotelFoodNone'))}
        </>
      ) : null}
      {asks.deduct
        ? check(
            'deduct',
            t('fin.rc.deduct'),
            tr(`fin.rc.deductHint.${form.bought === 'gift' ? 'gift' : 'food_drink'}`),
          )
        : null}
      <div className={cx(fin.fld, css.full)}>
        <span className={cx(fin.fldLabel, fin.labelRow)}>
          <span>{t(asks.hotel ? 'fin.rc.vatRoom' : 'fin.rc.vat')}</span>
          {aiTag('vat')}
        </span>
        {seg(
          t(asks.hotel ? 'fin.rc.vatRoom' : 'fin.rc.vat'),
          form.vatKind,
          ['amounts', 'rate', 'none'] as const,
          (v) => tr(`fin.rc.vat.${v}`),
          (v) => set('vatKind', v),
        )}
      </div>
      {form.vatKind === 'rate' ? (
        <div className={css.full}>{rate('fin-rc-rate', form.rate, (r) => set('rate', r))}</div>
      ) : null}
      {form.vatKind === 'amounts' ? (
        <div className={cx(css.full, css.vatRow)}>
          {rate('fin-rc-rate', form.rate, (r) => set('rate', r))}
          {amount('fin-rc-vat', t(asks.hotel ? 'fin.rc.vatAmountRoom' : 'fin.rc.vatAmount'), form.vat, (v) =>
            set('vat', v),
          )}
        </div>
      ) : null}
      {form.vatKind === 'amounts' && form.second ? (
        <div className={cx(css.full, css.vatRow)} data-receipt-second="">
          {rate('fin-rc-rate2', form.second.rate, (r) =>
            set('second', { rate: r, vat: form.second?.vat ?? '' }),
          )}
          {amount('fin-rc-vat2', t('fin.rc.vatAmount'), form.second.vat, (v) =>
            set('second', { rate: form.second?.rate ?? '9', vat: v }),
          )}
        </div>
      ) : null}
      {form.vatKind === 'amounts' && !asks.hotel ? (
        <div className={css.full}>
          <button
            type="button"
            className={fin.linkish}
            data-receipt-second-toggle=""
            onClick={() =>
              set('second', form.second ? null : { rate: form.rate === '21' ? '9' : '21', vat: '' })
            }
          >
            {t(form.second ? 'fin.rc.removeRate' : 'fin.rc.addRate')}
          </button>
        </div>
      ) : null}
      {check('shopAddress', t('fin.rc.address'))}
      {check('abroad', t('fin.rc.abroad'))}
      {outcome ? (
        <p className={cx(css.outcome, css.full)} data-receipt-outcome={outcome}>
          {tr(outcome)}
        </p>
      ) : null}
      {problem ? (
        <p className={cx(fin.formError, css.full)} role="alert" data-receipt-problem="">
          {problem}
        </p>
      ) : null}
      <div className={css.full}>
        <Refusal error={error} />
      </div>
      <div className={cx(fin.modalActions, css.full)}>
        <button type="button" className={fin.btn} onClick={onCancel} data-receipt-cancel="">
          {t('fin.cancel')}
        </button>
        <button type="submit" className={cx(fin.btn, fin.primary)} disabled={busy} data-receipt-save="">
          {t(busy ? 'fin.rc.saving' : hasAiPrefill ? 'fin.ai.confirmReceipt' : 'fin.rc.save')}
        </button>
      </div>
    </form>
  );
}
