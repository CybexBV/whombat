/**
 * Finance → Bank (Whombat finance.md): each bank account with its last statement (opening, closing, balanced or not)
 * and how many lines wait, then the lines to book. A line with a proposed booking says what Whombat proposes and is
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
  useFinanceProposals,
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
  const lines = useFinanceBankLines({ params: { burrow }, query: { ...scope, limit: 200 } });
  const proposals = useFinanceProposals({
    params: { burrow },
    query: { ...scope, status: 'draft', limit: 200 },
  });
  const proposalById = new Map((proposals.data?.proposals ?? []).map((p) => [p.id, p]));
  const shown = (lines.data?.lines ?? []).filter((l) => l.status !== 'booked');
  const adminName = (id: string) => admins.find((a) => a.id === id)?.name ?? '';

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
          const waiting = shown.filter((l) => l.bankAccountId === a.id && l.status !== 'ignored').length;
          return (
            <AccountCard
              key={a.id}
              account={a}
              business={adminName(a.administrationId)}
              last={last}
              waiting={waiting}
              fmt={fmt}
            />
          );
        })}
      </div>
      {lines.error && !lines.data ? (
        <EmptyCard title={t('fin.loadFailed')} />
      ) : lines.data && shown.length === 0 ? (
        <EmptyCard title={t('fin.bank.emptyTitle')} line={t('fin.bank.emptyLine')} />
      ) : (
        <section className={fin.card}>
          <div className={fin.ch}>
            <h3>{t('fin.bank.lines')}</h3>
            <div className={fin.chRight}>
              <span>{shown.filter((l) => l.status !== 'ignored').length}</span>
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
                {shown.map((l) => (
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
              </tbody>
            </table>
          </div>
        </section>
      )}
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
        {last ? (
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
