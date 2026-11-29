/**
 * A machine's page when its machine can't be read (Whombat server-pages.md): not a red line alone, but what may have
 * happened in plain words, the way back to its server's machines, the assistant, and Try again.
 */
import { useTheAgent } from '@whombat/client/react';
import { Button } from '../../../components/Button';
import { liveT } from '../../../i18n/live';
import { useWebI18n } from '../../../i18n/provider';
import { Card } from '../parts';
import { useThingSearch } from '../search';
import styles from '../Things.module.css';

export function GuestMissing({
  burrow,
  serverName,
  guestName,
  onRetry,
}: {
  burrow: string;
  serverName: string;
  /** Its name when the server's list still has it; else none. */
  guestName?: string | null;
  onRetry: () => void;
}) {
  const { t } = useWebI18n();
  const [, set] = useThingSearch();
  const { words } = useTheAgent(burrow);
  const what = guestName ? `“${guestName}”` : liveT('srv.thisMachine');
  return (
    <Card>
      <div className={styles.missing} role="alert">
        <p>{liveT('srv.guestMissingLine', { server: serverName, what })}</p>
        <div className={styles.missingActs}>
          <Button variant="primary" onClick={() => set({ guest: undefined, gtab: undefined, tab: 'guests' })}>
            {liveT('srv.backToServersMachines', { server: serverName })}
          </Button>
          <Button onClick={() => set({ ask: '1' }, { replace: true })}>{words.ask}</Button>
          <Button variant="link" onClick={onRetry}>
            {t('common.tryAgain')}
          </Button>
        </div>
      </div>
    </Card>
  );
}
