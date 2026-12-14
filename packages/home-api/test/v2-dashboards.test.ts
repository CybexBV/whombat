/** Home API 2.14: dashboards (`dashboards.ts`). */
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, DASHBOARD_ERRORS, DASHBOARD_HOME, DASHBOARD_WHOLE_VIEW } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  DASHBOARD_BAR_MAX,
  DASHBOARD_ICONS,
  DASHBOARD_ITEMS_MAX,
  DASHBOARD_LIGHTS_MAX,
  DASHBOARD_NOT_COPIED_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX,
  DASHBOARD_PAGE_ROOMS_MAX,
  DASHBOARD_PAGE_SCENES_MAX,
  DASHBOARD_PAGE_SECTIONS_MAX,
  DASHBOARD_PAGE_VALUES_MAX,
  DASHBOARD_PAGES_MAX,
  DASHBOARD_PAGES_MAX_BYTES,
  DASHBOARD_ROOMS_MAX,
  DASHBOARD_SCENES_MAX,
  DASHBOARD_SECTION_KINDS,
  DASHBOARD_SECTIONS_MAX,
  DASHBOARD_VALUES_MAX,
  DASHBOARD_WHOLE_PAGES_MAX,
  DashboardInput,
  type DashboardPage,
  DashboardsBringInOutput,
  DashboardsList,
  DashboardView,
  dashboardFitsWhole,
  dashboardPageRefs,
  dashboardRefs,
  deviceOfValue,
  errorForMinor,
  HOME_API,
  HOME_CALLS,
  HOME_DASHBOARD_PAGES_MINOR,
  HOME_DASHBOARDS_MAX,
  HOME_DASHBOARDS_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  homeJsonBytes,
  liveForMinor,
  MoveAiProposals,
  readCall,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const CALLS = [
  'dashboards',
  'dashboard',
  'dashboards.save',
  'dashboards.delete',
  'dashboards.start.set',
  'ha.dashboards',
  'dashboards.bringIn',
] as const;

// Ids and names longer than most homes have, so the sizes below are what a large home's answer carries.
const pad = (i: number) => String(i).padStart(3, '0');
const roomId = (i: number) => `living-room-east-wing-${pad(i)}`;
const valueId = (i: number) => `living-room-ceiling-light-${pad(i)}.brightness`;
const sceneId = (i: number) =>
  `hs_${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'a'.repeat(14)}${'234567'[i % 6]}`;
const NAME = 'Living room ceiling light 000';
const AT = '2026-12-14T09:20:00+01:00';

/** A dashboard at every one of 2.14's whole-dashboard limits at once. */
function largestPages(): DashboardPage[] {
  const pages: DashboardPage[] = Array.from({ length: DASHBOARD_WHOLE_PAGES_MAX }, (_, i) => ({
    key: `living-room-east-wing-${pad(i)}`,
    title: `Living room east wing ${pad(i)}`,
    subtitle: 'Lights, blinds, scenes and the climate',
    icon: DASHBOARD_ICONS[i % DASHBOARD_ICONS.length] ?? 'home',
    accent: 'violet',
    room: i < DASHBOARD_ROOMS_MAX ? roomId(i) : null,
    bar: i < DASHBOARD_BAR_MAX,
    sections: [],
  }));
  const sections: DashboardPage['sections'] = [];
  // Every value, four lights to a section.
  for (let v = 0; v < DASHBOARD_VALUES_MAX; v += 4)
    sections.push({
      kind: 'lights',
      title: 'Ceiling lights',
      lights: [0, 1, 2, 3].map((n) => valueId(v + n)),
      all: true,
    });
  // Every scene, twelve to a section.
  for (let s = 0; s < DASHBOARD_SCENES_MAX; s += 12)
    sections.push({
      kind: 'scenes',
      title: 'Scenes',
      scenes: Array.from({ length: 12 }, (_, n) => sceneId(s + n)),
    });
  // The items left as room tiles that open the rooms' pages, each with a reading.
  let items = DASHBOARD_VALUES_MAX + DASHBOARD_SCENES_MAX;
  for (let r = 0; items + 2 <= DASHBOARD_ITEMS_MAX; r++, items += 2)
    sections.push({
      kind: 'rooms',
      title: 'Rooms',
      style: 'tiles',
      rooms: [
        {
          room: roomId(r % DASHBOARD_ROOMS_MAX),
          page: pages[r % DASHBOARD_ROOMS_MAX]?.key,
          temperature: valueId(r),
        },
      ],
    });
  // The sections left as notes of a few lines.
  while (sections.length < DASHBOARD_SECTIONS_MAX)
    sections.push({
      kind: 'note',
      title: 'Note',
      text: 'The blinds close by themselves when the afternoon sun comes round.',
    });
  for (const [n, section] of sections.entries()) pages[n % pages.length]?.sections.push(section);
  return pages;
}

