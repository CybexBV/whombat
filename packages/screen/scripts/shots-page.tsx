/**
 * The page `shots.ts` photographs: one screen (or the sizes sheet) from the fixtures, chosen by the address's hash.
 * Bundled with esbuild, no Vite; the tokens' CSS and the web app's fonts are linked by the page.
 */
import { type ReactNode, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  FIXTURE_ASSISTANT,
  FIXTURE_BOX_GRID,
  FIXTURE_BOX_GRID_WRONG,
  FIXTURE_BOX_LAYOUT,
  FIXTURE_CALM,
  FIXTURE_CALM_WRONG,
  FIXTURE_DOORBELL_GRID,
  FIXTURE_DOORBELL_GRID_LOCKED,
  FIXTURE_FLOWS_VIEW,
  FIXTURE_FLOWS_VIEW_COUNCIL,
  FIXTURE_FLOWS_VIEW_DOWN,
  FIXTURE_FLOWS_VIEW_EMPTY,
  FIXTURE_FLOWS_VIEW_HALFWAY,
  FIXTURE_FLOWS_VIEW_HELPER,
  FIXTURE_FLOWS_VIEW_LOCKED,
  FIXTURE_FLOWS_VIEW_NIGHT,
  FIXTURE_FLOWS_VIEW_OLDER,
  FIXTURE_FLOWS_VIEW_PIPELINE,
  FIXTURE_FLOWS_VIEW_QUIET,
  FIXTURE_FLOWS_VIEW_STILL,
  FIXTURE_FLOWS_VIEW_WHOMBAT,
  FIXTURE_KINDS_GRID,
  FIXTURE_LIMITS_VIEWS,
  FIXTURE_MONITOR_GRID,
  FIXTURE_NAME,
  FIXTURE_NOW,
  FIXTURE_PHOTO_BOARD_VIEWS,
  FIXTURE_SERVER_VIEWS,
  FIXTURE_SOFTWARE_GRID,
  FIXTURE_TABLET_GRID,
  FIXTURE_TIME_ZONE,
  FIXTURE_VIEWS,
  FIXTURE_WEATHER_NEWS_VIEWS,
  fixtureLoadImage,
} from '../src/fixtures';
import { cellRect, screenGrid } from '../src/grid';
import { ChipIcon, EnvProvider, Screen, ScreenChip, type ScreenProps, WidgetView } from '../src/react';
import type {
  DeskElderPose,
  DeskFlowElder,
  DeskFlowsView,
  DeskGrid,
  DeskLayout,
  DeskWidget,
} from '../src/types';

const boxChips = (locked: boolean) => (
  <>
    <ScreenChip icon={<ChipIcon name="wifi" />}>Ziggo-5G</ScreenChip>
    <ScreenChip icon={<ChipIcon name="online" />}>Online</ScreenChip>
    <ScreenChip icon={<ChipIcon name="battery" percent={84} />}>84&nbsp;%</ScreenChip>
    <ScreenChip icon={<ChipIcon name="lock" />}>{locked ? 'Locked' : 'Unlocked'}</ScreenChip>
  </>
);
const elsewhereChips = (locked: boolean) => (
  <>
    <ScreenChip icon={<ChipIcon name="online" />}>Online</ScreenChip>
    <ScreenChip icon={<ChipIcon name="lock" />}>{locked ? 'Locked' : 'Unlocked'}</ScreenChip>
  </>
);

const DEFAULT_LAYOUT: DeskLayout = {
  pages: [
    {
      id: 'p_first',
      name: 'Overview',
      layouts: {
        '8x5': [
          { id: 'w_clock', type: 'clock', opts: {}, x: 0, y: 0, w: 4, h: 2 },
          { id: 'w_status', type: 'status', opts: {}, x: 4, y: 0, w: 4, h: 2 },
          { id: 'w_now', type: 'now', opts: {}, x: 0, y: 2, w: 8, h: 2 },
          { id: 'w_strip', type: 'strip', opts: {}, x: 0, y: 4, w: 8, h: 1 },
        ],
      },
      last: '8x5',
    },
  ],
  turn: 'touch',
  size: 'normal',
};

