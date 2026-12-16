/**
 * What goes on from a thread, in one line under its row: who is at work (a little stronger), what they do now, how
 * long, and a 3px hairline that says it moves. Chat's rows and the thread's head read the same line
 * (`threadWorkLine`).
 */
import { type WorkLine as WorkLineData, workClock } from '@whombat/client';
import { cx } from '../../components/cx';
import { useTicker } from './useRoom';
import styles from './WorkLine.module.css';

export function WorkLine({ line, className }: { line: WorkLineData; className?: string }) {
  const now = useTicker(line.since !== null, 30_000);
  return (
    <span
      className={cx(styles.line, className)}
      data-tone={line.tone}
      data-work-line=""
      role="img"
      aria-label={line.spoken}
    >
      <span className={styles.top} aria-hidden="true">
        <span className={styles.dot} data-tone={line.tone} />
        <span className={styles.words}>
          <span className={styles.who}>{line.who}</span>
          <span className={styles.sep}> · </span>
          {line.text}
        </span>
        {line.since !== null && <span className={styles.clock}>{workClock(line.since, now)}</span>}
      </span>
      {line.moving && (
        // T3 Code gives no count to draw: a soft sweep says it moves.
        <span className={styles.track} aria-hidden="true">
          <span className={styles.sweeper} />
        </span>
      )}
    </span>
  );
}
