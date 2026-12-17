/**
 * Home alarm harness (dev only, served by Vite at `/visual/homeAlarm.html`). Draws the alarm card of Home
 * (`features/homeBox/HomeAlarm.tsx`) beside the Around the house card it sits with, and the owner's alarm setup of
 * Settings (`HomeAlarmSetup.tsx`), with the app's providers and styles over a stand-in Home box for Brook End, an
 * invented home. The stand-in answers as the contract does and never drives anything: every lock and gate request is
 * withheld, and a save is always switched off.
 *
 *   /visual/homeAlarm.html?area=home&theme=dark&lang=nl     one area: home, owner, relay, offline, older, settings, start
 *
 * `home` is a member on the home network at 2.34 who may arm the house and open the garden gate; `owner` the owner, with
 * an incident in the garage to acknowledge and what stands between the rehearsal and live equipment; `relay` the member
 * through a Whombat; `offline` the session away; `older` a Home box at 2.33 (no alarm); `settings` the owner's setup and
 * `start` the owner's setup with no alarm yet.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import {
  type HomeAlarmValueChoice,
  type HomeAppApi,
  type HomeRole,
  type HomeRoute,
  homeAlarmAddPartition,
  homeAlarmAddSiren,
  homeAlarmAddZone,
  homeAlarmGrantSet,
  homeHouseholdWords,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { Armchair, LampFloor } from 'lucide-react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { HomeAlarm, type HomeAlarmPlace } from '../src/features/homeBox/HomeAlarm';
import { HomeAlarmSetup } from '../src/features/homeBox/HomeAlarmSetup';
import page from '../src/features/homeBox/HomeSection.module.css';
import s from '../src/features/homeBox/Household.module.css';
import { Card, Row } from '../src/features/homeBox/householdParts';
import settings from '../src/features/homeBoxApp/HomePeoplePage.module.css';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'home';
writeStoredTheme(theme);
applyTheme(theme);

/* Brook End, an invented home ------------------------------------------------------------------------------------- */

const FEMKE = 'hp_femkebrookendaaa';
const JOOST = 'hp_joostbrookendaaa';
const LOTTE = 'hp_lottebrookendaaa';
const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();

const PARTITIONS = [
  {
    id: 'main',
    name: 'House',
    modes: ['armed_away', 'armed_home'],
    phase: 'disarmed',
    mode: null,
    since: at(-180),
    deadline: null,
    sirenUntil: null,
    audible: false,
    bypassed: [],
    maxBypass: 1,
    remoteDisarm: false,
    blocking: [
      { kind: 'zone', id: 'study_window', problem: 'open', tamper: false },
      { kind: 'access', id: 'back_lock', problem: 'not_secured' },
    ],
    lockedUntil: null,
  },
  {
    id: 'garage',
    name: 'Garage and the workshop behind it',
    modes: ['armed_away'],
    phase: 'armed',
    mode: 'armed_away',
    since: at(-600),
    deadline: null,
    sirenUntil: null,
    audible: false,
    bypassed: [],
    maxBypass: 0,
    remoteDisarm: true,
    blocking: [],
    lockedUntil: null,
  },
];
const ZONES = [
  {
    id: 'front_door',
    name: 'Front door',
    partition: 'main',
    type: 'entry_exit',
    modes: ['armed_away', 'armed_home'],
    bypassable: false,
  },
  {
    id: 'study_window',
    name: 'Study window',
    partition: 'main',
    type: 'instant',
    modes: ['armed_away'],
    bypassable: true,
  },
  {
    id: 'hall_motion',
    name: 'Hall motion',
    partition: 'main',
    type: 'follower',
    modes: ['armed_away'],
    bypassable: false,
  },
  {
    id: 'garage_door',
    name: 'Garage door',
    partition: 'garage',
    type: 'instant',
    modes: ['armed_away'],
    bypassable: false,
  },
];
const ACCESS = [
  {
    id: 'back_lock',
    name: 'Back door lock',
    kind: 'lock',
    partition: 'main',
    armRequiresSecured: true,
    remoteRelease: false,
    secured: 'not_secured',
    lockedUntil: null,
  },
  {
    id: 'garden_gate',
    name: 'Garden gate',
    kind: 'gate',
    partition: null,
    armRequiresSecured: false,
    remoteRelease: true,
    secured: 'secured',
    lockedUntil: null,
  },
];

