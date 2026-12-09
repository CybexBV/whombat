import { OWN_WIDGETS, SCREEN_WORDS, VIEW_KINDS, WIDGET_TYPES } from '@whombat/screen';
import {
  FIXTURE_FLOWS_VIEW,
  FIXTURE_FLOWS_VIEW_DOWN,
  FIXTURE_FLOWS_VIEW_EMPTY,
  FIXTURE_FLOWS_VIEW_LOCKED,
  FIXTURE_SOFTWARE_GRID,
} from '@whombat/screen/fixtures';
import { describe, expect, it } from 'vitest';
import {
  constList,
  deskFlowDoingSource,
  deskScreensSource,
  deskSocketSource,
  weatherSource,
} from './contractsSource';
import {
  DESK_ATTENTION_MAX,
  DESK_FLOW_CHANGE_STATES,
  DESK_FLOW_DOINGS,
  DESK_FLOW_ELDERS,
  DESK_FLOW_MACHINE_POINTS,
  DESK_FLOW_MACHINES_MAX,
  DESK_FLOW_MAKERS,
  DESK_FLOW_MINUTES,
  DESK_FLOW_NEWS,
  DESK_FLOW_POSES,
  DESK_FLOW_SOURCES,
  DESK_FLOW_STATES,
  DESK_FLOW_STOPS,
  DESK_FLOW_SUBSCRIPTIONS_MAX,
  DESK_FLOW_THREAD_ID_RE,
  DESK_FLOW_THREADS_MAX,
  DESK_FLOW_TO,
  DESK_FLOW_TRAIL_MAX,
  DESK_FLOW_TRAIL_S,
  DESK_GRID_MAX,
  DESK_OUTPUT_KEY_RE,
  DESK_OUTPUTS_MAX,
  DESK_PAGE_SHAPES_MAX,
  DESK_PAGE_WIDGETS_MAX,
  DESK_PAGES_MAX,
  DESK_SCREEN_ID_RE,
  DESK_SCREEN_VIEWS_MAX,
  DESK_SHAPE_RE,
  DESK_SPOTLIGHT_REASONS,
  DESK_VIEW_POINTS_MAX,
  DESK_VIEW_ROWS_MAX,
  DESK_WIDGET_OPTS_MAX,
  DESK_WIDGET_REF_RE,
  type DeskPage,
  lockedGrid,
  parseAttention,
  parseGrid,
  parseOutputGrids,
  parseSpotlight,
  parseView,
  WEATHER_DAYS_MAX,
  WEATHER_HOURS_MAX,
  WEATHER_SYMBOL_RE,
} from './grid';

const ref = 'eyJ0IjoicGxleCJ9.c2lnbmF0dXJl';
const widget = (id: string, type: string, x: number, y: number, w: number, h: number, more = {}) => ({
  id,
  type,
  opts: {},
  x,
  y,
  w,
  h,
  ...more,
});

/** The mockups' overview, as the runtime sends it. */
const grid = (more: Record<string, unknown> = {}) => ({
  screen: 'box',
  popups: 'all',
  layout: {
    turn: 'touch',
    size: 'normal',
    pages: [
      {
        id: 'p_first',
        name: 'Overview',
        last: '8x5',
        layouts: {
          '8x5': [
            widget('w_clock', 'clock', 0, 0, 3, 2),
            widget('w_status', 'status', 3, 0, 3, 2),
            widget('w_temp', 'panel', 6, 0, 2, 2, { ref: 'device:dev_T1', opts: { panel: 'climate' } }),
            widget('w_now', 'now', 0, 2, 4, 2),
            widget('w_pve', 'server', 4, 2, 2, 2, { ref: 'server:pve-01' }),
            widget('w_strip', 'strip', 0, 4, 8, 1),
          ],
        },
      },
      { id: 'p_media', name: 'Media', last: '8x5', layouts: { '8x5': [] } },
    ],
  },
  views: [
    {
      kind: 'chart',
      id: 'w_temp',
      title: 'Living room',
      mark: 'homeassistant',
      figure: { value: '21.4 °C', rest: '48 %' },
      series: [{ points: [19.8, null, 22.1] }],
      foot: [{ label: 'Today', value: '19.8 – 22.1 °C' }],
    },
    {
      kind: 'server',
      id: 'w_pve',
      title: 'pve-01',
      mark: 'proxmox',
      line: 'Proxmox · 16 cores',
      state: 'ok',
      cpu: 12,
      memory: 41,
      disk: 37,
      server: 'pve-01',
    },
  ],
  attention: {
    items: [
      {
        key: 'server:pve-02',
        kind: 'look',
        tone: 'bad',
        pops: true,
        title: 'pve-02 isn’t answering',
        since: '2026-10-27T13:30:00Z',
        name: 'pve-02',
        look: 'server:pve-02',
        server: 'pve-02',
      },
      { key: 'ask:12', kind: 'ask', tone: 'bad', pops: true, title: 'Dusty has a question', ask: 12 },
    ],
    more: 0,
    tone: 'bad',
  },
  ...more,
});

