/**
 * All projects (Whombat docs/decisions/projects-place.md), most urgent first: the assistant's line and the morning
 * briefing's setting beside the title, the decisions waiting across projects, what changed since the last visit and
 * where to start, then one card per T3 Code project worked on lately — how it is doing and why, its goal, what is at
 * work and what needs the person, or its calm line — with the quiet ones folded under them, today's numbers for every
 * project together (each with this week's) and the settle line. Read again every 20 seconds while it is open.
 */
import { codeProjectDot, codeProjectsSplit } from '@whombat/client';
import { useCodeProjects, useProjectBriefing } from '@whombat/client/react';
import type { CodeProjectSummary, CodeT3State, CodeWorkPeek } from '@whombat/core';
import type { CodeProjectsResponse } from '@whombat/core/contracts';
import { type ReactNode, useEffect, useId, useState } from 'react';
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
import { GoalLine } from './Goal';
import { HealthLine } from './Health';
import { MorningButton, MorningPanel, useMorning } from './MorningBriefing';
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
  const timeZoneHere = data.today.timeZone || timeZone;
  return (
    <div className={place.page} data-screen="projects">
      <TitleRow burrow={burrow} morning={data.morning} timeZone={timeZoneHere} words={w} />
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
      <Briefing briefing={briefing} projects={data.projects} words={w} timeZone={timeZoneHere} />
      <SectionHead>{t('cp.all.yours')}</SectionHead>
      {data.projects.length ? (
        <ProjectCards burrow={burrow} projects={data.projects} today={data.today.day} words={w} />
      ) : (
        <p className={place.note}>{t('cp.all.empty')}</p>
      )}
      <SectionHead>{t('cp.all.today')}</SectionHead>
      <TodayTiles burrow={burrow} today={data.today} wide />
      <SettleLine burrow={burrow} settle={data.settle} timeZone={timeZoneHere} />
    </div>
  );
}

/** The title, with the morning briefing's setting beside it where the Whombat can send one. */
function TitleRow({
  burrow,
  morning,
  timeZone,
  words,
}: {
  burrow: string;
  morning: CodeProjectsResponse['morning'];
  timeZone: string;
  words: PlaceWords;
}) {
  const title = <h1 className={place.h1}>{words.t('cp.all.title')}</h1>;
  if (!morning) return title;
  return (
    <TitleWithMorning burrow={burrow} morning={morning} timeZone={timeZone} words={words} title={title} />
  );
}

function TitleWithMorning({
  burrow,
  morning,
  timeZone,
  words,
  title,
}: {
  burrow: string;
  morning: NonNullable<CodeProjectsResponse['morning']>;
  timeZone: string;
  words: PlaceWords;
  title: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  const { current, change, saving } = useMorning(burrow, morning, words);
  return (
    <>
      <div className={styles.titleRow}>
        {title}
        <MorningButton
          morning={current}
          open={open}
          controls={panel}
          words={words}
          onToggle={() => setOpen(!open)}
        />
      </div>
      {open ? (
        <MorningPanel
          id={panel}
          morning={current}
          saving={saving}
          timeZone={timeZone}
          words={words}
          onChange={(next) => void change(next)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

/**
 * The project cards, each with its star: those worked on lately or starred, then the quiet ones (no work for two days,
 * nothing at work or waiting, no star) folded into one line that shows them.
 */
function ProjectCards({
  burrow,
  projects,
  today,
  words,
}: {
  burrow: string;
  projects: readonly CodeProjectSummary[];
  /** The calendar day in the person's time zone, for the goals' days. */
  today: string;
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
          <ProjectCard summary={p} today={today} words={words} />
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

/** A card lists this many pieces of work; the rest are one line, and all of them on the project's page. */
const PEEKS = 3;

function ProjectCard({
  summary,
  today: day,
  words,
}: {
  summary: CodeProjectSummary;
  today: string;
  words: PlaceWords;
}) {
  const { t, tp } = words;
  const { project, today } = summary;
  const dot = codeProjectDot(summary);
  const word = (n: number) => countWord(t('cp.numbers'), n);
  const busy = summary.work.length > 0;
  // What waits for the person comes first, so it never folds into the count.
  const peeks = [...summary.work].sort((a, b) => Number(b.needsYou) - Number(a.needsYou));
  const more = Math.max(summary.work.length, summary.atWork) - PEEKS;
  // A calm project's health already says it is quiet: no second line saying Calm.
  const calmSaid = !!summary.health && summary.atWork === 0 && summary.needsYou === 0;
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
      {summary.health || summary.goal ? (
        <div className={styles.verdict}>
          {summary.health ? <HealthLine health={summary.health} words={words} size="sm" /> : null}
          {summary.goal ? <GoalLine goal={summary.goal} today={day} words={words} /> : null}
        </div>
      ) : null}
      {calmSaid ? null : (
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
      )}
      {busy ? (
        <ul className={styles.plist}>
          {peeks.slice(0, PEEKS).map((peek, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a peek has no id of its own, and two may share a title
            <li key={`${peek.origin}:${peek.title}:${i}`}>
              <Dot dot={peek.needsYou ? 'wait' : 'work'} size="sm" />
              <span className={styles.pt}>{peek.title}</span>
              <span className={styles.pw}>{peekWord(peek, words)}</span>
            </li>
          ))}
          {more > 0 ? <li className={styles.pmore}>{tp('cp.card.peekMore', more, { n: more })}</li> : null}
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
