/**
 * Home players and screens harness (dev only, served by Vite at `/visual/homeMedia.html`). Draws the players card of
 * Home (`features/homeBox/HouseholdMedia.tsx`) beside the Around the house card it sits under, and an automation's
 * player and screen review with its grant (`HomeMediaGrant.tsx`), with the app's providers and styles over a stand-in
 * Home box for Larkspur Lane, an invented home: no real player, account or service.
 *
 *   /visual/homeMedia.html?area=home&theme=dark&lang=nl     one area: home, relay, offline, older, rule, ruleRelay
 *
 * `home` is a member on the home network at 2.35, `relay` the same through a Whombat, `offline` the session away,
 * `older` a Home box at 2.34 (no players), `rule` an owner's automation with a grant that holds and `ruleRelay` an
 * owner's automation through a Whombat with a step that blocks and a grant that ended.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { homeMediaNames } from '@whombat/client/home-box';
import {
  type HomeAppApi,
  type HomeRole,
  type HomeRoute,
  homeHouseholdWords,
  homeMediaAccess,
  type MediaGroupRow,
  type MediaPlayerRow,
  type MediaReviewOutput,
} from '@whombat/client/home-box-app';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { Armchair, LampFloor } from 'lucide-react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import { HomeMediaReviewCard } from '../src/features/homeBox/HomeMediaGrant';
import page from '../src/features/homeBox/HomeSection.module.css';
import s from '../src/features/homeBox/Household.module.css';
import type { HomeCamerasPlace } from '../src/features/homeBox/HouseholdCameras';
import { HouseholdMedia } from '../src/features/homeBox/HouseholdMedia';
import { Card, Row } from '../src/features/homeBox/householdParts';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'home';
writeStoredTheme(theme);
applyTheme(theme);

/* Larkspur Lane, an invented home --------------------------------------------------------------------------------- */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const ROOMS = new Map([
  ['lounge', 'Lounge'],
  ['cinema', 'Cinema room'],
  ['kitchen', 'Kitchen'],
  ['porch', 'Porch'],
]);