/** One person's copy, as Home makes it: their own rights, and for the owner what stands before live equipment. */
function statusFor(person: string) {
  const owner = person === FEMKE;
  const you = owner
    ? { arm: ['main', 'garage'], disarm: ['main', 'garage'], access: ['back_lock', 'garden_gate'] }
    : { arm: ['main'], disarm: [], access: ['garden_gate'] };
  const latches = owner
    ? [
        {
          id: 3,
          partition: 'garage',
          kind: 'intrusion',
          items: [{ kind: 'zone', id: 'garage_door' }],
          openedAt: at(-20),
          updatedAt: at(-18),
          count: 2,
          acknowledgedAt: null,
        },
      ]
    : [];
  return {
    status: 'alarm',
    revision: 31,
    setupRevision: 4,
    operation: 'shadow',
    outputs: 'disconnected',
    fault: null,
    fenced: false,
    checked: new Date(Date.now() - 2_000).toISOString(),
    partitions: PARTITIONS,
    zones: ZONES,
    sirens: [{ id: 'hall_siren', name: 'Hall siren', partitions: ['main', 'garage'], told: false }],
    access: ACCESS,
    latches,
    you,
    gaps: owner
      ? {
          digest: 'a'.repeat(64),
          engine: 'local-alarm/1',
          missing: [
            'security_review',
            'handback_rehearsal',
            'walk_test',
            'owner_enable',
            'release_not_cleared',
            'outputs_disconnected',
          ],
          walkTestPending: ['hall_motion'],
          peopleGone: [],
        }
      : null,
    needed: owner ? [{ need: 'acknowledge', partition: 'garage', latches: [3], you: true }] : [],
  };
}

const value = (deviceId: string, valueId: string, label: string, sense: 'open' | 'presence' | 'on') =>
  ({ deviceId, valueId, label, room: 'Hall', sense }) as HomeAlarmValueChoice;
const SAVED = (() => {
  let d = homeAlarmAddPartition(null, 'House', ['armed_away', 'armed_home']);
  d = homeAlarmAddPartition(d, 'Garage and the workshop behind it', ['armed_away']);
  // The id Home's rules allow for that long name.
  const garage = d.partitions[1]?.id as string;
  d = homeAlarmAddZone(d, {
    partition: 'house',
    name: 'Front door',
    type: 'entry_exit',
    value: value('front-contact', 'front-contact.open', 'Front door contact · Open', 'open'),
  });
  d = homeAlarmAddZone(d, {
    partition: 'house',
    name: 'Study window',
    type: 'instant',
    value: value('study-contact', 'study-contact.open', 'Study window contact · Open', 'open'),
  });
  d = homeAlarmAddZone(d, {
    partition: garage,
    name: 'Garage door',
    type: 'instant',
    value: value('garage-contact', 'garage-contact.open', 'Garage door contact · Open', 'open'),
  });
  d = homeAlarmAddSiren(d, {
    name: 'Hall siren',
    value: value('hall-sounder', 'hall-sounder.on', 'Hall sounder · Power', 'on'),
  });
  for (const right of ['arm', 'disarm'] as const) {
    d = homeAlarmGrantSet(d, FEMKE, right, 'house', true);
    d = homeAlarmGrantSet(d, FEMKE, right, garage, true);
  }
  return homeAlarmGrantSet(d, JOOST, 'arm', 'house', true);
})();

