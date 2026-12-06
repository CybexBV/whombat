/** Home's Compare tab (docs/decisions/home.md): the week against Home Assistant and each difference, read only. */

import { type HomeViewOptions, homeCompareView } from '@whombat/client/home-box';
import { useHomeCompare, useHomeCompareMarkRight } from '@whombat/client/home-box/react';
import { Check } from 'lucide-react';
import { useAppServices } from '../../app/providers';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import styles from './HomeSection.module.css';
import { HomeLink, Problem, problemText, ShadowLine, useNarrow, type Words } from './homeParts';

/* Compare ------------------------------------------------------------------------------------------------------ */

export function CompareTab({ o, w, owner }: { o: HomeViewOptions; w: Words; owner: boolean }) {
  const { homeBox } = useAppServices();
  const q = useHomeCompare(homeBox);
  const mark = useHomeCompareMarkRight(owner ? homeBox : null);
  const narrow = useNarrow();
  if (q.isError) return <Problem w={w} text={problemText(q.error, w, o)} onRetry={() => void q.refetch()} />;
  if (!q.data) return null;
  const view = homeCompareView(q.data, o);
  return (
    <>
      <section className={styles.card}>
        <div className={styles.ch}>
          <div className={styles.chText}>
            <h3>{view.title}</h3>
            <small>{view.note}</small>
          </div>
        </div>
        <div className={styles.week}>
          {view.days.map((d) => (
            <div
              key={d.day}
              className={cx(
                styles.day,
                d.state === 'clean' && styles.dayClean,
                d.state === 'today' && styles.dayToday,
                d.state === 'later' && styles.dayLater,
                d.state === 'not_clean' && styles.dayNotClean,
              )}
              data-home-day={d.state}
            >
              <b>{d.label}</b>
              <span>
                {d.state === 'clean' ? <Icon icon={Check} size={13} /> : null}
                {narrow && d.state === 'clean' ? null : d.text}
              </span>
            </div>
          ))}
        </div>
      </section>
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
            <div
              key={d.id}
              className={cx(styles.diff, d.settled && styles.settled)}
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
                ) : owner ? (
                  <button
                    type="button"
                    className={cx(styles.btn, styles.small)}
                    disabled={mark.isPending}
                    onClick={() => mark.mutate(d.id)}
                  >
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
          ))
        )}
      </section>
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
