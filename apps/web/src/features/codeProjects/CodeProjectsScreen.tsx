/**
 * All projects (Whombat docs/decisions/projects-place.md): the assistant's line, the decisions waiting across projects,
 * what changed since the last visit and where to start, today's numbers for every project
 * together (each with this week's), one card per T3 Code project worked on lately — what is at work and what needs the
 * person, or its calm line — with the quiet ones folded under them, and the settle line. Read again every 20 seconds while it is open.
 */
import { codeProjectDot, codeProjectsSplit } from '@whombat/client';
import { useCodeProjects, useProjectBriefing } from '@whombat/client/react';
import type { CodeProjectSummary, CodeT3State, CodeWorkPeek } from '@whombat/core';
import { useEffect, useState } from 'react';
import { useOptionalAppServices } from '../../app/providers';
import { useNavigateHref } from '../../app/routing/navigation';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { ErrorNote, SkeletonRows } from '../../components/ListState';
import { AppLink } from '../files/AppLink';
import { useBurrowContext } from '../messaging/useRoom';
import { Briefing } from './Briefing';
import styles from './CodeProjectsScreen.module.css';
import { Decisions } from './Decisions';
import { Dot } from './Dot';
import { countWord } from './model';
import place from './Place.module.css';
import { AssistantFace, type PlaceWords, ProjectTile, SectionHead, usePlaceWords } from './parts';
import { SettleLine } from './SettleLine';
import { StarButton } from './StarButton';
import { TodayTiles } from './TodayTiles';

export function CodeProjectsScreen({ burrow }: { burrow: string }) {
  const w = usePlaceWords(burrow);
  const { t } = w;
  const list = useCodeProjects(burrow, { live: true });
  const { timeZone } = useBurrowContext(burrow);
  // Opening All projects is a visit: the briefing says what changed since the one before. An older Whombat can't say.
  const briefing = useProjectBriefing(burrow, list.data?.briefingAvailable === true);
  const openTiming = useOptionalAppServices()?.openTiming;
  useEffect(() => {
    if (list.data) openTiming?.mark('content');
  }, [list.data, openTiming]);

  const data = list.data;
  if (list.missing || (data && !data.on)) return <PlaceOff burrow={burrow} />;
  if (!data) {
    return (
      <div className={place.page} data-screen="projects">
        <h1 className={place.h1}>{t('cp.all.title')}</h1>
        {list.error ? (
          <ErrorNote
            message={t('cp.loadFailed')}
            onRetry={() => void list.refetch()}
            retryLabel={t('cp.tryAgain')}
          />
        ) : (
          <SkeletonRows count={4} />
        )}
      </div>
    );
  }
  return (
    <div className={place.page} data-screen="projects">
      <h1 className={place.h1}>{t('cp.all.title')}</h1>
      {data.line ? (
        <div className={place.says}>
          <AssistantFace burrow={burrow} size={30} />
          <span>{data.line}</span>
        </div>
      ) : (
        <div className={styles.gap} />
      )}
      <T3Note state={data.t3} words={w} />
      <Decisions burrow={burrow} projects={data.projects} words={w} />
      <Briefing
        briefing={briefing}
        projects={data.projects}
        words={w}
        timeZone={data.today.timeZone || timeZone}
      />
      <SectionHead>{t('cp.all.today')}</SectionHead>
      <TodayTiles burrow={burrow} today={data.today} />
      <SectionHead>{t('cp.all.yours')}</SectionHead>
      {data.projects.length ? (
        <ProjectCards burrow={burrow} projects={data.projects} words={w} />
      ) : (
        <p className={place.note}>{t('cp.all.empty')}</p>
      )}
      <SettleLine burrow={burrow} settle={data.settle} timeZone={data.today.timeZone || timeZone} />
    </div>
  );
}

/**
 * The project cards, each with its star: those worked on lately or starred, then the quiet ones (no work for two days,
 * nothing at work or waiting, no star) folded into one line that shows them.
 */
