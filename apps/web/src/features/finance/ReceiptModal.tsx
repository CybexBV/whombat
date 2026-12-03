/**
 * The receipt form (Whombat docs/decisions/finance.md, receipts with their payment): what a receipt prints, typed by
 * the owner (`finance.receiptType`). From a money-out bank line (*Add receipt*) it first lists the business's open
 * receipts of the line's amount, one tap paying one as *Pays an invoice* does, and below them a new receipt: its photo
 * or PDF goes up as a receipt in the line's business (a photo without its metadata), and saving drafts the receipt
 * and the line's payment of it together. For a business that reads photos with AI, the photo goes up as soon as it is
 * picked and the form fills in from what AI read when that arrives, each such field marked AI's until the owner changes
 * or saves it; typing goes on meanwhile. From a receipt document (*Type receipt*) it types that document's receipt,
 * with what AI read filled in: this form is where a receipt's AI suggestion is confirmed.
 */

import {
  financeFileSource,
  financePhotoFile,
  financePhotoType,
  RECEIPT_FILE_ACCEPT,
  receiptFileAllowed,
} from '@whombat/client/finance/photo';
import {
  useFinanceBankPayItems,
  useFinanceChange,
  useFinanceDocument,
  useFinanceDossier,
  useFinanceUpload,
} from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type {
  BankPayItemChoice,
  FinanceAdministration,
  FinanceAiReadState,
  FinanceBankLine,
  FinanceDossier,
  ReceiptRate,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_AI_READING_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { receiptAiPrefill, receiptFormFilled, receiptKeyOf } from './aiReadingModel';
import type { FinanceFormat } from './format';
import { BusinessSelect, FinanceModal, fin, Notice, Refusal } from './parts';
import css from './ReceiptModal.module.css';
import {
  RECEIPT_BOUGHT,
  RECEIPT_RATES,
  type ReceiptForm,
  readReceiptForm,
  receiptFormFrom,
  receiptOutcomeKey,
  receiptQuestions,
} from './receiptModel';

const f = api.finance;

export function ReceiptModal({
  burrow,
  bankLine,
  dossierId,
  admin,
  admins,
  fmt,
  onClose,
}: {
  burrow: string;
  /** *Add receipt* on this money-out line. */
  bankLine?: FinanceBankLine | undefined;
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
    <FinanceModal title={t(bankLine ? 'fin.rc.title.add' : 'fin.rc.title.type')} onClose={onClose} width="md">
      {bankLine ? (
        <LineReceipt burrow={burrow} bankLine={bankLine} admin={admin} fmt={fmt} onClose={onClose} />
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

/** *Add receipt* on a bank line: the receipts it may pay, then a new one. */
function LineReceipt({
  burrow,
  bankLine,
  admin,
  fmt,
  onClose,
}: {
  burrow: string;
  bankLine: FinanceBankLine;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const choices = useFinanceBankPayItems({
    params: { burrow, bankLineId: bankLine.id },
    query: { receipts: true },
  });
  const pay = useFinanceChange(burrow, f.bankPayItem);
  const type = useFinanceChange(burrow, f.receiptType);
  const { upload } = useFinanceUpload(burrow);
  const [file, setFile] = useState<Blob | null>(null);
  const [fileProblem, setFileProblem] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  // With AI reading on for the line's business, the photo goes up when picked, so its reading starts while the owner
  // types; the form fills in from it when it arrives.
  const aiOn =
    protocolAtLeast(useSessionProtocol(), FINANCE_AI_READING_MINOR) && admin?.aiReading?.enabled === true;
  const [early, setEarly] = useState<{ file: Blob; documentId: string } | null>(null);
  const picked = useRef<Blob | null>(null);
  const docRead = useFinanceDocument(early ? { params: { burrow, documentId: early.documentId } } : null);
  const earlyDossierId = docRead.data?.dossierIds[0] ?? null;
  const dossierRead = useFinanceDossier(
    earlyDossierId ? { params: { burrow, dossierId: earlyDossierId } } : null,
  );
  const aiRead = early ? (dossierRead.data?.dossier.aiRead ?? null) : null;
  const data = choices.data;
  const party = bankLine.counterpartyName ?? t('fin.bank.unknownWho');
  const items = (data?.items ?? []).filter((i) => i.takenByDraft === null);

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

  const choose = async (picked0: File | null) => {
    picked.current = picked0;
    setFile(null);
    setFileProblem(null);
    if (!picked0) return;
    // An iPhone photo becomes a JPEG where this browser can decode it; elsewhere it can't be shown or read.
    let next: Blob & { name: string } = picked0;
    if (financePhotoType(picked0.name, picked0.type) === 'heic') {
      const jpeg = await financePhotoFile(picked0);
      if (picked.current !== picked0) return;
      if (!jpeg) return setFileProblem(t('fin.rc.heic'));
      next = Object.assign(jpeg.blob.slice(0, jpeg.blob.size, jpeg.blob.type), { name: jpeg.name });
    }
    if (!receiptFileAllowed(next.name, next.type)) return setFileProblem(t('fin.rc.fileWrong'));
    setFile(next);
    if (!aiOn) return;
    setError(null);
    try {
      const stored = await upload(await financeFileSource(next), {
        purpose: 'receipt',
        administrationId: bankLine.administrationId,
      });
      if (picked.current === picked0 && stored.documentId)
        setEarly({ file: next, documentId: stored.documentId });
    } catch (e) {
      // Saving uploads it again; until then the owner types as without AI.
      if (picked.current === picked0) setError(e);
    }
  };

  const save = async (receipt: Parameters<typeof type.mutateAsync>[0]['body']['receipt']) => {
    if (!file) return setFileProblem(t('fin.rc.fileNeeded'));
    setBusy(true);
    setError(null);
    try {
      const documentId =
        early?.file === file
          ? early.documentId
          : (
              await upload(await financeFileSource(file), {
                purpose: 'receipt',
                administrationId: bankLine.administrationId,
              })
            ).documentId;
      if (!documentId) throw new Error(t('fin.loadFailed'));
      await type.mutateAsync({
        body: {
          administrationId: bankLine.administrationId,
          documentId,
          receipt,
          bankLineId: bankLine.id,
          expectedDraft: data?.currentDraft ?? null,
        },
      });
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-receipt-line={bankLine.id}>
      <div className={fin.paysSummary}>
        <div className={fin.paysSummaryMain}>
          <b>{`${fmt.dayShort(bankLine.bookingDate)} · ${party}`}</b>
          {bankLine.description ? <small>{bankLine.description.slice(0, 120)}</small> : null}
        </div>
        <span className={fin.paysSummaryAmt}>{fmt.money(bankLine.amount, bankLine.currency)}</span>
      </div>
      {items.length > 0 ? (
        <div className={css.existing} data-receipt-existing={items.length}>
          <p className={css.section}>{t('fin.rc.existing')}</p>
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
                      {fmt.dayShort(item.documentDate ?? item.entryDate)}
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
      <p className={css.section}>{t('fin.rc.new')}</p>
      <div className={cx(fin.fld, css.full)}>
        <label htmlFor="fin-rc-file">{t('fin.rc.file')}</label>
        <input
          id="fin-rc-file"
          type="file"
          accept={RECEIPT_FILE_ACCEPT}
          className={css.file}
          data-receipt-file=""
          onChange={(e) => void choose(e.target.files?.[0] ?? null)}
        />
        {fileProblem ? (
          <p className={fin.formError} role="alert" data-receipt-file-problem="">
            {fileProblem}
          </p>
        ) : (
          <p className={fin.hint}>{t('fin.rc.fileHint')}</p>
        )}
      </div>
      <ReceiptFields
        initial={receiptFormFrom({ bankLine })}
        arriving={aiRead}
        aiModelLabel={aiRead?.modelLabel ?? aiRead?.model ?? null}
        aiReading={aiRead?.status === 'reading'}
        vatFiling={admin?.vatFiling}
        busy={busy}
        error={error}
        fmt={fmt}
        onCancel={onClose}
        onSave={(receipt) => void save(receipt)}
      />
    </div>
  );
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
  const [business, setBusiness] = useState<string | undefined>(dossier.administrationId ?? undefined);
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
            onChange={setBusiness}
            label={t('fin.rc.business')}
          />
        </div>
      )}
      <ReceiptFields
        initial={prefill.form}
        aiFields={prefill.aiFields}
        arriving={dossier.receipt ? null : (dossier.aiRead ?? null)}
        aiModelLabel={dossier.aiRead?.modelLabel ?? dossier.aiRead?.model ?? null}
        aiTotalsMismatch={!!dossier.aiRead?.totalsCheck && dossier.aiRead.totalsCheck !== 'ok'}
        aiReading={dossier.aiRead?.status === 'reading'}
        vatFiling={chosen?.vatFiling}
        busy={type.isPending}
        error={type.error}
        fmt={fmt}
        onCancel={onClose}
        onSave={(receipt) => {
          if (!chosen) return;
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

/** What the receipt prints, the choice's own questions, what happens to its VAT, and Save. */
function ReceiptFields({
  initial,
  aiFields,
  arriving,
  aiModelLabel,
  aiTotalsMismatch,
  aiReading,
  vatFiling,
  busy,
  error,
  fmt,
  onCancel,
  onSave,
}: {
  initial: ReceiptForm;
  aiFields?: ReadonlySet<string> | undefined;
  /** The AI read as it is now, while the form is open: a receipt suggestion that arrives fills in what isn't typed. */
  arriving?: FinanceAiReadState | null | undefined;
  aiModelLabel?: string | null | undefined;
  aiTotalsMismatch?: boolean | undefined;
  aiReading?: boolean | undefined;
  vatFiling: FinanceAdministration['vatFiling'] | undefined;
  busy: boolean;
  error: unknown;
  fmt: FinanceFormat;
  onCancel: () => void;
  onSave: (receipt: Typed) => void;
}) {
  const { t } = fmt;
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
  useEffect(() => {
    const key = suggestion ? JSON.stringify(suggestion) : null;
    if (!suggestion || suggestion.fields.length === 0 || filledFrom.current === key) return;
    filledFrom.current = key;
    const keys = suggestion.fields.filter((k) => !typed.current.has(k));
    if (keys.length === 0) return;
    setForm((prev) => receiptFormFilled(prev, suggestion, keys));
    setUnconfirmed((prev) => new Set([...prev, ...keys]));
    setAiUsed(true);
  }, [suggestion]);
  const set = <K extends keyof ReceiptForm>(key: K, value: ReceiptForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    const markKey = receiptKeyOf(key);
    typed.current.add(markKey);
    if (unconfirmed.has(markKey)) {
      setUnconfirmed((prev) => {
        const next = new Set(prev);
        next.delete(markKey);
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
  const outcome = receiptOutcomeKey(form, vatFiling);

  const submit = () => {
    const read = readReceiptForm(form, (Date.now() - opened.current) / 1000, aiUsed);
    if (!read.ok) return setProblem(t(read.problem === 'missing' ? 'fin.rc.missing' : 'fin.rc.badAmount'));
    setProblem(null);
    onSave(read.receipt);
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
  const rate = (id: string, value: ReceiptRate, on: (r: ReceiptRate) => void) => (
    <div className={fin.fld}>
      <label htmlFor={id}>{t('fin.rc.rate')}</label>
      <select id={id} className={fin.inp} value={value} onChange={(e) => on(e.target.value as ReceiptRate)}>
        {RECEIPT_RATES.map((r) => (
          <option key={r} value={r}>{`${r}%`}</option>
        ))}
      </select>
    </div>
  );
  const amount = (id: string, label: string, value: string, on: (v: string) => void, aiKey?: string) => (
    <div className={fin.fld}>
      <label htmlFor={id} className={fin.labelRow}>
        <span>{label}</span>
        {aiKey ? aiTag(aiKey) : null}
      </label>
      <input
        id={id}
        className={cx(fin.inp, fin.inpNum)}
        inputMode="decimal"
        value={value}
        onChange={(e) => on(e.target.value)}
      />
    </div>
  );
  const check = (key: 'horeca' | 'deduct' | 'shopAddress' | 'abroad', label: string, hint?: string) => (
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
      {amount('fin-rc-total', t('fin.rc.total'), form.total, (v) => set('total', v), 'total')}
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
          {amount(
            'fin-rc-hotel-food',
            t('fin.rc.hotelFood'),
            form.hotelFood,
            (v) => set('hotelFood', v),
            'hotelFood',
          )}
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
          <span>{t('fin.rc.vat')}</span>
          {aiTag('vat')}
        </span>
        {seg(
          t('fin.rc.vat'),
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
          {amount('fin-rc-vat', t('fin.rc.vatAmount'), form.vat, (v) => set('vat', v))}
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
      {form.vatKind === 'amounts' ? (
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
        <button type="button" className={fin.btn} onClick={onCancel}>
          {t('fin.cancel')}
        </button>
        <button type="submit" className={cx(fin.btn, fin.primary)} disabled={busy} data-receipt-save="">
          {t(busy ? 'fin.rc.saving' : hasAiPrefill ? 'fin.ai.confirmReceipt' : 'fin.rc.save')}
        </button>
      </div>
    </form>
  );
}
