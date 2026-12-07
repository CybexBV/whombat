/**
 * Home's Compare tab (docs/decisions/home.md): the week against Home Assistant, today's differences (or, for a day of
 * the week gone, that day's report, kept in the address as `?day=`), the shadow week, and what counts as the same.
 * Owners mark a difference “Home is right” and open Set up Compare.
 */

import { Link } from '@tanstack/react-router';
import {
  type HomeDifferenceView,
  type HomeViewOptions,
  homeCompareDayLabel,
  homeCompareDayOpens,
  homeCompareReportView,
  homeCompareView,
  homeSetupWords,
} from '@whombat/client/home-box';
import { useHomeCompare, useHomeCompareMarkRight } from '@whombat/client/home-box/react';
import { Check } from 'lucide-react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useLocaleWords } from '../../i18n/words';
import { useHomeApi, useHomeBase } from '../homeBoxApp/context';
import styles from './HomeSection.module.css';
import s from './HomeSetup.module.css';
import { ShadowWeekCard } from './HomeShadow';
import { HomeLink, Problem, problemText, ShadowLine, useNarrow, type Words } from './homeParts';

/* Compare ------------------------------------------------------------------------------------------------------ */

export function CompareTab({
  o,
  w,
  owner,
  day,
  onDay,
}: {
  o: HomeViewOptions;
  w: Words;
  owner: boolean;
  /** A day of the week gone whose report shows; undefined: today. */
  day?: string | undefined;
  onDay?: (day: string | undefined) => void;
}) {
  const homeBox = useHomeApi();
  const t = useLocaleWords(homeSetupWords).compare;
  const base = useHomeBase();
  const q = useHomeCompare(homeBox, day ? { day } : {});
  const mark = useHomeCompareMarkRight(owner ? homeBox : null);
  const narrow = useNarrow();
  const open = onDay ?? (() => {});
  if (q.isError)
    return day ? (
      <section className={styles.card}>
        <div className={styles.notice}>
          <span role="alert">{problemText(q.error, w, o)}</span>
          <button type="button" className={cx(styles.btn, styles.small)} onClick={() => open(undefined)}>
            {t.backToToday}
          </button>
        </div>
      </section>
    ) : (
      <Problem w={w} text={problemText(q.error, w, o)} onRetry={() => void q.refetch()} />
    );
  if (!q.data) return null;
  const view = homeCompareView(q.data, o);
  const today = q.data.week.find((d) => d.state === 'today')?.day;
  // Today's own day in the address is today; a report shows once its own answer is in.
  const earlier = day && day !== today ? day : undefined;
  const report = earlier && !q.isPlaceholderData ? homeCompareReportView(q.data, earlier, o) : null;
  const chosen = earlier ?? today;
  return (
    <>
      <section className={styles.card}>
        <div className={styles.ch}>
          <div className={styles.chText}>
            <h3>{view.title}</h3>
            <small>{view.note}</small>
          </div>
          {owner ? (
            <div className={styles.chEnd}>
              <Link
                to={`${base}/compare/setup` as never}
                className={cx(styles.btn, styles.small)}
                data-home-compare-setup=""
              >
                {t.setUp}
              </Link>
            </div>
          ) : null}
        </div>
        <div className={styles.week}>
          {view.days.map((d) => {
            const className = cx(
              styles.day,
              d.state === 'clean' && styles.dayClean,
              d.state === 'today' && styles.dayToday,
              d.state === 'later' && styles.dayLater,
              d.state === 'not_clean' && styles.dayNotClean,
              earlier && d.day === chosen && s.dayChosen,
            );
            const inner = (
              <>
                <b>{d.label}</b>
                <span>
                  {d.state === 'clean' ? <Icon icon={Check} size={13} /> : null}
                  {narrow && d.state === 'clean' ? null : d.text}
                </span>
              </>
            );
            return homeCompareDayOpens(d) ? (
              <button
                key={d.day}
                type="button"
                className={cx(className, s.dayBtn, d.state === 'clean' && s.dayBtnClean)}
                aria-pressed={d.day === chosen}
                aria-label={homeCompareDayLabel(d.day, o)}
                onClick={() => open(d.state === 'today' ? undefined : d.day)}
                data-home-day={d.state}
              >
                {inner}
              </button>
            ) : (
              <div key={d.day} className={className} data-home-day={d.state}>
                {inner}
              </div>
            );
          })}
        </div>
      </section>
      {earlier ? (
        report ? (
          <section className={styles.card} data-home-report={earlier}>
            <div className={styles.ch}>
              <div className={styles.chText}>
                <h3>{report.title}</h3>
                <small>{report.summary}</small>
              </div>
              <div className={styles.chEnd}>
                <button
                  type="button"
                  className={cx(styles.btn, styles.small)}
                  onClick={() => open(undefined)}
                >
                  {t.backToToday}
                </button>
              </div>
            </div>
            {report.differences.map((d, i) => (
              <DifferenceRow key={d.id} d={d} w={w} first={i === 0} />
            ))}
          </section>
        ) : null
      ) : (
        <>
          <div className={styles.bigline}>
            <span className={styles.big}>{view.match}</span>
            <span className={styles.muted}>{view.matchOf}</span>
            {view.differ ? (
              <span className={cx(styles.cmp, styles.cmpWarn)}>
                <span className={cx(styles.st, styles.stWarn)} aria-hidden="true" />
                {view.differ}
              </span>
            ) : null}
            {view.toExplain ? <span className={styles.muted}>{view.toExplain}</span> : null}
          </div>
          <section className={styles.card}>
            {view.differences.length === 0 ? (
              <div className={styles.notice}>
                <span className={cx(styles.st, styles.stOk)} aria-hidden="true" />
                <span>{w.compare.allClean}</span>
              </div>
            ) : (
              view.differences.map((d) => (
                <DifferenceRow
                  key={d.id}
                  d={d}
                  w={w}
                  {...(owner ? { onRight: () => mark.mutate(d.id), busy: mark.isPending } : {})}
                />
              ))
            )}
          </section>
        </>
      )}
      <ShadowWeekCard o={o} owner={owner} />
      <section className={styles.card}>
        <div className={styles.ch}>
          <div className={styles.chText}>
            <h3>{w.compare.sameWhenTitle}</h3>
          </div>
        </div>
        <ul className={styles.rules}>
          {view.rules.map((r) => (
            <li key={r.what}>
              <span>{r.what}</span>
              <span>{r.within}</span>
            </li>
          ))}
        </ul>
      </section>
      <ShadowLine text={w.section.compareNote} />
    </>
  );
}

