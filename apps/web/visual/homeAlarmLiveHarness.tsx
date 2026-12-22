/**
 * Live alarm harness (dev only, served by Vite at `/visual/homeAlarmLive.html`): the alarm card, its steps and its setup
 * as Home API 2.59 has them, over the shared made-up alarm (`createDemoAlarm`), which answers as the contract does and
 * drives nothing. No Home box can be live yet: `forScreens` only draws what one would say, and every page here carries
 * a “Made up” mark.
 *
 *   /visual/homeAlarmLive.html?area=entry&theme=dark&lang=nl
 *
 * `rehearsal` and `rehearsal-exit`, `-armed`, `-entry` and `-triggered` a rehearsal; `drifted` live, but no longer as it
 * was checked; `tablet-incident` a rehearsal's incident on a shared tablet; `armed`, `exit`, `entry`, `triggered`, `silent`, `paused`, `unreached`
 * and `sensors` a live alarm; `tablet` a live entry delay on a shared tablet; `tablet-door` a lock and a gate
 * there; `tablet-away` that tablet away from home; `offline` live, and then the session went;
 * `steps` and `settings` the owner's; `routine` what a routine on the alarm says while it only rehearses; `old` a Home box at 2.58.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import type { HomeAppApi, HomeRole } from '@whombat/client/home-box-app';
import { createDemoAlarm, isAlarmCall, isAlarmLiveCall } from '@whombat/client/home-box-app/fake-guard';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { StrictMode, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { HomeAlarm, type HomeAlarmPlace } from '../src/features/homeBox/HomeAlarm';
import { HomeAlarmSetup } from '../src/features/homeBox/HomeAlarmSetup';
import { AlarmRuleWaits } from '../src/features/homeBox/HomeRuleEditorAlarm';
import page from '../src/features/homeBox/HomeSection.module.css';
import s from '../src/features/homeBox/Household.module.css';
import settings from '../src/features/homeBoxApp/HomePeoplePage.module.css';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'rehearsal';
writeStoredTheme(theme);
applyTheme(theme);

const FEMKE = 'hp_femkebrookendaaa';
const LOTTE = 'hp_lottebrookendaaa';
const JOOST = 'hp_joostbrookendaaa';
const PEOPLE: { person: string; name: string; role: HomeRole; ways: unknown[] | null }[] = [
  { person: FEMKE, name: 'Femke', role: 'owner', ways: null },
  { person: LOTTE, name: 'Lotte', role: 'admin', ways: null },
  { person: JOOST, name: 'Joost van der Linden-Bakker', role: 'member', ways: null },
];
const tablet = area.startsWith('tablet');
const route = area === 'tablet-away' ? 'own_link' : 'home_network';
const me = PEOPLE[area === 'tablet' ? 2 : 0] as (typeof PEOPLE)[number];
const minor = area === 'old' ? 58 : 59;

const device = (id: string, name: string, kind: string, values: unknown[]) => ({
  id,
  name,
  room: 'r1',
  roomName: 'Hall',
  kind,
  maker: 'zigbee',
  where: 'model',
  main: null,
  more: values,
  compare: 'not_compared',
});
const value = (id: string, name: string, reading: unknown, range: unknown = null, writable = false) => ({
  id,
  name,
  reading,
  range,
  since: null,
  compare: 'not_compared',
  writable,
});
const DEVICES = [
  device('front-lock', 'Front door lock', 'lock', []),
  device('drive-gate', 'Drive gate', 'gate', []),
  device('attic-shake', 'Attic window sensor', 'sensor', [
    value(
      'attic-shake.vibration',
      'Vibration',
      { kind: 'state', state: 'still' },
      { kind: 'state', states: ['still', 'vibration'] },
    ),
  ]),
  device('landing-buzzer', 'Landing buzzer', 'power', [
    value('landing-buzzer.on', 'Power', { kind: 'on', on: false }, { kind: 'on' }, true),
  ]),
];

/** A routine that starts from the alarm, on its own page. */
const ROUTINE = {
  kind: 'steps',
  when: [{ on: 'alarm', partition: 'house', to: 'armed' }],
  onlyIf: [],
  do: [],
  until: null,
} as unknown as Parameters<typeof AlarmRuleWaits>[0]['body'];