const PEOPLE = {
  you: FEMKE,
  people: [
    { person: FEMKE, name: 'Femke', role: 'owner', since: at(-60 * 24 * 400), ways: null },
    {
      person: JOOST,
      name: 'Joost van der Linden-Bakker',
      role: 'member',
      since: at(-60 * 24 * 90),
      ways: null,
    },
    { person: LOTTE, name: 'Lotte', role: 'admin', since: at(-60 * 24 * 30), ways: null },
  ],
};

const device = (
  id: string,
  name: string,
  valueId: string,
  valueName: string,
  reading: unknown,
  writable = false,
  { kind = 'sensor', range, more = [] }: { kind?: string; range?: unknown; more?: unknown[] } = {},
) => ({
  id,
  name,
  room: 'r1',
  roomName: 'Hall',
  kind,
  maker: 'zigbee',
  where: 'model',
  main: { id: valueId, name: valueName, reading, since: null, compare: 'not_compared', writable, range },
  more,
  compare: 'not_compared',
});
const extra = (id: string, name: string, reading: unknown, range?: unknown) => ({
  id,
  name,
  reading,
  since: null,
  compare: 'not_compared',
  writable: false,
  range,
});
const DEVICES = [
  // The front contact has a tamper input of its own, for the zone's sheet.
  device(
    'front-contact',
    'Front door contact',
    'front-contact.open',
    'Open',
    { kind: 'open', open: false },
    false,
    {
      more: [extra('front-contact.tamper', 'Tamper', { kind: 'on', on: false })],
    },
  ),
  device('study-contact', 'Study window contact', 'study-contact.open', 'Open', { kind: 'open', open: true }),
  device('garage-contact', 'Garage door contact', 'garage-contact.open', 'Open', {
    kind: 'open',
    open: false,
  }),
  device('landing-pir', 'Landing movement sensor', 'landing-pir.presence', 'Movement', {
    kind: 'presence',
    present: false,
  }),
  device('hall-sounder', 'Hall sounder', 'hall-sounder.on', 'Power', { kind: 'on', on: false }, true),
  device('shed-sounder', 'Shed sounder', 'shed-sounder.on', 'Power', { kind: 'on', on: false }, true),
  // A lock and a gate to add from scratch, and the gate's safety beam: Home only rehearses, nothing moves.
  device('back-lock', 'Back door lock', 'back-lock.on', 'Bolt', { kind: 'on', on: true }, true, {
    kind: 'power',
    range: { kind: 'on' },
    more: [
      extra(
        'back-lock.state',
        'Lock',
        { kind: 'state', state: 'locked' },
        { kind: 'state', states: ['locked', 'unlocked'] },
      ),
    ],
  }),
  device(
    'garden-gate',
    'Garden gate motor',
    'garden-gate.position',
    'Position',
    { kind: 'number', value: 100, unit: '%' },
    true,
    {
      kind: 'contact',
      range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' },
      more: [extra('garden-gate.closed', 'Closed', { kind: 'open', open: false })],
    },
  ),
  device('gate-beam', 'Gate safety beam', 'gate-beam.presence', 'Beam', { kind: 'presence', present: false }),
];

