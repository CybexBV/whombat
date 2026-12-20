import type { ConnectionState } from '@whombat/client/session';
import { burrowAccentOf } from '@whombat/core';
import { useEffect, useState } from 'react';
import { Modal } from 'react-native';
import { useMobileT } from '../i18n';
import { Frame } from '../managed/ui';
import { Button } from '../ui/primitives';
import { WhombatMark } from '../ui/WhombatMark';
import { whombatNames } from '../ui/whombatNames';
import { usePreviewRecords } from './previewSenders';
import { type PushVisit, sameEnrolment } from './visit';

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
  const records = usePreviewRecords() ?? [];
  const [delayed, setDelayed] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setDelayed(true), 8000);
    return () => clearTimeout(timer);
  }, []);
  const missing = visit.phase === 'missing';
  if (!missing && visit.phase !== 'offline' && !delayed && state.status !== 'reconnecting') return null;
  // The navigator and its name provider may not have mounted yet.
  const sender = records.find((record) => sameEnrolment(visit.target, record)) ?? visit.target;
  const title = sender.name?.trim() || name;
  const labels = whombatNames([
    ...records.filter((record) => record.device !== sender.device),
    { ...sender, name: title },
  ]);
  return (
    <Modal onRequestClose={visit.back}>
      <Frame
        hero={<WhombatMark name={title} peerId={sender.peerId} accent={burrowAccentOf(sender)} size={40} />}
        title={labels.get(sender.device)?.label ?? title}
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
