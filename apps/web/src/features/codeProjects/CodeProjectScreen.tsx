/**
 * One project (Whombat docs/decisions/projects-place.md), most urgent first: its head (its name and star, Open in T3
 * Code, Project settings, Start something), how it is doing and why with the assistant's status line, its goal, what
 * needs the person, what is at work by who started it, the roadmap with its queue and what each idea waits for (a
 * Whombat from before it: ideas), what is worth a look, today's numbers, what was done today, what shipped, what the
 * assistant keeps in mind and the settle line, with the assistant's chat beside it. Read again every 20 seconds while
 * open. A Whombat that can't say how a project is doing or keep its goal leaves those out.
 * `/projects/<id>/settings` opens its settings over it, `?start=1` the Start something drawer, `?thread=` a thread of
 * its chat.
 */
import { useQueryClient } from '@tanstack/react-query';
import { endpointKey } from '@whombat/client/query';
import {
  useCodeProject,
  useCodeProjectChat,
  useHandThread,
  useRefreshCodeProjects,
} from '@whombat/client/react';
import type {
  CodeProjectDone,
  CodeProjectIdea,
  CodeProjectResponse,
  CodeProjectsResponse,
  CodeThreadCard,
} from '@whombat/core';
import { api } from '@whombat/core/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useOptionalAppServices } from '../../app/providers';
import { useNavigateHref, useSearchUpdate } from '../../app/routing/navigation';
import { Button, ButtonLink } from '../../components/Button';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { useToast } from '../../components/Toast';
import { AppLink } from '../files/AppLink';
import { requestReplyFocus } from '../messaging/replyFocus';
import { useNow } from '../messaging/useRoom';
import styles from './CodeProjectScreen.module.css';
import { T3Note } from './CodeProjectsScreen';
import { Dot } from './Dot';
import { GoalCard } from './Goal';
import { HealthLine } from './Health';
import { whenOf } from './model';
import { NeedsYouSection } from './NeedsYouSection';
import place from './Place.module.css';
import { ProjectChat, type ProjectChatHandle } from './ProjectChat';
import { ProjectMemory } from './ProjectMemory';
import { ProjectSettingsDrawer } from './ProjectSettingsDrawer';
import { type PlaceWords, ProjectTile, pressFailed, SectionHead, usePlaceWords } from './parts';
import { Roadmap } from './Roadmap';
import { SettleLine } from './SettleLine';
import { ShippingHistory } from './ShippingHistory';
import { Signals } from './Signals';
import { StarButton } from './StarButton';
import { StartDrawer, type StartKind } from './StartDrawer';
import { TodayTiles } from './TodayTiles';
import { canStart, useStartIdea } from './useStartIdea';
import { atWorkCount, WorkCards } from './WorkCards';

export interface CodeProjectScreenProps {
  burrow: string;
  /** The code project (`cdp_…`). */
  id: string;
  /** Its settings drawer is open (`/projects/<id>/settings`). */
  settings: boolean;
  /** A thread of its chat open beside it. */
  thread: string | null;
  /** The Start something drawer is open. */
  start: boolean;
}

