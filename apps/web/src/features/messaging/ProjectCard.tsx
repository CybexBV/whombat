/**
 * A software project Whombat runs from this thread (Whombat docs/decisions/projects.md): its live card at the thread's
 * end, in the live T3 Code card's look and place. It only shows: the step, where it stands, what its builder or
 * reviewer does now and the T3 Code thread at work, with none of a job's controls (the project's threads are Whombat's
 * to drive; the person pauses a project by telling the assistant).
 */
import { handoffMinutes, handoffWords, projectCard } from '@whombat/client';
import type { ProjectWork } from '@whombat/core';
import { ExternalLink } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { JOB_WORDS } from '../../i18n/clientWords';
import { currentLocale } from '../../i18n/provider';
import { T3Mark } from './Handoff';
import styles from './JobView.module.css';
import own from './ProjectCard.module.css';
import { useTicker } from './useRoom';

const DOT_TONE = { live: 'live', warn: 'warn', calm: 'quiet' } as const;

export function ProjectCard({ work }: { work: ProjectWork }) {
  const locale = currentLocale();
  // Only a builder or reviewer at work makes the card tick: not a step waiting for its repository, the day's limit or
  // Beta.
  const now = useTicker(work.state === 'running' && work.live, 30_000);
  const view = projectCard(work, now, locale);
  const thread = view.thread;
  return (
    <div className={styles.cardWrap} data-project-card={work.state} data-tone={view.tone}>
      <div className={styles.cardGrid}>
        <span className={styles.markCell}>
          <T3Mark size={26} live={view.tone === 'live'} warn={view.tone === 'warn'} />
        </span>
        <section
          className={styles.card}
          data-tone={view.tone === 'warn' ? 'warn' : undefined}
          aria-label={view.spoken}
        >
          <header className={styles.cardHead}>
            <div className={styles.headMain} role="status">
              <span className={styles.liveDot} data-tone={DOT_TONE[view.tone]} aria-hidden="true" />
              <span className={own.title}>{view.title}</span>
              {view.stepLine && (
                <>
                  <span className={styles.headSep} aria-hidden="true">
                    ·
                  </span>
                  <span className={own.step}>{view.stepLine}</span>
                </>
              )}
            </div>
            <div className={styles.headMeta}>
              {thread?.model && (
                <span className={styles.modelPillStatic} title={thread.program ?? thread.model}>
                  {thread.maker && (
                    <span className={styles.makerDot} data-maker={thread.maker} aria-hidden="true" />
                  )}
                  {thread.model}
                </span>
              )}
              {view.since !== null && (
                <span className={styles.clock} data-project-clock="">
                  {handoffMinutes(view.since, now)}
                </span>
              )}
              {thread?.url && (
                <a
                  className={styles.openLink}
                  href={thread.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={handoffWords(locale).openInT3Code}
                  title={handoffWords(locale).openInT3Code}
                  data-project-open=""
                >
                  {JOB_WORDS.openShort}
                  <Icon icon={ExternalLink} size={12} />
                </a>
              )}
            </div>
          </header>
          <div className={styles.body}>
            <div className={styles.summaryBand}>
              {view.stepTitle && <p className={styles.liveText}>{view.stepTitle}</p>}
              {view.activity && (
                <p className={styles.liveSubStep}>
                  <span
                    className={cx(styles.subStepDot, own.activityDot)}
                    data-tone={view.tone}
                    aria-hidden="true"
                  />
                  <span className={own.activity}>{view.activity}</span>
                  {view.ago && <span className={own.ago}>· {view.ago}</span>}
                </p>
              )}
              {view.label && (
                <div className={styles.pills}>
                  <span className={cx(styles.pill, own.label)} data-tone={view.tone}>
                    {view.label}
                  </span>
                </div>
              )}
              {view.waiting && (
                <p className={own.waiting} data-tone={view.tone}>
                  {view.waiting}
                </p>
              )}
            </div>
          </div>
          {thread && (
            <footer className={styles.cardFoot}>
              <p className={own.thread}>
                <span className={own.role}>{thread.role}</span>
                <span className={styles.headSep} aria-hidden="true">
                  ·
                </span>
                <span className={own.threadTitle} data-project-thread="">
                  {thread.title}
                </span>
              </p>
            </footer>
          )}
        </section>
      </div>
    </div>
  );
}