describe('the screen of widgets as the page reads it', () => {
  it('takes a sound grid as it came', () => {
    const g = grid();
    expect(parseGrid(g)).toEqual(g);
  });

  it('leaves out the widgets it can’t draw, and keeps the rest', () => {
    const g = parseGrid(
      grid({
        layout: {
          pages: [
            {
              id: 'p_first',
              name: '  Overview  ',
              last: '9x9',
              layouts: {
                '4x3': [
                  widget('w_clock', 'clock', 0, 0, 2, 1),
                  widget('w_clock', 'status', 2, 0, 2, 1), // the same id twice
                  widget('w_over', 'status', 1, 0, 2, 1), // on the clock
                  widget('w_out', 'status', 3, 2, 2, 1), // past the shape's edge
                  widget('w_new', 'radar', 0, 1, 1, 1), // a type this page doesn't know
                  widget('w_ref', 'server', 0, 1, 1, 1, { ref: 'file:/etc/passwd' }),
                  widget('w_half', 'status', 0.5, 2, 1, 1),
                  widget('w_ok', 'figures', 0, 2, 2, 1, {
                    ref: 'connection:con_P1',
                    opts: { panel: 'now', Bad: 'x', lock: '' },
                  }),
                ],
                big: [widget('w_x', 'clock', 0, 0, 1, 1)],
              },
            },
            { id: 'p_nothing', name: 'Nothing', last: '8x5', layouts: {} },
            { id: 'bad id', name: 'Bad', last: '8x5', layouts: { '8x5': [] } },
          ],
          turn: 'sometimes',
          size: 'huge',
        },
      }),
    );
    expect(g?.layout.turn).toBe('touch');
    expect(g?.layout.size).toBe('normal');
    expect(g?.layout.pages.map((p) => p.id)).toEqual(['p_first']);
    const page = g?.layout.pages[0];
    expect(page?.name).toBe('Overview');
    expect(page?.last).toBe('4x3');
    expect(Object.keys(page?.layouts ?? {})).toEqual(['4x3']);
    expect(page?.layouts['4x3']?.map((w) => w.id)).toEqual(['w_clock', 'w_ok']);
    expect(page?.layouts['4x3']?.[1]?.opts).toEqual({ panel: 'now' });
  });

  it('reads a layout with Whombat House’s widgets, and leaves them out', () => {
    const g = parseGrid(
      grid({
        layout: {
          pages: [
            {
              id: 'p_home',
              name: 'Home',
              last: '4x3',
              layouts: {
                '4x3': [
                  widget('w_now', 'figures', 0, 0, 2, 1, { ref: 'house:home' }),
                  widget('w_rooms', 'panel', 2, 0, 2, 2, { ref: 'house:home', opts: { panel: 'rooms' } }),
                  widget('w_power', 'figures', 0, 1, 2, 1, { ref: 'connection:con_P1' }),
                ],
              },
            },
          ],
          turn: 'touch',
          size: 'normal',
        },
      }),
    );
    expect(g?.layout.pages[0]?.layouts['4x3']?.map((w) => [w.id, w.ref])).toEqual([
      ['w_power', 'connection:con_P1'],
    ]);
  });

  it('is none without a page it can draw, or a screen it knows', () => {
    expect(parseGrid(grid({ layout: { pages: [] } }))).toBeNull();
    expect(
      parseGrid(grid({ layout: { pages: [{ id: 'p_a', name: 'A', last: '8x5', layouts: {} }] } })),
    ).toBeNull();
    expect(parseGrid(grid({ screen: 'kitchen' }))).toBeNull();
    expect(parseGrid(grid({ screen: 'out_HDMI-A-1' }))).toBeNull();
    expect(parseGrid(grid({ screen: 'out_hdmi-a-1' }))?.screen).toBe('out_hdmi-a-1');
    expect(parseGrid([grid()])).toBeNull();
    expect(parseGrid(null)).toBeNull();
  });

  it('keeps the views it can draw, each id once', () => {
    const g = parseGrid(
      grid({
        views: [
          { kind: 'map', id: 'w_a', title: 'A map' },
          { kind: 'text', id: 'w_b', title: 'Note', body: ' Two \n lines ' },
          { kind: 'text', id: 'w_b', title: 'Again', body: 'Twice' },
          { kind: 'text', id: 'w_c', title: 'Empty', body: '  ' },
          { kind: 'server', id: 'w_d', title: 'gone', state: 'ok' },
          { kind: 'figures', id: 'w_e', title: 'Plex', items: [] },
          { kind: 'figures', id: 'w_f', title: 'Plex', items: [], locked: true },
          { kind: 'figures', id: 'w_g', title: 'Plex', items: [], problem: { text: 'Plex isn’t answering' } },
        ],
      }),
    );
    expect(g?.views.map((v) => v.id)).toEqual(['w_b', 'w_f', 'w_g']);
    expect(g?.views[0]).toEqual({ kind: 'text', id: 'w_b', title: 'Note', body: 'Two lines' });
  });

  it('reads a photo and a board, and drops a picture without its image and a tile without its colour', () => {
    const photo = parseView({
      kind: 'photo',
      id: 'w_p',
      title: 'On this day',
      every: 5,
      items: [
        { image: { thing: 'connection:con_I', ref, shape: 'wide' }, caption: '3 years ago · Texel' },
        { caption: 'no picture' },
      ],
    });
    expect(photo).toEqual({
      kind: 'photo',
      id: 'w_p',
      title: 'On this day',
      items: [{ image: { thing: 'connection:con_I', ref, shape: 'wide' }, caption: '3 years ago · Texel' }],
    });
    const board = parseView({
      kind: 'board',
      id: 'w_c',
      title: 'All containers',
      count: 52,
      items: [
        { label: 'plex', tone: 'ok' },
        { label: 'paperless', tone: 'bad', value: 'Stopped' },
        { label: 'x' },
      ],
    });
    expect(board).toEqual({
      kind: 'board',
      id: 'w_c',
      title: 'All containers',
      count: 52,
      items: [
        { label: 'plex', tone: 'ok' },
        { label: 'paperless', tone: 'bad', value: 'Stopped' },
      ],
    });
  });

  it('reads a row’s limits, its mark and its note (Fusebox’s subscriptions), and drops what isn’t right', () => {
    const v = parseView({
      kind: 'list',
      id: 'w_subs',
      title: 'Subscriptions',
      rows: [
        {
          title: 'work@example.com',
          detail: 'Claude · Ultra',
          meta: 'Working',
          note: 'used 2 min ago',
          mark: 'claude',
          progress: 92,
          meters: [
            { key: '5H', pct: 3, text: '3 % used' },
            { key: 'WEEK', pct: 92, text: '92 % used', reset: 'resets 2 Dec', tone: 'warn' },
            { pct: 140, text: 'too much' },
            { pct: 5 },
          ],
        },
        { title: 'old@example.com', mark: 'Not A Mark', meters: 'none' },
      ],
    });
    expect(v).toEqual({
      kind: 'list',
      id: 'w_subs',
      title: 'Subscriptions',
      rows: [
        {
          title: 'work@example.com',
          detail: 'Claude · Ultra',
          meta: 'Working',
          note: 'used 2 min ago',
          mark: 'claude',
          progress: 92,
          meters: [
            { key: '5H', pct: 3, text: '3 % used' },
            { key: 'WEEK', pct: 92, text: '92 % used', reset: 'resets 2 Dec', tone: 'warn' },
          ],
        },
        { title: 'old@example.com' },
      ],
    });
  });

  it('checks every member of a view, and drops what isn’t right', () => {
    const v = parseView({
      kind: 'list',
      id: 'w_q',
      title: 'SABnzbd',
      mark: 'SABnzbd',
      tone: 'red',
      head: '3 left · about 20 min',
      progress: 140,
      count: 9,
      at: 'yesterday',
      rows: [
        {
          title: 'Shōgun S01 1080p',
          meta: '4.2 GB',
          progress: 62,
          image: { thing: 'connection:con_S', ref, shape: 'wide' },
        },
        { title: 'The Bear', image: { thing: 'connection:con_S', ref: 'short.x', shape: 'wide' } },
        { detail: 'no title' },
        'a row',
      ],
    });
    expect(v).toEqual({
      kind: 'list',
      id: 'w_q',
      title: 'SABnzbd',
      head: '3 left · about 20 min',
      count: 9,
      rows: [
        {
          title: 'Shōgun S01 1080p',
          meta: '4.2 GB',
          progress: 62,
          image: { thing: 'connection:con_S', ref, shape: 'wide' },
        },
        { title: 'The Bear' },
      ],
    });
    const s = parseView({
      kind: 'server',
      id: 'w_s',
      title: 'pve-01',
      state: 'warn',
      server: 'pve-01',
      spark: [1, 50, 101, -3, 2.5, 'x', 99],
      range: '1y',
    });
    expect(s).toEqual({
      kind: 'server',
      id: 'w_s',
      title: 'pve-01',
      state: 'warn',
      server: 'pve-01',
      spark: [1, 50, 99],
    });
    const c = parseView({
      kind: 'chart',
      id: 'w_c',
      title: 'Internet',
      series: [{ points: Array.from({ length: 200 }, (_, i) => (i % 7 === 0 ? null : i)) }],
      limit: 'high',
    });
    expect(c?.kind === 'chart' && c.series[0]?.points.length).toBe(DESK_VIEW_POINTS_MAX);
    expect(c && 'limit' in c).toBe(false);
  });

  it('keeps what needs the person when the modal can act on it', () => {
    const a = parseAttention({
      items: [
        { key: 'ask:1', kind: 'ask', tone: 'bad', pops: true, title: 'Restart Plex?' },
        { key: 'ask:2', kind: 'ask', tone: 'bad', pops: 'yes', title: 'Restart Plex?', ask: 2 },
        { key: 'ask:3', kind: 'ask', tone: 'warn', pops: false, title: 'Restart Plex?', ask: 3, look: 'x' },
        {
          key: 'look:a',
          kind: 'look',
          tone: 'bad',
          pops: true,
          title: 'Zigbee stopped',
          look: 'connection:c',
          research: 'looking',
          fix: 'Restart',
        },
        {
          key: 'look:b',
          kind: 'look',
          tone: 'bad',
          pops: true,
          title: 'Zigbee stopped',
          look: 'connection:d',
          research: 'found',
          fix: 'Restart Zigbee',
        },
        { key: 'look:b', kind: 'look', tone: 'bad', pops: true, title: 'Twice', look: 'connection:d' },
      ],
      more: -1,
      tone: 'bad',
    });
    expect(a.items.map((i) => i.key)).toEqual(['ask:3', 'look:a', 'look:b']);
    expect(a.items[0]).toEqual({
      key: 'ask:3',
      kind: 'ask',
      tone: 'warn',
      pops: false,
      title: 'Restart Plex?',
      ask: 3,
    });
    expect(a.items[1]?.fix).toBeUndefined();
    expect(a.items[2]?.fix).toBe('Restart Zigbee');
    expect(a.more).toBe(0);
    expect(parseAttention({ items: [], more: 0, tone: 'bad' })).toEqual({ items: [], more: 0 });
  });

  it('keeps a page’s times, and lets a window it can’t read go', () => {
    const page = (id: string, show: unknown) => ({ id, name: id, last: '8x5', layouts: { '8x5': [] }, show });
    const sound = grid({
      layout: {
        turn: '30s',
        size: 'normal',
        pages: [
          page('p_morning', { from: '07:00', to: '09:30', days: ['mon', 'tue', 'wed', 'thu', 'fri'] }),
          page('p_night', { from: '22:00', to: '06:00' }),
          { id: 'p_always', name: 'p_always', last: '8x5', layouts: { '8x5': [] } },
        ],
      },
    });
    expect(parseGrid(sound)).toEqual(sound);
    const g = parseGrid(
      grid({
        layout: {
          pages: [
            page('p_a', { from: '7:00', to: '24:00' }),
            page('p_b', { from: '22:00', to: '06:00', days: 'weekends' }),
            page('p_c', { from: '08:00', to: '10:00', days: ['sat', 'Sunday', 'sat', 'sun'] }),
            page('p_d', { from: '08:00', to: '10:00', days: ['someday'] }),
            page('p_f', '08:00–10:00'),
            page('p_g', { from: '12:00', to: '12:00' }),
          ],
        },
      }),
    );
    expect(g?.layout.pages.map((p) => [p.id, p.show])).toEqual([
      ['p_a', undefined],
      ['p_b', undefined],
      ['p_c', { from: '08:00', to: '10:00', days: ['sat', 'sun'] }],
      ['p_d', undefined],
      ['p_f', undefined],
      ['p_g', { from: '12:00', to: '12:00' }],
    ]);
    expect(g?.layout.pages.some((p) => 'show' in p && p.show === undefined)).toBe(false);
  });

  it('keeps the doorbell’s moment when every part of it is right', () => {
    const spotlight = {
      id: 'ring_6720a1b2c3',
      widget: {
        id: 'w_spotlight',
        type: 'panel',
        ref: 'connection:con_protect',
        opts: { panel: 'cameras', item: 'cam_front' },
      },
      until: '2026-10-27T13:35:00Z',
      reason: 'doorbell',
    };
    const view = { kind: 'camera', id: 'w_spotlight', title: 'Front door', event: 'Rang at 14:34' };
    const sound = grid({ views: [...grid().views, view], spotlight });
    expect(parseGrid(sound)).toEqual(sound);
    // Wrong in one part, the moment goes and the screen stays.
    for (const wrong of [
      { reason: 'parcel' },
      { id: 'ring 1' },
      { until: 'in a minute' },
      { widget: { ...spotlight.widget, type: 'map' } },
      { widget: { ...spotlight.widget, ref: 'file:/etc/passwd' } },
      { widget: { ...spotlight.widget, id: 'spotlight' } },
      { widget: undefined },
    ]) {
      const g = parseGrid(grid({ spotlight: { ...spotlight, ...wrong } }));
      expect(g?.layout.pages.length).toBe(2);
      expect(g && 'spotlight' in g).toBe(false);
    }
    expect(
      parseSpotlight({ ...spotlight, widget: { ...spotlight.widget, opts: { Bad: 'x', panel: 'cameras' } } }),
    ).toEqual({ ...spotlight, widget: { ...spotlight.widget, opts: { panel: 'cameras' } } });
  });

  it('takes the weather and the news widgets, and reads a forecast member by member', () => {
    const forecast = {
      kind: 'weather',
      id: 'w_weather',
      title: 'Weather',
      place: 'Amsterdam',
      unit: 'C',
      now: { temp: 12, symbol: 'partlycloudy_day', text: 'Partly cloudy', wind: '4 m/s SW', feels: 10 },
      today: { high: 14, low: 7, rainMm: 0.4, rainChance: 30 },
      hours: [
        { at: '2026-10-21T13:00:00Z', temp: 12, symbol: 'partlycloudy_day' },
        { at: '2026-10-21T14:00:00Z', temp: 13, symbol: 'lightrain', rainMm: 0.2 },
      ],
      days: [{ date: '2026-10-21', high: 14, low: 7, symbol: 'lightrain', rainMm: 0.4 }],
      sun: { rise: '2026-10-21T06:20:00Z', set: '2026-10-21T16:40:00Z' },
      credit: 'Data from MET Norway',
    };
    const news = {
      kind: 'list',
      id: 'w_news',
      title: 'News',
      rows: [{ title: 'Ferry to Texel runs again', detail: 'NOS', time: '14:02' }],
    };
    const sound = grid({
      layout: {
        turn: 'touch',
        size: 'normal',
        pages: [
          {
            id: 'p_morning',
            name: 'Morning',
            last: '8x5',
            layouts: {
              '8x5': [widget('w_weather', 'weather', 0, 0, 4, 3), widget('w_news', 'news', 4, 0, 4, 3)],
            },
          },
        ],
      },
      views: [forecast, news],
    });
    expect(parseGrid(sound)).toEqual(sound);

    // What can't be read goes; the rest of the forecast stays.
    expect(
      parseView({
        ...forecast,
        now: { temp: 12, symbol: 'partlycloudy_day' },
        today: { high: 14, low: 'cold', rainChance: 130 },
        hours: [
          { at: '2026-10-21T13:00:00Z', temp: 12.5, symbol: 'rain' },
          { at: '2026-10-21T14:00:00Z', temp: 13, symbol: 'Heavy rain' },
          { at: 'soon', temp: 13, symbol: 'rain' },
          { at: '2026-10-21T15:00:00Z', temp: 300, symbol: 'rain' },
          { at: '2026-10-21T16:00:00Z', temp: -2, symbol: 'snow', rainMm: -1 },
        ],
        days: [
          { date: '21 October', high: 14, low: 7, symbol: 'rain' },
          { date: '2026-10-22', high: 15, low: 8, symbol: 'fair_day' },
        ],
        sun: { polar: 'dusk' },
      }),
    ).toEqual({
      ...forecast,
      now: undefined,
      today: undefined,
      hours: [{ at: '2026-10-21T16:00:00Z', temp: -2, symbol: 'snow' }],
      days: [{ date: '2026-10-22', high: 15, low: 8, symbol: 'fair_day' }],
      sun: undefined,
    });
    const hours = Array.from({ length: 30 }, (_, i) => ({
      at: `2026-10-21T${String(i % 24).padStart(2, '0')}:00:00Z`,
      temp: i,
      symbol: 'cloudy',
    }));
    const long = parseView({ ...forecast, hours });
    expect(long?.kind === 'weather' && long.hours.length).toBe(WEATHER_HOURS_MAX);
    // Without its unit or its credit a forecast isn't shown.
    expect(parseView({ ...forecast, unit: 'K' })).toBeNull();
    expect(parseView({ ...forecast, credit: undefined })).toBeNull();
    // No place chosen, or MET can't be read: the widget says so itself.
    const bare = {
      kind: 'weather',
      id: 'w_weather',
      title: 'Weather',
      unit: 'C',
      hours: [],
      days: [],
      credit: 'Data from MET Norway',
    };
    expect(parseView(bare)).toEqual(bare);
  });

  it('takes the Software page, and reads its flows member by member', () => {
    for (const v of [
      FIXTURE_FLOWS_VIEW,
      FIXTURE_FLOWS_VIEW_LOCKED,
      FIXTURE_FLOWS_VIEW_EMPTY,
      FIXTURE_FLOWS_VIEW_DOWN,
    ])
      expect(parseView(v)).toEqual(v);
    expect(parseGrid(FIXTURE_SOFTWARE_GRID)).toEqual(FIXTURE_SOFTWARE_GRID);

    // What can't be read goes; the rest of the page stays.
    const flows = {
      kind: 'flows',
      id: 'w_software',
      title: 'Software',
      at: '2026-10-27T13:00:00Z',
      makers: [
        {
          id: 'claude',
          name: 'Claude',
          rate: 1174,
          busy: 4,
          minutes: [1200, 'lots', -3, 900],
          limits: [
            { label: 'Max 1', pct: 62 },
            { label: 'Max 2', pct: 140 },
          ],
          week: { left: 179, of: 3, tone: 'loud' },
        },
        { id: 'claude', name: 'Claude again', busy: 1 },
        { id: 'openai', name: 'ChatGPT', busy: 0, week: { left: 154, of: 0 } },
        { id: 'mistral', name: 'Mistral', busy: 1 },
      ],
      threads: [
        {
          id: 'th_receipts',
          title: 'Finance reads receipts',
          who: 'claude',
          state: 'working',
          since: 'a while ago',
          helpers: 2,
          assistant: true,
          inflow: [
            { from: 'claude', rate: 255 },
            { from: 'claude', rate: 12 },
            { from: 'gemini' },
            { from: 'mistral', rate: 4 },
            { from: 'openai', rate: -1 },
          ],
          doing: 'juggling',
          doingSince: 'a minute ago',
          trail: [
            { s: 1500 },
            { doing: 'testing', s: 280, failed: true },
            { doing: 'dreaming', s: 20 },
            { s: 0 },
            'x',
          ],
        },
        { id: 'th_receipts', title: 'The same thread again', who: 'claude', state: 'working' },
        { id: 'th', title: 'An id too short', who: 'claude', state: 'working' },
        { id: 'th_notes', title: 'Notes', who: 'openai', state: 'asleep' },
        { id: 'th_local', title: 'A local model', who: 'other', state: 'starting' },
      ],
      more: 3,
      done: -1,
      doneList: [
        { title: 'Fix inverter cache', who: 'claude', at: '2026-10-27T12:10:00Z' },
        { title: 'No maker', who: 'mistral' },
      ],
      whombat: { active: true, what: 'Sorting receipts from mail' },
      council: {
        topic: 'How to build the page',
        round: 2,
        rounds: 4,
        since: '2026-10-27T12:57:00Z',
        seats: [
          { name: 'Opus', model: 'Claude Opus 5.5', who: 'claude', elder: 'tinker', pose: 'answered' },
          { name: 'Sol', model: 'GPT-6.2 Sol', who: 'openai', elder: 'scholar', pose: 'agrees', score: 11 },
          { name: 'Neon', model: 'Gemini Neon 4', who: 'gemini', elder: 'gnome', pose: 'thinking' },
        ],
        inflow: 'lots',
      },
      sinks: { whombat: [{ from: 'claude', rate: 126 }], elsewhere: 'everywhere' },
      ship: {
        tests: [
          { label: 'thetitan', what: 't3/bank-link', state: 'running', progress: 66, etaS: 15 },
          { label: 'the-falcon', state: 'exploded' },
        ],
        land: { queue: ['t3/notes', 42] },
        ci: 'Buildbot',
        release: {
          beta: { version: '0.366.0', at: '2026-10-27T12:58:00Z' },
          production: { at: '2026-10-26T09:12:00Z' },
        },
        apps: [
          {
            platform: 'android',
            version: '3.235.0',
            to: 'Downloads',
            job: { label: 'thetitan', state: 'passed' },
          },
          { platform: 'windows', job: { label: 'thetitan', state: 'idle' } },
          { platform: 'ios', version: '3.235.0' },
        ],
        changes: [
          {
            id: 'c_bank00000000',
            project: 'Whombat',
            branch: 't3/bank-link',
            title: 'Bank link',
            thread: 'k_bank',
            stop: 'check',
            state: 'running',
            done: 2,
            of: 3,
            etaS: 95,
            where: 'thetitan',
            ships: true,
            at: '2026-10-27T12:58:00Z',
          },
          // A stop the page has no place for, and an id that isn't one.
          { id: 'c_x0000000000', stop: 'landing', state: 'running' },
          { id: 'x', stop: 'check', state: 'running' },
        ],
        today: { checked: 4, caught: 1, joined: 2, released: 1 },
        night: { state: 'passed', at: '2026-10-27T02:12:00Z', others: 'two' },
      },
      machines: [
        {
          id: 'the-falcon',
          name: 'the-falcon',
          state: 'ok',
          model: 'AMD Ryzen 9 7950X3D',
          threads: 32,
          cpu: 24,
          memory: 140,
          memoryUsedGb: 68.4,
          memoryGb: 186.4,
          diskPct: 42,
          tempC: 53,
          hot: 'no',
          upS: 3600,
          cpuLine: [10, 'busy', 20, 101],
          memoryLine: [30],
          work: [
            { kind: 'code', state: 'running', n: 8, helpers: 11, etaS: 90 },
            { kind: 'deploy', state: 'running' },
          ],
        },
        { id: 'thetitan', name: 'thetitan', state: 'asleep' },
        // Past the two the page shows.
        { id: 'pve-01', name: 'pve-01', state: 'ok' },
      ],
      machinesState: 'gone',
      news: { kind: 'passed', at: '2026-10-27T12:59:00Z', what: 't3/bank-link', where: 'thetitan', i: 0 },
      missing: ['builds', 'builds', 'weather'],
      down: [],
    };
    expect(parseView(flows)).toEqual({
      kind: 'flows',
      id: 'w_software',
      title: 'Software',
      at: '2026-10-27T13:00:00Z',
      makers: [
        {
          id: 'claude',
          name: 'Claude',
          rate: 1174,
          busy: 4,
          minutes: [1200, 900],
          limits: [{ label: 'Max 1', pct: 62 }],
          week: { left: 179, of: 3 },
        },
        { id: 'openai', name: 'ChatGPT', busy: 0 },
      ],
      threads: [
        {
          id: 'th_receipts',
          title: 'Finance reads receipts',
          who: 'claude',
          state: 'working',
          helpers: 2,
          assistant: true,
          inflow: [{ from: 'claude', rate: 255 }, { from: 'gemini' }],
          // A kind of work this page doesn't know keeps its time, so the trail still ends at now.
          trail: [{ s: 1500 }, { doing: 'testing', s: 280, failed: true }, { s: 20 }],
        },
        { id: 'th_local', title: 'A local model', who: 'other', state: 'starting' },
      ],
      more: 3,
      doneList: [{ title: 'Fix inverter cache', who: 'claude', at: '2026-10-27T12:10:00Z' }],
      whombat: { active: true, what: 'Sorting receipts from mail' },
      council: {
        topic: 'How to build the page',
        round: 2,
        rounds: 4,
        since: '2026-10-27T12:57:00Z',
        seats: [
          { name: 'Opus', model: 'Claude Opus 5.5', who: 'claude', elder: 'tinker', pose: 'answered' },
          { name: 'Sol', model: 'GPT-6.2 Sol', who: 'openai', elder: 'scholar', pose: 'agrees' },
        ],
      },
      sinks: { whombat: [{ from: 'claude', rate: 126 }], elsewhere: [] },
      ship: {
        tests: [{ label: 'thetitan', what: 't3/bank-link', state: 'running', progress: 66, etaS: 15 }],
        land: { queue: ['t3/notes'] },
        ci: [],
        release: { beta: { version: '0.366.0', at: '2026-10-27T12:58:00Z' } },
        apps: [
          {
            platform: 'android',
            version: '3.235.0',
            to: 'Downloads',
            job: { label: 'thetitan', state: 'passed' },
          },
        ],
        changes: [
          {
            id: 'c_bank00000000',
            project: 'Whombat',
            branch: 't3/bank-link',
            title: 'Bank link',
            thread: 'k_bank',
            stop: 'check',
            state: 'running',
            done: 2,
            of: 3,
            etaS: 95,
            where: 'thetitan',
            ships: true,
            at: '2026-10-27T12:58:00Z',
          },
        ],
        today: { checked: 4, caught: 1, joined: 2, released: 1 },
        night: { state: 'passed', at: '2026-10-27T02:12:00Z' },
      },
      machines: [
        {
          id: 'the-falcon',
          name: 'the-falcon',
          state: 'ok',
          model: 'AMD Ryzen 9 7950X3D',
          threads: 32,
          cpu: 24,
          memoryUsedGb: 68.4,
          memoryGb: 186.4,
          diskPct: 42,
          tempC: 53,
          upS: 3600,
          cpuLine: [10, 20],
          memoryLine: [30],
          work: [{ kind: 'code', state: 'running', n: 8, helpers: 11, etaS: 90 }],
        },
      ],
      news: { kind: 'passed', at: '2026-10-27T12:59:00Z', what: 't3/bank-link', where: 'thetitan' },
      missing: ['builds'],
    });
    // News without its time is none.
    const late = parseView({ ...flows, news: { kind: 'landed', what: 't3/bank-link' } });
    expect(late?.kind === 'flows' && late.news).toBeUndefined();
    // A council without a seat the page can draw, and a ship that isn't one, go; the page still draws.
    const bare = parseView({
      ...flows,
      council: { topic: 'A council', seats: [{ name: 'Neon' }] },
      ship: 'soon',
    });
    expect(bare?.kind === 'flows' && [bare.council, bare.ship, bare.threads.length]).toEqual([
      undefined,
      undefined,
      2,
    ]);
    // Multi-council list, project/wrapping/seat.since and resting summary parse cleanly.
    const multi = parseView({
      ...flows,
      council: {
        topic: 'Bug hunt',
        project: 'acme-app',
        thread: 'k_bank',
        round: 4,
        wrapping: true,
        seats: [
          {
            name: 'Opus',
            model: 'Opus 5.5',
            who: 'claude',
            elder: 'weaver',
            pose: 'agrees',
            score: 9,
            since: '2026-10-27T12:55:00Z',
          },
        ],
      },
      councils: [
        {
          topic: 'Bug hunt',
          project: 'acme-app',
          seats: [
            { name: 'Opus', model: 'Opus 5.5', who: 'claude', elder: 'weaver', pose: 'agrees', score: 9 },
          ],
        },
        {
          topic: 'Release prep',
          seats: [{ name: 'Sol', model: 'GPT-6.2 Sol', who: 'openai', elder: 'tinker', pose: 'thinking' }],
        },
      ],
      councilLast: {
        topic: 'Prompt badges',
        project: 'Whombat',
        at: '2026-10-27T12:40:00Z',
        agreed: true,
        scores: [{ who: 'claude', score: 9 }],
      },
      councilsToday: 4,
    });
    expect(multi?.kind === 'flows' && multi.council?.project).toBe('acme-app');
    expect(multi?.kind === 'flows' && multi.council?.wrapping).toBe(true);
    expect(multi?.kind === 'flows' && multi.council?.seats[0]?.since).toBe('2026-10-27T12:55:00Z');
    expect(multi?.kind === 'flows' && multi.councils?.length).toBe(2);
    expect(multi?.kind === 'flows' && multi.councilLast?.agreed).toBe(true);
    expect(multi?.kind === 'flows' && multi.councilsToday).toBe(4);
    // Without its makers and threads lists it is still the page, saying what isn't connected.
    expect(parseView({ kind: 'flows', id: 'w_software', title: 'Software', missing: ['models'] })).toEqual({
      kind: 'flows',
      id: 'w_software',
      title: 'Software',
      makers: [],
      threads: [],
      missing: ['models'],
    });
  });

  it('reads the monitors’ screens', () => {
    const o = parseOutputGrids([
      { key: 'hdmi-a-1', name: 'DELL U2720Q', grid: grid({ screen: 'out_hdmi-a-1' }) },
      { key: 'hdmi-a-1', name: 'Twice', grid: grid() },
      { key: 'dp-3', grid: grid() },
      { key: 'DP-1', name: null, grid: grid() },
      // Past the four a page reports.
      { key: 'dp-2', name: null, grid: grid() },
    ]);
    expect(o.map((x) => [x.key, x.name])).toEqual([
      ['hdmi-a-1', 'DELL U2720Q'],
      ['dp-3', null],
    ]);
  });
});

