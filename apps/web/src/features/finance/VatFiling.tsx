/**
 * Reports → VAT return, under the copy of the return: marking it filed (Whombat docs/architecture/finance.md, “VAT
 * return: filed, settled, paid”). Before *Filed*: what still stands in the way (statements, documents not booked,
 * lines to decide), what to check yourself and what waits for the accountant, and the settlement Whombat will draft.
 * After: who filed it and when, the settlement's draft or booking, whether it is paid, and a correction when the books
 * changed since; a filed return stays in view after the business's VAT settings change. Whombat files nothing:
 * *Filed* records that the owner or the accountant did. A box at session minor 72.
 */
import { useFinanceChange, useFinanceChart, useFinanceVatFiling } from '@whombat/client/finance/react';
import type {
  FinanceAdministration,
  FinanceVatFilingView,
  VatFilingBlock,
  VatFilingRecord,
  VatSettlementPreviewLine,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { addDays, monthOf } from '@whombat/core/finance';
import { AlertTriangle, ChevronDown, ChevronUp, Info, Stamp } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useAccountLabel } from './accountNames';
import type { FinanceFormat } from './format';
import { DossierLink, FinanceModal, fin, Notice, Refusal, StatusChip, TabLink } from './parts';
import { accountantListOf } from './search';
import css from './VatFiling.module.css';
import { MarkFiled } from './VatFilingMark';
import { correctionWords, lateDocumentLine } from './vatAccountantRows';
import { quietBlock } from './vatFilingInput';

/** The VAT the panel can say for a period that can't be marked filed. */
const UNAVAILABLE_SAID = new Set(['cash_scheme', 'overlaps', 'settled_undone']);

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
  // A filed return stays in view (with its payment and its undo) after the period stopped being one Whombat can file.
  if (view.unavailable && !view.filing)
    return UNAVAILABLE_SAID.has(view.unavailable) ? (
      <p className={fin.shadow} data-vat-filing-unavailable={view.unavailable}>
        <Icon icon={Info} size={16} />
        <span>
          {t(`fin.vf.unavailable.${view.unavailable as 'cash_scheme' | 'overlaps' | 'settled_undone'}`)}
        </span>
      </p>
    ) : null;
  return (
    <>
      {view.filing ? (
        <Filed burrow={burrow} admin={admin} view={view} filing={view.filing} fmt={fmt} />
      ) : (
        <NotFiled burrow={burrow} admin={admin} view={view} fmt={fmt} onMark={() => setMarking(true)} />
      )}
      <LateDocuments view={view} fmt={fmt} />
      {marking && !view.filing ? (
        <MarkFiled burrow={burrow} admin={admin} view={view} fmt={fmt} onClose={() => setMarking(false)} />
      ) : null}
    </>
  );
}

/** A block's own key: each bank account's gap, or the kind (one of each). */
function blockKey(block: VatFilingBlock): string {
  if (block.kind === 'statements')
    return `statements:${block.bankAccountId}:${block.gap}:${block.after}:${block.before}:${block.incompleteImport ? 'importing' : ''}`;
  return block.kind === 'role' ? `role:${block.role}` : block.kind;
}

