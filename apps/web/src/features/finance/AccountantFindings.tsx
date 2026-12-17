/**
 * What Finance found comparing the accountant's documents with the books (Whombat finance.md, “The accountant's
 * documents”): one row per finding with its figures and why, the one press it suggests, putting it away and bringing it
 * back. A press carries the figures the owner saw, so a press on figures that moved since is refused, not applied. VAT
 * box figures say “To check” while Whombat infers which box each is.
 */
import {
  findingActBody,
  findingInferred,
  findingPresses,
  isVatBoxKey,
  sortFindings,
} from '@whombat/client/finance';
import { useFinanceAccountantFindingAct } from '@whombat/client/finance/accountant-react';
import type { FinanceAccountantFinding } from '@whombat/core';
import { ChevronRight } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import css from './Accountant.module.css';
import {
  accountantFormat,
  factCode,
  factName,
  findingFigures,
  findingOursColumn,
  findingTitle,
  findingWhy,
} from './accountantWords';
import type { FinanceFormat } from './format';
import { Dot, fin, Refusal, TabLink } from './parts';

/** “To check”: a VAT box Whombat placed itself, with its reason as the marker's title. */
export function ToCheck({ fmt }: { fmt: FinanceFormat }) {
  const { t } = fmt;
  return (
    <span className={cx(fin.src, fin.srcAi, css.toCheck)} title={t('fin.acd.toCheckTitle')} data-inferred="">
      <span aria-hidden="true">{t('fin.acd.toCheck')}</span>
      <span className={fin.srOnly}>{t('fin.acd.toCheckTitle')}</span>
    </span>
  );
}

/** The findings card: open ones first, then done; the ones put away behind a press. */
export function AccountantFindingsCard({
  burrow,
  findings,
  fmt,
  onOpenFile,
  openFileId,
  title,
}: {
  burrow: string;
  findings: readonly FinanceAccountantFinding[];
  fmt: FinanceFormat;
  onOpenFile?: ((fileId: string) => void) | undefined;
  /** The file whose page this is: a finding about it offers no way to it. */
  openFileId?: string | undefined;
  title?: string;
}) {
  const { t, tp } = fmt;
  const [showAway, setShowAway] = useState(false);
  const sorted = sortFindings(findings);
  const open = sorted.filter((f) => f.state === 'open').length;
  const away = sorted.filter((f) => f.state === 'dismissed');
  const shown = sorted.filter((f) => f.state !== 'dismissed' || showAway);
  return (
    <section className={fin.card} data-accountant-findings={open}>
      <div className={fin.ch}>
        <div>
          <h3>{title ?? t('fin.acd.found')}</h3>
          <small>{open ? tp('fin.acd.foundOpen', open) : t('fin.acd.foundNone')}</small>
        </div>
      </div>
      {shown.map((finding, i) => (
        <FindingRow
          key={finding.key}
          burrow={burrow}
          finding={finding}
          first={i === 0}
          fmt={fmt}
          onOpenFile={onOpenFile}
          openFileId={openFileId}
        />
      ))}
      {away.length ? (
        <div className={css.away}>
          <span>{tp('fin.acd.away', away.length)}</span>
          <button
            type="button"
            className={fin.linkish}
            aria-expanded={showAway}
            onClick={() => setShowAway((s) => !s)}
            data-accountant-away=""
          >
            {showAway ? t('fin.acd.hideAway') : t('fin.acd.showAway')}
          </button>
        </div>
      ) : null}
    </section>
  );
}

