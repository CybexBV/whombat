import { Button } from '../components/Button';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { ConnectionGate } from './screens';

/** Isolated gate so catalog updates never re-render BoxRoot while the session is open. */
export function SignOutFailedGate({ onRetry }: { onRetry: () => void }) {
  const { t } = useWebI18n();
  return (
    <ConnectionGate
      title={t('box.signOutFailedTitle')}
      text={t('box.signOutFailedText')}
      actions={
        <Button variant="primary" size="lg" onClick={onRetry}>
          {COPY.connection.retry}
        </Button>
      }
    />
  );
}