const SPEAKER: MediaPlayerRow = {
  player: 'lounge-speaker',
  device: 'lounge-speaker',
  name: 'Lounge speaker',
  room: 'lounge',
  kind: 'media_player',
  via: 'heos',
  private: false,
  availability: 'online',
  fresh: true,
  observed: ago(1),
  power: 'on',
  playback: 'playing',
  appliance: 'ready',
  volume: 24,
  muted: false,
  source: null,
  radio: 'harbour-fm',
  screen: null,
  group: 'downstairs',
  lampHours: null,
  faults: [],
  manual: null,
  last: { by: 'rule', act: 'set_volume', outcome: 'confirmed', uncertain: false, why: null, at: ago(35) },
  may: {
    permission: 'allowed',
    acts: [
      'set_volume',
      'step_volume',
      'set_mute',
      'tune_radio',
      'group_join',
      'group_leave',
      'group_volume',
    ],
    sources: [],
    presets: [
      { preset: 'harbour-fm', name: 'Harbour FM', band: 'fm' },
      { preset: 'meadow-jazz', name: 'Meadow Jazz', band: 'dab' },
    ],
    keys: [],
    maxVolume: 60,
  },
};
const KITCHEN: MediaPlayerRow = {
  ...SPEAKER,
  player: 'kitchen-radio',
  device: 'kitchen-radio',
  name: 'Kitchen radio',
  room: 'kitchen',
  kind: 'radio_tuner',
  volume: 18,
  last: null,
  may: null,
};
const PROJECTOR: MediaPlayerRow = {
  ...SPEAKER,
  player: 'cinema-projector',
  device: 'cinema-projector',
  name: 'Cinema projector',
  room: 'cinema',
  kind: 'projector',
  via: 'pjlink',
  power: 'standby',
  playback: 'idle',
  volume: null,
  radio: null,
  source: 'hdmi-1',
  group: null,
  lampHours: 1840,
  last: null,
  may: {
    permission: 'ask',
    acts: ['display_power', 'select_source', 'remote_action'],
    sources: [
      { source: 'hdmi-1', name: 'Film player', kind: 'hdmi' },
      { source: 'hdmi-2', name: 'Games console', kind: 'hdmi' },
    ],
    presets: [],
    keys: ['av_mute_on', 'av_mute_off', 'menu', 'back', 'up', 'down', 'left', 'right', 'select'],
    maxVolume: 0,
  },
};
const SCREEN: MediaPlayerRow = {
  ...PROJECTOR,
  player: 'cinema-screen',
  device: 'cinema-screen',
  name: 'Cinema screen',
  kind: 'projection_screen',
  via: 'home_device',
  power: 'unknown',
  source: null,
  lampHours: null,
  screen: { state: 'up', position: 0 },
  may: {
    permission: 'allowed',
    acts: ['screen_power'],
    sources: [],
    presets: [],
    keys: [],
    maxVolume: 0,
  },
};
const PORCH: MediaPlayerRow = {
  ...SPEAKER,
  player: 'porch-speaker',
  device: 'porch-speaker',
  name: 'Porch speaker',
  room: 'porch',
  availability: 'offline',
  fresh: false,
  observed: ago(60 * 26),
  playback: 'stopped',
  group: null,
  radio: null,
  last: {
    by: 'person',
    act: 'set_mute',
    outcome: 'failed',
    uncertain: true,
    why: 'timeout',
    at: ago(60 * 26),
  },
};
// A member can only choose players in the same room. Keep the kitchen player in a different room.
const SECOND: MediaPlayerRow = {
  ...SPEAKER,
  player: 'lounge-radio',
  device: 'lounge-radio',
  name: 'Lounge radio',
  last: null,
  group: null,
};
const PLAYERS = [SPEAKER, SECOND, PROJECTOR, SCREEN, KITCHEN, PORCH];
const GROUPS: MediaGroupRow[] = [
  {
    group: 'downstairs',
    name: 'Downstairs',
    leader: 'lounge-speaker',
    members: ['lounge-speaker', 'kitchen-radio'],
    rooms: ['lounge', 'kitchen'],
    availability: 'online',
    disconnected: [],
    playback: 'playing',
    volume: 22,
    muted: false,
    private: false,
  } as MediaGroupRow,
];

const BODY = {
  kind: 'steps' as const,
  start: [{ on: 'time' as const, at: '20:30' }],
  do: [
    { do: 'scene' as const, scene: 'film-night' },
    {
      do: 'media' as const,
      player: 'cinema-screen',
      act: { kind: 'screen_power' as const, move: 'deploy' as const },
    },
    { do: 'media' as const, player: 'cinema-projector', act: { kind: 'display_power' as const, on: true } },
    {
      do: 'media' as const,
      player: 'lounge-speaker',
      act: { kind: 'set_volume' as const, percent: 30 },
      room: 'lounge',
    },
  ],
};

function review(blocked: boolean): MediaReviewOutput {
  const grant = blocked
    ? {
        state: 'expired',
        by: 'owner',
        from: ago(60 * 24 * 40),
        until: ago(60 * 24 * 10),
        operations: ['screen_power', 'display_power', 'set_volume'],
        players: [
          { player: 'cinema-screen', room: 'cinema', maxVolume: 0 },
          { player: 'cinema-projector', room: 'cinema', maxVolume: 0 },
          { player: 'lounge-speaker', room: 'lounge', maxVolume: 60 },
        ],
        covers: false,
      }
    : {
        state: 'active',
        by: 'admin',
        from: ago(60 * 24 * 3),
        until: ahead(27),
        operations: ['screen_power', 'display_power', 'set_volume'],
        players: [
          { player: 'cinema-screen', room: 'cinema', maxVolume: 0 },
          { player: 'cinema-projector', room: 'cinema', maxVolume: 0 },
          { player: 'lounge-speaker', room: 'lounge', maxVolume: 60 },
        ],
        covers: true,
      };
  return {
    status: 'review',
    subject: { rule: 'r_film_night' },
    review: (blocked ? 'b' : 'a').repeat(64),
    family: 1,
    fanOut: 3,
    steps: [
      {
        index: 0,
        path: 'do.1',
        player: 'cinema-screen',
        room: null,
        act: { kind: 'screen_power', move: 'deploy' },
        crossRoom: false,
        reaches: ['cinema-screen'],
        problem: null,
      },
      {
        index: 1,
        path: 'do.2',
        player: 'cinema-projector',
        room: null,
        act: { kind: 'display_power', on: true },
        crossRoom: false,
        reaches: ['cinema-projector'],
        problem: null,
      },
      {
        index: 2,
        path: 'do.3',
        player: 'lounge-speaker',
        room: 'lounge',
        act: { kind: 'set_volume', percent: blocked ? 75 : 30 },
        crossRoom: false,
        reaches: ['lounge-speaker'],
        problem: blocked ? 'out_of_range' : null,
      },
    ],
    blocks: blocked,
    grant,
  } as MediaReviewOutput;
}

