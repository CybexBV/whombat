/**
 * An update on its way, step by step, at the top of Updates: what it is doing now in plain words, four steps (Download,
 * Prepare, Install, Check), “Whombat is restarting” while the box is away during the install, and “Update installed”
 * with What’s new once it runs the new version. The steps are the manager's own journal states, read from the status
 * the page already asks for (`followUpdate` in `@whombat/client/managed`).
 */
import { createLink } from '@tanstack/react-router';
import {
  followUpdate,
  type UpdateFollow,
  type UpdateStatus,
  updateProgressView,
  WHATS_NEW_PATH,
  whatsNewText,
} from '@whombat/client/managed';
import { Check } from 'lucide-react';
import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useAppServices } from '../../app/providers';
import { ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { useWebI18n } from '../../i18n/provider';
import { whatsNewOpensFresh } from '../whatsNew/freshPage';
import styles from './UpdateProgress.module.css';

const RouterButtonLink = createLink(ButtonLink);

/** Whether the box's session is open now. */
function useSessionOpen(): boolean {
  const { session } = useAppServices();
  const subscribe = useCallback((change: () => void) => session.onState(change), [session]);
  return useSyncExternalStore(subscribe, () => session.state().status === 'open');
}

/** The update this page follows, from its latest status and whether the box is reachable now. */
export function useUpdateFollow(update: UpdateStatus | null | undefined): UpdateFollow | null {
  const open = useSessionOpen();
  const [follow, setFollow] = useState<UpdateFollow | null>(() => followUpdate(null, update, open));
  useEffect(() => {
    setFollow((prev) => followUpdate(prev, update, open));
  }, [update, open]);
  return follow;
}

export function UpdateProgressRow({ follow }: { follow: UpdateFollow }) {
  const { tag: uiLocale } = useWebI18n();
  const view = updateProgressView(follow, uiLocale);
  const news = whatsNewText(uiLocale);
  return (
    <div className={styles.progress} role="status" data-testid="update-progress">
      <div className={styles.head}>
        {view.done ? (
          <span className={styles.tick} aria-hidden>
            <Check size={13} strokeWidth={2.5} />
          </span>
        ) : (
          <span className={styles.spinner} aria-hidden />
        )}
        <div className={styles.words}>
          <span className={styles.title}>{view.title}</span>
          <span className={styles.meta}>
            {view.meta}
            {view.stepLabel ? <span className={styles.srOnly}> {view.stepLabel}</span> : null}
          </span>
        </div>
        {view.done ? (
          <RouterButtonLink
            variant="secondary"
            size="sm"
            to={WHATS_NEW_PATH as never}
            reloadDocument={whatsNewOpensFresh()}
          >
            {news.link}
          </RouterButtonLink>
        ) : null}
      </div>
      <ol className={styles.steps} aria-hidden>
        {view.steps.map((s) => (
          <li key={s.label} className={cx(styles.step, styles[s.state])}>
            <span className={styles.bar} />
            <span className={styles.label}>{s.label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