describe('Home API 2.14: dashboards', () => {
  it('is 2.14, for everyone in their own session, with shared dashboards and Bring in the admins’', () => {
    expect(HOME_DASHBOARDS_MINOR).toBe(14);
    for (const name of CALLS) {
      expect(HOME_CALLS[name].since, name).toBe(HOME_DASHBOARDS_MINOR);
      // 2.14's `dashboard` has no page (2.15's below).
      const input =
        name === 'dashboard' ? { id: CALL_EXAMPLES.dashboard.input.id } : CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, 13, 14).ok, name).toBe(false);
      expect(readCall('home_box', name, input, 14, 13).ok, name).toBe(false);
      expect(readCall('home_box', name, input, 14, 14).ok, name).toBe(true);
      expect(askerRefusal(name, { who: 'screen', jobs: ['screens'] })?.code, name).toBe('not_allowed');
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code, name).toBe(
        'not_allowed',
      );
    }
    for (const name of ['dashboards', 'dashboard', 'dashboards.delete', 'dashboards.start.set'] as const)
      expect(askerRefusal(name, person('member')), name).toBeNull();
    for (const name of ['ha.dashboards', 'dashboards.bringIn'] as const) {
      expect(askerRefusal(name, person('member')), name).toEqual({ code: 'not_allowed', need: 'admin' });
      expect(askerRefusal(name, person('admin')), name).toBeNull();
    }
    const save = CALL_EXAMPLES['dashboards.save'].input;
    const personal = { ...save, dashboard: { ...save.dashboard, shared: false } };
    expect(askerRefusal('dashboards.save', person('member'), save)).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
    expect(askerRefusal('dashboards.save', person('admin'), save)).toBeNull();
    expect(askerRefusal('dashboards.save', person('member'), personal)).toBeNull();
    expect(askerRefusal('dashboards.save', person('member'))).toEqual({ code: 'not_allowed', need: 'admin' });
  });

  it('names a section of every kind and an icon of every meaning, each once', () => {
    expect(DASHBOARD_SECTION_KINDS).toHaveLength(15);
    expect(new Set(DASHBOARD_SECTION_KINDS).size).toBe(DASHBOARD_SECTION_KINDS.length);
    expect(DASHBOARD_ICONS).toHaveLength(56);
    expect(new Set(DASHBOARD_ICONS).size).toBe(DASHBOARD_ICONS.length);
  });

  it('resolves everything the whole example names, or lists it as missing', () => {
    const view = DashboardView.parse(DASHBOARD_WHOLE_VIEW);
    expect(view.page).toBeUndefined();
    const refs = dashboardRefs(view.dashboard.pages);
    const resolved = new Set(view.values.map((v) => v.value));
    const missing = new Set(view.missing.flatMap((m) => (m.kind === 'value' ? [m.value] : [])));
    for (const value of refs.values) expect(resolved.has(value) || missing.has(value), value).toBe(true);
    expect(view.rooms.map((r) => r.room).sort()).toEqual([...refs.rooms].sort());
    expect(view.scenes.map((s) => s.scene)).toEqual(refs.scenes);
    expect(refs.pages.every((key) => view.dashboard.pages.some((p) => p.key === key))).toBe(true);
    // A light's other half sits beside it, from the same device.
    expect(resolved.has('kitchen-cupboards.on')).toBe(true);
    expect(deviceOfValue('kitchen-cupboards.on')).toBe(deviceOfValue('kitchen-cupboards.level'));
    // Each room's count of lights on agrees with the lights listed for it.
    for (const room of view.rooms) {
      const lights = view.lights.filter((l) => l.room === room.room);
      expect(lights.filter((l) => l.on).length, room.room).toBe(room.lightsOn);
      expect(lights.length, room.room).toBe(room.lightsTotal);
    }
  });

  it('tells a dashboard within 2.14’s limits on a whole dashboard, which stays valid as it was', () => {
    const pages = largestPages();
    const refs = dashboardRefs(pages);
    expect(refs.values).toHaveLength(DASHBOARD_VALUES_MAX);
    expect(refs.rooms).toHaveLength(DASHBOARD_ROOMS_MAX);
    expect(refs.scenes).toHaveLength(DASHBOARD_SCENES_MAX);
    expect(refs.items).toBe(DASHBOARD_ITEMS_MAX);
    expect(pages.reduce((n, p) => n + p.sections.length, 0)).toBe(DASHBOARD_SECTIONS_MAX);
    expect(DashboardInput.safeParse({ name: 'Everything', shared: true, pages }).success).toBe(true);
    const fits = (p: DashboardPage[]) => dashboardFitsWhole(p);
    expect(fits(pages)).toBe(true);
    const first = pages[0] as DashboardPage;
    const withSection = (section: DashboardPage['sections'][number]) => [
      { ...first, sections: [...first.sections, section] },
      ...pages.slice(1),
    ];
    expect(fits(withSection({ kind: 'energy' })), 'a section too many').toBe(false);
    const fewer = pages.map((p) => ({ ...p, sections: p.sections.filter((s) => s.kind !== 'note') }));
    const fewerFirst = fewer[0] as DashboardPage;
    const plus = (section: DashboardPage['sections'][number]) =>
      fits([{ ...fewerFirst, sections: [...fewerFirst.sections, section] }, ...fewer.slice(1)]);
    expect(plus({ kind: 'note', text: 'One more note.' }), 'a note is no item').toBe(true);
    expect(plus({ kind: 'lights', lights: [valueId(0)], all: false }), 'an item too many').toBe(false);
    // In place of one room tile (two items), one item that is a value or a scene too many.
    const tile = fewer.findIndex((p) => p.sections.some((s) => s.kind === 'rooms'));
    const swap = (section: DashboardPage['sections'][number]) => {
      const less = fewer.map((p, i) => {
        if (i !== tile) return p;
        const at = p.sections.findIndex((s) => s.kind === 'rooms');
        return { ...p, sections: p.sections.filter((_, n) => n !== at) };
      });
      const lessFirst = less[0] as DashboardPage;
      return fits([{ ...lessFirst, sections: [...lessFirst.sections, section] }, ...less.slice(1)]);
    };
    expect(swap({ kind: 'lights', lights: [valueId(0)], all: false }), 'within every limit').toBe(true);
    expect(
      swap({ kind: 'lights', lights: [valueId(DASHBOARD_VALUES_MAX)], all: false }),
      'a value too many',
    ).toBe(false);
    expect(swap({ kind: 'scenes', scenes: [sceneId(DASHBOARD_SCENES_MAX)] }), 'a scene too many').toBe(false);
    expect(
      DashboardInput.safeParse({
        name: 'Everything',
        shared: true,
        pages: pages.map((p, i) => ({ ...p, bar: i <= DASHBOARD_BAR_MAX })),
      }).success,
      'a page too many in the bar',
    ).toBe(false);
    expect(fits([...pages, { ...first, key: 'one-more' }]), 'a page too many').toBe(false);
    expect(DASHBOARD_PAGES_MAX).toBeGreaterThan(DASHBOARD_WHOLE_PAGES_MAX);
  });

  it('answers the largest dashboard, the longest list and the biggest Bring in within one message', () => {
    const dashboard = {
      id: 'hb_homeaaaaaaaaaaaa',
      name: 'Everything in the house',
      shared: true,
      maker: 'hp_maraokaforaaaaaa',
      madeBy: 'bring_in',
      revision: 1_000,
      changed: AT,
      pages: largestPages(),
    } as const;
    const view = DashboardView.parse({
      dashboard,
      mine: true,
      values: Array.from({ length: DASHBOARD_VALUES_MAX }, (_, i) => ({
        value: valueId(i),
        deviceName: NAME,
        name: 'Brightness',
        deviceKind: 'light',
        room: roomId(i % DASHBOARD_ROOMS_MAX),
        reading: { kind: 'number', value: 75.5, unit: '%' },
        control: { word: 'brightness', range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } },
      })),
      rooms: Array.from({ length: DASHBOARD_ROOMS_MAX }, (_, i) => ({
        room: roomId(i),
        name: `Living room east wing ${pad(i)}`,
        floor: 'Ground floor east wing',
        lightsOn: 12,
        lightsTotal: 24,
      })),
      lights: Array.from({ length: DASHBOARD_LIGHTS_MAX }, (_, i) => ({
        value: valueId(i).replace('brightness', 'on'),
        name: NAME,
        room: roomId(i % DASHBOARD_ROOMS_MAX),
        on: true,
      })),
      scenes: Array.from({ length: DASHBOARD_SCENES_MAX }, (_, i) => ({
        scene: sceneId(i),
        name: `Evening with friends ${pad(i)}`,
        room: roomId(i % DASHBOARD_ROOMS_MAX),
      })),
      missing: [],
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: view })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);

    const list = DashboardsList.parse({
      dashboards: Array.from({ length: HOME_DASHBOARDS_MAX }, (_, i) => ({
        id: `hb_${'abcdefghijklmnop'[i]}${'a'.repeat(15)}`,
        name: `Everything in the house ${pad(i)}`,
        shared: true,
        maker: 'hp_maraokaforaaaaaa',
        mine: true,
        madeBy: 'person',
        pages: DASHBOARD_PAGES_MAX,
        changed: AT,
      })),
      start: null,
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: list })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);

    const brought = DashboardsBringInOutput.parse({
      dashboard,
      notCopied: Array.from({ length: DASHBOARD_NOT_COPIED_MAX }, (_, i) => ({
        what: `custom:living-room-east-wing-button-card-${pad(i)}`,
        why: 'custom_card',
      })),
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: brought })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });

  it('keeps dashboards from an asker below 2.14', () => {
    expect(liveForMinor({ kind: 'changed', what: ['dashboards'] }, 13)).toBeNull();
    expect(liveForMinor({ kind: 'changed', what: ['rooms', 'dashboards'] }, 13)).toEqual({
      kind: 'changed',
      what: ['rooms'],
    });
    expect(liveForMinor({ kind: 'changed', what: ['dashboards'] }, 14)).toEqual({
      kind: 'changed',
      what: ['dashboards'],
    });
    for (const error of Object.values(DASHBOARD_ERRORS)) {
      expect(errorForMinor(error, 14, HOME_API)).toEqual(error);
      expect(errorForMinor(error, 13, HOME_API)).toEqual({
        code: 'unsupported_version',
        homeBox: HOME_API,
        whoMustUpdate: 'whombat',
      });
    }
    expect(errorForMinor({ code: 'not_found', what: 'rule' }, 13, HOME_API)).toEqual({
      code: 'not_found',
      what: 'rule',
    });
  });

  it('saves a dashboard as the Home box keeps it', () => {
    const { pages } = DASHBOARD_HOME;
    expect(DashboardInput.parse({ name: 'Home', shared: true, pages })).toMatchObject({ name: 'Home' });
    expect(
      DashboardInput.safeParse({ name: 'Home', shared: true, pages, maker: DASHBOARD_HOME.maker }).success,
    ).toBe(false);
  });
});

