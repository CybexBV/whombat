/**
 * A software project Whombat runs from this thread (Whombat docs/decisions/projects.md), pinned on top of the thread
 * under its head, so the chat with the assistant runs below it with nothing between the last message and the reply
 * box. It says what is happening now, and only that: its head is the same two lines open or folded (what is being done,
 * then where, who and how long); open, it shows where the step is on its way to done, the task list, the helpers and
 * checks still at work, the project's other steps at work, and the ways to T3 Code and to the whole project. The card in
 * the chat is the project's start and end, the pane beside the thread the whole project. Its one button is the
 * person's: Pause while it runs, Carry on (or Try again) while it is paused; the project's threads stay Whombat's to
 * drive. A project paused for more than a day is one slim line until the person opens it.
 */
import {
  handoffMinutes,
  handoffWords,
  type ProjectCardView,
  type ProjectWayItem,
  projectCard,
  projectTicks,
  projectWorkWords,
} from '@whombat/client';
import { useProjectControl } from '@whombat/client/react';
import type { ProjectWork } from '@whombat/core';
import { ArrowUpRight, Check, ChevronDown, ChevronRight, X } from 'lucide-react';
import { useId, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { currentLocale } from '../../i18n/provider';
import { useToastIfAny } from '../../lib/toast';
import { outcomeText, refusalText } from '../conversations/refusal';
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

/** A press of a project card's button: what it asks the Whombat for. */
export type ProjectPress = (work: ProjectWork, action: 'pause' | 'resume') => void;

/**
 * The cards' buttons for a conversation: the card changes at once, and a press that didn't go through (the project
 * moved on meanwhile, the Whombat is away) says why in a toast while the card goes back to how the Whombat has it.
 * `pressing` is the project whose press is on its way.
 */
export function useProjectPress(
  burrow: string,
  conversationId: string | null | undefined,
): { press: ProjectPress; pressing: string | null } {
  const control = useProjectControl(burrow, conversationId ?? '');
  const toast = useToastIfAny();
  const press: ProjectPress = (work, action) => {
    if (!conversationId) return;
    const failed = projectWorkWords(currentLocale()).failed[action];
    // A Carry on says which pause it ends, so a second press after the project stopped again does nothing twice.
    const body = {
      projectId: work.id,
      action,
      ...(action === 'resume' && work.pausedAt ? { pausedAt: work.pausedAt } : {}),
    };
    control.mutateAsync(body).then(
      (r) => {
        if (r.status !== 'ok') toast?.show(outcomeText(r));
      },
      (err: unknown) => toast?.show(refusalText(err, failed)),
    );
  };
  return { press, pressing: control.isPending ? (control.variables?.projectId ?? null) : null };
}

/**
 * The projects of a thread on top of it, one block each. `openPlan` opens a project's pane beside the thread (the
 * whole project: its goal, steps, results and history), as the phone opens its sheet. `onPress`: the cards' buttons;
 * none without it.
 */
export function ProjectWorks({
  works,
  agent,
  openPlan,
  onPress = null,
  pressing = null,
}: {
  works: readonly ProjectWork[];
  agent: string | null;
  openPlan: (planId: string) => void;
  onPress?: ProjectPress | null;
  pressing?: string | null;
}) {
  if (!works.length) return null;
  return (
    <div className={styles.stack} data-project-works="">
      {works.map((w) => {
        const planId = w.planId ?? null;
        return (
          <ProjectCard
            key={w.id}
            work={w}
            agent={agent}
            onWholeProject={planId ? () => openPlan(planId) : null}
            onPress={onPress}
            pressing={pressing === w.id}
          />
        );
      })}
    </div>
  );
}

export function ProjectCard({
  work,
  agent = null,
  onWholeProject = null,
  onPress = null,
  pressing = false,
}: {
  work: ProjectWork;
  /** The assistant's name, for what to tell it when the project waits for the person. */
  agent?: string | null;
  /** Opens the whole project beside the thread; null when it has no plan to open. */
  onWholeProject?: (() => void) | null;
  /** The card's button pressed; no button without it. */
  onPress?: ProjectPress | null;
  /** Its press is on its way: the button waits. */
  pressing?: boolean;
}) {
  const locale = currentLocale();
  const words = projectWorkWords(locale);
  // A builder or reviewer at work makes the block tick, and so does a step that says how long it has waited.
  const now = useTicker(projectTicks(work), 30_000);
  const view = projectCard(work, now, locale, agent);
  // Remembered per thread (a project without one: per project).
  const place = work.rootId ?? work.id;
  const [open, setOpen] = useState(() => readOpen(place) ?? wideScreen());
  // A long pause shows as one slim line until the person opens it; then the card is as it always was.
  const [unfolded, setUnfolded] = useState(false);
  const bodyId = useId();
  const toggle = () => {
    setOpen(!open);
    writeOpen(place, !open);
  };
  // The builder's or reviewer's running clock; else how long the step has waited, unless its lines say so already.
  const clock = view.since !== null ? handoffMinutes(view.since, now) : view.waitTime;
  const showClock = !!clock && (view.since !== null || !`${view.headline} ${view.sub}`.includes(clock));
  const control =
    view.control && onPress ? (
      <Button
        variant="secondary"
        size="sm"
        className={styles.control}
        disabled={pressing}
        aria-busy={pressing || undefined}
        onClick={() => view.control && onPress(work, view.control.action)}
        data-project-control={view.control.kind}
      >
        {view.control.label}
      </Button>
    ) : null;
  if (view.longPaused && !unfolded)
    return (
      <section
        className={styles.block}
        data-project-card={work.state}
        data-project-slim=""
        aria-label={view.title}
      >
        <div className={cx(styles.top, styles.slim)}>
          <button
            type="button"
            className={styles.head}
            aria-expanded={false}
            title={words.show}
            onClick={() => {
              setUnfolded(true);
              setOpen(true);
            }}
            data-project-toggle=""
          >
            <Mark tone="calm" />
            <span className={styles.slimLine}>
              <span className={styles.slimTitle}>{view.title}</span>
              <span className={styles.slimSince}> · {view.pausedLine}</span>
            </span>
          </button>
          {control}
          <span className={styles.chevron} aria-hidden="true">
            <Icon icon={ChevronDown} size={16} />
          </span>
        </div>
      </section>
    );
  return (
    <section
      className={styles.block}
      data-project-card={work.state}
      data-tone={view.tone}
      data-open={open ? '' : undefined}
      aria-label={view.title}
    >
      <div className={styles.top}>
        {/* The same two lines open or folded: what is happening now, then where, who and how long. */}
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
            <span className={cx(styles.line1, view.tone === 'warn' && styles.wrap)}>{view.headline}</span>
            {(view.sub || showClock) && (
              <span className={styles.line2}>
                {view.sub && (
                  <span className={styles.subText}>
                    <SubLine sub={view.sub} taskLine={view.taskLine} />
                  </span>
                )}
                {showClock && (
                  <span className={styles.clock}>
                    {view.sub && '\u00a0· '}
                    <span data-project-clock="">{clock}</span>
                  </span>
                )}
              </span>
            )}
          </span>
        </button>
        {control}
        <span className={styles.chevron} aria-hidden="true">
          <Icon icon={ChevronDown} size={16} />
        </span>
      </div>
      {/* What is being done now, said once when it changes: the list under it would be too much every few seconds. */}
      <p className={styles.srOnly} role="status">
        {view.headline}
      </p>
      <div id={bodyId} className={styles.body} hidden={!open} data-project-body="">
        {open && (
          <Body view={view} words={words} locale={locale} onWholeProject={onWholeProject} next={work.next} />
        )}
      </div>
    </section>
  );
}

function Mark({ tone }: { tone: ProjectCardView['tone'] }) {
  if (tone === 'warn') return <span className={styles.diamond} aria-hidden="true" />;
  return <span className={job.liveDot} data-tone={DOT_TONE[tone]} aria-hidden="true" />;
}

/** Line 2, with the task at work (“Task 1 of 8”) a shade stronger than the rest. */
function SubLine({ sub, taskLine }: { sub: string; taskLine: string | null }) {
  const at = taskLine ? sub.indexOf(taskLine) : -1;
  if (!taskLine || at < 0) return <>{sub}</>;
  return (
    <>
      {sub.slice(0, at)}
      <b className={styles.subStrong}>{taskLine}</b>
      {sub.slice(at + taskLine.length)}
    </>
  );
}

function Body({
  view,
  words,
  locale,
  onWholeProject,
  next,
}: {
  view: ProjectCardView;
  words: ReturnType<typeof projectWorkWords>;
  locale: string | undefined;
  onWholeProject: (() => void) | null;
  next: ProjectWork['next'];
}) {
  // While GitHub's checks run nobody works on the step: the checks say what it waits for.
  const thread = view.checks ? null : view.thread;
  // Each line only once: what the head says already isn't said again under it.
  const showActivity =
    !view.tasks && !view.checks && !!view.activity && view.tone !== 'warn' && view.activity !== view.headline;
  // How long the step has waited for its checks, the final check or Beta, when no line says what goes on.
  const showWaited = !!view.waited && !showActivity && !view.tasks && view.waited !== view.headline;
  const showWaiting = !!view.waiting && view.waiting !== view.headline;
  // A project of one step is its step: only a longer roadmap names the step at work.
  const stepTitle =
    view.multiStep && view.stepTitle && view.stepTitle !== view.headline ? view.stepTitle : null;
  const nextLine = view.multiStep ? view.next : null;
  return (
    <>
      {stepTitle && (
        <p className={styles.stepTitle} data-project-step="">
          {stepTitle}
        </p>
      )}
      {view.way && <Way way={view.way} label={words.way.label} />}
      {view.tasks && (
        <ul className={cx(styles.rows, styles.tasks)} data-project-tasks="">
          {view.tasks.map((t, i) => (
            <li
              // biome-ignore lint/suspicious/noArrayIndexKey: a task list can repeat a line, and is never reordered
              key={`${i}:${t.text}`}
              className={styles.task}
              data-state={t.state}
              data-project-task={t.state}
            >
              <span className={styles.taskMark} aria-hidden="true">
                {t.state === 'done' && <Icon icon={Check} size={8} strokeWidth={3} absoluteStrokeWidth />}
              </span>
              <span className={styles.text} aria-hidden="true">
                {t.text}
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
          {(view.ago ?? view.waitTime) && <span className={styles.ago}>· {view.ago ?? view.waitTime}</span>}
        </p>
      )}
      {showWaited && (
        <p className={styles.activity} data-project-waited="">
          <span className={job.liveDot} data-tone="quiet" aria-hidden="true" />
          <span className={styles.activityText}>{view.waited}</span>
        </p>
      )}
      {view.beside.length > 0 && (
        <div className={styles.beside} data-project-beside="">
          <p className={styles.besideHead}>{words.besideHead}</p>
          <ul className={styles.rows}>
            {view.beside.map((b) => (
              <li key={b.line} className={styles.row} data-state="beside">
                <span className={styles.mark} aria-hidden="true" />
                <span className={styles.text}>
                  {b.line}
                  {b.label && <span className={styles.aside}> · {b.label}</span>}
                </span>
                <span className={styles.right}>{b.time}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {showWaiting && (
        <p className={styles.waiting} data-tone={view.tone}>
          {view.waiting}
        </p>
      )}
      {(thread?.url || nextLine || onWholeProject) && (
        <div className={styles.foot}>
          {thread?.url && (
            <a
              className={styles.link}
              href={thread.url}
              target="_blank"
              rel="noopener noreferrer"
              title={thread.title}
              data-project-open=""
              data-project-thread={thread.title}
            >
              {handoffWords(locale).openInT3Code}
              <Icon icon={ArrowUpRight} size={13} />
            </a>
          )}
          {nextLine && <NextLine line={nextLine} title={next?.title ?? null} />}
          {onWholeProject && (
            <button type="button" className={styles.whole} onClick={onWholeProject} data-project-whole="">
              {words.wholeProject}
              <Icon icon={ChevronRight} size={13} />
            </button>
          )}
        </div>
      )}
    </>
  );
}

/** Where the step is on its way to done: “Building › Review › GitHub’s checks › Landing”, the stop it is at marked. */
function Way({ way, label }: { way: ProjectWayItem[]; label: string }) {
  return (
    <ol className={styles.way} aria-label={label} data-project-way="">
      {way.map((x, i) => (
        <li
          key={x.key}
          className={styles.wayItem}
          data-state={x.state}
          data-project-way-item={x.key}
          aria-current={x.state === 'now' ? 'step' : undefined}
        >
          {i > 0 && (
            <span className={styles.waySep} aria-hidden="true">
              ›
            </span>
          )}
          {x.state === 'now' && <span className={styles.wayDot} aria-hidden="true" />}
          <span aria-hidden="true">{x.word}</span>
          <span className={styles.srOnly}>{x.spoken}</span>
        </li>
      ))}
    </ol>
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
