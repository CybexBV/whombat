/**
 * One document (`/finance/documents/<id>`; Whombat finance.md): the original on the left, and on the right its business
 * (with why, in one sentence) or the question which one, what was read with where each field came from, the checks and
 * the booking Whombat proposes. Approve and book is the one primary button, there only when the checks pass and the
 * booking balances; Not an invoice and Same as another… are plain buttons beside it, the rest under More choices. A
 * change refused because the document changed elsewhere shows the document as it is now, and says so.
 */
import { Link } from '@tanstack/react-router';
import { financeRefusal } from '@whombat/client/finance';
import {
  useApproveProposal,
  useFinanceChange,
  useFinanceChart,
  useFinanceDossier,
  useFinanceEntry,
  useFinancePages,
  useFinancePeriods,
  useFinanceProposal,
  useFinanceProposals,
} from '@whombat/client/finance/react';
import { useTheAgent } from '@whombat/client/react';
import type {
  DossierKind,
  FinanceAccount,
  FinanceAdministration,
  FinanceDossier,
  FinanceProposal,
  InvoiceFields,
  VatCode,
} from '@whombat/core';
import { api, FINANCE_SEARCH_MAX } from '@whombat/core/contracts';
import {
  CURRENCY_EXPONENTS,
  currencyExponent,
  fiscalYearOf,
  isReverseCharge,
  monthOf,
} from '@whombat/core/finance';
import { Building2, Check, ChevronLeft, Copy, Ellipsis, Search } from 'lucide-react';
import { type FormEvent, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { EditDraft } from './EditDraft';
import { type FinanceFormat, useFinanceFormat } from './format';
import {
  bookingTotals,
  checkLines,
  chooseVatLines,
  decimalText,
  dossierChip,
  fieldRows,
  fieldsInCurrency,
  fxRateOf,
  rateFor,
  retypedAmount,
  sourceMark,
  typedAmount,
  VAT_CHOICES,
} from './model';
import { Original, shownDocument } from './Original';
import {
  ChoiceList,
  ChoiceOption,
  Dot,
  EmptyCard,
  FinanceModal,
  fin,
  Notice,
  Refusal,
  SourceMarker,
  StatusChip,
} from './parts';
import { useSettled } from './settled';

const f = api.finance;

export function DossierScreen({
  burrow,
  dossierId,
  admins,
}: {
  burrow: string;
  dossierId: string;
  admins: FinanceAdministration[];
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const { words } = useTheAgent(burrow);
  const query = useFinanceDossier({ params: { burrow, dossierId } });
  const dossier = query.data?.dossier;
  const proposalQuery = useFinanceProposal(
    dossier?.proposalId ? { params: { burrow, proposalId: dossier.proposalId } } : null,
  );
  const proposal = proposalQuery.data?.proposal ?? null;
  const [field, setField] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [sameAs, setSameAs] = useState(false);
  const [rejecting, setRejecting] = useState(false);
  const [more, setMore] = useState(false);
  const act = useFinanceChange(burrow, f.dossiersAct);
  const route = useFinanceChange(burrow, f.dossiersRoute);
  const approve = useApproveProposal(burrow);
  const error = act.error ?? route.error ?? approve.error;
  const stale = financeRefusal(error)?.code === 'stale';

  if (query.error && !dossier)
    return (
      <div className={fin.body}>
        <BackLink />
        <EmptyCard
          title={t(financeRefusal(query.error)?.status === 404 ? 'fin.err.not_found' : 'fin.loadFailed')}
        />
      </div>
    );
  if (!dossier) return <div className={fin.body} aria-busy="true" />;

  const reason = dossier.questions.find((q) => q.status === 'open')?.reason ?? null;
  const chip = dossierChip(dossier, reason);
  const rows = fieldRows(dossier);
  const checks = checkLines(dossier, (c) => fmt.money(c, dossier.fields.currency));
  const checksOk = checks.every((c) => c.ok);
  const totals = proposal ? bookingTotals(proposal.lines) : null;
  const canApprove =
    !!proposal &&
    proposal.status === 'draft' &&
    proposal.problems.length === 0 &&
    checksOk &&
    !!totals?.balanced;
  const doc = shownDocument(dossier.documents);
  const selected = field ? (dossier.evidence[field] ?? null) : null;
  const title = [dossier.fields.supplier.name ?? t('fin.docs.unnamed'), dossier.fields.invoiceNumber]
    .filter(Boolean)
    .join(' · ');
  const doAct = (body: Parameters<typeof act.mutate>[0]['body']) =>
    act.mutate({ params: { dossierId }, body });

  return (
    <div data-finance-dossier={dossier.id} data-status={dossier.status}>
      <div className={fin.body}>
        <div>
          <BackLink />
          <div className={fin.top}>
            <h2 className={cx(fin.title, fin.titleSmall)}>{title}</h2>
            <StatusChip tone={chip.tone}>{t(chip.key)}</StatusChip>
            <div className={fin.acts}>
              {canApprove && proposal ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.primary, fin.growNarrow)}
                  disabled={approve.isPending}
                  data-approve=""
                  onClick={() => approve.mutate({ id: proposal.id, version: proposal.version })}
                >
                  <Icon icon={Check} size={16} />
                  {approve.isPending ? t('fin.dos.approving') : t('fin.dos.approve')}
                </button>
              ) : null}
              {dossier.setAside ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.primary, fin.growNarrow)}
                  disabled={act.isPending}
                  data-keep-invoice=""
                  onClick={() => doAct({ action: 'reopen', expectedVersion: dossier.version })}
                >
                  <Icon icon={Check} size={16} />
                  {t('fin.dos.isInvoice')}
                </button>
              ) : null}
              {dossier.status !== 'not_invoice' && dossier.status !== 'booked' ? (
                <button
                  type="button"
                  className={cx(fin.btn, fin.wideOnly)}
                  disabled={act.isPending}
                  onClick={() => doAct({ action: 'not_invoice', expectedVersion: dossier.version })}
                >
                  {t('fin.dos.notInvoice')}
                </button>
              ) : null}
              {dossier.status !== 'booked' ? (
                <button type="button" className={cx(fin.btn, fin.wideOnly)} onClick={() => setSameAs(true)}>
                  <Icon icon={Copy} size={16} />
                  {t('fin.dos.sameAs')}
                </button>
              ) : null}
              <MoreChoices
                open={more}
                onOpenChange={setMore}
                dossier={dossier}
                proposal={proposal}
                onAct={doAct}
                onReject={() => setRejecting(true)}
                onSameAs={() => setSameAs(true)}
              />
            </div>
          </div>
          <p className={fin.sub}>{subLine(dossier, fmt)}</p>
        </div>
        {stale ? (
          <Notice warn>
            <span data-stale="">{t('fin.err.stale')}</span>
          </Notice>
        ) : (
          <Refusal error={error} problems />
        )}
        {dossier.setAside ? (
          <Notice>
            <span data-set-aside="">{t('fin.dos.asideNotice')}</span>
          </Notice>
        ) : null}
        {dossier.problem ? (
          <Notice warn>
            <span data-dossier-problem={dossier.problem}>
              {t(`fin.dos.problem.${dossier.problem}`)} {t('fin.dos.problemNext', { assistant: words.name })}
            </span>
          </Notice>
        ) : null}
      </div>
      <div className={fin.dossier}>
        {doc ? (
          <Original burrow={burrow} document={doc} evidence={selected} />
        ) : (
          <div className={fin.orig}>
            <div className={fin.sheet} data-theme="light">
              <div className={fin.sheetBlank}>{t('fin.dos.noText')}</div>
            </div>
          </div>
        )}
        <div className={fin.stack}>
          <BusinessCard
            dossier={dossier}
            admins={admins}
            assistant={words.name}
            fmt={fmt}
            pending={route.isPending}
            onChoose={(administrationId) =>
              route.mutate({
                params: { dossierId },
                body: { expectedVersion: dossier.version, administrationId },
              })
            }
          />
          <section className={fin.card} data-finance-fields="">
            <div className={fin.ch}>
              <h3>{t('fin.dos.read')}</h3>
              <div className={fin.chRight}>
                <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setEditing(true)}>
                  {t('fin.edit')}
                </button>
              </div>
            </div>
            <table className={fin.fields}>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.path}
                    className={field === r.path ? fin.on : undefined}
                    tabIndex={0}
                    aria-selected={field === r.path}
                    data-field={r.path}
                    onClick={() => setField(r.path === field ? null : r.path)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setField(r.path === field ? null : r.path);
                      }
                    }}
                  >
                    <td>{t(r.label, r.rate ? { rate: r.rate } : undefined)}</td>
                    <td className={r.value.kind === 'money' || r.value.kind === 'mono' ? fin.num : undefined}>
                      {r.value.kind === 'money'
                        ? fmt.money(r.value.cents, dossier.fields.currency)
                        : r.value.kind === 'date'
                          ? fmt.day(r.value.date)
                          : r.value.text}
                    </td>
                    <td>{r.source ? <SourceMarker mark={r.source} assistant={words.name} /> : null}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section className={fin.card} data-finance-checks="">
            <div className={fin.ch}>
              <h3>{t('fin.dos.checks')}</h3>
              <div className={fin.chRight}>
                <span>
                  {t('fin.dos.checksCount', { n: checks.filter((c) => c.ok).length, m: checks.length })}
                </span>
              </div>
            </div>
            <ul className={fin.checks}>
              {checks.map((c) => (
                <li key={`${c.key}:${JSON.stringify(c.vars)}`} data-check={c.ok ? 'ok' : 'warn'}>
                  <span className={cx(fin.ck, c.ok ? fin.ckOk : fin.ckWarn)} aria-hidden="true">
                    {c.ok ? <Icon icon={Check} size={12} /> : '!'}
                  </span>
                  {t(c.key, c.vars)}
                </li>
              ))}
            </ul>
          </section>
          <Booking
            burrow={burrow}
            dossier={dossier}
            proposal={proposal}
            currency={admins.find((a) => a.id === dossier.administrationId)?.baseCurrency}
            startMonth={admins.find((a) => a.id === dossier.administrationId)?.fiscalYearStartMonth}
            fmt={fmt}
          />
        </div>
      </div>
      {editing ? <EditFields burrow={burrow} dossier={dossier} onClose={() => setEditing(false)} /> : null}
      {sameAs ? (
        <SameAs
          burrow={burrow}
          dossier={dossier}
          fmt={fmt}
          onClose={() => setSameAs(false)}
          onPick={(of) => {
            doAct({ action: 'duplicate', expectedVersion: dossier.version, of });
            setSameAs(false);
          }}
        />
      ) : null}
      {rejecting && proposal ? (
        <RejectProposal burrow={burrow} proposal={proposal} onClose={() => setRejecting(false)} />
      ) : null}
    </div>
  );
}

