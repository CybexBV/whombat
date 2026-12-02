/**
 * Finance (`/finance`, `/finance/<tab>`, `/finance/documents/<id>`; Whombat finance.md, docs/design-handoff/finance):
 * the books of the owner's businesses, kept next to the accountant's. One place with a title, the business picker and
 * Add documents, and seven tabs: Overview, Questions, Documents, Bank, Journal, Reports and Import. Only the box's
 * owner sees it, and only once it is on (Settings → Finance); a member, an older box or Finance switched off get a
 * quiet card instead. Every change goes through the box's commit pipeline (`@whombat/client/finance/react`).
 */
import { useNavigate } from '@tanstack/react-router';
import { FINANCE_TABS, type FinanceTab, financeSettingsHref } from '@whombat/client/finance';
import { useFinanceAdministrations, useFinanceMailSources } from '@whombat/client/finance/react';
import { useFinanceStatus } from '@whombat/client/finance/status';
import { useConnectors } from '@whombat/client/react';
import type { FinanceAdministration, FinanceAdministrationSummary, FinanceStatus } from '@whombat/core';
import { Building2, CircleHelp, Eye, Mail, Upload } from 'lucide-react';
import { useNavigateHref } from '../../app/routing/navigation';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useNow } from '../messaging/useRoom';
import { BankTab } from './BankTab';
import { DocumentsTab } from './DocumentsTab';
import { DossierScreen } from './DossierScreen';
import { type FinanceFormat, useFinanceFormat } from './format';
import { ImportTab } from './ImportTab';
import { JournalTab } from './JournalTab';
import { waitingRows } from './model';
import {
  BusinessSelect,
  businessesWords,
  Chevron,
  Dot,
  EmptyCard,
  fin,
  readingWords,
  TabLink,
} from './parts';
import { QuestionsTab } from './QuestionsTab';
import { ReportsTab } from './ReportsTab';
import type { FinanceSearch } from './search';

export interface FinanceScreenProps {
  burrow: string;
  tab: FinanceTab;
  /** A document's page (`/finance/documents/<id>`), under Documents. */
  dossierId?: string | undefined;
  search: FinanceSearch;
  /** Replaces the address's search (a filter, the business), keeping the page. */
  onSearch: (next: FinanceSearch) => void;
}

/** The tabs that have their own business picker in their filters (the header's is left out there). */
const OWN_PICKER: readonly FinanceTab[] = ['journal', 'reports', 'import'];

