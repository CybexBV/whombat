/**
 * Finance → Documents (Whombat finance.md): drop invoices and receipts (or choose them), then every document with its
 * supplier or customer, number, date, amount, status and business, filtered by All · To do · Booked · Not an invoice
 * (and Put aside: invoices the owner said are private, and mail Whombat set aside, on a box that keeps it) and what was
 * typed, for the business the header picked. The box filters before it cuts the list into pages, so an old document
 * still to do, or the one searched for, is reached with Show more however many newer ones there are, and the chips
 * count every page. A dropped file goes to the box as a `dossier` upload; Whombat reads it and finds the business
 * itself (the business shown is only a hint).
 */
import { useNavigate } from '@tanstack/react-router';
import { financeFileSource } from '@whombat/client/finance/photo';
import { useFinancePages, useFinanceUpload } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import { FINANCE_DOCUMENT_MAX_BYTES, type FinanceAdministration } from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { FINANCE_RECEIPTS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { Plus, Search, Upload } from 'lucide-react';
import { type DragEvent, useId, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { pressWhenSeen } from '../../lib/pressWhenSeen';
import { useFinanceFormat } from './format';
import { documentQuery, dossierChip } from './model';
import { DossierLink, EmptyCard, fin, StatusChip, useRefusalWords } from './parts';
import { type DocumentFilter, type FinanceSearch, STAGING } from './search';
import { useSettled } from './settled';
import { addedFilePurpose } from './uploadPurpose';

/** Documents a page holds; Show more reads the next page. */
const PAGE = 50;

interface UploadState {
  key: string;
  name: string;
  pct: number;
  state: 'sending' | 'done' | 'duplicate' | 'failed';
  why?: string;
}

export function DocumentsTab({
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
  const filter: DocumentFilter = search.filter ?? 'all';
  const admin = search.admin;
  const where = admin === STAGING ? { staging: true } : admin ? { administrationId: admin } : {};
  const typed = useSettled(search.q?.trim() ?? '');
  // The box filters (To do, what was typed) before it cuts the pages, so an old document still to do, or the one
  // searched for, is reached however many newer ones there are; Show more reads on.
  const list = useFinancePages(
    api.finance.dossiersList,
    {
      params: { burrow },
      query: { limit: PAGE, ...where, ...documentQuery(filter), ...(typed ? { q: typed } : {}) },
    },
    (page) => page.nextCursor,
    { keepPrevious: true },
  );
  // The chips' counts are the box's, over every page of the business (or staging).
  const counts = list.pages[0]?.counts ?? null;
  // Put aside shows once there is something in it (or it is chosen); an older box keeps no such list.
  const asideShown = filter === 'aside' || (counts?.aside ?? 0) > 0;
  const filters = (['all', 'todo', 'booked', 'not', 'aside'] as const).filter(
    (f) => f !== 'aside' || asideShown,
  );
  const rows = list.pages.flatMap((p) => p.dossiers);
  const adminName = (id: string | null) => admins.find((a) => a.id === id)?.name ?? null;
  const navigate = useNavigate();
  const open = (dossierId: string) =>
    void navigate({ to: '/finance/documents/$dossierId', params: { dossierId } } as never);

  return (
    <div className={fin.body} data-finance-documents="">
      <DropZone burrow={burrow} administrationId={admin && admin !== STAGING ? admin : undefined} />
      <div className={fin.filters}>
        {filters.map((f) => (
          <button
            key={f}
            type="button"
            className={fin.chip}
            aria-pressed={filter === f}
            data-filter={f}
            onClick={() => onSearch({ ...search, filter: f === 'all' ? undefined : f })}
          >
            {t(`fin.docs.filter.${f}`)}
            {counts ? <small className={fin.chipCount}>{counts[f] ?? 0}</small> : null}
          </button>
        ))}
        <label className={fin.searchbox}>
          <Icon icon={Search} size={16} />
          <input
            type="search"
            placeholder={t('fin.docs.search')}
            aria-label={t('fin.docs.search')}
            defaultValue={search.q ?? ''}
            onChange={(e) => onSearch({ ...search, q: e.target.value || undefined })}
          />
        </label>
      </div>
      {filter === 'aside' && rows.length > 0 ? <p className={fin.hint}>{t('fin.docs.asideLine')}</p> : null}
      {list.error && !list.loaded ? (
        <EmptyCard title={t('fin.loadFailed')} />
      ) : list.loaded && rows.length === 0 ? (
        typed ? (
          <EmptyCard title={t('fin.docs.noMatch', { q: typed })} />
        ) : filter === 'aside' ? (
          <EmptyCard title={t('fin.docs.asideEmpty')} />
        ) : (
          <EmptyCard title={t('fin.docs.emptyTitle')} line={t('fin.docs.emptyLine')} />
        )
      ) : (
        <section className={fin.card}>
          <div className={fin.tableWrap}>
            <table className={fin.tbl}>
              <thead>
                <tr>
                  <th>{t('fin.docs.col.party')}</th>
                  <th>{t('fin.docs.col.number')}</th>
                  <th>{t('fin.docs.col.date')}</th>
                  <th className={fin.num}>{t('fin.docs.col.amount')}</th>
                  <th>{t('fin.docs.col.status')}</th>
                  <th>{t('fin.docs.col.business')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((d) => {
                  const chip = dossierChip(d, d.openReason);
                  const business = adminName(d.administrationId);
                  return (
                    <tr key={d.id} className={fin.click} data-dossier={d.id} onClick={() => open(d.id)}>
                      <td className={fin.nm}>
                        <DossierLink id={d.id} className={fin.rowLink}>
                          <b>
                            {(d.setAside && !d.private ? d.sender : null) ??
                              d.counterpartyName ??
                              t('fin.docs.unnamed')}
                          </b>
                        </DossierLink>
                        <small>{d.setAside && d.fileName ? d.fileName : t(`fin.kind.${d.kind}`)}</small>
                      </td>
                      <td className={cx(fin.code, fin.codeInk2)}>{d.invoiceNumber ?? t('fin.none')}</td>
                      <td className={fin.date}>{d.issueDate ? fmt.day(d.issueDate) : t('fin.none')}</td>
                      <td className={fin.num}>
                        {d.totalGross !== null ? fmt.money(d.totalGross, d.currency) : t('fin.none')}
                      </td>
                      <td>
                        <StatusChip tone={chip.tone}>{t(chip.key)}</StatusChip>
                      </td>
                      <td>{business ?? <span className={fin.muted}>{t('fin.notChosen')}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {list.hasMore ? (
            <div className={cx(fin.row, fin.center)}>
              <button
                ref={pressWhenSeen}
                type="button"
                className={fin.linkish}
                data-documents-more=""
                disabled={list.busy}
                onClick={list.more}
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

/** Drop invoices here, or choose them: each goes to the box, and a line says how it went. */
function DropZone({ burrow, administrationId }: { burrow: string; administrationId: string | undefined }) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const { upload } = useFinanceUpload(burrow);
  const refusal = useRefusalWords();
  // A photo goes as a receipt once the box knows receipts, as from Files.
  const receiptsOn = protocolAtLeast(useSessionProtocol(), FINANCE_RECEIPTS_MINOR);
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const [uploads, setUploads] = useState<UploadState[]>([]);
  const id = useId();

  const set = (key: string, patch: Partial<UploadState>) =>
    setUploads((list) => list.map((u) => (u.key === key ? { ...u, ...patch } : u)));

  const send = (files: readonly File[]) => {
    for (const file of files) {
      const key = `${id}-${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`;
      setUploads((list) => [...list, { key, name: file.name, pct: 0, state: 'sending' }]);
      if (file.size > FINANCE_DOCUMENT_MAX_BYTES) {
        set(key, { state: 'failed', why: t('fin.err.too_large') });
        continue;
      }
      // A photo goes without its metadata: where and with what it was taken stays on this device.
      financeFileSource(file)
        .then((source) =>
          upload(source, {
            purpose: addedFilePurpose(file, receiptsOn),
            administrationId,
            onProgress: (p) => set(key, { pct: p.total ? Math.round((p.sent / p.total) * 100) : 0 }),
          }),
        )
        .then(
          (done) => set(key, { state: done.duplicate ? 'duplicate' : 'done', pct: 100 }),
          (error) => set(key, { state: 'failed', why: refusal(error) }),
        );
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setOver(false);
    send([...e.dataTransfer.files]);
  };

  return (
    <>
      <section
        className={cx(fin.drop, over && fin.dropOver)}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={onDrop}
        aria-label={t('fin.docs.drop')}
        data-finance-drop=""
      >
        <Icon icon={Upload} size={22} />
        <div>
          <b>{over ? t('fin.docs.dropping') : t('fin.docs.drop')}</b>
          <small>{t('fin.docs.dropLine', { size: fmt.size(FINANCE_DOCUMENT_MAX_BYTES) })}</small>
        </div>
        <button type="button" className={fin.btn} onClick={() => input.current?.click()}>
          <Icon icon={Plus} size={16} />
          {t('fin.addDocuments')}
        </button>
        <input
          ref={input}
          id="finance-add-documents"
          type="file"
          multiple
          accept="application/pdf,.pdf,application/xml,text/xml,.xml,image/*"
          className={fin.hiddenInput}
          tabIndex={-1}
          aria-hidden="true"
          onChange={(e) => {
            send([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </section>
      {uploads.length ? (
        <ul className={fin.uploads} aria-live="polite">
          {uploads.map((u) => (
            <li key={u.key} className={u.state === 'failed' ? fin.bad : undefined} data-upload={u.state}>
              <span>
                {u.state === 'sending'
                  ? t('fin.up.sending', { name: u.name, pct: u.pct })
                  : u.state === 'done'
                    ? t('fin.up.done', { name: u.name })
                    : u.state === 'duplicate'
                      ? t('fin.up.duplicate', { name: u.name })
                      : t('fin.up.failed', { name: u.name, why: u.why ?? '' })}
              </span>
              {u.state !== 'sending' ? (
                <button
                  type="button"
                  className={fin.linkish}
                  onClick={() => setUploads((list) => list.filter((x) => x.key !== u.key))}
                >
                  {t('fin.up.dismiss')}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </>
  );
}