function standIn(): HomeAppApi {
  const call = async (name: string, input: Record<string, unknown>) => {
    switch (name) {
      case 'media':
        return { players: PLAYERS, groups: GROUPS, next: null };
      case 'media.act':
        return { status: 'sent', request: input.request, player: input.player, again: false };
      case 'media.review':
        return review(area === 'ruleRelay');
      case 'media.grant':
        return { status: 'refused', why: 'stale' };
      case 'media.revoke':
        return { status: 'revoked' };
      default:
        throw new Error(`the harness doesn’t answer ${name}`);
    }
  };
  return { call: call as HomeAppApi['call'] };
}

const SETUP: Record<string, { minor: number; role: HomeRole; route: HomeRoute; connected: boolean }> = {
  home: { minor: 35, role: 'member', route: 'home_network', connected: true },
  relay: { minor: 35, role: 'member', route: 'whombat', connected: true },
  offline: { minor: 35, role: 'member', route: 'home_network', connected: false },
  older: { minor: 34, role: 'member', route: 'home_network', connected: true },
  rule: { minor: 35, role: 'owner', route: 'home_network', connected: true },
  ruleRelay: { minor: 35, role: 'owner', route: 'whombat', connected: true },
};
const setup = SETUP[area] ?? (SETUP.home as (typeof SETUP)[string]);

function Area() {
  const { tag } = useWebI18n();
  const [app] = useState(standIn);
  const [client] = useState(() => makeHomeBoxQueryClient());
  const o = useMemo(() => ({ locale: tag, timeZone: 'Europe/Amsterdam' }), [tag]);
  const place: HomeCamerasPlace = useMemo(
    () => ({
      app,
      box: 'hb_larkspur',
      version: { major: 2, minor: setup.minor },
      role: setup.role,
      route: setup.connected ? setup.route : null,
      connected: setup.connected,
      session: setup.connected ? `hp_ada|${setup.role}|${setup.route}` : null,
    }),
    [app],
  );
  const names = useMemo(() => homeMediaNames(PLAYERS, GROUPS, (id) => ROOMS.get(id) ?? null), []);
  const rule = area === 'rule' || area === 'ruleRelay';
  return (
    <QueryClientProvider client={client}>
      <div className={page.scroll} data-home-media-area={area}>
        <div className={page.page}>
          <div className={page.body}>
            {rule ? (
              <HomeMediaReviewCard
                app={app}
                box="hb_larkspur"
                subject={{ rule: 'r_film_night' }}
                access={homeMediaAccess(place.version, place)}
                body={BODY as never}
                names={names}
                o={o}
              />
            ) : (
              <div className={s.root}>
                <div className={s.columns}>
                  <div className={s.column}>
                    <Card title={homeHouseholdWords(tag).home.around} data="around">
                      <Row icon={Armchair} title="Lounge" detail="20.5 °C · 2 lights on" data="room:lounge" />
                      <Row icon={LampFloor} title="Hall" detail="Lights off" data="room:hall" />
                    </Card>
                    <HouseholdMedia place={place} o={o} rooms={ROOMS} />
                  </div>
                  <div className={s.column} />
                </div>
              </div>
            )}
          </div>
        </div>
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
