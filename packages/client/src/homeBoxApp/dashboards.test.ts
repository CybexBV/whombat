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
  dashFigure,
  dashFullText,
  dashHead,
  dashHello,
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
} from './dashboards';
import { dashboardWithReadings } from './dashboardsCache';
import { createFakeHomeApp, FAKE_TWO_CHANNEL_DASHBOARD as twoChannels } from './fake';

const view = DashboardView.parse(DASHBOARD_WHOLE_VIEW);
const o = { locale: 'en', now: new Date('2026-12-14T09:20:00+01:00'), timeZone: 'Europe/Amsterdam' };

describe('a dashboard’s figures and greeting', () => {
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

  it('greets by the home’s own clock', () => {
    const at = (iso: string) => dashHello({ ...o, now: new Date(iso) });
    expect(at('2026-12-14T09:20:00+01:00')).toMatch(/morning/i);
    expect(at('2026-12-14T14:00:00+01:00')).toMatch(/afternoon/i);
    // 04:30 in Amsterdam is still the evening before.
    expect(at('2026-12-14T03:30:00Z')).toMatch(/evening/i);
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
    expect(cupboards).toMatchObject({ key: 'kitchen-cupboards', on: false, dimmable: true });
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
      'kitchen-ceiling',
      'kitchen-dining-table',
      'kitchen-cupboards',
    ]);
  });

  it('heads a room’s page with its floor and lights, and goes back to the first page', () => {
    const kitchen = dashPage(view, 'kitchen');
    if (!kitchen) throw new Error('no kitchen page');
    const head = dashHead(view, kitchen, null, o);
    expect(head).toMatchObject({ title: 'Kitchen', first: false, back: 'Home', lit: true, accent: 'chart2' });
    expect(head.line).toContain('Ground floor');
    expect(head.line).toContain('1');
    expect(dashPage(view, null)?.key).toBe('home');
    expect(dashPage(view, 'nowhere')).toBeNull();
  });

  it('puts the bar’s pages in order, the current one marked and lights counted', () => {
    const bar = dashBar(view, 'energy', { on: 7, of: 52 });
    expect(bar.map((b) => b.key)).toEqual(['home', 'kitchen', 'living-room', 'energy']);
    expect(bar.find((b) => b.current)?.key).toBe('energy');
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
      expect(lights.lights.map((l) => l.key)).not.toContain('kitchen-ceiling');
      expect(lights.lights.length).toBeGreaterThan(0);
      // All lights switches only the lights.
      expect(lights.all?.all).toBe(lights.lights.length);
    }
    // A light it still is draws as before.
    expect(
      dashLight(DashboardView.parse(DASHBOARD_KITCHEN_VIEW_2_15), 'kitchen-ceiling.on', o),
    ).toMatchObject({
      key: 'kitchen-ceiling',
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
    // The right light's switch is off and missing from the answer; its level still holds 40 %.
    const remembered = DashboardView.parse({
      ...twoChannels,
      values: twoChannels.values.flatMap((v) =>
        v.value === 'hall-dimmer.on-2'
          ? []
          : v.value === 'hall-dimmer.level-2'
            ? [{ ...v, reading: { kind: 'number', value: 40, unit: '%' } as const }]
            : [v],
      ),
    });
    expect(dashLight(remembered, 'hall-dimmer.level-2', o)).toMatchObject({ on: false, level: 0 });
  });

  it('draws today’s line up to now', () => {
    const spark = dashSpark([1, null, 3, 2, null, null], 6);
    expect(spark?.points.length).toBe(3);
    expect(spark?.now).toBeCloseTo(0.6);
    expect(dashSpark([null, 4], 2)).toBeNull();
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
    return chips?.kind === 'chips' ? chips.chips : [];
  };

  it('shows an All off chip for the whole home, a floor and a room, each with what is on there', () => {
    const chips = chipsOf(allOff, { on: 5, of: 52 });
    expect(chips.map((c) => c.off?.where)).toEqual([
      { home: true },
      { floor: 'ground-floor' },
      { room: 'kitchen' },
    ]);
    expect(chips.map((c) => c.off?.on)).toEqual([5, 2, allOff.rooms[0]?.lightsOn]);
    expect(chips.map((c) => c.label)).toEqual([null, 'Ground floor', 'Kitchen']);
    // Each place has its own press, so one place's chip is busy while its lights go off.
    expect(new Set(chips.map((c) => c.off?.press)).size).toBe(3);
    // It asks first, with how many.
    expect(chips[0]?.off?.ask.title).toContain('5');
    expect(chips[1]?.off?.ask.text).toContain('Ground floor');
  });

  it('hides an All off chip while nothing is on in its place, or its place is gone', () => {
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
