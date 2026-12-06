/**
 * Finance → Bank (Whombat finance.md): each bank account with its last statement (opening, closing, balanced or not)
 * and how many lines wait, then the lines to book. The box chooses each account's last statement among all of its
 * statements (`latest`); when which of a day's statements ends last can't be told, the card says so instead of a
 * balance, and when the statement before it can't be told, it says no gap is checked. The lines are those not booked
 * yet, newest first, a page at a time with Show more; the pages shown are read again from the first whenever the books
 * change, so a line booked or added never shows twice or slips between pages, and another business starts at its first
 * page. The counts are the server's, over every page, so an old line still waiting is never hidden behind newer booked
 * ones. A line with a proposed booking says what Whombat proposes and is
 * booked with Book (approved, one key per attempt); a line without one has Choose… to propose a booking or set it
 * aside, and a line whose booking waits has Choose… to change or reject that booking or set the line aside. Once Book
 * is refused (the draft no longer fits what is open, say) the same Choose… shows beside it. A line set aside can be
 * brought back.
 */
import {
  useApproveProposal,
  useFinanceBankAccounts,
  useFinanceChange,
  useFinancePages,
  useFinanceStatements,
  useFinanceTodo,
} from '@whombat/client/finance/react';
import { useSessionProtocol, useTheAgent } from '@whombat/client/react';
import {
  FINANCE_LIST_MAX,
  type FinanceAdministration,
  type FinanceBankAccount,
  type FinanceBankLine,
  type FinanceBankLink,
  type FinanceBankStatement,
  type FinanceDossierSummary,
  type FinancePaymentHint,
  type FinanceProposal,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { bankLineName, extractTaxPaymentReference, suspenseAnswerFor } from '@whombat/core/finance';
import {
  FINANCE_ANSWERS_MINOR,
  FINANCE_FORMS_MINOR,
  FINANCE_GUARDS_MINOR,
  FINANCE_PAYS_ITEM_MINOR,
  FINANCE_RECEIPTS_MINOR,
  FINANCE_TODO_MINOR,
  FINANCE_TODO_SETUP_MINOR,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { Landmark } from 'lucide-react';
import { useState } from 'react';
import type { z } from 'zod';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { BankAnswerModal } from './BankAnswerModal';
import { BankLinkLine, useBankLinks } from './BankLink';
import { EditDraft } from './EditDraft';
import { type FinanceFormat, ibanGroups, useFinanceFormat } from './format';
import {
  bankLineNoteText,
  draftOriginSubtitle,
  lookReasonText,
  lookWordFormat,
  readyNoteText,
} from './lookWords';
import { fxRateOf } from './model';
import { PaysItemModal } from './PaysItemModal';
import { draftTitle, titleWords } from './pageModel';
import { DossierLink, EmptyCard, fin, Refusal, StatusChip, TabLink } from './parts';
import { cardMomentWords, cardShopName, localDay, paymentHintWords, paymentWords } from './paymentRulesModel';
import { ReceiptModal } from './ReceiptModal';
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
  const bankLinks = useBankLinks(burrow);
  // Each account's latest statement, as the box chooses it among all of them.
  const statements = useFinanceStatements({
    params: { burrow },
    query: { ...scope, latest: true, limit: 200 },
  });
  const lines = useFinancePages(
    api.finance.bankLines,
    { params: { burrow }, query: { ...scope, open: true, limit: PAGE } },
    (page) => page.nextCursor,
  );
  // A line whose invoice waits for the owner is To do's to tell (`related`), on a box that keeps To do.
  const protocol = useSessionProtocol();
  const todoOn = protocolAtLeast(protocol, FINANCE_TODO_MINOR);
  const guardsOn = protocolAtLeast(protocol, FINANCE_GUARDS_MINOR);
  const paysItemOn = protocolAtLeast(protocol, FINANCE_PAYS_ITEM_MINOR);
  const formsOn = protocolAtLeast(protocol, FINANCE_FORMS_MINOR);
  const answersOn = protocolAtLeast(protocol, FINANCE_ANSWERS_MINOR);
  const receiptsOn = protocolAtLeast(protocol, FINANCE_RECEIPTS_MINOR);
  const { words: agentWords } = useTheAgent(burrow);
  // From the To do setup minor a payment waits under its invoice's row; the bank lines' own list keeps it in its row.
  const linesOnly = protocolAtLeast(protocol, FINANCE_TODO_SETUP_MINOR) ? { only: 'bank' as const } : {};
  const todo = useFinanceTodo(
    todoOn
      ? { params: { burrow }, query: { ...scope, group: 'look', limit: FINANCE_LIST_MAX, ...linesOnly } }
      : null,
  );
  const invoiceOf = new Map(
    (todo.data?.items ?? []).flatMap((i) =>
      i.kind === 'bank_line' && i.bankLine && i.related?.dossier
        ? [[i.bankLine.id, i.related.dossier] as const]
        : [],
    ),
  );
  const pages = lines.pages;
  const waiting = pages[0]?.waiting ?? [];
  const adminName = (id: string) => admins.find((a) => a.id === id)?.name ?? '';
  const rowProps = {
    burrow,
    admins,
    adminName,
    invoiceOf,
    guardsOn,
    paysItemOn,
    formsOn,
    answersOn,
    receiptsOn,
    assistant: agentWords.name,
    fmt,
  };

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
              links={bankLinks.data?.links}
              fmt={fmt}
            />
          );
        })}
      </div>
      {lines.error && !lines.loaded ? (
        <EmptyCard title={t('fin.loadFailed')} />
      ) : pages[0] && pages[0].lines.length === 0 ? (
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
                <BankRows {...rowProps} pages={pages} />
              </tbody>
            </table>
          </div>
          {lines.hasMore ? (
            <div className={cx(fin.row, fin.center)}>
              <button
                type="button"
                className={fin.linkish}
                data-bank-more=""
                disabled={lines.busy}
                onClick={lines.more}
              >
                {t('fin.showMore')}
              </button>
            </div>
          ) : null}
        </section>
      )}
    </div>
  );
}