function ProjectCards({
  burrow,
  projects,
  words,
}: {
  burrow: string;
  projects: readonly CodeProjectSummary[];
  words: PlaceWords;
}) {
  const { t, tp } = words;
  const [open, setOpen] = useState(false);
  const { shown, quiet } = codeProjectsSplit(projects);
  // The star sits beside the card's link, not in it (a button can't be inside a link), over its top-right corner.
  const grid = (list: readonly CodeProjectSummary[]) => (
    <ul className={styles.grid}>
      {list.map((p) => (
        <li key={p.project.id}>
          <ProjectCard summary={p} words={words} />
          <StarButton burrow={burrow} project={p.project} words={words} className={styles.star} />
        </li>
      ))}
    </ul>
  );
  return (
    <>
      {shown.length ? grid(shown) : <p className={place.note}>{t('cp.all.noneRecent')}</p>}
      {quiet.length ? (
        <>
          <div className={styles.quiet}>
            <p className={place.note}>
              {tp('cp.all.quiet', quiet.length, { countWord: countWord(t('cp.numbers'), quiet.length) })}{' '}
              <button
                type="button"
                className={cx(place.link, place.linkButton)}
                aria-expanded={open}
                onClick={() => setOpen(!open)}
              >
                {open ? t('cp.all.quietHide') : t('cp.all.quietShow')}
              </button>
            </p>
          </div>
          {open ? grid(quiet) : null}
        </>
      ) : null}
    </>
  );
}

/** T3 Code can't be asked: why what is at work may be missing or old. */
export function T3Note({ state, words }: { state: CodeT3State; words: PlaceWords }) {
  if (state === 'ready') return null;
  return (
    <p className={place.banner} role="status">
      {words.t(`cp.t3.${state}`)}
    </p>
  );
}

/** Without software development (or on a Whombat without the place): where to switch it on. */
function PlaceOff({ burrow }: { burrow: string }) {
  const { t } = usePlaceWords(burrow);
  const navigateHref = useNavigateHref();
  return (
    <div className={place.page} data-screen="projects">
      <h1 className={place.h1}>{t('cp.all.title')}</h1>
      <div className={cx(place.center, styles.off)}>
        <p className={place.note}>{t('cp.off')}</p>
        <Button size="sm" onClick={() => navigateHref('/settings?tab=software')}>
          {t('cp.openSettings')}
        </Button>
      </div>
    </div>
  );
}

function ProjectCard({ summary, words }: { summary: CodeProjectSummary; words: PlaceWords }) {
  const { t, tp } = words;
  const { project, today } = summary;
  const dot = codeProjectDot(summary);
  const word = (n: number) => countWord(t('cp.numbers'), n);
  const busy = summary.work.length > 0;
  return (
    <AppLink
      href={`/projects/${encodeURIComponent(project.id)}`}
      className={styles.pc}
      data-project-card={project.id}
      data-starrable={project.favorite === undefined ? undefined : ''}
    >
      <div className={styles.pch}>
        <ProjectTile name={project.name} />
        <div className={styles.names}>
          <div className={styles.pn}>{project.name}</div>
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
      </div>
      <div className={styles.pst}>
        <Dot dot={dot} />
        <span>
          {summary.atWork > 0
            ? tp('cp.card.atWork', summary.atWork, { countWord: word(summary.atWork) })
            : null}
          {summary.atWork > 0 && summary.needsYou > 0 ? ' · ' : null}
          {summary.needsYou > 0 ? (
            <b>{tp('cp.card.needsYou', summary.needsYou, { n: summary.needsYou })}</b>
          ) : null}
          {summary.atWork === 0 && summary.needsYou === 0 ? t('cp.card.calm') : null}
        </span>
      </div>
      {busy ? (
        <ul className={styles.plist}>
          {summary.work.map((peek, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a peek has no id of its own, and two may share a title
            <li key={`${peek.origin}:${peek.title}:${i}`}>
              <Dot dot={peek.needsYou ? 'wait' : 'work'} />
              <span className={styles.pt}>{peek.title}</span>
              <span className={styles.pw}>{peekWord(peek, words)}</span>
            </li>
          ))}
        </ul>
      ) : summary.line ? (
        <div className={styles.calm}>{summary.line}</div>
      ) : null}
      {today.github ? (
        <div className={styles.pf}>
          <span>
            {today.landed.today > 0
              ? [
                  t('cp.card.landed', { n: today.landed.today }),
                  tp('cp.card.fixes', today.fixes.today, { n: today.fixes.today }),
                  ...(today.beta ? [t('cp.card.inBeta', { n: today.beta.today })] : []),
                ].join(' · ')
              : t('cp.card.nothingLanded')}
          </span>
        </div>
      ) : null}
    </AppLink>
  );
}

/** Where a piece of work stands, in a word or two: it needs the person, its own label, else its stop on the way. */
function peekWord(peek: CodeWorkPeek, { t }: PlaceWords): string {
  if (peek.needsYou) return t('cp.card.peekNeedsYou');
  if (peek.label) return peek.label;
  return peek.stage ? t(`cp.way.${peek.stage}`) : '';
}