export function FinanceScreen({ burrow, tab, dossierId, search, onSearch }: FinanceScreenProps) {
  const fmt = useFinanceFormat();
  const { t } = fmt;
  const status = useFinanceStatus(burrow);
  const navigateHref = useNavigateHref();
  const on = status.shown;
  const adminsQuery = useFinanceAdministrations(on ? { params: { burrow } } : null);
  const admins = adminsQuery.data?.administrations ?? [];
  const navigate = useNavigate();

  if (!status.available) {
    return (
      <Frame>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={fin.body}>
          <EmptyCard title={t('fin.offTitle')} line={t('fin.err.owner_only')} />
        </div>
      </Frame>
    );
  }
  if (status.data && !status.data.enabled) {
    return (
      <Frame>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={fin.body}>
          <EmptyCard title={t('fin.offTitle')} line={t('fin.offLine')}>
            <button type="button" className={fin.btn} onClick={() => navigateHref(financeSettingsHref())}>
              {t('fin.offAction')}
            </button>
          </EmptyCard>
        </div>
      </Frame>
    );
  }
  if (status.error && !status.data) {
    return (
      <Frame>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={fin.body}>
          <EmptyCard title={t('fin.loadFailed')}>
            <button type="button" className={fin.btn} onClick={() => void status.refetch()}>
              {t('common.tryAgain' as never)}
            </button>
          </EmptyCard>
        </div>
      </Frame>
    );
  }

  const data = status.data;
  const openQuestions = data
    ? data.staging.openQuestions + data.administrations.reduce((n, a) => n + a.counts.openQuestions, 0)
    : 0;
  const picker = !OWN_PICKER.includes(tab);
  const shownTab: FinanceTab = dossierId ? 'documents' : tab;
  const keep: FinanceSearch = search.admin ? { admin: search.admin } : {};

  return (
    <Frame>
      {/* A document's page on a phone starts at its own back link, as the mock has it. */}
      <div className={cx(fin.top, dossierId && fin.wideOnly)}>
        <h1 className={fin.title}>{t('fin.place')}</h1>
        <div className={fin.acts}>
          {picker && admins.length > 0 ? (
            <BusinessSelect
              admins={admins}
              value={search.admin}
              allLabel={t('fin.allBusinesses')}
              staging={tab === 'questions' || tab === 'documents'}
              label={t('fin.businessFilter')}
              big
              onChange={(admin) =>
                // On a document's page the choice filters the list it came from.
                dossierId
                  ? void navigate({
                      to: '/finance/$tab',
                      params: { tab: 'documents' },
                      search: admin ? { admin } : {},
                    } as never)
                  : onSearch({ ...search, admin, reason: undefined })
              }
            />
          ) : null}
          <button
            type="button"
            className={cx(fin.btn, fin.primary)}
            data-add-documents=""
            onClick={() => {
              if (shownTab === 'documents' && !dossierId) {
                document.getElementById('finance-add-documents')?.click();
                return;
              }
              void navigate({ to: '/finance/$tab', params: { tab: 'documents' }, search: keep } as never);
            }}
          >
            <Icon icon={Upload} size={16} />
            {t('fin.addDocuments')}
          </button>
        </div>
      </div>
      <nav className={cx(fin.tabs, dossierId && fin.wideOnly)} aria-label={t('fin.place')}>
        {FINANCE_TABS.map((id) => (
          <TabLink
            key={id}
            tab={id}
            search={keep}
            className={fin.tab}
            aria-current={id === shownTab ? 'page' : undefined}
            data-finance-tab={id}
          >
            {t(`fin.tab.${id}`)}
            {id === 'questions' && openQuestions > 0 ? (
              <small className={fin.tabCount}>{openQuestions}</small>
            ) : null}
          </TabLink>
        ))}
      </nav>
      {!data ? (
        <div className={fin.body} aria-busy="true" />
      ) : admins.length === 0 && adminsQuery.isSuccess ? (
        <div className={fin.body}>
          <EmptyCard title={t('fin.noBusinessTitle')} line={t('fin.noBusinessLine')}>
            <button
              type="button"
              className={fin.btn}
              onClick={() => navigateHref(financeSettingsHref('new'))}
            >
              {t('fin.noBusinessAction')}
            </button>
          </EmptyCard>
        </div>
      ) : dossierId ? (
        <DossierScreen burrow={burrow} dossierId={dossierId} admins={admins} />
      ) : (
        <TabBody
          burrow={burrow}
          tab={tab}
          status={data}
          admins={admins}
          search={search}
          onSearch={onSearch}
          fmt={fmt}
        />
      )}
    </Frame>
  );
}

function Frame({ children }: { children: React.ReactNode }) {
  return (
    <div className={fin.scroll} data-screen="finance">
      <div className={fin.page}>{children}</div>
    </div>
  );
}

function TabBody({
  burrow,
  tab,
  status,
  admins,
  search,
  onSearch,
  fmt,
}: {
  burrow: string;
  tab: FinanceTab;
  status: FinanceStatus;
  admins: FinanceAdministration[];
  search: FinanceSearch;
  onSearch: (next: FinanceSearch) => void;
  fmt: FinanceFormat;
}) {
  const props = { burrow, admins, search, onSearch };
  switch (tab) {
    case 'overview':
      return <Overview burrow={burrow} status={status} admins={admins} fmt={fmt} />;
    case 'questions':
      return <QuestionsTab {...props} />;
    case 'documents':
      return <DocumentsTab {...props} />;
    case 'bank':
      return <BankTab {...props} />;
    case 'journal':
      return <JournalTab {...props} />;
    case 'reports':
      return <ReportsTab {...props} />;
    case 'import':
      return <ImportTab {...props} />;
  }
}

/* Overview -------------------------------------------------------------------------------------------------------- */

