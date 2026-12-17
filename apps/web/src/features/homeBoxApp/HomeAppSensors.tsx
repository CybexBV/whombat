/**
 * A person's phone battery sharing in a Home box's Settings on the web (Home API 2.27, `app.sensors`): their own
 * sharings with when each ends and Stop, and what people share with everyone. Only the Home app on a phone starts
 * sharing, so the web says where to start and never offers it; a browser never measures anything. Readings that are no
 * longer current say so as the clock moves on, and a sharing past its end shows nothing.
 */
import {
  type AppSensorBinding,
  homeAppErrorText,
  homeAppSensorHouseholdView,
  homeAppSensorMineView,
  homeAppSensorRefusalText,
  homeAppSensorsAccess,
  homeAppSensorsSpoken,
  homeAppSensorsWords,
} from '@whombat/client/home-box-app';
import {
  useHomeAppSensorChange,
  useHomeAppSensorsHousehold,
  useHomeAppSensorsMine,
} from '@whombat/client/home-box-app/react';
import { BatteryMedium, CircleAlert, ShieldCheck, Smartphone, Users } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import {
  Announcer,
  Button,
  Card,
  Notice,
  Row,
  useAnnouncer,
  useHouseholdOptions,
} from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';

/** Whether Settings shows phone battery sharing: a Home box from 2.27. */
export function homeAppSensorsShown(here: Pick<HomeBoxHere, 'version'>): boolean {
  return homeAppSensorsSpoken(here.version);
}

/** The clock, moved on every half minute so readings stop counting as current on time. */
function useNow(ms = 30_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

export function HomeAppSensorsCard({ here }: { here: HomeBoxHere }) {
  const o = useHouseholdOptions();
  const w = useMemo(() => homeAppSensorsWords(o.locale), [o.locale]);
  const connected = here.state.phase === 'open';
  // A browser is never a phone's own way in: it shows and stops, and says where sharing starts.
  const access = homeAppSensorsAccess({ version: here.version, surface: 'web', way: null, connected });
  const shown = access.view === 'shown';
  const mine = useHomeAppSensorsMine(here.app, shown && connected);
  const household = useHomeAppSensorsHousehold(here.app, shown && connected);
  const change = useHomeAppSensorChange(here.app, here.box);
  const { said, say } = useAnnouncer();
  const now = useNow();
  const mineView = useMemo(
    () => (mine.data ? homeAppSensorMineView(mine.data, now, o) : null),
    [mine.data, now, o],
  );
  const householdView = useMemo(
    () => (household.data ? homeAppSensorHouseholdView(household.data, now, o) : null),
    [household.data, now, o],
  );
  if (!shown) return null;
  const canStop = access.canStop && !change.sending && change.state.status !== 'lost';
  const stop = async (binding: AppSensorBinding['binding']) => {
    const done = await change.revoke(binding);
    if (done.status === 'revoked') say(done.again ? w.stoppedAgain : w.stopped);
  };
  const s = change.state;
  return (
    <>
      <Card title={w.title} data="app-sensors">
        <Notice icon={ShieldCheck} data="app-sensors-privacy">
          {w.privacy} {w.foreground}
        </Notice>
        <Notice icon={Smartphone} data="app-sensors-phone-only">
          {w.notPhone}
        </Notice>
        {!connected ? (
          <Notice icon={CircleAlert} data="app-sensors-offline" role="status">
            {w.access.offline}
          </Notice>
        ) : null}
        {s.status === 'lost' ? (
          <Notice
            icon={CircleAlert}
            data="app-sensors-lost"
            role="alert"
            action={
              <Button onClick={() => void change.retry()} disabled={change.sending}>
                {w.tryAgain}
              </Button>
            }
          >
            {w.lost}
          </Notice>
        ) : s.status === 'refused' ? (
          <Notice icon={CircleAlert} data="app-sensors-refused" role="alert">
            {homeAppSensorRefusalText(s.why, o)}
          </Notice>
        ) : s.status === 'failed' ? (
          <Notice icon={CircleAlert} data="app-sensors-failed" role="alert">
            {homeAppErrorText(s.error, o)}
          </Notice>
        ) : null}
        <div data-app-sensors-mine="">
          {mine.isError && !mineView ? (
            <Notice icon={CircleAlert} role="alert">
              {w.access.failed}
            </Notice>
          ) : !mineView ? (
            <Row icon={Smartphone} title={w.mine.title} detail={w.access.loading} />
          ) : mineView.length === 0 ? (
            <Row icon={Smartphone} title={w.mine.title} detail={w.mine.none} data="app-sensors-none" />
          ) : (
            mineView.map((b) => (
              <Row
                key={b.binding}
                icon={Smartphone}
                title={b.device}
                detail={[b.shares, b.until, ...b.readings.map((r) => `${r.value} · ${r.when}`), b.noReading]
                  .filter(Boolean)
                  .join(' · ')}
                data={`app-sensors-binding-${b.binding}`}
                end={
                  b.active ? (
                    <Button
                      onClick={() => void stop(b.binding)}
                      disabled={!canStop}
                      label={`${w.stop} · ${b.device}`}
                    >
                      {s.status === 'sending' && s.change.kind === 'revoke' && s.change.binding === b.binding
                        ? w.stopping
                        : w.stop}
                    </Button>
                  ) : undefined
                }
              />
            ))
          )}
        </div>
      </Card>
      <Card title={w.household.title} data="app-sensors-household">
        {!householdView ? (
          <Row icon={Users} title={w.household.title} detail={w.access.loading} />
        ) : householdView.none ? (
          <Row icon={Users} title={w.household.none} />
        ) : (
          <>
            {householdView.phones.map((p) => (
              <Row
                key={p.key}
                icon={BatteryMedium}
                title={p.title}
                detail={
                  p.noReading ?? p.readings.map((r) => `${r.label}: ${r.value} · ${r.when}`).join(' · ')
                }
                data="app-sensors-phone"
              />
            ))}
            {householdView.more ? <Row icon={Users} title={householdView.more} /> : null}
          </>
        )}
      </Card>
      <Announcer said={said} />
    </>
  );
}
