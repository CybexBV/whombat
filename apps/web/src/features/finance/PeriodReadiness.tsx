/**
 * Short “Ready for your accountant” checklist for one VAT period (“Ready to file” for an owner who files from these
 * books). Rendered as a standalone card on Reports → VAT return, where the page's own bar has the button to download the
 * accountant package, and as a compact section on Overview's business card when a VAT return is due within 30 days,
 * with that button and a link to the period's VAT return.
 */

import { useFinanceVatFiling } from '@whombat/client/finance/react';
import { waitingOnlyForBank } from '@whombat/client/finance/review';
import { useSessionProtocol } from '@whombat/client/react';
import type { FinanceAdministration, FinancePeriodReadiness, PackagePeriodKey } from '@whombat/core';
import { periodKind, periodRange } from '@whombat/core/finance';
import { FINANCE_PERIOD_PACKAGE_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { AlertCircle, Check, ClipboardCheck, Download, Info } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import type { FinanceFormat } from './format';
import css from './PeriodReadiness.module.css';
import { fin, StatusChip, TabLink } from './parts';
import { packageRange } from './periodPackage';
import { accountantListOf } from './search';
import { usePackageDownload } from './usePackageDownload';

/** Read the same checklist as Reports after the last question. An empty queue alone says nothing
 * about missing statements, documents still being read or differences with the accountant. */
export function ReviewResult({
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
  const view = useFinanceVatFiling({ params: { burrow }, query: { administrationId: admin.id, period } });
  const { t } = fmt;
  const check = view.error ? undefined : view.data?.readiness;
  if (view.isFetching)
    return (
      <p className={fin.hint} role="status">
        {t('fin.focus.checking')}
      </p>
    );
  if (!check || check.filed)
    return (
      <p className={fin.only} role="status">
        {check?.filed ? t('fin.ready.filed') : t('fin.focus.checklist', { period: fmt.period(period) })}
        <TabLink tab="reports" search={{ admin: admin.id, report: 'vat', period }} className={fin.linkish}>
          {t('fin.ready.openVatReturn')}
        </TabLink>
      </p>
    );
  return <PeriodReadiness burrow={burrow} admin={admin} readiness={check} fmt={fmt} compact />;
}

export function PeriodReadiness({
  burrow,
  admin,
  readiness,
  compact = false,
  packageButton = true,
  fmt,
}: {
  burrow: string;
  admin: Pick<FinanceAdministration, 'id' | 'name' | 'fiscalYearStartMonth' | 'officialFiler'>;
  readiness: FinancePeriodReadiness;
  /** Compact embeds inside Overview's business card; default renders its own card on VAT return. */
  compact?: boolean;
  /** Its own *Download package*; off where the page already shows one for the same period. */
  packageButton?: boolean;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const protocol = useSessionProtocol();
  const packageOn = packageButton && protocolAtLeast(protocol, FINANCE_PERIOD_PACKAGE_MINOR);
  // The period's VAT return, where its lines are decided; linked from the Overview, which doesn't show them.
  const vatReturn = { admin: admin.id, report: 'vat' as const, period: readiness.period };
  const pkg = usePackageDownload(burrow, admin, fmt);
  const pkgPeriod = readiness.packagePeriod as PackagePeriodKey;
  // A yearly return's package is its calendar year, the days the checklist counts, not the fiscal year of that number;
  // a monthly return's is its quarter, which the button names.
  const pkgVatYear = periodKind(readiness.period) === 'year';
  const pkgDays = packageRange(pkgPeriod, admin.fiscalYearStartMonth, pkgVatYear);
  const shownDays = periodRange(readiness.period);
  const pkgOtherDays = pkgDays.from !== shownDays.from || pkgDays.to !== shownDays.to;
  // Payments on suspense wait for the accountant when one keeps the books (the package carries them), else until the
  // owner decides, which holds the period up. The period's accountant's list shows them either way.
  const setAside = readiness.setAsidePayments ?? 0;
  const forAccountant = admin.officialFiler === 'accountant';
  const setAsideWords = forAccountant ? 'fin.ready.setAsidePayments' : 'fin.ready.setAsidePaymentsLater';
  const setAsideWaits = setAside > 0 && !forAccountant;
  const setAsideList = accountantListOf(admin.id, readiness.period);
  const unrouted = readiness.unroutedDocuments ?? 0;
  const periodName = fmt.period(readiness.period);
  // An owner who files from these books has no accountant to get it ready for.
  const ownBooks = admin.officialFiler === 'whombat';
  const title = t(
    readiness.ready ? (ownBooks ? 'fin.ready.titleOwn' : 'fin.ready.title') : 'fin.focus.checklist',
    { period: periodName },
  );
  // Nor a comparison with an accountant's figures, unless they imported some or a difference is open.
  const missing = readiness.missingStatement;
  const gap = missing ? { bank: missing.bankAccountId, since: missing.from, until: missing.to } : null;
  const waiting = readiness.waitingForBank;
  const waitingOnly = waitingOnlyForBank(readiness, forAccountant);
  const status = (
    <StatusChip tone={readiness.ready ? 'ok' : waitingOnly ? 'plain' : 'warn'}>
      {t(
        readiness.ready
          ? 'fin.ready.statusReady'
          : waitingOnly
            ? 'fin.focus.waitBank'
            : 'fin.ready.statusNotReady',
      )}
    </StatusChip>
  );
  const showDifferences = !ownBooks || readiness.hasAccountantFigures || readiness.differencesOpen > 0;
  const subtitle = readiness.filed
    ? t('fin.ready.filed')
    : readiness.due
      ? t('fin.ready.due', { day: fmt.dayShort(readiness.due) })
      : null;

  // What the set-aside payments wait for, warning only when they wait for the owner, with the list that shows them.
  const setAsideRow = (
    <>
      <span className={cx(css.itemIcon, setAsideWaits ? css.iconWarn : css.iconInfo)}>
        <Icon icon={setAsideWaits ? AlertCircle : Info} size={15} />
      </span>
      <span className={cx(css.itemText, setAsideWaits && css.itemWarn)}>
        {fmt.tp(setAsideWords, setAside)}
      </span>
      <TabLink
        tab="reports"
        search={setAsideList}
        className={cx(fin.linkish, css.itemLink)}
        data-readiness-set-aside=""
      >
        {t('fin.ready.seeSetAside')}
      </TabLink>
    </>
  );

  const list = (
    <>
      <ul className={css.list}>
        {/* Statements */}
        <li
          className={css.item}
          data-readiness-item="statements"
          data-readiness-ok={readiness.statementsCovered ? '1' : '0'}
        >
          <span
            className={cx(
              css.itemIcon,
              readiness.statementsCovered ? css.iconOk : waiting ? css.iconInfo : css.iconWarn,
            )}
          >
            <Icon icon={readiness.statementsCovered ? Check : waiting ? Info : AlertCircle} size={15} />
          </span>
          <span className={cx(css.itemText, !readiness.statementsCovered && !waiting && css.itemWarn)}>
            {readiness.noBankAccounts
              ? t('fin.ready.noBank')
              : readiness.statementsCovered
                ? t('fin.ready.statementsOk', { day: fmt.dayShort(readiness.to) })
                : gap && missing
                  ? t(missing.checkBalances ? 'fin.focus.checkBalances' : 'fin.focus.statement', {
                      account: missing.name,
                      from: fmt.day(gap.since),
                      to: fmt.day(gap.until),
                    })
                  : waiting
                    ? t('fin.focus.waitBank')
                    : t('fin.ready.statementsMissing', { day: fmt.dayShort(readiness.to) })}
          </span>
          {!readiness.statementsCovered && !readiness.noBankAccounts && !waiting ? (
            <TabLink
              tab="import"
              search={{ admin: admin.id, kind: 'camt053', needs: readiness.period, ...gap }}
              className={cx(fin.linkish, css.itemLink)}
            >
              {t('fin.ready.openImport')}
            </TabLink>
          ) : null}
        </li>

        {/* Unexplained payments */}
        <li
          className={css.item}
          data-readiness-item="payments"
          data-readiness-ok={readiness.unexplainedPayments === 0 && !setAsideWaits ? '1' : '0'}
        >
          {readiness.unexplainedPayments !== 0 ? (
            <>
              <span className={cx(css.itemIcon, css.iconWarn)}>
                <Icon icon={AlertCircle} size={15} />
              </span>
              <span className={cx(css.itemText, css.itemWarn)}>
                {fmt.tp('fin.ready.paymentsWait', readiness.unexplainedPayments)}
              </span>
              <TabLink
                tab="todo"
                search={{ admin: admin.id, needs: readiness.period }}
                className={cx(fin.linkish, css.itemLink)}
              >
                {t('fin.ready.openTodo')}
              </TabLink>
            </>
          ) : setAside === 0 ? (
            <>
              <span className={cx(css.itemIcon, css.iconOk)}>
                <Icon icon={Check} size={15} />
              </span>
              <span className={css.itemText}>{t('fin.ready.paymentsOk')}</span>
            </>
          ) : (
            setAsideRow
          )}
        </li>

        {/* Payments set aside, beside payments not explained yet */}
        {readiness.unexplainedPayments !== 0 && setAside > 0 ? (
          <li
            className={css.item}
            data-readiness-item="set-aside-payments"
            data-readiness-ok={setAsideWaits ? '0' : '1'}
          >
            {setAsideRow}
          </li>
        ) : null}

        {/* Waiting documents; with none of this business's but some still asking which business, only those */}
        {readiness.waitingDocuments === 0 && unrouted > 0 ? null : (
          <li
            className={css.item}
            data-readiness-item="documents"
            data-readiness-ok={readiness.waitingDocuments === 0 ? '1' : '0'}
          >
            <span className={cx(css.itemIcon, readiness.waitingDocuments === 0 ? css.iconOk : css.iconWarn)}>
              <Icon icon={readiness.waitingDocuments === 0 ? Check : AlertCircle} size={15} />
            </span>
            <span className={cx(css.itemText, readiness.waitingDocuments !== 0 && css.itemWarn)}>
              {readiness.waitingDocuments === 0
                ? t('fin.ready.docsOk')
                : fmt.tp('fin.ready.docsWait', readiness.waitingDocuments)}
            </span>
            {readiness.waitingDocuments > 0 ? (
              <TabLink
                tab="todo"
                search={{ admin: admin.id, needs: readiness.period }}
                className={cx(fin.linkish, css.itemLink)}
              >
                {t('fin.ready.openTodo')}
              </TabLink>
            ) : null}
          </li>
        )}

        {/* Documents still asking which business they belong to: they may be this one's */}
        {unrouted > 0 ? (
          <li className={css.item} data-readiness-item="unrouted-documents" data-readiness-ok="0">
            <span className={cx(css.itemIcon, css.iconWarn)}>
              <Icon icon={AlertCircle} size={15} />
            </span>
            <span className={cx(css.itemText, css.itemWarn)}>
              {fmt.tp('fin.ready.unroutedDocs', unrouted)}
            </span>
            <TabLink tab="todo" search={{ admin: 'staging' }} className={cx(fin.linkish, css.itemLink)}>
              {t('fin.ready.openTodo')}
            </TabLink>
          </li>
        ) : null}

        {/* VAT lines waiting for a decision */}
        {readiness.reviewLines > 0 ? (
          <li className={css.item} data-readiness-item="review" data-readiness-ok="0">
            <span className={cx(css.itemIcon, css.iconWarn)}>
              <Icon icon={AlertCircle} size={15} />
            </span>
            <span className={cx(css.itemText, css.itemWarn)}>
              {fmt.tp('fin.ready.vatLinesWait', readiness.reviewLines)}
            </span>
            {compact ? (
              <TabLink tab="reports" search={vatReturn} className={cx(fin.linkish, css.itemLink)}>
                {t('fin.ready.openVatReturn')}
              </TabLink>
            ) : null}
          </li>
        ) : null}

        {/* Differences with the accountant's figures */}
        {showDifferences ? (
          <li
            className={css.item}
            data-readiness-item="differences"
            data-readiness-ok={readiness.differencesOpen === 0 ? '1' : '0'}
          >
            <span
              className={cx(
                css.itemIcon,
                readiness.differencesOpen > 0
                  ? css.iconWarn
                  : readiness.hasAccountantFigures
                    ? css.iconOk
                    : css.iconInfo,
              )}
            >
              <Icon
                icon={
                  readiness.differencesOpen > 0 ? AlertCircle : readiness.hasAccountantFigures ? Check : Info
                }
                size={15}
              />
            </span>
            <span className={cx(css.itemText, readiness.differencesOpen > 0 && css.itemWarn)}>
              {readiness.differencesOpen > 0
                ? fmt.tp('fin.ready.diffWait', readiness.differencesOpen)
                : readiness.hasAccountantFigures
                  ? t('fin.ready.diffOk')
                  : t('fin.ready.diffNone')}
            </span>
            {readiness.differencesOpen > 0 ? (
              <TabLink
                tab="reports"
                search={{ admin: admin.id, report: 'compare', period: readiness.period }}
                className={cx(fin.linkish, css.itemLink)}
              >
                {t('fin.ready.openCompare')}
              </TabLink>
            ) : null}
          </li>
        ) : null}

        {/* Bookings whose VAT is a guess, for whoever files to check */}
        {readiness.vatGuesses > 0 ? (
          <li className={css.item} data-readiness-item="vat-guesses">
            <span className={cx(css.itemIcon, css.iconInfo)}>
              <Icon icon={Info} size={15} />
            </span>
            <span className={css.itemText}>
              {fmt.tp(ownBooks ? 'fin.ready.vatGuessesOwn' : 'fin.ready.vatGuesses', readiness.vatGuesses)}
            </span>
            {compact ? (
              <TabLink tab="reports" search={vatReturn} className={cx(fin.linkish, css.itemLink)}>
                {t('fin.ready.openVatReturn')}
              </TabLink>
            ) : null}
          </li>
        ) : null}
      </ul>

      {pkg.busy ? (
        <div className={css.status} role="status" data-package-busy={pkg.busy}>
          <span>{t('fin.rep.packageBusy', { dates: pkg.busyDates ?? '' })}</span>
          <button type="button" className={cx(fin.btn, fin.small)} onClick={pkg.abort}>
            {t('fin.cancel')}
          </button>
        </div>
      ) : null}
      {pkg.failed ? (
        <p className={fin.formError} data-package-error={pkg.failed}>
          {t(pkg.failed === 'too_large' ? 'fin.rep.packageTooLarge' : 'fin.rep.packageFailed')}
        </p>
      ) : null}
    </>
  );

  const downloadBtn = packageOn ? (
    <button
      type="button"
      className={cx(fin.btn, fin.small, css.dlBtn)}
      disabled={pkg.busy !== null}
      data-export-package={pkgPeriod}
      data-readiness-package=""
      onClick={() => void pkg.download(pkgPeriod, pkgVatYear)}
    >
      <Icon icon={Download} size={14} />
      <span>
        {pkgOtherDays
          ? t('fin.ready.downloadPackagePeriod', { dates: pkg.datesOf(pkgPeriod, pkgVatYear) })
          : t('fin.ready.downloadPackage')}
      </span>
    </button>
  ) : null;

  if (compact) {
    return (
      <div
        className={css.section}
        data-period-readiness={readiness.period}
        data-readiness-ready={readiness.ready ? '1' : '0'}
      >
        <div className={css.head}>
          <div className={css.headText}>
            <h3 className={css.title}>
              <TabLink
                tab="reports"
                search={vatReturn}
                className={css.titleLink}
                data-readiness-open=""
                data-readiness-heading={ownBooks ? 'own' : 'accountant'}
              >
                {title}
              </TabLink>
            </h3>
            {subtitle ? <small className={css.sub}>{subtitle}</small> : null}
          </div>
          <div className={css.acts}>
            {status}
            {downloadBtn}
          </div>
        </div>
        {list}
      </div>
    );
  }

  return (
    <section
      className={cx(fin.card, !readiness.ready && !waitingOnly && fin.qcard)}
      data-period-readiness={readiness.period}
      data-readiness-ready={readiness.ready ? '1' : '0'}
    >
      <div className={cx(fin.ch, css.cardHead)}>
        <span className={cx(fin.ic, !readiness.ready && !waitingOnly && fin.icWarn)}>
          <Icon icon={ClipboardCheck} size={18} />
        </span>
        <div>
          <h3 data-readiness-heading={ownBooks ? 'own' : 'accountant'}>{title}</h3>
          {subtitle ? <small>{subtitle}</small> : null}
        </div>
        <div className={cx(fin.chRight, css.acts)}>
          {status}
          {downloadBtn}
        </div>
      </div>
      <div className={css.cardBody}>{list}</div>
    </section>
  );
}
