/**
 * Home cameras harness (dev only, served by Vite at `/visual/homeCameras.html`). Draws the cameras card of Home
 * (`features/homeBox/HouseholdCameras.tsx`) beside the Around the house card it sits under, and the owner's camera
 * access of Settings (`HouseholdCameraAccess.tsx`), with the app's providers and styles over a stand-in Home box for
 * Hearth Court, an invented home. Its snapshot is a picture this page draws itself (sky, hedge and a gate), made into
 * JPEG bytes and sent in 32 KiB pieces with their size and SHA-256 as Home sends them: no real camera or picture. Its
 * live view is the made-up Home box's (`createDemoCameraLive`): invented drawings, checked and paced as Home sends them.
 *
 *   /visual/homeCameras.html?area=home&theme=dark&lang=nl     one area: home, relay, offline, older, settings, live,
 *                                                             live-away, live-settings
 *   /visual/homeCameras.html?area=live&fault=spoil            live view with one of the made-up Home box's faults
 *
 * `home` is a member on the home network at 2.31, `relay` the same through a Whombat (no snapshots), `offline` the
 * session away, `older` a Home box at 2.30 (no cameras) and `settings` the owner's camera access. `live` is a member on
 * the home network at 2.41 (Live view on Gate bell), `live-away` the same through a Whombat and `live-settings` the
 * owner's camera access at 2.41.
 */
import { QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router';
import { base64 } from '@whombat/client';
import {
  type CameraGrantRow,
  type CameraLiveQuality,
  type CameraRow,
  type HomeAppApi,
  type HomeRole,
  type HomeRoute,
  homeHouseholdWords,
} from '@whombat/client/home-box-app';
import {
  createDemoCameraLive,
  DEMO_CAMERA_LIVE_FAULTS,
  type DemoCameraLiveFault,
} from '@whombat/client/home-box-app/fake';
import { makeHomeBoxQueryClient } from '@whombat/client/home-box-app/react';
import { Armchair, LampFloor } from 'lucide-react';
import { StrictMode, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import '../src/app/global.css';
import { Providers } from '../src/app/providers';
import { createAppServices } from '../src/app/services';
import { applyTheme, writeStoredTheme } from '../src/app/theme';
import page from '../src/features/homeBox/HomeSection.module.css';
import s from '../src/features/homeBox/Household.module.css';
import { HouseholdCameraAccess } from '../src/features/homeBox/HouseholdCameraAccess';
import { type HomeCamerasPlace, HouseholdCameras } from '../src/features/homeBox/HouseholdCameras';
import { Card, Row } from '../src/features/homeBox/householdParts';
import settings from '../src/features/homeBoxApp/HomePeoplePage.module.css';
import { useWebI18n } from '../src/i18n/provider';

const params = new URLSearchParams(window.location.search);
const theme = params.get('theme') === 'dark' ? 'dark' : 'light';
const area = params.get('area') ?? 'home';
const fault = DEMO_CAMERA_LIVE_FAULTS.find((f) => f === params.get('fault')) as
  | DemoCameraLiveFault
  | undefined;
writeStoredTheme(theme);
applyTheme(theme);

/* Hearth Court, an invented home ---------------------------------------------------------------------------------- */

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const ahead = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

const CAMERAS: CameraRow[] = [
  {
    source: 'yard',
    camera: 'gate-bell',
    name: 'Gate bell',
    live: true,
    connected: true,
    active: ['doorbell', 'person'],
    last: { kind: 'doorbell', at: ago(1) },
    media: ['snapshot', 'stream'],
    snapshot: ['standard', 'high'],
    stream: ['medium'],
  },
  {
    source: 'yard',
    camera: 'back-garden',
    name: 'Back garden',
    live: true,
    connected: true,
    active: [],
    last: { kind: 'motion', at: ago(42) },
    media: ['snapshot'],
    snapshot: ['standard'],
    stream: [],
  },
  {
    source: 'yard',
    camera: 'shed',
    name: 'Shed by the allotment path',
    live: true,
    connected: false,
    active: [],
    last: { kind: 'motion', at: ago(60 * 26) },
    media: [],
    snapshot: [],
    stream: [],
  },
];

const PEOPLE = {
  you: 'hp_wilhearthcourtaa',
  people: [
    { person: 'hp_wilhearthcourtaa', name: 'Wil', role: 'owner', since: ago(60 * 24 * 400), ways: null },
    {
      person: 'hp_ilsevandenbergaa',
      name: 'Ilse van den Berg',
      role: 'member',
      since: ago(60 * 24 * 90),
      ways: null,
    },
    { person: 'hp_noaharbourviewaa', name: 'Noa', role: 'admin', since: ago(60 * 24 * 30), ways: null },
  ],
};

const grant = (over: Partial<CameraGrantRow>): CameraGrantRow => ({
  grant: 'cg_aaaaaaaaaaaaaaaa',
  person: 'hp_ilsevandenbergaa',
  name: 'Ilse van den Berg',
  role: 'member',
  roleNow: 'member',
  source: 'yard',
  camera: 'gate-bell',
  ops: ['snapshot'],
  from: ago(60 * 24 * 3),
  until: ahead(27),
  ...over,
});
const GRANTS: CameraGrantRow[] = [
  grant({}),
  grant({
    grant: 'cg_bbbbbbbbbbbbbbbb',
    camera: 'back-garden',
    ops: ['snapshot', 'stream'],
    until: ahead(6),
  }),
  grant({
    grant: 'cg_cccccccccccccccc',
    person: 'hp_noaharbourviewaa',
    name: 'Noa',
    role: 'member',
    roleNow: 'admin',
    camera: 'gate-bell',
  }),
];

/** A picture drawn here, never a camera's: a sky, a hedge, a path and a gate, as JPEG bytes. */
async function drawnPicture(quality: string): Promise<Uint8Array> {
  const [w, h] = quality === 'high' ? [1280, 960] : [640, 480];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const g = canvas.getContext('2d') as CanvasRenderingContext2D;
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#9cc3e4');
  sky.addColorStop(1, '#e8eef2');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#4f7a4a';
  g.fillRect(0, h * 0.45, w, h * 0.25);
  g.fillStyle = '#c9b89a';
  g.beginPath();
  g.moveTo(w * 0.42, h);
  g.lineTo(w * 0.47, h * 0.7);
  g.lineTo(w * 0.53, h * 0.7);
  g.lineTo(w * 0.58, h);
  g.fill();
  g.strokeStyle = '#3b3226';
  g.lineWidth = w / 160;
  for (let i = 0; i <= 6; i++) {
    const x = w * (0.44 + i * 0.02);
    g.beginPath();
    g.moveTo(x, h * 0.5);
    g.lineTo(x, h * 0.72);
    g.stroke();
  }
  g.strokeRect(w * 0.44, h * 0.5, w * 0.12, h * 0.22);
  const blob = await new Promise<Blob>((done, fail) =>
    canvas.toBlob((b) => (b ? done(b) : fail(new Error('no picture'))), 'image/jpeg', 0.82),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

/** The cameras whose source sends frames, and in which qualities: Home lists them from 2.41, on the home network. */
const LIVE_VIEW: Record<string, readonly CameraLiveQuality[]> = { 'gate-bell': ['low', 'medium'] };
const rowsAt = (minor: number, route: HomeRoute): CameraRow[] =>
  minor >= 41 && route === 'home_network'
    ? CAMERAS.map((c) => {
        const liveView = LIVE_VIEW[c.camera];
        return liveView && c.media.includes('stream') ? { ...c, stream: [], liveView: [...liveView] } : c;
      })
    : CAMERAS;

const PIECE = 32 * 1024;
const hex = (bytes: ArrayBuffer) =>
  [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, '0')).join('');

function standIn(): HomeAppApi {
  let revision = 7;
  let grants = [...GRANTS];
  let taking: { bytes: Uint8Array; sha: string; head: Record<string, unknown> } | null = null;
  const session = {};
  const live = createDemoCameraLive({
    now: () => Date.now(),
    source: {
      grant: () => ({ opens: true, until: Date.now() + 86_400_000 }),
      camera: ({ camera }) => {
        const row = CAMERAS.find((c) => c.camera === camera);
        return row && { live: row.live, connected: row.connected, liveView: LIVE_VIEW[camera] ?? [] };
      },
    },
  });
  if (fault) live.fault(fault);
  const call = async (name: string, input: Record<string, unknown>) => {
    switch (name) {
      case 'cameras':
        return { cameras: rowsAt(setup.minor, setup.route), next: null };
      case 'cameras.live':
        return live.answer(input as never, session, 'hp_wilhearthcourtaa', setup.route);
      case 'people':
        return PEOPLE;
      case 'cameras.access':
        return { status: 'grants', revision, grants, next: null };
      case 'cameras.access.set': {
        if (input.revision !== revision) return { status: 'refused', why: 'stale', revision };
        const who = PEOPLE.people.find((p) => p.person === input.person);
        if (!who) return { status: 'refused', why: 'unknown_person', revision };
        revision += 1;
        const made = grant({
          grant: `cg_${String(revision).padStart(16, 'd')}`,
          person: who.person,
          name: who.name,
          role: who.role as HomeRole,
          roleNow: who.role as HomeRole,
          source: String(input.source),
          camera: String(input.camera),
          ops: input.ops as CameraGrantRow['ops'],
          from: new Date().toISOString(),
          until: ahead(Number(input.days)),
        });
        grants = [...grants.filter((g) => g.person !== made.person || g.camera !== made.camera), made];
        return { status: 'granted', revision, grant: made };
      }
      case 'cameras.access.revoke':
        if (input.revision !== revision) return { status: 'refused', why: 'stale', revision };
        revision += 1;
        grants = grants.filter((g) => g.grant !== input.grant);
        return { status: 'revoked', revision };
      case 'cameras.snapshot': {
        if (input.action === 'take') {
          const bytes = await drawnPicture(String(input.quality));
          const sha = hex(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
          const at = Date.now();
          taking = {
            bytes,
            sha,
            head: {
              status: 'piece',
              snapshot: 'sn_aGVhcnRoLWNvdXJ0LWdhdA',
              source: input.source,
              camera: input.camera,
              quality: input.quality,
              contentType: 'image/jpeg',
              taken: new Date(at).toISOString(),
              holds: new Date(at + 30_000).toISOString(),
            },
          };
        }
        if (!taking) return { status: 'refused', why: 'gone' };
        const index = input.action === 'take' ? 0 : Number(input.index);
        const count = Math.ceil(taking.bytes.length / PIECE);
        return {
          ...taking.head,
          bytes: taking.bytes.length,
          sha256: taking.sha,
          count,
          index,
          data: base64(taking.bytes.subarray(index * PIECE, (index + 1) * PIECE)),
        };
      }
      default:
        throw new Error(`the harness doesn’t answer ${name}`);
    }
  };
  return { call: call as HomeAppApi['call'] };
}

const SETUP: Record<string, { minor: number; role: HomeRole; route: HomeRoute; connected: boolean }> = {
  home: { minor: 31, role: 'member', route: 'home_network', connected: true },
  relay: { minor: 31, role: 'member', route: 'whombat', connected: true },
  offline: { minor: 31, role: 'member', route: 'home_network', connected: false },
  older: { minor: 30, role: 'member', route: 'home_network', connected: true },
  settings: { minor: 31, role: 'owner', route: 'home_network', connected: true },
  live: { minor: 41, role: 'member', route: 'home_network', connected: true },
  'live-away': { minor: 41, role: 'member', route: 'whombat', connected: true },
  'live-settings': { minor: 41, role: 'owner', route: 'home_network', connected: true },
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
      box: 'hb_hearth',
      version: { major: 2, minor: setup.minor },
      role: setup.role,
      route: setup.connected ? setup.route : null,
      connected: setup.connected,
      session: setup.connected ? `hp_wil|${setup.role}|${setup.route}` : null,
    }),
    [app],
  );
  return (
    <QueryClientProvider client={client}>
      <div className={page.scroll} data-home-cameras-area={area}>
        {area === 'settings' || area === 'live-settings' ? (
          <div className={`${settings.page} ${settings.pageWide}`}>
            <HouseholdCameraAccess place={place} o={o} />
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
                    <HouseholdCameras place={place} o={o} />
                  </div>
                  <div className={s.column} />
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
