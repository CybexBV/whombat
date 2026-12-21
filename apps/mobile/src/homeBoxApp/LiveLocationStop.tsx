/** A local way to stop even after an offline launch, without a dashboard, session or cached Home API version. */
import { homeDashboardWords } from '@whombat/client/home-box-app';
import { useState, useSyncExternalStore } from 'react';
import { AppState, View } from 'react-native';
import { DEMO } from '../data/config';
import { liveEnabled, stopLive, subscribeLive } from '../homePresence/live';
import { useI18n } from '../i18n';
import { IS_HOME } from '../product';
import { useAppActive } from '../push/active';
import { FormMessage } from '../ui/formField';
import { Radio } from '../ui/icons';
import { Button } from '../ui/primitives';
import { useHomeDevice } from './device';
import { useHomeBoxScope } from './here';

const inactive = () => () => {};

export function useLivePhone(phone: { box: string; person?: string } | null) {
  return useSyncExternalStore(
    phone ? subscribeLive : inactive,
    () => !!phone && liveEnabled(phone.box, phone.person),
  );
}

export function LiveLocationStop() {
  const here = useHomeBoxScope();
  const device = useHomeDevice();
  const active = useAppActive();
  const { rawLocale } = useI18n();
  const w = homeDashboardWords(rawLocale).people;
  const person = here?.state.phase === 'open' ? here.state.you.person : undefined;
  const available = active && IS_HOME && !DEMO && device?.demo === null && here && !here.view.notYours;
  const enabled = useLivePhone(available ? { box: here.box, person } : null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!available || (!enabled && !busy && !failed)) return null;
  const stop = async () => {
    if (busy || !enabled || AppState.currentState !== 'active') return;
    setBusy(true);
    setFailed(false);
    try {
      setFailed(!(await stopLive(here.box, person)));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <View style={{ gap: 8, paddingTop: 6 }}>
      {enabled || busy ? (
        <Button
          label={w.liveStop}
          icon={Radio}
          variant="secondary"
          wrap
          onPress={() => void stop()}
          busy={busy}
        />
      ) : null}
      <FormMessage text={failed ? w.liveStopFailed : null} />
    </View>
  );
}