/** One finding: its title, why, figures, its press and its details. */
export function FindingRow({
  burrow,
  finding,
  first,
  fmt,
  onOpenFile,
  openFileId,
}: {
  burrow: string;
  finding: FinanceAccountantFinding;
  first: boolean;
  fmt: FinanceFormat;
  onOpenFile?: ((fileId: string) => void) | undefined;
  openFileId?: string | undefined;
}) {
  const { t } = fmt;
  const words = accountantFormat(fmt);
  const act = useFinanceAccountantFindingAct(burrow);
  const [details, setDetails] = useState(false);
  const presses = findingPresses(finding);
  const inferred = findingInferred(finding);
  const figures = findingFigures(finding, words);
  const title = findingTitle(finding, words);
  const press = (action: 'apply' | 'dismiss' | 'reopen') =>
    act.mutate({ body: findingActBody(finding, action) });
  const fileId = finding.fileIds[0];
  // A month's dividend tax finding names all its returns: on one of their own pages it opens none of them.
  const openFile =
    fileId && !(openFileId && finding.fileIds.includes(openFileId)) && onOpenFile
      ? () => onOpenFile(fileId)
      : null;
  // A comparison with the bank names the payment it found: the Bank tab opens on it.
  const paymentId = finding.bankLineIds?.[0];
  const tone = finding.state === 'open' ? 'warn' : finding.state === 'done' ? 'ok' : 'off';
  return (
    <>
      <div
        className={cx(fin.row, css.finding, first && fin.first)}
        data-accountant-finding={finding.key}
        data-finding-state={finding.state}
      >
        <Dot tone={tone} />
        <div className={fin.tx}>
          <b>
            {title}
            {inferred ? <ToCheck fmt={fmt} /> : null}
          </b>
          {finding.state === 'open' ? <small>{findingWhy(finding, words)}</small> : null}
          {figures ? <span className={css.figures}>{figures}</span> : null}
          {openFile || paymentId ? (
            <span className={css.showDoc}>
              {openFile ? (
                <button type="button" className={fin.linkish} onClick={openFile} data-finding-file={fileId}>
                  {t('fin.acd.showDoc')}
                </button>
              ) : null}
              {paymentId ? (
                <TabLink
                  tab="bank"
                  search={{ admin: finding.administrationId, payment: paymentId }}
                  className={fin.linkish}
                  data-finding-payment={paymentId}
                >
                  {t('fin.acd.showPayment')}
                </TabLink>
              ) : null}
            </span>
          ) : null}
          <Refusal error={act.error} />
        </div>
        <div className={css.findingActs}>
          {finding.state === 'done' ? (
            <span className={cx(fin.chipSt, fin.ok)}>
              <Dot tone="ok" />
              {t('fin.acd.done')}
            </span>
          ) : null}
          {finding.state === 'dismissed' ? (
            <span className={cx(fin.chipSt, fin.off)}>{t('fin.acd.awayChip')}</span>
          ) : null}
          {finding.rows.length ? (
            <button
              type="button"
              className={css.toggle}
              aria-expanded={details}
              onClick={() => setDetails((d) => !d)}
              data-finding-details=""
            >
              <Icon icon={ChevronRight} size={14} />
              {details ? t('fin.acd.hideDetails') : t('fin.acd.details')}
            </button>
          ) : null}
          {presses.map((p) =>
            p === 'apply' && finding.suggestion ? (
              <button
                key={p}
                type="button"
                className={cx(fin.btn, fin.small, fin.primary)}
                disabled={act.isPending}
                onClick={() => press('apply')}
                data-finding-press="apply"
              >
                {t(`fin.acd.do.${finding.suggestion}`)}
              </button>
            ) : p === 'dismiss' ? (
              <button
                key={p}
                type="button"
                className={cx(fin.btn, fin.small)}
                disabled={act.isPending}
                onClick={() => press('dismiss')}
                data-finding-press="dismiss"
              >
                {t('fin.acd.dismiss')}
              </button>
            ) : p === 'reopen' ? (
              <button
                key={p}
                type="button"
                className={cx(fin.btn, fin.small)}
                disabled={act.isPending}
                onClick={() => press('reopen')}
                data-finding-press="reopen"
              >
                {t('fin.acd.reopen')}
              </button>
            ) : null,
          )}
        </div>
      </div>
      {details && finding.rows.length ? (
        <div className={css.details} data-finding-rows="">
          <FindingRows finding={finding} fmt={fmt} />
          {inferred ? <p className={fin.shadow}>{t('fin.acd.inferredLine')}</p> : null}
        </div>
      ) : null}
    </>
  );
}

/** A finding's rows: each figure in the books, the accountant's, and the difference. */
function FindingRows({ finding, fmt }: { finding: FinanceAccountantFinding; fmt: FinanceFormat }) {
  const { t } = fmt;
  const words = accountantFormat(fmt);
  const m = (n: number | null) => (n === null ? t('fin.none') : fmt.money(n, finding.currency ?? 'EUR'));
  return (
    <div className={fin.tableWrap}>
      <table className={fin.tbl}>
        <thead>
          <tr>
            <th colSpan={2}>{t('fin.acd.col.figure')}</th>
            <th className={fin.num}>{t(findingOursColumn(finding))}</th>
            <th className={fin.num}>{t('fin.cmp.col.theirs')}</th>
            <th className={fin.num}>{t('fin.cmp.col.diff')}</th>
          </tr>
        </thead>
        <tbody>
          {finding.rows.map((r) => (
            <tr key={r.key} data-finding-row={r.key}>
              <td className={cx(fin.code, fin.codeInk)}>{factCode(r.key)}</td>
              <td className={fin.nm}>
                {factName(r.key, words)}
                {isVatBoxKey(r.key) && findingInferred({ rows: [r] }) ? <ToCheck fmt={fmt} /> : null}
              </td>
              <td className={fin.num}>{m(r.ours)}</td>
              <td className={fin.num}>{m(r.theirs)}</td>
              <td className={cx(fin.num, r.difference ? fin.warnText : fin.mutd)}>
                {r.difference ? m(r.difference) : t('fin.none')}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
