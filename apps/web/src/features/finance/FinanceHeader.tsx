/**
 * Finance's header (Whombat finance.md, docs/design-handoff/finance): the title, the one business picker, the Add menu
 * and the five tabs (Overview · To do · Documents · Bank · Reports), To do with its count. At phone width the title
 * keeps Add beside it, the tabs become a segmented row of four (Overview · To do · Bank · More, More opening the
 * rest) and the picker takes its own row under them.
 */
import { useNavigate } from '@tanstack/react-router';
import { FINANCE_TABS, type FinanceTab, type FinanceView } from '@whombat/client/finance';
import { financeFileSource } from '@whombat/client/finance/photo';
import { useFinanceUpload } from '@whombat/client/finance/react';
import { useSessionProtocol } from '@whombat/client/react';
import { FINANCE_DOCUMENT_MAX_BYTES, type FinanceAdministration, type FinanceStatus } from '@whombat/core';
import { FINANCE_RECEIPTS_MINOR, protocolAtLeast } from '@whombat/protocol/session';
import { ChevronDown, Plus } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useFinanceFormat } from './format';
import { useGuidedStart } from './GuidedStart';
import { BusinessSelect, fin, TabLink, useRefusalWords } from './parts';
import { type FinanceSearch, STAGING } from './search';
import { addedFilePurpose } from './uploadPurpose';

/** What the business picker offers on a page: every business together, and what waits for a business. */
export function pickerRules(view: FinanceView): { all: boolean; staging: boolean } {
  if (view === 'reports' || view === 'import' || view === 'setup') return { all: false, staging: false };
  return { all: true, staging: view === 'todo' || view === 'documents' };
}

/**
 * The business a page that always shows one (Reports, Import) shows: the one the address names, else the list's first
 * (the box lists businesses by short name, as the Overview and Settings show them). Null only without a business.
 */
export function shownBusiness(
  admins: readonly FinanceAdministration[],
  admin: string | undefined,
): FinanceAdministration | null {
  const chosen = admins.find((a) => a.id === admin);
  if (chosen) return chosen;
  return admins[0] ?? null;
}

/**
 * What a link to `view` keeps of the address: the business, and staging only where the picker offers it. Set up shows
 * no picker and counts every business, so it keeps nothing, as its tab does.
 */
export function keptSearch(view: FinanceView, search: FinanceSearch): FinanceSearch {
  if (!search.admin || view === 'setup') return {};
  if (search.admin === STAGING) return pickerRules(view).staging ? { admin: STAGING } : {};
  return { admin: search.admin, ...(view === 'todo' && search.needs ? { needs: search.needs } : {}) };
}

/** A menu that closes on Escape and on a press anywhere else. */
function useMenu() {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return { open, setOpen, ref };
}

interface AddState {
  sending: number;
  sent: number;
  failed: { name: string; why: string }[];
}

