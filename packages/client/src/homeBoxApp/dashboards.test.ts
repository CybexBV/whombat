import {
  type DashboardPage,
  DashboardsBringInOutput,
  DashboardsList,
  DashboardView,
  HOME_DASHBOARDS_LIST_MAX,
  HOME_DASHBOARDS_MAX,
  HOME_PERSONAL_DASHBOARDS_MAX,
} from '@whombat/home-api/v2';
import {
  DASHBOARD_ALL_OFF_VIEW,
  DASHBOARD_CALL_EXAMPLES,
  DASHBOARD_KITCHEN_VIEW_2_15,
  DASHBOARD_WHOLE_VIEW,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { FAKE_DASHBOARD_IDS } from '../homeBox/fakeDashboards';
import {
  dashBar,
  dashBlocks,
  dashDate,
  dashFigure,
  dashFullText,
  dashGreeting,
  dashHead,
  dashLight,
  dashLightsMax,
  dashLightsOffNote,
  dashLightToggle,
  dashManageRows,
  dashPage,
  dashPagesMax,
  dashResolves,
  dashSections,
  dashSpark,
  homeDashboardPagesSpoken,
  homeDashboardsSpoken,
  homeDashboardWords,
} from './dashboards';
import { dashboardWithReadings } from './dashboardsCache';
import {
  createFakeHomeApp,
  FAKE_TWO_CHANNEL_DASHBOARD as twoChannels,
  FAKE_TWO_CHANNEL_DASHBOARD_2_15 as twoChannels215,
} from './fake';

const view = DashboardView.parse(DASHBOARD_WHOLE_VIEW);
const o = { locale: 'en', now: new Date('2026-12-14T09:20:00+01:00'), timeZone: 'Europe/Amsterdam' };

describe('a dashboard’s figures and date line', () => {
  it('draws numbers big with a small unit, and words whole', () => {
    expect(dashFigure({ kind: 'number', value: 21.84, unit: '°C' })).toMatchObject({
      figure: '21.8',
      unit: '°C',
    });
    expect(dashFigure({ kind: 'number', value: 3120, unit: 'W' })).toMatchObject({
      figure: '3.1',
      unit: 'kW',
    });
    expect(dashFigure({ kind: 'number', value: 640, unit: 'W' })).toMatchObject({ figure: '640', unit: 'W' });
    expect(dashFigure({ kind: 'number', value: 83.6, unit: '%' }, 'nl')).toMatchObject({ figure: '84' });
    expect(dashFigure({ kind: 'number', value: 21.5, unit: '°C' }, 'nl').figure).toBe('21,5');
    expect(dashFigure(null).unit).toBeNull();
  });

  it('starts the line under the title with the date by the home’s own clock, and greets no one', () => {
    expect(dashDate(o)).toBe('Monday 14 December');
    expect(dashDate({ ...o, locale: 'nl' })).toBe('maandag 14 december');
    // 00:30 in Amsterdam is already the next day.
    expect(dashDate({ ...o, now: new Date('2026-12-14T23:30:00Z') })).toBe('Tuesday 15 December');
    const home = dashPage(view, 'home');
    if (!home) throw new Error('no home page');
    const line = dashGreeting(dashSections({ view, page: home, homeLights: null, o }));
    expect(line?.parts[0]).toBe('Monday 14 December');
    expect(JSON.stringify(line)).not.toMatch(/good (morning|afternoon|evening)/i);
    expect(JSON.stringify(homeDashboardWords('en'))).not.toMatch(/good (morning|afternoon|evening)/i);
  });

  it('is offered from Home API 2.14, a page at a time from 2.15', () => {
    expect(homeDashboardsSpoken({ major: 2, minor: 14 })).toBe(true);
    expect(homeDashboardsSpoken({ major: 2, minor: 13 })).toBe(false);
    expect(homeDashboardsSpoken(null)).toBe(false);
    expect(homeDashboardPagesSpoken({ major: 2, minor: 15 })).toBe(true);
    expect(homeDashboardPagesSpoken({ major: 2, minor: 14 })).toBe(false);
    expect(dashPagesMax({ major: 2, minor: 14 })).toBeLessThan(dashPagesMax({ major: 2, minor: 15 }));
  });
});

describe('a dashboard’s pages', () => {
  it('pairs a light’s switch and dimmer, whichever the section names', () => {
    const cupboards = dashLight(view, 'kitchen-cupboards.level', o);
    expect(cupboards).toMatchObject({ key: 'kitchen-cupboards.on', on: false, dimmable: true });
    expect(cupboards?.switch?.control).toBe('on');
    expect(cupboards?.dim?.control).toBe('level');
    expect(dashLight(view, 'kitchen-ceiling.on', o)).toMatchObject({ on: true, dimmable: false });
  });

  it('skips what is missing and keeps the rest of the section', () => {
    const living = dashPage(view, 'living-room');
    if (!living) throw new Error('no living room page');
    const sections = dashSections({ view, page: living, homeLights: null, o });
    // The floor lamp went: its lights section is gone, the blinds stay.
    expect(sections.map((s) => s.kind)).toEqual(['blinds']);
    const kitchen = dashPage(view, 'kitchen');
    if (!kitchen) throw new Error('no kitchen page');
    const lights = dashSections({ view, page: kitchen, homeLights: null, o }).find(
      (s) => s.kind === 'lights',
    );
    expect(lights?.kind === 'lights' && lights.all?.on).toBe(1);
    expect(lights?.kind === 'lights' && lights.lights.map((l) => l.key)).toEqual([
      'kitchen-ceiling.on',
      'kitchen-dining-table.on',
      'kitchen-cupboards.on',
    ]);
  });

  it('heads a room’s page with its floor and lights, and goes back to the first page', () => {
    const kitchen = dashPage(view, 'kitchen');
    if (!kitchen) throw new Error('no kitchen page');
    const head = dashHead(view, kitchen, null, o);
    expect(head).toMatchObject({ title: 'Kitchen', first: false, back: 'Home' });
    // No icon, accent or subtitle of the page is drawn (HOM-287).
    expect(head).not.toHaveProperty('accent');
    expect(head).not.toHaveProperty('icon');
    expect(head.line[0]).toBe('Ground floor');
    expect(head.line[1]).toMatch(/^1 of \d+ lights on$/);
    expect(dashPage(view, null)?.key).toBe('home');
    expect(dashPage(view, 'nowhere')).toBeNull();
  });

  it('puts the bar’s pages in order, the current one marked and lights counted', () => {
    const bar = dashBar(view, 'energy', { on: 7, of: 52 });
    expect(bar.map((b) => b.key)).toEqual(['home', 'kitchen', 'living-room', 'energy']);
    expect(bar.find((b) => b.current)?.key).toBe('energy');
    expect(bar[0]).not.toHaveProperty('accent');
    // A tab stands under the dashboard's name; it isn't pushed with Back.
    const energy = dashPage(view, 'energy');
    if (!energy) throw new Error('no energy page');
    expect(dashHead(view, energy, null, o)).toMatchObject({ tab: true, first: false });
  });

  it('keeps a light and its room’s count current from live readings', () => {
    const next = dashboardWithReadings(view, [
      { value: 'kitchen-dining-table.on', reading: { kind: 'on', on: true } },
    ]);
    expect(next.lights.find((l) => l.value === 'kitchen-dining-table.on')?.on).toBe(true);
    expect(next.rooms.find((r) => r.room === 'kitchen')?.lightsOn).toBe(2);
    expect(dashboardWithReadings(view, [])).toBe(view);
  });

  it('leaves out of a lights section a value that is no light any more, from 2.14 and 2.15 answers', () => {
    // The kitchen ceiling's switch became a socket's power: still a writable switch, no longer a light.
    const asPower = (answer: unknown) => {
      const v = DashboardView.parse(answer);
      return DashboardView.parse({
        ...v,
        values: v.values.map((x) =>
          x.value.startsWith('kitchen-ceiling.') ? { ...x, deviceKind: 'power' } : x,
        ),
        lights: v.lights.filter((l) => !l.value.startsWith('kitchen-ceiling.')),
      });
    };
    for (const answer of [DASHBOARD_WHOLE_VIEW, DASHBOARD_KITCHEN_VIEW_2_15]) {
      const v = asPower(answer);
      expect(v.values.find((x) => x.value === 'kitchen-ceiling.on')?.control).not.toBeNull();
      expect(dashLight(v, 'kitchen-ceiling.on', o)).toBeNull();
      const kitchen = dashPage(v, 'kitchen');
      if (!kitchen) throw new Error('no kitchen page');
      const lights = dashSections({ view: v, page: kitchen, homeLights: null, o }).find(
        (x) => x.kind === 'lights',
      );
      if (lights?.kind !== 'lights') throw new Error('no lights section');
      expect(lights.lights.map((l) => l.key)).not.toContain('kitchen-ceiling.on');
      expect(lights.lights.length).toBeGreaterThan(0);
      // All lights switches only the lights.
      expect(lights.all?.all).toBe(lights.lights.length);
    }
    // A light it still is draws as before.
    expect(
      dashLight(DashboardView.parse(DASHBOARD_KITCHEN_VIEW_2_15), 'kitchen-ceiling.on', o),
    ).toMatchObject({
      key: 'kitchen-ceiling.on',
    });
  });

  it('keeps room tiles and All lights current on a 2.15 page that lists its lights only as lights', () => {
    // The home page from 2.15: room tiles and lights, but no light among its values.
    const home = DashboardView.parse({
      ...DASHBOARD_WHOLE_VIEW,
      page: 'home',
      values: DASHBOARD_WHOLE_VIEW.values.filter((v) => v.deviceKind !== 'light'),
      missing: [],
    });
    expect(home.values.some((v) => v.value === 'hall-ceiling.on')).toBe(false);
    const off = dashboardWithReadings(home, [
      { value: 'hall-ceiling.on', reading: { kind: 'on', on: false } },
    ]);
    expect(off.lights.find((l) => l.value === 'hall-ceiling.on')?.on).toBe(false);
    expect(off.rooms.find((r) => r.room === 'hall')?.lightsOn).toBe(0);
    // A light named by its switch goes on by its switch: the level alone may be what it remembers while off.
    const remembered = dashboardWithReadings(home, [
      { value: 'kitchen-cupboards.level', reading: { kind: 'number', value: 40, unit: '%' } },
    ]);
    expect(remembered.lights.find((l) => l.value === 'kitchen-cupboards.on')?.on).toBe(false);
    expect(remembered.rooms.find((r) => r.room === 'kitchen')?.lightsOn).toBe(1);
    const dim = dashboardWithReadings(home, [
      { value: 'kitchen-cupboards.level', reading: { kind: 'number', value: 40, unit: '%' } },
      { value: 'kitchen-cupboards.on', reading: { kind: 'on', on: true } },
    ]);
    expect(dim.lights.find((l) => l.value === 'kitchen-cupboards.on')?.on).toBe(true);
    expect(dim.rooms.find((r) => r.room === 'kitchen')?.lightsOn).toBe(2);
    // Another device's reading in the same batch doesn't hide the light's.
    const both = dashboardWithReadings(home, [
      { value: 'weather-station.wind', reading: { kind: 'number', value: 9, unit: 'm/s' } },
      { value: 'kitchen-ceiling.on', reading: { kind: 'on', on: false } },
    ]);
    expect(both.rooms.find((r) => r.room === 'kitchen')?.lightsOn).toBe(0);
    // Nothing about its lights or values: the same answer.
    expect(dashboardWithReadings(home, [{ value: 'garage-door.open', reading: null }])).toBe(home);
  });

  it('draws and controls each light of a device with two channels as its own', () => {
    const hall = dashPage(twoChannels, 'hall');
    if (!hall) throw new Error('no hall page');
    const sections = dashSections({ view: twoChannels, page: hall, homeLights: null, o });
    const lights = sections.find((s) => s.kind === 'lights');
    if (lights?.kind !== 'lights') throw new Error('no lights');
    // The section names the left light by its switch and the right one by its level: two lights, not one.
    expect(lights.lights.map((l) => [l.name, l.on, l.level])).toEqual([
      ['Hall left', true, 60],
      ['Hall right', false, 0],
    ]);
    expect(new Set(lights.lights.map((l) => l.key)).size).toBe(2);
    expect(lights.lights.map((l) => [l.switch?.control, l.dim?.control])).toEqual([
      ['on', 'level'],
      ['on-2', 'level-2'],
    ]);
    expect(lights.all).toMatchObject({ on: 1, all: 2 });
    // The right light named by its switch is the same light as by its level.
    expect(dashLight(twoChannels, 'hall-dimmer.on-2', o)?.key).toBe(lights.lights[1]?.key);
    // From a Home box at 2.15 the answer doesn't say which level is which switch's: each light by its own switch,
    // without a dimmer, and the right one, named by a level the answer ties to no switch, isn't drawn half.
    const before = dashSections({ view: twoChannels215, page: hall, homeLights: null, o }).find(
      (s) => s.kind === 'lights',
    );
    if (before?.kind !== 'lights') throw new Error('no lights');
    expect(before.lights.map((l) => [l.name, l.on, l.switch?.control, l.dim])).toEqual([
      ['Hall left', true, 'on', null],
    ]);
    expect(dashLight(twoChannels215, 'hall-dimmer.on-2', o)).toMatchObject({ name: 'Hall right', dim: null });
  });

  it('stops each blind of a device with its own channel’s Stop, and moves a blind that only moves', () => {
    const hall = dashPage(twoChannels, 'hall');
    if (!hall) throw new Error('no hall page');
    const blinds = dashSections({ view: twoChannels, page: hall, homeLights: null, o }).find(
      (s) => s.kind === 'blinds',
    );
    if (blinds?.kind !== 'blinds') throw new Error('no blinds');
    expect(blinds.blinds.map((b) => [b.target?.control, b.kind, b.stop?.control])).toEqual([
      ['position', 'closed', 'move'],
      ['position-2', 'closed', 'move-2'],
      ['move', 'move', 'move'],
    ]);
    // Two blinds of one device go by their own names.
    expect(new Set(blinds.blinds.map((b) => b.name)).size).toBe(3);
  });

  it('keeps each channel’s light current from its own readings, never from a battery', () => {
    // From 2.15 a page that shows the hall only as a room tile lists its lights, not their values.
    const tile = DashboardView.parse({
      ...twoChannels,
      values: twoChannels.values.filter((v) => v.deviceKind !== 'light'),
    });
    const right = (v: DashboardView) => v.lights.find((l) => l.value === 'hall-dimmer.on-2')?.on;
    const left = (v: DashboardView) => v.lights.find((l) => l.value === 'hall-dimmer.on')?.on;
    const hallOn = (v: DashboardView) => v.rooms.find((r) => r.room === 'hall')?.lightsOn;
    for (const view of [twoChannels, tile]) {
      const on = dashboardWithReadings(view, [
        { value: 'hall-dimmer.on-2', reading: { kind: 'on', on: true } },
      ]);
      expect([left(on), right(on), hallOn(on)]).toEqual([true, true, 2]);
      const off = dashboardWithReadings(view, [
        { value: 'hall-dimmer.on', reading: { kind: 'on', on: false } },
      ]);
      expect([left(off), right(off), hallOn(off)]).toEqual([false, false, 0]);
      // A battery's percentage on the lights' device turns neither on.
      const battery = dashboardWithReadings(view, [
        { value: 'hall-dimmer.battery', reading: { kind: 'number', value: 90, unit: '%' } },
      ]);
      expect([left(battery), right(battery), hallOn(battery)]).toEqual([true, false, 1]);
    }
    // Without their switches in the answer, levels alone move neither light: each is named by its switch.
    const dimmed = dashboardWithReadings(tile, [
      { value: 'hall-dimmer.level', reading: { kind: 'number', value: 0, unit: '%' } },
      { value: 'hall-dimmer.level-2', reading: { kind: 'number', value: 40, unit: '%' } },
    ]);
    expect([left(dimmed), right(dimmed), hallOn(dimmed)]).toEqual([true, false, 1]);
    // A light named by its level has no switch: its level says whether it is on.
    const lamp = DashboardView.parse({
      ...tile,
      lights: [...tile.lights, { value: 'hall-lamp.level', name: 'Hall lamp', room: 'hall', on: false }],
      rooms: tile.rooms.map((r) => ({ ...r, lightsTotal: 3 })),
    });
    const lampOn = (v: DashboardView) => v.lights.find((l) => l.value === 'hall-lamp.level')?.on;
    const up = dashboardWithReadings(lamp, [
      { value: 'hall-lamp.level', reading: { kind: 'number', value: 30, unit: '%' } },
    ]);
    expect([lampOn(up), hallOn(up)]).toEqual([true, 2]);
    const down = dashboardWithReadings(up, [
      { value: 'hall-lamp.level', reading: { kind: 'number', value: 0, unit: '%' } },
    ]);
    expect([lampOn(down), hallOn(down)]).toEqual([false, 1]);
  });

  it('switches a light that has only a level with 100 and 0, never with on or off', () => {
    const hallPage = dashPage(twoChannels, 'hall');
    if (!hallPage) throw new Error('no hall page');
    const lampLevel = {
      value: 'hall-lamp.level',
      deviceName: 'Hall lamp',
      name: 'Brightness',
      deviceKind: 'light',
      room: 'hall',
      reading: { kind: 'number', value: 0, unit: '%' },
      control: { word: 'level', range: { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } },
    } as const;
    const page = {
      ...hallPage,
      sections: hallPage.sections.map((s) =>
        s.kind === 'lights' ? { ...s, lights: [...s.lights, lampLevel.value] } : s,
      ),
    };
    // The Home box lists a light without a switch by its level.
    const lamp = DashboardView.parse({
      ...twoChannels,
      dashboard: { ...twoChannels.dashboard, pages: [page] },
      values: [...twoChannels.values, lampLevel],
      lights: [...twoChannels.lights, { value: lampLevel.value, name: 'Hall lamp', room: 'hall', on: false }],
    });
    const lights = dashSections({ view: lamp, page, homeLights: null, o }).find((s) => s.kind === 'lights');
    if (lights?.kind !== 'lights') throw new Error('no lights');
    const drawn = lights.lights.find((l) => l.name === 'Hall lamp');
    expect(drawn).toMatchObject({ switch: null, dim: { value: lampLevel.value }, dimmable: true });
    if (!drawn) throw new Error('no lamp');
    expect(dashLightToggle(drawn, true)).toEqual({ target: drawn.dim, value: 100 });
    expect(dashLightToggle(drawn, false)).toEqual({ target: drawn.dim, value: 0 });
    // All lights switches it by its level too, and the others by their switches.
    expect(lights.all?.lights.map((l) => dashLightToggle(l, true)?.value)).toEqual([true, true, 100]);
    // Listed as a light only (every light on), without its value in the answer: still by its level.
    const listedOnly = DashboardView.parse({
      ...lamp,
      values: twoChannels.values,
      lights: lamp.lights.map((l) => (l.value === lampLevel.value ? { ...l, on: true } : l)),
    });
    const alone = dashLight(listedOnly, lampLevel.value, o);
    expect(alone).toMatchObject({ switch: null, dim: { value: lampLevel.value } });
    expect(alone && dashLightToggle(alone, false)?.value).toBe(0);
  });

  it('draws a light off while its level remembers a brightness', () => {
    // From 2.16 the right light's row: its switch off, its level still at 40 %.
    const remembered = DashboardView.parse({
      ...twoChannels,
      lights: twoChannels.lights.map((l) =>
        l.value === 'hall-dimmer.on-2' && l.level ? { ...l, level: { ...l.level, percent: 40 } } : l,
      ),
    });
    expect(dashLight(remembered, 'hall-dimmer.level-2', o)).toMatchObject({ on: false, level: 0 });
    // Below 2.16 on a device of one light: its switch's row says it is off, even without the switch among the values.
    // Of the dimmer the answer keeps only its left level (remembering 40 %) and its left switch's row, which is off.
    const single = DashboardView.parse({
      ...twoChannels215,
      values: twoChannels215.values
        .filter((v) => !v.value.startsWith('hall-dimmer.') || v.value === 'hall-dimmer.level')
        .map((v) =>
          v.value === 'hall-dimmer.level'
            ? { ...v, reading: { kind: 'number' as const, value: 40, unit: '%' as const } }
            : v,
        ),
      lights: twoChannels215.lights
        .filter((l) => l.value === 'hall-dimmer.on')
        .map((l) => ({ ...l, on: false })),
    });
    expect(dashLight(single, 'hall-dimmer.level', o)).toMatchObject({ on: false, level: 0, dimmable: true });
  });

  it('draws today’s line up to now', () => {
    const spark = dashSpark([1, null, 3, 2, null, null], 6);
    expect(spark?.points.length).toBe(3);
    expect(spark?.now).toBeCloseTo(0.6);
    expect(dashSpark([null, 4], 2)).toBeNull();
  });
});

/**
 * A bridge with two lights whose value names don't say which level is whose: the porch light (`on`) only switches, and
 * the path light switches by `on-ep2` and dims by `brightness`, a name with no `-ep2`.
 */
describe('a dashboard in Home’s own look (HOM-287)', () => {
  const home = dashPage(view, 'home');
  if (!home) throw new Error('no home page');

  it('draws figures as Home’s tiles: a label, the figure and one quiet line', () => {
    const sections = dashSections({ view, page: home, homeLights: { on: 7, of: 52, rooms: 5 }, o });
    const band = sections.find((x) => x.kind === 'chips');
    if (band?.kind !== 'chips') throw new Error('no figures');
    expect(band.tiles.map((t) => t.label)).toEqual(['Lights on', 'Battery']);
    expect(band.tiles[0]).toMatchObject({ figure: '7', unit: null, sub: 'of 52 · 5 rooms', page: 'lights' });
    expect(band.tiles[1]?.unit).toBe('%');
    expect(band.tiles[1]?.sub).toBe('Victron');
    // Without the overview the lights tile counts the page's own and has no line.
    const bare = dashSections({ view, page: home, homeLights: null, o }).find((x) => x.kind === 'chips');
    expect(bare?.kind === 'chips' && bare.tiles[0]?.sub).toBeNull();
  });

  it('draws rooms as Home’s room cards: a heading with its count, the temperature and Rooms’ own facts', () => {
    const overview = {
      floors: [
        {
          id: 'ground-floor',
          name: 'Ground floor',
          rooms: [
            {
              id: 'kitchen',
              name: 'Kitchen',
              floor: 'ground-floor',
              outside: false,
              temperature: 21.8,
              devices: 9,
              facts: [
                { fact: 'lights' as const, on: 0, of: 3 },
                { fact: 'blinds' as const, closed: 0 },
                { fact: 'humidity' as const, percent: 49 },
                { fact: 'someone_here' as const, since: '2026-12-14T09:00:00+01:00' },
              ],
            },
            {
              id: 'hall',
              name: 'Hall',
              floor: 'ground-floor',
              outside: false,
              temperature: 19.6,
              devices: 3,
              facts: [],
            },
          ],
        },
      ],
    };
    const rooms = dashSections({ view, page: home, homeLights: null, overview, o }).find(
      (x) => x.kind === 'rooms',
    );
    if (rooms?.kind !== 'rooms') throw new Error('no rooms');
    expect(rooms.count).toBe('3 rooms');
    const [kitchen, living, hall] = rooms.rooms;
    expect(kitchen).toMatchObject({ name: 'Kitchen', page: 'kitchen' });
    expect(kitchen?.temperature).toMatch(/°C$/);
    // Its lights from the answer, kept current live, never the overview's; then the overview's other facts.
    expect(kitchen?.facts.map((f) => f.icon)).toEqual(['lights', 'blinds', 'humidity', 'someone']);
    expect(kitchen?.facts[0]).toMatchObject({ text: '1 of 3 on', tone: 'on' });
    // A room without lights has no lights fact; without its own temperature it takes the overview's.
    expect(living?.facts).toEqual([]);
    expect(hall?.temperature).toBe('19.6 °C');
    expect(hall?.facts[0]?.text).toBe('1 of 1 on');
    expect(JSON.stringify(rooms)).not.toMatch(/"icon":"(home|sofa|kitchen)"/);
  });

  it('uses room cards for links to rooms on the first page, preserving mixed lists and explicit readings', () => {
    const draw = (links: { page: string; status?: string }[]) =>
      dashSections({
        view,
        page: { ...home, sections: [{ kind: 'pages', pages: links }] },
        o,
        overview: { floors: [] },
        homeLights: null,
      })[0];
    const linked = draw([{ page: 'kitchen' }]);
    expect(linked).toMatchObject({ kind: 'rooms', rooms: [{ room: 'kitchen', page: 'kitchen' }] });
    expect(draw([{ page: 'kitchen' }, { page: 'lights' }])?.kind).toBe('pages');
    expect(draw([{ page: 'kitchen', status: 'unresolved' }])?.kind).toBe('pages');
  });

  it('flows cards that follow each other in two columns, and draws the date line under the title', () => {
    const kitchen = dashPage(view, 'kitchen');
    if (!kitchen) throw new Error('no kitchen page');
    const blocks = dashBlocks(dashSections({ view, page: kitchen, homeLights: null, o }));
    // Lights, then scenes across the width, then climate: no two cards follow each other here.
    expect(blocks.map((b) => (b.kind === 'one' ? b.section.kind : 'cards'))).toEqual([
      'lights',
      'scenes',
      'climate',
    ]);
    const homeBlocks = dashBlocks(dashSections({ view, page: home, homeLights: null, o }));
    // The date line isn't a block; a card alone spans the width.
    expect(homeBlocks.some((b) => b.kind === 'one' && b.section.kind === 'greeting')).toBe(false);
    expect(homeBlocks.find((b) => b.kind === 'one' && b.section.kind === 'people')).toBeDefined();
    const cards = dashBlocks([
      { key: '0-note', title: null, kind: 'note', text: 'a' },
      { key: '1-note', title: null, kind: 'note', text: 'b' },
      { key: '2-scenes', title: null, kind: 'scenes', scenes: [] },
      { key: '3-note', title: null, kind: 'note', text: 'c' },
    ]);
    expect(cards.map((b) => b.kind)).toEqual(['cards', 'one', 'one']);
  });

  it('never draws a placeholder light an earlier copy from Home Assistant left', () => {
    const moved = 'move-0123456789abcdef01234567.on';
    const v = DashboardView.parse({
      ...DASHBOARD_WHOLE_VIEW,
      dashboard: {
        ...DASHBOARD_WHOLE_VIEW.dashboard,
        pages: DASHBOARD_WHOLE_VIEW.dashboard.pages.map((p) =>
          p.key === 'kitchen'
            ? {
                ...p,
                sections: p.sections.map((x) =>
                  x.kind === 'lights' ? { ...x, lights: [moved, ...x.lights] } : x,
                ),
              }
            : p,
        ),
      },
      lights: [{ value: moved, name: 'Porch', room: 'kitchen', on: true }, ...DASHBOARD_WHOLE_VIEW.lights],
    });
    expect(dashLight(v, moved, o)).toBeNull();
    const kitchen = dashPage(v, 'kitchen');
    if (!kitchen) throw new Error('no kitchen page');
    const lights = dashSections({ view: v, page: kitchen, homeLights: null, o }).find(
      (x) => x.kind === 'lights',
    );
    expect(lights?.kind === 'lights' && lights.lights.map((l) => l.key)).not.toContain(moved);
    // Nor counts it in the Lights on tile when the overview's count isn't there.
    const home = dashPage(v, 'home');
    if (!home) throw new Error('no home page');
    const band = dashSections({ view: v, page: home, homeLights: null, o }).find((x) => x.kind === 'chips');
    const on = DASHBOARD_WHOLE_VIEW.lights.filter((l) => l.on).length;
    expect(band?.kind === 'chips' && band.tiles[0]?.figure).toBe(String(on));
  });
});

describe('a light of a bridge whose names don’t pair its switch and level', () => {
  const percent = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
  const value = (id: string, name: string, reading: unknown, control: unknown) => ({
    value: `porch-bridge.${id}`,
    deviceName: 'Porch bridge',
    name,
    deviceKind: 'light',
    room: 'garden',
    reading,
    control,
  });
  const porchOn = value('on', 'Porch', { kind: 'on', on: true }, { word: 'on', range: { kind: 'on' } });
  const pathOn = value('on-ep2', 'Path', { kind: 'on', on: true }, { word: 'on-ep2', range: { kind: 'on' } });
  const pathLevel = value(
    'brightness',
    'Path brightness',
    { kind: 'number', value: 30, unit: '%' },
    { word: 'brightness', range: percent },
  );
  const porchRow = { value: 'porch-bridge.on', name: 'Porch light', room: 'garden', on: true };
  const pathRow = { value: 'porch-bridge.on-ep2', name: 'Path light', room: 'garden', on: true };
  const pageNaming = (lights: string[], readings: string[] = []): DashboardPage => ({
    key: 'garden',
    title: 'Garden',
    icon: 'tree',
    accent: 'green',
    room: 'garden',
    bar: true,
    sections: [
      { kind: 'lights', title: 'Lights', lights, all: true },
      ...(readings.length > 0
        ? [{ kind: 'readings' as const, items: readings.map((v) => ({ value: v, chart: false })) }]
        : []),
    ],
  });
  /** The page's answer as a Home box at `minor` gives it: rows naming each half from 2.16, two values each before. */
  const answer = (
    minor: 14 | 15 | 16,
    lights = ['porch-bridge.on', 'porch-bridge.brightness'],
    over: Partial<DashboardView> = {},
  ): DashboardView =>
    DashboardView.parse({
      dashboard: { ...view.dashboard, pages: [pageNaming(lights)] },
      mine: true,
      ...(minor >= 15 ? { page: 'garden' } : {}),
      values: minor >= 16 ? [] : [porchOn, pathOn, pathLevel],
      rooms: [{ room: 'garden', name: 'Garden', floor: null, lightsOn: 2, lightsTotal: 2 }],
      lights:
        minor >= 16
          ? [
              { ...porchRow, control: true, level: null },
              { ...pathRow, control: true, level: { value: pathLevel.value, percent: 30, control: true } },
            ]
          : [porchRow, pathRow],
      scenes: [],
      ...(minor >= 16 ? { floors: [] } : {}),
      missing: [],
      ...over,
    });
  const lightsOf = (v: DashboardView) => {
    const page = dashPage(v, 'garden');
    if (!page) throw new Error('no garden page');
    const section = dashSections({ view: v, page, homeLights: null, o }).find((x) => x.kind === 'lights');
    return section?.kind === 'lights' ? section : null;
  };

  it('controls the path light by its own switch and level from 2.16, whichever the section names it by', () => {
    const v = answer(16);
    const path = dashLight(v, 'porch-bridge.brightness', o);
    expect(path).toMatchObject({ name: 'Path light', on: true, level: 30, dimmable: true });
    expect([path?.switch?.value, path?.dim?.value]).toEqual([
      'porch-bridge.on-ep2',
      'porch-bridge.brightness',
    ]);
    expect(dashLight(v, 'porch-bridge.on-ep2', o)?.key).toBe(path?.key);
    const porch = dashLight(v, 'porch-bridge.on', o);
    expect(porch).toMatchObject({ name: 'Porch light', dimmable: false, dim: null, level: null });
    expect(porch?.switch?.value).toBe('porch-bridge.on');
    const section = lightsOf(v);
    expect(section?.lights.map((l) => l.name)).toEqual(['Porch light', 'Path light']);
    // All lights dims only the path light, by its own level.
    expect(section?.all?.lights.flatMap((l) => (l.dim ? [l.dim.value] : []))).toEqual([
      'porch-bridge.brightness',
    ]);
  });

  it('never pairs the porch light with the path light’s level below 2.16, whole (2.14) or a page at a time', () => {
    for (const minor of [14, 15] as const) {
      const v = answer(minor);
      const porch = dashLight(v, 'porch-bridge.on', o);
      expect(porch).toMatchObject({ name: 'Porch light', dimmable: false, dim: null });
      expect(porch?.switch?.value).toBe('porch-bridge.on');
      // Its level is named, but the answer ties it to no switch: left out, never drawn as the porch light.
      expect(dashLight(v, 'porch-bridge.brightness', o)).toBeNull();
      // By its switch the path light is its own.
      expect(dashLight(v, 'porch-bridge.on-ep2', o)).toMatchObject({ name: 'Path light', dim: null });
      const section = lightsOf(v);
      expect(section?.lights.map((l) => l.name)).toEqual(['Porch light']);
      expect(section?.all?.lights.flatMap((l) => (l.dim ? [l.dim.value] : []))).toEqual([]);
    }
  });

  it('never takes a level the page names for itself as a light’s, below 2.16', () => {
    // Only the porch light is a light here; the path light's level is a reading of the page. The device looks like one
    // light, but the answer carries that level for the reading.
    const page = pageNaming(['porch-bridge.on'], ['porch-bridge.brightness']);
    const v = DashboardView.parse({
      ...answer(15),
      dashboard: { ...view.dashboard, pages: [page] },
      values: [porchOn, pathLevel],
      lights: [porchRow],
    });
    expect(dashLight(v, 'porch-bridge.on', o)).toMatchObject({ dimmable: false, dim: null });
  });

  it('skips a light the answer lists as gone, at every minor', () => {
    for (const minor of [14, 15, 16] as const) {
      // A value with the porch light's channel that Home no longer has.
      const v = answer(minor, ['porch-bridge.dimmer', 'porch-bridge.on-ep2'], {
        missing: [{ kind: 'value', value: 'porch-bridge.dimmer' }],
      });
      expect(dashLight(v, 'porch-bridge.dimmer', o)).toBeNull();
      expect(lightsOf(v)?.lights.map((l) => l.name)).toEqual(['Path light']);
    }
  });

  it('keeps each light current from its own switch and level only', () => {
    // From 2.16: the path light's level moves its row's level, not the porch light; its switch moves only itself.
    const v16 = answer(16);
    const row = (v: DashboardView, id: string) => v.lights.find((l) => l.value === id);
    const dimmed = dashboardWithReadings(v16, [
      { value: 'porch-bridge.brightness', reading: { kind: 'number', value: 70, unit: '%' } },
    ]);
    expect(row(dimmed, 'porch-bridge.on-ep2')?.level?.percent).toBe(70);
    expect(row(dimmed, 'porch-bridge.on')).toBe(row(v16, 'porch-bridge.on'));
    expect(dashLight(dimmed, 'porch-bridge.brightness', o)?.level).toBe(70);
    const pathOff = dashboardWithReadings(v16, [
      { value: 'porch-bridge.on-ep2', reading: { kind: 'on', on: false } },
    ]);
    expect([row(pathOff, 'porch-bridge.on')?.on, row(pathOff, 'porch-bridge.on-ep2')?.on]).toEqual([
      true,
      false,
    ]);
    expect(pathOff.rooms[0]?.lightsOn).toBe(1);
    // A light with only a level, beside the porch light's switch of the same name: the switch never moves it.
    for (const minor of [15, 16] as const) {
      const lamp =
        minor >= 16
          ? {
              value: pathLevel.value,
              name: 'Path lamp',
              room: 'garden',
              on: true,
              control: true,
              level: { value: pathLevel.value, percent: 30, control: true },
            }
          : { value: pathLevel.value, name: 'Path lamp', room: 'garden', on: true };
      const v = DashboardView.parse({ ...answer(minor), lights: [porchRow, lamp] });
      const porchOff = dashboardWithReadings(v, [
        { value: 'porch-bridge.on', reading: { kind: 'on', on: false } },
      ]);
      expect([row(porchOff, 'porch-bridge.on')?.on, row(porchOff, pathLevel.value)?.on]).toEqual([
        false,
        true,
      ]);
      const lampOff = dashboardWithReadings(v, [
        { value: pathLevel.value, reading: { kind: 'number', value: 0, unit: '%' } },
      ]);
      expect([row(lampOff, 'porch-bridge.on')?.on, row(lampOff, pathLevel.value)?.on]).toEqual([true, false]);
    }
  });

  it('draws two lights of one device as two, though their ids share a channel', () => {
    // The porch light only switches; the path lamp has only a level, named `brightness`.
    const lamp = {
      value: pathLevel.value,
      name: 'Path lamp',
      room: 'garden',
      on: true,
      control: true,
      level: { value: pathLevel.value, percent: 30, control: true },
    };
    const v = DashboardView.parse({
      ...answer(16),
      lights: [{ ...porchRow, control: true, level: null }, lamp],
    });
    const section = lightsOf(v);
    expect(section?.lights.map((l) => [l.name, l.switch?.value ?? null, l.dim?.value ?? null])).toEqual([
      ['Porch light', 'porch-bridge.on', null],
      ['Path lamp', null, 'porch-bridge.brightness'],
    ]);
  });
});

describe('All off and the lights a page carries (Home API 2.16)', () => {
  const allOff = DashboardView.parse(DASHBOARD_ALL_OFF_VIEW);
  const evening = dashPage(allOff, 'evening');
  if (!evening) throw new Error('no evening page');
  const chipsOf = (v: DashboardView, homeLights: { on: number; of: number } | null) => {
    const page = dashPage(v, 'evening');
    if (!page) throw new Error('no evening page');
    const chips = dashSections({ view: v, page, homeLights, o }).find((s) => s.kind === 'chips');
    return chips?.kind === 'chips' ? chips.offs : [];
  };

  it('shows All off for the whole home, a floor and a room, each with what is on there', () => {
    const chips = chipsOf(allOff, { on: 5, of: 52 });
    expect(chips.map((c) => c.off?.where)).toEqual([
      { home: true },
      { floor: 'ground-floor' },
      { room: 'kitchen' },
    ]);
    expect(chips.map((c) => c.off?.on)).toEqual([5, 2, allOff.rooms[0]?.lightsOn]);
    expect(chips.map((c) => c.label)).toEqual(['All off', 'All off · Ground floor', 'All off · Kitchen']);
    // Each place has its own press, so one place's button is busy while its lights go off.
    expect(new Set(chips.map((c) => c.off?.press)).size).toBe(3);
    // It asks first, with how many.
    expect(chips[0]?.off?.ask.title).toContain('5');
    expect(chips[1]?.off?.ask.text).toContain('Ground floor');
  });

  it('asks without a number while the whole home’s count isn’t known, never with the page’s own', () => {
    // The page lists some of the home's lights, one of them on; `lights.off` switches the whole home.
    const chips = chipsOf(allOff, null);
    const home = chips.find((c) => c.off && 'home' in c.off.where);
    expect(allOff.lights.some((l) => l.on)).toBe(true);
    expect(home?.off?.on).toBeNull();
    expect(home?.off?.ask.title).toBe(homeDashboardWords('en').lightsOff.titleAny);
    expect(home?.off?.ask.title).not.toMatch(/\d/);
    expect(home?.spoken).not.toMatch(/\d/);
    expect(homeDashboardWords('nl').lightsOff.titleAny).not.toBe(homeDashboardWords('en').lightsOff.titleAny);
    // A floor's and a room's counts are the whole place's, from the answer: they keep their number.
    expect(chips.filter((c) => c.off && !('home' in c.off.where)).map((c) => c.off?.on)).toEqual([
      2,
      allOff.rooms[0]?.lightsOn,
    ]);
    // With none of the page's lights on and no count for the home, nothing says one is on: no All off for it.
    const dark = { ...allOff, lights: allOff.lights.map((l) => ({ ...l, on: false })) };
    expect(chipsOf(dark, null).some((c) => c.off && 'home' in c.off.where)).toBe(false);
  });

  it('hides All off while nothing is on in its place, or its place is gone', () => {
    const dark = {
      ...allOff,
      rooms: allOff.rooms.map((r) => ({ ...r, lightsOn: 0 })),
      floors: allOff.floors?.map((f) => ({ ...f, lightsOn: 0 })),
    };
    expect(chipsOf(dark, { on: 0, of: 52 })).toEqual([]);
    const gone = { ...allOff, rooms: [], floors: [] };
    expect(chipsOf(gone, { on: 3, of: 52 }).map((c) => c.off?.where)).toEqual([{ home: true }]);
  });

  it('says which lights didn’t switch off, the first three by name', () => {
    const failed = ['Hall ceiling', 'Cupboards', 'Porch', 'Garden'].map((name, i) => ({
      device: `light-${i}`,
      name,
      why: 'unreachable' as const,
    }));
    expect(dashLightsOffNote({ failed: [] }, o)).toBeNull();
    expect(dashLightsOffNote({ failed: failed.slice(0, 1) }, o)).toContain('Hall ceiling');
    const four = dashLightsOffNote({ failed }, o);
    expect(four).toContain('4');
    expect(four).toContain('Porch');
    expect(four).not.toContain('Garden');
  });

  it('draws a named light from its own row, with its level, and keeps it current', () => {
    const cupboards = dashLight(allOff, 'kitchen-cupboards.level', o);
    expect(cupboards).toMatchObject({ on: false, dimmable: true, level: 0 });
    expect(cupboards?.dim?.value).toBe('kitchen-cupboards.level');
    expect(cupboards?.switch?.value).toBe('kitchen-cupboards.on');
    const lit = dashboardWithReadings(allOff, [
      { value: 'kitchen-cupboards.level', reading: { kind: 'number', value: 40, unit: '%' } },
      { value: 'kitchen-cupboards.on', reading: { kind: 'on', on: true } },
    ]);
    expect(dashLight(lit, 'kitchen-cupboards.level', o)).toMatchObject({ on: true, level: 40 });
    // The ground floor's count moves with its light.
    expect(lit.floors?.[0]?.lightsOn).toBe(3);
    // A 2.15 answer still draws the light from its values.
    const before = DashboardView.parse(DASHBOARD_KITCHEN_VIEW_2_15);
    expect(dashLight(before, 'kitchen-cupboards.level', o)).toMatchObject({ dimmable: true });
  });

  it('lets a page name 96 lights from 2.16, 48 before, and says which dashboards are full', () => {
    expect(dashLightsMax({ major: 2, minor: 16 })).toBe(96);
    expect(dashLightsMax({ major: 2, minor: 15 })).toBe(48);
    expect(dashFullText(true, { major: 2, minor: 16 }, o)).toContain('16');
    expect(dashFullText(false, { major: 2, minor: 16 }, o)).toContain('8');
    expect(dashFullText(false, { major: 2, minor: 16 }, o)).not.toBe(
      dashFullText(true, { major: 2, minor: 16 }, o),
    );
    expect(dashFullText(false, { major: 2, minor: 15 }, o)).toContain('16');
  });
});

describe('managing dashboards', () => {
  it('lists who made each and who may change it', () => {
    const list = DashboardsList.parse(DASHBOARD_CALL_EXAMPLES.dashboards.output);
    const people = new Map([['hp_maraokaforaaaaaa', 'Mara Okafor']]);
    const rows = dashManageRows(list, people, 'member', o);
    expect(rows[0]).toMatchObject({ start: true, mayChange: false });
    expect(rows[0]?.meta).toContain('Mara Okafor');
    expect(dashManageRows(list, people, 'admin', o)[0]?.mayChange).toBe(true);
  });

  it('keeps to the contract: start, save with revisions, delete and Bring in', async () => {
    const owner = createFakeHomeApp({ as: 'owner' });
    const list = DashboardsList.parse(await owner.session.call('dashboards', {}));
    expect(list.start).toBeNull();
    const family = DashboardView.parse(
      await owner.session.call('dashboard', { id: FAKE_DASHBOARD_IDS.family }),
    );
    expect(family.missing).toEqual([]);
    expect(family.rooms.length).toBeGreaterThan(0);
    // From 2.15 the answer resolves one page, the first without a key; the structure is whole.
    expect(family.page).toBe('home');
    expect(dashResolves(family, 'energy')).toBe(false);
    const kitchen = DashboardView.parse(
      await owner.session.call('dashboard', { id: FAKE_DASHBOARD_IDS.family, page: 'kitchen' }),
    );
    expect(kitchen.page).toBe('kitchen');
    expect(kitchen.dashboard.pages).toEqual(family.dashboard.pages);
    expect(kitchen.scenes.length).toBeGreaterThan(0);
    expect(kitchen.values.every((v) => !v.value.startsWith('victron-gx.'))).toBe(true);
    // A Home box at 2.14 answers every page at once and doesn't know `page`.
    const before = createFakeHomeApp({ as: 'owner', wholeDashboards: true });
    const whole = DashboardView.parse(
      await before.session.call('dashboard', { id: FAKE_DASHBOARD_IDS.family }),
    );
    expect(whole.page).toBeUndefined();
    expect(whole.values.length).toBeGreaterThan(kitchen.values.length);
    await expect(
      before.session.call('dashboard', { id: FAKE_DASHBOARD_IDS.family, page: 'kitchen' }),
    ).rejects.toMatchObject({ error: { code: 'invalid_input', paths: ['page'] } });

    await owner.session.call('dashboards.start.set', { id: FAKE_DASHBOARD_IDS.family });
    expect(DashboardsList.parse(await owner.session.call('dashboards', {})).start).toBe(
      FAKE_DASHBOARD_IDS.family,
    );

    const { revision, id, name, shared, pages } = family.dashboard;
    const saved = await owner.session.call('dashboards.save', {
      dashboard: { id, name: 'Our home', shared, pages },
      revision,
    });
    expect(saved).toMatchObject({ name: 'Our home', revision: revision + 1 });
    await expect(
      owner.session.call('dashboards.save', { dashboard: { id, name, shared, pages }, revision }),
    ).rejects.toMatchObject({ error: { code: 'conflict', revision: revision + 1 } });

    // A member sees the shared ones and changes none of them.
    const member = createFakeHomeApp({ as: 'member' });
    await expect(
      member.session.call('dashboards.delete', { id: FAKE_DASHBOARD_IDS.family }),
    ).rejects.toMatchObject({ error: { code: 'not_allowed' } });
    const theirs = DashboardsList.parse(await member.session.call('dashboards', {}));
    expect(theirs.dashboards.every((d) => d.shared)).toBe(true);

    const brought = DashboardsBringInOutput.parse(
      await owner.session.call('dashboards.bringIn', { dashboard: 'dashboard-wall', shared: true }),
    );
    expect(brought.dashboard.madeBy).toBe('bring_in');
    expect(brought.notCopied.some((n) => n.why === 'custom_card')).toBe(true);

    await owner.session.call('dashboards.delete', { id: FAKE_DASHBOARD_IDS.family });
    expect(DashboardsList.parse(await owner.session.call('dashboards', {})).start).toBeNull();
  });

  it('keeps to 2.16: 16 shared and 8 of one’s own, each full apart, and 16 in all for an app at 2.15', async () => {
    const owner = createFakeHomeApp({ as: 'owner', dashboards: 'many' });
    const list = DashboardsList.parse(await owner.session.call('dashboards', {}));
    expect(list.dashboards).toHaveLength(HOME_DASHBOARDS_LIST_MAX);
    expect(list.dashboards.filter((d) => d.shared)).toHaveLength(HOME_DASHBOARDS_MAX);
    expect(list.dashboards.filter((d) => !d.shared)).toHaveLength(HOME_PERSONAL_DASHBOARDS_MAX);
    const page: DashboardPage = {
      key: 'home',
      title: 'Home',
      icon: 'home',
      accent: 'blue',
      room: null,
      bar: true,
      sections: [{ kind: 'greeting', mode: true }],
    };
    for (const shared of [true, false])
      await expect(
        owner.session.call('dashboards.save', { dashboard: { name: 'One more', shared, pages: [page] } }),
      ).rejects.toMatchObject({ error: { code: 'full' } });
    // Its page of every light: all 96, each a row with what switches it.
    const every = DashboardView.parse(
      await owner.session.call('dashboard', { id: FAKE_DASHBOARD_IDS.everyLight }),
    );
    expect(every.lights).toHaveLength(96);
    expect(every.lights.every((l) => l.control !== undefined)).toBe(true);

    const before = createFakeHomeApp({ as: 'owner', dashboards: 'many', minor: 15 });
    const older = DashboardsList.parse(await before.session.call('dashboards', {}));
    expect(older.dashboards.length).toBeLessThanOrEqual(HOME_DASHBOARDS_MAX);
  });
});

describe('a page of every light', () => {
  const spoken = { ...o, now: new Date() };
  async function lightsPage() {
    const app = createFakeHomeApp({ as: 'owner', dashboards: 'family' });
    const overview = await app.session.call('overview', {});
    const answer = await app.session.call('dashboard', { id: FAKE_DASHBOARD_IDS.family, page: 'lights' });
    return { overview, answer: DashboardView.parse(answer) };
  }
  const everyLight = (view: DashboardView, overview: Parameters<typeof dashSections>[0]['overview']) => {
    const page = dashPage(view, 'lights');
    if (!page) throw new Error('no lights page');
    const homeLights = { on: 1, of: view.lights.length };
    const section = dashSections({ view, page, homeLights, overview, o: spoken })[0];
    if (section?.kind !== 'all_lights') throw new Error('no page of every light');
    return section;
  };

  it('lists every light with its room, also where the answer names no rooms', async () => {
    const { overview, answer } = await lightsPage();
    expect(answer.rooms).toEqual([]);
    const { lights, whole } = everyLight(answer, overview);
    expect(lights).toHaveLength(answer.lights.length);
    expect(lights.find((l) => l.key === 'kitchen-ceiling.on')?.room).toBe('Kitchen');
    expect(whole).toBe(true);
    // Without the overview the name stands alone.
    expect(everyLight(answer, null).lights[0]?.room).toBeNull();
  });

  it('draws a slider for a row that carries its level, and leaves a row without one as it is', async () => {
    const { overview, answer } = await lightsPage();
    const ceiling = () => {
      const light = everyLight(answer, overview).lights.find((l) => l.key === 'kitchen-ceiling.on');
      if (!light) throw new Error('no ceiling light');
      return light;
    };
    expect(ceiling()).toMatchObject({ dimmable: true, dim: { value: 'kitchen-ceiling.level' } });
    expect(ceiling().level).toBeGreaterThan(0);
    // As a Home box answers it today.
    answer.lights = answer.lights.map(({ control: _control, level: _level, ...l }) => l);
    expect(ceiling()).toMatchObject({ dimmable: false, dim: null, switch: { value: 'kitchen-ceiling.on' } });
  });
});

describe('a room with one lamp', () => {
  const page: DashboardPage = {
    key: 'home',
    title: 'Home',
    icon: 'home',
    accent: 'amber',
    room: null,
    bar: true,
    sections: [{ kind: 'rooms', style: 'tiles', rooms: [{ room: 'study' }] }],
  };
  const card = (lights: DashboardView['lights'], lightsTotal = lights.length) => {
    const dashboard = { ...view.dashboard, pages: [page] };
    const study = { room: 'study', name: 'Study', floor: null, lightsOn: 1, lightsTotal };
    const section = dashSections({
      view: { ...view, dashboard, values: [], rooms: [study], lights },
      page,
      homeLights: null,
      o,
    })[0];
    return section?.kind === 'rooms' ? section.rooms[0] : undefined;
  };
  const lamp = { value: 'study-desk-lamp.on', name: 'Desk lamp', room: 'study', on: true, control: true };

  it('names its lamp from the answer’s own rows', () => {
    expect(card([lamp])).toMatchObject({
      lightsOf: 1,
      lamp: { key: lamp.value, switch: { value: lamp.value } },
    });
  });

  it('names none that can’t be set from here, or of which an older Home box doesn’t say so', () => {
    expect(card([{ ...lamp, control: false }])?.lamp).toBeNull();
    const { control: _control, ...older } = lamp;
    expect(card([older])?.lamp).toBeNull();
  });

  it('names none for a room with more lights, or one whose lamp the answer leaves out', () => {
    expect(card([lamp, { ...lamp, value: 'study-shelf.on', name: 'Shelf' }])?.lamp).toBeNull();
    expect(card([lamp], 2)?.lamp).toBeNull();
    expect(card([], 1)?.lamp).toBeNull();
  });
});