function standIn(): HomeAppApi {
  const alarm = createDemoAlarm(
    () => Date.now(),
    (id) => PEOPLE.some((p) => p.person === id),
    { owner: FEMKE, admin: LOTTE, member: JOOST },
    { ready: area !== 'old' && area !== 'tablet-door', shared: () => tablet },
  );
  alarm.giveCode(FEMKE, '482913');
  const live = { partition: 'house' } as const;
  if (area === 'armed' || area === 'offline' || area === 'tablet-away')
    alarm.forScreens({ ...live, phase: 'armed' });
  if (area === 'exit') alarm.forScreens({ ...live, phase: 'exit', seconds: 28 });
  for (const phase of ['exit', 'armed', 'entry', 'triggered'] as const)
    if (area === `rehearsal-${phase}`) alarm.forScreens({ ...live, phase, seconds: 26, rehearsal: true });
  if (area === 'drifted') alarm.forScreens({ ...live, phase: 'armed', reopened: ['alert_test'] });
  if (area === 'entry' || area === 'tablet') alarm.forScreens({ ...live, phase: 'entry', seconds: 26 });
  if (area === 'triggered') alarm.forScreens({ ...live, phase: 'triggered' });
  if (area === 'silent')
    alarm.forScreens({ ...live, phase: 'triggered', audible: false, zone: 'panic_button' });
  if (area === 'paused') alarm.forScreens({ ...live, phase: 'armed', paused: true });
  if (area === 'unreached') alarm.forScreens({ ...live, phase: 'armed', reach: { people: 0 } });
  if (area === 'sensors') {
    alarm.forScreens({ ...live, phase: 'disarmed' });
    alarm.sensor('front_door', { confirmed: false });
    alarm.sensor('hall_motion', {
      now: 'unknown',
      heard: new Date(Date.now() - 9 * 3_600_000).toISOString(),
    });
    alarm.sensor('shed_door', { battery: 'low', fit: 'extra', fitWhy: ['open_network'] });
  }
  const viewer = { person: me.person, role: me.role } as Parameters<typeof alarm.answer>[2];
  const call = async (name: string, input: Record<string, unknown>) => {
    if (isAlarmCall(name as never)) return alarm.answer(name as never, input, viewer, route);
    if (isAlarmLiveCall(name as never)) return alarm.answerLive(name as never, input, viewer, route);
    if (name === 'people')
      return { you: me.person, people: PEOPLE.map((p) => ({ ...p, since: '2026-01-01T10:00:00+01:00' })) };
    if (name === 'me')
      return {
        person: me.person,
        name: me.name,
        role: me.role,
        since: '2026-01-01T10:00:00+01:00',
        ways: [{ way: 'hw_halltabletaaaaaa', name: 'Hall tablet', kind: 'browser' }],
      };
    if (name === 'devices') return { rows: DEVICES, next: null };
    if (name === 'access') return { points: [], checked: new Date().toISOString() };
    throw new Error(`the harness doesn’t answer ${name}`);
  };
  return { call: call as HomeAppApi['call'] };
}

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(standIn);
  const [client] = useState(() => makeHomeBoxQueryClient());
  const [connected, setConnected] = useState(true);
  useEffect(() => {
    if (area !== 'offline') return;
    const id = setTimeout(() => setConnected(false), 600);
    return () => clearTimeout(id);
  }, []);
  const o = useMemo(() => ({ locale: tag, timeZone: 'Europe/Amsterdam' }), [tag]);
  const place: HomeAlarmPlace = useMemo(
    () => ({
      app,
      box: 'hb_brookend',
      version: { major: 2, minor },
      role: me.role,
      route: connected ? route : null,
      connected,
      person: connected ? me.person : null,
      session: connected ? `${me.person}|${me.role}|${route}` : null,
    }),
    [app, connected],
  );
  return (
    <QueryClientProvider client={client}>
      <div className={page.scroll} data-home-alarm-live={area}>
        <p style={{ margin: '8px 16px', color: 'var(--mut)', fontSize: '0.8rem' }}>
          Made up · no alarm is live
        </p>
        {area === 'routine' ? (
          <div className={page.page}>
            <div className={page.body}>
              <AlarmRuleWaits app={app} minor={minor} body={ROUTINE} locale={tag ?? null} />
            </div>
          </div>
        ) : area === 'settings' || area === 'steps' ? (
          <div className={`${settings.page} ${settings.pageWide}`}>
            <HomeAlarmSetup place={place} o={o} />
          </div>
        ) : (
          <div className={page.page}>
            <div className={page.body}>
              <div className={s.root}>
                <div className={s.columns}>
                  <div className={s.column}>
                    <HomeAlarm place={place} o={o} setupHref="/settings" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </QueryClientProvider>
  );
}

function Harness() {
  const [services] = useState(() => createAppServices({ fixtures: true }));
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({ component: Area }),
      history: createMemoryHistory({ initialEntries: ['/'] }),
      notFoundMode: 'root',
    }),
  );
  return (
    <Providers services={services}>
      <RouterProvider router={router} />
    </Providers>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root element');
createRoot(root).render(
  <StrictMode>
    <Harness />
  </StrictMode>,
);
