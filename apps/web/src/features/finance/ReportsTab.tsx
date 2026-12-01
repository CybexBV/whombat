/**
 * Finance → Reports (Whombat finance.md): four views of one business's books. The trial balance (an account opens to
 * its lines), open invoices on a day, the VAT return per box in whole euros with what Whombat won't decide (to review),
 * and the comparison with the accountant's figures, each difference with Explain until explained. Every view saves as
 * CSV from ⋯.
 */
import {
  useFinanceChange,
  useFinanceComparison,
  useFinanceCsv,
  useFinanceDocument,
  useFinanceImports,
  useFinanceLedger,
  useFinanceOpenItems,
  useFinanceTrialBalance,
  useFinanceVat,
} from '@whombat/client/finance/react';
import type { ComparisonRow, FinanceAdministration, OpenItem, VatPeriod } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { addDays, periodRange, vatPeriodOf } from '@whombat/core/finance';
import { Ellipsis, Info, ListChecks } from 'lucide-react';
import { Fragment, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { saveBlob } from '../../lib/saveBlob';
import { type FinanceFormat, useFinanceFormat } from './format';
import { openDifferences, vatDueDate, vatLines } from './model';
import { BusinessSelect, Dot, EmptyCard, FinanceModal, fin, PlainSelect, Refusal, today } from './parts';
import { type FinanceReport, type FinanceSearch, STAGING } from './search';

type Props = {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
};

/** The VAT periods to choose from, newest first: this one and those before it. */
export function recentPeriods(kind: VatPeriod, day: string, count: number): string[] {
  const out: string[] = [];
  let at = day;
  for (let i = 0; i < count; i++) {
    const key = vatPeriodOf(at, kind);
    out.push(key);
    at = addDays(periodRange(key).from, -1);
  }
  return out;
}

export function ReportsTab({ burrow, admins, search, onSearch }: Props) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const admin = admins.find((a) => a.id === search.admin && search.admin !== STAGING) ?? admins[0] ?? null;
  const report: FinanceReport = search.report ?? 'trial';
  const csv = useFinanceCsv(burrow);
  const [menu, setMenu] = useState(false);
  const [csvFailed, setCsvFailed] = useState(false);
  if (!admin) return <div className={fin.body} />;
  const day = today();
  const periods = recentPeriods(admin.vatPeriod, day, admin.vatPeriod === 'month' ? 12 : 6);
  // Without a choice: the last VAT period that is over, as the accountant last filed it.
  const period =
    search.period && report !== 'open' ? search.period : (periods[1] ?? periods[0] ?? day.slice(0, 4));
  const range = periodRange(period);
  const choices =
    report === 'trial'
      ? [...periods, day.slice(0, 4)].map((p) => ({ value: p, label: fmt.period(p) }))
      : periods.map((p) => ({ value: p, label: fmt.period(p) }));

  const exportCsv = async () => {
    setMenu(false);
    setCsvFailed(false);
    const name = { trial: 'trial_balance', open: 'open_items', vat: 'vat', compare: 'comparison' } as const;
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
        <div className={fin.seg} role="group" aria-label={t('fin.rep.label')}>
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
                : [{ value: period, label: fmt.period(period) }, ...choices]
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
        <Vat burrow={burrow} admin={admin} period={period} fmt={fmt} />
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
  const trial = useFinanceTrialBalance({
    params: { burrow },
    query: { administrationId: admin.id, from, to },
  });
  if (trial.error && !trial.data) return <EmptyCard title={t('fin.loadFailed')} />;
  const rows = (trial.data?.rows ?? []).filter((r) => r.closing !== 0 || r.debit || r.credit);
  const debit = rows.reduce((n, r) => n + Math.max(r.closing, 0), 0);
  const credit = rows.reduce((n, r) => n + Math.max(-r.closing, 0), 0);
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
                    <Ledger burrow={burrow} admin={admin} code={r.code} from={from} to={to} fmt={fmt} />
                  ) : null}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td />
                <td>
                  <span className={cx(fin.stateLine, fin.strong)}>
                    <Dot tone={debit === credit ? 'ok' : 'warn'} />
                    {t(debit === credit ? 'fin.balanced' : 'fin.unbalanced')}
                  </span>
                </td>
                <td className={fin.num}>{fmt.money(debit, admin.baseCurrency)}</td>
                <td className={fin.num}>{fmt.money(credit, admin.baseCurrency)}</td>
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
  const ledger = useFinanceLedger({
    params: { burrow },
    query: { administrationId: admin.id, accountCode: code, from, to, limit: 200 },
  });
  if (!ledger.data) return null;
  const c = admin.baseCurrency;
  return (
    <>
      <tr className={fin.drill}>
        <td />
        <td>{t('fin.rep.ledgerOpening')}</td>
        <td className={fin.num} colSpan={2}>
          {fmt.money(ledger.data.opening, c)}
        </td>
      </tr>
      {ledger.data.rows.length === 0 ? (
        <tr className={fin.drill}>
          <td />
          <td colSpan={3}>{t('fin.rep.ledgerEmpty')}</td>
        </tr>
      ) : (
        ledger.data.rows.map((r) => (
          <tr key={r.lineId} className={fin.drill} data-ledger-line={r.lineId}>
            <td className={fin.code}>{r.entryNumber}</td>
            <td>
              {fmt.dayShort(r.entryDate)} · {r.description}
            </td>
            <td className={fin.num}>{r.debit ? fmt.money(r.debit, c) : ''}</td>
            <td className={fin.num}>{r.credit ? fmt.money(r.credit, c) : ''}</td>
          </tr>
        ))
      )}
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
  const items = useFinanceOpenItems({
    params: { burrow },
    query: { administrationId: admin.id, limit: 200 },
  });
  if (items.error && !items.data) return <EmptyCard title={t('fin.loadFailed')} />;
  const list = items.data?.items ?? [];
  const group = (side: OpenItem['side'], title: string) => {
    const rows = list.filter((i) => i.side === side);
    const total = rows.reduce((n, i) => n + i.open, 0);
    return (
      <section className={fin.card} data-open-items={side}>
        <div className={fin.ch}>
          <h3>{title}</h3>
          <div className={fin.chRight}>
            <span>
              {rows.length} · {fmt.money(total, admin.baseCurrency)}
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
              {i.open !== i.original ? (
                <small>
                  {t('fin.rep.partPaid', {
                    paid: fmt.money(i.original - i.open, admin.baseCurrency),
                    original: fmt.money(i.original, admin.baseCurrency),
                  })}
                </small>
              ) : null}
            </div>
          </div>
        ))}
      </section>
    );
  };
  return (
    <div className={fin.two}>
      {group('receivable', t('fin.rep.owedToYou'))}
      {group('payable', t('fin.rep.youOwe'))}
    </div>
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
  const vat = useFinanceVat({ params: { burrow }, query: { administrationId: admin.id, period } });
  if (vat.error && !vat.data) return <EmptyCard title={t('fin.loadFailed')} />;
  if (!vat.data) return null;
  const lines = vatLines(vat.data.rubrics);
  const review = vat.data.toReview;
  const known = ['review_code', 'no_code', 'unexpected_vat', 'estimate'] as const;
  // A reason this app doesn't know yet (a newer box) still gets plain words.
  const reasonKey = (reason: string) =>
    (known as readonly string[]).includes(reason)
      ? (`fin.rep.review.${reason as (typeof known)[number]}` as const)
      : ('fin.rep.review.other' as const);
  const filer =
    admin.officialFiler === 'accountant'
      ? t('fin.rep.vatDueAccountant')
      : admin.officialFiler === 'whombat'
        ? t('fin.rep.vatDueWhombat')
        : t('fin.rep.vatDueOther');
  return (
    <>
      {review.length ? (
        <section className={cx(fin.card, fin.qcard)} data-vat-review={review.length}>
          <div className={fin.ch}>
            <span className={cx(fin.ic, fin.icWarn)}>
              <Icon icon={ListChecks} size={18} />
            </span>
            <div>
              <h3>{fmt.tp('fin.rep.toReview', review.length)}</h3>
              <small>{t('fin.rep.toReviewLine')}</small>
            </div>
          </div>
          {review.map((r) => (
            <div key={r.lineId} className={fin.row}>
              <div className={fin.tx}>
                <b>{t(reasonKey(r.reason))}</b>
                <small>{t('fin.rep.reviewEntry')}</small>
              </div>
            </div>
          ))}
        </section>
      ) : null}
      {vat.data.closed ? null : (
        <p className={fin.shadow}>
          <Icon icon={Info} size={16} />
          <span>{t('fin.rep.notClosed')}</span>
        </p>
      )}
      <section className={fin.card}>
        <div className={fin.ch}>
          <h3>{t('fin.rep.vatTitle', { period: fmt.period(period) })}</h3>
          <div className={fin.chRight}>
            <span>{t('fin.rep.vatDue', { date: fmt.dayShort(vatDueDate(vat.data.to)), filer })}</span>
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
  const imports = useFinanceImports({
    params: { burrow },
    query: { administrationId: admin.id, kind: 'reference_vat_csv', limit: 1 },
  });
  const last = imports.data?.imports[0] ?? null;
  const file = useFinanceDocument(last ? { params: { burrow, documentId: last.documentId } } : null);
  const [explaining, setExplaining] = useState<ComparisonRow | null>(null);
  if (cmp.error && !cmp.data) return <EmptyCard title={t('fin.loadFailed')} />;
  if (!cmp.data) return null;
  const rows = cmp.data.rows;
  const open = openDifferences(rows);
  const vatRows = rows.filter((r) => r.scope === 'vat_rubric');
  const accountRows = rows.filter((r) => r.scope === 'account');
  if (!cmp.data.hasReference.vat && !cmp.data.hasReference.balances)
    return <EmptyCard title={t('fin.cmp.noReference')} />;
  return (
    <>
      <p className={fin.stateLine} data-differences={open}>
        <Dot tone={open ? 'warn' : 'ok'} />
        <span>
          {open === 0
            ? t('fin.cmp.allSame')
            : file.data && last
              ? fmt.tp('fin.cmp.state', open, {
                  file: file.data.document.name,
                  date: fmt.dayShort(last.createdAt),
                })
              : fmt.tp('fin.cmp.stateNoFile', open)}
        </span>
      </p>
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
  const amount = (n: number) => (whole ? fmt.whole(n) : fmt.money(n, currency));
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
                <td className={cx(fin.code, fin.codeInk)}>{r.key}</td>
                <td className={fin.nm}>
                  {r.scope === 'vat_rubric' ? t(`fin.rub.${r.key}` as never) : (r.name ?? '')}
                </td>
                <td className={fin.num}>{amount(r.ours)}</td>
                <td className={fin.num}>{r.theirs === null ? t('fin.none') : amount(r.theirs)}</td>
                <td className={cx(fin.num, r.status === 'open' ? fin.warnText : fin.mutd)}>
                  {r.difference ? amount(r.difference) : t('fin.none')}
                </td>
                <td className={fin.right}>
                  {r.status === 'same' ? (
                    <span className={fin.okText} title={t('fin.cmp.same')}>
                      <Dot tone="ok" />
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

function Explain({
  burrow,
  row,
  fmt,
  whole,
  onClose,
}: {
  burrow: string;
  row: ComparisonRow;
  fmt: FinanceFormat;
  whole: boolean;
  onClose: () => void;
}) {
  const { t } = fmt;
  const explain = useFinanceChange(burrow, api.finance.differencesExplain);
  const [text, setText] = useState('');
  const amount = (n: number) => (whole ? fmt.whole(n) : fmt.money(n));
  return (
    <FinanceModal onClose={onClose} title={t('fin.cmp.explainTitle', { key: row.key })}>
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