export function FinanceHeader({
  burrow,
  view,
  dossierId,
  search,
  onSearch,
  admins,
  status,
  todoCount,
}: {
  burrow: string;
  view: FinanceView;
  dossierId: string | undefined;
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  admins: FinanceAdministration[];
  status: FinanceStatus | undefined;
  /** To do's count beside its tab; null while unknown. */
  todoCount: number | null;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const navigate = useNavigate();
  const [adding, setAdding] = useState<AddState | null>(null);
  const rules = pickerRules(view);
  const waiting = status ? status.staging.dossiers + status.staging.openQuestions > 0 : false;
  const staging = rules.staging && (waiting || search.admin === STAGING);
  const value = !rules.all
    ? shownBusiness(admins, search.admin)?.id
    : search.admin === STAGING && !staging
      ? undefined
      : search.admin;
  // On a document's page the choice filters the list it came from. Another business leaves an Inbox item's filter, the
  // filter to the VAT return of the one before and the yearly return's year its list was opened on.
  const choose = (admin: string | undefined) =>
    dossierId
      ? void navigate({
          to: '/finance/$tab',
          params: { tab: 'documents' },
          search: admin ? { admin } : {},
        } as never)
      : onSearch({
          ...search,
          admin,
          reason: undefined,
          needs: undefined,
          vatYear: undefined,
          payment: undefined,
          bank: undefined,
          since: undefined,
          until: undefined,
        });
  const picker = (className?: string) =>
    admins.length > 0 && view !== 'setup' ? (
      <span className={className}>
        <BusinessSelect
          admins={admins}
          value={value}
          {...(rules.all ? { allLabel: t('fin.allBusinesses') } : {})}
          staging={staging}
          stagingLabel={t('fin.waitingBusiness')}
          label={t('fin.businessFilter')}
          big
          onChange={choose}
        />
      </span>
    ) : null;
  const count = todoCount ? <small className={fin.tabCount}>{todoCount}</small> : null;
  const guide = useGuidedStart(burrow, Boolean(status?.enabled), admins);
  const setupOpen = guide.setupOpen;

  return (
    <>
      {/* A document's page on a phone starts at its own back link, as the mock has it. */}
      <div className={cx(fin.top, dossierId && fin.wideOnly)}>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={cx(fin.acts, fin.headActs)}>
          {picker(fin.wideOnly)}
          <AddMenu burrow={burrow} view={view} dossierId={dossierId} search={search} onSend={setAdding} />
        </div>
      </div>
      {adding ? <AddNote state={adding} onDone={() => setAdding(null)} /> : null}
      <nav className={cx(fin.tabs, fin.wideOnly)} aria-label={t('fin.place')}>
        {FINANCE_TABS.map((id) => (
          <TabLink
            key={id}
            tab={id}
            search={keptSearch(id, search)}
            className={fin.tab}
            aria-current={id === view ? 'page' : undefined}
            data-finance-tab={id}
          >
            {t(`fin.tab.${id}`)}
            {id === 'todo' ? count : null}
          </TabLink>
        ))}
        {setupOpen || view === 'setup' ? (
          <TabLink
            tab="setup"
            search={{}}
            className={fin.tab}
            aria-current={view === 'setup' ? 'page' : undefined}
            data-finance-tab="setup"
          >
            {t('fin.tab.setup')}
          </TabLink>
        ) : null}
      </nav>
      {dossierId ? null : (
        <>
          <PhoneTabs view={view} search={search} count={count} setupOpen={setupOpen} />
          {picker(cx(fin.narrowOnly, fin.phonePick))}
        </>
      )}
    </>
  );
}

/** The phone's four: Overview, To do, Bank, and More with Documents, Reports, Import and Set up (while open). */
function PhoneTabs({
  view,
  search,
  count,
  setupOpen,
}: {
  view: FinanceView;
  search: FinanceSearch;
  count: ReactNode;
  setupOpen: boolean;
}) {
  const { t } = useFinanceFormat();
  const more = useMenu();
  const inMore = view === 'documents' || view === 'reports' || view === 'import' || view === 'setup';
  const moreTabs: readonly FinanceView[] =
    setupOpen || view === 'setup'
      ? ['documents', 'reports', 'import', 'setup']
      : ['documents', 'reports', 'import'];
  const link = (id: FinanceTab, children: ReactNode) => (
    <TabLink
      tab={id}
      search={keptSearch(id, search)}
      aria-current={id === view ? 'page' : undefined}
      data-finance-tab={id}
    >
      {children}
    </TabLink>
  );
  return (
    <nav className={cx(fin.phoneTabs, fin.narrowOnly)} aria-label={t('fin.place')} data-finance-phone-tabs="">
      {link('overview', t('fin.tab.overview'))}
      {link(
        'todo',
        <>
          {t('fin.tab.todo')}
          {count}
        </>,
      )}
      {link('bank', t('fin.tab.bank'))}
      <span ref={more.ref}>
        <button
          type="button"
          aria-expanded={more.open}
          aria-haspopup="menu"
          aria-current={inMore ? 'page' : undefined}
          onClick={() => more.setOpen((o) => !o)}
        >
          {t('fin.tab.more')}
          <Icon icon={ChevronDown} size={14} />
        </button>
        {more.open ? (
          <span className={cx(fin.menu, fin.addMenu)} role="menu">
            {moreTabs.map((id) => (
              <TabLink
                key={id}
                tab={id}
                search={keptSearch(id, search)}
                className={fin.menuLink}
                role="menuitem"
                onClick={() => more.setOpen(false)}
              >
                {t(`fin.tab.${id}`)}
              </TabLink>
            ))}
          </span>
        ) : null}
      </span>
    </nav>
  );
}

/**
 * Add: invoices or receipts (the file picker; on Documents its drop zone's own, which shows each file's progress),
 * a bank statement or something else to import (the Import page). Files chosen elsewhere are sent from here, and a
 * line under the header says how it went.
 */
function AddMenu({
  burrow,
  view,
  dossierId,
  search,
  onSend,
}: {
  burrow: string;
  view: FinanceView;
  dossierId: string | undefined;
  search: FinanceSearch;
  /** How the files chosen here are getting on, for the line under the header. */
  onSend: (update: (state: AddState | null) => AddState | null) => void;
}) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const menu = useMenu();
  const input = useRef<HTMLInputElement>(null);
  const { upload } = useFinanceUpload(burrow);
  const refusal = useRefusalWords();
  // A photo goes as a receipt once the box knows receipts, as from Files.
  const receiptsOn = protocolAtLeast(useSessionProtocol(), FINANCE_RECEIPTS_MINOR);
  const setState = onSend;
  // The file field stays once made, so the files chosen in it arrive after the menu closed.
  const [armed, setArmed] = useState(false);
  const business = search.admin && search.admin !== STAGING ? search.admin : undefined;

  const send = (files: readonly File[]) => {
    if (!files.length) return;
    setState(() => ({ sending: files.length, sent: 0, failed: [] }));
    for (const file of files) {
      const failed = (why: string) =>
        setState((s) =>
          s ? { ...s, sending: s.sending - 1, failed: [...s.failed, { name: file.name, why }] } : s,
        );
      if (file.size > FINANCE_DOCUMENT_MAX_BYTES) {
        failed(t('fin.err.too_large'));
        continue;
      }
      financeFileSource(file)
        .then((source) =>
          upload(source, { purpose: addedFilePurpose(file, receiptsOn), administrationId: business }),
        )
        .then(
          () => setState((s) => (s ? { ...s, sending: s.sending - 1, sent: s.sent + 1 } : s)),
          (error) => failed(refusal(error)),
        );
    }
  };

  const importSearch = (kind?: 'camt053'): FinanceSearch => ({
    ...(business ? { admin: business } : {}),
    ...(kind ? { kind } : {}),
  });

  return (
    <span className={fin.addWrap} ref={menu.ref}>
      <button
        type="button"
        className={cx(fin.btn, fin.primary)}
        aria-expanded={menu.open}
        aria-haspopup="menu"
        data-finance-add=""
        onClick={() => {
          setArmed(true);
          menu.setOpen((o) => !o);
        }}
      >
        <Icon icon={Plus} size={16} />
        {t('fin.add')}
        <Icon icon={ChevronDown} size={14} />
      </button>
      {menu.open ? (
        <span className={cx(fin.menu, fin.addMenu)} role="menu">
          <button
            type="button"
            role="menuitem"
            data-add-documents=""
            onClick={() => {
              menu.setOpen(false);
              const own =
                view === 'documents' && !dossierId ? document.getElementById('finance-add-documents') : null;
              (own ?? input.current)?.click();
            }}
          >
            {t('fin.add.documents')}
          </button>
          <TabLink
            tab="import"
            search={importSearch('camt053')}
            className={fin.menuLink}
            role="menuitem"
            onClick={() => menu.setOpen(false)}
          >
            {t('fin.add.statement')}
          </TabLink>
        </span>
      ) : null}
      {/* Only once Add was opened, and at the page's end: a page's own file field (Documents', Import's) is the one. */}
      {armed
        ? createPortal(
            <input
              ref={input}
              type="file"
              multiple
              accept="application/pdf,.pdf,application/xml,text/xml,.xml,image/*"
              className={fin.hiddenInput}
              tabIndex={-1}
              aria-hidden="true"
              data-finance-add-input=""
              onChange={(e) => {
                send([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />,
            document.body,
          )
        : null}
    </span>
  );
}

function AddNote({ state, onDone }: { state: AddState; onDone: () => void }) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  return (
    <span className={fin.addNote} role="status" data-finance-add-note="">
      {state.sending > 0 ? (
        <span>{fmt.tp('fin.add.sending', state.sending)}</span>
      ) : state.sent > 0 ? (
        <>
          <span>{fmt.tp('fin.add.sent', state.sent)}</span>
          <TabLink tab="documents" className={fin.linkish} onClick={onDone}>
            {t('fin.add.see')}
          </TabLink>
        </>
      ) : null}
      {state.failed.map((f) => (
        <span key={f.name} className={fin.warnText}>
          {t('fin.add.failed', { name: f.name, why: f.why })}
        </span>
      ))}
    </span>
  );
}
