/**
 * Since the last visit (Whombat docs/decisions/projects-place.md), on All projects: what landed, reached Beta, finished
 * or failed in each project since the person last opened the place, and where to start, worked out from those numbers
 * and what waits for them. Opening All projects marks the visit; a Whombat that can't say shows nothing here.
 */
import type { CodeProjectSummary, ProjectBriefing } from '@whombat/core';
import { codeProjectHref } from '@whombat/core';
import { AppLink } from '../files/AppLink';
import { useNow } from '../messaging/useRoom';
import s from './Board.module.css';
import { type BriefingRow, type BriefingStart, briefingRows, briefingStart } from './boardModel';
import { whenOf } from './model';
import place from './Place.module.css';
import { type PlaceWords, SectionHead } from './parts';

export function Briefing({
  briefing,
  projects,
  words,
  timeZone,
}: {
  briefing: ProjectBriefing | undefined;
  projects: readonly CodeProjectSummary[];
  words: PlaceWords;
  timeZone: string;
}) {
  const { t, locale } = words;
  const now = useNow(60_000);
  if (!briefing) return null;
  const when = whenOf(briefing.since, timeZone, locale, now);
  const rows = briefingRows(briefing, projects);
  if (!rows.length) {
    return (
      <p className={s.briefCalm} data-briefing="calm">
        {t('cp.brief.nothing', { when })}
      </p>
    );
  }
  const start = briefingStart(rows, projects);
  return (
    <section aria-labelledby="cp-briefing" data-briefing="">
      <SectionHead id="cp-briefing">{t('cp.brief.title', { when })}</SectionHead>
      {start ? <StartLine start={start} words={words} /> : null}
      <ul className={s.brief}>
        {rows.map((row) => (
          <li key={row.codeProjectId} data-briefing-project={row.codeProjectId}>
            <AppLink href={codeProjectHref(row.codeProjectId)} className={s.briefName}>
              {row.name}
            </AppLink>
            <BriefingCounts row={row} words={words} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function BriefingCounts({ row, words }: { row: BriefingRow; words: PlaceWords }) {
  const { t } = words;
  const parts = [
    row.landed ? t('cp.brief.landed', { n: row.landed }) : null,
    row.beta ? t('cp.brief.beta', { n: row.beta }) : null,
    row.finished ? t('cp.brief.finished', { n: row.finished }) : null,
  ].filter(Boolean);
  return (
    <span className={s.briefCounts}>
      {row.failed ? <span className={s.failed}>{t('cp.brief.failed', { n: row.failed })}</span> : null}
      {row.failed && parts.length ? ' · ' : null}
      {parts.join(' · ')}
      {row.title ? (
        <span className={s.meta}>{` · ${t('cp.brief.latest', { title: row.title })}`}</span>
      ) : null}
    </span>
  );
}

function StartLine({ start, words }: { start: BriefingStart; words: PlaceWords }) {
  const { t, tp } = words;
  const text =
    start.kind === 'decide'
      ? tp('cp.brief.start.decide', start.n, { name: start.name, n: start.n })
      : start.kind === 'failed'
        ? tp('cp.brief.start.failed', start.n, { name: start.name, n: start.n })
        : start.kind === 'beta'
          ? t('cp.brief.start.beta', { name: start.name })
          : t('cp.brief.start.shipped', { name: start.name });
  return (
    <p className={s.start} data-briefing-start={start.kind}>
      <span>{text}</span>
      <AppLink href={codeProjectHref(start.codeProjectId)} className={place.link}>
        {t('cp.brief.open', { name: start.name })}
      </AppLink>
    </p>
  );
}
