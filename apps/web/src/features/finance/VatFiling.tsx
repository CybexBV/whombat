/**
 * Reports → VAT return, under the copy of the return: marking it filed (Whombat docs/architecture/finance.md, “VAT
 * return: filed, settled, paid”). Before *Filed*: what still stands in the way (statements, documents not booked,
 * lines to decide), what to check yourself and what waits for the accountant, and the settlement Whombat will draft.
 * After: who filed it and when, the settlement's draft or booking, whether it is paid, and a correction when the books
 * changed since. Whombat files nothing: *Filed* records that the owner or the accountant did. A box at session minor 49.
 */
import { useFinanceChange, useFinanceVatFiling } from '@whombat/client/finance/react';
import type {
  FinanceAdministration,
  FinanceVatFilingView,
  VatFiledBy,
  VatFilingBlock,
  VatFilingRecord,
  VatManualRubric,
  VatSettlementPreviewLine,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { addDays, monthOf } from '@whombat/core/finance';
import { AlertTriangle, Info, Stamp } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { FinanceFormat } from './format';
import {
  ChoiceList,
  ChoiceOption,
  FinanceModal,
  fin,
  Notice,
  Refusal,
  StatusChip,
  TabLink,
  today,
} from './parts';
import css from './VatFiling.module.css';

const MANUAL: readonly VatManualRubric[] = ['3c', '5d', '5e', '5f'];

/** Whole euros as the box keeps them (cents), from what was typed: a whole number, a minus allowed. */
export function wholeEurosInput(text: string): number | null | 'invalid' {
  const v = text.trim().replace(/[\s.]/g, '').replace('−', '-');
  if (v === '') return null;
  if (!/^-?\d{1,9}$/.test(v)) return 'invalid';
  return Number(v) * 100;
}

export function VatFiling({
  burrow,
  admin,
  period,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  period: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const [marking, setMarking] = useState(false);
  const read = useFinanceVatFiling({ params: { burrow }, query: { administrationId: admin.id, period } });
  const view = read.data;
  if (!view) return null;
  if (view.unavailable)
    return view.unavailable === 'cash_scheme' ? (
      <p className={fin.shadow} data-vat-filing-unavailable={view.unavailable}>
        <Icon icon={Info} size={16} />
        <span>{t('fin.vf.unavailable.cash_scheme')}</span>
      </p>
    ) : null;
  return (
    <>
      {view.filing ? (
        <Filed burrow={burrow} admin={admin} view={view} filing={view.filing} fmt={fmt} />
      ) : (
        <NotFiled admin={admin} view={view} fmt={fmt} onMark={() => setMarking(true)} />
      )}
      <LateDocuments view={view} fmt={fmt} />
      {marking ? (
        <MarkFiled burrow={burrow} admin={admin} view={view} fmt={fmt} onClose={() => setMarking(false)} />
      ) : null}
    </>
  );
}

/** A block's own key: each bank account's gap, or the kind (one of each). */
function blockKey(block: VatFilingBlock): string {
  if (block.kind === 'statements')
    return `statements:${block.bankAccountId}:${block.gap}:${block.after}:${block.before}`;
  return block.kind === 'role' ? `role:${block.role}` : block.kind;
}

function blockWords(block: VatFilingBlock, fmt: FinanceFormat): string {
  const { t } = fmt;
  switch (block.kind) {
    case 'statements': {
      const account = block.bankAccountName;
      if (block.gap === 'between' && block.after && block.before)
        return t('fin.vf.block.between', {
          account,
          after: fmt.dayShort(block.after),
          before: fmt.dayShort(block.before),
        });
      if (block.gap === 'before' && block.before)
        return t('fin.vf.block.before', { account, day: fmt.dayShort(block.before) });
      if (block.gap === 'after' && block.after)
        return t('fin.vf.block.after', { account, day: fmt.dayShort(block.after) });
      return t('fin.vf.block.no_statements', { account });
    }
    case 'documents':
      return fmt.tp('fin.vf.block.documents', block.count);
    case 'review':
      return fmt.tp('fin.vf.block.review', block.count);
    case 'role':
      return t('fin.vf.block.role', { role: t(`fin.acc.role.${block.role}` as never) });
  }
}

function NotFiled({
  admin,
  view,
  fmt,
  onMark,
}: {
  admin: FinanceAdministration;
  view: FinanceVatFilingView;
  fmt: FinanceFormat;
  onMark: () => void;
}) {
  const { t } = fmt;
  const waits = view.blocks.length > 0;
  return (
    <section
      className={cx(fin.card, waits && fin.qcard)}
      data-vat-filing="open"
      data-vat-filing-blocks={view.blocks.length}
    >
      <div className={fin.ch}>
        <span className={cx(fin.ic, waits && fin.icWarn)}>
          <Icon icon={Stamp} size={18} />
        </span>
        <div>
          <h3>{t('fin.vf.markTitle')}</h3>
          <small>{t('fin.vf.markLine')}</small>
        </div>
        <div className={fin.chRight}>
          <button
            type="button"
            className={cx(fin.btn, fin.primary, fin.small)}
            data-vat-mark-filed=""
            disabled={waits}
            onClick={onMark}
          >
            {t('fin.vf.markButton')}
          </button>
        </div>
      </div>
      {waits ? (
        <div className={css.list} data-vat-filing-waits="">
          <div className={css.listHead}>{t('fin.vf.waitsOn')}</div>
          {view.blocks.map((b) => (
            <div key={blockKey(b)} className={css.item} data-vat-block={b.kind}>
              <Icon icon={AlertTriangle} size={16} />
              <span>{blockWords(b, fmt)}</span>
            </div>
          ))}
        </div>
      ) : null}
      <div className={css.notes}>
        {view.checkYourself.length > 0 ? (
          <p className={fin.shadow} data-vat-check-yourself={view.checkYourself.join(',')}>
            <Icon icon={Info} size={16} />
            <span>{t('fin.vf.checkYourself', { boxes: view.checkYourself.join(', ') })}</span>
          </p>
        ) : null}
        {view.accountantItems > 0 ? (
          <p className={fin.shadow} data-vat-accountant-items={view.accountantItems}>
            <Icon icon={Info} size={16} />
            <span>
              {fmt.tp('fin.vf.forAccountant', view.accountantItems)}{' '}
              <TabLink
                tab="reports"
                search={{ admin: admin.id, report: 'accountant', period: view.period }}
                className={fin.linkish}
              >
                {t('fin.vf.forAccountantOpen')}
              </TabLink>
            </span>
          </p>
        ) : null}
        {view.openingBalance ? (
          <p className={fin.shadow} data-vat-opening={view.openingBalance.balance}>
            <Icon icon={Info} size={16} />
            <span>
              {t('fin.vf.opening', {
                amount: fmt.money(view.openingBalance.balance, admin.baseCurrency),
                day: fmt.dayShort(view.openingBalance.asOf),
              })}
            </span>
          </p>
        ) : null}
        {view.handSettlements.length > 0 ? (
          <p className={fin.shadow} data-vat-hand-settlements={view.handSettlements.length}>
            <Icon icon={Info} size={16} />
            <span>{fmt.tp('fin.vf.hand', view.handSettlements.length)}</span>
          </p>
        ) : null}
      </div>
      {view.preview.kind === 'lines' ? (
        <div data-vat-preview="lines">
          <div className={css.listHead}>{t('fin.vf.preview', { day: fmt.dayShort(view.settlementDay) })}</div>
          <SettlementLines lines={view.preview.lines} admin={admin} fmt={fmt} />
        </div>
      ) : view.preview.kind === 'nothing' ? (
        <p className={cx(fin.shadow, css.pad)} data-vat-preview="nothing">
          <Icon icon={Info} size={16} />
          <span>{t('fin.vf.previewNothing')}</span>
        </p>
      ) : null}
    </section>
  );
}

function SettlementLines({
  lines,
  admin,
  fmt,
}: {
  lines: readonly VatSettlementPreviewLine[];
  admin: FinanceAdministration;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  return (
    <div className={fin.tableWrap}>
      <table className={fin.tbl}>
        <thead>
          <tr>
            <th>{t('fin.vf.col.account')}</th>
            <th className={fin.num}>{t('fin.vf.col.debit')}</th>
            <th className={fin.num}>{t('fin.vf.col.credit')}</th>
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <tr key={l.accountCode} data-settlement-line={l.part}>
              <td>
                <span className={cx(fin.code, fin.codeInk)}>{l.accountCode}</span> {l.accountName ?? ''}
                <span className={css.part}>{t(`fin.vf.part.${l.part}`)}</span>
              </td>
              <td className={fin.num}>{l.debit ? fmt.money(l.debit, admin.baseCurrency) : ''}</td>
              <td className={fin.num}>{l.credit ? fmt.money(l.credit, admin.baseCurrency) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** How the payment stands, in words: to pay or to get back. */
function paymentWords(filing: VatFilingRecord, admin: FinanceAdministration, fmt: FinanceFormat): string {
  const { t } = fmt;
  const due = filing.fiveG ?? 0;
  if (filing.payment === 'nothing' || due === 0) return t('fin.vf.pay.nothing');
  const side = due < 0 ? 'get' : 'pay';
  if (filing.payment === 'part')
    return t(`fin.vf.${side}.part`, {
      paid: fmt.money(Math.abs(filing.paid), admin.baseCurrency),
      amount: fmt.money(Math.abs(due), admin.baseCurrency),
    });
  return t(`fin.vf.${side}.${filing.payment}`);
}

function Filed({
  burrow,
  admin,
  view,
  filing,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  view: FinanceVatFilingView;
  filing: VatFilingRecord;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const undo = useFinanceChange(burrow, api.finance.vatFilingUndo);
  const s = filing.settlement;
  const correction = view.correction;
  return (
    <section className={fin.card} data-vat-filing="filed" data-vat-settled={filing.settled ? '' : undefined}>
      <div className={fin.ch}>
        <span className={fin.ic}>
          <Icon icon={Stamp} size={18} />
        </span>
        <div>
          <h3>{t(`fin.vf.filed.${filing.filedBy}`, { day: fmt.dayShort(filing.filedOn) })}</h3>
          <small>
            {filing.fiveG === null
              ? t('fin.vf.filedNoFiveG')
              : t('fin.vf.filedFiveG', { amount: fmt.whole(filing.fiveG / 100) })}
          </small>
        </div>
        <div className={fin.chRight}>
          {filing.settled ? (
            <StatusChip tone="ok">{t('fin.vf.settled')}</StatusChip>
          ) : (
            <StatusChip tone={filing.payment === 'open' || filing.payment === 'part' ? 'warn' : 'plain'}>
              <span data-vat-payment={filing.payment}>{paymentWords(filing, admin, fmt)}</span>
            </StatusChip>
          )}
        </div>
      </div>
      <div className={css.list}>
        <div className={css.item} data-vat-settlement={s.state}>
          <Icon icon={Info} size={16} />
          <span>
            {s.state === 'posted' && s.entryDate
              ? t('fin.vf.settlement.posted', { day: fmt.dayShort(s.entryDate) })
              : t(`fin.vf.settlement.${s.state}`)}
            {s.entryDate && (s.state === 'draft' || s.state === 'posted') ? (
              <>
                {' '}
                <TabLink
                  tab="reports"
                  search={{ admin: admin.id, report: 'bookings', period: monthOf(s.entryDate) }}
                  className={fin.linkish}
                >
                  {t('fin.open')}
                </TabLink>
              </>
            ) : null}
          </span>
        </div>
        {filing.settled ? (
          <div className={css.item}>
            <Icon icon={Info} size={16} />
            <span>{paymentWords(filing, admin, fmt)}</span>
          </div>
        ) : null}
      </div>
      {correction ? (
        <div className={css.pad} data-vat-correction={correction.rule}>
          <Notice warn>
            <span>
              {t(`fin.vf.correction.${correction.rule}`, {
                amount: fmt.money(Math.abs(correction.difference), admin.baseCurrency),
                day: correction.deadline ? fmt.dayShort(correction.deadline) : '',
              })}
            </span>
          </Notice>
        </div>
      ) : null}
      <div className={css.foot}>
        <Refusal error={undo.error} />
        <button
          type="button"
          className={fin.linkish}
          data-vat-filing-undo=""
          disabled={undo.isPending}
          onClick={() => undo.mutate({ body: { administrationId: admin.id, period: view.period } })}
        >
          {t('fin.vf.undo')}
        </button>
      </div>
    </section>
  );
}

function LateDocuments({ view, fmt }: { view: FinanceVatFilingView; fmt: FinanceFormat }) {
  const { t } = fmt;
  if (view.lateDocuments.length === 0) return null;
  return (
    <section className={fin.card} data-vat-late={view.lateDocuments.length}>
      <div className={fin.ch}>
        <span className={fin.ic}>
          <Icon icon={Info} size={18} />
        </span>
        <div>
          <h3>{t('fin.vf.late')}</h3>
          <small>{t('fin.vf.lateNote')}</small>
        </div>
      </div>
      {view.lateDocuments.map((d) => (
        <div key={d.dossierId} className={fin.row} data-vat-late-document={d.dossierId}>
          <div className={fin.tx}>
            <b>{[d.counterpartyName, d.invoiceNumber].filter(Boolean).join(' · ') || t('fin.open')}</b>
            <small>
              {t('fin.vf.lateLine', {
                issued: fmt.dayShort(d.issueDate),
                arrived: fmt.dayShort(d.arrivedOn),
              })}
            </small>
          </div>
        </div>
      ))}
    </section>
  );
}

/** The dialog: the day it was filed, who filed it, 5g as filed and the boxes filled in by hand. */
function MarkFiled({
  burrow,
  admin,
  view,
  fmt,
  onClose,
}: {
  burrow: string;
  admin: FinanceAdministration;
  view: FinanceVatFilingView;
  fmt: FinanceFormat;
  onClose: () => void;
}) {
  const { t } = fmt;
  const day = today();
  const file = useFinanceChange(burrow, api.finance.vatFile);
  const [filedOn, setFiledOn] = useState(day > view.to ? day : addDays(view.to, 1));
  const [filedBy, setFiledBy] = useState<VatFiledBy>(
    admin.officialFiler === 'accountant' ? 'accountant' : 'owner',
  );
  const [fiveG, setFiveG] = useState(view.fiveGWhole === null ? '' : String(view.fiveGWhole / 100));
  const [manual, setManual] = useState<Partial<Record<VatManualRubric, string>>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (filedOn <= view.to || filedOn > day) return setProblem(t('fin.vf.filedOnRange'));
    const five = wholeEurosInput(fiveG);
    const figures = MANUAL.flatMap((rubric) => {
      const v = wholeEurosInput(manual[rubric] ?? '');
      return v === null ? [] : [{ rubric, amount: v }];
    });
    if (five === 'invalid' || figures.some((f) => f.amount === 'invalid'))
      return setProblem(t('fin.vf.wholeEuros'));
    setProblem(null);
    file.mutate(
      {
        body: {
          administrationId: admin.id,
          period: view.period,
          filedOn,
          filedBy,
          fiveG: five,
          manual: figures as { rubric: VatManualRubric; amount: number }[],
          figuresKey: view.figuresKey,
        },
      },
      { onSuccess: onClose },
    );
  };
  return (
    <FinanceModal
      title={t('fin.vf.modalTitle', { period: fmt.period(view.period) })}
      onClose={onClose}
      width="md"
    >
      <form onSubmit={submit} className={fin.modalBody} data-vat-mark-form="">
        <div className={cx(fin.form, fin.flush)}>
          <div className={fin.fld}>
            <label htmlFor="fin-vf-on">{t('fin.vf.filedOn')}</label>
            <input
              id="fin-vf-on"
              className={fin.inp}
              type="date"
              min={addDays(view.to, 1)}
              max={day}
              value={filedOn}
              onChange={(e) => setFiledOn(e.target.value)}
            />
          </div>
          <div className={fin.fld}>
            <label htmlFor="fin-vf-5g">{t('fin.vf.fiveG')}</label>
            <input
              id="fin-vf-5g"
              className={cx(fin.inp, fin.inpNum)}
              inputMode="numeric"
              value={fiveG}
              onChange={(e) => setFiveG(e.target.value)}
            />
            {view.fiveGWhole !== null ? (
              <div className={fin.hint}>
                {t('fin.vf.fiveGHint', { amount: fmt.whole(view.fiveGWhole / 100) })}
              </div>
            ) : null}
          </div>
          {/* Not a field: a field's label style would undo the choice cards' own. */}
          <div className={fin.full}>
            <span className={fin.fldLabel}>{t('fin.vf.who')}</span>
            <ChoiceList label={t('fin.vf.who')} flush>
              {(['owner', 'accountant'] as const).map((who) => (
                <ChoiceOption
                  key={who}
                  name="fin-vf-who"
                  checked={filedBy === who}
                  onChoose={() => setFiledBy(who)}
                >
                  {t(who === 'owner' ? 'fin.vf.byOwner' : 'fin.vf.byAccountant')}
                </ChoiceOption>
              ))}
            </ChoiceList>
          </div>
          <div className={cx(fin.fld, fin.full)}>
            <span className={fin.fldLabel}>{t('fin.vf.manual')}</span>
            <div className={css.manual}>
              {MANUAL.map((rubric) => (
                <label key={rubric} className={css.manualBox}>
                  <span className={cx(fin.code, fin.codeInk)}>{rubric}</span>
                  <input
                    className={cx(fin.inp, fin.inpNum)}
                    inputMode="numeric"
                    aria-label={rubric}
                    value={manual[rubric] ?? ''}
                    onChange={(e) => setManual((m) => ({ ...m, [rubric]: e.target.value }))}
                  />
                </label>
              ))}
            </div>
            <div className={fin.hint}>{t('fin.vf.manualHint')}</div>
          </div>
        </div>
        <Notice>
          <span>{t('fin.vf.note')}</span>
        </Notice>
        {problem ? <p className={fin.formError}>{problem}</p> : null}
        <Refusal error={file.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={file.isPending}>
            {t('fin.vf.confirm')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
