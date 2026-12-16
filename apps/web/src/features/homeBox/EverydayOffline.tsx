/**
 * The manual path on the web while the app can't reach a shared Home box: what keeps working without it, how old the
 * page's copy is and that nothing switches from it, and how to get back in, with Try again. It stands where the
 * unreachable line stood, on every page of the Home box.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type EverydayOfflineView,
  everydayAwaySavedAt,
  everydayOfflineView,
} from '@whombat/client/home-box-app';
import { useEverydayCopyShown } from '@whombat/client/home-box-app/react';
import { WifiOff } from 'lucide-react';
import { useId } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import s from './Everyday.module.css';
import styles from './HomeSection.module.css';

/**
 * The card for the Home box open now; null on a Whombat's own Home, which keeps its own line. It shows once a try to
 * reach the home failed, and stays through the tries after it until the session opens again: not while the app is
 * still connecting, which the connection line says. The role and the copy's time are what the app kept of the last
 * session (`here.away`): the closed session has no role, and its `since` moves with every failed try. It speaks of a
 * saved copy only while the page's cache holds one.
 */
export function EverydayOffline({ o }: { o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  const shown = useEverydayCopyShown(here?.away.failed === true);
  if (!here?.away.failed) return null;
  const state = here.state;
  const view = everydayOfflineView(
    {
      home: here.entry.name ?? '',
      surface: 'web',
      role: here.role ?? here.away.role,
      savedAt: everydayAwaySavedAt(here.away, here.savedStart),
      shown,
      retryAt: state.phase === 'closed' ? state.retryAt : null,
    },
    o,
  );
  return <EverydayOfflineCard view={view} onRetry={() => here.connection.retry()} />;
}

export function EverydayOfflineCard({ view, onRetry }: { view: EverydayOfflineView; onRetry: () => void }) {
  const titleId = useId();
  return (
    <section
      className={cx(styles.card, s.warnCard)}
      aria-labelledby={titleId}
      data-home-unreachable=""
      data-home-everyday-offline=""
    >
      <div className={styles.ch}>
        <span className={cx(styles.ic, s.warnIc)} aria-hidden="true">
          <Icon icon={WifiOff} size={18} />
        </span>
        <div className={styles.chText}>
          <h3 id={titleId}>{view.title}</h3>
          <small>{view.lead}</small>
        </div>
      </div>
      <ul className={cx(s.list)}>
        {view.keeps.map((k) => (
          <li key={k}>{k}</li>
        ))}
      </ul>
      {view.saved ? (
        <p className={s.para} role="status">
          {view.saved}
        </p>
      ) : null}
      {view.back ? (
        <>
          <h4 className={s.sub}>{view.back.title}</h4>
          <ol className={s.list}>
            {view.back.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </>
      ) : null}
      <div className={s.row}>
        <button type="button" className={cx(styles.btn, s.actBtn)} onClick={onRetry}>
          {view.retry}
        </button>
        {view.nextTry ? <span className={s.quiet}>{view.nextTry}</span> : null}
      </div>
    </section>
  );
}
