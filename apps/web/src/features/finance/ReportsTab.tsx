/**
 * Finance → Reports (Whombat finance.md): four views of one business's books. The trial balance (an account opens to
 * its lines), open invoices on a day with when each is due, the VAT return per box in whole euros with what Whombat
 * won't decide (to review) and the boxes it fills only partly or not at all, and the comparison with the accountant's
 * figures, each difference with Explain until explained and then its explanation. Every view saves as CSV from ⋯.
 */

import { financeRefusal } from '@whombat/client/finance';
import {
  useFinanceAllOpenItems,
  useFinanceChange,
  useFinanceComparison,
  useFinanceCsv,
  useFinanceDocument,
  useFinanceEntry,
  useFinancePages,
  useFinanceTrialBalance,
} from '@whombat/client/finance/react';
import { useTheAgent } from '@whombat/client/react';
import type { ComparisonRow, FinanceAdministration, OpenItem, VatReport, VatRubric } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { fiscalYearOf, fiscalYearRange, periodRange, rubricColumns } from '@whombat/core/finance';
import { formatLocaleNumber } from '@whombat/core/i18n';
import { Check, Ellipsis, Info, List } from 'lucide-react';
import { Fragment, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { saveBlob } from '../../lib/saveBlob';
import { exactTotal, type FinanceFormat, useFinanceFormat } from './format';
import { EntryTrail, JournalTab } from './JournalTab';
import {
  comparisonSources,
  comparisonState,
  daysLate,
  fiscalYearsSince,
  periodsSince,
  vatCoverage,
  vatDueDate,
  vatLines,
} from './model';
import {
  BusinessSelect,
  Dot,
  EmptyCard,
  FinanceModal,
  fin,
  PlainSelect,
  Refusal,
  today,
  useRefusalWords,
} from './parts';
import { type FinanceReport, type FinanceSearch, STAGING } from './search';

type Props = {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
};

/** The lines of an account's ledger read at once; the rest come a page at a time. */
const LEDGER_PAGE = 200;

/**
 * The days a trial balance choice covers. The server keeps a trial balance to one fiscal year: a year choice is the
 * fiscal year named by it, and a VAT period that starts before the fiscal year its last day is in starts with that
 * year instead (the picker says the days, so nothing is hidden).
 */
export function trialRange(period: string, fiscalYearStartMonth: number): { from: string; to: string } {
  if (/^\d{4}$/.test(period)) return fiscalYearRange(Number(period), fiscalYearStartMonth);
  const { from, to } = periodRange(period);
  const start = fiscalYearRange(fiscalYearOf(to, fiscalYearStartMonth), fiscalYearStartMonth).from;
  return { from: from < start ? start : from, to };
}

/**
 * Lane P's bridge until lane Q's Reports lands (take Q's ReportsTab at the merge): All bookings shows the Journal as it
 * was, and Profit and loss, which this Reports doesn't have yet, the trial balance.
 */
export function ReportsTab(props: Props) {
  if (props.search.report === 'bookings') return <JournalTab {...props} />;
  if (props.search.report === 'profit_loss')
    return <ReportsBody {...props} search={{ ...props.search, report: undefined }} />;
  return <ReportsBody {...props} />;
}

function ReportsBody({ burrow, admins, search, onSearch }: Props) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const admin = admins.find((a) => a.id === search.admin && search.admin !== STAGING) ?? admins[0] ?? null;
  const report: FinanceReport = search.report ?? 'trial';
  const csv = useFinanceCsv(burrow);
  const [menu, setMenu] = useState(false);
  const [csvFailed, setCsvFailed] = useState(false);
  if (!admin) return <div className={fin.body} />;
  const day = today();
  // Every period since the books' first day, so an older quarter or year opens from the picker too.
  const periods = periodsSince(admin.vatPeriod, day, admin.startDate);
  const years = fiscalYearsSince(day, admin.startDate, admin.fiscalYearStartMonth);
  // Without a choice: the last VAT period that is over, as the accountant last filed it.
  const year = String(fiscalYearOf(day, admin.fiscalYearStartMonth));
  const period = search.period && report !== 'open' ? search.period : (periods[1] ?? periods[0] ?? year);
  const range = report === 'trial' ? trialRange(period, admin.fiscalYearStartMonth) : periodRange(period);
  // The trial balance's picker says the days it covers; the others name the VAT period.
  const periodLabel = (p: string) => {
    if (report !== 'trial') return fmt.period(p);
    const r = trialRange(p, admin.fiscalYearStartMonth);
    return `${fmt.dayShort(r.from)} – ${fmt.day(r.to)}`;
  };
  // A year VAT period and a fiscal year can be the same key: each is offered once.
  const choices = (report === 'trial' ? [...new Set([...periods, ...years])] : periods).map((p) => ({
    value: p,
    label: periodLabel(p),
  }));

  const exportCsv = async () => {
    setMenu(false);
    setCsvFailed(false);
    const name = {
      trial: 'trial_balance',
      open: 'open_items',
      vat: 'vat',
      compare: 'comparison',
      profit_loss: 'profit_loss',
      bookings: 'journal',
    } as const;
    try {
      const text = await csv({
        administrationId: admin.id,
        report: name[report],
        ...(report === 'trial' ? { from: range.from, to: range.to } : {}),
        ...(report === 'vat' || report === 'compare' ? { period } : {}),
      });
      saveBlob(
        new Blob([text], { type: 'text/csv;charset=utf-8' }),
        `${admin.name}-${name[report]}-${period}.csv`,
      );
    } catch {
      setCsvFailed(true);
    }
  };

  return (
    <div className={fin.body} data-finance-report={report}>
      <div className={fin.filters}>
        {/* biome-ignore lint/a11y/useSemanticElements: a group of buttons, not form fields */}
        <div className={cx(fin.seg, fin.segScroll)} role="group" aria-label={t('fin.rep.label')}>
          {(['trial', 'open', 'vat', 'compare'] as const).map((r) => (
            <button
              key={r}
              type="button"
              aria-pressed={report === r}
              data-report={r}
              onClick={() =>
                onSearch({ ...search, report: r === 'trial' ? undefined : r, account: undefined })
              }
            >
              {t(`fin.rep.${r}`)}
            </button>
          ))}
        </div>
        <span className={fin.push}>
          <BusinessSelect
            admins={admins}
            value={admin.id}
            label={t('fin.businessFilter')}
            onChange={(next) => onSearch({ ...search, admin: next, account: undefined })}
          />
        </span>
        {report === 'open' ? (
          <PlainSelect
            label={t('fin.rep.period')}
            value={day}
            onChange={() => undefined}
            options={[{ value: day, label: t('fin.onDate', { date: fmt.day(day) }) }]}
          />
        ) : (
          <PlainSelect
            label={t('fin.rep.period')}
            value={period}
            onChange={(next) => onSearch({ ...search, period: next, account: undefined })}
            options={
              choices.some((c) => c.value === period)
                ? choices
                : [{ value: period, label: periodLabel(period) }, ...choices]
            }
          />
        )}
        <span className={fin.menuWrap}>
          <button
            type="button"
            className={fin.btn}
            aria-label={t('fin.more')}
            aria-expanded={menu}
            aria-haspopup="menu"
            onClick={() => setMenu((m) => !m)}
          >
            <Icon icon={Ellipsis} size={18} />
          </button>
          {menu ? (
            <span className={fin.menu} role="menu">
              <button type="button" role="menuitem" onClick={() => void exportCsv()} data-export-csv="">
                {t('fin.rep.export')}
              </button>
            </span>
          ) : null}
        </span>
      </div>
      {csvFailed ? <p className={fin.formError}>{t('fin.rep.exportFailed')}</p> : null}
      {report === 'trial' ? (
        <Trial
          burrow={burrow}
          admin={admin}
          from={range.from}
          to={range.to}
          account={search.account}
          onAccount={(account) => onSearch({ ...search, account })}
          fmt={fmt}
        />
      ) : report === 'open' ? (
        <OpenItems burrow={burrow} admin={admin} fmt={fmt} />
      ) : report === 'vat' ? (
        <Vat key={`${admin.id}|${period}`} burrow={burrow} admin={admin} period={period} fmt={fmt} />
      ) : (
        <Compare burrow={burrow} admin={admin} period={period} fmt={fmt} />
      )}
    </div>
  );
}