/* Home API 2.15: a dashboard answered one page at a time (`dashboard-pages.ts`). */

const value = (id: string, room: string) => ({
  value: id,
  deviceName: NAME,
  name: 'Brightness',
  deviceKind: 'light',
  room,
  reading: { kind: 'number', value: 75.5, unit: '%' },
  control: { word: 'brightness', range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } },
});
const pageOf = (key: string, i: number, room: string | null): DashboardPage => ({
  key,
  title: `Living room east wing ${pad(i)}`,
  subtitle: 'Lights, blinds, scenes and the climate',
  icon: DASHBOARD_ICONS[i % DASHBOARD_ICONS.length] ?? 'home',
  accent: 'violet',
  room,
  bar: i < DASHBOARD_BAR_MAX,
  sections: [],
});
const lightsOf = (ids: string[]): DashboardPage['sections'][number] => ({
  kind: 'lights',
  title: 'Ceiling lights',
  lights: ids,
  all: true,
});

/**
 * The largest dashboard 2.15 keeps: 40 pages, the first at every limit of a page (its values in lights, its scenes,
 * and a tile for each room whose page it opens), the others filled with lights until the pages are at their size cap.
 */
function largestPagedPages(): DashboardPage[] {
  const pages = Array.from({ length: DASHBOARD_PAGES_MAX }, (_, i) =>
    pageOf(`living-room-east-wing-${pad(i)}`, i, i === 0 ? null : roomId(i - 1)),
  );
  const first = pages[0] as DashboardPage;
  for (let v = 0; v < DASHBOARD_PAGE_VALUES_MAX; v += 8)
    first.sections.push(lightsOf(Array.from({ length: 8 }, (_, n) => valueId(v + n))));
  for (let sc = 0; sc < DASHBOARD_PAGE_SCENES_MAX; sc += 12)
    first.sections.push({
      kind: 'scenes',
      title: 'Scenes',
      scenes: Array.from({ length: 12 }, (_, n) => sceneId(sc + n)),
    });
  first.sections.push({
    kind: 'rooms',
    title: 'Rooms',
    style: 'tiles',
    rooms: pages.slice(1, DASHBOARD_PAGE_ROOMS_MAX + 1).map((p) => ({ room: p.room as string, page: p.key })),
  });
  // The other pages' lights, four to a section, round the pages until one more wouldn't fit the size cap.
  for (let n = 0; ; n++) {
    const page = pages[1 + (n % (pages.length - 1))] as DashboardPage;
    page.sections.push(lightsOf([0, 1, 2, 3].map((k) => valueId(100 + n * 4 + k))));
    if (
      homeJsonBytes(pages) > DASHBOARD_PAGES_MAX_BYTES ||
      page.sections.length > DASHBOARD_PAGE_SECTIONS_MAX
    ) {
      page.sections.pop();
      break;
    }
  }
  return pages;
}