/** One difference: what Home says, what Home Assistant says; “Home is right” for owners on today's, and Open. */
function DifferenceRow({
  d,
  w,
  first,
  onRight,
  busy,
}: {
  d: HomeDifferenceView;
  w: Words;
  first?: boolean;
  onRight?: () => void;
  busy?: boolean;
}) {
  return (
    <div
      className={cx(styles.diff, first && styles.first, d.settled && styles.settled)}
      data-home-difference={d.id}
    >
      <div className={styles.tx}>
        <b>{d.name}</b>
        <small>{d.sub}</small>
      </div>
      <div className={styles.say}>
        {w.compare.home}
        <b>{d.home}</b>
      </div>
      <div className={styles.say}>
        {w.compare.homeAssistant}
        <b>{d.homeAssistant}</b>
      </div>
      <div className={styles.diffActs}>
        {d.settled ? (
          <button
            type="button"
            className={cx(styles.btn, styles.small)}
            disabled
            title={d.settledBy ? w.compare.homeWasRightBy.replace('{by}', d.settledBy) : undefined}
          >
            {w.compare.homeWasRight}
          </button>
        ) : onRight ? (
          <button type="button" className={cx(styles.btn, styles.small)} disabled={busy} onClick={onRight}>
            {w.compare.homeIsRight}
          </button>
        ) : null}
        <HomeLink
          target={{ kind: 'device', device: d.device }}
          className={cx(styles.btn, styles.small, styles.ghost)}
        >
          {w.compare.open}
        </HomeLink>
      </div>
    </div>
  );
}
