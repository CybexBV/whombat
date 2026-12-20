import type { ConnectionState } from '@whombat/client/session';
import { useEffect, useState } from 'react';
import { Modal } from 'react-native';
import { useMobileT } from '../i18n';
import { Frame } from '../managed/ui';
import { Button } from '../ui/primitives';
import type { PushVisit } from './visit';

/** Remain above the target even when it hasn't connected far enough to mount its navigator. */
export function NotificationStatus({
  visit,
  name,
  state,
  onRetry,
}: {
  visit: PushVisit;
  name: string;
  state: ConnectionState;
  onRetry(): void;
}) {
  const { t } = useMobileT();
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  const missing = visit.phase === 'missing';
  if (!missing && visit.phase !== 'offline' && !delayed && state.status !== 'reconnecting') return null;
  return (
    <Modal onRequestClose={visit.back}>
      <Frame
        title={name}
        sub={t(missing ? 'navigation.notificationGone' : 'navigation.notificationOffline')}
        back={{ onPress: visit.back }}
      >
        {!missing ? (
          <Button
            size="lg"
            label={t('copy.copy.phone.tryAgain')}
            onPress={() => {
              visit.retry();
              onRetry();
            }}
          />
        ) : null}
      </Frame>
    </Modal>
  );
}
