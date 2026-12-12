/**
 * Finance → Overview (`/finance`; Whombat finance.md, docs/design-handoff/finance): how each business is doing. First
 * one bar of what waits in To do (by the effort it asks, with Start), then a card per business with its figures from
 * its own books (in the bank, the result this year, the VAT of this period, owed both ways; each opening the page
 * behind it), then where documents come in from, and last the quiet line that these books sit next to the
 * accountant's. Under the tiles, on a newer box, what to keep aside for tax (`SetAside`). An older box (session minor
 * below 32) has no figures: each business's card lists what waits in it.
 */
import { Link } from '@tanstack/react-router';
import { financeSettingsHref } from '@whombat/client/finance';
import { useFinanceMailSources, useFinanceOverview } from '@whombat/client/finance/react';
import { useConnectors, useSessionProtocol } from '@whombat/client/react';
import type {
  FinanceAdministration,
  FinanceAdministrationSummary,
  FinanceBusinessFigures,
  FinanceCompleteBlocker,
  FinanceCompleteUpTo,
  FinanceStatus,
  FinanceTodoCounts,
  OverviewThresholdNote,
} from '@whombat/core';
import {
  isNoVatReturns,
  isNoVatScheme,
  isWeekendDate,
  periodRange,
  rangeIncludesKor,
  vatPeriodOf,
  vatSchemeOn,
  vatSchemeRefDay,
} from '@whombat/core/finance';
import { FINANCE_DEADLINES_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { Building2, ChevronDown, ChevronUp, Eye, Mail, SquareCheckBig } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { useNavigateHref } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useNow } from '../messaging/useRoom';
import deadlineCss from './BusinessDeadlines.module.css';
import stripCss from './BusinessStrip.module.css';
import { deadlinePeriodLabel, type FinanceFormat } from './format';
import { MoneyPicture } from './MoneyPicture';
import { waitingRows } from './model';
import extraCss from './OverviewExtras.module.css';
import { PeriodReadiness } from './PeriodReadiness';
import { businessesWords, Chevron, DossierLink, Dot, fin, readingWords, TabLink, today } from './parts';
import { ReviewLink } from './ReviewLink';
import { SetAside } from './SetAside';
import { accountantListOf, type FinanceSearch, STAGING } from './search';