describe('a grid the page shows locked itself (Whombat away, an unlock that ran out)', () => {
  const g = parseGrid(
    grid({
      views: [
        ...grid().views,
        {
          kind: 'posters',
          id: 'w_play',
          title: 'Now playing',
          name: 'Plex',
          shape: 'poster',
          items: [{ title: 'Dune' }],
        },
      ],
    }),
  );
  if (!g) throw new Error('no grid');
  const title = 'Dusty has a question';

  it('has no grid in Only the time', () => {
    expect(lockedGrid(g, 'time', title)).toBeNull();
  });

  it('shows every widget in Everything, without an ask’s words', () => {
    const e = lockedGrid(g, 'everything', title);
    expect(e?.views).toEqual(g.views);
    expect(e?.attention.items.map((i) => i.title)).toEqual(['pve-02 isn’t answering', title]);
  });

  it('keeps the servers in A summary and says “Unlock to see it” for the rest', () => {
    const s = lockedGrid(g, 'summary', title);
    expect(s?.views.find((v) => v.id === 'w_pve')).toEqual(g.views.find((v) => v.id === 'w_pve'));
    expect(s?.views.find((v) => v.id === 'w_play')).toEqual({
      kind: 'posters',
      id: 'w_play',
      title: 'Now playing',
      name: 'Plex',
      locked: true,
      items: [],
      shape: 'poster',
    });
    expect(s?.views.find((v) => v.id === 'w_temp')).toMatchObject({
      kind: 'chart',
      locked: true,
      series: [],
    });
    expect(s?.layout).toBe(g.layout);
  });

  it('keeps the doorbell’s moment, its camera locked in A summary', () => {
    const spotlight = {
      id: 'ring_1',
      widget: {
        id: 'w_door',
        type: 'panel' as const,
        ref: 'connection:con_protect',
        opts: { panel: 'cameras' },
      },
      until: '2026-10-27T13:35:00Z',
      reason: 'doorbell' as const,
    };
    const ringing = {
      ...g,
      views: [
        ...g.views,
        { kind: 'camera' as const, id: 'w_door', title: 'Front door', event: 'Rang at 14:34' },
      ],
      spotlight,
    };
    const s = lockedGrid(ringing, 'summary', title);
    expect(s?.spotlight).toEqual(spotlight);
    expect(s?.views.find((v) => v.id === 'w_door')).toEqual({
      kind: 'camera',
      id: 'w_door',
      title: 'Front door',
      locked: true,
    });
    expect(lockedGrid(ringing, 'everything', title)?.spotlight).toEqual(spotlight);
  });
  it('shows the weather and the news as they are in A summary', () => {
    const forecast = {
      kind: 'weather' as const,
      id: 'w_weather',
      title: 'Weather',
      place: 'Amsterdam',
      unit: 'C' as const,
      now: { temp: 12, symbol: 'cloudy', text: 'Cloudy' },
      hours: [{ at: '2026-10-21T13:00:00Z', temp: 12, symbol: 'cloudy' }],
      days: [],
      credit: 'Data from MET Norway',
    };
    const news = {
      kind: 'list' as const,
      id: 'w_news',
      title: 'News',
      rows: [{ title: 'Ferry to Texel runs again' }],
    };
    const queue = { kind: 'list' as const, id: 'w_queue', title: 'SABnzbd', rows: [{ title: 'Shōgun S01' }] };
    const page: DeskPage = {
      id: 'p_news',
      name: 'News',
      last: '8x5',
      layouts: {
        '8x5': [
          { id: 'w_weather', type: 'weather' as const, opts: {}, x: 0, y: 0, w: 2, h: 2 },
          { id: 'w_news', type: 'news' as const, opts: {}, x: 2, y: 0, w: 3, h: 3 },
          {
            id: 'w_queue',
            type: 'panel' as const,
            ref: 'connection:con_S',
            opts: { panel: 'queue' },
            x: 5,
            y: 0,
            w: 3,
            h: 3,
          },
        ],
      },
    };
    const morning = {
      ...g,
      layout: { ...g.layout, pages: [...g.layout.pages, page] },
      views: [...g.views, forecast, news, queue],
    };
    const s = lockedGrid(morning, 'summary', title);
    expect(s?.views.find((v) => v.id === 'w_weather')).toEqual(forecast);
    expect(s?.views.find((v) => v.id === 'w_news')).toEqual(news);
    expect(s?.views.find((v) => v.id === 'w_queue')).toEqual({
      kind: 'list',
      id: 'w_queue',
      title: 'SABnzbd',
      locked: true,
      rows: [],
    });
  });

  it('keeps the Software page’s work out of A summary', () => {
    const s = lockedGrid(FIXTURE_SOFTWARE_GRID, 'summary', title);
    const v = s?.views.find((x) => x.id === FIXTURE_FLOWS_VIEW.id);
    expect(v).toMatchObject({ locked: true });
    expect(v?.kind).not.toBe('flows');
    expect(JSON.stringify(v)).not.toContain(FIXTURE_FLOWS_VIEW.threads[0]?.title);
    expect(lockedGrid(FIXTURE_SOFTWARE_GRID, 'everything', title)?.views).toEqual(
      FIXTURE_SOFTWARE_GRID.views,
    );
  });
});