function Overview({
  burrow,
  status,
  admins,
  fmt,
}: {
  burrow: string;
  status: FinanceStatus;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const byId = new Map(admins.map((a) => [a.id, a]));
  const summaries = status.administrations;
  return (
    <div className={fin.body} data-finance-overview="">
      <p className={fin.shadow}>
        <Icon icon={Eye} size={18} />
        <span>{t('fin.ov.shadow')}</span>
      </p>
      <div className={fin.two}>
        {summaries.map((s) => (
          <BusinessCard key={s.id} summary={s} admin={byId.get(s.id)} fmt={fmt} />
        ))}
      </div>
      <div className={fin.two}>
        {status.staging.dossiers > 0 ? (
          <section className={cx(fin.card, fin.qcard)} data-finance-staging="">
            <div className={fin.ch}>
              <span className={fin.ic}>
                <Icon icon={CircleHelp} size={18} />
              </span>
              <div>
                <h2>{t('fin.ov.staging')}</h2>
                <small>{fmt.tp('fin.ov.stagingCount', status.staging.dossiers)}</small>
              </div>
            </div>
            <p className={cx(fin.txt, fin.pad)}>{t('fin.ov.stagingLine')}</p>
            <div className={fin.pad}>
              <TabLink
                tab="questions"
                search={{ admin: 'staging', reason: 'choose_administration' }}
                className={fin.btn}
              >
                {t('fin.choose')}
              </TabLink>
            </div>
          </section>
        ) : null}
        <ComingIn burrow={burrow} admins={admins} fmt={fmt} />
      </div>
    </div>
  );
}

function BusinessCard({
  summary,
  admin,
  fmt,
}: {
  summary: FinanceAdministrationSummary;
  admin: FinanceAdministration | undefined;
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const rows = waitingRows(summary.counts);
  const facts = [
    admin?.registrationId ? t('fin.kvk', { number: admin.registrationId }) : null,
    admin ? t(`fin.vatEvery.${admin.vatPeriod}`) : null,
  ].filter(Boolean);
  return (
    <section className={fin.card} aria-label={summary.legalName} data-finance-business={summary.id}>
      <div className={fin.ch}>
        <span className={fin.ic}>
          <Icon icon={Building2} size={18} />
        </span>
        <div>
          <h2>{summary.legalName}</h2>
          {facts.length ? <small>{facts.join(' · ')}</small> : null}
        </div>
      </div>
      {rows.length ? (
        rows.map((r) => (
          <TabLink key={r.key} tab={r.tab} search={{ admin: summary.id }} className={fin.wr}>
            <span>{t(r.key)}</span>
            <b className={r.warn ? fin.warn : undefined}>{r.count}</b>
            <Chevron />
          </TabLink>
        ))
      ) : (
        <div className={fin.calm}>
          <Dot tone="ok" />
          {t('fin.ov.calm')}
        </div>
      )}
      <div className={fin.facts}>
        <div>
          <span className={fin.label}>{t('fin.ov.lastClosed')}</span>
          <b>{summary.closedThrough ? fmt.period(summary.closedThrough) : t('fin.ov.noneClosed')}</b>
        </div>
        <div>
          <span className={fin.label}>{t('fin.ov.filer')}</span>
          <b>{t(`fin.filer.${summary.officialFiler}`)}</b>
        </div>
      </div>
    </section>
  );
}

/** The businesses a mailbox reads for, as words: both, every one, or their short names. */
function ComingIn({
  burrow,
  admins,
  fmt,
}: {
  burrow: string;
  admins: FinanceAdministration[];
  fmt: FinanceFormat;
}) {
  const { t } = fmt;
  const now = useNow(60_000);
  const sources = useFinanceMailSources({ params: { burrow } });
  const connectors = useConnectors({}, { retry: false, staleTime: 60_000 });
  // The connection's address; while it isn't known (or the connection went), the folder Finance reads names it.
  const mailbox = (connectionId: string, folder: string) =>
    connectors.data?.connections.find((c) => c.id === connectionId)?.email ?? folder;
  return (
    <section className={fin.card} data-finance-coming="">
      <div className={fin.ch}>
        <span className={fin.ic}>
          <Icon icon={Mail} size={18} />
        </span>
        <div>
          <h2>{t('fin.ov.coming')}</h2>
          <small>{t('fin.ov.comingLine')}</small>
        </div>
      </div>
      {(sources.data?.sources ?? [])
        .filter((s) => s.enabled)
        .map((s) => (
          <div key={s.id} className={fin.row}>
            <div className={fin.tx}>
              <b>{mailbox(s.connectionId, s.folderName)}</b>
              <small>
                {t('fin.ov.mailLabel', {
                  label: s.folderName,
                  businesses: businessesWords(s.administrationIds, admins, fmt),
                })}
              </small>
              {s.counts.gone ? (
                <small className={fin.warnText} data-mail-gone={s.counts.gone}>
                  {fmt.tp('fin.mail.gone', s.counts.gone)}
                </small>
              ) : null}
            </div>
            <div className={fin.fg}>
              <small className={s.problem ? fin.warnText : undefined}>
                {s.problem
                  ? t('fin.ov.mailProblem')
                  : s.reading
                    ? readingWords(s.reading, fmt)
                    : s.lastSuccessAt
                      ? t('fin.ov.checked', { ago: fmt.ago(s.lastSuccessAt, now) })
                      : t('fin.ov.notChecked')}
              </small>
            </div>
          </div>
        ))}
      <div className={fin.row}>
        <div className={fin.tx}>
          <b>{t('fin.ov.addedByYou')}</b>
          <small>{t('fin.ov.addedLine')}</small>
        </div>
      </div>
    </section>
  );
}