function Trial({
  burrow,
  admin,
  from,
  to,
  account,
  onAccount,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  from: string;
  to: string;
  account: string | undefined;
  onAccount: (code: string | undefined) => void;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const refused = useRefusalWords();
  const trial = useFinanceTrialBalance({
    params: { burrow },
    query: { administrationId: admin.id, from, to },
  });
  if (trial.error && !trial.data)
    return (
      <EmptyCard
        title={
          financeRefusal(trial.error)?.code === 'no_retained_earnings'
            ? refused(trial.error)
            : t('fin.loadFailed')
        }
      />
    );
  const rows = (trial.data?.rows ?? []).filter((r) => r.closing !== 0 || r.debit || r.credit);
  // Added up exactly: a total past what a number holds shows as unknown rather than rounded, and says nothing about
  // whether the books balance.
  const debit = exactTotal(rows.map((r) => Math.max(r.closing, 0)));
  const credit = exactTotal(rows.map((r) => Math.max(-r.closing, 0)));
  const known = debit !== null && credit !== null;
  return (
    <>
      <section className={fin.card}>
        <div className={fin.tableWrap}>
          <table className={fin.tbl}>
            <thead>
              <tr>
                <th>{t('fin.rep.account')}</th>
                <th />
                <th className={fin.num}>{t('fin.col.debit')}</th>
                <th className={fin.num}>{t('fin.col.credit')}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Fragment key={r.code}>
                  <tr
                    className={cx(fin.click, account === r.code && fin.open)}
                    tabIndex={0}
                    aria-expanded={account === r.code}
                    data-account={r.code}
                    onClick={() => onAccount(account === r.code ? undefined : r.code)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onAccount(account === r.code ? undefined : r.code);
                      }
                    }}
                  >
                    <td className={fin.code}>{r.code}</td>
                    <td>{r.name}</td>
                    <td className={fin.num}>
                      {r.closing > 0 ? fmt.money(r.closing, admin.baseCurrency) : ''}
                    </td>
                    <td className={fin.num}>
                      {r.closing < 0 ? fmt.money(-r.closing, admin.baseCurrency) : ''}
                    </td>
                  </tr>
                  {account === r.code ? (
                    <Ledger
                      key={`${from}|${to}`}
                      burrow={burrow}
                      admin={admin}
                      code={r.code}
                      from={from}
                      to={to}
                      fmt={fmt}
                    />
                  ) : null}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td />
                <td>
                  {known && (
                    <span className={cx(fin.stateLine, fin.strong)}>
                      <Dot tone={debit === credit ? 'ok' : 'warn'} />
                      {t(debit === credit ? 'fin.balanced' : 'fin.unbalanced')}
                    </span>
                  )}
                </td>
                <td className={fin.num}>{debit === null ? '—' : fmt.money(debit, admin.baseCurrency)}</td>
                <td className={fin.num}>{credit === null ? '—' : fmt.money(credit, admin.baseCurrency)}</td>
              </tr>
            </tfoot>
          </table>
        </div>
      </section>
      <p className={fin.shadow}>
        <Icon icon={Info} size={16} />
        <span>{t('fin.rep.trialHint')}</span>
      </p>
    </>
  );
}

