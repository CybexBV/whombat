/**
 * Finance → Journal (Whombat finance.md): one business's entries, newest number first, each with its accounts, debit
 * and credit; a reversal and the entry it undoes point at each other (“Reverses 141”, “Reversed by 144”), and a posted
 * entry is never changed: Reverse books a new entry that undoes it, and the reversal says why. “Where it came from” opens
 * an entry's trail: its draft and who made it, the approval, its document, bank line, files and import. Draft bookings
 * wait above, to change, approve (one key per attempt) or reject; New entry makes a draft of the person's own. Amounts
 * are in the business's own currency.
 */
import type { FinanceChart } from '@whombat/client/finance';
import {
  useApproveProposal,
  useFinanceChange,
  useFinanceChart,
  useFinanceDocument,
  useFinanceEntries,
  useFinanceEntry,
  useFinanceOriginal,
  useFinanceProposals,
  useReverseEntry,
} from '@whombat/client/finance/react';
import { useTheAgent } from '@whombat/client/react';
import type {
  FinanceAccount,
  FinanceAdministration,
  FinanceEntry,
  FinanceProposal,
  VatCode,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { addMonths, currencyExponent, monthOf, periodRange } from '@whombat/core/finance';
import { Plus, Undo2, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { saveBlob } from '../../lib/saveBlob';
import { EditDraft } from './EditDraft';
import { type FinanceFormat, useFinanceFormat } from './format';
import { bookingTotals, rateFor, typedAmount, VAT_CHOICES } from './model';
import {
  BusinessSelect,
  ChartCut,
  DossierLink,
  Dot,
  EmptyCard,
  FinanceModal,
  fin,
  PlainSelect,
  Refusal,
  TabLink,
  today,
} from './parts';
import { type FinanceSearch, STAGING } from './search';

export function JournalTab({
  burrow,
  admins,
  search,
  onSearch,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const admin = admins.find((a) => a.id === search.admin && search.admin !== STAGING) ?? admins[0] ?? null;
  const month = search.period && /^\d{4}-\d{2}$/.test(search.period) ? search.period : undefined;
  const range = month ? periodRange(month) : null;
  const entries = useFinanceEntries(
    admin
      ? {
          params: { burrow },
          query: {
            administrationId: admin.id,
            limit: 200,
            ...(range ? { from: range.from, to: range.to } : {}),
          },
        }
      : null,
  );
  const drafts = useFinanceProposals(
    admin ? { params: { burrow }, query: { administrationId: admin.id, status: 'draft', limit: 200 } } : null,
  );
  const accounts = useFinanceChart(burrow, admin?.id);
  const agent = useTheAgent(burrow);
  const [reversing, setReversing] = useState<FinanceEntry | null>(null);
  const [creating, setCreating] = useState(false);
  const list = entries.data?.entries ?? [];
  const numberOf = new Map(list.map((e) => [e.id, e.number]));
  const draftList = drafts.data?.proposals ?? [];
  const thisMonth = monthOf(today());
  const months = Array.from({ length: 12 }, (_, i) => addMonths(thisMonth, -i));

  if (!admin) return <div className={fin.body} />;

  return (
    <div className={fin.body} data-finance-journal={admin.id}>
      <div className={fin.filters}>
        <BusinessSelect
          admins={admins}
          value={admin.id}
          label={t('fin.businessFilter')}
          onChange={(next) => onSearch({ ...search, admin: next })}
        />
        <PlainSelect
          label={t('fin.rep.period')}
          value={month ?? ''}
          onChange={(next) => onSearch({ ...search, period: next || undefined })}
          options={[
            { value: '', label: t('fin.jr.allMonths') },
            ...months.map((m) => ({ value: m, label: fmt.month(m) })),
          ]}
        />
        <span className={cx(fin.muted, fin.small13)}>
          {[
            fmt.tp('fin.jr.entries', list.length),
            draftList.length ? fmt.tp('fin.jr.draftsWait', draftList.length) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        <button type="button" className={cx(fin.btn, fin.small, fin.push)} onClick={() => setCreating(true)}>
          <Icon icon={Plus} size={16} />
          {t('fin.jr.new')}
        </button>
      </div>
      {draftList.length ? (
        <Drafts
          burrow={burrow}
          drafts={draftList}
          accounts={accounts.data?.accounts ?? []}
          currency={admin.baseCurrency}
          assistant={agent.words.name}
          fmt={fmt}
        />
      ) : null}
      {entries.error && !entries.data ? (
        <EmptyCard title={t('fin.loadFailed')} />
      ) : entries.data && list.length === 0 ? (
        <EmptyCard title={t('fin.jr.emptyTitle')} line={t('fin.jr.emptyLine')} />
      ) : (
        <section className={fin.card}>
          <div className={fin.tableWrap}>
            <table className={fin.tbl}>
              <thead>
                <tr>
                  <th>{t('fin.jr.col.no')}</th>
                  <th>{t('fin.jr.col.date')}</th>
                  <th>{t('fin.jr.col.what')}</th>
                  <th className={fin.num}>{t('fin.col.debit')}</th>
                  <th className={fin.num}>{t('fin.col.credit')}</th>
                </tr>
              </thead>
              <tbody>
                {list.map((e) => (
                  <EntryRows
                    key={e.id}
                    burrow={burrow}
                    assistant={agent.words.name}
                    entry={e}
                    // The box names the other entry's number, which may be in a month this list leaves out.
                    reverses={
                      e.reversesNumber ?? (e.reversesEntryId ? numberOf.get(e.reversesEntryId) : undefined)
                    }
                    reversedBy={
                      e.reversedByNumber ??
                      (e.reversedByEntryId ? numberOf.get(e.reversedByEntryId) : undefined)
                    }
                    currency={admin.baseCurrency}
                    fmt={fmt}
                    onReverse={() => setReversing(e)}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {reversing ? (
        <ReverseEntry burrow={burrow} entry={reversing} onClose={() => setReversing(null)} />
      ) : null}
      {creating ? (
        <NewEntry burrow={burrow} admin={admin} chart={accounts.data} onClose={() => setCreating(false)} />
      ) : null}
    </div>
  );
}

function EntryRows({
  burrow,
  assistant,
  entry,
  reverses,
  reversedBy,
  currency,
  fmt,
  onReverse,
}: {
  burrow: string;
  assistant: string;
  entry: FinanceEntry;
  reverses: number | undefined;
  reversedBy: number | undefined;
  currency: string;
  fmt: FinanceFormat;
  onReverse: () => void;
}) {
  const { t } = fmt;
  const [trail, setTrail] = useState(false);
  const undone = !!entry.reversedByEntryId;
  return (
    <>
      <tr className={fin.ehead} data-entry={entry.number}>
        <td className={cx(fin.code, fin.codeInk)}>{entry.number}</td>
        <td className={fin.date}>{fmt.day(entry.entryDate)}</td>
        <td className={fin.nm}>
          <b className={undone ? fin.struck : undefined}>{entry.description}</b>
          {entry.reversesEntryId ? (
            <span className={fin.linkTag}>
              <Icon icon={Undo2} size={12} />
              {t('fin.jr.reverses', { n: reverses ?? '' })}
            </span>
          ) : undone ? (
            <span className={fin.linkTag}>{t('fin.jr.reversedBy', { n: reversedBy ?? '' })}</span>
          ) : (
            <button
              type="button"
              className={cx(fin.linkish, fin.reverse)}
              onClick={onReverse}
              data-reverse=""
            >
              {t('fin.jr.reverse')}
            </button>
          )}
          <button
            type="button"
            // Open, it stays in sight to close again; shut, it shows on hover like Reverse.
            className={cx(fin.linkish, trail ? fin.trailOpen : fin.reverse)}
            aria-expanded={trail}
            data-trail-toggle=""
            onClick={() => setTrail(!trail)}
          >
            {t('fin.jr.trail')}
          </button>
          {entry.reason ? <small>{t('fin.jr.why', { reason: entry.reason })}</small> : null}
        </td>
        <td />
        <td />
      </tr>
      {entry.lines.map((l, i) => (
        <tr key={l.id} className={cx(fin.sub, i === entry.lines.length - 1 && !trail && fin.last)}>
          <td />
          <td />
          <td>
            <span className={fin.lineCode}>{l.accountCode}</span>
            {l.accountName}
          </td>
          <td className={fin.num}>{l.debit ? fmt.money(l.debit, currency) : ''}</td>
          <td className={fin.num}>{l.credit ? fmt.money(l.credit, currency) : ''}</td>
        </tr>
      ))}
      {trail ? (
        <tr className={cx(fin.sub, fin.last)} data-trail={entry.id}>
          <td />
          <td />
          <td colSpan={3}>
            <EntryTrail burrow={burrow} entryId={entry.id} assistant={assistant} fmt={fmt} />
          </td>
        </tr>
      ) : null}
    </>
  );
}

/**
 * Where an entry came from: who made its draft and when it was approved, and the way to its document and files. The
 * ledger's lines open it too, so a figure in a report leads to its evidence the same way.
 */
export function EntryTrail({
  burrow,
  entryId,
  assistant,
  fmt,
}: {
  burrow: string;
  entryId: string;
  assistant: string;
  fmt: FinanceFormat;
}) {
  const { t, tp } = fmt;
  const read = useFinanceEntry({ params: { burrow, entryId } });
  if (read.error && !read.data) return <small className={fin.warnText}>{t('fin.loadFailed')}</small>;
  const trail = read.data?.trail;
  if (!trail) return null;
  const p = trail.proposal;
  // A payroll draft is made by its import: the import's own link says so.
  const made = p && !(p.madeBy === 'import' && trail.importId) ? p.madeBy : null;
  const items: { key: string; node: ReactNode }[] = [];
  if (made || trail.approval)
    items.push({
      key: 'made',
      node: [
        made ? t(`fin.jr.madeBy.${made}`, { assistant }) : null,
        trail.approval ? t('fin.jr.trail.approved', { date: fmt.dayShort(trail.approval.at) }) : null,
      ]
        .filter(Boolean)
        .join(' · '),
    });
  if (trail.dossierId)
    items.push({
      key: 'dossier',
      node: (
        <DossierLink id={trail.dossierId} className={fin.linkish}>
          {t('fin.jr.trail.document')}
        </DossierLink>
      ),
    });
  if (trail.bankLineIds.length)
    items.push({ key: 'bank', node: tp('fin.jr.trail.bankLines', trail.bankLineIds.length) });
  if (trail.importId)
    items.push({
      key: 'import',
      node: (
        <TabLink tab="import" className={fin.linkish}>
          {t('fin.jr.madeBy.import')}
        </TabLink>
      ),
    });
  for (const id of trail.documentIds.slice(0, 5))
    items.push({ key: id, node: <TrailFile burrow={burrow} documentId={id} fmt={fmt} /> });
  return (
    <div className={fin.trail}>
      <b>{t('fin.jr.trail')}</b>
      {items.length ? (
        <ul>
          {items.map((i) => (
            <li key={i.key}>{i.node}</li>
          ))}
        </ul>
      ) : (
        <span>{t('fin.jr.trail.none')}</span>
      )}
    </div>
  );
}

/** One of an entry's files, saved as it came in. */
function TrailFile({ burrow, documentId, fmt }: { burrow: string; documentId: string; fmt: FinanceFormat }) {
  const { t } = fmt;
  const doc = useFinanceDocument({ params: { burrow, documentId } }).data?.document;
  const original = useFinanceOriginal(burrow);
  const [failed, setFailed] = useState(false);
  if (!doc) return null;
  return (
    <button
      type="button"
      className={cx(fin.linkish, failed && fin.warnText)}
      onClick={() => {
        setFailed(false);
        original(doc.id).then(
          ({ bytes, type }) => saveBlob(new Blob([bytes.slice()], { type: type || doc.mediaType }), doc.name),
          () => setFailed(true),
        );
      }}
    >
      {failed ? t('fin.dos.originalFailed') : t('fin.jr.trail.save', { name: doc.name })}
    </button>
  );
}

function Drafts({
  burrow,
  drafts,
  accounts,
  currency,
  assistant,
  fmt,
}: {
  burrow: string;
  drafts: FinanceProposal[];
  accounts: FinanceAccount[];
  currency: string;
  assistant: string;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const approve = useApproveProposal(burrow);
  const reject = useFinanceChange(burrow, api.finance.proposalsReject);
  const [editing, setEditing] = useState<FinanceProposal | null>(null);
  const names = new Map(accounts.map((a) => [a.code, a.name]));
  return (
    <section className={cx(fin.card, fin.qcard)} data-finance-drafts="">
      <div className={fin.ch}>
        <h3>{t('fin.jr.drafts')}</h3>
        <div className={fin.chRight}>
          <span>{drafts.length}</span>
        </div>
      </div>
      {drafts.map((p) => {
        const totals = bookingTotals(p.lines);
        return (
          <div key={p.id} className={fin.row} data-draft={p.id}>
            <div className={fin.tx}>
              <b>{p.description}</b>
              <small>
                {[
                  fmt.day(p.entryDate),
                  p.lines.map((l) => names.get(l.accountCode) ?? l.accountCode).join(', '),
                  t(`fin.jr.madeBy.${p.madeBy}`, { assistant }),
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </small>
              {p.problems.length ? (
                <small className={fin.warnText}>
                  {p.problems.map((x) => t(`fin.problem.${x}`)).join(' ')}
                </small>
              ) : null}
            </div>
            <div className={fin.fg}>
              <b>{fmt.money(totals.debit, currency)}</b>
              <small>
                <Dot tone={totals.balanced ? 'ok' : 'warn'} />{' '}
                {t(totals.balanced ? 'fin.balanced' : 'fin.unbalanced')}
              </small>
            </div>
            <button
              type="button"
              className={cx(fin.btn, fin.small, fin.primary)}
              disabled={p.problems.length > 0 || !totals.balanced || approve.isPending}
              onClick={() => approve.mutate({ id: p.id, version: p.version })}
            >
              {t('fin.bank.book')}
            </button>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              data-change-draft=""
              onClick={() => setEditing(p)}
            >
              {t('fin.change')}
            </button>
            <button
              type="button"
              className={cx(fin.btn, fin.small)}
              aria-label={t('fin.dos.reject')}
              disabled={reject.isPending}
              onClick={() =>
                reject.mutate({ params: { proposalId: p.id }, body: { expectedVersion: p.version } })
              }
            >
              <Icon icon={X} size={16} />
            </button>
          </div>
        );
      })}
      <div className={fin.pad}>
        <Refusal error={approve.error ?? reject.error} problems />
      </div>
      {editing ? (
        <EditDraft
          burrow={burrow}
          // The draft as the owner opened it: a change made elsewhere since is refused as stale, not overwritten.
          proposal={editing}
          currency={currency}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  );
}

function ReverseEntry({
  burrow,
  entry,
  onClose,
}: {
  burrow: string;
  entry: FinanceEntry;
  onClose: () => void;
}) {
  const { t } = useFinanceFormat();
  const reverse = useReverseEntry(burrow);
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  return (
    <FinanceModal onClose={onClose} title={t('fin.jr.reverseTitle', { n: entry.number })}>
      <form
        className={fin.modalBody}
        onSubmit={(e) => {
          e.preventDefault();
          if (!reason.trim()) return;
          reverse.mutate(
            { entryId: entry.id, entryDate: date, reason: reason.trim() },
            { onSuccess: onClose },
          );
        }}
      >
        <p className={fin.txt}>{t('fin.jr.reverseLine')}</p>
        <div className={fin.fld}>
          <label htmlFor="fin-reverse-date">{t('fin.jr.reverseDate')}</label>
          <input
            id="fin-reverse-date"
            className={fin.inp}
            type="date"
            value={date}
            required
            onChange={(e) => setDate(e.target.value)}
          />
        </div>
        <div className={fin.fld}>
          <label htmlFor="fin-reverse-why">{t('fin.jr.reverseReason')}</label>
          <textarea
            id="fin-reverse-why"
            className={fin.inp}
            value={reason}
            required
            maxLength={300}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Refusal error={reverse.error} />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button
            type="submit"
            className={cx(fin.btn, fin.primary)}
            disabled={reverse.isPending || !reason.trim()}
          >
            {t('fin.jr.reverse')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}

interface DraftLine {
  key: number;
  account: string;
  debit: string;
  credit: string;
  /** Empty: no code. A settlement marks its lines on the VAT accounts `none`, so the return leaves them out. */
  vat: VatCode | '';
}

/** A memorial entry of the person's own, made as a draft (approved like any other). */
function NewEntry({
  burrow,
  admin,
  chart,
  onClose,
}: {
  burrow: string;
  admin: FinanceAdministration;
  chart: FinanceChart | undefined;
  onClose: () => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const accounts = chart?.accounts ?? [];
  const create = useFinanceChange(burrow, api.finance.proposalsCreate);
  const [date, setDate] = useState(today());
  const [what, setWhat] = useState('');
  const first = accounts[0]?.code ?? '';
  const [lines, setLines] = useState<DraftLine[]>([
    { key: 1, account: first, debit: '', credit: '', vat: '' },
    { key: 2, account: first, debit: '', credit: '', vat: '' },
  ]);
  const [bad, setBad] = useState(false);
  // Typed with the books' own decimals (none in yen), in the page's notation.
  const exponent = currencyExponent(admin.baseCurrency);
  const cents = (s: string) => (s.trim() ? typedAmount(s, fmt.locale, exponent) : 0);
  const parsed = lines.map((l) => ({ ...l, d: cents(l.debit), c: cents(l.credit) }));
  const valid = parsed.every((l) => l.d !== null && l.c !== null && l.account);
  const totals = bookingTotals(parsed.map((l) => ({ debit: l.d ?? 0, credit: l.c ?? 0 })));
  const set = (key: number, patch: Partial<DraftLine>) =>
    setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) {
      setBad(true);
      return;
    }
    setBad(false);
    create.mutate(
      {
        body: {
          administrationId: admin.id,
          kind: 'memorial',
          entryDate: date,
          description: what.trim(),
          counterpartyId: null,
          invoiceNumber: null,
          dossierId: null,
          bankLineId: null,
          lines: parsed
            .filter((l) => (l.d ?? 0) > 0 || (l.c ?? 0) > 0)
            .map((l) => ({
              accountCode: l.account,
              debit: l.d ?? 0,
              credit: l.c ?? 0,
              description: what.trim(),
              vatCode: l.vat || null,
              vatRate: null,
              vatBase: null,
              sourceCurrency: null,
              sourceAmount: null,
              fxRate: null,
              fxSource: null,
              counterpartyId: null,
              itemRef: null,
              documentId: null,
              bankLineId: null,
            })),
        },
      },
      { onSuccess: onClose },
    );
  };

  return (
    <FinanceModal onClose={onClose} title={t('fin.jr.newTitle')} width="lg">
      <form className={fin.modalBody} onSubmit={submit}>
        <div className={cx(fin.form, fin.flush)}>
          <div className={fin.fld}>
            <label htmlFor="fin-new-date">{t('fin.jr.newDate')}</label>
            <input
              id="fin-new-date"
              className={fin.inp}
              type="date"
              value={date}
              required
              onChange={(e) => setDate(e.target.value)}
            />
          </div>
          <div className={fin.fld}>
            <label htmlFor="fin-new-what">{t('fin.jr.newWhat')}</label>
            <input
              id="fin-new-what"
              className={fin.inp}
              value={what}
              maxLength={200}
              onChange={(e) => setWhat(e.target.value)}
            />
          </div>
        </div>
        <table className={fin.lines}>
          <thead>
            <tr>
              <th>{t('fin.jr.lineAccount')}</th>
              <th>{t('fin.jr.lineDebit')}</th>
              <th>{t('fin.jr.lineCredit')}</th>
              <th>{t('fin.jr.lineVat')}</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.key}>
                <td>
                  <select
                    className={fin.inp}
                    aria-label={t('fin.jr.lineAccount')}
                    value={l.account}
                    onChange={(e) => set(l.key, { account: e.target.value })}
                  >
                    {accounts.map((a) => (
                      <option key={a.code} value={a.code}>
                        {a.code} · {a.name}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <input
                    className={cx(fin.inp, fin.inpNum)}
                    aria-label={t('fin.jr.lineDebit')}
                    inputMode="decimal"
                    value={l.debit}
                    onChange={(e) => set(l.key, { debit: e.target.value })}
                  />
                </td>
                <td>
                  <input
                    className={cx(fin.inp, fin.inpNum)}
                    aria-label={t('fin.jr.lineCredit')}
                    inputMode="decimal"
                    value={l.credit}
                    onChange={(e) => set(l.key, { credit: e.target.value })}
                  />
                </td>
                <td>
                  <select
                    className={fin.inp}
                    aria-label={t('fin.jr.lineVat')}
                    value={l.vat}
                    onChange={(e) => set(l.key, { vat: e.target.value as VatCode | '' })}
                  >
                    <option value="">{t('fin.none')}</option>
                    {VAT_CHOICES.map((c) => (
                      <option key={c} value={c}>
                        {t(`fin.vat.${c}`, { rate: rateFor(c, null) ?? '' })}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  {lines.length > 2 ? (
                    <button
                      type="button"
                      className={cx(fin.btn, fin.small)}
                      aria-label={t('fin.jr.lineRemove', { n: i + 1 })}
                      onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}
                    >
                      <Icon icon={X} size={14} />
                    </button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className={fin.filters}>
          <button
            type="button"
            className={fin.linkish}
            onClick={() =>
              setLines((ls) => [
                ...ls,
                {
                  key: Math.max(...ls.map((x) => x.key)) + 1,
                  account: first,
                  debit: '',
                  credit: '',
                  vat: '',
                },
              ])
            }
          >
            {t('fin.jr.addLine')}
          </button>
          <span className={cx(fin.stateLine, fin.push)}>
            <Dot tone={totals.balanced ? 'ok' : 'warn'} />
            {t(totals.balanced ? 'fin.balanced' : 'fin.unbalanced')} ·{' '}
            {fmt.money(totals.debit, admin.baseCurrency)} / {fmt.money(totals.credit, admin.baseCurrency)}
          </span>
        </div>
        <p className={fin.txt}>{t('fin.jr.vatHint')}</p>
        <ChartCut chart={chart} />
        {bad ? <p className={fin.formError}>{t('fin.err.invalid')}</p> : null}
        <Refusal error={create.error} problems />
        <div className={fin.modalActions}>
          <button type="button" className={fin.btn} onClick={onClose}>
            {t('fin.cancel')}
          </button>
          <button type="submit" className={cx(fin.btn, fin.primary)} disabled={create.isPending}>
            {t('fin.jr.makeDraft')}
          </button>
        </div>
      </form>
    </FinanceModal>
  );
}
