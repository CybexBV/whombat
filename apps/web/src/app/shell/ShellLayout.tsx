import { useRealtimeStatus } from '@whombat/client/react';
import { DustyMoment } from '../../components/DustyFigure';
import { ErrorNote, Skeleton, SkeletonRows } from '../../components/ListState';
import { liveT } from '../../i18n/live';
import { DRAWER_MEDIA, ShellFrame, type ShellFrameProps } from './ShellFrame';
import styles from './ShellLayout.module.css';

export { DRAWER_MEDIA };
export type ShellLayoutProps = Omit<ShellFrameProps, 'footer'>;

/** Small, quiet "Reconnecting…" indicator shown while the burrow socket is down (TODO 16.4). */
function RealtimeIndicator() {
  const status = useRealtimeStatus();
  if (status !== 'reconnecting' && status !== 'closed') return null;
  return (
    <div className={styles.realtimeIndicator} role="status">
      Reconnecting…
    </div>
  );
}

/**
 * App frame (README "App shell"): 256px sidebar + main + optional right pane, with Work's quiet
 * reconnecting indicator.
 */
export function ShellLayout(props: ShellLayoutProps) {
  return <ShellFrame {...props} footer={<RealtimeIndicator />} />;
}

/**
 * Frame shown while the burrow loads: the sidebar column holds skeleton rows matching its own
 * geometry (no spinner), so nothing jumps when the real sidebar arrives (TODO 16.4).
 */
export function ShellPending() {
  return (
    <div className={styles.frame} aria-busy="true">
      <div className={styles.pendingSidebar}>
        <div className={styles.pendingHeader}>
          <Skeleton width={120} height={16} />
        </div>
        <div className={styles.pendingSearch}>
          <Skeleton height={16} />
        </div>
        <SkeletonRows count={4} lines={1} />
        <SkeletonRows count={3} lines={1} />
      </div>
      <main className={styles.main} />
    </div>
  );
}

export interface ShellErrorProps {
  onRetry: () => void;
}

/** Whole-frame quiet error when the burrow itself fails to load (no sidebar, no screen to fall back to). */
export function ShellError({ onRetry }: ShellErrorProps) {
  return (
    <div className={styles.frame}>
      <div className={styles.pendingSidebar} />
      <main className={styles.errorMain}>
        <DustyMoment pose="unplugged" align="center" />
        <ErrorNote message={liveT('shell.didntLoad')} onRetry={onRetry} />
      </main>
    </div>
  );
}
