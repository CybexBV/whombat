/**
 * One account's lines under its row in a report (Balances, Profit and loss; Whombat finance.md), 200 at a time.
 */
import { useFinancePages } from '@whombat/client/finance/react';
import { useTheAgent } from '@whombat/client/react';
import type { FinanceAdministration } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { Fragment, useState } from 'react';
import type { FinanceFormat } from './format';
import { EntryTrail } from './JournalTab';
import { fin } from './parts';

/** The lines of an account's ledger read at once; the rest come a page at a time. */
const LEDGER_PAGE = 200;

/**
 * One account's lines under its trial-balance row, 200 at a time: “Show more” reads the next page from where the last
 * one ended, so every line is reachable. When the books change, the pages shown are read again from the first, so a
 * line booked meanwhile (one backdated near the top, say) never pushes one out between two pages. An entry's number
 * opens where it came from, as in the journal.
 */
export function Ledger({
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
