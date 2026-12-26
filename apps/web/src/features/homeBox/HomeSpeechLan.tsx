import {
  type HomeConnection,
  homeAppApi,
  homeBoxStatus,
  homeSessionApi,
  localSpeechAllowed,
} from '@whombat/client/home-box-app';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { HomeLanForm } from '../homeBoxApp/HomeLanConnect';
import { onWebHomeCacheWipe } from '../homeBoxApp/startCacheWipe';
import s from './HomeDiscovery.module.css';

/** A separate, short-lived session. Losing either session invalidates the recorder's guard immediately. */
export function HomeSpeechLan({
  here,
  onLocal,
}: {
  here: HomeBoxHere;
  onLocal: (local: HomeBoxHere | null) => void;
}) {
  const { t } = useWebI18n();
  const [mode, setMode] = useState<'idle' | 'enter' | 'connected' | 'lost'>('idle');
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), []);

  const connected = (connection: HomeConnection) => {
    const state = connection.state();
    const source = here.app.reviewSession?.();
    if (
      connection.box !== here.box ||
      here.connection.state() !== here.state ||
      here.state.phase !== 'open' ||
      state.phase !== 'open' ||
      state.you.person !== here.state.you.person ||
      state.you.role !== here.state.you.role ||
      !localSpeechAllowed(state) ||
      !source?.()
    ) {
      connection.close();
      setMode('lost');
      return;
    }
    let active = true;
    const app = homeAppApi(() => (active && source() ? connection.session() : null));
    const api = homeSessionApi({ app, status: () => homeBoxStatus(here.entry, connection.state()) });
    const lost = () => {
      release.current?.();
      setMode('lost');
    };
    const off = [
      connection.subscribe(lost),
      here.connection.subscribe(lost),
      here.hub.subscribe(() => {
        if (!source() || !here.hub.entries().some((e) => e.box === here.box)) lost();
      }),
      onWebHomeCacheWipe(lost),
    ];
    release.current = () => {
      active = false;
      release.current = null;
      for (const unsubscribe of off) unsubscribe();
      connection.close();
      onLocal(null);
    };
    setMode('connected');
    onLocal({ ...here, connection, state, app, api, role: state.you.role, version: state.api });
  };

  if (!here.hub.connectLocal) return <p className={s.muted}>{t('homeLan.unsupported')}</p>;
  if (mode === 'enter')
    return <HomeLanForm here={here} onSpeech={connected} onClose={() => setMode('idle')} />;
  if (mode === 'connected') {
    return (
      <div className={s.actionsBar}>
        <span role="status">{t('homeLan.connected')}</span>
        <Button
          onClick={() => {
            release.current?.();
            setMode('idle');
          }}
        >
          {t('homeLan.disconnect')}
        </Button>
      </div>
    );
  }
  return (
    <>
      {mode === 'lost' ? (
        <p className={s.feedbackWarn} role="alert">
          {t('homeLan.lost')}
        </p>
      ) : null}
      <Button onClick={() => setMode('enter')}>{t('homeLan.title')}</Button>
    </>
  );
}
