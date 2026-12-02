/**
 * Finance → Bank (Whombat finance.md): each bank account with its last statement (opening, closing, balanced or not)
 * and how many lines wait, then the lines to book. The lines are those not booked yet, newest first, a page at a time
 * with Show more; the counts are the server's, over every page, so an old line still waiting is never hidden behind
 * newer booked ones. When which statement of a day ends last can't be told, the card says so instead of a balance. A line with a proposed booking says what Whombat proposes and is
 * booked with Book (approved, one key per attempt); a line without one has Choose… to propose a booking or set it
 * aside, and a line whose booking waits has Choose… to change or reject that booking or set the line aside. Once Book
 * is refused (the draft no longer fits what is open, say) the same Choose… shows beside it. A line set aside can be
 * brought back.
 */
import {
  useApproveProposal,
  useFinanceBankAccounts,
  useFinanceBankLines,
  useFinanceChange,
  useFinanceStatements,
} from '@whombat/client/finance/react';
import type {
  FinanceAdministration,
  FinanceBankAccount,
  FinanceBankLine,
  FinanceBankStatement,
  FinanceProposal,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { Landmark } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { EditDraft } from './EditDraft';
import { type FinanceFormat, ibanGroups, useFinanceFormat } from './format';
import { fxRateOf } from './model';
import { EmptyCard, fin, Refusal, StatusChip, TabLink } from './parts';
import { type FinanceSearch, STAGING } from './search';

export function BankTab({
  burrow,
  admins,
  search,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const admin = search.admin && search.admin !== STAGING ? search.admin : undefined;
  const scope = admin ? { administrationId: admin } : {};
  const accounts = useFinanceBankAccounts({ params: { burrow }, query: scope });
  const statements = useFinanceStatements({ params: { burrow }, query: { ...scope, limit: 200 } });
  const lines = useFinanceBankLines({ params: { burrow }, query: { ...scope, open: true, limit: PAGE } });
  // The pages after the first, by the cursor each starts at.
  const [more, setMore] = useState<string[]>([]);
  const waiting = lines.data?.waiting ?? [];
  const adminName = (id: string) => admins.find((a) => a.id === id)?.name ?? '';
  const rowProps = { burrow, admins, adminName, fmt };

  if (accounts.data && accounts.data.bankAccounts.length === 0)
    return (
      <div className={fin.body}>
        <EmptyCard title={t('fin.bank.noAccounts')} />
      </div>
    );

  return (
    <div className={fin.body} data-finance-bank="">
      <div className={fin.two}>
        {(accounts.data?.bankAccounts ?? []).map((a) => {
          const last = (statements.data?.statements ?? []).find((s) => s.bankAccountId === a.id) ?? null;
          return (
            <AccountCard
              key={a.id}
              account={a}
              business={adminName(a.administrationId)}
              last={last}
              waiting={waiting.find((w) => w.bankAccountId === a.id)?.count ?? 0}
              fmt={fmt}
            />
          );
        })}
      </div>
      {lines.error && !lines.data ? (
        <EmptyCard title={t('fin.loadFailed')} />
      ) : lines.data && lines.data.lines.length === 0 ? (
        <EmptyCard title={t('fin.bank.emptyTitle')} line={t('fin.bank.emptyLine')} />
      ) : (
        <section className={fin.card}>
          <div className={fin.ch}>
            <h3>{t('fin.bank.lines')}</h3>
            <div className={fin.chRight}>
              <span>{waiting.reduce((n, w) => n + w.count, 0)}</span>
            </div>
          </div>
          <div className={fin.tableWrap}>
            <table className={fin.tbl}>
              <thead>
                <tr>
                  <th>{t('fin.bank.col.date')}</th>
                  <th>{t('fin.bank.col.who')}</th>
                  <th className={fin.num}>{t('fin.bank.col.amount')}</th>
                  <th>{t('fin.bank.col.proposes')}</th>
                  <th>{t('fin.bank.col.business')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                <BankRows {...rowProps} page={lines.data} />
                {more.map((cursor) => (
                  <MoreBankRows
                    key={cursor}
                    {...rowProps}
                    query={{ ...scope, open: true, limit: PAGE, cursor }}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <ShowMore
            burrow={burrow}
            next={more.length === 0 ? (lines.data?.nextCursor ?? null) : undefined}
            last={more.at(-1)}
            query={{ ...scope, open: true, limit: PAGE }}
            onMore={(cursor) => setMore((m) => (m.includes(cursor) ? m : [...m, cursor]))}
            fmt={fmt}
          />
        </section>
      )}
    </div>
  );
}

/** Lines to book a page holds. */
const PAGE = 200;

type LinesPage = ReturnType<typeof useFinanceBankLines>['data'];

type RowProps = {
  burrow: string;
  admins: FinanceAdministration[];
  adminName: (id: string) => string;
  fmt: FinanceFormat;
};

/** One page of the lines to book, each with its draft as the page brought it. */
function BankRows({ burrow, admins, adminName, fmt, page }: RowProps & { page: LinesPage }) {
  const proposalById = new Map((page?.proposals ?? []).map((p) => [p.id, p]));
  return (
    <>
      {(page?.lines ?? []).map((l) => (
        <BankRow
          key={l.id}
          burrow={burrow}
          line={l}
          proposal={l.proposalId ? (proposalById.get(l.proposalId) ?? null) : null}
          business={adminName(l.administrationId)}
          currency={admins.find((a) => a.id === l.administrationId)?.baseCurrency}
          fmt={fmt}
        />
      ))}
    </>
  );
}

type OpenQuery = {
  administrationId?: string;
  open: true;
  limit: number;
  cursor?: string;
};

/** A later page of the lines to book. */
function MoreBankRows({ query, ...rest }: RowProps & { query: OpenQuery }) {
  const page = useFinanceBankLines({ params: { burrow: rest.burrow }, query });
  return <BankRows {...rest} page={page.data} />;
}

/**
 * Show more, when there are more lines to book than the pages shown: `next` is the first page's next cursor; after
 * that, the last page shown (`last`) is read for its own.
 */
function ShowMore({
  burrow,
  next,
  last,
  query,
  onMore,
  fmt,
}: {
  burrow: string;
  next: string | null | undefined;
  last: string | undefined;
  query: OpenQuery;
  onMore: (cursor: string) => void;
  fmt: FinanceFormat;
}) {
  const lastPage = useFinanceBankLines(
    { params: { burrow }, query: { ...query, ...(last ? { cursor: last } : {}) } },
    { enabled: !!last },
  );
  const cursor = last ? (lastPage.data?.nextCursor ?? null) : (next ?? null);
  if (!cursor) return null;
  return (
    <div className={cx(fin.row, fin.center)}>
      <button type="button" className={fin.linkish} data-bank-more="" onClick={() => onMore(cursor)}>
        {fmt.t('fin.showMore')}
      </button>
    </div>
  );
}

function AccountCard({
  account,
  business,
  last,
  waiting,
  fmt,
}: {
  account: FinanceBankAccount;
  business: string;
  last: FinanceBankStatement | null;
  waiting: number;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  return (
    <section className={fin.card} data-finance-bank-account={account.id}>
      <div className={fin.acct}>
        <div className={fin.acctTop}>
          <span className={fin.ic}>
            <Icon icon={Landmark} size={18} />
          </span>
          <div className={fin.tx}>
            <b>{[business, account.name].filter(Boolean).join(' · ')}</b>
            <div className={fin.iban}>{ibanGroups(account.iban)}</div>
          </div>
        </div>
        {last?.orderUnknown ? (
          <p className={cx(fin.txt, fin.small13)} data-bank-same-day="">
            {t('fin.bank.sameDay', { day: fmt.day(last.toDate) })}
          </p>
        ) : last ? (
          <>
            <div className={fin.label}>
              {t('fin.bank.last', { from: fmt.dayShort(last.fromDate), to: fmt.day(last.toDate) })}
            </div>
            <div className={fin.bal}>
              <span>{t('fin.bank.opening')}</span>
              <span>{t('fin.bank.closing')}</span>
              <span aria-hidden="true">{' '}</span>
              <b>{fmt.money(last.openingBalance, last.currency)}</b>
              <b>{fmt.money(last.closingBalance, last.currency)}</b>
              <span>
                {last.balanced && !last.gap ? (
                  <StatusChip tone="ok">{t('fin.bank.balanced')}</StatusChip>
                ) : (
                  <StatusChip tone="warn">{t('fin.bank.notBalanced')}</StatusChip>
                )}
              </span>
            </div>
            {last.gap ? (
              <p className={cx(fin.txt, fin.small13)} data-bank-gap={last.gap.amount}>
                {t('fin.bank.missing', {
                  amount: fmt.money(Math.abs(last.gap.amount), last.currency),
                  from: fmt.dayShort(last.gap.after),
                  to: fmt.dayShort(last.fromDate),
                })}
              </p>
            ) : last.balanced ? null : (
              <p className={cx(fin.txt, fin.small13)}>{t('fin.bank.gap')}</p>
            )}
          </>
        ) : (
          <div className={fin.label}>{t('fin.bank.noStatement')}</div>
        )}
        <div className={fin.acctTop}>
          <TabLink
            tab="import"
            search={{ admin: account.administrationId, kind: 'camt053' }}
            className={fin.linkish}
          >
            {t('fin.bank.add')}
          </TabLink>
          <span className={cx(fin.muted, fin.push, fin.small13)}>{t('fin.bank.toBook', { n: waiting })}</span>
        </div>
      </div>
    </section>
  );
}

function BankRow({
  burrow,
  line,
  proposal,
  business,
  currency,
  fmt,
}: {
  burrow: string;
  line: FinanceBankLine;
  proposal: FinanceProposal | null;
  business: string;
  /** The business's own currency, which a booking's amounts are in. */
  currency: string | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const act = useFinanceChange(burrow, api.finance.bankAct);
  const approve = useApproveProposal(burrow);
  const reject = useFinanceChange(burrow, api.finance.proposalsReject);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState<FinanceProposal | null>(null);
  const ignored = line.status === 'ignored';
  const ready = proposal && proposal.status === 'draft' && proposal.problems.length === 0;
  // Book alone, as drawn, until it is refused: then the owner needs the other ways out beside it.
  const choices = !ready || !!approve.error;
  const run = (action: 'ignore' | 'restore' | 'propose') =>
    act.mutate({ params: { bankLineId: line.id }, body: { action } });
  // A line in another currency than the books' is booked at a rate only the owner gives.
  const foreign = !!currency && line.currency !== currency;
  const [asking, setAsking] = useState(false);
  const [fxText, setFxText] = useState('');
  const fxRate = fxRateOf(fxText);
  return (
    <tr data-bank-line={line.id} data-status={line.status}>
      <td className={fin.date}>{fmt.dayShort(line.bookingDate)}</td>
      <td className={fin.nm}>
        <b className={ignored ? fin.struck : undefined}>
          {line.counterpartyName ?? t('fin.bank.unknownWho')}
        </b>
        <small>{line.description.slice(0, 80)}</small>
      </td>
      <td className={fin.num}>{fmt.money(line.amount, line.currency)}</td>
      <td>
        {ignored ? (
          <div className={cx(fin.match, fin.matchNone)}>
            <b>{t('fin.bank.ignored')}</b>
          </div>
        ) : proposal ? (
          <div className={fin.match}>
            <b>{proposal.description}</b>
            {proposal.problems.length ? (
              <small className={fin.warnText}>{t('fin.bank.waits')}</small>
            ) : proposal.madeBy === 'rule' ? (
              <small>{t('fin.bank.byRule')}</small>
            ) : null}
          </div>
        ) : (
          <div className={cx(fin.match, fin.matchNone)}>
            <b>{t('fin.bank.noMatch')}</b>
          </div>
        )}
        {asking && !proposal ? (
          <div className={fin.form} data-fx-rate="">
            <p className={cx(fin.txt, fin.full)}>
              {t('fin.bank.fxNeeded', { currency: line.currency, base: currency ?? '' })}
            </p>
            <div className={fin.fld}>
              <label htmlFor={`fin-fx-${line.id}`}>
                {t('fin.dos.fxRate', { currency: line.currency, base: currency ?? '' })}
              </label>
              <input
                id={`fin-fx-${line.id}`}
                className={cx(fin.inp, fin.inpMono)}
                inputMode="decimal"
                value={fxText}
                onChange={(e) => setFxText(e.target.value)}
              />
            </div>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              disabled={act.isPending || !fxRate}
              onClick={() =>
                fxRate &&
                act.mutate(
                  { params: { bankLineId: line.id }, body: { action: 'propose', fxRate } },
                  { onSuccess: () => setAsking(false) },
                )
              }
            >
              {t('fin.bank.propose')}
            </button>
          </div>
        ) : null}
        <Refusal error={act.error ?? approve.error ?? reject.error} />
      </td>
      <td>{business}</td>
      <td className={fin.right}>
        {ignored ? (
          <button
            type="button"
            className={cx(fin.btn, fin.small)}
            disabled={act.isPending}
            onClick={() => run('restore')}
          >
            {t('fin.bank.restore')}
          </button>
        ) : (
          <span className={fin.lineActs}>
            {ready && proposal ? (
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                disabled={approve.isPending}
                data-book=""
                onClick={() => approve.mutate({ id: proposal.id, version: proposal.version })}
              >
                {t('fin.bank.book')}
              </button>
            ) : null}
            {choices ? (
              <span className={fin.menuWrap}>
                <button
                  type="button"
                  className={cx(fin.btn, fin.small)}
                  aria-expanded={menu}
                  aria-haspopup="menu"
                  onClick={() => setMenu((m) => !m)}
                >
                  {t('fin.bank.chooseMenu')}
                </button>
                {menu ? (
                  <span className={fin.menu} role="menu">
                    {proposal ? (
                      <>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenu(false);
                            setEditing(proposal);
                          }}
                        >
                          {t('fin.editDraft')}
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMenu(false);
                            approve.reset();
                            reject.mutate({
                              params: { proposalId: proposal.id },
                              body: { expectedVersion: proposal.version },
                            });
                          }}
                        >
                          {t('fin.dos.reject')}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setMenu(false);
                          if (foreign) setAsking(true);
                          else run('propose');
                        }}
                      >
                        {t('fin.bank.propose')}
                      </button>
                    )}
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenu(false);
                        run('ignore');
                      }}
                    >
                      {t('fin.bank.ignore')}
                    </button>
                  </span>
                ) : null}
              </span>
            ) : null}
          </span>
        )}
        {editing ? (
          <EditDraft
            burrow={burrow}
            proposal={editing}
            currency={currency}
            onClose={() => setEditing(null)}
          />
        ) : null}
      </td>
    </tr>
  );
}