/** Payments not booked yet that a page holds. */
const PAGE = 200;

type LinesPage = z.infer<typeof api.finance.bankLines.response>;

type RowProps = {
  burrow: string;
  admins: FinanceAdministration[];
  adminName: (id: string) => string;
  /** The invoice each line probably pays, by line, when it waits for the owner. */
  invoiceOf: ReadonlyMap<string, FinanceDossierSummary>;
  guardsOn: boolean;
  paysItemOn: boolean;
  formsOn: boolean;
  answersOn: boolean;
  receiptsOn: boolean;
  assistant: string;
  fmt: FinanceFormat;
};

/** The pages of lines to book shown, each line with its draft as its page brought it. */
function BankRows({
  burrow,
  admins,
  adminName,
  invoiceOf,
  guardsOn,
  paysItemOn,
  formsOn,
  answersOn,
  receiptsOn,
  assistant,
  fmt,
  pages,
}: RowProps & { pages: readonly LinesPage[] }) {
  const proposalById = new Map(pages.flatMap((page) => page.proposals ?? []).map((p) => [p.id, p]));
  // What Whombat knows of each waiting payment (a box from the payment rules minor).
  const hintOf = new Map(pages.flatMap((page) => page.hints ?? []).map((h) => [h.bankLineId, h]));
  return (
    <>
      {pages
        .flatMap((page) => page.lines)
        .map((l) => {
          const adminRow = admins.find((a) => a.id === l.administrationId);
          return (
            <BankRow
              key={l.id}
              burrow={burrow}
              line={l}
              proposal={l.proposalId ? (proposalById.get(l.proposalId) ?? null) : null}
              invoice={invoiceOf.get(l.id) ?? null}
              hint={hintOf.get(l.id)}
              business={adminName(l.administrationId)}
              admin={adminRow}
              currency={adminRow?.baseCurrency}
              officialFiler={adminRow?.officialFiler ?? 'accountant'}
              guardsOn={guardsOn}
              paysItemOn={paysItemOn}
              formsOn={formsOn}
              answersOn={answersOn}
              receiptsOn={receiptsOn}
              assistant={assistant}
              fmt={fmt}
            />
          );
        })}
    </>
  );
}