/** The first page's answer at every limit of a page's answer. */
function largestPageView(pages: DashboardPage[]) {
  return {
    dashboard: {
      id: 'hb_homeaaaaaaaaaaaa',
      name: 'Everything in the house',
      shared: true,
      maker: 'hp_maraokaforaaaaaa',
      madeBy: 'bring_in',
      revision: 1_000,
      changed: AT,
      pages,
    },
    mine: true,
    page: pages[0]?.key,
    values: Array.from({ length: DASHBOARD_PAGE_VALUES_MAX }, (_, i) => value(valueId(i), roomId(i % 24))),
    rooms: Array.from({ length: DASHBOARD_PAGE_ROOMS_MAX }, (_, i) => ({
      room: roomId(i),
      name: `Living room east wing ${pad(i)}`,
      floor: 'Ground floor east wing',
      lightsOn: 12,
      lightsTotal: 24,
    })),
    lights: Array.from({ length: DASHBOARD_PAGE_LIGHTS_MAX }, (_, i) => ({
      value: valueId(i).replace('brightness', 'on'),
      name: NAME,
      room: roomId(i % 24),
      on: true,
    })),
    scenes: Array.from({ length: DASHBOARD_PAGE_SCENES_MAX }, (_, i) => ({
      scene: sceneId(i),
      name: `Evening with friends ${pad(i)}`,
      room: roomId(i % 24),
    })),
    missing: [],
  };
}

