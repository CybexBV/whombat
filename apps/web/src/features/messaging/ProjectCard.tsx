/**
 * A software project Whombat runs from this thread (Whombat docs/decisions/projects.md), pinned on top of the thread
 * under its head, so the chat with the assistant runs below it with nothing between the last message and the reply
 * box. Folded it is one line (what is being done now); open it shows the step, who works on it, their task list, the
 * helpers and checks still at work, what comes next and a way to the plan. It has none of a job's controls: the
 * project's threads are Whombat's to drive, and the person pauses a project by telling the assistant.
 */
import {
  handoffMinutes,
  handoffWords,
  type ProjectCardView,
  projectCard,
  projectTone,
  projectWorkWords,
} from '@whombat/client';
import type { Message, ProjectWork } from '@whombat/core';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, X } from 'lucide-react';
import { useId, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { currentLocale } from '../../i18n/provider';
import job from './JobView.module.css';
import styles from './ProjectCard.module.css';
import { useTicker } from './useRoom';

const DOT_TONE = { live: 'live', warn: 'warn', calm: 'quiet' } as const;

/** Open by default on a screen at least this wide; folded to one line on a narrower one. */
const OPEN_FROM = 900;

const storeKey = (rootId: string) => `wb.projectWork.${rootId}`;

/** The person's own choice for this thread's block: open, folded, or null when they never chose. */
function readOpen(rootId: string): boolean | null {
  try {
    const v = localStorage.getItem(storeKey(rootId));
    return v === 'open' ? true : v === 'folded' ? false : null;
  } catch {
    return null;
  }
}

function writeOpen(rootId: string, open: boolean) {
  try {
    localStorage.setItem(storeKey(rootId), open ? 'open' : 'folded');
  } catch {
    // Storage can be off (a private window): the block still opens and folds, it just isn't remembered.
  }
}

function wideScreen(): boolean {
  try {
    return typeof window === 'undefined' || window.innerWidth >= OPEN_FROM;
  } catch {
    return true;
  }
}

/** The project's plan card among the thread's loaded messages: where “All steps” goes. */
function planMessage(messages: readonly Message[], planId: string | null): string | null {
  if (!planId) return null;
  const m = messages.find((x) => x.card?.kind === 'plan' && x.card.plan.id === planId);
  return m?.id ?? null;
}

/**
 * The projects of a thread on top of it, one block each. `show` scrolls the thread to a message and highlights it; the
 * plan's card has to be among `messages` (the loaded ones) for “All steps” to show.
 */
export function ProjectWorks({
  works,
  agent,
  messages,
  show,
}: {
  works: readonly ProjectWork[];
  agent: string | null;
  messages: readonly Message[];
  show: (messageId: string) => void;
}) {
  if (!works.length) return null;
  return (
    <div className={styles.stack} data-project-works="">
      {works.map((w) => {
        const plan = planMessage(messages, w.planId ?? null);
        return <ProjectCard key={w.id} work={w} agent={agent} onAllSteps={plan ? () => show(plan) : null} />;
      })}
    </div>
  );
}

export function ProjectCard({
  work,
  agent = null,
  onAllSteps = null,
}: {
  work: ProjectWork;
  /** The assistant's name, for what to tell it when the project waits for the person. */
  agent?: string | null;
  /** Scrolls the thread to the project's plan card; null when that card isn't loaded. */
  onAllSteps?: (() => void) | null;
}) {
  const locale = currentLocale();
  const words = projectWorkWords(locale);
  // Only a builder or reviewer at work makes the block tick: not a step waiting for its checks, the day's limit or Beta.
  const now = useTicker(projectTone(work) === 'live', 30_000);
  const view = projectCard(work, now, locale, agent);
  // Remembered per thread (a project without one: per project).
  const place = work.rootId ?? work.id;
  const [open, setOpen] = useState(() => readOpen(place) ?? wideScreen());
  const bodyId = useId();
  const toggle = () => {
    setOpen(!open);
    writeOpen(place, !open);
  };
  const clock = view.since !== null ? handoffMinutes(view.since, now) : null;
  const stepHead = [view.stepLine, view.stepTitle].filter(Boolean).join(' · ') || view.title;
  return (
    <section
      className={styles.block}
      data-project-card={work.state}
      data-tone={view.tone}
      data-open={open ? '' : undefined}
      aria-label={view.title}
    >
      <button
        type="button"
        className={styles.head}
        aria-expanded={open}
        aria-controls={bodyId}
        title={open ? words.hide : words.show}
        onClick={toggle}
        data-project-toggle=""
      >
        <Mark tone={view.tone} />
        <span className={styles.lines}>
          {open ? (
            <>
              <span className={styles.line1}>{stepHead}</span>
              {(view.label || clock) && (
                <span className={styles.line2}>
                  {view.label}
                  {view.label && clock && ' · '}
                  {clock && <span data-project-clock="">{clock}</span>}
                </span>
              )}
            </>
          ) : (
            <>
              <span className={cx(styles.line1, view.tone === 'warn' && styles.wrap)}>{view.headline}</span>
              {view.sub && <span className={styles.line2}>{view.sub}</span>}
            </>
          )}
        </span>
        <span className={styles.chevron} aria-hidden="true">
          <Icon icon={ChevronDown} size={16} />
        </span>
      </button>
      {/* What is being done now, said once when it changes: the list under it would be too much every few seconds. */}
      <p className={styles.srOnly} role="status">
        {view.headline}
      </p>
      <div id={bodyId} className={styles.body} hidden={!open} data-project-body="">
        {open && <Body view={view} words={words} locale={locale} onAllSteps={onAllSteps} next={work.next} />}
      </div>
    </section>
  );
}

function Mark({ tone }: { tone: ProjectCardView['tone'] }) {
  if (tone === 'warn') return <span className={styles.diamond} aria-hidden="true" />;
  return <span className={job.liveDot} data-tone={DOT_TONE[tone]} aria-hidden="true" />;
}

function Body({
  view,
  words,
  locale,
  onAllSteps,
  next,
}: {
  view: ProjectCardView;
  words: ReturnType<typeof projectWorkWords>;
  locale: string | undefined;
  onAllSteps: (() => void) | null;
  next: ProjectWork['next'];
}) {
  // While GitHub's checks run nobody works on the step: the checks say what it waits for.
  const thread = view.checks ? null : view.thread;
  const showActivity = !view.tasks && !view.checks && !!view.activity && view.tone !== 'warn';
  return (
    <>
      {thread && (
        <p className={styles.who} data-project-thread={thread.title}>
          {thread.maker && <span className={job.makerDot} data-maker={thread.maker} aria-hidden="true" />}
          <span className={styles.role}>{thread.role}</span>
          {thread.model && (
            <span className={styles.model} title={thread.program ?? thread.model}>
              {thread.model}
            </span>
          )}
          {thread.url && (
            <a
              className={styles.link}
              href={thread.url}
              target="_blank"
              rel="noopener noreferrer"
              title={thread.title}
              data-project-open=""
            >
              {handoffWords(locale).openInT3Code}
              <Icon icon={ArrowUpRight} size={13} />
            </a>
          )}
        </p>
      )}
      {view.tasks && (
        <ul className={styles.rows} data-project-tasks="">
          {view.tasks.map((t, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a task list can repeat a line, and is never reordered
              key={`${i}:${t.text}`}
              className={styles.row}
              data-state={t.state}
              data-project-task={t.state}
            >
              <span className={styles.mark} aria-hidden="true">
                {t.state === 'done' && <Icon icon={Check} size={9} strokeWidth={3} absoluteStrokeWidth />}
              </span>
              <span className={styles.text} aria-hidden="true">
                {t.text}
              </span>
              <span className={styles.right} aria-hidden="true">
                {t.state === 'now' ? words.task.now : null}
              </span>
              <span className={styles.srOnly}>{t.spoken}</span>
            </li>
          ))}
        </ul>
      )}
      {view.helpers.length > 0 && (
        <ul className={styles.rows} data-project-helpers="">
          {view.helpers.map((h, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: two helpers may do the same thing
              key={`${i}:${h.title}`}
              className={styles.row}
              data-state={h.kind === 'shell' ? 'shell' : 'subagent'}
              data-project-helper={h.kind}
            >
              <span className={styles.mark} aria-hidden="true" />
              <span className={styles.text}>
                {h.title}
                {h.kind === 'shell' && <span className={styles.aside}> · {words.background}</span>}
              </span>
              <span className={styles.right}>{h.time}</span>
            </li>
          ))}
        </ul>
      )}
      {view.checks && (
        <ul className={styles.rows} data-project-checks="">
          {view.checks.map((c, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: GitHub can list a check twice
              key={`${i}:${c.name}`}
              className={styles.row}
              data-state={`check-${c.state}`}
              data-project-check={c.state}
            >
              <span className={styles.mark} aria-hidden="true">
                {c.state === 'passed' && <Icon icon={Check} size={9} strokeWidth={3} absoluteStrokeWidth />}
                {c.state === 'failed' && <Icon icon={X} size={9} strokeWidth={3} absoluteStrokeWidth />}
              </span>
              <span className={styles.text}>{c.name}</span>
              <span className={styles.right}>{c.word}</span>
            </li>
          ))}
        </ul>
      )}
      {showActivity && (
        <p className={styles.activity}>
          <span
            className={job.liveDot}
            data-tone={view.tone === 'live' ? 'live' : 'quiet'}
            aria-hidden="true"
          />
          <span className={styles.activityText}>{view.activity}</span>
          {view.ago && <span className={styles.ago}>· {view.ago}</span>}
        </p>
      )}
      {view.waiting && (
        <p className={styles.waiting} data-tone={view.tone}>
          {view.waiting}
        </p>
      )}
      {view.after && <p className={styles.then}>{view.after}</p>}
      {(view.next || onAllSteps) && (
        <div className={styles.foot}>
          {view.next ? <NextLine line={view.next} title={next?.title ?? null} /> : <span />}
          {onAllSteps && (
            <button type="button" className={styles.allSteps} onClick={onAllSteps} data-project-all-steps="">
              {words.allSteps}
              <Icon icon={ChevronRight} size={13} />
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** “Next: Time limits for guests”, the step's title in the ink of the rest of the block. */
function NextLine({ line, title }: { line: string; title: string | null }) {
  const at = title ? line.lastIndexOf(title) : -1;
  if (!title || at < 0)
    return (
      <span className={styles.next} data-project-next="">
        {line}
      </span>
    );
  return (
    <span className={styles.next} data-project-next="">
      {line.slice(0, at)}
      <b>{title}</b>
      {line.slice(at + title.length)}
    </span>
  );
}
