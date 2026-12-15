/**
 * At work on a project (Whombat docs/decisions/projects-place.md): every piece of work in the repository, wherever it
 * started, each with the one button that is the person's own — Pause or Carry on for the assistant's projects, Take back
 * for a thread they handed over, Hand to the assistant for their own, a job started in the project chat opens its thread
 * beside the page, and a link for work that stays in Chat. More of the person's own threads than eight fold into one
 * row.
 */
import {
  chatLinkPath,
  chatLinkTarget,
  handoffMinutes,
  ownCardsShown,
  projectCard,
  projectWorkWords,
} from '@whombat/client';
import { useChannels, useChatRooms, useProjectControl } from '@whombat/client/react';
import {
  CODE_OWN_CARDS_MAX,
  type CodeChatWork,
  type CodeProjectRef,
  type CodeProjectWork,
  type CodeThreadCard,
  type ProjectWork,
} from '@whombat/core';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { type ReactNode, useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { AppLink } from '../files/AppLink';
import { useNow } from '../messaging/useRoom';
import { Dot } from './Dot';
import { clockOf, countWord } from './model';
import place from './Place.module.css';
import { LightWayRow, OutLink, type PlaceWords, ProjectWayRow, pressFailed, SectionHead } from './parts';
import styles from './WorkCards.module.css';

/** How many pieces of work the At work head counts. */
export function atWorkCount(work: CodeProjectWork): number {
  const own = ownCardsShown(work.own, work.ownMore, CODE_OWN_CARDS_MAX, work.handed);
  return work.dusty.length + work.handed.length + own.cards.length + own.folded + work.chat.length;
}

export interface WorkCardsProps {
  burrow: string;
  project: CodeProjectRef;
  work: CodeProjectWork;
  timeZone: string;
  words: PlaceWords;
  /** Hand a thread to the assistant (`true`) or take it back. */
  onHand: (thread: CodeThreadCard, handed: boolean) => Promise<void>;
  /** The thread being handed or taken back now. */
  handing: string | null;
  /** After Pause or Carry on: the page reads itself again. */
  onPressed: () => void;
  /** Open a thread of the project chat beside the page. */
  onOpenThread: (rootId: string) => void;
}

export function WorkCards({
  burrow,
  project,
  work,
  timeZone,
  words,
  onHand,
  handing,
  onPressed,
  onOpenThread,
}: WorkCardsProps) {
  const { t, tp } = words;
  const own = ownCardsShown(work.own, work.ownMore, CODE_OWN_CARDS_MAX, work.handed);
  const n = atWorkCount(work);
  if (n === 0) return null;
  const childrenOf = (threadId: string) => work.own.filter((c) => c.parentThreadId === threadId);
  return (
    <section aria-labelledby="cp-at-work">
      <SectionHead id="cp-at-work">{t('cp.work.title', { n })}</SectionHead>
      {work.dusty.map((p) => (
        <DustyCard key={p.id} burrow={burrow} work={p} words={words} onPressed={onPressed} />
      ))}
      {work.handed.map((c) => (
        <ThreadCard
          key={c.threadId}
          card={c}
          beta={project.beta}
          timeZone={timeZone}
          words={words}
          under={childrenOf(c.threadId)}
          busy={handing === c.threadId}
          onHand={onHand}
        />
      ))}
      {own.cards.map((c) => (
        <ThreadCard
          key={c.threadId}
          card={c}
          beta={project.beta}
          timeZone={timeZone}
          words={words}
          under={childrenOf(c.threadId)}
          busy={handing === c.threadId}
          onHand={onHand}
        />
      ))}
      {own.folded > 0 ? (
        <div className={styles.fold} data-own-fold="">
          <Dot dot="work" />
          <span>
            {tp('cp.work.moreOwn', own.folded, { countWord: countWord(t('cp.numbers'), own.folded) })}
          </span>
          {project.url ? (
            <OutLink href={project.url} className={place.link}>
              {t('cp.work.seeInT3')}
            </OutLink>
          ) : null}
        </div>
      ) : null}
      {work.chat.map((c) => (
        <ChatWorkCard
          key={`${c.conversationId}:${c.rootId ?? c.title}`}
          burrow={burrow}
          work={c}
          beta={project.beta}
          words={words}
          onOpenThread={onOpenThread}
        />
      ))}
    </section>
  );
}

/** A card's frame: the head that folds it open, the way row, who it is by with its button, and what opens. */
function Card({
  title,
  dot,
  now,
  meta,
  way,
  origin,
  dusty = false,
  by,
  action,
  open,
  label,
}: {
  title: string;
  dot: 'work' | 'wait' | 'idle';
  now: string | null;
  meta: string | null;
  way: ReactNode;
  origin: string;
  dusty?: boolean;
  by: string;
  action: ReactNode;
  /** What shows when it is opened; null: it doesn't open. */
  open: ReactNode | null;
  label: string;
}) {
  const [opened, setOpened] = useState(false);
  const openId = useId();
  const head = (
    <>
      <Dot dot={dot} className={styles.dot} />
      <div className={styles.text}>
        <div className={styles.wt}>{title}</div>
        {now ? <div className={styles.wn}>{now}</div> : null}
        {meta ? <div className={styles.wm}>{meta}</div> : null}
      </div>
    </>
  );
  return (
    <article className={styles.wc} aria-label={label} data-work-card="">
      {open ? (
        <button
          type="button"
          className={styles.wtop}
          aria-expanded={opened}
          aria-controls={opened ? openId : undefined}
          onClick={() => setOpened(!opened)}
        >
          {head}
          <Icon icon={opened ? ChevronUp : ChevronDown} size={16} className={styles.chev} />
        </button>
      ) : (
        <div className={styles.wtop}>{head}</div>
      )}
      {way}
      <div className={styles.byrow}>
        <div className={styles.by}>
          <span className={cx(styles.origin, dusty && styles.originDusty)}>{origin}</span>
          {by}
        </div>
        {action}
      </div>
      {open && opened ? (
        <div className={styles.open} id={openId}>
          {open}
        </div>
      ) : null}
    </article>
  );
}

/** One of the assistant's own projects: as its card in a thread shows it, with Pause or Carry on. */
function DustyCard({
  burrow,
  work,
  words,
  onPressed,
}: {
  burrow: string;
  work: ProjectWork;
  words: PlaceWords;
  onPressed: () => void;
}) {
  const { t, tag, assistant } = words;
  const now = useNow(30_000);
  const toast = useToast();
  const control = useProjectControl(burrow, work.conversationId);
  const view = projectCard(work, now, tag, assistant);
  const paused = work.state === 'paused';
  const dot = paused ? 'idle' : work.needsYou ? 'wait' : 'work';
  const press = (action: 'pause' | 'resume') => {
    // Carry on says which pause it ends, so a second press after it stopped again does nothing twice.
    const body = {
      projectId: work.id,
      action,
      ...(action === 'resume' && work.pausedAt ? { pausedAt: work.pausedAt } : {}),
    };
    control.mutateAsync(body).then(
      (r) => {
        if (r.status !== 'ok') toast.show(pressFailed({ outcome: r }, t('cp.failed')));
        onPressed();
      },
      (err: unknown) => toast.show(pressFailed(err, t('cp.failed'))),
    );
  };
  const action = view.control ? (
    <Button
      size="sm"
      className={place.small}
      disabled={control.isPending}
      onClick={() => press(view.control?.action ?? 'pause')}
    >
      {view.control.action === 'resume' ? t('cp.work.carryOn') : t('cp.work.pause')}
    </Button>
  ) : null;
  const tasks = view.tasks;
  const thread = view.thread;
  // Its subagents and background commands still at work, under the thread as the project's card in Chat shows them.
  const helpers = view.helpers;
  // The head counts threads: the one at work and its subagents, not its background commands.
  const threads = (thread ? 1 : 0) + helpers.filter((h) => h.kind === 'subagent').length;
  const open =
    tasks || thread || helpers.length ? (
      <>
        {tasks ? (
          <ul className={styles.tasks}>
            {tasks.map((task) => (
              <li
                key={task.text}
                className={cx(
                  task.state === 'done' && styles.taskDone,
                  task.state === 'now' && styles.taskNow,
                )}
                aria-label={task.spoken}
              >
                <span className={styles.mark} aria-hidden="true" />
                {task.text}
              </li>
            ))}
          </ul>
        ) : null}
        {thread || helpers.length ? (
          <>
            {threads > 0 ? (
              <div className={styles.hood}>{words.tp('cp.work.under', threads, { n: threads })}</div>
            ) : null}
            {thread ? (
              <div className={styles.thr}>
                <Dot dot={work.live ? 'work' : 'idle'} size="sm" />
                <span className={styles.nm}>{thread.title}</span>
                <span className={styles.mt}>{[thread.model, thread.role].filter(Boolean).join(' ')}</span>
                {thread.url ? (
                  <OutLink href={thread.url} className={place.link}>
                    {t('cp.work.openThread')}
                  </OutLink>
                ) : null}
              </div>
            ) : null}
            {helpers.map((h, i) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: two helpers may do the same thing
                key={`${i}:${h.title}`}
                className={styles.thr}
                data-work-helper={h.kind}
              >
                <Dot dot="work" size="sm" />
                <span className={styles.nm}>{h.title}</span>
                <span className={styles.mt}>
                  {[h.kind === 'shell' ? projectWorkWords(tag).background : null, h.time]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </div>
            ))}
          </>
        ) : null}
      </>
    ) : null;
  return (
    <Card
      label={work.title}
      title={work.title}
      dot={dot}
      now={paused ? (view.pausedLine ?? view.headline) : view.headline}
      meta={view.sub || null}
      way={
        <ProjectWayRow
          items={paused ? null : view.way}
          planning={!paused && !work.phase ? t('cp.work.planning') : null}
        />
      }
      origin={t('cp.origin.dusty')}
      dusty
      by={t('cp.by.dusty')}
      action={action}
      open={open}
    />
  );
}

const STATUS_DOT = { working: 'work', waiting: 'wait', idle: 'idle', failed: 'idle' } as const;

/** A thread handed over, or one of the person's own, with the threads other agents started under it. */
function ThreadCard({
  card,
  beta,
  timeZone,
  words,
  under,
  busy,
  onHand,
}: {
  card: CodeThreadCard;
  beta: boolean;
  timeZone: string;
  words: PlaceWords;
  under: CodeThreadCard[];
  busy: boolean;
  onHand: (thread: CodeThreadCard, handed: boolean) => Promise<void>;
}) {
  const { t, tp } = words;
  const now = useNow(60_000);
  const handed = card.state === 'handed';
  const since = Date.parse(card.since);
  const meta = [
    card.program,
    card.pullRequest ? t('cp.work.pr', { n: card.pullRequest.number }) : null,
    Number.isNaN(since) ? null : handoffMinutes(since, now),
  ]
    .filter(Boolean)
    .join(' · ');
  const action = handed ? (
    <Button size="sm" className={place.small} disabled={busy} onClick={() => void onHand(card, false)}>
      {t('cp.work.takeBack')}
    </Button>
  ) : (
    <Button
      size="sm"
      variant="primary"
      className={place.small}
      disabled={busy}
      onClick={() => void onHand(card, true)}
    >
      {t('cp.work.hand')}
    </Button>
  );
  const rows = [card, ...under];
  const open = (
    <>
      <div className={styles.hood}>{tp('cp.work.under', rows.length, { n: rows.length })}</div>
      {rows.map((r) => (
        <div key={r.threadId} className={styles.thr}>
          <Dot dot={STATUS_DOT[r.status]} size="sm" />
          <span className={styles.nm}>{r.title}</span>
          <span className={styles.mt}>
            {[r.program, t(`cp.status.${r.status}`)].filter(Boolean).join(' · ')}
          </span>
          {r.url ? (
            <OutLink href={r.url} className={place.link}>
              {t('cp.work.openThread')}
            </OutLink>
          ) : null}
        </div>
      ))}
    </>
  );
  return (
    <Card
      label={card.title}
      title={card.title}
      dot={STATUS_DOT[card.status]}
      now={card.activity ?? t(`cp.status.${card.status}`)}
      meta={meta || null}
      way={<LightWayRow stage={card.stage} beta={beta} />}
      origin={handed ? t('cp.origin.handed') : t('cp.origin.own')}
      by={
        handed ? t('cp.by.handed', { time: clockOf(card.handedAt ?? card.since, timeZone) }) : t('cp.by.own')
      }
      action={action}
      open={open}
    />
  );
}

/**
 * A job started in a chat on this project. One started in the project chat (a job, `/code`) is the assistant's work
 * here and opens its thread beside the page; one started in Chat or a channel stays there, so its card links there.
 */
function ChatWorkCard({
  burrow,
  work,
  beta,
  words,
  onOpenThread,
}: {
  burrow: string;
  work: CodeChatWork;
  beta: boolean;
  words: PlaceWords;
  onOpenThread: (rootId: string) => void;
}) {
  const { t } = words;
  const here = work.inProject === true;
  const card = {
    label: work.title,
    title: work.title,
    dot: work.needsYou ? 'wait' : work.live ? 'work' : 'idle',
    now: work.label,
    meta: null,
    way: work.stage ? <LightWayRow stage={work.stage} beta={beta} /> : null,
    open: null,
  } as const;
  if (here) {
    const rootId = work.rootId;
    return (
      <Card
        {...card}
        origin={t('cp.origin.dusty')}
        dusty
        by={t('cp.by.dusty')}
        action={
          rootId ? (
            <button
              type="button"
              className={cx(place.link, place.linkButton)}
              data-work-thread={rootId}
              onClick={() => onOpenThread(rootId)}
            >
              {t('cp.work.openHere')}
            </button>
          ) : null
        }
      />
    );
  }
  return <ElsewhereCard burrow={burrow} work={work} words={words} card={card} />;
}

/** A job started in Chat or a channel: its card links to its thread there. */
function ElsewhereCard({
  burrow,
  work,
  words,
  card,
}: {
  burrow: string;
  work: CodeChatWork;
  words: PlaceWords;
  card: Omit<Parameters<typeof Card>[0], 'origin' | 'by' | 'action' | 'dusty'>;
}) {
  const { t } = words;
  const rooms = useChatRooms(burrow);
  const channels = useChannels(burrow).data?.channels ?? null;
  const href = chatLinkPath(
    chatLinkTarget({ rooms, channels, member: false, id: work.conversationId, thread: work.rootId }),
  );
  return (
    <Card
      {...card}
      origin={t('cp.origin.chat')}
      by={t('cp.by.chat')}
      action={
        <AppLink href={href} className={place.link}>
          {t('cp.work.openInChat')}
        </AppLink>
      }
    />
  );
}
