/**
 * Reports → All bookings (Whombat finance.md): the entries of the business the header picked, newest number first, each
 * with its accounts, debit and credit; a reversal and the entry it undoes point at each other (“Reverses 141”, “Reversed
 * by 144”), and a posted entry is never changed: Reverse books a new entry that undoes it, and the reversal says why.
 * “Where it came from” opens an entry's trail: its draft and who made it, the approval, its document, bank line, files
 * and import. Draft bookings wait above, each named so an invoice and the bank line that pays it read apart, to change,
 * approve (one key per attempt) or reject; New entry makes a draft of the person's own. Entries and drafts each come a
 * page at a time with Show more and the box's count of all of them, and the months to choose reach back to the books'
 * first day. Amounts are in the business's own currency.
 */
import type { FinanceChart } from '@whombat/client/finance';
import {
  type FinancePages,
  useApproveProposal,
  useFinanceChange,
  useFinanceChart,
  useFinanceDocument,
  useFinanceEntry,
  useFinanceOriginal,
  useFinancePages,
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
import { currencyExponent, periodRange } from '@whombat/core/finance';
import { Plus, Undo2, X } from 'lucide-react';
import { type FormEvent, type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { pressWhenSeen } from '../../lib/pressWhenSeen';
import { saveBlob } from '../../lib/saveBlob';
import { EditDraft } from './EditDraft';
import pg from './FinancePages.module.css';
import { type FinanceFormat, useFinanceFormat } from './format';
import { lookReasonText, lookWordFormat } from './lookWords';
import { bookingTotals, lineAmount, periodsSince, rateFor, VAT_CHOICES } from './model';
import { draftTitle, titleWords } from './pageModel';
import {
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
  admin: chosen,
  search,
  onSearch,
  inside = false,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  /** The business the header picked; without it, the address's or the first. */
  admin?: string;
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  /** Shown inside Reports, under its switcher: no page body of its own. */
  inside?: boolean;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const admin =
    admins.find((a) => a.id === chosen) ??
    admins.find((a) => a.id === search.admin && search.admin !== STAGING) ??
    admins[0] ??
    null;
  const month = search.period && /^\d{4}-\d{2}$/.test(search.period) ? search.period : undefined;
  const range = month ? periodRange(month) : null;
  // Entries and drafts are two lists, each a page at a time with its own Show more and the box's count of all of it.
  const entries = useFinancePages(
    api.finance.entriesList,
    admin
      ? {
          params: { burrow },
          query: {
            administrationId: admin.id,
            limit: PAGE,
            ...(range ? { from: range.from, to: range.to } : {}),
          },
        }
      : null,
    (page) => page.nextCursor,
  );
  const drafts = useFinancePages(
    api.finance.proposalsList,
    admin
      ? { params: { burrow }, query: { administrationId: admin.id, status: 'draft', limit: PAGE } }
      : null,
    (page) => page.nextCursor,
  );
  const accounts = useFinanceChart(burrow, admin?.id);
  const agent = useTheAgent(burrow);
  const [reversing, setReversing] = useState<FinanceEntry | null>(null);
  const [creating, setCreating] = useState(false);
  const list = entries.pages.flatMap((p) => p.entries);
  const numberOf = new Map(list.map((e) => [e.id, e.number]));
  const draftList = drafts.pages.flatMap((p) => p.proposals);
  const entryCount = listCount(entries, list.length);
  const draftCount = listCount(drafts, draftList.length);
  // Every month the books were kept, so an older one opens from the picker too.
  const months = admin ? periodsSince('month', today(), admin.startDate) : [];
  if (month && !months.includes(month)) months.push(month);

  if (!admin) return <div className={fin.body} />;

  return (
    <div className={inside ? pg.inside : fin.body} data-finance-journal={admin.id}>
      <div className={fin.filters}>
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
            entryCount === null ? null : fmt.tp('fin.jr.entries', entryCount),
            draftCount ? fmt.tp('fin.jr.draftsWait', draftCount) : null,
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
          admin={admin}
          drafts={draftList}
          count={draftCount}
          accounts={accounts.data?.accounts ?? []}
          currency={admin.baseCurrency}
          assistant={agent.words.name}
          fmt={fmt}
          more={drafts.hasMore ? <ShowMore list={drafts} name="drafts" fmt={fmt} /> : null}
        />
      ) : null}
      {entries.error && !entries.loaded ? (
        <EmptyCard title={t('fin.loadFailed')} />
      ) : entries.loaded && list.length === 0 ? (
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
          {entries.hasMore ? <ShowMore list={entries} name="entries" fmt={fmt} /> : null}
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

/** Entries, or drafts, a page holds; Show more reads the next page. */
const PAGE = 200;

/** A list's count: the box's, over every page; what was read once all of it is; nothing while that isn't known. */
function listCount(list: FinancePages<{ total?: number | undefined }>, read: number): number | null {
  const told = list.pages[0]?.total;
  if (told !== undefined) return told;
  return list.loaded && !list.hasMore ? read : null;
}

function ShowMore({
  list,
  name,
  fmt,
}: {
  list: FinancePages<unknown>;
  name: 'entries' | 'drafts';
  fmt: FinanceFormat;
}) {
  return (
    <div className={cx(fin.row, fin.center)}>
      <button
        // The entries end the page; the drafts have the entries under them.
        ref={name === 'entries' ? pressWhenSeen : undefined}
        type="button"
        className={fin.linkish}
        data-journal-more={name}
        disabled={list.busy}
        onClick={list.more}
      >
        {fmt.t('fin.showMore')}
      </button>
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
  admin,
  drafts,
  count,
  accounts,
  currency,
  assistant,
  fmt,
  more,
}: {
  burrow: string;
  admin: FinanceAdministration;
  drafts: FinanceProposal[];
  count: number | null;
  accounts: FinanceAccount[];
  currency: string;
  assistant: string;
  fmt: FinanceFormat;
  more: ReactNode;
}) {
  const { t } = fmt;
  const approve = useApproveProposal(burrow);
  const reject = useFinanceChange(burrow, api.finance.proposalsReject);
  const [editing, setEditing] = useState<FinanceProposal | null>(null);
  const names = new Map(accounts.map((a) => [a.code, a.name]));
  const bankCodes = new Set(accounts.filter((a) => a.role === 'bank').map((a) => a.code));
  return (
    <section className={cx(fin.card, fin.qcard)} data-finance-drafts="">
      <div className={fin.ch}>
        <h3>{t('fin.jr.drafts')}</h3>
        {count === null ? null : (
          <div className={fin.chRight}>
            <span>{count}</span>
          </div>
        )}
      </div>
      {drafts.map((p) => {
        const totals = bookingTotals(p.lines);
        const lookReasons = p.lookReasons ?? [];
        const refused = p.refuses === true;
        return (
          <div key={p.id} className={fin.row} data-draft={p.id}>
            <div className={fin.tx}>
              {/* An invoice and the bank line that pays it share a description: the title tells them apart. */}
              <b data-draft-title="">{titleWords(draftTitle(p, { bankCodes }), t)}</b>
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
              {lookReasons.length ? (
                <small className={fin.warnText} data-look-reasons="">
                  {lookReasons
                    .map((r) => lookReasonText(r, (k, v) => t(k as never, v), lookWordFormat(fmt)))
                    .join(' ')}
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
              disabled={p.problems.length > 0 || refused || !totals.balanced || approve.isPending}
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
      {more}
      <div className={fin.pad}>
        <Refusal error={approve.error ?? reject.error} problems />
      </div>
      {editing ? (
        <EditDraft
          burrow={burrow}
          // The draft as the owner opened it: a change made elsewhere since is refused as stale, not overwritten.
          proposal={editing}
          currency={currency}
          admin={admin}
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
  // A line made before the chart came has no account yet: it books the account its choice shows, the first.
  const accountOf = (l: DraftLine) => l.account || first;
  const parsed = lines.map((l) => ({
    ...l,
    account: accountOf(l),
    d: lineAmount(l.debit, fmt.locale, exponent),
    c: lineAmount(l.credit, fmt.locale, exponent),
  }));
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
                    value={accountOf(l)}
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