function standIn(person: string, empty: boolean): HomeAppApi {
  const call = async (name: string, input: Record<string, unknown>) => {
    switch (name) {
      case 'alarm':
        return empty ? { status: 'none' } : statusFor(person);
      case 'alarm.arm':
      case 'alarm.disarm':
      case 'alarm.acknowledge':
      case 'alarm.reset':
        return { status: 'done', revision: 32 };
      // Locks and gates: checked, recorded and held back. Nothing moves.
      case 'alarm.access.release':
      case 'alarm.access.secure':
        return { status: 'withheld', revision: 32 };
      case 'people':
        return PEOPLE;
      case 'devices':
        return { rows: DEVICES, next: null };
      case 'alarm.setup':
        return empty
          ? {
              status: 'setup',
              revision: 0,
              setup: null,
              digest: null,
              operation: 'off',
              savedAt: null,
              undo: null,
            }
          : {
              status: 'setup',
              revision: 4,
              setup: SAVED,
              digest: 'b'.repeat(64),
              operation: 'shadow',
              savedAt: at(-60 * 26),
              undo: { to: 'previous', revision: 3, digest: 'c'.repeat(64) },
            };
      case 'alarm.setup.preview':
        return {
          status: 'preview',
          revision: Number(input.revision),
          change: input.from === 'undo' ? 'restore' : 'save',
          ready: true,
          digest: 'd'.repeat(64),
          issues: [],
          notes: [],
          owns: [{ kind: 'siren', id: 'hall_siren', valueId: 'hall-sounder.on' }],
          frees: [],
          grants: [
            {
              person: JOOST,
              gains: { arm: [], disarm: ['house'], access: [] },
              loses: { arm: [], disarm: [], access: [] },
            },
          ],
          clears: { latches: 0, lockouts: 0, evidence: false },
          armed: [],
          confirm: 'e'.repeat(64),
          expires: at(5),
        };
      case 'alarm.setup.save':
        return { status: 'saved', change: 'save', revision: 5, digest: 'd'.repeat(64), operation: 'off' };
      case 'alarm.operation':
        return { status: 'set', revision: 4, operation: input.operation };
      default:
        throw new Error(`the harness doesn’t answer ${name}`);
    }
  };
  return { call: call as HomeAppApi['call'] };
}

const SETUP: Record<
  string,
  { minor: number; role: HomeRole; route: HomeRoute; connected: boolean; person: string; empty?: boolean }
> = {
  home: { minor: 34, role: 'member', route: 'home_network', connected: true, person: JOOST },
  owner: { minor: 34, role: 'owner', route: 'home_network', connected: true, person: FEMKE },
  relay: { minor: 34, role: 'member', route: 'whombat', connected: true, person: JOOST },
  offline: { minor: 34, role: 'member', route: 'home_network', connected: false, person: JOOST },
  older: { minor: 33, role: 'member', route: 'home_network', connected: true, person: JOOST },
  settings: { minor: 34, role: 'owner', route: 'home_network', connected: true, person: FEMKE },
  start: { minor: 34, role: 'owner', route: 'home_network', connected: true, person: FEMKE, empty: true },
};
const setup = SETUP[area] ?? (SETUP.home as (typeof SETUP)[string]);

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(() => standIn(setup.person, setup.empty === true));
  const [client] = useState(() => makeHomeBoxQueryClient());
  const o = useMemo(() => ({ locale: tag, timeZone: 'Europe/Amsterdam' }), [tag]);
  const place: HomeAlarmPlace = useMemo(
    () => ({
      app,
      box: 'hb_brookend',
      version: { major: 2, minor: setup.minor },
      role: setup.role,
      route: setup.connected ? setup.route : null,
      connected: setup.connected,
      person: setup.connected ? setup.person : null,
      session: setup.connected ? `${setup.person}|${setup.role}|${setup.route}` : null,
    }),
    [app],
  );
  return (
    <QueryClientProvider client={client}>
      <div className={page.scroll} data-home-alarm-area={area}>
        {area === 'settings' || area === 'start' ? (
          <div className={`${settings.page} ${settings.pageWide}`}>
            <HomeAlarmSetup place={place} o={o} />
          </div>
        ) : (
          <div className={page.page}>
            <div className={page.body}>
              <div className={s.root}>
                <div className={s.columns}>
                  <div className={s.column}>
                    <Card title={homeHouseholdWords(tag).home.around} data="around">
                      <Row
                        icon={Armchair}
                        title="Living room"
                        detail="20.5 °C · 2 lights on"
                        data="room:living"
                      />
                      <Row icon={LampFloor} title="Hall" detail="Lights off" data="room:hall" />
                    </Card>
                  </div>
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
