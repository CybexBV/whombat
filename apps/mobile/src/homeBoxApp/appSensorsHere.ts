/**
 * This phone's battery reports to a Home box (Home API 2.27, `app.sensors`), kept while that Home box's pages are open:
 * only while this phone's own sharing holds, the app is in front and the session is open. It measures the battery then
 * and sends what the sharing grants, and again every quarter hour while that lasts. In the background, offline or
 * without a sharing it measures nothing and sends nothing; it never reads where the phone is or its network. The
 * person starts and stops sharing in Settings (`AppSensorsPart.tsx`).
 */
import { homeAppSensorsSpoken, homeAppSensorThisBinding } from '@whombat/client/home-box-app';
import {
  useHomeAppSensorReport,
  useHomeAppSensorsMine,
  useHomeAppSensorUpkeep,
} from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { readPhoneBattery } from '../../modules/whombat-battery';
import type { HomeBoxHere } from './here';

/** The API a Home box speaks: from its open session, else as last known. */
export function homeVersionOf(here: Pick<HomeBoxHere, 'state' | 'version'>) {
  return here.state.phase === 'open' ? here.state.api : (here.version ?? null);
}

/** Only an explicitly active app can measure or share battery readings. */
export function useAppInFront(): boolean {
  const [front, setFront] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => setFront(next === 'active'));
    return () => sub.remove();
  }, []);
  return front;
}

/** The clock, moved on every half minute so readings and sharings stop counting as current on time. */
export function useHalfMinuteClock(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** Keeps this phone's reports for one Home box; draws nothing. */
export function HomeAppSensorsHere({ here }: { here: HomeBoxHere }) {
  const connected = here.state.phase === 'open';
  const spoken = homeAppSensorsSpoken(homeVersionOf(here));
  const mine = useHomeAppSensorsMine(here.app, spoken && connected);
  const now = useHalfMinuteClock();
  const binding = homeAppSensorThisBinding(mine.data, now);
  const foreground = useAppInFront();
  const report = useHomeAppSensorReport(
    foreground && spoken && connected ? here.app : null,
    binding,
    readPhoneBattery,
  );
  useHomeAppSensorUpkeep({
    send: report.send,
    bound: binding?.binding ?? null,
    foreground,
    connected: spoken && connected,
  });
  return null;
}
