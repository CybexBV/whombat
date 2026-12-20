import { Button } from '../components/Button';
import { COPY } from '../i18n/managed';
import { useWebI18n } from '../i18n/provider';
import { ConnectionGate } from '../managed/ConnectionGate';

/** Don't let an unknown sender open an unrelated Whombat while the local directory refreshes. */
export function UnknownSender({ onBack }: { onBack: () => void }) {
  const { t } = useWebI18n();
  return (
    <ConnectionGate
      title={t('copy.push.unknown')}
      text={t('copy.push.check')}
      actions={<Button onClick={onBack}>{COPY.connection.back}</Button>}
    />
  );
}