function blockWords(block: VatFilingBlock, fmt: FinanceFormat): string {
  const { t } = fmt;
  switch (block.kind) {
    case 'statements': {
      const account = block.bankAccountName;
      // The block names the days around the statement whose import didn't finish; the words name its own days.
      if (block.incompleteImport && block.after && block.before)
        return t('fin.vf.block.incompleteImport', {
          account,
          from: fmt.dayShort(addDays(block.after, 1)),
          to: fmt.dayShort(addDays(block.before, -1)),
        });
      if (block.gap === 'between' && block.after && block.before)
        return t('fin.vf.block.between', {
          account,
          after: fmt.dayShort(block.after),
          before: fmt.dayShort(block.before),
        });
      const words =
        block.gap === 'before' && block.before
          ? t('fin.vf.block.before', { account, day: fmt.dayShort(block.before) })
          : block.gap === 'after' && block.after
            ? t('fin.vf.block.after', { account, day: fmt.dayShort(block.after) })
            : t('fin.vf.block.no_statements', { account });
      return block.confirmable ? `${words} ${t('fin.vf.block.orConfirm')}` : words;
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
  burrow,
  admin,
  view,
  fmt,
  onMark,
}: {
  burrow: string;
  admin: FinanceAdministration;
  view: FinanceVatFilingView;
  fmt: FinanceFormat;
  onMark: () => void;
}) {
  const { t } = fmt;
  const [detailsOpen, setDetailsOpen] = useState(false);
  // The VAT accounts named as the owner's screens name them: by name, their numbers only when this browser shows them.
  const chart = useFinanceChart(burrow, view.openingBalance ? admin.id : null);
  const label = useAccountLabel();
  const accountName = (code: string) => {
    const account = chart.data?.accounts.find((a) => a.code === code);
    return account ? label(account) : code;
  };
  // An account without statements up to the end is confirmed in the dialog; anything else waits.
  const waits = view.blocks.some((b) => !quietBlock(b));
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
      {view.blocks.length > 0 ? (
        <div className={css.list} data-vat-filing-waits="">
          <div className={css.listHead}>{t('fin.vf.waitsOn')}</div>
          {view.blocks.map((b) => (
            <div
              key={blockKey(b)}
              className={css.item}
              data-vat-block={b.kind}
              data-vat-block-quiet={quietBlock(b) ? '' : undefined}
              data-vat-block-importing={b.kind === 'statements' && b.incompleteImport ? '' : undefined}
            >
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
              {fmt.tp(
                admin.officialFiler === 'whombat' ? 'fin.vf.forYou' : 'fin.vf.forAccountant',
                view.accountantItems,
              )}{' '}
              <TabLink tab="reports" search={accountantListOf(admin.id, view.period)} className={fin.linkish}>
                {t('fin.vf.forAccountantOpen')}
              </TabLink>
            </span>
          </p>
        ) : null}
        {/* Said once the chart is in, so a number never stands in for a name. */}
        {view.openingBalance && !chart.isPending ? (
          <p className={fin.shadow} data-vat-opening={view.openingBalance.balance}>
            <Icon icon={Info} size={16} />
            <span>
              {t('fin.vf.opening', {
                accounts: view.openingBalance.accounts
                  .map((a) => `${accountName(a.accountCode)} ${fmt.money(a.balance, admin.baseCurrency)}`)
                  .join(', '),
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
        <div className={css.detailsWrap}>
          <div className={css.detailsRow}>
            <span className={css.detailsNote}>
              {t('fin.vf.previewSummary', { day: fmt.dayShort(view.settlementDay) })}
            </span>
            <button
              type="button"
              className={css.detailsBtn}
              aria-expanded={detailsOpen}
              data-vat-accounting-details=""
              onClick={() => setDetailsOpen((v) => !v)}
            >
              <span>{t(detailsOpen ? 'fin.vf.accountingDetailsHide' : 'fin.vf.accountingDetails')}</span>
              <Icon icon={detailsOpen ? ChevronUp : ChevronDown} size={14} />
            </button>
          </div>
          {detailsOpen ? (
            <div data-vat-preview="lines">
              <div className={css.listHead}>
                {t('fin.vf.preview', { day: fmt.dayShort(view.settlementDay) })}
              </div>
              <SettlementLines lines={view.preview.lines} admin={admin} fmt={fmt} />
            </div>
          ) : null}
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
  // Without a 5g Whombat can't tell what was due, so it never says “Nothing to pay”.
  if (filing.payment === 'unknown' || filing.fiveG === null) return t('fin.vf.pay.unknown');
  const due = filing.fiveG;
  if (filing.payment === 'nothing' || due === 0) return t('fin.vf.pay.nothing');
  const side = due < 0 ? 'get' : 'pay';
  if (filing.payment === 'part')
    return t(`fin.vf.${side}.part`, {
      paid: fmt.money(Math.abs(filing.paid), admin.baseCurrency),
      amount: fmt.money(Math.abs(due), admin.baseCurrency),
    });
  return t(filing.payment === 'paid' ? `fin.vf.${side}.paid` : `fin.vf.${side}.open`);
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
  const [asking, setAsking] = useState(false);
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
            <StatusChip
              tone={
                filing.fiveG !== null && (filing.payment === 'open' || filing.payment === 'part')
                  ? 'warn'
                  : 'plain'
              }
            >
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
            <span>{correctionWords(correction, admin.baseCurrency, fmt)}</span>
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
          onClick={() => setAsking(true)}
        >
          {t('fin.vf.undo')}
        </button>
      </div>
      {asking ? (
        <FinanceModal
          title={t('fin.vf.undoAsk', { period: fmt.period(view.period) })}
          onClose={() => setAsking(false)}
        >
          <div className={fin.modalBody} data-vat-undo-ask="">
            <p className={fin.txt}>{t('fin.vf.undoLine')}</p>
            <Refusal error={undo.error} />
            <div className={fin.modalActions}>
              <button type="button" className={fin.btn} onClick={() => setAsking(false)}>
                {t('fin.cancel')}
              </button>
              <button
                type="button"
                className={cx(fin.btn, fin.primary)}
                data-vat-undo-confirm=""
                disabled={undo.isPending}
                onClick={() =>
                  undo.mutate(
                    { body: { administrationId: admin.id, period: view.period } },
                    { onSuccess: () => setAsking(false) },
                  )
                }
              >
                {t('fin.vf.undoConfirm')}
              </button>
            </div>
          </div>
        </FinanceModal>
      ) : null}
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
          <small>
            {t(view.lateDocuments.some((d) => d.nextYear) ? 'fin.vf.lateNoteNextYear' : 'fin.vf.lateNote')}
          </small>
        </div>
      </div>
      {view.lateDocuments.map((d) => (
        <div
          key={d.dossierId}
          className={fin.row}
          data-vat-late-document={d.dossierId}
          data-vat-late-asked={d.asked ? '' : undefined}
        >
          <div className={fin.tx}>
            <b>
              <DossierLink id={d.dossierId} className={fin.linkish}>
                {[d.counterpartyName, d.invoiceNumber].filter(Boolean).join(' · ') || t('fin.open')}
              </DossierLink>
            </b>
            <small>{lateDocumentLine(d, fmt)}</small>
          </div>
        </div>
      ))}
    </section>
  );
}