const base = {
  name: FIXTURE_NAME,
  assistant: FIXTURE_ASSISTANT,
  timeZone: FIXTURE_TIME_ZONE,
  now: FIXTURE_NOW,
  loadImage: fixtureLoadImage,
  onServer: () => {},
  onServers: () => {},
  onDoneToday: () => {},
  onAnswer: () => {},
  onFix: () => {},
  onStep: () => {},
  onOpen: () => {},
};

function box(grid: DeskGrid, extra: Partial<ScreenProps> = {}, size = { width: 1280, height: 800 }) {
  return (
    <Screen
      {...base}
      {...size}
      grid={grid}
      calm={grid.attention.items.length ? FIXTURE_CALM_WRONG : FIXTURE_CALM}
      chips={boxChips(true)}
      {...extra}
    />
  );
}

/** The mockups' `f-sizes`: one widget at several sizes. */
function Sizes() {
  const g = screenGrid(1280, 800);
  const rows: [string, string, string, DeskWidget['type'], [number, number][]][] = [
    [
      'w_playing',
      'Plex · Now playing',
      'a count, a list, posters',
      'panel',
      [
        [2, 1],
        [2, 2],
        [4, 2],
      ],
    ],
    [
      'w_pve01',
      'A server',
      'a figure, three bars, a chart',
      'server',
      [
        [2, 1],
        [2, 2],
        [4, 2],
      ],
    ],
    [
      'w_climate',
      'A sensor',
      'a figure, its day',
      'panel',
      [
        [1, 1],
        [2, 1],
        [2, 2],
      ],
    ],
    [
      'w_queue',
      'Download queue',
      'one line, the queue',
      'panel',
      [
        [2, 1],
        [4, 2],
      ],
    ],
  ];
  return (
    <EnvProvider
      value={{
        assistant: FIXTURE_ASSISTANT,
        timeZone: FIXTURE_TIME_ZONE,
        loadImage: fixtureLoadImage,
        editing: false,
      }}
    >
      <div className="sheet">
        <h2>One widget, several sizes</h2>
        {rows.map(([id, name, sub, type, sizes]) => (
          <div key={id} className="srow">
            <div className="tl">
              {name}
              <span>{sub}</span>
            </div>
            {sizes.map(([w, h]) => {
              const r = cellRect(g, { x: 0, y: 0, w, h });
              return (
                <div key={`${w}x${h}`} className="smp">
                  <div className="sz">
                    {w} × {h}
                  </div>
                  <div style={{ position: 'relative', width: r.width, height: r.height }}>
                    <WidgetView
                      widget={{ id, type, opts: {} }}
                      view={FIXTURE_VIEWS.find((v) => v.id === id)}
                      w={w}
                      h={h}
                      pw={r.width}
                      ph={r.height}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </EnvProvider>
  );
}

/** `f-servers`: a server's widgets (DK-152, DK-153) — the overview at its sizes with its blocks, then each part. */
function Servers() {
  const g = screenGrid(1280, 800);
  const views = [...FIXTURE_VIEWS, ...FIXTURE_SERVER_VIEWS];
  const rows: [string, string, [string, string, number, number][]][] = [
    [
      'Overview',
      'its figure, its card, its meters, its chart',
      [
        ['w_pve01', '', 2, 1],
        ['w_pve01', '', 3, 1],
        ['w_pve01', '', 2, 2],
        ['w_pve01', '', 4, 2],
      ],
    ],
    [
      'Short of disk',
      'amber blocks and why',
      [
        ['w_nas', '', 3, 1],
        ['w_nas', '', 2, 2],
      ],
    ],
    [
      'Charts',
      'processor, memory, network',
      [
        ['w_pve01_cpu', 'cpu', 4, 2],
        ['w_pve01_memory', 'memory', 2, 2],
        ['w_pve01_network', 'network', 2, 1],
      ],
    ],
    [
      'Lists',
      'storage, guests, alerts',
      [
        ['w_pve01_storage', 'storage', 3, 2],
        ['w_pve01_guests', 'guests', 3, 2],
        ['w_pve01_alerts', 'alerts', 3, 1],
      ],
    ],
    [
      'Temperature',
      'its hottest sensors',
      [
        ['w_pve01_temp', 'temp', 2, 1],
        ['w_pve01_temp', 'temp', 2, 2],
      ],
    ],
  ];
  return (
    <EnvProvider
      value={{
        assistant: FIXTURE_ASSISTANT,
        timeZone: FIXTURE_TIME_ZONE,
        loadImage: fixtureLoadImage,
        editing: false,
      }}
    >
      <div className="sheet">
        <h2>A server’s widgets</h2>
        {rows.map(([name, sub, shots]) => (
          <div key={name} className="srow">
            <div className="tl">
              {name}
              <span>{sub}</span>
            </div>
            {shots.map(([id, show, w, h]) => {
              const r = cellRect(g, { x: 0, y: 0, w, h });
              return (
                <div key={`${id}-${w}x${h}`} className="smp">
                  <div className="sz">
                    {w} × {h}
                  </div>
                  <div style={{ position: 'relative', width: r.width, height: r.height }}>
                    <WidgetView
                      widget={{ id, type: 'server', ref: 'server:pve-01', opts: show ? { show } : {} }}
                      view={views.find((v) => v.id === id)}
                      w={w}
                      h={h}
                      pw={r.width}
                      ph={r.height}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </EnvProvider>
  );
}

/** `f-photo-board`: the photo and board views (DK-160, DK-162) at their sizes, empty and locked. */
function PhotoBoard() {
  const g = screenGrid(1280, 800);
  const view = (id: string, locked?: boolean) => {
    const v = FIXTURE_PHOTO_BOARD_VIEWS.find((x) => x.id === id);
    return v && locked ? { ...v, locked: true } : v;
  };
  const rows: [string, string, [string, number, number, boolean?][]][] = [
    [
      'Boards, small',
      'a strip of tiles, the rest counted',
      [
        ['w_containers', 2, 1],
        ['w_containers_all', 3, 1],
        ['w_repos', 3, 1],
        ['w_devices', 4, 1],
      ],
    ],
    [
      'Boards, middle',
      'values beside or under',
      [
        ['w_devices', 2, 2],
        ['w_containers', 4, 2],
        ['w_repos', 2, 2],
      ],
    ],
    ['Board, big', '40 containers', [['w_containers', 8, 4]]],
    ['Board, all', '40 of 52, a long head', [['w_containers_all', 8, 3]]],
    [
      'Empty and locked',
      'as lists do',
      [
        ['w_devices_none', 2, 1],
        ['w_devices_none', 3, 2],
        ['w_containers', 2, 1, true],
        ['w_memories_none', 2, 2],
        ['w_memories', 2, 2, true],
      ],
    ],
    [
      'Photos',
      'one picture, its words',
      [
        ['w_memories', 2, 2],
        ['w_memories', 4, 3],
        ['w_frame', 3, 2],
      ],
    ],
    ['Photo, big', 'the whole screen', [['w_memories', 8, 5]]],
  ];
  return (
    <EnvProvider
      value={{
        assistant: FIXTURE_ASSISTANT,
        timeZone: FIXTURE_TIME_ZONE,
        loadImage: fixtureLoadImage,
        editing: false,
      }}
    >
      <div className="sheet">
        <h2>Photos and boards</h2>
        {rows.map(([name, sub, shots]) => (
          <div key={name} className="srow" style={{ flexWrap: 'wrap' }}>
            <div className="tl">
              {name}
              <span>{sub}</span>
            </div>
            {shots.map(([id, w, h, isLocked]) => {
              const r = cellRect(g, { x: 0, y: 0, w, h });
              const v = view(id, isLocked);
              return (
                <div key={`${id}-${w}x${h}-${isLocked ?? ''}`} className="smp">
                  <div className="sz">
                    {w} × {h}
                    {isLocked ? ' · locked' : ''}
                  </div>
                  <div style={{ position: 'relative', width: r.width, height: r.height }}>
                    <WidgetView
                      widget={{ id, type: 'panel', ref: 'connection:con_x', opts: {} }}
                      view={v}
                      w={w}
                      h={h}
                      pw={r.width}
                      ph={r.height}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </EnvProvider>
  );
}

/** The council's paintings, as the web app and the box's console give them (`@whombat/avatars`' files). */
const COUNCIL_ART = process.env.COUNCIL_ART ?? '';
const art = {
  elderPicture: (elder: DeskFlowElder, pose: DeskElderPose) => `${COUNCIL_ART}/${elder}-${pose}@2x.webp`,
  councilRoom: `${COUNCIL_ART}/room.webp`,
  renderFigure: (size: number, mood: string) => (
    <img src={`${process.env.DUSTY_ART ?? ''}/dusty-${mood}-160.webp`} width={size} height={size} alt="" />
  ),
};

/** The Software page filling a 1440 × 900 screen: the box's screen in dark, the page alone in light. */
function software(view: DeskFlowsView, theme: 'dark' | 'light' = 'dark') {
  if (theme === 'dark')
    return box({ ...FIXTURE_SOFTWARE_GRID, views: [view] }, { ...art }, { width: 1440, height: 900 });
  const g = screenGrid(1440, 900);
  const r = cellRect(g, { x: 0, y: 0, w: g.cols, h: g.rows });
  return (
    <div
      data-theme="light"
      style={{ width: 1440, height: 900, background: 'var(--bg)', position: 'relative' }}
    >
      <EnvProvider
        value={{ assistant: FIXTURE_ASSISTANT, timeZone: FIXTURE_TIME_ZONE, editing: false, ...art }}
      >
        <WidgetView
          widget={{ id: 'w_software', type: 'software', opts: {} }}
          view={view}
          w={g.cols}
          h={g.rows}
          pw={r.width}
          ph={r.height}
          style={{ position: 'absolute', left: r.left, top: r.top, width: r.width, height: r.height }}
        />
      </EnvProvider>
    </div>
  );
}

/** The night's view on the box, where the assistant can be asked to fix it. */
function night(
  more: Partial<ScreenProps> = {},
  over: Partial<NonNullable<NonNullable<DeskFlowsView['ship']>['night']>> = {},
) {
  const view = FIXTURE_FLOWS_VIEW_NIGHT;
  const ship = view.ship as NonNullable<DeskFlowsView['ship']>;
  const shown = ship.night ? { ...view, ship: { ...ship, night: { ...ship.night, ...over } } } : view;
  return box(
    { ...FIXTURE_SOFTWARE_GRID, views: [shown] },
    { ...art, onAskAssistant: () => {}, ...more },
    { width: 1440, height: 900 },
  );
}

const locked = (grid: DeskGrid): DeskGrid => ({
  ...grid,
  views: grid.views.map((v) => (v.id === 'w_door' || v.id === 'w_today' ? { ...v, locked: true } : v)),
});

export const SHOTS: Record<string, () => ReactNode> = {
  'f-default': () => box({ ...FIXTURE_BOX_GRID, layout: DEFAULT_LAYOUT }),
  'f-overview': () => box(FIXTURE_BOX_GRID, { page: 0 }),
  'f-media': () => box(FIXTURE_BOX_GRID, { page: 1 }),
  'f-house': () => box(FIXTURE_BOX_GRID, { page: 2, chips: boxChips(false) }),
  'f-problem': () => box(FIXTURE_BOX_GRID_WRONG, { page: 0 }),
  'f-ask': () => box(FIXTURE_BOX_GRID_WRONG, { page: 0, locked: true }),
  'f-notnow': () => box(FIXTURE_BOX_GRID_WRONG, { page: 0 }),
  // The question with its own words and answers, as the box's console gives them (DK-151).
  'f-ask-own': () =>
    box(FIXTURE_BOX_GRID_WRONG, {
      page: 0,
      askView: () => ({
        quote:
          '“Hi Marieke, the order form works again. Your three orders from this morning came through fine.”',
        facts: ['Mail · marieke@bakkerijdevries.example'],
        buttons: [
          { key: 'approve', label: 'Send it', primary: true, onPress: () => {} },
          { key: 'agent', label: 'Always allow Dusty to send replies', lock: true, onPress: () => {} },
          { key: 'deny', label: 'Don’t send it', onPress: () => {} },
        ],
      }),
    }),
  'f-monitor': () =>
    box(FIXTURE_MONITOR_GRID, { chips: elsewhereChips(true) }, { width: 1920, height: 1080 }),
  'f-tablet': () => box(FIXTURE_TABLET_GRID, { chips: elsewhereChips(false) }, { width: 820, height: 1180 }),
  'f-elsewhere-ask': () =>
    box(
      { ...FIXTURE_TABLET_GRID, attention: FIXTURE_BOX_GRID_WRONG.attention },
      {
        chips: elsewhereChips(true),
        answerElsewhere: true,
        onAnswer: undefined,
        onFix: undefined,
        onStep: undefined,
      },
      { width: 820, height: 1180 },
    ),
  'f-big': () => box(FIXTURE_BOX_GRID, { page: 1 }),
  'f-locked': () => box(locked(FIXTURE_BOX_GRID), { page: 2 }),
  'f-editing': () => box(FIXTURE_BOX_GRID, { page: 0, editing: true }),
  'f-larger': () =>
    box({ ...FIXTURE_BOX_GRID, layout: { ...FIXTURE_BOX_LAYOUT, size: 'larger' } }, { page: 0 }),
  'f-trying': () =>
    box(
      { ...FIXTURE_BOX_GRID, trying: { until: new Date(FIXTURE_NOW + 42_000).toISOString() } },
      { page: 1 },
    ),
  'f-kinds': () => box(FIXTURE_KINDS_GRID),
  /** The doorbell rang: its camera big for a minute, 40 seconds left; and the same on a locked screen. */
  'f-doorbell': () => box(FIXTURE_DOORBELL_GRID),
  'f-doorbell-locked': () => box(FIXTURE_DOORBELL_GRID_LOCKED),
  /** The console's widest top bar: the pages move out of the chips' way. */
  'f-wide-chips': () =>
    box(FIXTURE_BOX_GRID_WRONG, {
      away: FIXTURE_BOX_GRID_WRONG.attention.items.map((i) => i.key),
      chips: (
        <>
          <ScreenChip>Talk to Dusty</ScreenChip>
          <ScreenChip icon={<ChipIcon name="wifi" />}>Ziggo-5G-Upstairs</ScreenChip>
          <ScreenChip>Support is connected</ScreenChip>
          <ScreenChip>Getting an update</ScreenChip>
          <ScreenChip icon={<ChipIcon name="battery" percent={84} />}>84&nbsp;%</ScreenChip>
          <ScreenChip icon={<ChipIcon name="lock" />}>Locked</ScreenChip>
        </>
      ),
    }),
  'f-sizes': () => <Sizes />,
  'f-servers': () => <Servers />,
  'f-photo-board': () => <PhotoBoard />,
  'f-weather-news': () => <WeatherNews />,
  'f-limits': () => <Limits />,
  'f-software': () => software(FIXTURE_FLOWS_VIEW),
  'f-software-light': () => software(FIXTURE_FLOWS_VIEW, 'light'),
  // The box's own screen (Home's: 1280 × 800, its 8 × 5 grid), the page filling its height.
  'f-software-box': () => box(FIXTURE_SOFTWARE_GRID, { ...art }, { width: 1280, height: 800 }),
  'f-software-quiet': () => software(FIXTURE_FLOWS_VIEW_QUIET),
  /** An older builds feed: its tests and its land as the changes on their way. */
  'f-software-pipeline': () => software(FIXTURE_FLOWS_VIEW_PIPELINE),
  /** “How it works” open over the page. */
  'f-software-how': () => software(FIXTURE_FLOWS_VIEW),
  'f-software-how-light': () => software(FIXTURE_FLOWS_VIEW, 'light'),
  /** What a tap tells, in the burrow's place: a thread's half hour, a council at its table, a model's hour, a need. */
  'f-software-thread': () => software(FIXTURE_FLOWS_VIEW),
  'f-software-thread-light': () => software(FIXTURE_FLOWS_VIEW, 'light'),
  'f-software-seats': () => software(FIXTURE_FLOWS_VIEW),
  'f-software-seats-light': () => software(FIXTURE_FLOWS_VIEW, 'light'),
  'f-software-maker': () => software(FIXTURE_FLOWS_VIEW),
  'f-software-needs': () => software(FIXTURE_FLOWS_VIEW),
  /** Last night's check failed again, everything is being written: what joined today, a command waited for long. */
  'f-software-night': () => night(),
  'f-software-night-light': () => software(FIXTURE_FLOWS_VIEW_NIGHT, 'light'),
  'f-software-night-dutch': () => night({ locale: 'nl-NL' }),
  /** Pressed: the assistant is on it. Then: what the press opens, and a thread at work on it. */
  'f-software-night-asked': () => night(),
  'f-software-night-needs': () => night(),
  'f-software-night-fixing': () => night({}, { fix: 'working' }),
  'f-software-night-new': () => night({}, { fresh: true }),
  'f-software-night-new-dutch': () => night({ locale: 'nl-NL' }, { fresh: true }),
  'f-software-dutch': () =>
    box(FIXTURE_SOFTWARE_GRID, { ...art, locale: 'nl-NL' }, { width: 1440, height: 900 }),
  /** Checks that failed halfway through the work: calm words, nothing amber. */
  'f-software-halfway': () => software(FIXTURE_FLOWS_VIEW_HALFWAY),
  'f-software-halfway-light': () => software(FIXTURE_FLOWS_VIEW_HALFWAY, 'light'),
  'f-software-halfway-dutch': () =>
    box(
      { ...FIXTURE_SOFTWARE_GRID, views: [FIXTURE_FLOWS_VIEW_HALFWAY] },
      { ...art, locale: 'nl-NL' },
      { width: 1440, height: 900 },
    ),
  /** What needs people: the release stopped and last night's check failed; changes wait for their turn. */
  'f-software-stopped': () => {
    const ship = FIXTURE_FLOWS_VIEW.ship as NonNullable<DeskFlowsView['ship']>;
    return software({
      ...FIXTURE_FLOWS_VIEW,
      ship: {
        ...ship,
        release: {
          ...ship.release,
          candidate: {
            label: 'whombat-20261027.4',
            state: 'failed',
            progress: 60,
            at: '2026-10-27T13:02:00Z',
          },
        },
        changes: ship.changes?.map((c) =>
          c.stop === 'release'
            ? { ...c, state: 'waiting' as const }
            : c.stop === 'join'
              ? { ...c, state: 'waiting' as const, ahead: 1, etaS: undefined, done: undefined, of: undefined }
              : c,
        ),
        night: { state: 'failed', at: '2026-10-27T02:12:00Z', others: 2 },
        apps: ship.apps.map((a) => ({
          ...a,
          job: { ...a.job, state: 'passed' as const, at: '2026-10-27T09:40:00Z' },
        })),
      },
    });
  },
  /** Gemini and ChatGPT send no tokens while their thread and seats are at work: no stream runs to them. */
  'f-software-idle': () =>
    software({
      ...FIXTURE_FLOWS_VIEW,
      makers: FIXTURE_FLOWS_VIEW.makers.map((m) => (m.id === 'claude' ? m : { ...m, rate: 0, to: [] })),
    }),
  'f-software-locked': () => software(FIXTURE_FLOWS_VIEW_LOCKED),
  /** An older runtime: no inflows, the screen shares each maker's tokens over its work itself. */
  'f-software-older': () => software(FIXTURE_FLOWS_VIEW_OLDER),
  /** Four Claude threads at work, one of them quiet: it keeps its lane and gets no stream. */
  'f-software-several': () => software(FIXTURE_FLOWS_VIEW_QUIET),
  'f-software-several-light': () => software(FIXTURE_FLOWS_VIEW_QUIET, 'light'),
  /** A council of three, every seat at work: a stream from each maker into its lead's lane. */
  'f-software-council': () => software(FIXTURE_FLOWS_VIEW_COUNCIL),
  'f-software-council-light': () => software(FIXTURE_FLOWS_VIEW_COUNCIL, 'light'),
  /** A Gemini helper under a Claude thread: Gemini's stream joins Claude's into that thread's lane. */
  'f-software-helper': () => software(FIXTURE_FLOWS_VIEW_HELPER),
  'f-software-helper-light': () => software(FIXTURE_FLOWS_VIEW_HELPER, 'light'),
  /** Only Whombat's own assistant at work: one stream, into its own lane. */
  'f-software-whombat': () => software(FIXTURE_FLOWS_VIEW_WHOMBAT),
  'f-software-whombat-light': () => software(FIXTURE_FLOWS_VIEW_WHOMBAT, 'light'),
  /** Everything quiet: no stream at all, what was finished today. */
  'f-software-still': () => software(FIXTURE_FLOWS_VIEW_STILL),
  'f-software-still-light': () => software(FIXTURE_FLOWS_VIEW_STILL, 'light'),
  /** Reduced motion (the box's kiosk): the lines stand still. */
  'f-software-reduced': () => software(FIXTURE_FLOWS_VIEW),
  'f-software-reduced-light': () => software(FIXTURE_FLOWS_VIEW, 'light'),
  /** The lines moving, a frame every 300 ms. */
  'f-software-motion': () => software(FIXTURE_FLOWS_VIEW),
  'f-software-motion-light': () => software(FIXTURE_FLOWS_VIEW, 'light'),
  'f-software-down': () => software(FIXTURE_FLOWS_VIEW_DOWN),
  'f-software-empty': () => software(FIXTURE_FLOWS_VIEW_EMPTY),
  /** The most the view carries: six threads (one from another maker), four seats, a failed test, a done candidate. */
  'f-software-full': () =>
    software({
      ...FIXTURE_FLOWS_VIEW,
      threads: [
        ...FIXTURE_FLOWS_VIEW.threads,
        {
          id: 'th_other',
          title: 'Garden app: watering follows the forecast',
          project: 'Garden',
          who: 'other',
          model: 'Local model',
          state: 'starting',
          since: '2026-10-27T13:34:00Z',
        },
      ],
      council: FIXTURE_FLOWS_VIEW.council && {
        ...FIXTURE_FLOWS_VIEW.council,
        round: 3,
        seats: [
          ...FIXTURE_FLOWS_VIEW.council.seats,
          {
            name: 'Fable',
            model: 'Claude Fable 5.2',
            who: 'claude',
            elder: 'wanderer',
            pose: 'doubts',
            score: 5,
          },
        ],
      },
      ship: FIXTURE_FLOWS_VIEW.ship && {
        ...FIXTURE_FLOWS_VIEW.ship,
        tests: [
          { label: 'thetitan', what: 't3/house-wave-6', state: 'failed', at: '2026-10-27T13:30:00Z' },
          ...FIXTURE_FLOWS_VIEW.ship.tests.slice(1),
        ],
        release: {
          ...FIXTURE_FLOWS_VIEW.ship.release,
          candidate: { label: 'whombat-20261027.4', state: 'passed', step: 'in Beta', progress: 100 },
        },
      },
    }),
  /** The smallest it may be, 6 × 4 on the box's 1280 × 800, beside a clock. */
  'f-software-small': () =>
    box(
      {
        ...FIXTURE_SOFTWARE_GRID,
        layout: {
          ...FIXTURE_SOFTWARE_GRID.layout,
          pages: [
            {
              id: 'p_software',
              name: 'Software',
              layouts: {
                '8x5': [
                  { id: 'w_software', type: 'software', opts: {}, x: 0, y: 0, w: 6, h: 4 },
                  { id: 'w_clock', type: 'clock', opts: {}, x: 6, y: 0, w: 2, h: 2 },
                ],
              },
              last: '8x5',
            },
          ],
        },
      },
      { ...art },
    ),
};

/** `f-limits`: Fusebox's subscriptions and limits as rows of blocks in every form, and bars as blocks. */
function Limits() {
  const g = screenGrid(1280, 800);
  const views = [...FIXTURE_LIMITS_VIEWS, ...FIXTURE_VIEWS, ...FIXTURE_SERVER_VIEWS];
  const rows: [string, string, [string, 'panel', number, number][]][] = [
    ['Subscriptions, wide', 'the whole screen', [['w_fusebox_subs', 'panel', 8, 5]]],
    [
      'Subscriptions',
      'half, small',
      [
        ['w_fusebox_subs', 'panel', 5, 3],
        ['w_fusebox_subs', 'panel', 4, 2],
        ['w_fusebox_subs', 'panel', 4, 3],
        ['w_fusebox_subs', 'panel', 2, 2],
        ['w_fusebox_subs', 'panel', 2, 3],
      ],
    ],
    [
      'Limits',
      'the pools, left',
      [
        ['w_fusebox_limits', 'panel', 4, 2],
        ['w_fusebox_limits', 'panel', 2, 2],
      ],
    ],
    [
      'Bars as blocks',
      'a queue, storage, a figure',
      [
        ['w_queue', 'panel', 3, 2],
        ['w_pve01_storage', 'panel', 3, 2],
        ['w_storage', 'panel', 2, 1],
      ],
    ],
  ];
  return (
    <EnvProvider value={{ assistant: FIXTURE_ASSISTANT, timeZone: FIXTURE_TIME_ZONE, editing: false }}>
      <div className="sheet">
        <h2>Limits and bars</h2>
        {rows.map(([name, sub, shots]) => (
          <div key={name} className="srow" style={{ flexWrap: 'wrap' }}>
            <div className="tl">
              {name}
              <span>{sub}</span>
            </div>
            {shots.map(([id, type, w, h]) => {
              const r = cellRect(g, { x: 0, y: 0, w, h });
              return (
                <div key={`${id}-${w}x${h}`} className="smp">
                  <div className="sz">
                    {w} × {h}
                  </div>
                  <div style={{ position: 'relative', width: r.width, height: r.height }}>
                    <WidgetView
                      widget={{ id, type, opts: {} }}
                      view={views.find((v) => v.id === id)}
                      w={w}
                      h={h}
                      pw={r.width}
                      ph={r.height}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </EnvProvider>
  );
}

/** `f-weather-news`: the weather (Whombat weather-news.md) in every form, at night, not read; the news, and with none on. */
function WeatherNews() {
  const g = screenGrid(1280, 800);
  const rows: [string, string, [string, 'weather' | 'news', number, number][]][] = [
    [
      'Weather, small',
      'the sign and the temperature, then the words',
      [
        ['w_weather', 'weather', 1, 1],
        ['w_weather', 'weather', 2, 1],
        ['w_weather', 'weather', 3, 1],
        ['w_weather_night', 'weather', 1, 1],
        ['w_weather_night', 'weather', 2, 1],
      ],
    ],
    ['Weather, a strip', 'the next hours beside it', [['w_weather', 'weather', 6, 1]]],
    [
      'Weather, middle',
      'the next hours under it',
      [
        ['w_weather', 'weather', 2, 2],
        ['w_weather', 'weather', 3, 2],
        ['w_weather', 'weather', 2, 3],
        ['w_weather_night', 'weather', 2, 2],
      ],
    ],
    [
      'Weather, wide',
      'the hours beside, the days under',
      [
        ['w_weather', 'weather', 4, 2],
        ['w_weather', 'weather', 4, 3],
      ],
    ],
    ['Weather, big', 'opened', [['w_weather', 'weather', 8, 4]]],
    [
      'Not read',
      'as every problem',
      [
        ['w_weather_wrong', 'weather', 1, 1],
        ['w_weather_wrong', 'weather', 2, 2],
      ],
    ],
    [
      'News',
      'headlines, none on',
      [
        ['w_news', 'news', 2, 1],
        ['w_news', 'news', 3, 2],
        ['w_news', 'news', 4, 3],
        ['w_news_none', 'news', 3, 2],
      ],
    ],
  ];
  return (
    <EnvProvider value={{ assistant: FIXTURE_ASSISTANT, timeZone: FIXTURE_TIME_ZONE, editing: false }}>
      <div className="sheet">
        <h2>Weather and news</h2>
        {rows.map(([name, sub, shots]) => (
          <div key={name} className="srow" style={{ flexWrap: 'wrap' }}>
            <div className="tl">
              {name}
              <span>{sub}</span>
            </div>
            {shots.map(([id, type, w, h]) => {
              const r = cellRect(g, { x: 0, y: 0, w, h });
              return (
                <div key={`${id}-${w}x${h}`} className="smp">
                  <div className="sz">
                    {w} × {h}
                  </div>
                  <div style={{ position: 'relative', width: r.width, height: r.height }}>
                    <WidgetView
                      widget={{ id, type, opts: {} }}
                      view={FIXTURE_WEATHER_NEWS_VIEWS.find((v) => v.id === id)}
                      w={w}
                      h={h}
                      pw={r.width}
                      ph={r.height}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </EnvProvider>
  );
}

const name = decodeURIComponent(location.hash.slice(1)) || 'f-overview';
const root = document.getElementById('root');
const draw = SHOTS[name];
if (root && draw)
  createRoot(root).render(
    <StrictMode>
      <div data-theme="dark">{draw()}</div>
    </StrictMode>,
  );