function AccountCard({
  account,
  business,
  last,
  waiting,
  links,
  fmt,
}: {
  account: FinanceBankAccount;
  business: string;
  last: FinanceBankStatement | null;
  waiting: number;
  /** The bank links, to say whether this account comes in by itself and is behind. */
  links: readonly FinanceBankLink[] | undefined;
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
                {/* The statement before it may be an earlier one of its own first day, by the bank's times. */}
                {last.gap.after === last.fromDate
                  ? t('fin.bank.missingSameDay', {
                      amount: fmt.money(Math.abs(last.gap.amount), last.currency),
                      day: fmt.dayShort(last.fromDate),
                    })
                  : t('fin.bank.missing', {
                      amount: fmt.money(Math.abs(last.gap.amount), last.currency),
                      from: fmt.dayShort(last.gap.after),
                      to: fmt.dayShort(last.fromDate),
                    })}
              </p>
            ) : last.balanced ? null : (
              <p className={cx(fin.txt, fin.small13)}>{t('fin.bank.gap')}</p>
            )}
            {last.beforeUnknown ? (
              <p className={cx(fin.txt, fin.small13)} data-bank-before-unknown="">
                {t('fin.bank.beforeUnknown')}
              </p>
            ) : null}
          </>
        ) : (
          <div className={fin.label}>{t('fin.bank.noStatement')}</div>
        )}
        <BankLinkLine links={links} bankAccountId={account.id} fmt={fmt} />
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
  invoice,
  hint,
  business,
  admin,
  currency,
  officialFiler,
  guardsOn,
  paysItemOn,
  formsOn,
  answersOn,
  receiptsOn,
  assistant,
  fmt,
}: {
  burrow: string;
  line: FinanceBankLine;
  proposal: FinanceProposal | null;
  /** The invoice it probably pays, which waits for the owner first. */
  invoice: FinanceDossierSummary | null;
  /** Its party's rule or last answer and the invoice it probably pays (from the payment rules minor). */
  hint?: FinancePaymentHint | undefined;
  business: string;
  admin: FinanceAdministration | undefined;
  /** The business's own currency, which a booking's amounts are in. */
  currency: string | undefined;
  officialFiler: FinanceAdministration['officialFiler'];
  guardsOn: boolean;
  paysItemOn: boolean;
  formsOn: boolean;
  answersOn: boolean;
  receiptsOn: boolean;
  assistant: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const tr = (key: string, values?: Record<string, string | number>) => t(key as never, values);
  const wordFmt = lookWordFormat(fmt);
  const act = useFinanceChange(burrow, api.finance.bankAct);
  const bankAnswer = useFinanceChange(burrow, api.finance.bankAnswer);
  const approve = useApproveProposal(burrow);
  const reject = useFinanceChange(burrow, api.finance.proposalsReject);
  const [menu, setMenu] = useState(false);
  const [editing, setEditing] = useState<FinanceProposal | null>(null);
  const [paying, setPaying] = useState(false);
  const [answering, setAnswering] = useState(false);
  const [receipting, setReceipting] = useState(false);
  const ignored = line.status === 'ignored';
  const refused = proposal?.refuses === true;
  const ready = !!proposal && proposal.status === 'draft' && proposal.problems.length === 0 && !refused;
  const uneditedFallback =
    !!proposal &&
    proposal.status === 'draft' &&
    !proposal.edited &&
    proposal.version === 1 &&
    proposal.origin?.kind === 'fallback';
  const lookReasons = proposal?.status === 'draft' ? (proposal.lookReasons ?? []) : [];
  const readyNotes =
    (paysItemOn || answersOn) && proposal?.status === 'draft' ? (proposal.readyNotes ?? []) : [];
  const hasOverpaymentLook = lookReasons.some((r) => r.code === 'overpayment_suspense');
  const rawNotes = line.notes ?? [];
  const hasAlreadyBookedNote =
    rawNotes.some((n) => n.code === 'transfer_already_booked') ||
    lookReasons.some((r) => r.code === 'transfer_already_booked');
  const hasOwnAccountNote = rawNotes.some((n) => n.code === 'own_account_transfer');
  const lineNotes = rawNotes.filter((n) => {
    if (n.code === 'batch_line' && lookReasons.some((r) => r.code === 'batch_line')) return false;
    if (n.code === 'transfer_already_booked' && lookReasons.some((r) => r.code === 'transfer_already_booked'))
      return false;
    if (n.code === 'own_account_transfer' && hasAlreadyBookedNote) return false;
    if (n.code === 'missing_transit_role' && (!formsOn || (proposal !== null && !uneditedFallback)))
      return false;
    return true;
  });
  const blockedLine =
    !proposal && rawNotes.some((n) => n.code === 'before_start' || n.code === 'closed_period');
  // A line in another currency than the books' is booked at a rate only the owner gives.
  const foreign = !!currency && line.currency !== currency;
  const canOwnTransfer =
    formsOn &&
    !ignored &&
    !foreign &&
    !blockedLine &&
    (!proposal || uneditedFallback) &&
    !rawNotes.some(
      (n) =>
        n.code === 'before_start' ||
        n.code === 'closed_period' ||
        n.code === 'other_business_account' ||
        n.code === 'missing_transit_role',
    );
  // Book alone, as drawn, until it is refused or has a live note: then the owner needs the other ways out beside it.
  const choices = !ready || lookReasons.length > 0 || !!approve.error;
  const expectedDraft = proposal ? { id: proposal.id, version: proposal.version } : null;
  const run = (action: 'ignore' | 'restore' | 'propose') =>
    act.mutate({
      params: { bankLineId: line.id },
      body: action === 'propose' ? { action, ...(guardsOn ? { expectedDraft } : {}) } : { action },
    });
  const runOwnTransfer = () =>
    bankAnswer.mutate({
      params: { bankLineId: line.id },
      body: { answer: 'own_transfer', expectedDraft },
    });
  const suspenseKind = suspenseAnswerFor(officialFiler);
  const runSuspenseAnswer = () =>
    bankAnswer.mutate({
      params: { bankLineId: line.id },
      body: { answer: suspenseKind, expectedDraft },
    });
  const [asking, setAsking] = useState(false);
  const [fxText, setFxText] = useState('');
  const fxRate = fxRateOf(fxText);
  const paymentRef = extractTaxPaymentReference(line);
  const originSub =
    guardsOn && proposal
      ? draftOriginSubtitle(proposal, {
          place: 'bank',
          assistant,
          paymentReference: paymentRef,
          period: fmt.period,
          t: tr,
        })
      : null;
  const notesView = lineNotes.map((n) => (
    <small
      key={n.code}
      className={n.code === 'before_start' || n.code === 'closed_period' ? fin.warnText : undefined}
      data-line-note={n.code}
    >
      {bankLineNoteText(n, line.amount, tr)}
    </small>
  ));
  // A card payment's shop as its name and its moment below, and the hints, on a waiting payment (from the payment rules
  // minor, which sends the hints).
  const pw = paymentWords(fmt);
  const shop = hint ? cardShopName(line) : null;
  const card = hint ? cardMomentWords(line.description, line.bookingDate, pw) : null;
  const hintsView = !proposal
    ? paymentHintWords(hint, localDay(), pw).map((h) => (
        <small key={h} data-payment-hint="">
          {h}
        </small>
      ))
    : null;
  return (
    <tr data-bank-line={line.id} data-status={line.status}>
      <td className={fin.date}>{fmt.dayShort(line.bookingDate)}</td>
      <td className={fin.nm}>
        <b className={ignored ? fin.struck : undefined}>
          {shop ?? bankLineName(line) ?? t('fin.bank.unknownWho')}
        </b>
        <small>{card ?? line.description.slice(0, 80)}</small>
      </td>
      <td className={fin.num}>{fmt.money(line.amount, line.currency)}</td>
      <td>
        {ignored ? (
          <div className={cx(fin.match, fin.matchNone)}>
            <b>{t('fin.bank.ignored')}</b>
          </div>
        ) : proposal ? (
          <div className={fin.match}>
            <b data-draft-title="">
              {titleWords(draftTitle(proposal, { party: line.counterpartyName, amount: line.amount }), t)}
            </b>
            {proposal.problems.length && !hasOverpaymentLook ? (
              <small className={fin.warnText}>{t('fin.bank.waits')}</small>
            ) : originSub ? (
              <small data-draft-origin="">{originSub}</small>
            ) : proposal.madeBy === 'rule' ? (
              <small>{t('fin.bank.byRule')}</small>
            ) : null}
            {lookReasons.map((r) => (
              <small key={r.code} className={fin.warnText} data-look-reason={r.code}>
                {lookReasonText(r, tr, wordFmt)}
              </small>
            ))}
            {readyNotes.map((n) => (
              <small key={n.code} data-ready-note={n.code}>
                {readyNoteText(n, tr, wordFmt)}
              </small>
            ))}
            {notesView}
          </div>
        ) : invoice ? (
          <div className={fin.match} data-probably={invoice.id}>
            <DossierLink id={invoice.id} className={fin.linkish}>
              {t(paysItemOn ? 'fin.bank.probablyPays' : 'fin.bank.probably', {
                number: invoice.invoiceNumber ?? invoice.counterpartyName ?? '',
              })}
            </DossierLink>
            {hintsView}
            {notesView}
          </div>
        ) : (
          <div className={cx(fin.match, fin.matchNone)}>
            <b>{t('fin.bank.noMatch')}</b>
            {hintsView}
            {notesView}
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
                  {
                    params: { bankLineId: line.id },
                    body: { action: 'propose', fxRate, ...(guardsOn ? { expectedDraft } : {}) },
                  },
                  { onSuccess: () => setAsking(false) },
                )
              }
            >
              {t('fin.bank.propose')}
            </button>
          </div>
        ) : null}
        <Refusal error={act.error ?? bankAnswer.error ?? approve.error ?? reject.error} />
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
            {paysItemOn && line.canPaysItem ? (
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                data-pays-open=""
                onClick={() => setPaying(true)}
              >
                {t('fin.pays.action')}
              </button>
            ) : null}
            {receiptsOn && paysItemOn && line.canPaysItem && line.amount < 0 ? (
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                data-receipt-open=""
                onClick={() => setReceipting(true)}
              >
                {t('fin.rc.add')}
              </button>
            ) : null}
            {answersOn && line.canAnswer ? (
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                data-answer-open=""
                onClick={() => setAnswering(true)}
              >
                {t('fin.ans.action')}
              </button>
            ) : null}
            {answersOn && line.paidByOtherAnswer && !proposal ? (
              <button
                type="button"
                className={cx(fin.btn, fin.small)}
                disabled={bankAnswer.isPending}
                data-bank-action={suspenseKind}
                onClick={runSuspenseAnswer}
              >
                {t(
                  suspenseKind === 'for_accountant'
                    ? 'fin.ans.for_accountant.inBiz'
                    : 'fin.ans.decide_later.inBiz',
                  { business },
                )}
              </button>
            ) : null}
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
                    {!proposal && hasAlreadyBookedNote ? (
                      <button
                        type="button"
                        role="menuitem"
                        data-bank-action="ignore"
                        onClick={() => {
                          setMenu(false);
                          run('ignore');
                        }}
                      >
                        {t('fin.bank.ignore')}
                      </button>
                    ) : null}
                    {canOwnTransfer && (hasOwnAccountNote || hasAlreadyBookedNote) ? (
                      <button
                        type="button"
                        role="menuitem"
                        data-bank-action="own_transfer"
                        onClick={() => {
                          setMenu(false);
                          runOwnTransfer();
                        }}
                      >
                        {t('fin.todo.ownTransfer')}
                      </button>
                    ) : null}
                    {proposal ? (
                      <>
                        {canOwnTransfer && !hasOwnAccountNote && !hasAlreadyBookedNote ? (
                          <button
                            type="button"
                            role="menuitem"
                            data-bank-action="own_transfer"
                            onClick={() => {
                              setMenu(false);
                              runOwnTransfer();
                            }}
                          >
                            {t('fin.todo.ownTransfer')}
                          </button>
                        ) : null}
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
                    ) : blockedLine ? null : (
                      <>
                        {answersOn && (line.canAnswer || line.paidByOtherAnswer) ? (
                          <button
                            type="button"
                            role="menuitem"
                            data-bank-action={suspenseKind}
                            onClick={() => {
                              setMenu(false);
                              runSuspenseAnswer();
                            }}
                          >
                            {t(
                              suspenseKind === 'for_accountant'
                                ? 'fin.ans.for_accountant'
                                : 'fin.ans.decide_later',
                            )}
                          </button>
                        ) : null}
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
                        {canOwnTransfer && !hasOwnAccountNote && !hasAlreadyBookedNote ? (
                          <button
                            type="button"
                            role="menuitem"
                            data-bank-action="own_transfer"
                            onClick={() => {
                              setMenu(false);
                              runOwnTransfer();
                            }}
                          >
                            {t('fin.todo.ownTransfer')}
                          </button>
                        ) : null}
                      </>
                    )}
                    {!proposal && hasAlreadyBookedNote ? null : (
                      <button
                        type="button"
                        role="menuitem"
                        data-bank-action="ignore"
                        onClick={() => {
                          setMenu(false);
                          run('ignore');
                        }}
                      >
                        {t('fin.bank.ignore')}
                      </button>
                    )}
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
            admin={admin}
            onClose={() => setEditing(null)}
          />
        ) : null}
        {paying ? (
          <PaysItemModal
            burrow={burrow}
            bankLine={line}
            relatedDossier={invoice}
            fmt={fmt}
            onClose={() => setPaying(false)}
          />
        ) : null}
        {answering ? (
          <BankAnswerModal burrow={burrow} bankLine={line} fmt={fmt} onClose={() => setAnswering(false)} />
        ) : null}
        {receipting ? (
          <ReceiptModal
            burrow={burrow}
            bankLine={line}
            admin={admin}
            fmt={fmt}
            onClose={() => setReceipting(false)}
          />
        ) : null}
      </td>
    </tr>
  );
}
