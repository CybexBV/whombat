/**
 * The manual path on the web while the app can't reach a shared Home box: what keeps working without it, how old the
 * page's copy is and that nothing switches from it, and how to get back in, with Try again. It stands where the
 * unreachable line stood, on every page of the Home box.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type EverydayOfflineView, everydayOfflineView } from '@whombat/client/home-box-app';
import { WifiOff } from 'lucide-react';
import { useId } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBoxHere } from '../homeBoxApp/context';
import s from './Everyday.module.css';
import styles from './HomeSection.module.css';

/** The card for the Home box open now; null on a Whombat's own Home, which keeps its own line. */
export function EverydayOffline({ savedAt, o }: { savedAt: string | null; o: HomeViewOptions }) {
  const here = useHomeBoxHere();
  if (!here) return null;
  const state = here.state;
  const view = everydayOfflineView(
    {
      home: here.entry.name ?? '',
      surface: 'web',
      role: here.role,
      savedAt,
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