/**
 * A whole house the way the move from Home Assistant makes it: 30 pages, about 200 values, a page per room that its
 * tile opens, with ids as long as a real home's.
 */
function wholeHousePages(): DashboardPage[] {
  const ROOMS = 20;
  const room = (r: number) => `upstairs-bedroom-${pad(r)}`;
  const v = (r: number, what: string) => `${room(r)}-${what}`;
  const pages: DashboardPage[] = [
    {
      key: 'home',
      title: 'Home',
      icon: 'home',
      accent: 'blue',
      room: null,
      bar: true,
      sections: [
        {
          kind: 'greeting',
          temperature: 'weather-station.temperature',
          wind: 'weather-station.wind',
          mode: true,
        },
        {
          kind: 'chips',
          chips: [
            { kind: 'lights_on', page: 'lights' },
            { kind: 'value', value: 'victron-gx.battery', label: 'Battery', page: 'energy' },
          ],
        },
        { kind: 'people', title: 'Who’s home' },
        {
          kind: 'rooms',
          title: 'Rooms',
          style: 'tiles',
          rooms: Array.from({ length: ROOMS }, (_, r) => ({
            room: room(r),
            page: room(r),
            temperature: `${v(r, 'climate')}.temperature`,
          })),
        },
      ],
    },
  ];
  for (let r = 0; r < ROOMS; r++)
    pages.push({
      key: room(r),
      title: `Upstairs bedroom ${pad(r)}`,
      icon: 'bed',
      accent: 'amber',
      room: room(r),
      bar: false,
      sections: [
        {
          kind: 'lights',
          title: 'Lights',
          lights: [0, 1, 2, 3, 4].map((n) => `${v(r, `light-${n}`)}.on`),
          all: true,
        },
        { kind: 'blinds', title: 'Blinds', blinds: [`${v(r, 'blind')}.closed`] },
        {
          kind: 'climate',
          title: 'Climate',
          temperature: `${v(r, 'climate')}.temperature`,
          setpoint: `${v(r, 'climate')}.set-to`,
          humidity: `${v(r, 'climate')}.humidity`,
        },
        { kind: 'scenes', title: 'Scenes', scenes: [sceneId(r)] },
      ],
    });
  for (let o = 0; o < 9; o++)
    pages.push({
      key: o === 0 ? 'lights' : o === 1 ? 'energy' : `outside-${o}`,
      title: o === 0 ? 'Lights' : o === 1 ? 'Energy' : `Outside ${o}`,
      icon: o === 0 ? 'light' : o === 1 ? 'bolt' : 'garden',
      accent: 'green',
      room: null,
      bar: o < 2,
      sections:
        o === 0
          ? [{ kind: 'all_lights' }]
          : [
              {
                kind: 'switches',
                title: 'Switches',
                items: Array.from({ length: 6 }, (_, n) => ({
                  value: `garden-socket-${o}-${n}.on`,
                  label: 'Socket',
                })),
              },
              {
                kind: 'readings',
                items: Array.from({ length: 4 }, (_, n) => ({
                  value: `garden-meter-${o}-${n}.power`,
                  chart: true,
                })),
              },
            ],
    });
  return pages;
}

