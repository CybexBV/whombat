/**
 * The numbers in a job's report as a chart Whombat draws (docs/app/decisions/job-result.md): “Before and after” as one
 * row per thing measured, the wide quiet bar how it was and the slim one over it how it is now, with the person's goal as
 * a line across them; “Over time” as a line with its first and last value. The values stand beside the bars in words, so
 * nothing hangs on the colour or the length alone.
 */
import type { JobMeasures, JobReportSection, JobTrend } from '@whombat/client';
import { useId } from 'react';
import { JOB_RESULT_WORDS } from '../../i18n/clientWords';
import styles from './JobChart.module.css';
import { RichText } from './RichText';

const W = JOB_RESULT_WORDS;
const pct = (share: number) => `${Math.round(share * 1000) / 10}%`;

export function JobChart({
  section,
}: {
  section: Extract<JobReportSection, { kind: 'measured' | 'trend' }>;
}) {
  const titleId = useId();
  const measured = section.kind === 'measured';
  const note = measured ? section.measures.note : section.trend.note;
  return (
    <section className={styles.chart} aria-labelledby={titleId} data-job-chart={section.kind}>
      <div className={styles.head}>
        <h3 id={titleId} className={styles.title}>
          {section.caption ?? (measured ? W.chart.measures : W.chart.trend)}
        </h3>
        {measured && (
          <div className={styles.key} aria-hidden="true">
            <span>
              <i className={styles.keyBefore} />
              {W.chart.before}
            </span>
            <span>
              <i className={styles.keyNow} />
              {W.chart.now}
            </span>
            {section.measures.goal && (
              <span>
                <i className={styles.keyGoal} />
                {W.chart.goal(section.measures.goal)}
              </span>
            )}
          </div>
        )}
      </div>
      {section.kind === 'measured' ? (
        <Bars measures={section.measures} />
      ) : (
        <Line trend={section.trend} label={section.caption ?? W.chart.trend} />
      )}
      {note && <RichText text={note} className={styles.note} />}
    </section>
  );
}

function Bars({ measures }: { measures: JobMeasures }) {
  return (
    <ul className={styles.rows}>
      {measures.rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the report's order
        <li key={i} className={styles.row} data-change={r.change}>
          <span className={styles.srOnly}>{W.chart.row(r)}</span>
          <span className={styles.label} aria-hidden="true">
            {r.label}
          </span>
          <span className={styles.bars} aria-hidden="true">
            <span className={styles.before} style={{ width: pct(r.beforeShare) }} />
            <span className={styles.now} style={{ width: pct(r.afterShare) }} />
            {r.goalShare !== null && <span className={styles.goal} style={{ left: pct(r.goalShare) }} />}
          </span>
          <span className={styles.values} aria-hidden="true">
            <span className={styles.was}>{r.before} →</span> {r.after}
          </span>
          {r.change === 'worse' && <span className={styles.worse}>{W.chart.worse}</span>}
        </li>
      ))}
    </ul>
  );
}

const LINE_W = 600;
const LINE_H = 120;
const PAD = 6;

function Line({ trend, label }: { trend: JobTrend; label: string }) {
  const { points } = trend;
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;
  const at = points.map((p, i) => ({
    x: PAD + (i / (points.length - 1)) * (LINE_W - PAD * 2),
    y: PAD + (1 - p.share) * (LINE_H - PAD * 2),
  }));
  const end = at.at(-1) as { x: number; y: number };
  return (
    <div className={styles.line}>
      <svg
        viewBox={`0 0 ${LINE_W} ${LINE_H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={`${label}: ${points.map((p) => `${p.label} ${p.value}`).join(', ')}`}
      >
        <line x1="0" x2={LINE_W} y1={LINE_H - 1} y2={LINE_H - 1} className={styles.axis} />
        <polyline points={at.map((p) => `${p.x},${p.y}`).join(' ')} className={styles.path} />
        {/* A round-capped line of no length stays a dot while the drawing stretches. */}
        <path d={`M${end.x} ${end.y}h0`} className={styles.end} />
        {at.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the report's order
          <path key={i} d={`M${p.x} 0V${LINE_H}`} className={styles.hit}>
            <title>{`${points[i]?.label}: ${points[i]?.value}`}</title>
          </path>
        ))}
      </svg>
      <div className={styles.ends} aria-hidden="true">
        <span>
          {first.label} · <b>{first.value}</b>
        </span>
        <span>
          {last.label} · <b>{last.value}</b>
        </span>
      </div>
    </div>
  );
}