describe('the copies of the contract', () => {
  const constant = (src: string, name: string) => {
    const m = new RegExp(`export const ${name} = ([0-9_]+);`).exec(src);
    if (!m?.[1]) throw new Error(`${name} isn't in the vendored contracts`);
    return Number(m[1].replace(/_/g, ''));
  };
  const regex = (src: string, name: string) => {
    // A long pattern sits on the line under its name.
    const m = new RegExp(`export const ${name} =\\s*(/.*/);`).exec(src);
    if (!m?.[1]) throw new Error(`${name} isn't in the vendored contracts`);
    return m[1];
  };

  it('are the vendored desk-screens.ts and desk-socket.ts', () => {
    expect(DESK_PAGES_MAX).toBe(constant(deskScreensSource, 'DESK_PAGES_MAX'));
    expect(DESK_PAGE_WIDGETS_MAX).toBe(constant(deskScreensSource, 'DESK_PAGE_WIDGETS_MAX'));
    expect(DESK_PAGE_SHAPES_MAX).toBe(constant(deskScreensSource, 'DESK_PAGE_SHAPES_MAX'));
    expect(DESK_SCREEN_VIEWS_MAX).toBe(constant(deskScreensSource, 'DESK_SCREEN_VIEWS_MAX'));
    expect(DESK_ATTENTION_MAX).toBe(constant(deskScreensSource, 'DESK_ATTENTION_MAX'));
    expect(DESK_VIEW_ROWS_MAX).toBe(constant(deskScreensSource, 'DESK_VIEW_ROWS_MAX'));
    expect(DESK_VIEW_POINTS_MAX).toBe(constant(deskScreensSource, 'DESK_VIEW_POINTS_MAX'));
    expect(DESK_WIDGET_OPTS_MAX).toBe(constant(deskScreensSource, 'DESK_WIDGET_OPTS_MAX'));
    expect(DESK_GRID_MAX).toBe(constant(deskScreensSource, 'DESK_GRID_MAX'));
    expect(DESK_OUTPUTS_MAX).toBe(constant(deskSocketSource, 'DESK_OUTPUTS_MAX'));
    expect(String(DESK_SCREEN_ID_RE)).toBe(regex(deskScreensSource, 'DESK_SCREEN_ID_RE'));
    expect(String(DESK_WIDGET_REF_RE)).toBe(regex(deskScreensSource, 'DESK_WIDGET_REF_RE'));
    expect(String(DESK_SHAPE_RE)).toBe(regex(deskScreensSource, 'DESK_SHAPE_RE'));
    expect(deskSocketSource).toContain(`DeskOutputKey = z.string().regex(${String(DESK_OUTPUT_KEY_RE)});`);
    // The drawing's lists are the contract's.
    expect([...OWN_WIDGETS]).toEqual(constList(deskScreensSource, 'DESK_OWN_WIDGETS'));
    expect([...WIDGET_TYPES]).toEqual([...OWN_WIDGETS, 'server', 'figures', 'panel', 'widget']);
    expect(deskScreensSource).toContain(
      "export const DESK_WIDGET_TYPES = [...DESK_OWN_WIDGETS, 'server', 'figures', 'panel', 'widget'] as const;",
    );
    expect(deskScreensSource).toContain(`kind: z.literal('${VIEW_KINDS[0]}')`);
    // The moments the page keeps are the contract's, and the drawing has words for each.
    expect([...DESK_SPOTLIGHT_REASONS]).toEqual(constList(deskScreensSource, 'DESK_SPOTLIGHT_REASONS'));
    expect([...DESK_SPOTLIGHT_REASONS]).toEqual(Object.keys(SCREEN_WORDS.spotlight));
    for (const k of VIEW_KINDS) expect(deskScreensSource).toContain(`kind: z.literal('${k}')`);
  });

  it('are the Software page’s in the vendored desk-screens.ts', () => {
    expect([...DESK_FLOW_MAKERS]).toEqual(constList(deskScreensSource, 'DESK_FLOW_MAKERS'));
    expect([...DESK_FLOW_STATES]).toEqual(constList(deskScreensSource, 'DESK_FLOW_STATES'));
    expect([...DESK_FLOW_STOPS]).toEqual(constList(deskScreensSource, 'DESK_FLOW_STOPS'));
    expect([...DESK_FLOW_CHANGE_STATES]).toEqual(constList(deskScreensSource, 'DESK_FLOW_CHANGE_STATES'));
    expect([...DESK_FLOW_ELDERS]).toEqual(constList(deskScreensSource, 'DESK_FLOW_ELDERS'));
    expect([...DESK_FLOW_POSES]).toEqual(constList(deskScreensSource, 'DESK_FLOW_POSES'));
    expect([...DESK_FLOW_SOURCES]).toEqual(constList(deskScreensSource, 'DESK_FLOW_SOURCES'));
    expect([...DESK_FLOW_TO]).toEqual(constList(deskScreensSource, 'DESK_FLOW_TO'));
    expect(DESK_FLOW_THREADS_MAX).toBe(constant(deskScreensSource, 'DESK_FLOW_THREADS_MAX'));
    expect([...DESK_FLOW_DOINGS]).toEqual(constList(deskFlowDoingSource, 'DESK_FLOW_DOINGS'));
    expect(DESK_FLOW_TRAIL_S).toBe(constant(deskFlowDoingSource, 'DESK_FLOW_TRAIL_S'));
    expect(DESK_FLOW_TRAIL_MAX).toBe(constant(deskFlowDoingSource, 'DESK_FLOW_TRAIL_MAX'));
    expect(DESK_FLOW_MINUTES).toBe(constant(deskScreensSource, 'DESK_FLOW_MINUTES'));
    expect(DESK_FLOW_MACHINES_MAX).toBe(constant(deskScreensSource, 'DESK_FLOW_MACHINES_MAX'));
    expect(DESK_FLOW_MACHINE_POINTS).toBe(constant(deskScreensSource, 'DESK_FLOW_MACHINE_POINTS'));
    expect(DESK_FLOW_SUBSCRIPTIONS_MAX).toBe(constant(deskScreensSource, 'DESK_FLOW_SUBSCRIPTIONS_MAX'));
    expect([...DESK_FLOW_NEWS]).toEqual(constList(deskScreensSource, 'DESK_FLOW_NEWS'));
    expect(deskScreensSource).toContain(`id: z.string().regex(${String(DESK_FLOW_THREAD_ID_RE)})`);
  });

  it('are the vendored weather.ts', () => {
    expect(WEATHER_HOURS_MAX).toBe(constant(weatherSource, 'WEATHER_HOURS_MAX'));
    expect(WEATHER_DAYS_MAX).toBe(constant(weatherSource, 'WEATHER_DAYS_MAX'));
    expect(weatherSource).toContain(`WeatherSymbol = z.string().regex(${String(WEATHER_SYMBOL_RE)});`);
  });
});