describe('Home API 2.15: a dashboard one page at a time', () => {
  it('is 2.15, and takes a page only from an asker at 2.15', () => {
    expect(HOME_DASHBOARD_PAGES_MINOR).toBe(15);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_DASHBOARD_PAGES_MINOR);
    const { input } = CALL_EXAMPLES.dashboard;
    expect(input.page).toBe('kitchen');
    expect(readCall('home_box', 'dashboard', input, 15, 15)).toMatchObject({ ok: true });
    expect(readCall('home_box', 'dashboard', input, 14, 15)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['page'] },
    });
    expect(readCall('home_box', 'dashboard', { id: input.id }, 14, 15)).toMatchObject({ ok: true });
  });

  it('answers what one page names resolved, with the whole dashboard unresolved', () => {
    const view = DashboardView.parse(CALL_EXAMPLES.dashboard.output);
    expect(view.page).toBe('kitchen');
    expect(view.dashboard.pages.map((p) => p.key)).toEqual(DASHBOARD_HOME.pages.map((p) => p.key));
    const refs = dashboardPageRefs(view.dashboard.pages, view.page);
    const resolved = new Set(view.values.map((v) => v.value));
    for (const v of refs.values) expect(resolved.has(v), v).toBe(true);
    // The cupboards' dimmer brings its switch; nothing of another page comes along.
    expect(resolved.has('kitchen-cupboards.on')).toBe(true);
    expect(resolved.has('weather-station.temperature')).toBe(false);
    expect(view.rooms.map((r) => r.room)).toEqual(refs.rooms);
    expect(view.scenes.map((s) => s.scene)).toEqual(refs.scenes);
  });

  it('names a page’s own rooms and those of the pages it opens, and the first page for a key it doesn’t have', () => {
    const pages = DASHBOARD_HOME.pages as unknown as DashboardPage[];
    // The first page's tiles name three rooms; its chips open Lights and Energy, which are about no room.
    expect(dashboardPageRefs(pages, 'home').rooms.sort()).toEqual(['hall', 'kitchen', 'living-room']);
    expect(dashboardPageRefs(pages, undefined)).toEqual(dashboardPageRefs(pages, 'home'));
    expect(dashboardPageRefs(pages, 'garden')).toEqual(dashboardPageRefs(pages, 'home'));
    const rows: DashboardPage = {
      ...pageOf('rows', 0, null),
      sections: [{ kind: 'pages', pages: [{ page: 'kitchen' }, { page: 'energy' }] }],
    };
    expect(dashboardPageRefs([...pages, rows], 'rows').rooms).toEqual(['kitchen']);
  });

  it('keeps each page within its limits and the pages within their size, past 2.14’s whole limits', () => {
    const save = (p: DashboardPage[]) => DashboardInput.safeParse({ name: 'House', shared: true, pages: p });
    const pages = largestPagedPages();
    expect(dashboardFitsWhole(pages)).toBe(false);
    expect(pages).toHaveLength(DASHBOARD_PAGES_MAX);
    expect(homeJsonBytes(pages)).toBeLessThanOrEqual(DASHBOARD_PAGES_MAX_BYTES);
    expect(homeJsonBytes(pages)).toBeGreaterThan(DASHBOARD_PAGES_MAX_BYTES - 300);
    const first = dashboardPageRefs(pages, pages[0]?.key);
    expect(first.values).toHaveLength(DASHBOARD_PAGE_VALUES_MAX);
    expect(first.scenes).toHaveLength(DASHBOARD_PAGE_SCENES_MAX);
    expect(first.rooms).toHaveLength(DASHBOARD_PAGE_ROOMS_MAX);
    expect(save(pages).success).toBe(true);

    const withFirst = (section: DashboardPage['sections'][number]) => {
      const [head, ...rest] = pages as [DashboardPage, ...DashboardPage[]];
      return [{ ...head, sections: [...head.sections, section] }, ...rest];
    };
    // Smaller than the other sections, so the pages' size stays within its cap.
    const trimmed = pages.map((p, i) =>
      i === pages.length - 1 ? { ...p, sections: p.sections.slice(2) } : p,
    );
    const plus = (section: DashboardPage['sections'][number]) => {
      const [head, ...rest] = trimmed as [DashboardPage, ...DashboardPage[]];
      return save([{ ...head, sections: [...head.sections, section] }, ...rest]).success;
    };
    expect(plus({ kind: 'note', text: 'One more note.' }), 'within every limit').toBe(true);
    expect(plus(lightsOf([valueId(900)])), 'a value too many on a page').toBe(false);
    expect(plus({ kind: 'scenes', scenes: [sceneId(DASHBOARD_PAGE_SCENES_MAX)] }), 'a scene too many').toBe(
      false,
    );
    // A note of a few lines, past the few bytes the filled pages left.
    const long = 'The blinds close by themselves when the afternoon sun comes round. '.repeat(4).trim();
    expect(save(withFirst({ kind: 'note', text: long })).success, 'too many bytes').toBe(false);
    expect(save([...trimmed, pageOf('one-more', 9, null)]).success, 'a page too many').toBe(false);
  });

  it('answers the largest structure with the largest page within one message', () => {
    const pages = largestPagedPages();
    const view = DashboardView.parse(largestPageView(pages));
    const bytes = homeJsonBytes({ ok: true, api: HOME_API, output: view });
    expect(bytes).toBeLessThan(HOME_MESSAGE_MAX_BYTES - 1_500);

    const brought = DashboardsBringInOutput.parse({
      dashboard: view.dashboard,
      notCopied: Array.from({ length: DASHBOARD_NOT_COPIED_MAX }, (_, i) => ({
        what: `custom:living-room-east-wing-button-card-${pad(i)}`,
        why: 'custom_card',
      })),
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: brought })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });

  it('keeps a whole house in one dashboard', () => {
    const pages = wholeHousePages();
    const refs = dashboardRefs(pages);
    expect(pages).toHaveLength(30);
    expect(refs.values.length).toBeGreaterThanOrEqual(200);
    expect(dashboardFitsWhole(pages)).toBe(false);
    expect(DashboardInput.safeParse({ name: 'House', shared: true, pages }).success).toBe(true);
    for (const page of pages)
      expect(dashboardPageRefs(pages, page.key).values.length, page.key).toBeLessThanOrEqual(
        DASHBOARD_PAGE_VALUES_MAX,
      );
  });

  it('keeps 2.14 askers to whole dashboards within 2.14’s limits', () => {
    const big = wholeHousePages();
    const saveOf = (pages: readonly DashboardPage[]) => ({
      dashboard: { name: 'House', shared: true, pages },
    });
    expect(readCall('home_box', 'dashboards.save', saveOf(big), 14, 15)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['dashboard.pages'] },
    });
    expect(readCall('home_box', 'dashboards.save', saveOf(big), 15, 15)).toMatchObject({ ok: true });
    expect(readCall('home_box', 'dashboards.save', saveOf(largestPages()), 14, 15)).toMatchObject({
      ok: true,
    });

    const view = DashboardView.parse(CALL_EXAMPLES.dashboard.output);
    expect(answerForMinor('dashboard', view, 14)).not.toHaveProperty('page');
    expect(answerForMinor('dashboard', view, 15)).toHaveProperty('page', 'kitchen');

    const list = DashboardsList.parse(CALL_EXAMPLES.dashboards.output);
    const long = { ...list, dashboards: list.dashboards.map((d) => ({ ...d, pages: DASHBOARD_PAGES_MAX })) };
    expect(answerForMinor('dashboards', long, 14).dashboards.map((d) => d.pages)).toEqual([32, 32]);
    expect(answerForMinor('dashboards', long, 15).dashboards.map((d) => d.pages)).toEqual([40, 40]);

    const proposals = MoveAiProposals.parse(CALL_EXAMPLES['move.ai.proposals'].output);
    const shown = proposals.items.find((p) => p.kind === 'dashboard');
    expect(shown).toBeDefined();
    if (shown?.kind !== 'dashboard') return;
    const house = {
      ...shown,
      id: 'hm_bighouseaaaaaaaa',
      payload: { dashboard: { ...shown.payload.dashboard, pages: big } },
    };
    const both = { ...proposals, items: [shown, house] };
    expect(answerForMinor('move.ai.proposals', both, 14).items).toEqual([shown]);
    expect(answerForMinor('move.ai.proposals', both, 15).items).toEqual([shown, house]);
  });
});
