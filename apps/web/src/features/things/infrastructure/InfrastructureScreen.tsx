import { useRouterState } from '@tanstack/react-router';
import {
  INFRASTRUCTURE_PATH,
  infrastructureAskSubject,
  infrastructureText,
  placeWords,
  thingMark,
} from '@whombat/client';
import { useHomeOverview, useInfrastructure, useMyRole } from '@whombat/client/react';
import type { ChatSubject, InfrastructureNode, InfrastructureView, RecurringProblem } from '@whombat/core';
import { Network, RefreshCw } from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { useSearchUpdate } from '../../../app/routing/navigation';
import { Button } from '../../../components/Button';
import { Icon } from '../../../components/Icon';
import { EmptyNote, ErrorNote, SkeletonRows } from '../../../components/ListState';
import { Modal, ModalClose, ModalTitle } from '../../../components/Modal';
import { StatusMark } from '../../../components/StatusMark';
import { Tabs } from '../../../components/Tabs';
import { useLocaleWords } from '../../../i18n/localeWords';
import { useWebI18n } from '../../../i18n/provider';
import { AskBox } from '../../chats/AskBox';
import { useNow } from '../../messaging/useRoom';
import { PageHead } from '../dashboard/PageHead';
import { PageInPlace } from '../places/ThingPlace';
import things from '../Things.module.css';
import { DependencyMap } from './DependencyMap';
import styles from './Infrastructure.module.css';
import { RecurringProblems } from './RecurringProblems';
import { Risks } from './Risks';

export function InfrastructureScreen({ burrow }: { burrow: string }) {
  // The router also keeps members out. Don't mount either read if the open account changes.
  const viewer = useMyRole(burrow);
  if (!viewer.known || viewer.role !== 'owner') return null;
  return (
    <PageInPlace burrow={burrow} place="servers" selected={INFRASTRUCTURE_PATH}>
      <InfrastructurePage key={burrow} burrow={burrow} />
    </PageInPlace>
  );
}

function InfrastructurePage({ burrow }: { burrow: string }) {
  const { tag } = useWebI18n();
  const T = useLocaleWords(infrastructureText);
  const now = useNow(30_000);
  const { supported, pageData: data, isError, isPaused, isFetching, refetch } = useInfrastructure(burrow);
  const view = supported ? data : undefined;
  const stale = isError || isPaused;
  const refresh = () => void refetch({ cancelRefetch: false });
  return (
    <div className={things.scroll}>
      <div className={things.page} data-page="infrastructure">
        <PageHead
          crumb={{ href: '/servers', label: placeWords(tag).servers.back }}
          name={T.title}
          icon={Network}
          iconTone="plain"
          badge={null}
          facts={
            view ? (
              <time dateTime={view.at} title={T.date(view.at, view.timeZone)}>
                {T.checked(view.at, now, view.timeZone)}
              </time>
            ) : null
          }
          actions={
            view ? (
              <Button
                size="sm"
                className={styles.touch}
                iconStart={<Icon icon={RefreshCw} />}
                disabled={isFetching}
                onClick={refresh}
              >
                {T.refresh}
              </Button>
            ) : null
          }
        />
        {!supported ? (
          <EmptyNote>{T.older}</EmptyNote>
        ) : view ? (
          <InfrastructureTabs burrow={burrow} view={view} now={now} stale={stale} />
        ) : isError || isPaused ? (
          <ErrorNote message={T.failed} retryLabel={T.retry} onRetry={refresh} />
        ) : (
          <section aria-busy="true" aria-label={T.loading}>
            <SkeletonRows count={4} avatarSize={36} />
          </section>
        )}
      </div>
    </div>
  );
}

interface Draft {
  name: string;
  subject: ChatSubject | null;
  fill: { text: string; key: number };
}

function InfrastructureTabs({
  burrow,
  view,
  now,
  stale,
}: {
  burrow: string;
  view: InfrastructureView;
  now: number;
  stale: boolean;
}) {
  const { t } = useWebI18n();
  const T = useLocaleWords(infrastructureText);
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>;
  const update = useSearchUpdate();
  const tab = search.tab === 'problems' || (search.tab === 'risks' && view.risks) ? search.tab : 'map';
  const node = typeof search.node === 'string' && search.node ? search.node : undefined;
  const overview = tab === 'map' && !node;
  const partial = view.partial && !view.gaps?.length;
  const changeTab = (next: 'map' | 'risks' | 'problems') =>
    void update((prev) => ({ ...prev, node: undefined, tab: next === 'map' ? undefined : next }), {
      replace: true,
    });
  const focus = useRef<string | null>(null);
  const choose = (id: string) => {
    focus.current = id;
    void update((prev) => ({ ...prev, node: id, tab: undefined }));
  };

  // Use the same OS, service and custom logos as the Servers and Connections lists.
  const { data: home } = useHomeOverview({ params: { burrow } }, { retry: false });
  const marks = useMemo(
    () => new Map(home?.things.map((thing) => [thing.id, thingMark(thing)])),
    [home?.things],
  );
  // Keep the draft separate from incoming reports so a refresh never replaces someone's edits.
  const [draft, setDraft] = useState<Draft | null>(null);
  const ask = (item: InfrastructureNode | RecurringProblem) => {
    const text = 'occurrences' in item ? T.fixQuestion(item) : T.question(item);
    setDraft({ name: item.name, subject: infrastructureAskSubject(item), fill: { text, key: Date.now() } });
  };
  const byId = useMemo(() => new Map(view.nodes.map((node) => [node.id, node])), [view.nodes]);
  const page = { view, T, marks, byId, choose, ask };
  return (
    <>
      <Tabs<'map' | 'risks' | 'problems'>
        tabs={[
          { key: 'map', label: T.overview },
          ...(view.risks?.length || tab === 'risks' ? [{ key: 'risks' as const, label: T.explore }] : []),
          ...(view.problems.length || tab === 'problems'
            ? [{ key: 'problems' as const, label: T.recurring, meta: view.problems.length || undefined }]
            : []),
        ]}
        value={tab}
        onChange={changeTab}
        label={T.title}
        idPrefix="infrastructure-tab"
        panelId="infrastructure-panel"
        className={things.tabs}
        tabClassName={styles.touch}
      />
      <div
        id="infrastructure-panel"
        role="tabpanel"
        aria-labelledby={`infrastructure-tab-${tab}`}
        className={styles.stack}
      >
        {!overview && (stale || (tab !== 'risks' && partial)) ? (
          <p className={styles.notice} role="status">
            <StatusMark level="needsLook" />
            <span>{stale ? T.stale : T.partial}</span>
          </p>
        ) : null}
        {tab === 'problems' ? (
          <RecurringProblems {...page} now={now} />
        ) : tab === 'risks' ? (
          <Risks {...page} />
        ) : (
          <DependencyMap
            key={node}
            {...page}
            selected={node}
            focus={focus}
            stale={stale}
            onOverview={() => {
              changeTab('map');
              document.getElementById('infrastructure-tab-map')?.focus();
            }}
          />
        )}
      </div>
      {draft ? (
        <Modal
          open
          onOpenChange={(open) => {
            if (!open) setDraft(null);
          }}
        >
          <ModalTitle className={things.dialogTitle}>
            {t('srv.askAboutName', { name: draft.name })}
          </ModalTitle>
          <AskBox burrow={burrow} subject={draft.subject} fill={draft.fill} />
          <div className={things.dialogActions}>
            <ModalClose asChild>
              <Button className={styles.touch}>{t('common.cancel')}</Button>
            </ModalClose>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