export function CodeProjectScreen({ burrow, id, settings, thread, start }: CodeProjectScreenProps) {
  const w = usePlaceWords(burrow);
  const { t } = w;
  const page = useCodeProject(burrow, id);
  const qc = useQueryClient();
  // Read the cached list once (no subscription) so the heading renders immediately before `codeProjects.get` returns.
  const cachedProject = useMemo(
    () =>
      qc
        .getQueryData<CodeProjectsResponse>(endpointKey(api.codeProjects.list, { params: { burrow } }))
        ?.projects.find((p) => p.project.id === id)?.project ?? null,
    [qc, burrow, id],
  );
  const openTiming = useOptionalAppServices()?.openTiming;
  useEffect(() => {
    if (page.data) openTiming?.mark('content');
  }, [page.data, openTiming]);

  if (!page.data) {
    const gone = (page.error as { status?: number } | null)?.status === 404;
    if (!page.error && cachedProject) {
      return (
        <div className={styles.split} data-screen="project" data-code-project={id}>
          <div className={styles.pcol}>
            <AppLink href="/projects" className={styles.back}>
              {t('cp.back')}
            </AppLink>
            <div className={styles.ph}>
              <ProjectTile name={cachedProject.name} size="lg" />
              <div className={styles.names}>
                <h1 className={styles.h1}>{cachedProject.name}</h1>
                {cachedProject.repo || cachedProject.alsoIn.length ? (
                  <div className={place.repo}>
                    {[
                      cachedProject.repo,
                      cachedProject.alsoIn.length
                        ? t('cp.card.alsoIn', { names: cachedProject.alsoIn.join(', ') })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </div>
                ) : null}
              </div>
            </div>
            <SkeletonRows count={5} />
          </div>
        </div>
      );
    }
    return (
      <div className={place.page} data-screen="project">
        <AppLink href="/projects" className={styles.back}>
          {t('cp.back')}
        </AppLink>
        {page.error ? (
          gone ? (
            <p className={place.note}>{t('cp.notFound')}</p>
          ) : (
            <ErrorNote
              message={t('cp.loadFailed')}
              onRetry={() => void page.refetch()}
              retryLabel={t('cp.tryAgain')}
            />
          )
        ) : (
          <SkeletonRows count={5} />
        )}
      </div>
    );
  }
  return (
    <ProjectPage
      burrow={burrow}
      id={id}
      data={page.data}
      words={w}
      settings={settings}
      thread={thread}
      start={start}
    />
  );
}

function ProjectPage({
  burrow,
  id,
  data,
  words,
  settings,
  thread,
  start,
}: {
  burrow: string;
  id: string;
  data: CodeProjectResponse;
  words: PlaceWords;
  settings: boolean;
  thread: string | null;
  start: boolean;
}) {
  const { t } = words;
  const { project, today, work } = data;
  const toast = useToast();
  const navigateHref = useNavigateHref();
  const updateSearch = useSearchUpdate();
  const refresh = useRefreshCodeProjects();
  const chat = useRef<ProjectChatHandle>(null);
  const makeChat = useCodeProjectChat(burrow, id);
  const hand = useHandThread(burrow, id);
  const [handing, setHanding] = useState<string | null>(null);
  const pageHref = `/projects/${encodeURIComponent(id)}`;

  const ensureChat = async (): Promise<string> =>
    data.chat.conversationId ?? (await makeChat.mutateAsync()).conversationId;

  const onHand = async (card: Pick<CodeThreadCard, 'threadId' | 'title'>, handed: boolean) => {
    setHanding(card.threadId);
    try {
      await hand.mutateAsync({ threadId: card.threadId, handed });
      toast.show(handed ? t('cp.work.handed') : t('cp.work.takenBack'));
    } catch (err) {
      toast.show(pressFailed(err, t('cp.failed')));
    } finally {
      setHanding(null);
    }
  };

  const openThread = (rootId: string | null) =>
    void updateSearch((s) => ({ ...s, thread: rootId ?? undefined }), { replace: !rootId });
  const setStart = (open: boolean) => void updateSearch((s) => ({ ...s, start: open ? 1 : undefined }));
  const openSettings = () => navigateHref(`${pageHref}/settings${thread ? `?thread=${thread}` : ''}`);
  const closeSettings = () => navigateHref(`${pageHref}${thread ? `?thread=${thread}` : ''}`);

  const startWithAssistant = (kind: StartKind) => {
    setStart(false);
    chat.current?.draft(
      t(kind === 'idea' ? 'cp.chip.ideaDraft' : kind === 'job' ? 'cp.chip.jobDraft' : 'cp.chip.bigDraft'),
    );
  };

  const talkAboutIdea = (idea: CodeProjectIdea) => {
    if (idea.rootId && idea.conversationId === data.chat.conversationId) {
      requestReplyFocus(idea.rootId);
      openThread(idea.rootId);
    } else chat.current?.draft(t('cp.talk.draft', { work: idea.title }));
  };
  const draftInChat = (text: string) => chat.current?.draft(text);

  const asks = data.needsYou.inbox.length + data.needsYou.asks.length;
  const busy = atWorkCount(work);
  const dot = asks > 0 ? 'wait' : busy > 0 ? 'work' : 'idle';

  return (
    <div className={styles.split} data-screen="project" data-code-project={id}>
      <div className={styles.pcol}>
        <AppLink href="/projects" className={styles.back}>
          {t('cp.back')}
        </AppLink>
        <div className={styles.ph}>
          <ProjectTile name={project.name} size="lg" />
          <div className={styles.names}>
            <div className={styles.nameRow}>
              <h1 className={styles.h1}>{project.name}</h1>
              <StarButton burrow={burrow} project={project} words={words} announce />
            </div>
            {project.repo || project.alsoIn.length ? (
              <div className={place.repo}>
                {[
                  project.repo,
                  project.alsoIn.length ? t('cp.card.alsoIn', { names: project.alsoIn.join(', ') }) : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
              </div>
            ) : null}
          </div>
          <span className={styles.spacer} />
          <div className={styles.headActs}>
            {project.url ? (
              <ButtonLink size="sm" href={project.url} target="_blank" rel="noreferrer">
                {t('cp.openInT3')}
              </ButtonLink>
            ) : null}
            <Button size="sm" title={t('cp.settingsHint', { name: project.name })} onClick={openSettings}>
              {t('cp.settings')}
            </Button>
            <Button size="sm" variant="primary" onClick={() => setStart(true)}>
              {t('cp.start')}
            </Button>
          </div>
        </div>
        <T3Note state={data.t3} words={words} />
        <div className={styles.summary}>
          {data.health ? <HealthLine health={data.health} words={words} /> : null}
          <div className={styles.status}>
            <Dot dot={dot} className={styles.statusDot} />
            <span>{data.line ?? t('cp.calmLine')}</span>
          </div>
        </div>
        {data.board && data.board.goal !== undefined ? (
          <GoalCard
            burrow={burrow}
            codeProjectId={id}
            board={data.board}
            today={today.day}
            timeZone={today.timeZone}
            words={words}
          />
        ) : null}
        <NeedsYouSection
          burrow={burrow}
          codeProjectId={id}
          inbox={data.needsYou.inbox}
          asks={data.needsYou.asks}
          words={words}
          onTalk={(text) => chat.current?.draft(text)}
          onHand={onHand}
          handing={handing}
        />
        <WorkCards
          burrow={burrow}
          project={project}
          work={work}
          timeZone={today.timeZone}
          words={words}
          onHand={onHand}
          handing={handing}
          onPressed={refresh}
          onOpenThread={openThread}
        />
        {data.board ? (
          <>
            <Roadmap
              burrow={burrow}
              codeProjectId={id}
              board={data.board}
              ideas={data.ideas}
              work={work}
              words={words}
              timeZone={today.timeZone}
              onTalk={talkAboutIdea}
              onStarted={refresh}
            />
            <Signals signals={data.board.signals} words={words} onTalk={draftInChat} />
          </>
        ) : (
          <Ideas
            burrow={burrow}
            ideas={data.ideas}
            words={words}
            timeZone={today.timeZone}
            onTalk={talkAboutIdea}
            onStarted={refresh}
          />
        )}
        <section aria-labelledby="cp-today">
          <SectionHead id="cp-today">{t('cp.today')}</SectionHead>
          <TodayTiles burrow={burrow} today={today} codeProjectId={id} />
        </section>
        <DoneToday
          // With the roadmap, Shipped lists what landed, reached Beta or finished; here only what was settled.
          done={data.board?.history.length ? data.done.filter((d) => d.kind === 'settled') : data.done}
          words={words}
          timeZone={today.timeZone}
        />
        {data.board ? (
          <>
            <ShippingHistory
              history={data.board.history}
              words={words}
              timeZone={today.timeZone}
              onReport={draftInChat}
            />
            <ProjectMemory burrow={burrow} codeProjectId={id} board={data.board} words={words} />
          </>
        ) : null}
        <SettleLine burrow={burrow} settle={data.settle} timeZone={today.timeZone} />
      </div>
      <ProjectChat
        ref={chat}
        burrow={burrow}
        project={project}
        conversationId={data.chat.conversationId}
        ensureChat={ensureChat}
        thread={thread}
        onCloseThread={() => openThread(null)}
        onPrompts={() => setStart(true)}
      />
      <StartDrawer
        burrow={burrow}
        project={project}
        open={start}
        onOpenChange={setStart}
        ensureChat={ensureChat}
        onStartWithAssistant={startWithAssistant}
        onOpenSettings={() => {
          setStart(false);
          openSettings();
        }}
        onStarted={refresh}
      />
      <ProjectSettingsDrawer
        burrow={burrow}
        project={project}
        open={settings}
        onOpenChange={(open) => (open ? openSettings() : closeSettings())}
      />
    </div>
  );
}

/** Ideas (a Whombat without the roadmap): the assistant's projects still a discussion; Go once the plan is drafted. */
function Ideas({
  burrow,
  ideas,
  words,
  timeZone,
  onTalk,
  onStarted,
}: {
  burrow: string;
  ideas: readonly CodeProjectIdea[];
  words: PlaceWords;
  timeZone: string;
  onTalk: (idea: CodeProjectIdea) => void;
  onStarted: () => void;
}) {
  const { t, locale } = words;
  const now = useNow(60_000);
  const { go, going } = useStartIdea(burrow, words, onStarted);
  if (!ideas.length) return null;

  return (
    <section aria-labelledby="cp-ideas">
      <SectionHead id="cp-ideas">{t('cp.ideas.title', { n: ideas.length })}</SectionHead>
      {ideas.map((idea) => (
        <div key={idea.projectId} className={styles.idea} data-idea={idea.projectId}>
          <span className={styles.bulb} aria-hidden="true" />
          <div className={styles.ideaText}>
            <div className={styles.it}>{idea.title}</div>
            <div className={styles.im}>
              {idea.drafted
                ? t('cp.idea.ready', { when: whenOf(idea.at, timeZone, locale, now) })
                : t('cp.idea.new')}
            </div>
          </div>
          <Button size="sm" onClick={() => onTalk(idea)}>
            {t('cp.idea.talk')}
          </Button>
          {canStart(idea) ? (
            <Button
              size="sm"
              variant="primary"
              disabled={going === idea.projectId}
              onClick={() => void go(idea)}
            >
              {t('cp.idea.go')}
            </Button>
          ) : null}
        </div>
      ))}
    </section>
  );
}

/** Done today: what landed, reached Beta, finished or was settled. */
function DoneToday({
  done,
  words,
  timeZone,
}: {
  done: readonly CodeProjectDone[];
  words: PlaceWords;
  timeZone: string;
}) {
  const { t, locale } = words;
  const now = useNow(60_000);
  if (!done.length) return null;
  return (
    <section aria-labelledby="cp-done">
      <SectionHead id="cp-done">{t('cp.done.title')}</SectionHead>
      <ul className={styles.done}>
        {done.map((d) => (
          <li key={`${d.kind}:${d.at}:${d.title}`}>
            <span className={styles.ok} aria-hidden="true">
              ✓
            </span>
            <span className={styles.doneTitle}>
              {d.url ? (
                <a href={d.url} target="_blank" rel="noreferrer" className={styles.doneLink}>
                  {d.title}
                </a>
              ) : (
                d.title
              )}
            </span>
            <span className={styles.m}>
              {t(`cp.done.${d.kind}`, { time: whenOf(d.at, timeZone, locale, now) })}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