/**
 * One account's lines under its trial-balance row, 200 at a time: “Show more” reads the next page from where the last
 * one ended, so every line is reachable. When the books change, the pages shown are read again from the first, so a
 * line booked meanwhile (one backdated near the top, say) never pushes one out between two pages. An entry's number
 * opens where it came from, as in the journal.
 */
function Ledger({
  burrow,
  admin,
  code,
  from,
  to,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  code: string;
  from: string;
  to: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const assistant = useTheAgent(burrow).words.name;
  const [trail, setTrail] = useState<string | null>(null);
  const ledger = useFinancePages(
    api.finance.reportsLedger,
    {
      params: { burrow },
      query: { administrationId: admin.id, accountCode: code, from, to, limit: LEDGER_PAGE },
    },
    (page) => page.nextCursor,
  );
  if (ledger.error && !ledger.loaded)
    return (
      <tr className={fin.drill}>
        <td />
        <td colSpan={3} className={fin.warnText}>
          {t('fin.loadFailed')}
        </td>
      </tr>
    );
  const pages = ledger.pages;
  const first = pages[0];
  if (!first) return null;
  const c = admin.baseCurrency;
  const rows = pages.flatMap((p) => p.rows);
  return (
    <>
      <tr className={fin.drill}>
        <td />
        <td>{t('fin.rep.ledgerOpening')}</td>
        <td className={fin.num} colSpan={2}>
          {fmt.money(first.opening, c)}
        </td>
      </tr>
      {rows.length === 0 ? (
        <tr className={fin.drill}>
          <td />
          <td colSpan={3}>{t('fin.rep.ledgerEmpty')}</td>
        </tr>
      ) : null}
      {rows.map((r) => (
        <Fragment key={r.lineId}>
          <tr className={fin.drill} data-ledger-line={r.lineId}>
            <td className={fin.code}>
              <button
                type="button"
                className={fin.linkish}
                aria-expanded={trail === r.lineId}
                aria-label={t('fin.rep.ledgerTrail', { n: r.entryNumber })}
                data-ledger-trail={r.entryId}
                onClick={() => setTrail(trail === r.lineId ? null : r.lineId)}
              >
                {r.entryNumber}
              </button>
            </td>
            <td>
              {fmt.dayShort(r.entryDate)} · {r.description}
            </td>
            <td className={fin.num}>{r.debit ? fmt.money(r.debit, c) : ''}</td>
            <td className={fin.num}>{r.credit ? fmt.money(r.credit, c) : ''}</td>
          </tr>
          {trail === r.lineId ? (
            <tr className={fin.drill} data-trail={r.entryId}>
              <td />
              <td colSpan={3}>
                <EntryTrail burrow={burrow} entryId={r.entryId} assistant={assistant} fmt={fmt} />
              </td>
            </tr>
          ) : null}
        </Fragment>
      ))}
      {ledger.hasMore ? (
        <tr className={fin.drill}>
          <td />
          <td colSpan={3}>
            <button
              type="button"
              className={fin.linkish}
              data-ledger-more=""
              disabled={ledger.busy}
              onClick={ledger.more}
            >
              {t('fin.showMore')}
            </button>
          </td>
        </tr>
      ) : null}
    </>
  );
}

function OpenItems({
  burrow,
  admin,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  // Every page, so each side's count and total cover all of its items.
  const items = useFinanceAllOpenItems(burrow, admin.id);
  if (items.error && !items.data) return <EmptyCard title={t('fin.loadFailed')} />;
  const list = items.data?.items ?? [];
  const day = today();
  const group = (side: OpenItem['side'], title: string) => {
    const rows = list.filter((i) => i.side === side);
    const total = exactTotal(rows.map((i) => i.open));
    return (
      <section className={fin.card} data-open-items={side}>
        <div className={fin.ch}>
          <h3>{title}</h3>
          <div className={fin.chRight}>
            <span>
              {rows.length} · {total === null ? '—' : fmt.money(total, admin.baseCurrency)}
            </span>
          </div>
        </div>
        {rows.length === 0 ? (
          <p className={cx(fin.txt, fin.pad, fin.muted)}>{t('fin.rep.noneOpen')}</p>
        ) : null}
        {rows.map((i) => (
          <div key={i.itemRef} className={fin.row}>
            <div className={fin.tx}>
              <b>{i.counterpartyName ?? t('fin.bank.unknownWho')}</b>
              <small>{[i.invoiceNumber, fmt.day(i.entryDate)].filter(Boolean).join(' · ')}</small>
            </div>
            <div className={fin.fg}>
              <b>{fmt.money(i.open, admin.baseCurrency)}</b>
              {/* What was paid of it, and still when it is due: part paid, the rest is due all the same. */}
              {i.open !== i.original ? (
                <small data-part-paid="">
                  {t('fin.rep.partPaid', {
                    paid: fmt.money(i.original - i.open, admin.baseCurrency),
                    original: fmt.money(i.original, admin.baseCurrency),
                  })}
                </small>
              ) : null}
              {i.dueDate && daysLate(i.dueDate, day) > 0 ? (
                <small className={fin.warnText} data-late="">
                  {fmt.tp('fin.rep.late', daysLate(i.dueDate, day))}
                </small>
              ) : i.dueDate ? (
                <small>{t('fin.rep.due', { date: fmt.dayShort(i.dueDate) })}</small>
              ) : null}
            </div>
          </div>
        ))}
      </section>
    );
  };
  return (
    <>
      {items.data?.truncated ? (
        <p className={cx(fin.txt, fin.pad, fin.warnText)} role="status" data-open-items-truncated="">
          {t('fin.rep.openTruncated', { n: formatLocaleNumber(list.length, fmt.locale) })}
        </p>
      ) : null}
      <div className={fin.two}>
        {group('receivable', t('fin.rep.owedToYou'))}
        {group('payable', t('fin.rep.youOwe'))}
      </div>
    </>
  );
}

function Vat({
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
  const review = pages.flatMap((p) => p.toReview);
  // All of them, also those past this page (an older box gives only the page).
  const reviewCount = report.toReviewCount ?? review.length;
  const filer =
    admin.officialFiler === 'accountant'
      ? t('fin.rep.vatDueAccountant')
      : admin.officialFiler === 'whombat'
        ? t('fin.rep.vatDueWhombat')
        : t('fin.rep.vatDueOther');
  return (
    <>
      {reviewCount ? (
        <section className={cx(fin.card, fin.qcard)} data-vat-review={reviewCount}>
          <div className={fin.ch}>
            <span className={cx(fin.ic, fin.icWarn)}>
              <Icon icon={List} size={18} />
            </span>
            <div>
              <h3>{fmt.tp('fin.rep.toReview', reviewCount)}</h3>
              <small>{t('fin.rep.toReviewLine')}</small>
            </div>
          </div>
          <ReviewRows burrow={burrow} admin={admin} lines={review} fmt={fmt} />
          {chain.hasMore ? <MoreReview onMore={chain.more} busy={chain.busy} fmt={fmt} /> : null}
        </section>
      ) : null}
      {report.closed ? null : (
        <p className={fin.shadow}>
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.notClosed')}</span>
        </p>
      )}
      <section className={fin.card}>
        <div className={fin.ch}>
          <h3>{t('fin.rep.vatTitle', { period: fmt.period(period) })}</h3>
          <div className={fin.chRight}>
            <span>{t('fin.rep.vatDue', { date: fmt.dayShort(vatDueDate(report.to)), filer })}</span>
          </div>
        </div>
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
              {lines.map((l) => (
                <tr key={l.rubric} data-rubric={l.rubric}>
                  <td className={cx(fin.code, fin.codeInk)}>{l.rubric}</td>
                  <td className={cx(l.zero && fin.mutd, l.strong && fin.strong)}>
                    {t(`fin.rub.${l.rubric}`)}
                  </td>
                  <td className={cx(fin.num, l.zero && fin.mutd)}>
                    {l.base === null ? '' : fmt.whole(l.base)}
                  </td>
                  <td className={cx(fin.num, l.zero && fin.mutd, l.strong && fin.strong)}>
                    {l.vat === null ? '' : fmt.whole(l.vat)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
    </>
  );
}

function Compare({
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
  const cmp = useFinanceComparison({ params: { burrow }, query: { administrationId: admin.id, period } });
  // The files that stored this period's figures, never the latest import of another period or a preview.
  const sources = cmp.data ? comparisonSources(cmp.data) : null;
  const [one, two] = sources ?? [];
  const first = useFinanceDocument(one ? { params: { burrow, documentId: one.documentId } } : null);
  const second = useFinanceDocument(two ? { params: { burrow, documentId: two.documentId } } : null);
  const [explaining, setExplaining] = useState<ComparisonRow | null>(null);
  const refused = useRefusalWords();
  if (cmp.error && !cmp.data)
    return <EmptyCard title={notEuro(cmp.error) ? refused(cmp.error) : t('fin.loadFailed')} />;
  if (!cmp.data) return null;
  // The accountant's figures are half imported: comparing with them would show differences that aren't there.
  if (cmp.data.waiting)
    return (
      <EmptyCard
        title={t(cmp.data.waiting.status === 'failed' ? 'fin.cmp.waitingFailed' : 'fin.cmp.waiting')}
      />
    );
  const rows = cmp.data.rows;
  const state = comparisonState(cmp.data);
  const vatRows = rows.filter((r) => r.scope === 'vat_rubric');
  const accountRows = rows.filter((r) => r.scope === 'account');
  if (!cmp.data.hasReference.vat && !cmp.data.hasReference.balances)
    return <EmptyCard title={t('fin.cmp.noReference')} />;
  return (
    <>
      <p
        className={fin.stateLine}
        data-differences={state.open}
        data-explained={state.explained}
        data-all-same={state.allSame ? '' : undefined}
      >
        {/* Green only when everything was compared and agrees; an explained difference is still a difference. */}
        <Dot tone={state.open ? 'warn' : state.allSame ? 'ok' : 'off'} />
        <span>
          {state.open
            ? one && first.data && !two
              ? fmt.tp('fin.cmp.state', state.open, {
                  file: first.data.document.name,
                  date: fmt.dayShort(one.importedAt),
                })
              : one && first.data && two && second.data
                ? fmt.tp('fin.cmp.stateTwoFiles', state.open, {
                    file: first.data.document.name,
                    date: fmt.dayShort(one.importedAt),
                    file2: second.data.document.name,
                    date2: fmt.dayShort(two.importedAt),
                  })
                : fmt.tp('fin.cmp.stateNoFile', state.open)
            : state.allSame
              ? t('fin.cmp.allSame')
              : state.explained
                ? fmt.tp('fin.cmp.allExplained', state.explained)
                : t('fin.cmp.comparedSame')}
          {state.open && state.explained ? ` ${fmt.tp('fin.cmp.alsoExplained', state.explained)}` : null}
        </span>
      </p>
      {state.missing.map((side) => (
        <p key={side} className={fin.shadow} data-comparison-missing={side}>
          <Icon icon={Info} size={16} />
          <span>{t(side === 'vat' ? 'fin.cmp.noVatFigures' : 'fin.cmp.noBalanceFigures')}</span>
        </p>
      ))}
      {state.notCompared.length ? (
        <p
          className={fin.shadow}
          data-comparison-not-compared={state.notCompared.map((r) => `${r.scope}:${r.key}`).join(' ')}
        >
          <Icon icon={Info} size={16} />
          <span>
            {t('fin.cmp.notCompared', {
              figures: state.notCompared.map((r) => figureName(r, t)).join(', '),
            })}
          </span>
        </p>
      ) : null}
      {state.vatToReview ? (
        <p className={fin.shadow} data-comparison-vat-review={state.vatToReview}>
          <Icon icon={Info} size={16} />
          <span>{fmt.tp('fin.cmp.vatToReview', state.vatToReview)}</span>
        </p>
      ) : null}
      {vatRows.length ? (
        <CompareTable
          title={t('fin.rep.vat')}
          sub={t('fin.cmp.vatSub')}
          keyHead={t('fin.rep.col.box')}
          rows={vatRows}
          whole
          currency={admin.baseCurrency}
          fmt={fmt}
          onExplain={setExplaining}
        />
      ) : null}
      {accountRows.length ? (
        <CompareTable
          title={t('fin.cmp.accounts')}
          sub={t('fin.cmp.accountsSub', { date: fmt.day(periodRange(period).to) })}
          keyHead={t('fin.rep.account')}
          rows={accountRows}
          whole={false}
          currency={admin.baseCurrency}
          fmt={fmt}
          onExplain={setExplaining}
        />
      ) : null}
      {explaining ? (
        <Explain
          burrow={burrow}
          row={explaining}
          fmt={fmt}
          whole={explaining.scope === 'vat_rubric'}
          currency={admin.baseCurrency}
          onClose={() => setExplaining(null)}
        />
      ) : null}
    </>
  );
}

function CompareTable({
  title,
  sub,
  keyHead,
  rows,
  whole,
  currency,
  fmt,
  onExplain,
}: {
  title: string;
  sub: string;
  keyHead: string;
  rows: ComparisonRow[];
  whole: boolean;
  currency: string;
  fmt: FinanceFormat;
  onExplain: (row: ComparisonRow) => void;
}) {
  const { t } = fmt;
  // The VAT return's boxes are whole euros (to the cent where the accountant's figure has cents); amounts are cents.
  const amount = (n: number) => (whole ? fmt.box(n) : fmt.money(n, currency));
  return (
    <section className={fin.card}>
      <div className={fin.ch}>
        <div>
          <h3>{title}</h3>
          <small>{sub}</small>
        </div>
      </div>
      <div className={fin.tableWrap}>
        <table className={fin.tbl}>
          <thead>
            <tr>
              <th>{keyHead}</th>
              <th />
              <th className={fin.num}>{t('fin.cmp.col.ours')}</th>
              <th className={fin.num}>{t('fin.cmp.col.theirs')}</th>
              <th className={fin.num}>{t('fin.cmp.col.diff')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={`${r.scope}:${r.key}`} data-difference={r.status}>
                <td className={cx(fin.code, fin.codeInk)}>
                  {r.scope === 'vat_rubric' ? rubricOf(r) : r.key}
                </td>
                <td className={fin.nm}>
                  {r.scope === 'vat_rubric' ? rubricName(r, t) : (r.name ?? '')}
                  {r.status === 'explained' && r.explanation ? (
                    <small data-explanation="">
                      {r.explainedAt
                        ? t('fin.cmp.explanation', { text: r.explanation, date: fmt.dayShort(r.explainedAt) })
                        : `“${r.explanation}”`}
                    </small>
                  ) : null}
                </td>
                <td className={fin.num}>{amount(r.ours)}</td>
                <td className={fin.num}>{r.theirs === null ? t('fin.none') : amount(r.theirs)}</td>
                <td className={cx(fin.num, r.status === 'open' ? fin.warnText : fin.mutd)}>
                  {r.difference ? amount(r.difference) : t('fin.none')}
                </td>
                <td className={fin.right}>
                  {r.status === 'same' ? (
                    <span className={fin.okText}>
                      <Icon icon={Check} size={16} />
                      <span className={fin.srOnly}>{t('fin.cmp.same')}</span>
                    </span>
                  ) : r.status === 'open' && r.differenceId ? (
                    <button type="button" className={cx(fin.btn, fin.small)} onClick={() => onExplain(r)}>
                      {t('fin.cmp.explain')}
                    </button>
                  ) : r.status === 'explained' ? (
                    <span className={cx(fin.muted, fin.small13)}>{t('fin.cmp.explained')}</span>
                  ) : (
                    <span className={cx(fin.muted, fin.small13)}>{t('fin.cmp.noTheirs')}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** A VAT return refused because the books aren't kept in euros: its own words say why, not “couldn't load”. */
function notEuro(error: Parameters<typeof financeRefusal>[0]): boolean {
  return financeRefusal(error)?.code === 'vat_not_eur';
}

/** The rubric a VAT row compares (`1a`); its key names the column too when the rubric has two. */
function rubricOf(row: ComparisonRow): string {
  return row.key.split('.')[0] ?? row.key;
}

/** A figure as the header names it: the box, with its column when it has two (`1a · Turnover`); an account's code. */
function figureName(row: ComparisonRow, t: FinanceFormat['t']): string {
  if (row.scope !== 'vat_rubric') return row.key;
  const rubric = rubricOf(row);
  const columns = rubricColumns(rubric as VatRubric);
  if (!row.column || !columns.base || !columns.vat) return rubric;
  return `${rubric} · ${t(row.column === 'base' ? 'fin.rep.col.turnover' : 'fin.rep.col.vat')}`;
}

/** A VAT row's name: the rubric's, and which column when the rubric has both turnover and VAT. */
function rubricName(row: ComparisonRow, t: FinanceFormat['t']): string {
  const rubric = rubricOf(row);
  const name = t(`fin.rub.${rubric}` as never);
  const columns = rubricColumns(rubric as VatRubric);
  if (!row.column || !columns.base || !columns.vat) return name;
  return `${name} · ${t(row.column === 'base' ? 'fin.rep.col.turnover' : 'fin.rep.col.vat')}`;
}

function Explain({
  burrow,
  row,
  fmt,
  whole,
  currency,
  onClose,
}: {
  burrow: string;
  row: ComparisonRow;
  fmt: FinanceFormat;
  whole: boolean;
  currency: string;
  onClose: () => void;
}) {
  const { t } = fmt;
  const explain = useFinanceChange(burrow, api.finance.differencesExplain);
  const [text, setText] = useState('');
  const amount = (n: number) => (whole ? fmt.box(n) : fmt.money(n, currency));
  const key =
    row.scope === 'vat_rubric' && row.column === 'base' && rubricOf(row) !== row.key
      ? `${rubricOf(row)} · ${t('fin.rep.col.turnover')}`
      : row.key;
  return (
    <FinanceModal onClose={onClose} title={t('fin.cmp.explainTitle', { key })}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!row.differenceId || !text.trim()) return;
          explain.mutate(
            {
              params: { differenceId: row.differenceId },
              body: { ours: row.ours, theirs: row.theirs ?? 0, explanation: text.trim() },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <p className={fin.txt}>
          {t('fin.cmp.explainLine', {
            ours: amount(row.ours),
            theirs: row.theirs === null ? t('fin.none') : amount(row.theirs),
          })}
        </p>
        <div className={fin.fld}>
          <label htmlFor="fin-explain">{t('fin.cmp.explainField')}</label>
          <textarea
            id="fin-explain"
            className={fin.inp}
            value={text}
            maxLength={500}
            required
            onChange={(e) => setText(e.target.value)}
          />
        </div>
        <Refusal error={explain.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="submit"
            className={cx(fin.btn, fin.primary)}
            disabled={explain.isPending || !text.trim()}
          >
            {t('fin.cmp.explain')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}

const REVIEW_REASONS = ['review_code', 'no_code', 'unexpected_vat', 'vat_mismatch', 'estimate'] as const;

/** The words for why a line waits: a reason this app doesn't know yet (a newer box) still gets plain words. */
function reasonKey(reason: string) {
  return (REVIEW_REASONS as readonly string[]).includes(reason)
    ? (`fin.rep.review.${reason as (typeof REVIEW_REASONS)[number]}` as const)
    : ('fin.rep.review.other' as const);
}

function ReviewRows({
  burrow,
  admin,
  lines,
  fmt,
}: {
  burrow: string;
  admin: FinanceAdministration;
  lines: VatReport['toReview'];
  fmt: FinanceFormat;
}) {
  return (
    <>
      {lines.map((r) => (
        <ReviewRow
          key={r.lineId}
          burrow={burrow}
          entryId={r.entryId}
          lineId={r.lineId}
          reason={fmt.t(reasonKey(r.reason))}
          currency={admin.baseCurrency}
          fmt={fmt}
        />
      ))}
    </>
  );
}

function MoreReview({ onMore, busy, fmt }: { onMore: () => void; busy: boolean; fmt: FinanceFormat }) {
  return (
    <div className={cx(fin.row, fin.center)}>
      <button type="button" className={fin.linkish} data-vat-review-more="" disabled={busy} onClick={onMore}>
        {fmt.t('fin.showMore')}
      </button>
    </div>
  );
}

/** A line the VAT return waits on: its entry and amount once they are read, the reason under it. */
function ReviewRow({
  burrow,
  entryId,
  lineId,
  reason,
  currency,
  fmt,
}: {
  burrow: string;
  entryId: string;
  lineId: string;
  reason: string;
  currency: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const entry = useFinanceEntry({ params: { burrow, entryId } }).data?.entry;
  const line = entry?.lines.find((l) => l.id === lineId);
  return (
    <div className={fin.row} data-review-line={lineId}>
      <div className={fin.tx}>
        <b>{entry ? entry.description : reason}</b>
        <small>{entry ? reason : t('fin.rep.reviewEntry')}</small>
      </div>
      {line ? (
        <div className={fin.fg}>
          <b>{fmt.money(line.debit || line.credit, currency)}</b>
        </div>
      ) : null}
    </div>
  );
}