export function Overview({
  burrow,
  status,
  admins,
  search,
  counts,
  figures,
  fmt,
}: {
  burrow: string;
  status: FinanceStatus;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  /** To do's counts for the business shown (all of them without); null on an older box. */
  counts: FinanceTodoCounts | null | undefined;
  /** Whether the box has the figures (session minor 33). */
  figures: boolean;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const only = search.admin && search.admin !== STAGING ? search.admin : undefined;
  const overview = useFinanceOverview(
    figures ? { params: { burrow }, query: only ? { administrationId: only } : {} } : null,
  );
  const byId = new Map(admins.map((a) => [a.id, a]));
  const summaries = status.administrations.filter((s) => !only || s.id === only);
  const figuresOf = new Map((overview.data?.businesses ?? []).map((b) => [b.administrationId, b]));
  // Where the owner files every business shown from these books, there is no accountant's to keep them next to.
  const ownBooks =
    summaries.length > 0 && summaries.every((s) => byId.get(s.id)?.officialFiler === 'whombat');
  return (
    <div className={fin.body} data-finance-overview="">
      {figures && counts ? <WaitBar counts={counts} search={only ? { admin: only } : {}} fmt={fmt} /> : null}
      {figures ? <MoneyPicture summaries={summaries} figuresOf={figuresOf} only={only} fmt={fmt} /> : null}
      <div className={fin.two}>
        {summaries.map((s) =>
          figures ? (
            <FiguresCard
              key={s.id}
              burrow={burrow}
              summary={s}
              admin={byId.get(s.id)}
              figures={figuresOf.get(s.id)}
              fmt={fmt}
            />
          ) : (
            <WorkCard key={s.id} summary={s} admin={byId.get(s.id)} fmt={fmt} />
          ),
        )}
      </div>
      <ComingIn burrow={burrow} admins={admins} fmt={fmt} />
      <p className={fin.quiet} data-overview-shadow={ownBooks ? 'own' : ''}>
        <Icon icon={Eye} size={16} />
        <span>{t(ownBooks ? 'fin.ov.shadowOwn' : 'fin.ov.shadow')}</span>
      </p>
    </div>
  );
}

/** Everything To do holds, by the effort it asks, with Start; a calm row when nothing waits. */
function WaitBar({
  counts,
  search,
  fmt,
}: {
  counts: FinanceTodoCounts;
  search: FinanceSearch;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const total = counts.ready + counts.choice + counts.look;
  const reading = counts.reading ? (
    <small className={fin.reading}>{fmt.tp('fin.ov.reading', counts.reading)}</small>
  ) : null;
  if (total === 0)
    return (
      <section className={fin.calmBar} data-finance-wait="0">
        <Dot tone="ok" />
        <div className={fin.waitText}>
          <span>{t('fin.ov.nothing')}</span>
          {reading}
        </div>
      </section>
    );
  const pills = [
    { n: counts.ready, key: 'fin.ov.pillReady' as const },
    { n: counts.choice, key: 'fin.ov.pillChoice' as const },
    { n: counts.look, key: 'fin.ov.pillLook' as const },
  ].filter((p) => p.n > 0);
  return (
    <section className={fin.wait} data-finance-wait={total}>
      <span className={fin.ic}>
        <Icon icon={SquareCheckBig} size={18} />
      </span>
      <div className={fin.waitText}>
        <b>{fmt.tp('fin.ov.waits', total)}</b>
        <div className={fin.pills}>
          {pills.map((p) => (
            <span key={p.key} className={fin.pill}>
              {fmt.tp(p.key, p.n)}
            </span>
          ))}
        </div>
        {reading}
      </div>
      <ReviewLink search={search} className={cx(fin.btn, fin.primary, fin.startBtn)}>
        {t('fin.ov.start')}
      </ReviewLink>
    </section>
  );
}

function BusinessHead({
  summary,
  admin,
  fmt,
}: {
  summary: FinanceAdministrationSummary;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const endedOn = admin?.endedOn ?? summary.endedOn ?? null;
  const day = today();
  const stopped = endedOn !== null && day > endedOn;
  const facts = [
    admin?.registrationId ? t('fin.kvk', { number: admin.registrationId }) : null,
    !stopped &&
    admin &&
    !isNoVatScheme(vatSchemeOn(admin.vatSchemes, vatSchemeRefDay(day, admin.startDate), admin.vatFiling))
      ? t(`fin.vatEvery.${admin.vatPeriod}`)
      : null,
  ].filter(Boolean);
  return (
    <div className={cx(fin.ch, fin.chWrap, fin.bizHead)}>
      <span className={fin.ic}>
        <Icon icon={Building2} size={18} />
      </span>
      <div>
        <h2>{summary.legalName}</h2>
        {facts.length ? <small>{facts.join(' · ')}</small> : null}
      </div>
      {endedOn ? (
        <span className={cx(fin.chRight, fin.chipSt, fin.off)} data-business-stopped={endedOn}>
          <Dot tone="off" />
          {t(stopped ? 'fin.ov.stopped' : 'fin.ov.stopsOn', { date: fmt.day(endedOn) })}
        </span>
      ) : null}
    </div>
  );
}

/**
 * The dot between two parts of a line. A phone drops it and starts the next part on a line of its own, so a wrapped
 * line never starts with a dot.
 */
function DotSep() {
  return (
    <span className={extraCss.dotSep} aria-hidden="true">
      {' · '}
    </span>
  );
}

/** Whole euros (or whole units of the books' currency) from cents, as the tiles show them. */
function whole(cents: number, currency: string, fmt: FinanceFormat): string {
  const units = Math.round(cents / 100);
  return currency === 'EUR' ? fmt.whole(units) : fmt.money(units * 100, currency).replace(/[.,]\d+$/, '');
}

/** A business's figures: four tiles, each opening the page behind it, and its closed month and who files. */
function FiguresCard({
  burrow,
  summary,
  admin,
  figures,
  fmt,
}: {
  burrow: string;
  summary: FinanceAdministrationSummary;
  admin: FinanceAdministration | undefined;
  figures: FinanceBusinessFigures | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const [whyOpen, setWhyOpen] = useState(false);
  const navigateHref = useNavigateHref();
  const deadlinesOn = protocolAtLeast(useSessionProtocol(), FINANCE_DEADLINES_MINOR);
  const search = { admin: summary.id };
  const noReturns = figures?.vat?.scheme === 'kor' || figures?.vat?.scheme === 'exempt';
  // Input VAT deducted in a period without returns makes its figure no incidental return: bookings to check.
  const deductsWithoutReturns = noReturns && (figures?.vat?.inputVat ?? 0) !== 0;
  const incidental = !deductsWithoutReturns && figures?.vat?.amount !== 0;
  // Where the scheme changed in the period, what is due by its day is the regular return's alone; what its KOR or exempt
  // days owe is an incidental return's, shown apart, and input VAT booked on those days is to check as well.
  const split = figures?.vat?.split;
  const deductsOnNoReturnsDays = deductsWithoutReturns || (split?.inputVat ?? 0) !== 0;
  const regular = split?.regular ?? figures?.vat?.amount ?? 0;
  const vatDays = figures?.vat ? periodRange(figures.vat.period) : null;
  const endedOn = admin?.endedOn ?? summary.endedOn ?? null;
  const stopped = endedOn !== null && today() > endedOn;
  const korInPeriod =
    !!admin &&
    !!vatDays &&
    rangeIncludesKor(admin.vatSchemes, vatDays.from, vatDays.to, admin.vatFiling, admin.startDate);

  // Small-print caveats moved off the tiles behind card-level *Why?* so every tile stays one scannable line. Away from
  // its tile each is a whole sentence naming its figure, and an owner who keeps the books meets no accountant in them.
  const cardWhyItems: { key: string; node: ReactNode; warn?: boolean }[] = [];
  const ownBooks = (admin?.officialFiler ?? summary.officialFiler) === 'whombat';
  if (figures) {
    const bank = figures.bank;
    // Beside a difference the tile says the books' part itself; without one, Why? names the accounts it leaves out.
    if (
      bank &&
      bank.accounts > 0 &&
      bank.unexplained &&
      !bank.fromBooks &&
      (bank.withoutStatements ?? 0) > 0
    ) {
      cardWhyItems.push({
        key: 'bank-without',
        node: fmt.tp('fin.mp.whyWithoutStatements', bank.withoutStatements ?? 0),
      });
    }
    if (bank && bank.accounts > 0 && bank.otherCurrencies && bank.otherCurrencies.length > 0) {
      const balances = bank.otherCurrencies
        .map((c) =>
          c.amount !== null && c.at
            ? t('fin.mp.foreignOn', { amount: fmt.money(c.amount, c.currency), day: fmt.dayShort(c.at) })
            : t('fin.mp.foreignNoStatements', { currency: c.currency }),
        )
        .join(', ');
      cardWhyItems.push({
        key: 'bank-foreign',
        node: t('fin.mp.whyForeign', { currency: figures.currency, balances }),
      });
    }
    if (figures.result.beforeCorporateTax) {
      cardWhyItems.push({
        key: 'before-vpb',
        node: (
          <span data-result-before-vpb="">
            {t(ownBooks ? 'fin.mp.whyBeforeCorporateTaxOwn' : 'fin.mp.whyBeforeCorporateTax')}
          </span>
        ),
      });
    }
    if (figures.result.waitingPayments && figures.result.waitingPayments > 0) {
      cardWhyItems.push({
        key: 'waiting-payments',
        warn: true,
        node: (
          <span data-result-waiting={figures.result.waitingPayments}>
            {fmt.tp(
              ownBooks ? 'fin.mp.whyWaitingPaymentsOwn' : 'fin.fig.waitingPayments',
              figures.result.waitingPayments,
            )}
          </span>
        ),
      });
    }
    if (figures.vat && admin) {
      if (
        deadlinesOn &&
        !noReturns &&
        admin.vatFiling !== 'unity' &&
        figures.vat.due &&
        isWeekendDate(figures.vat.due)
      ) {
        cardWhyItems.push({ key: 'vat-weekend', node: t('fin.mp.whyVatWeekend') });
      }
      if (admin.vatCashScheme && !noReturns) {
        cardWhyItems.push({ key: 'vat-cash', node: t('fin.mp.whyVatCash') });
      }
      if (figures.vat.scheme === 'changed') {
        cardWhyItems.push({
          key: 'vat-changed',
          node: <span data-overview-vat-scheme-changed="">{t('fin.fig.vatSchemeMixed')}</span>,
        });
      }
      if (admin.vatFiling === 'mixed' && !noReturns) {
        cardWhyItems.push({
          key: 'vat-mixed',
          node: <span data-vat-mixed="">{t('fin.biz.vatMixedNote')}</span>,
        });
      }
      if (!noReturns && figures.vat.incomingWaiting && figures.vat.incomingWaiting > 0) {
        cardWhyItems.push({
          key: 'vat-incoming-waiting',
          warn: true,
          node: (
            <span data-vat-incoming-waiting={figures.vat.incomingWaiting}>
              {fmt.tp('fin.fig.vatIncomingWaiting', figures.vat.incomingWaiting)}
            </span>
          ),
        });
      }
      if (!noReturns && figures.vat.incomingOtherAnswers && figures.vat.incomingOtherAnswers > 0) {
        cardWhyItems.push({
          key: 'vat-incoming-other',
          node: (
            <span data-vat-incoming-other={figures.vat.incomingOtherAnswers}>
              {fmt.tp('fin.fig.vatIncomingOther', figures.vat.incomingOtherAnswers)}
            </span>
          ),
        });
      }
    }
  }

  return (
    <section className={fin.card} aria-label={summary.legalName} data-finance-business={summary.id}>
      <BusinessHead summary={summary} admin={admin} fmt={fmt} />
      {figures?.completeUpTo ? (
        <CompleteStrip
          admin={summary.id}
          action={figures.nextAction}
          complete={figures.completeUpTo}
          filer={summary.officialFiler}
          fmt={fmt}
        />
      ) : null}
      {figures ? (
        <div className={fin.tiles}>
          <BankTile
            figures={figures}
            fmt={fmt}
            onSettings={() => navigateHref(financeSettingsHref(summary.id))}
          />
          <TabLink
            tab="reports"
            search={{ ...search, report: 'profit_loss' }}
            className={fin.tile}
            data-finance-tile="result"
          >
            <span className={fin.label}>{t('fin.fig.result')}</span>
            <ResultValue figures={figures} fmt={fmt} />
            <span className={fin.tileS}>
              {[
                stopped && admin && endedOn < admin.startDate
                  ? t('fin.ov.stopped', { date: fmt.day(endedOn) })
                  : figures.result.to.slice(0, 4) !== today().slice(0, 4)
                    ? `${fmt.day(figures.result.from)} – ${fmt.day(figures.result.to)}`
                    : `${fmt.dayShort(figures.result.from)} – ${fmt.dayShort(figures.result.to)}`,
                lastYearWords(figures, fmt),
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          </TabLink>
          {figures.vat && admin ? (
            <TabLink
              tab="reports"
              search={{ ...search, report: 'vat', period: figures.vat.period }}
              className={fin.tile}
              data-finance-tile="vat"
            >
              <span className={fin.label}>
                {noReturns ? t('fin.fig.vat.noReturnsLabel') : t(`fin.fig.vat.${admin.vatPeriod}`)}
              </span>
              <span className={fin.tileV}>
                {/* Without a regular return no “to pay” or “to claim” says the direction: the sign says it. */}
                {whole(noReturns ? figures.vat.amount : Math.abs(regular), figures.currency, fmt)}
              </span>
              <span className={fin.tileS} data-overview-vat-scheme={figures.vat.scheme}>
                {figures.vat.scheme === 'kor'
                  ? t(incidental ? 'fin.fig.vatKorIncidental' : 'fin.fig.vatKorNoReturn')
                  : figures.vat.scheme === 'exempt'
                    ? t(incidental ? 'fin.fig.vatExemptIncidental' : 'fin.fig.vatExemptNoReturn')
                    : admin.vatFiling === 'unity'
                      ? t('fin.fig.vatUnity')
                      : figures.vat.due
                        ? t(regular < 0 ? 'fin.fig.toClaim' : 'fin.fig.toPay', {
                            day: fmt.dayShort(figures.vat.due),
                          })
                        : t(regular < 0 ? 'fin.fig.toClaimNoDue' : 'fin.fig.toPayNoDue')}
                {figures.vat.toReview > 0 ? (
                  <>
                    <DotSep />
                    <span
                      className={cx(fin.tileWarn, extraCss.dotPart)}
                      data-overview-vat-decide={figures.vat.toReview}
                    >
                      {fmt.tp('fin.fig.toDecide', figures.vat.toReview)}
                    </span>
                  </>
                ) : null}
              </span>
              {deductsOnNoReturnsDays ? (
                <span className={cx(fin.tileS, fin.tileWarn)} data-overview-vat-deducts="">
                  {t('fin.fig.vatNoReturnsDeducts')}
                </span>
              ) : null}
              {split && split.incidental !== 0 ? (
                <span className={fin.tileS} data-overview-vat-incidental={split.incidental}>
                  {t('fin.fig.vatIncidentalPart', { amount: whole(split.incidental, figures.currency, fmt) })}
                </span>
              ) : null}
            </TabLink>
          ) : null}
          <TabLink
            tab="reports"
            search={{ ...search, report: 'open' }}
            className={fin.tile}
            data-finance-tile="owed"
          >
            <span className={fin.label}>{t('fin.fig.owed')}</span>
            <span className={fin.tileV}>
              {whole(figures.receivable.amount, figures.currency, fmt)} <small>·</small>{' '}
              {whole(figures.payable.amount, figures.currency, fmt)}
            </span>
            <span className={fin.tileS}>
              {owedWho(figures, fmt)}
              {deadlinesOn && figures.overdueSalesCount && figures.overdueSalesCount > 0 ? (
                <>
                  {' · '}
                  <span className={fin.tileWarn} data-owed-overdue={figures.overdueSalesCount}>
                    {fmt.tp('fin.fig.overdueSales', figures.overdueSalesCount)}
                  </span>
                </>
              ) : null}
            </span>
          </TabLink>
        </div>
      ) : (
        <div className={fin.tiles} aria-busy="true" />
      )}
      {cardWhyItems.length > 0 ? (
        <div className={extraCss.whyBar}>
          <button
            type="button"
            className={extraCss.whyToggle}
            aria-expanded={whyOpen}
            data-business-why=""
            onClick={() => setWhyOpen((v) => !v)}
          >
            <span>{t(whyOpen ? 'fin.mp.cardWhyHide' : 'fin.mp.cardWhy')}</span>
            <Icon icon={whyOpen ? ChevronUp : ChevronDown} size={13} />
          </button>
          {whyOpen ? (
            <ul className={extraCss.whyList} data-business-why-panel="">
              {cardWhyItems.map((item) => (
                <li key={item.key} className={item.warn ? extraCss.whyWarn : undefined}>
                  {item.node}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {figures?.setAside && admin ? (
        <SetAside
          burrow={burrow}
          admin={admin}
          aside={figures.setAside}
          currency={figures.currency}
          fmt={fmt}
        />
      ) : null}
      {figures?.periodReadiness && admin ? (
        <PeriodReadiness
          burrow={burrow}
          admin={admin}
          readiness={figures.periodReadiness}
          compact
          fmt={fmt}
        />
      ) : null}
      {figures && !figures.vat && !stopped && admin && isNoVatReturns(admin.vatFiling) ? (
        <div className={fin.foot} data-overview-vat-note={admin.vatFiling}>
          <p className={stripCss.hint}>
            {t('fin.fig.vatNoReturns')}
            {admin.vatFiling === 'kor' ? ` ${t('fin.fig.vatKorLimit')}` : ''}
          </p>
        </div>
      ) : figures?.vat && (figures.vat.scheme === 'kor' || (!!figures.vat.scheme && korInPeriod)) ? (
        <div className={fin.foot} data-overview-vat-note="kor">
          <p className={stripCss.hint}>{t('fin.fig.vatKorLimit')}</p>
        </div>
      ) : null}
      {figures?.thresholds && figures.thresholds.length > 0 ? (
        <div className={fin.foot} data-overview-thresholds={figures.thresholds.length}>
          <div className={fin.tx}>
            {figures.thresholds.map((note) => (
              <ThresholdNoteLine
                key={`${note.kind}-${note.year ?? note.quarter ?? ''}`}
                adminId={summary.id}
                vatPeriod={figures.vat?.period ?? vatPeriodOf(today(), 'quarter')}
                currency={figures.currency}
                note={note}
                fmt={fmt}
              />
            ))}
          </div>
        </div>
      ) : null}
      {deadlinesOn &&
      figures &&
      figures.nextDeadline !== undefined &&
      (!stopped || figures.nextDeadline !== null) ? (
        <div
          className={cx(fin.foot, deadlineCss.ovRow)}
          data-overview-deadline={figures.nextDeadline?.kind ?? 'none'}
        >
          {figures.nextDeadline ? (
            <span className={cx(deadlineCss.ovText, figures.nextDeadline.overdue && fin.warnText)}>
              {t(figures.nextDeadline.overdue ? 'fin.dl.ovOverdue' : 'fin.dl.ovNext', {
                kind: t(`fin.dl.kind.${figures.nextDeadline.kind}`),
                period: deadlinePeriodLabel(
                  figures.nextDeadline.kind,
                  figures.nextDeadline.period,
                  admin?.fiscalYearStartMonth ?? 1,
                  fmt.period,
                ),
              })}
              <DotSep />
              <span className={extraCss.dotPart} data-overview-deadline-day={figures.nextDeadline.dueDate}>
                {fmt.dayShort(figures.nextDeadline.dueDate)}
                {figures.nextDeadline.weekend && figures.nextDeadline.kind === 'vat'
                  ? ` (${t('fin.dl.ovWeekend')})`
                  : ''}
                {/* A no-break space keeps the dot at the end of a line, never at the start of the next. */}
                {figures.nextDeadline.kind !== 'handover'
                  ? `\u00a0· ${t(`fin.filer.${figures.nextDeadline.filer}`)}`
                  : ''}
              </span>
            </span>
          ) : (
            <span className={deadlineCss.ovText}>{t('fin.dl.ovNone')}</span>
          )}
          <Link
            to="/settings"
            search={{ tab: 'finance', admin: summary.id } as never}
            className={cx(fin.linkish, deadlineCss.ovLink)}
          >
            {t('fin.dl.ovManage')}
          </Link>
        </div>
      ) : null}
      <div className={fin.foot}>
        <span>
          {summary.closedThrough
            ? t('fin.fig.lastClosed', { month: fmt.period(summary.closedThrough) })
            : t('fin.fig.noneClosed')}
        </span>
        <span>{t('fin.fig.files', { filer: t(`fin.filer.${summary.officialFiler}`) })}</span>
      </div>
    </section>
  );
}

function completeBlockerWords(
  blocker: FinanceCompleteBlocker,
  fmt: FinanceFormat,
  filer: FinanceAdministrationSummary['officialFiler'],
): string {
  const { t } = fmt;
  switch (blocker.kind) {
    case 'before_start':
      return t('fin.complete.block.before_start');
    case 'no_bank_account':
      return t('fin.complete.block.no_bank_account');
    case 'no_statements':
      return blocker.accountName
        ? t('fin.complete.block.no_statementsAccount', { account: blocker.accountName })
        : t('fin.complete.block.no_statements');
    case 'statement_gap':
      return blocker.accountName
        ? t('fin.complete.block.statement_gapAccount', { account: blocker.accountName })
        : t('fin.complete.block.statement_gap');
    case 'statements_end':
      return blocker.accountName
        ? t('fin.complete.block.statements_endAccount', {
            account: blocker.accountName,
            day: fmt.dayShort(blocker.day),
          })
        : t('fin.complete.block.statements_end', { day: fmt.dayShort(blocker.day) });
    case 'set_aside_payments':
      return fmt.tp(
        filer === 'accountant'
          ? 'fin.complete.block.set_aside_payments'
          : 'fin.complete.block.set_aside_paymentsLater',
        blocker.count,
        { day: fmt.dayShort(blocker.firstDay) },
      );
    case 'unrouted_documents':
      return fmt.tp('fin.complete.block.unrouted_documents', blocker.count, {
        day: fmt.dayShort(blocker.firstDay),
      });
    case 'unexplained_payments':
      return fmt.tp('fin.complete.block.unexplained_payments', blocker.count, {
        day: fmt.dayShort(blocker.firstDay),
      });
    case 'waiting_documents':
      return fmt.tp('fin.complete.block.waiting_documents', blocker.count, {
        day: fmt.dayShort(blocker.firstDay),
      });
  }
}

function CompleteStrip({
  admin,
  action,
  complete,
  filer,
  fmt,
}: {
  admin: string;
  action: FinanceBusinessFigures['nextAction'];
  complete: FinanceCompleteUpTo;
  filer: FinanceAdministrationSummary['officialFiler'];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const navigate = useNavigateHref();
  const { blocker, upTo } = complete;
  // A recent statement end is routine. Don't turn yesterday's bank balance into a daily alarm.
  const quiet = action?.kind === 'wait_bank';
  const explain = blocker && (!quiet || !upTo);
  const open = () => {
    if (quiet || !blocker || !explain || blocker.kind === 'before_start') return null;
    if (action?.kind === 'document')
      return (
        <DossierLink
          id={action.dossierId}
          search={{ admin: blocker.kind === 'unrouted_documents' ? STAGING : admin, from: 'todo' }}
          className={fin.linkish}
        >
          {t('fin.open')}
        </DossierLink>
      );
    if (blocker.kind === 'no_bank_account')
      return (
        <button type="button" className={fin.linkish} onClick={() => navigate(financeSettingsHref(admin))}>
          {t('fin.open')}
        </button>
      );
    if (
      blocker.kind === 'no_statements' ||
      blocker.kind === 'statement_gap' ||
      blocker.kind === 'statements_end'
    ) {
      const bank =
        action?.kind === 'statement'
          ? { bank: action.bankAccountId, since: action.from, until: action.to }
          : {};
      return (
        <TabLink tab="import" search={{ admin, kind: 'camt053', ...bank }} className={fin.linkish}>
          {t('fin.ready.openImport')}
        </TabLink>
      );
    }
    if (blocker.kind === 'set_aside_payments')
      return (
        <TabLink
          tab="reports"
          search={accountantListOf(admin, blocker.firstDay.slice(0, 7))}
          className={fin.linkish}
        >
          {t('fin.ready.seeSetAside')}
        </TabLink>
      );
    if (blocker.kind === 'unexplained_payments')
      return (
        <TabLink
          tab="bank"
          search={{ admin, ...(action?.kind === 'payment' ? { payment: action.bankLineId } : {}) }}
          className={fin.linkish}
        >
          {t('fin.focus.openPayment', { day: fmt.dayShort(blocker.firstDay) })}
        </TabLink>
      );
    return (
      <TabLink
        tab="todo"
        search={{ admin: blocker.kind === 'unrouted_documents' ? STAGING : admin }}
        className={fin.linkish}
      >
        {t('fin.ready.openTodo')}
      </TabLink>
    );
  };
  return (
    <div
      className={extraCss.complete}
      data-complete-up-to={upTo ?? 'none'}
      data-complete-blocker={blocker?.kind ?? ''}
    >
      <Dot tone={blocker?.kind === 'before_start' ? 'off' : explain ? 'warn' : 'ok'} />
      <b>{upTo ? t('fin.complete.upTo', { day: fmt.dayShort(upTo) }) : t('fin.complete.none')}</b>
      {explain && blocker ? (
        <>
          <span className={extraCss.completeSep} aria-hidden="true">
            ·
          </span>
          <span className={extraCss.completeBlock}>
            {quiet
              ? t('fin.focus.waitBank')
              : action?.kind === 'statement' && 'accountName' in blocker && blocker.accountName
                ? t(action.checkBalances ? 'fin.focus.checkBalances' : 'fin.focus.statement', {
                    account: blocker.accountName,
                    from: fmt.day(action.from),
                    to: fmt.day(action.to),
                  })
                : completeBlockerWords(blocker, fmt, filer)}
          </span>
          {open()}
        </>
      ) : null}
    </div>
  );
}

function BankTile({
  figures,
  fmt,
  onSettings,
}: {
  figures: FinanceBusinessFigures;
  fmt: FinanceFormat;
  onSettings: () => void;
}) {
  const { t } = fmt;
  const bank = figures.bank;
  if (!bank)
    return (
      <div className={fin.tile} data-finance-tile="bank">
        <span className={fin.label}>{t('fin.fig.bank')}</span>
        <span className={fin.tileV}>—</span>
        <button type="button" className={cx(fin.linkish, fin.tileS)} onClick={onSettings}>
          {t('fin.fig.noBank')}
        </button>
      </div>
    );
  // A business in EUR (or another base currency) whose only bank accounts are in foreign currencies: say so clearly.
  if (bank.accounts === 0 && bank.otherCurrencies && bank.otherCurrencies.length > 0) {
    const foreignLines = bank.otherCurrencies
      .map((c) =>
        c.amount !== null && c.at
          ? t('fin.mp.foreignOn', { amount: fmt.money(c.amount, c.currency), day: fmt.dayShort(c.at) })
          : t('fin.mp.foreignNoStatements', { currency: c.currency }),
      )
      .join(' · ');
    return (
      <TabLink
        tab="bank"
        search={{ admin: figures.administrationId }}
        className={fin.tile}
        data-finance-tile="bank"
        data-bank-foreign-only=""
      >
        <span className={fin.label}>{t('fin.fig.bank')}</span>
        <span className={extraCss.foreignVal}>
          {figures.currency === 'EUR'
            ? t('fin.mp.foreignOnly')
            : t('fin.mp.foreignOnlyCur', { currency: figures.currency })}
        </span>
        <span className={fin.tileS}>{foreignLines}</span>
      </TabLink>
    );
  }
  const without = bank.withoutStatements ?? 0;
  // No account has a statement yet: the books' balance isn't the bank's, so the tile asks for statements instead.
  if (without > 0 && without >= bank.accounts)
    return (
      <div className={fin.tile} data-finance-tile="bank" data-bank-statements="none">
        <span className={fin.label}>{t('fin.fig.bank')}</span>
        <span className={fin.tileV}>—</span>
        <span className={fin.tileS}>
          {t('fin.fig.noStatements')} ·{' '}
          <TabLink
            tab="import"
            search={{ admin: figures.administrationId, kind: 'camt053' }}
            className={fin.linkish}
            data-bank-import=""
          >
            {t('fin.fig.importStatements')}
          </TabLink>
        </span>
      </div>
    );
  // Which part of the figure the books give, for accounts no statement covers: said beside a difference too.
  const fromBooks = bank.fromBooks
    ? t('fin.mp.fromBooksPart', { amount: fmt.money(bank.fromBooks, figures.currency) })
    : null;
  const sub = bank.unexplained ? (
    <>
      <span className={cx(fin.tileS, fin.tileWarn)}>
        {t('fin.fig.unexplained', { amount: fmt.money(Math.abs(bank.unexplained), figures.currency) })}
      </span>
      {fromBooks ? <span className={fin.tileS}>{fromBooks}</span> : null}
    </>
  ) : (
    <span className={fin.tileS}>
      {[
        bank.at ? t('fin.fig.bankOn', { day: fmt.dayShort(bank.at) }) : t('fin.fig.fromBooks'),
        bank.accounts > 1 ? fmt.tp('fin.fig.accounts', bank.accounts) : null,
        fromBooks ?? (without > 0 ? fmt.tp('fin.fig.withoutStatements', without) : null),
      ]
        .filter(Boolean)
        .join(' · ')}
    </span>
  );
  return (
    <TabLink
      tab="bank"
      search={{ admin: figures.administrationId }}
      className={fin.tile}
      data-finance-tile="bank"
    >
      <span className={fin.label}>{t('fin.fig.bank')}</span>
      <span className={fin.tileV}>{fmt.money(bank.amount, figures.currency)}</span>
      {sub}
    </TabLink>
  );
}

/** The result so far: “+” in the calm green when it is a profit, “−” in the normal ink when it is a loss. */
function ResultValue({ figures, fmt }: { figures: FinanceBusinessFigures; fmt: FinanceFormat }) {
  const amount = figures.result.amount;
  const text = whole(amount, figures.currency, fmt);
  return (
    <span className={cx(fin.tileV, amount > 0 && fin.up)} data-result={amount > 0 ? 'profit' : 'loss'}>
      {amount > 0 ? `+${text}` : text}
    </span>
  );
}

function lastYearWords(figures: FinanceBusinessFigures, fmt: FinanceFormat): string | null {
  const last = figures.result.lastYear;
  if (last === null) return null;
  const diff = figures.result.amount - last;
  const amount = whole(Math.abs(diff), figures.currency, fmt);
  if (Math.round(diff / 100) === 0) return fmt.t('fin.fig.same');
  return fmt.t(diff > 0 ? 'fin.fig.more' : 'fin.fig.less', { amount });
}

/** An older box's card: what waits in the business, each row opening its page, then its closed month and filer. */
function WorkCard({
  summary,
  admin,
  fmt,
}: {
  summary: FinanceAdministrationSummary;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const rows = waitingRows(summary.counts);
  return (
    <section className={fin.card} aria-label={summary.legalName} data-finance-business={summary.id}>
      <BusinessHead summary={summary} admin={admin} fmt={fmt} />
      {rows.length ? (
        rows.map((r) => (
          <TabLink
            key={r.key}
            tab={r.tab}
            search={{ admin: summary.id, ...(r.report ? { report: r.report } : {}) }}
            className={fin.wr}
          >
            <span>{t(r.key)}</span>
            <b className={r.warn ? fin.warn : undefined}>{r.count}</b>
            <Chevron />
          </TabLink>
        ))
      ) : (
        <div className={fin.calm}>
          <Dot tone="ok" />
          {t('fin.ov.calm')}
        </div>
      )}
      <div className={fin.facts}>
        <div>
          <span className={fin.label}>{t('fin.ov.lastClosed')}</span>
          <b>{summary.closedThrough ? fmt.period(summary.closedThrough) : t('fin.ov.noneClosed')}</b>
        </div>
        <div>
          <span className={fin.label}>{t('fin.ov.filer')}</span>
          <b>{t(`fin.filer.${summary.officialFiler}`)}</b>
        </div>
      </div>
    </section>
  );
}

/** Where documents come in from: each mailbox Finance reads, how it is doing, and what the owner added. */
function ComingIn({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const now = useNow(60_000);
  const sources = useFinanceMailSources({ params: { burrow } });
  const connectors = useConnectors({}, { retry: false, staleTime: 60_000 });
  // The connection's address; while it isn't known (or the connection went), the folder Finance reads names it.
  const mailbox = (connectionId: string, folder: string) =>
    connectors.data?.connections.find((c) => c.id === connectionId)?.email ?? folder;
  return (
    <section className={fin.card} data-finance-coming="">
      <div className={fin.ch}>
        <span className={fin.ic}>
          <Icon icon={Mail} size={18} />
        </span>
        <div>
          <h2>{t('fin.ov.coming')}</h2>
          <small>{t('fin.ov.comingLine')}</small>
        </div>
      </div>
      {(sources.data?.sources ?? [])
        .filter((s) => s.enabled)
        .map((s) => (
          <div key={s.id} className={fin.row}>
            <div className={fin.tx}>
              <b>{mailbox(s.connectionId, s.folderName)}</b>
              <small>
                {t('fin.ov.mailLabel', {
                  label: s.folderName,
                  businesses: businessesWords(s.administrationIds, admins, fmt),
                })}
              </small>
              {s.counts.gone ? (
                <small className={fin.warnText} data-mail-gone={s.counts.gone}>
                  {fmt.tp('fin.mail.gone', s.counts.gone)}
                </small>
              ) : null}
            </div>
            <div className={fin.fg}>
              <small className={s.problem ? fin.warnText : undefined}>
                {s.problem
                  ? t('fin.ov.mailProblem')
                  : s.reading
                    ? readingWords(s.reading, fmt)
                    : s.lastSuccessAt
                      ? t('fin.ov.checked', { ago: fmt.ago(s.lastSuccessAt, now) })
                      : t('fin.ov.notChecked')}
              </small>
            </div>
          </div>
        ))}
      <div className={fin.row}>
        <div className={fin.tx}>
          <b>{t('fin.ov.addedByYou')}</b>
          <small>{t('fin.ov.addedLine')}</small>
        </div>
      </div>
    </section>
  );
}

function ThresholdNoteLine({
  adminId,
  vatPeriod,
  currency,
  note,
  fmt,
}: {
  adminId: string;
  /** Today's VAT period: the limits are read for the year it is in. */
  vatPeriod: string;
  currency: string;
  note: OverviewThresholdNote;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const amount = fmt.money(note.amount, currency);
  const limit = fmt.money(note.limit, currency);
  const quarter = note.exceededQuarter ?? note.quarter;
  // A yearly limit's note set off by last year, not this year's turnover, says so.
  const byLastYear = note.kind !== 'icp_goods' && note.previousYearExceeded && note.amount <= note.limit;
  const text = byLastYear
    ? t(`fin.ov.thr.${note.kind}.prevExceeded` as never, { limit, year: note.year ?? '' })
    : note.kind === 'icp_goods' && note.exceededQuarter
      ? t('fin.ov.thr.icp_goods.earlier', { limit, quarter: fmt.period(note.exceededQuarter) })
      : t(`fin.ov.thr.${note.kind}.${note.status}` as never, {
          amount,
          limit,
          year: note.year ?? '',
          quarter: quarter ? fmt.period(quarter) : '',
        });
  const toIcp = note.kind === 'icp_goods';
  return (
    <p
      className={cx(stripCss.hint, fin.stateLine)}
      data-overview-threshold={note.kind}
      data-threshold-status={note.status}
    >
      <Dot tone="warn" />
      <span>
        {text}{' '}
        <TabLink
          tab="reports"
          search={{
            admin: adminId,
            report: toIcp ? 'icp' : 'vat',
            // Today's period: the ICP quarter the note is about, else the VAT period that holds today.
            period: toIcp && note.quarter ? note.quarter : vatPeriod,
          }}
          className={fin.linkish}
        >
          {t(toIcp ? 'fin.ov.thr.openIcp' : 'fin.ov.thr.openVat')}
        </TabLink>
      </span>
    </p>
  );
}

/** Who owes and is owed, leaving out a side with nobody on it; “Nothing open” when both are empty. */
function owedWho(figures: FinanceBusinessFigures, fmt: FinanceFormat): string {
  const parts = [
    figures.receivable.counterparties ? fmt.tp('fin.fig.customers', figures.receivable.counterparties) : null,
    figures.payable.counterparties ? fmt.tp('fin.fig.suppliers', figures.payable.counterparties) : null,
  ].filter((p): p is string => p !== null);
  return parts.length ? parts.join(' · ') : fmt.t('fin.fig.nothingOpen');
}
