/**
 * A software project's pane beside its thread (Whombat docs/decisions/projects.md), in place of the plan editor: the
 * whole project. What it is for and the request it came from, every step with who builds and reviews it (the step at
 * work says what is being done), what came out of each step, and what happened when. Nothing to edit here: the
 * project changes when the person tells the assistant in the chat.
 */
import {
  type ProjectPaneView,
  type ProjectPlan,
  projectPane,
  projectPlanWords,
  projectTicks,
} from '@whombat/client';
import { useProjectWorks, useTheAgent } from '@whombat/client/react';
import type { ProjectWork } from '@whombat/core';
import { ArrowUpRight, Check, X } from 'lucide-react';
import type { MouseEvent } from 'react';
import { useHereHref, useNavigateHref } from '../../app/routing/navigation';
import { Icon } from '../../components/Icon';
import { SectionLabel } from '../../components/SectionLabel';
import { currentLocale, useWebI18n } from '../../i18n/provider';
import job from '../messaging/JobView.module.css';
import { useTicker } from '../messaging/useRoom';
import { useBurrowViewer } from '../runs/useBurrowViewer';
import styles from './ProjectPane.module.css';

const DOT_TONE = { live: 'live', warn: 'warn', calm: 'quiet' } as const;

/** The project's live work, when the Whombat sends one for its conversation (while it runs or is paused). */
function useProjectWork(burrow: string, plan: ProjectPlan): ProjectWork | null {
  const works = useProjectWorks(burrow, plan.conversationId);
  return works.find((w) => w.planId === plan.id || w.id === plan.project.id) ?? null;
}

export function ProjectBody({ burrow, plan }: { burrow: string; plan: ProjectPlan }) {
  const locale = currentLocale();
  const words = projectPlanWords(locale);
  const { words: agent } = useTheAgent(burrow);
  const viewer = useBurrowViewer(burrow);
  const navigate = useNavigateHref();
  const here = useHereHref();
  const work = useProjectWork(burrow, plan);
  const now = useTicker(!!work && projectTicks(work), 30_000);
  const view = projectPane(plan, work, { now, timeZone: viewer.timeZone, agent: agent.name, locale });
  // The request opens in the project's thread (it is the thread's first message, or a reply in it).
  const request = view.request
    ? `${here({ thread: plan.source?.threadRootId ?? view.request, plan: undefined, step: undefined })}#${view.request}`
    : null;
  const follow = (href: string) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(href);
  };
  const multi = view.steps.length > 1;
  return (
    <>
      <div className={styles.head}>
        <h3 className={styles.title}>{view.title}</h3>
        <p className={styles.state} data-project-state={plan.project.state}>
          <Mark tone={view.tone} />
          {view.stateLine}
        </p>
      </div>

      {(view.goal || request) && (
        <section className={styles.section} aria-label={words.goal}>
          <SectionLabel as="h4">{words.goal}</SectionLabel>
          {view.goal && <p className={styles.goal}>{view.goal}</p>}
          {request && (
            <a href={request} className={styles.link} onClick={follow(request)} data-project-request="">
              {words.request}
            </a>
          )}
        </section>
      )}

      <section className={styles.section} aria-label={words.stepsHead}>
        <SectionLabel as="h4">{`${words.stepsHead} · ${view.steps.length}`}</SectionLabel>
        <ol className={styles.steps}>
          {view.steps.map((s) => (
            <li
              key={s.stepId}
              className={styles.step}
              data-mark={s.mark}
              data-project-step={s.state}
              aria-label={`${s.n}. ${s.title}: ${s.word}`}
            >
              <span className={styles.num} data-mark={s.mark} aria-hidden="true">
                {s.mark === 'done' ? (
                  <Icon icon={Check} size={12} strokeWidth={2.5} />
                ) : s.mark === 'failed' ? (
                  <Icon icon={X} size={12} strokeWidth={2.5} />
                ) : (
                  s.n
                )}
              </span>
              <div className={styles.stepMain}>
                <span className={styles.stepTitle}>{s.title}</span>
                {(s.who || s.repo) && (
                  <span className={styles.stepLine}>{[s.who, s.repo].filter(Boolean).join(' · ')}</span>
                )}
                {s.now && (
                  <span className={styles.stepNow} data-project-now="">
                    {s.now}
                  </span>
                )}
              </div>
              <span className={styles.pill} data-mark={s.mark}>
                {s.word}
              </span>
            </li>
          ))}
        </ol>
      </section>

      <section className={styles.section} aria-label={words.results}>
        <SectionLabel as="h4">{words.results}</SectionLabel>
        {view.results.length === 0 ? (
          <p className={styles.empty}>{words.resultsEmpty}</p>
        ) : (
          <ul className={styles.results}>
            {view.results.map((r) => (
              <Result key={r.n} result={r} multi={multi} change={words.change} />
            ))}
          </ul>
        )}
      </section>

      {view.history.length > 0 && (
        <section className={styles.section} aria-label={words.history}>
          <SectionLabel as="h4">{words.history}</SectionLabel>
          <ul className={styles.history}>
            {view.history.map((e, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two moments can say the same at the same minute
              <li key={`${i}:${e.when}`} className={styles.event}>
                <span className={styles.when}>{e.when}</span>
                <span className={styles.eventText}>{e.text}</span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <p className={styles.tell}>{view.tell}</p>
    </>
  );
}

function Result({
  result: r,
  multi,
  change,
}: {
  result: ProjectPaneView['results'][number];
  multi: boolean;
  change: string;
}) {
  const { t } = useWebI18n();
  return (
    <li className={styles.result} data-project-result={r.n}>
      {(multi || r.when) && (
        <p className={styles.resultHead}>
          {multi && (
            <span className={styles.resultTitle}>{t('plans.projectStep', { n: r.n, title: r.title })}</span>
          )}
          {r.when && <span className={styles.resultWhen}>{r.when}</span>}
        </p>
      )}
      {r.summary && <p className={styles.resultText}>{r.summary}</p>}
      {r.measure && <p className={styles.measure}>{r.measure}</p>}
      {r.change && (
        <a
          href={r.change}
          className={styles.link}
          target="_blank"
          rel="noopener noreferrer"
          data-project-change=""
        >
          {change}
          <Icon icon={ArrowUpRight} size={13} />
        </a>
      )}
      {r.byHand && <p className={styles.byHand}>{r.byHand}</p>}
    </li>
  );
}

function Mark({ tone }: { tone: ProjectPaneView['tone'] }) {
  if (tone === 'warn') return <span className={styles.diamond} aria-hidden="true" />;
  return <span className={job.liveDot} data-tone={DOT_TONE[tone]} aria-hidden="true" />;
}
