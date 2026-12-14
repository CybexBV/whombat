/** Home API 2.14: dashboards (`dashboards.ts`). */
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, DASHBOARD_ERRORS, DASHBOARD_HOME } from '../src/v2/examples.js';
import {
  askerRefusal,
  DASHBOARD_BAR_MAX,
  DASHBOARD_ICONS,
  DASHBOARD_ITEMS_MAX,
  DASHBOARD_LIGHTS_MAX,
  DASHBOARD_NOT_COPIED_MAX,
  DASHBOARD_PAGES_MAX,
  DASHBOARD_ROOMS_MAX,
  DASHBOARD_SCENES_MAX,
  DASHBOARD_SECTION_KINDS,
  DASHBOARD_SECTIONS_MAX,
  DASHBOARD_VALUES_MAX,
  DashboardInput,
  type DashboardPage,
  DashboardsBringInOutput,
  DashboardsList,
  DashboardView,
  dashboardRefs,
  deviceOfValue,
  errorForMinor,
  HOME_API,
  HOME_CALLS,
  HOME_DASHBOARDS_MAX,
  HOME_DASHBOARDS_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  homeJsonBytes,
  liveForMinor,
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

/** A dashboard at every whole-dashboard limit at once. */
function largestPages(): DashboardPage[] {
  const pages: DashboardPage[] = Array.from({ length: DASHBOARD_PAGES_MAX }, (_, i) => ({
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
      const { input } = CALL_EXAMPLES[name];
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

  it('resolves everything the example names, or lists it as missing', () => {
    const view = DashboardView.parse(CALL_EXAMPLES.dashboard.output);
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

  it('keeps a dashboard within its limits across pages', () => {
    const pages = largestPages();
    const refs = dashboardRefs(pages);
    expect(refs.values).toHaveLength(DASHBOARD_VALUES_MAX);
    expect(refs.rooms).toHaveLength(DASHBOARD_ROOMS_MAX);
    expect(refs.scenes).toHaveLength(DASHBOARD_SCENES_MAX);
    expect(refs.items).toBe(DASHBOARD_ITEMS_MAX);
    expect(pages.reduce((n, p) => n + p.sections.length, 0)).toBe(DASHBOARD_SECTIONS_MAX);
    const input = (p: DashboardPage[]) =>
      DashboardInput.safeParse({ name: 'Everything', shared: true, pages: p });
    expect(input(pages).success).toBe(true);
    const first = pages[0] as DashboardPage;
    const withSection = (section: DashboardPage['sections'][number]) => [
      { ...first, sections: [...first.sections, section] },
      ...pages.slice(1),
    ];
    expect(input(withSection({ kind: 'energy' })).success, 'a section too many').toBe(false);
    const fewer = pages.map((p) => ({ ...p, sections: p.sections.filter((s) => s.kind !== 'note') }));
    const fewerFirst = fewer[0] as DashboardPage;
    const plus = (section: DashboardPage['sections'][number]) =>
      input([{ ...fewerFirst, sections: [...fewerFirst.sections, section] }, ...fewer.slice(1)]).success;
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
      return input([{ ...lessFirst, sections: [...lessFirst.sections, section] }, ...less.slice(1)]).success;
    };
    expect(swap({ kind: 'lights', lights: [valueId(0)], all: false }), 'within every limit').toBe(true);
    expect(
      swap({ kind: 'lights', lights: [valueId(DASHBOARD_VALUES_MAX)], all: false }),
      'a value too many',
    ).toBe(false);
    expect(swap({ kind: 'scenes', scenes: [sceneId(DASHBOARD_SCENES_MAX)] }), 'a scene too many').toBe(false);
    expect(
      input(pages.map((p, i) => ({ ...p, bar: i <= DASHBOARD_BAR_MAX }))).success,
      'a page too many in the bar',
    ).toBe(false);
    expect(input([...pages, { ...first, key: 'one-more' }]).success, 'a page too many').toBe(false);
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
