/**
 * Reports → VAT return (Whombat finance.md; the redesign's screen 4): the answer first, what to pay or get back and by
 * when, beside the VAT on sales and the VAT to claim back. Then the lines the return waits on, each with its likely
 * answer as a button (“No VAT on it” on a cost whose VAT is missing, on a box that takes it) and Open to see its
 * booking. Then the boxes that hold an amount (5g always), the empty ones behind one link. All in whole euros. On a
 * newer box, marking the return filed sits under the answer (`VatFiling`).
 */
import { financeRefusal } from '@whombat/client/finance';
import {
  useFinanceChart,
  useFinanceDeadlines,
  useFinanceEntry,
  useFinancePages,
  useFinanceVatFiling,
  useSetEntryVat,
} from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import type { FinanceAccount, FinanceAdministration, VatPeriodScheme, VatReport } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import {
  isNoVatReturns,
  isNoVatScheme,
  isWeekendDate,
  monthOf,
  rangeIncludesKor,
  standardVatDueDate,
  vatSchemeForRange,
} from '@whombat/core/finance';
import {
  FINANCE_DEADLINES_MINOR,
  FINANCE_ICP_MINOR,
  FINANCE_TODO_MINOR,
  FINANCE_VAT_FILED_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { Info, List } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import pg from './FinancePages.module.css';
import type { FinanceFormat } from './format';
import { vatCoverage, vatLines } from './model';
import { PeriodReadiness } from './PeriodReadiness';
import { canSayNoVat, shownBoxes, vatHero } from './pageModel';
import { EmptyCard, fin, Notice, Refusal, TabLink, useRefusalWords } from './parts';
import { VatFiling } from './VatFiling';
import { VatThresholds } from './VatThresholds';

/** A VAT return refused because the books aren't kept in euros: its own words say why, not “couldn't load”. */
export function notEuro(error: Parameters<typeof financeRefusal>[0]): boolean {
  return financeRefusal(error)?.code === 'vat_not_eur';
}

export function VatReturn({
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
  const refused = useRefusalWords();
  const [empties, setEmpties] = useState(false);
  // Answering a line from here is a newer box's (`finance.entriesSetVat`).
  const protocol = useSessionProtocol();
  const answers = protocolAtLeast(protocol, FINANCE_TODO_MINOR);
  const thresholdsOn = protocolAtLeast(protocol, FINANCE_ICP_MINOR);
  const deadlinesOn = protocolAtLeast(protocol, FINANCE_DEADLINES_MINOR);
  // Marking the return filed is a newer box's (`finance.vatFiling`).
  const filing = protocolAtLeast(protocol, FINANCE_VAT_FILED_MINOR);
  const chart = useFinanceChart(burrow, answers ? admin.id : null);
  // This period's own row from the box (its notice date, else the standard date of the cadence and filing in force
  // for it), read apart from Settings' capped list.
  const deadlines = useFinanceDeadlines(
    deadlinesOn ? { params: { burrow }, query: { administrationId: admin.id, period } } : null,
  );
  // Shared with `VatFiling` (same query key): carries the period's readiness checklist at minor 109+.
  const filingView = useFinanceVatFiling(
    filing ? { params: { burrow }, query: { administrationId: admin.id, period } } : null,
  );
  // The return with its first page of lines to review, and the pages after it Show more read: one chain, read again
  // from the first page when the books change, so a line booked meanwhile never pushes one out between two pages.
  const chain = useFinancePages(
    api.finance.reportsVat,
    { params: { burrow }, query: { administrationId: admin.id, period } },
    (page) => page.toReviewNext,
  );
  if (chain.error && !chain.loaded)
    return <EmptyCard title={notEuro(chain.error) ? refused(chain.error) : t('fin.loadFailed')} />;
  const pages = chain.pages;
  const report = pages[0];
  if (!report) return null;
  const lines = vatLines(report.rubrics);
  const coverage = vatCoverage(lines);
  // Where the scheme changed in the period, the regular return's figure is its standard days': what its KOR or exempt
  // days owe goes on an incidental return, shown apart. The split is in cents, the boxes in whole euros.
  const split = report.split
    ? {
        regular: Math.round(report.split.regular / 100),
        incidental: Math.round(report.split.incidental / 100),
      }
    : null;
  const hero = { ...vatHero(lines), ...(split ? { toPay: split.regular } : {}) };
  const boxes = shownBoxes(lines);
  const review = pages.flatMap((p) => p.toReview);
  // All of them, also those past this page (an older box gives only the page).
  const reviewCount = report.toReviewCount ?? review.length;
  const business = deadlinesOn
    ? deadlines.data?.businesses.find((b) => b.administrationId === admin.id)
    : undefined;
  const resolvedVat = business?.deadlines.find((d) => d.kind === 'vat' && d.period === report.period);
  const vatFiler =
    resolvedVat?.filer ?? business?.obligations.find((o) => o.kind === 'vat')?.filer ?? admin.officialFiler;
  const vatFilerKey =
    vatFiler === 'accountant'
      ? 'fin.rep.vatDueAccountant'
      : vatFiler === 'other'
        ? 'fin.rep.vatDueOther'
        : 'fin.rep.vatDueWhombat';
  const vatSchemeAware = report.vatScheme !== undefined || admin.vatSchemes !== undefined;
  const periodScheme: VatPeriodScheme | null =
    report.vatScheme ??
    (admin.vatSchemes
      ? vatSchemeForRange(admin.vatSchemes, report.from, report.to, admin.vatFiling, admin.startDate)
      : null);
  const noReturnsPeriod = periodScheme ? isNoVatScheme(periodScheme) : isNoVatReturns(admin.vatFiling);
  // Any KOR day in the period brings the turnover limit's note, also in a quarter that goes on wholly exempt.
  const hasKor = periodScheme
    ? periodScheme === 'kor' ||
      rangeIncludesKor(admin.vatSchemes, report.from, report.to, admin.vatFiling, admin.startDate)
    : admin.vatFiling === 'kor';
  // Input VAT deducted in a period without returns, or on the KOR or exempt days of one whose scheme changed, is no
  // incidental return: bookings to check with the accountant.
  const deductsWithoutReturns =
    (vatSchemeAware && noReturnsPeriod && (report.rubrics.find((r) => r.rubric === '5b')?.vat ?? 0) !== 0) ||
    (report.split?.inputVat ?? 0) !== 0;
  // An older box has no deadlines: the standard date by core's rule for today's cadence and filing, as it always had.
  // A period whose days are all under KOR or exempt has no return, so nothing is due.
  const dueDay =
    periodScheme && isNoVatScheme(periodScheme)
      ? null
      : deadlinesOn
        ? (resolvedVat?.dueDate ?? null)
        : standardVatDueDate(admin, report.period);
  const due = dueDay ? fmt.dayShort(dueDay) : null;
  const accounts = answers ? (chart.data?.accounts ?? []) : null;
  return (
    <>
      {noReturnsPeriod ? (
        <Notice warn>
          <span data-vat-no-returns-note={periodScheme ?? admin.vatFiling ?? undefined}>
            {t(vatSchemeAware ? 'fin.rep.vatSchemeNoReturnsNote' : 'fin.rep.vatNoReturnsNote')}
            {hasKor ? ` ${t('fin.fig.vatKorLimit')}` : ''}
          </span>
        </Notice>
      ) : null}
      {deductsWithoutReturns ? (
        <Notice warn>
          <span data-vat-deducts-without-returns="">{t('fin.rep.vatNoReturnsDeducts')}</span>
        </Notice>
      ) : null}
      {noReturnsPeriod ? null : periodScheme === 'changed' ? (
        <Notice warn>
          <span data-vat-scheme-changed-note="">
            {t('fin.rep.vatSchemeMixedNote')}
            {hasKor ? ` ${t('fin.fig.vatKorLimit')}` : ''}
          </span>
        </Notice>
      ) : admin.vatFiling === 'unity' ? (
        <Notice>
          <span data-vat-unity-note="">{t('fin.fig.vatUnity')}</span>
        </Notice>
      ) : admin.vatFiling === 'mixed' ? (
        <Notice>
          <span data-vat-mixed-note="">{t('fin.biz.vatMixedNote')}</span>
        </Notice>
      ) : null}
      <section className={cx(fin.card, pg.hero)} data-vat-hero={hero.toPay}>
        <div>
          <div className={fin.label}>{t(hero.toPay < 0 ? 'fin.rep.hero.claim' : 'fin.rep.hero.pay')}</div>
          <div className={pg.big}>{fmt.whole(Math.abs(hero.toPay))}</div>
          {due && dueDay ? (
            <div className={pg.heroSub} data-vat-due={dueDay} data-vat-filer={vatFiler}>
              {deadlinesOn
                ? t('fin.rep.vatDue', { date: due, filer: t(vatFilerKey) })
                : admin.officialFiler === 'accountant'
                  ? t('fin.rep.vatDue', { date: due, filer: t('fin.rep.vatDueAccountant') })
                  : t('fin.rep.hero.due', { date: due })}
              {deadlinesOn && isWeekendDate(dueDay) ? ` · ${t('fin.fig.vatWeekend')}` : ''}
            </div>
          ) : null}
          {split && split.incidental !== 0 ? (
            <div className={pg.heroSub} data-vat-incidental={split.incidental}>
              {t('fin.fig.vatIncidentalPart', { amount: fmt.whole(split.incidental) })}
            </div>
          ) : null}
          {admin.vatCashScheme && !noReturnsPeriod ? (
            <div className={pg.heroSub} data-vat-cash-note="">
              {t('fin.fig.vatCashNote')}
            </div>
          ) : null}
        </div>
        <div>
          <div className={fin.label}>{t('fin.rep.hero.sales')}</div>
          <div className={pg.heroValue}>{fmt.whole(hero.sales)}</div>
          <div className={pg.heroSub}>{t('fin.rep.hero.sold', { amount: fmt.whole(hero.sold) })}</div>
        </div>
        <div>
          <div className={fin.label}>{t('fin.rep.hero.input')}</div>
          <div className={pg.heroValue}>{fmt.whole(hero.input)}</div>
        </div>
      </section>
      {/* Sales VAT still waiting on an answer belongs to a regular return, which a KOR or exempt period has not. */}
      {!noReturnsPeriod && report.incomingWaiting && report.incomingWaiting > 0 ? (
        <Notice warn>
          <span data-vat-incoming-waiting={report.incomingWaiting}>
            {fmt.tp('fin.fig.vatIncomingWaiting', report.incomingWaiting)}
          </span>
        </Notice>
      ) : null}
      {!noReturnsPeriod && report.incomingOtherAnswers && report.incomingOtherAnswers > 0 ? (
        <Notice>
          <span data-vat-incoming-other={report.incomingOtherAnswers}>
            {fmt.tp('fin.fig.vatIncomingOther', report.incomingOtherAnswers)}
          </span>
        </Notice>
      ) : null}
      {/* Bookings left for the accountant with the invoice's own VAT: their VAT is counted, but only as a guess. The
          checklist below says so itself when it shows. */}
      {report.vatGuesses && !filingView.data?.readiness ? (
        <Notice>
          <span data-vat-guesses={report.vatGuesses}>
            {fmt.tp(
              admin.officialFiler === 'whombat' ? 'fin.vatGuessesOwn' : 'fin.vatGuesses',
              report.vatGuesses,
            )}
          </span>
        </Notice>
      ) : null}
      {/* Ready for your accountant checklist for this period (minor 109+), including open periods; the page's bar
          already has the period's Download package. */}
      {filingView.data?.readiness ? (
        <PeriodReadiness
          burrow={burrow}
          admin={admin}
          readiness={filingView.data.readiness}
          packageButton={false}
          fmt={fmt}
        />
      ) : null}
      {/* A return marked filed stays in view after its period went over to KOR or exemption; without one, the panel
          shows nothing for such a period. */}
      {filing ? <VatFiling burrow={burrow} admin={admin} period={period} fmt={fmt} /> : null}
      {reviewCount ? (
        <section className={cx(fin.card, fin.qcard)} data-vat-review={reviewCount}>
          <div className={fin.ch}>
            <span className={cx(fin.ic, fin.icWarn)}>
              <Icon icon={List} size={18} />
            </span>
            <div>
              <h3>{fmt.tp('fin.rep.decide', reviewCount)}</h3>
              <small>{t('fin.rep.toReviewLine')}</small>
            </div>
          </div>
          {review.map((r) => (
            <DecideRow key={r.lineId} burrow={burrow} admin={admin} line={r} accounts={accounts} fmt={fmt} />
          ))}
          {chain.hasMore ? (
            <div className={cx(fin.row, fin.center)}>
              <button
                type="button"
                className={fin.linkish}
                data-vat-review-more=""
                disabled={chain.busy}
                onClick={chain.more}
              >
                {t('fin.showMore')}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
      {report.closed ? null : (
        <p className={fin.shadow}>
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.notClosed')}</span>
        </p>
      )}
      <section className={fin.card} data-vat-boxes={boxes.shown.length}>
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                <th>{t('fin.rep.col.box')}</th>
                <th>{t('fin.rep.col.what')}</th>
                <th className={fin.num}>{t('fin.rep.col.turnover')}</th>
                <th className={fin.num}>{t('fin.rep.col.vat')}</th>
              </tr>
            </thead>
            <tbody>
              {(empties ? lines : boxes.shown).map((l) => (
                <tr key={l.rubric} className={cx(l.strong && pg.vatTotal)} data-rubric={l.rubric}>
                  <td className={cx(fin.code, fin.codeInk)}>{l.rubric}</td>
                  <td className={cx(l.zero && fin.mutd, l.strong && fin.strong)}>
                    {t(`fin.rub.${l.rubric}`)}
                  </td>
                  <td className={cx(fin.num, l.zero && fin.mutd)}>
                    {l.base === null ? '' : fmt.whole(l.base)}
                  </td>
                  <td className={cx(fin.num, l.zero && fin.mutd, l.strong && pg.vatAmount)}>
                    {l.vat === null ? '' : fmt.whole(l.vat)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {boxes.empty ? (
          <div className={pg.fold}>
            <button
              type="button"
              className={fin.linkish}
              aria-expanded={empties}
              data-vat-empties={boxes.empty}
              onClick={() => setEmpties((v) => !v)}
            >
              {empties ? t('fin.rep.emptyHide') : fmt.tp('fin.rep.emptyShow', boxes.empty)}
            </button>
          </div>
        ) : null}
      </section>
      <p className={fin.shadow}>
        <Icon icon={Info} size={16} />
        <span>{t('fin.rep.wholeEuros')}</span>
      </p>
      {coverage.notCovered.length ? (
        <p className={fin.shadow} data-vat-coverage="not_covered">
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.notCovered', { boxes: coverage.notCovered.join(', ') })}</span>
        </p>
      ) : null}
      {coverage.partial.length ? (
        <p className={fin.shadow} data-vat-coverage="partial">
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.partial', { boxes: coverage.partial.join(', ') })}</span>
        </p>
      ) : null}
      {thresholdsOn ? <VatThresholds burrow={burrow} admin={admin} period={report.period} fmt={fmt} /> : null}
    </>
  );
}

const REVIEW_REASONS = ['review_code', 'no_code', 'unexpected_vat', 'vat_mismatch', 'estimate'] as const;

/** The words for why a line waits: a reason this app doesn't know yet (a newer box) still gets plain words. */
function reasonKey(reason: string) {
  return (REVIEW_REASONS as readonly string[]).includes(reason)
    ? (`fin.rep.review.${reason as (typeof REVIEW_REASONS)[number]}` as const)
    : ('fin.rep.review.other' as const);
}

/**
 * A line the VAT return waits on: its entry and amount once they are read, the reason under it, and its answers. “No
 * VAT on it” corrects the booking on the box (a reversal and a copy with the line's VAT code `none`); Open shows the
 * month of the entry in All bookings. `accounts` is null on a box that can't take the answer.
 */
function DecideRow({
  burrow,
  admin,
  line: waiting,
  accounts,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  line: VatReport['toReview'][number];
  accounts: readonly FinanceAccount[] | null;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const setVat = useSetEntryVat(burrow);
  const entry = useFinanceEntry({ params: { burrow, entryId: waiting.entryId } }).data?.entry;
  const line = entry?.lines.find((l) => l.id === waiting.lineId);
  const type = line ? accounts?.find((a) => a.code === line.accountCode)?.type : undefined;
  const noVat = !!accounts && !!line && canSayNoVat(waiting.reason, type);
  const reason = t(reasonKey(waiting.reason));
  return (
    <div className={pg.decide} data-review-line={waiting.lineId}>
      <div className={fin.tx}>
        <b>{entry ? entry.description : reason}</b>
        <small>{entry ? reason : t('fin.rep.reviewEntry')}</small>
        <Refusal error={setVat.error} />
      </div>
      {line ? (
        <span className={pg.decideAmount}>{fmt.money(line.debit || line.credit, admin.baseCurrency)}</span>
      ) : null}
      <div className={pg.decideActs}>
        {noVat && line ? (
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            data-no-vat=""
            disabled={setVat.isPending}
            onClick={() => setVat.mutate({ entryId: waiting.entryId, lineId: line.id, vatCode: 'none' })}
          >
            {t('fin.rep.noVat')}
          </button>
        ) : null}
        {entry ? (
          <TabLink
            tab="reports"
            search={{ admin: admin.id, report: 'bookings', period: monthOf(entry.entryDate) }}
            className={cx(fin.btn, fin.small)}
          >
            {t('fin.open')}
          </TabLink>
        ) : null}
      </div>
    </div>
  );
}