function BackLink() {
  const { t } = useFinanceFormat();
  return (
    <Link to={'/finance/$tab' as never} params={{ tab: 'documents' } as never} className={fin.back}>
      <Icon icon={ChevronLeft} size={16} />
      {t('fin.dos.back')}
    </Link>
  );
}

/** “Purchase invoice · e-invoice and PDF · came in by mail, 9 Apr”. */
function subLine(d: FinanceDossier, fmt: FinanceFormat): string {
  const { t } = fmt;
  const first = d.documents[0]?.document;
  const both =
    d.documents.some((x) => x.role === 'ubl' || x.document.mediaType.includes('xml')) &&
    d.documents.some((x) => x.document.mediaType === 'application/pdf');
  const came = first
    ? first.source === 'mail'
      ? t('fin.dos.byMail', { date: fmt.dayShort(first.receivedAt) })
      : first.source === 'import'
        ? t('fin.dos.byImport', { date: fmt.dayShort(first.receivedAt) })
        : t('fin.dos.byYou', { date: fmt.dayShort(first.receivedAt) })
    : null;
  return [t(`fin.kind.${d.kind}`), both ? t('fin.dos.both') : null, came].filter(Boolean).join(' · ');
}

function MoreChoices({
  open,
  onOpenChange,
  dossier,
  proposal,
  onAct,
  onReject,
  onSameAs,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dossier: FinanceDossier;
  proposal: FinanceProposal | null;
  onAct: (body: {
    action: 'ready' | 'not_duplicate' | 'reopen' | 'not_invoice';
    expectedVersion: number;
  }) => void;
  onReject: () => void;
  onSameAs: () => void;
}) {
  const { t } = useFinanceFormat();
  // `narrow`: on a phone the plain buttons beside Approve move in here, as the mock has them.
  const choices: { key: string; label: string; run: () => void; narrow?: boolean }[] = [];
  const v = dossier.version;
  if (dossier.status !== 'not_invoice' && dossier.status !== 'booked')
    choices.push({
      key: 'not_invoice',
      label: t('fin.dos.notInvoice'),
      run: () => onAct({ action: 'not_invoice', expectedVersion: v }),
      narrow: true,
    });
  if (dossier.status !== 'booked')
    choices.push({ key: 'same_as', label: t('fin.dos.sameAs'), run: onSameAs, narrow: true });
  if (dossier.status === 'needs_review')
    choices.push({
      key: 'ready',
      label: t('fin.dos.ready'),
      run: () => onAct({ action: 'ready', expectedVersion: v }),
    });
  if (dossier.status === 'duplicate' || dossier.duplicateOf)
    choices.push({
      key: 'not_duplicate',
      label: t('fin.dos.notDuplicate'),
      run: () => onAct({ action: 'not_duplicate', expectedVersion: v }),
    });
  // What Whombat put aside is kept with “It’s an invoice” beside the title, not reopened from here.
  if (
    !dossier.setAside &&
    (dossier.status === 'not_invoice' || dossier.status === 'duplicate' || dossier.status === 'error')
  )
    choices.push({
      key: 'reopen',
      label: t('fin.dos.reopen'),
      run: () => onAct({ action: 'reopen', expectedVersion: v }),
    });
  if (proposal?.status === 'draft')
    choices.push({ key: 'reject', label: t('fin.dos.reject'), run: onReject });
  if (choices.length === 0) return null;
  return (
    <span className={cx(fin.menuWrap, fin.endNarrow, choices.every((c) => c.narrow) && fin.narrowOnly)}>
      <button
        type="button"
        className={fin.btn}
        aria-label={t('fin.dos.moreChoices')}
        aria-expanded={open}
        aria-haspopup="menu"
        onClick={() => onOpenChange(!open)}
      >
        <Icon icon={Ellipsis} size={18} />
      </button>
      {open ? (
        <span className={fin.menu} role="menu">
          {choices.map((c) => (
            <button
              key={c.key}
              type="button"
              role="menuitem"
              className={c.narrow ? fin.narrowOnly : undefined}
              data-choice={c.key}
              onClick={() => {
                onOpenChange(false);
                c.run();
              }}
            >
              {c.label}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}

/** The business and why, or the question which one with the businesses as choices. */
function BusinessCard({
  dossier,
  admins,
  assistant,
  fmt,
  pending,
  onChoose,
}: {
  dossier: FinanceDossier;
  admins: FinanceAdministration[];
  assistant: string;
  fmt: FinanceFormat;
  pending: boolean;
  onChoose: (administrationId: string) => void;
}) {
  const { t } = fmt;
  const [choosing, setChoosing] = useState(false);
  const [choice, setChoice] = useState<string | null>(null);
  const admin = admins.find((a) => a.id === dossier.administrationId) ?? null;
  const routing = dossier.routing;
  // A dossier in a business can still ask, when what was filled in later points to another one.
  if (admin && !choosing && routing?.decision !== 'ask') {
    const rule = routing?.rule ?? null;
    const value = routing?.evidence[0]?.value ?? '';
    const evidence = routing?.evidence[0]?.field ? dossier.evidence[routing.evidence[0].field] : undefined;
    return (
      <section className={fin.card} data-finance-business={admin.id}>
        <div className={fin.ch}>
          <h3>{t('fin.dos.business')}</h3>
          <div className={fin.chRight}>
            {dossier.status !== 'booked' ? (
              <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setChoosing(true)}>
                {t('fin.dos.chooseAnother')}
              </button>
            ) : null}
          </div>
        </div>
        <div className={cx(fin.row, fin.first)}>
          <span className={fin.ic}>
            <Icon icon={Building2} size={17} />
          </span>
          <div className={fin.tx}>
            <b>{admin.legalName}</b>
            {admin.registrationId ? <small>{t('fin.kvk', { number: admin.registrationId })}</small> : null}
          </div>
        </div>
        {rule ? (
          <div className={fin.why}>
            {t(`fin.dos.why.${rule}`, { value, business: admin.name, assistant })}
            {evidence ? <SourceMarker mark={sourceMark(evidence) ?? 'ubl'} assistant={assistant} /> : null}
          </div>
        ) : null}
      </section>
    );
  }
  const candidates =
    routing?.candidates.length && !choosing
      ? admins.filter((a) => routing.candidates.includes(a.id))
      : admins.filter((a) => a.id !== dossier.administrationId);
  const ask = routing?.reason ?? 'no_evidence';
  return (
    <section className={cx(fin.card, fin.qcard)} data-finance-ask="">
      <div className={fin.ch}>
        <h3>{t('fin.dos.ask')}</h3>
      </div>
      {!choosing ? (
        <p className={cx(fin.txt, fin.pad)}>
          {t(`fin.dos.ask.${ask}`, { name: dossier.fields.buyer.name ?? '' })}
        </p>
      ) : null}
      <ChoiceList label={t('fin.dos.business')}>
        {candidates.map((a) => (
          <ChoiceOption
            key={a.id}
            name={`business-${dossier.id}`}
            checked={choice === a.id}
            onChoose={() => setChoice(a.id)}
          >
            {a.legalName}
            {a.registrationId ? <small>{t('fin.kvk', { number: a.registrationId })}</small> : null}
          </ChoiceOption>
        ))}
      </ChoiceList>
      <div className={fin.actionbar}>
        <button
          type="button"
          className={cx(fin.btn, fin.primary)}
          disabled={!choice || pending}
          data-choose=""
          onClick={() => {
            if (!choice) return;
            onChoose(choice);
            setChoosing(false);
          }}
        >
          {t('fin.choose')}
        </button>
        {choosing ? (
          <button type="button" className={fin.btn} onClick={() => setChoosing(false)}>
            {t('fin.cancel')}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/** The booking Whombat proposes, as a table of lines, with its day, whether the month is open and whether it balances. */
function Booking({
  burrow,
  dossier,
  proposal,
  currency,
  startMonth,
  fmt,
}: {
  burrow: string;
  dossier: FinanceDossier;
  proposal: FinanceProposal | null;
  /** The business's own currency, which the booking's amounts are in. */
  currency: string | undefined;
  /** The month its fiscal year starts in, which the months are read by. */
  startMonth: number | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const [changing, setChanging] = useState(false);
  // The draft as it was when Choose VAT opened, and its line there: a newer draft makes the save stale.
  const [vatLine, setVatLine] = useState<{ proposal: FinanceProposal; index: number } | null>(null);
  const adminId = dossier.administrationId;
  const accounts = useFinanceChart(burrow, proposal ? adminId : null);
  const periods = useFinancePeriods(
    adminId && proposal
      ? {
          params: { burrow, administrationId: adminId },
          query: { year: fiscalYearOf(proposal.entryDate, startMonth ?? 1) },
        }
      : null,
  );
  const entry = useFinanceEntry(proposal?.entryId ? { params: { burrow, entryId: proposal.entryId } } : null);
  // Without a draft, the last one the owner turned down says why.
  const rejected = useFinanceProposals(
    proposal ? null : { params: { burrow }, query: { dossierId: dossier.id, status: 'rejected', limit: 1 } },
  );
  const lastRejected = rejected.data?.proposals[0] ?? null;
  // Saying the fields are right again hands a ready dossier to booking, which drafts it anew: after the owner rejected
  // its draft, or reversed its entry.
  const propose = useFinanceChange(burrow, f.dossiersAct);
  const canPropose = dossier.status === 'ready' && !!adminId && (!proposal || proposal.status === 'posted');
  // An invoice in another currency than the books' is booked at a rate only the owner gives.
  const invoiceCurrency = dossier.fields.currency;
  const foreign = !!invoiceCurrency && !!currency && invoiceCurrency !== currency;
  const [fxText, setFxText] = useState('');
  const fxRate = fxRateOf(fxText);
  const proposeButton = canPropose ? (
    <button
      type="button"
      className={cx(fin.btn, fin.small)}
      data-propose=""
      disabled={propose.isPending || (foreign && !fxRate)}
      onClick={() =>
        propose.mutate({
          params: { dossierId: dossier.id },
          body: {
            action: 'ready',
            expectedVersion: dossier.version,
            ...(foreign && fxRate ? { fxRate } : {}),
          },
        })
      }
    >
      {t('fin.dos.propose')}
    </button>
  ) : null;
  const rateField =
    canPropose && foreign ? (
      <div className={fin.form} data-fx-rate="">
        <p className={cx(fin.txt, fin.full)}>
          {t('fin.dos.fxNeeded', { currency: invoiceCurrency, base: currency })}
        </p>
        <div className={fin.fld}>
          <label htmlFor={`fin-fx-${dossier.id}`}>
            {t('fin.dos.fxRate', { currency: invoiceCurrency, base: currency })}
          </label>
          <input
            id={`fin-fx-${dossier.id}`}
            className={cx(fin.inp, fin.inpMono)}
            inputMode="decimal"
            value={fxText}
            onChange={(e) => setFxText(e.target.value)}
          />
        </div>
      </div>
    ) : null;
  if (!proposal) {
    return (
      <section className={fin.card} data-finance-booking="none">
        <div className={fin.ch}>
          <h3>{t('fin.dos.booking')}</h3>
          {proposeButton ? <div className={fin.chRight}>{proposeButton}</div> : null}
        </div>
        {lastRejected ? (
          <p className={cx(fin.txt, fin.pad)} data-rejected={lastRejected.id}>
            {lastRejected.rejectReason
              ? t('fin.dos.rejectedWhy', { reason: lastRejected.rejectReason })
              : t('fin.dos.rejected')}
          </p>
        ) : null}
        {rateField}
        {canPropose ? (
          lastRejected || foreign ? null : (
            <p className={cx(fin.txt, fin.pad, fin.muted)}>{t('fin.dos.noDraft')}</p>
          )
        ) : (
          <p className={cx(fin.txt, fin.pad, fin.muted)}>
            {adminId ? t('fin.dos.noProposal') : t('fin.dos.noBooking')}
          </p>
        )}
        <Refusal error={propose.error} />
      </section>
    );
  }
  const names = new Map((accounts.data?.accounts ?? []).map((a) => [a.code, a.name]));
  const month = monthOf(proposal.entryDate);
  const period = periods.data?.periods.find((p) => p.period === month);
  const totals = bookingTotals(proposal.lines);
  return (
    <section className={fin.card} data-finance-booking={proposal.status}>
      <div className={fin.ch}>
        <h3>{t('fin.dos.booking')}</h3>
        <div className={fin.chRight}>
          <span>
            {t(period?.status === 'closed' ? 'fin.dos.bookingClosed' : 'fin.dos.bookingOpen', {
              date: fmt.day(proposal.entryDate),
              month: fmt.monthOnly(month),
            })}
          </span>
          {proposal.status === 'draft' ? (
            <button type="button" className={cx(fin.btn, fin.small)} onClick={() => setChanging(true)}>
              {t('fin.change')}
            </button>
          ) : null}
          {proposeButton}
        </div>
      </div>
      <div className={fin.tableWrap}>
        <table className={fin.tbl}>
          <thead>
            <tr>
              <th>{t('fin.col.account')}</th>
              <th>{t('fin.col.description')}</th>
              <th className={fin.num}>{t('fin.col.debit')}</th>
              <th className={fin.num}>{t('fin.col.credit')}</th>
              <th>{t('fin.col.vat')}</th>
            </tr>
          </thead>
          <tbody>
            {proposal.lines.map((l, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a booking's lines have no id; their order is theirs and they are only shown
              <tr key={`${l.accountCode}:${i}`}>
                <td className={fin.nm}>
                  <b>{names.get(l.accountCode) ?? l.accountCode}</b>
                  <small className={fin.mono}>{l.accountCode}</small>
                </td>
                <td>{l.description}</td>
                <td className={fin.num}>{l.debit ? fmt.money(l.debit, currency) : ''}</td>
                <td className={fin.num}>{l.credit ? fmt.money(l.credit, currency) : ''}</td>
                <td className={fin.date}>
                  {l.vatCode === 'review' && proposal.status === 'draft' ? (
                    <button
                      type="button"
                      className={cx(fin.btn, fin.small)}
                      data-choose-vat={i}
                      onClick={() => setVatLine({ proposal, index: i })}
                    >
                      {t('fin.dos.chooseVat')}
                    </button>
                  ) : l.vatCode ? (
                    t(`fin.vat.${l.vatCode}`, { rate: l.vatRate ?? '' })
                  ) : (
                    t('fin.none')
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={2}>
                <span className={fin.stateLine}>
                  <Dot tone={totals.balanced ? 'ok' : 'warn'} />
                  {t(totals.balanced ? 'fin.balanced' : 'fin.unbalanced')}
                </span>
              </td>
              <td className={fin.num}>{fmt.money(totals.debit, currency)}</td>
              <td className={fin.num}>{fmt.money(totals.credit, currency)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
      {proposal.problems.length ? (
        <ul className={fin.problems} data-problems="">
          {proposal.problems.map((p) => (
            <li key={p}>{t(`fin.problem.${p}`)}</li>
          ))}
        </ul>
      ) : null}
      {proposal.status === 'posted' && entry.data ? (
        <p className={cx(fin.txt, fin.pad, fin.muted)}>
          {t('fin.dos.booked', { n: entry.data.entry.number })}
        </p>
      ) : null}
      {rateField}
      {proposeButton ? <Refusal error={propose.error} /> : null}
      {changing ? (
        <EditDraft
          burrow={burrow}
          proposal={proposal}
          currency={currency}
          onClose={() => setChanging(false)}
        />
      ) : null}
      {vatLine !== null ? (
        <ChooseVat
          burrow={burrow}
          proposal={vatLine.proposal}
          index={vatLine.index}
          accounts={accounts.data?.accounts ?? []}
          onClose={() => setVatLine(null)}
        />
      ) : null}
    </section>
  );
}

/**
 * The VAT of a draft's line Whombat couldn't decide on, chosen by the owner and saved on the draft. Under reverse
 * charge on a purchase the VAT the owner charges themselves comes in beside the line; when the invoice shows no rate
 * above 0%, the owner says which (the general rate first).
 */
function ChooseVat({
  burrow,
  proposal,
  index,
  accounts,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  index: number;
  accounts: readonly FinanceAccount[];
  onClose: () => void;
}) {
  const { t } = useFinanceFormat();
  const update = useFinanceChange(burrow, f.proposalsUpdate);
  const [code, setCode] = useState<VatCode | null>(null);
  const [ownRate, setOwnRate] = useState('21');
  const rate = proposal.lines[index]?.vatRate ?? null;
  const asked =
    code && isReverseCharge(code) ? chooseVatLines(proposal.lines, index, code, accounts, null) : null;
  const needsRate = !!asked && !asked.ok && asked.missing.includes('rate');
  const chosen = code ? chooseVatLines(proposal.lines, index, code, accounts, ownRate) : null;
  const noAccount = !!chosen && !chosen.ok && chosen.missing.some((m) => m.startsWith('role:'));
  const unchanged = !!chosen && !chosen.ok && chosen.missing.includes('unchanged');
  return (
    <FinanceModal onClose={onClose} title={t('fin.q.unknown_vat')} width="lg">
      <form
        className={cx(fin.modalBody, fin.vatGrid)}
        onSubmit={(e) => {
          e.preventDefault();
          if (!chosen?.ok) return;
          update.mutate(
            {
              params: { proposalId: proposal.id },
              body: { expectedVersion: proposal.version, lines: chosen.lines },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <ChoiceList label={t('fin.q.unknown_vat')} flush>
          {VAT_CHOICES.map((c) => (
            <ChoiceOption
              key={c}
              name={`vat-${proposal.id}-${index}`}
              checked={code === c}
              onChoose={() => setCode(c)}
            >
              {t(`fin.vat.${c}`, { rate: rateFor(c, rate) ?? '' })}
            </ChoiceOption>
          ))}
        </ChoiceList>
        {needsRate ? <p className={cx(fin.txt, fin.small13)}>{t('fin.dos.reverseRate')}</p> : null}
        {needsRate ? (
          <ChoiceList label={t('fin.dos.reverseRate')} flush>
            {(['21', '9'] as const).map((r) => (
              <ChoiceOption
                key={r}
                name={`vat-rate-${proposal.id}-${index}`}
                checked={ownRate === r}
                onChoose={() => setOwnRate(r)}
              >
                {t(r === '21' ? 'fin.vat.nl_high' : 'fin.vat.nl_low', { rate: r })}
              </ChoiceOption>
            ))}
          </ChoiceList>
        ) : null}
        {noAccount ? <p className={fin.formError}>{t('fin.dos.reverseNoAccount')}</p> : null}
        {unchanged ? (
          <p className={fin.formError} data-vat-unchanged="">
            {t('fin.dos.vatUnchanged')}
          </p>
        ) : null}
        <Refusal error={update.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="submit"
            className={cx(fin.btn, fin.primary)}
            disabled={!chosen?.ok || update.isPending}
          >
            {update.isPending ? t('fin.saving') : t('fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}

function RejectProposal({
  burrow,
  proposal: given,
  onClose,
}: {
  burrow: string;
  proposal: FinanceProposal;
  onClose: () => void;
}) {
  const { t } = useFinanceFormat();
  // The draft as the form opened it: a newer one read meanwhile makes the rejection stale, never rejects it unseen.
  const [proposal] = useState(given);
  const reject = useFinanceChange(burrow, f.proposalsReject);
  const [reason, setReason] = useState('');
  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.rejectTitle')}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          reject.mutate(
            {
              params: { proposalId: proposal.id },
              body: {
                expectedVersion: proposal.version,
                ...(reason.trim() ? { reason: reason.trim() } : {}),
              },
            },
            { onSuccess: onClose },
          );
        }}
      >
        <div className={fin.fld}>
          <label htmlFor="fin-reject-why">{t('fin.dos.rejectReason')}</label>
          <textarea
            id="fin-reject-why"
            className={fin.inp}
            value={reason}
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Refusal error={reject.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={reject.isPending}>
            {t('fin.dos.reject')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}

/** Documents the same-as picker reads at a time. */
const SAME_AS_PAGE = 50;

/**
 * Pick the document this one is the same as, among the business's others (any business's while it waits in staging),
 * searched on the box by supplier, number or amount and read a page at a time, so an older one is found too.
 */
function SameAs({
  burrow,
  dossier,
  fmt,
  onClose,
  onPick,
}: {
  burrow: string;
  dossier: FinanceDossier;
  fmt: FinanceFormat;
  onClose: () => void;
  onPick: (of: string) => void;
}) {
  const { t } = fmt;
  const [choice, setChoice] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const asked = useSettled(typed.slice(0, FINANCE_SEARCH_MAX).trim());
  const list = useFinancePages(
    f.dossiersList,
    {
      params: { burrow },
      query: {
        ...(dossier.administrationId ? { administrationId: dossier.administrationId } : {}),
        ...(asked ? { q: asked } : {}),
        limit: SAME_AS_PAGE,
      },
    },
    (page) => page.nextCursor,
    { keepPrevious: true },
  );
  const others = list.pages
    .flatMap((p) => p.dossiers)
    .filter((d) => d.id !== dossier.id && d.status !== 'duplicate');
  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.sameAsTitle')}>
      <div className={fin.modalBody}>
        <label className={fin.searchbox}>
          <Icon icon={Search} size={16} />
          <input
            type="search"
            placeholder={t('fin.docs.search')}
            aria-label={t('fin.docs.search')}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
        {list.error && !list.loaded ? (
          <p className={fin.txt}>{t('fin.loadFailed')}</p>
        ) : list.loaded && others.length === 0 && !list.hasMore ? (
          <p className={fin.txt}>{asked ? t('fin.docs.noMatch', { q: asked }) : t('fin.dos.sameAsNone')}</p>
        ) : null}
        <ChoiceList label={t('fin.dos.sameAsTitle')} flush>
          {others.map((d) => (
            <ChoiceOption
              key={d.id}
              name={`same-${dossier.id}`}
              checked={choice === d.id}
              onChoose={() => setChoice(d.id)}
            >
              {d.counterpartyName ?? t('fin.docs.unnamed')}
              <small>
                {[
                  d.invoiceNumber,
                  d.issueDate ? fmt.day(d.issueDate) : null,
                  d.totalGross !== null ? fmt.money(d.totalGross, d.currency) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
            </ChoiceOption>
          ))}
        </ChoiceList>
        {list.hasMore ? (
          <div className={cx(fin.row, fin.center)}>
            <button
              type="button"
              className={fin.linkish}
              data-same-as-more=""
              disabled={list.busy}
              onClick={list.more}
            >
              {t('fin.showMore')}
            </button>
          </div>
        ) : null}
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="button"
            className={cx(fin.btn, fin.primary)}
            disabled={!choice}
            onClick={() => choice && onPick(choice)}
          >
            {t('fin.choose')}
          </button>
        </div>
      </div>
    </FinanceModal>
  );
}

/** The fields as the person corrects them; the box runs the checks again. */
function EditFields({
  burrow,
  dossier: given,
  onClose,
}: {
  burrow: string;
  dossier: FinanceDossier;
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  // The dossier as the form opened it: a newer one read meanwhile makes the save stale, never takes on fields unseen.
  const [dossier] = useState(given);
  const save = useFinanceChange(burrow, f.dossiersUpdateFields);
  const fields = dossier.fields;
  // Amounts in the invoice's own currency, with its own decimals (none in yen), in the page's notation.
  const amount = (c: number | null) =>
    c === null ? '' : decimalText(c, fmt.locale, currencyExponent(fields.currency));
  const [kind, setKind] = useState<DossierKind>(dossier.kind);
  const [form, setForm] = useState({
    currency: fields.currency ?? '',
    supplier: fields.supplier.name ?? '',
    supplierVat: fields.supplier.vatId ?? '',
    buyer: fields.buyer.name ?? '',
    number: fields.invoiceNumber ?? '',
    date: fields.issueDate ?? '',
    due: fields.dueDate ?? '',
    net: amount(fields.totalNet),
    vat: amount(fields.totalVat),
    total: amount(fields.totalGross),
    iban: fields.supplier.iban ?? '',
    reference: fields.paymentReference ?? '',
  });
  const [bad, setBad] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((s) => ({ ...s, [key]: e.target.value }));
  // Another currency keeps the amounts typed: a guess read in euros' two decimals becomes the same amount in yen.
  const setCurrency = (currency: string) =>
    setForm((s) => {
      const from = currencyExponent(s.currency || null);
      const to = currencyExponent(currency || null);
      const retype = (text: string) => retypedAmount(text, fmt.locale, from, to);
      return { ...s, currency, net: retype(s.net), vat: retype(s.vat), total: retype(s.total) };
    });
  // The currency as read first (none, or one Whombat's table doesn't know), then the ones it knows.
  const currencies = [...new Set([fields.currency ?? '', 'EUR', ...Object.keys(CURRENCY_EXPONENTS).sort()])];

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const exponent = currencyExponent(form.currency || null);
    const money = (text: string) => (text.trim() ? typedAmount(text, fmt.locale, exponent) : null);
    const net = money(form.net);
    const vat = money(form.vat);
    const total = money(form.total);
    const inCurrency = fieldsInCurrency(fields, form.currency || null);
    if (
      (form.net.trim() && net === null) ||
      (form.vat.trim() && vat === null) ||
      (form.total.trim() && total === null) ||
      !inCurrency
    ) {
      setBad(true);
      return;
    }
    setBad(false);
    const next: InvoiceFields = {
      ...inCurrency,
      invoiceNumber: form.number.trim() || null,
      issueDate: form.date || null,
      dueDate: form.due || null,
      supplier: {
        ...fields.supplier,
        name: form.supplier.trim() || null,
        vatId: form.supplierVat.replace(/\s+/g, '').toUpperCase() || null,
        iban: form.iban.replace(/\s+/g, '').toUpperCase() || null,
      },
      buyer: { ...fields.buyer, name: form.buyer.trim() || null },
      totalNet: net,
      totalVat: vat,
      totalGross: total,
      paymentReference: form.reference.trim() || null,
    };
    save.mutate(
      { params: { dossierId: dossier.id }, body: { expectedVersion: dossier.version, fields: next, kind } },
      { onSuccess: onClose },
    );
  };

  const input = (id: keyof typeof form, label: string, opts: { type?: string; mono?: boolean } = {}) => (
    <div className={fin.fld}>
      <label htmlFor={`fin-edit-${id}`}>{label}</label>
      <input
        id={`fin-edit-${id}`}
        className={cx(fin.inp, opts.mono && fin.inpMono)}
        type={opts.type ?? 'text'}
        value={form[id]}
        onChange={set(id)}
      />
    </div>
  );

  return (
    <FinanceModal onClose={onClose} title={t('fin.dos.editTitle')} width="lg">
      <form onSubmit={submit}>
        <div className={cx(fin.form, fin.flush)}>
          <div className={cx(fin.fld, fin.full)}>
            <label htmlFor="fin-edit-kind">{t('fin.dos.kindLabel')}</label>
            <select
              id="fin-edit-kind"
              className={fin.inp}
              value={kind}
              onChange={(e) => setKind(e.target.value as DossierKind)}
            >
              {(
                [
                  'purchase_invoice',
                  'sales_invoice',
                  'purchase_credit_note',
                  'sales_credit_note',
                  'receipt',
                  'other',
                ] as const
              ).map((k) => (
                <option key={k} value={k}>
                  {t(`fin.kind.${k}`)}
                </option>
              ))}
            </select>
          </div>
          {input('supplier', t('fin.f.supplier'))}
          {input('supplierVat', t('fin.f.supplierVat'), { mono: true })}
          {input('buyer', t('fin.f.buyer'))}
          {input('number', t('fin.f.number'), { mono: true })}
          {input('date', t('fin.f.date'), { type: 'date' })}
          {input('due', t('fin.f.due'), { type: 'date' })}
          <div className={fin.fld}>
            <label htmlFor="fin-edit-currency">{t('fin.f.currency')}</label>
            <select
              id="fin-edit-currency"
              className={cx(fin.inp, fin.inpMono)}
              value={form.currency}
              onChange={(e) => setCurrency(e.target.value)}
            >
              {currencies.map((code) => (
                <option key={code} value={code}>
                  {code || '—'}
                </option>
              ))}
            </select>
          </div>
          {input('net', t('fin.f.net'), { mono: true })}
          {input('vat', t('fin.f.vat'), { mono: true })}
          {input('total', t('fin.f.total'), { mono: true })}
          {input('iban', t('fin.f.iban'), { mono: true })}
          {input('reference', t('fin.f.reference'), { mono: true })}
        </div>
        {bad ? <p className={fin.formError}>{t('fin.err.invalid')}</p> : null}
        <Refusal error={save.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={save.isPending}>
            {save.isPending ? t('fin.saving') : t('fin.save')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
