import { type DeskLayout, type DeskWidgetSpec, DeskWidgetView } from '@whombat/core';
import type { HomeWidgetView } from '@whombat/home-api';
import { WIDGET_EXAMPLES } from '@whombat/home-api/examples';
import { describe, expect, it } from 'vitest';
import type { PrincipalRow } from '../../read/principals';
import type { Services } from '../../services';
import {
  energyShare,
  type HomeboxAnswer,
  type HomeboxPort,
  homeboxGroup,
  homeboxHasScenes,
  homeboxItem,
  homeboxScreenControl,
  homeboxScreenScene,
  homeboxShownRefs,
  homeboxStartRefs,
  homeboxView,
  type ScreenHomeboxAsker,
  withoutHomeboxWidgets,
} from './homebox';
import { screenViews, WidgetResolver } from './resolve';
import type { WidgetCtx } from './types';

type DeskHomeboxView = Extract<DeskWidgetView, { kind: 'homebox' }>;

let now = Date.parse('2026-12-12T13:40:00.000Z');
const services = { clock: () => new Date(now) } as unknown as Services;
const ctx = (locale?: string): WidgetCtx => ({
  services,
  viewer: {
    accountId: 'acc_1',
    burrowId: 'brw_1',
    principal: { id: 'prn_1', burrowId: 'brw_1' } as PrincipalRow,
  },
  now: new Date(now),
  timeZone: 'Europe/Amsterdam',
  assistant: 'Dusty',
  ...(locale ? { locale } : {}),
});
const words = (locale?: string) => ({
  locale: locale ?? null,
  timeZone: 'Europe/Amsterdam',
  now: new Date(now),
});

const example = <V extends HomeWidgetView['view']>(view: V, ref?: string) => {
  const found = WIDGET_EXAMPLES.find((e) => e.view.view === view && (!ref || e.ref === ref));
  if (!found) throw new Error(`no example of ${view}`);
  return found.view as unknown as Extract<HomeWidgetView, { view: V }>;
};
const drawn = (view: HomeWidgetView, locale?: string) =>
  homeboxView('w_1', view, words(locale)) as DeskHomeboxView;

describe('a Home widget’s view on a screen', () => {
  it('takes every view the Home box gives, in English and Dutch, as one the screen draws', () => {
    for (const { view } of WIDGET_EXAMPLES)
      for (const locale of [undefined, 'nl-NL']) {
        const said = homeboxView('w_1', view as HomeWidgetView, words(locale));
        expect(DeskWidgetView.safeParse(said).success, `${view.view} ${locale ?? 'en'}`).toBe(true);
        expect(said.kind).toBe('homebox');
      }
  });

  it('shows a room as the wall screen does: its temperature big, its heating in a line, its lights lit', () => {
    const v = drawn(example('room'));
    expect(v).toMatchObject({ show: 'room', title: 'Kitchen', side: 'Someone here' });
    expect(v.big).toEqual({ value: '21.8', unit: '°C', rest: '49 %' });
    expect(v.line).toContain('21.5 °C');
    expect(v.line).toContain('12 %');
    expect(v.rows?.map((r) => [r.title, r.lit])).toEqual([
      ['Ceiling', true],
      ['Kitchen island', true],
      ['Under the cupboards', true],
      ['Dining table', false],
    ]);
    expect(v.rows?.[0]?.value).toContain('80 %');
    expect(drawn(example('room'), 'nl-NL').big?.value).toBe('21,8');
  });

  it('counts a floor’s lights per room and says how far each room’s blinds are closed', () => {
    const lights = drawn(example('lights'));
    expect(lights.side).toContain('8');
    expect(lights.rows?.map((r) => r.lit)).toEqual([true, true, true, false]);
    expect(lights.rows?.find((r) => r.title === 'Living room')?.value).toContain('2');
    const blinds = drawn(example('blinds', 'homebox:blinds:ground-floor'));
    expect(blinds.side).toBe('Ground floor');
    expect(blinds.rows?.map((r) => r.value)).toEqual(['30 % closed', 'Open', '60 % closed']);
    expect(drawn(example('blinds', 'homebox:blinds:living-room')).rows?.[1]?.value).toBeTruthy();
  });

  it('gives Energy now its four figures and where the power comes from, in parts that make 100', () => {
    const energy = example('energy');
    const v = drawn(energy);
    expect(v.figures?.map((f) => f.sign)).toEqual(['sun', 'battery', 'grid', 'using']);
    expect(v.figures?.[0]?.value).toBe('0.6 kW');
    const share = energyShare({ ...energy, battery: { percent: 50, watts: -300 } });
    expect(share?.parts.map((p) => p.sign)).toEqual(['sun', 'battery', 'grid']);
    expect(share?.parts.reduce((sum, p) => sum + p.pct, 0)).toBe(100);
    expect(energyShare({ ...energy, sun: 0, grid: 0, battery: null })).toBeUndefined();
  });

  it('says the charger, the ventilation and a door in a word and a line', () => {
    const charger = drawn(example('charger'));
    expect(charger.big?.value).toBe('Connected');
    expect(charger.line).toContain('18.2 kWh');
    expect(drawn({ ...example('charger'), state: 'charging', watts: 7400 }).line).toContain('7.4 kW');
    const air = drawn(example('ventilation'));
    expect(air.big?.value).toBe('Normal');
    expect(air.line).toContain('exhaust filter');
    const gate = drawn(example('door'));
    expect(gate).toMatchObject({ show: 'door', title: 'Gate', side: 'Garden', big: { value: 'Closed' } });
    expect(gate.line).toContain('09:14');
    expect(drawn(example('door'), 'nl-NL').big?.value).toBe('Dicht');
  });
  it('carries device ids, numeric levels, controls, setpoint, door and paused, and keeps them intact in Dutch', () => {
    const controlledRoom: HomeWidgetView = {
      ...example('room'),
      paused: true,
      lights: {
        on: 3,
        of: 4,
        rows: [
          {
            row: 'light',
            device: 'kitchen-ceiling',
            name: 'Ceiling',
            on: true,
            level: 80,
            controls: { on: 'on', level: 'level' },
          },
          {
            row: 'light',
            device: 'kitchen-island',
            name: 'Kitchen island',
            on: true,
            level: null,
            controls: { on: 'on', level: null },
          },
        ],
      },
      setpoint: {
        device: 'kitchen-thermostat',
        control: 'set-to',
        range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' },
      },
    };
    const roomView = drawn(controlledRoom);
    expect(DeskWidgetView.safeParse(roomView).success).toBe(true);
    expect(roomView.paused).toBe(true);
    expect(roomView.rows?.[0]).toMatchObject({
      device: 'kitchen-ceiling',
      level: 80,
      controls: { on: 'on', level: 'level' },
    });
    expect(roomView.rows?.[1]).toMatchObject({
      device: 'kitchen-island',
      controls: { on: 'on' },
    });
    expect(roomView.rows?.[1]?.controls?.level).toBeUndefined();
    expect(roomView.setpoint).toEqual({
      device: 'kitchen-thermostat',
      control: 'set-to',
      value: 21.5,
      min: 5,
      max: 30,
      step: 0.5,
      unit: '°C',
    });

    const controlledBlind: HomeWidgetView = {
      ...example('blinds', 'homebox:blinds:living-room'),
      rows: [
        {
          row: 'blind',
          device: 'living-room-blind-left',
          name: 'Blind left',
          closed: 30,
          controls: { closed: 'closed' },
        },
      ],
    };
    const blindView = drawn(controlledBlind);
    expect(DeskWidgetView.safeParse(blindView).success).toBe(true);
    expect(blindView.rows?.[0]).toMatchObject({
      device: 'living-room-blind-left',
      closed: 30,
      controls: { closed: 'closed' },
    });

    const controlledDoor: HomeWidgetView = {
      ...example('door'),
      controls: { open: 'open' },
    };
    const doorView = drawn(controlledDoor);
    expect(DeskWidgetView.safeParse(doorView).success).toBe(true);
    expect(doorView.door).toEqual({ device: 'garden-gate', open: 'open', isOpen: false });

    // Dutch screenViews localization must never rewrite machine ids or control words ('on', 'open').
    const specs: DeskWidgetSpec[] = [
      { id: 'w_r', type: 'panel', ref: 'homebox:room:kitchen', opts: {} },
      { id: 'w_d', type: 'panel', ref: 'homebox:door:garden-gate', opts: {} },
    ];
    const resolved = new Map([
      ['w_r', { view: drawn(controlledRoom, 'nl-NL'), private: false, refreshS: 5 }],
      ['w_d', { view: drawn(controlledDoor, 'nl-NL'), private: false, refreshS: 5 }],
    ]);
    const localized = screenViews(specs, resolved, 'everything', undefined, 'nl-NL') as DeskHomeboxView[];
    expect(localized[0]?.rows?.[0]).toMatchObject({
      device: 'kitchen-ceiling',
      controls: { on: 'on', level: 'level' },
    });
    expect(localized[0]?.setpoint).toMatchObject({ device: 'kitchen-thermostat', control: 'set-to' });
    expect(localized[1]?.door).toEqual({ device: 'garden-gate', open: 'open', isOpen: false });
  });
});

describe('Home in Add a widget', () => {
  it('starts each view on the home’s first room and door, and leaves out what needs one it doesn’t know', () => {
    expect(homeboxStartRefs({ room: 'kitchen', door: 'front-door' })).toEqual([
      'homebox:room:kitchen',
      'homebox:lights',
      'homebox:blinds',
      'homebox:climate:kitchen',
      'homebox:energy',
      'homebox:charger',
      'homebox:ventilation',
      'homebox:door:front-door',
    ]);
    const group = homeboxGroup({ room: null, door: null }, 'nl-NL');
    expect(group.key).toBe('homebox');
    expect(group.items.map((i) => i.ref)).toEqual([
      'homebox:lights',
      'homebox:blinds',
      'homebox:energy',
      'homebox:charger',
      'homebox:ventilation',
    ]);
    expect(group.items.every((i) => i.type === 'panel' && i.view === 'homebox' && !i.private)).toBe(true);
    expect(homeboxItem('homebox:room', null)).toBeNull();
  });

  it('offers Scenes after Room only once the Home box speaks 2.1, as the room’s Room widget drawn as its scenes', () => {
    const targets = { room: 'kitchen', door: null };
    expect(homeboxGroup(targets, 'en').items.some((i) => i.opts.part)).toBe(false);
    const items = homeboxGroup(targets, 'en', { scenes: true }).items;
    expect(items.slice(0, 2).map((i) => [i.ref, i.opts])).toEqual([
      ['homebox:room:kitchen', {}],
      ['homebox:room:kitchen', { part: 'scenes' }],
    ]);
    const port = (minor: number | null): HomeboxPort => ({
      isPaired: () => true,
      screenWidget: async () => ({ ok: false, error: { code: 'not_paired' } }),
      screenMinor: () => minor,
    });
    expect(homeboxHasScenes(port(1))).toBe(true);
    expect(homeboxHasScenes(port(0))).toBe(false);
    expect(homeboxHasScenes(port(null))).toBe(false);
    expect(homeboxHasScenes(null)).toBe(false);
  });
});

describe('a room’s scenes on a screen', () => {
  const scenes = [
    { scene: 'hs_kitchendinneraaa', name: 'Dinner' },
    { scene: 'hs_kitchencookingaa', name: 'Cooking' },
  ];
  const room = { ...example('room'), roomName: 'Kitchen', scenes };

  it('draws a Room widget with `part: scenes` as its scenes, and a Room widget itself without them', () => {
    const v = homeboxView('w_1', room, words(), 'scenes', 1) as DeskHomeboxView;
    expect(DeskWidgetView.safeParse(v).success).toBe(true);
    expect(v).toMatchObject({ part: 'scenes', side: 'Kitchen', scenes });
    expect(v.title).toContain('Kitchen');
    const plain = homeboxView('w_1', room, words()) as DeskHomeboxView;
    expect(plain.part).toBeUndefined();
    expect(plain.scenes).toBeUndefined();
    // A room without scenes says so; a Home box before 2.1 says what needs an update.
    expect(
      (homeboxView('w_1', { ...room, scenes: [] }, words(), 'scenes', 1) as DeskHomeboxView).empty,
    ).toBeTruthy();
    const older = homeboxView('w_1', room, words(), 'scenes', 0) as DeskHomeboxView;
    expect(older.problem?.text).toBeTruthy();
    expect(older.scenes).toBeUndefined();
  });

  const layout = (refs: readonly string[]): DeskLayout => ({
    pages: [
      {
        id: 'p_1',
        name: 'Main',
        layouts: {
          '8x5': refs.map((ref, i) => ({
            id: `w_${i}`,
            type: 'panel',
            ref,
            opts: {},
            x: i * 3,
            y: 0,
            w: 3,
            h: 2,
          })),
        },
        last: '8x5',
      },
    ],
    turn: 'touch',
    size: 'normal',
  });
  const screen = { id: 'scr_kitchenwall', name: 'Kitchen wall' };
  const press = { scene: 'hs_kitchendinneraaa', request: 'req_000001' };

  it('sends a press as the screen, with what it shows, and nothing from a screen without a Room widget', async () => {
    const seen: { input: unknown; lang: string; asker: ScreenHomeboxAsker }[] = [];
    const port: HomeboxPort = {
      isPaired: () => true,
      screenWidget: async () => ({ ok: false, error: { code: 'not_paired' } }),
      screenScene: async (input, lang, asker) => {
        seen.push({ input, lang, asker });
        return {
          ok: true,
          result: {
            ...input,
            outcome: 'confirmed',
            values: [
              { value: 'kitchen-ceiling.on', outcome: 'confirmed', reading: { kind: 'on', on: true } },
            ],
            at: '2026-12-12T14:32:00+01:00',
            again: false,
          },
        };
      },
    };
    const shown = layout(['homebox:room:kitchen', 'homebox:lights']);
    const res = await homeboxScreenScene(port, screen, shown, press, true, 'nl-NL');
    expect(res).toMatchObject({ ok: true, scene: press.scene, request: press.request, outcome: 'confirmed' });
    expect(seen).toEqual([
      {
        input: press,
        lang: 'nl',
        asker: {
          screen: 'scr_kitchenwall',
          name: 'Kitchen wall',
          locked: true,
          shows: ['homebox:room:kitchen', 'homebox:lights'],
        },
      },
    ]);

    expect(await homeboxScreenScene(port, screen, layout(['homebox:lights']), press, true)).toEqual({
      ok: false,
      error: { code: 'not_found', what: 'scene' },
    });
    expect(await homeboxScreenScene(null, screen, shown, press, true)).toEqual({
      ok: false,
      error: { code: 'not_linked' },
    });
    expect(seen).toHaveLength(1);
  });
});

describe('a Home widget on a screen, kept', () => {
  const room = example('room');
  const specs: DeskWidgetSpec[] = [{ id: 'w_kitchen', type: 'panel', ref: 'homebox:room:kitchen', opts: {} }];

  it('shows the Home box’s view, reads it again at once when the Home box says it changed, and keeps it while it doesn’t answer', async () => {
    let answer: HomeboxAnswer = { ok: true, view: room };
    const asked: string[] = [];
    const r = new WidgetResolver(
      services,
      () => ({ groups: async () => [], resolve: async () => new Map() }),
      {
        homebox: async (ref, lang) => {
          asked.push(`${lang} ${ref}`);
          return answer;
        },
      },
    );
    const first = (await r.resolve(ctx(), specs, null, 1_000)).get('w_kitchen')?.view as DeskHomeboxView;
    expect(first.big?.value).toBe('21.8');
    expect(asked).toEqual(['en homebox:room:kitchen']);

    // Kept for a moment: no new ask.
    await r.resolve(ctx(), specs, null, 1_000);
    expect(asked).toHaveLength(1);

    // The Home box says a value changed: the next ask waits for the new view.
    answer = { ok: true, view: { ...room, temperature: 22.4 } };
    r.invalidateHomebox('brw_1', 'changed');
    const changed = (await r.resolve(ctx(), specs, null, 1_000)).get('w_kitchen')?.view as DeskHomeboxView;
    expect(changed.big?.value).toBe('22.4');

    // It stops answering: what it showed stays, with when it was read.
    answer = { ok: false, error: { code: 'unreachable', since: new Date(now).toISOString() } };
    r.invalidateHomebox('brw_1', 'changed');
    const stale = (await r.resolve(ctx(), specs, null, 1_000)).get('w_kitchen')?.view as DeskHomeboxView;
    expect(stale.big?.value).toBe('22.4');
    expect(stale.asOf).toContain('14:32');
    expect(stale.problem).toBeUndefined();

    // Unpaired: it says so.
    answer = { ok: false, error: { code: 'not_paired' } };
    r.invalidateHomebox('brw_1', 'paired');
    const gone = (await r.resolve(ctx('nl-NL'), specs, null, 1_000)).get('w_kitchen')
      ?.view as DeskHomeboxView;
    expect(gone.problem?.text).toBeTruthy();
    expect(gone.title).toBe('Kamer');
    expect(asked.at(-1)).toBe('nl homebox:room:kitchen');
  });

  it('shows the same on a locked screen, and without a Home box says none is paired', async () => {
    const r = new WidgetResolver(services, () => ({
      groups: async () => [],
      resolve: async () => new Map(),
    }));
    const resolved = await r.resolve(ctx(), specs, null, 1_000);
    const views = screenViews(specs, resolved, 'summary');
    expect(views[0]?.kind).toBe('homebox');
    expect(views[0]?.problem?.text).toBeTruthy();
    expect(views[0]?.locked).toBeUndefined();
    now += 1;
  });
  it('passes real per-screen askers, caches per screen and lock state, and strips controls when stale', async () => {
    const controlledRoom: HomeWidgetView = {
      ...room,
      lights: {
        on: 1,
        of: 1,
        rows: [
          {
            row: 'light',
            device: 'kitchen-ceiling',
            name: 'Ceiling',
            on: true,
            level: 80,
            controls: { on: 'on', level: 'level' },
          },
        ],
      },
      setpoint: {
        device: 'kitchen-thermostat',
        control: 'set-to',
        range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' },
      },
    };
    let answer: HomeboxAnswer = { ok: true, view: controlledRoom };
    const askers: ScreenHomeboxAsker[] = [];
    const r = new WidgetResolver(
      services,
      () => ({ groups: async () => [], resolve: async () => new Map() }),
      {
        homebox: async (_ref, _lang, asker) => {
          askers.push(asker);
          return answer;
        },
      },
    );
    const kitchenLocked: WidgetCtx = {
      ...ctx(),
      screen: {
        id: 'scr_kitchenwall',
        name: 'Kitchen wall',
        locked: true,
        shows: ['homebox:room:kitchen', 'homebox:lights:living-room'],
      },
    };
    const kitchenUnlocked: WidgetCtx = {
      ...ctx(),
      screen: {
        id: 'scr_kitchenwall',
        name: 'Kitchen wall',
        locked: false,
        shows: ['homebox:room:kitchen', 'homebox:lights:living-room'],
      },
    };
    const officeLocked: WidgetCtx = {
      ...ctx(),
      screen: { id: 'scr_office01', name: 'Office', locked: true, shows: ['homebox:room:kitchen'] },
    };

    const live = (await r.resolve(kitchenLocked, specs, null, 1_000)).get('w_kitchen')
      ?.view as DeskHomeboxView;
    expect(live.rows?.[0]?.controls).toEqual({ on: 'on', level: 'level' });
    expect(live.setpoint?.device).toBe('kitchen-thermostat');
    expect(askers[0]).toEqual({
      screen: 'scr_kitchenwall',
      name: 'Kitchen wall',
      locked: true,
      shows: ['homebox:room:kitchen', 'homebox:lights:living-room'],
    });
    expect(askers[0]?.screen).not.toBe('screens');

    // Unlocking the same screen or reading for a different screen asks separately with its real asker.
    await r.resolve(kitchenUnlocked, specs, null, 1_000);
    await r.resolve(officeLocked, specs, null, 1_000);
    expect(askers.map((a) => [a.screen, a.locked])).toEqual([
      ['scr_kitchenwall', true],
      ['scr_kitchenwall', false],
      ['scr_office01', true],
    ]);

    // When the Home box stops answering, stale views keep the last reading but strip all controls.
    answer = { ok: false, error: { code: 'unreachable', since: new Date(now).toISOString() } };
    r.invalidateHomebox('brw_1', 'changed');
    const stale = (await r.resolve(kitchenLocked, specs, null, 1_000)).get('w_kitchen')
      ?.view as DeskHomeboxView;
    expect(stale.asOf).toContain('14:32');
    expect(stale.rows?.[0]?.device).toBe('kitchen-ceiling');
    expect(stale.rows?.[0]?.controls).toBeUndefined();
    expect(stale.setpoint).toBeUndefined();
    expect(stale.door).toBeUndefined();
  });

  it('collects shown Home refs across pages and forwards screen control with the real screen asker', async () => {
    const layout: DeskLayout = {
      pages: [
        {
          id: 'p_1',
          name: 'Main',
          layouts: {
            '8x5': [
              { id: 'w_1', type: 'panel', ref: 'homebox:room:kitchen', opts: {}, x: 0, y: 0, w: 3, h: 2 },
              {
                id: 'w_2',
                type: 'panel',
                ref: 'homebox:lights:living-room',
                opts: {},
                x: 3,
                y: 0,
                w: 3,
                h: 2,
              },
              { id: 'w_3', type: 'clock', opts: {}, x: 6, y: 0, w: 2, h: 1 },
            ],
          },
          last: '8x5',
        },
        {
          id: 'p_2',
          name: 'Doors',
          layouts: {
            '8x5': [
              { id: 'w_4', type: 'panel', ref: 'homebox:door:garden-gate', opts: {}, x: 0, y: 0, w: 2, h: 2 },
              { id: 'w_5', type: 'panel', ref: 'homebox:room:kitchen', opts: {}, x: 2, y: 0, w: 3, h: 2 },
            ],
          },
          last: '8x5',
        },
      ],
      turn: 'touch',
      size: 'normal',
    };
    expect(homeboxShownRefs(layout)).toEqual([
      'homebox:room:kitchen',
      'homebox:lights:living-room',
      'homebox:door:garden-gate',
    ]);

    const seen: { input: unknown; lang: string; asker: ScreenHomeboxAsker }[] = [];
    const port: HomeboxPort = {
      isPaired: () => true,
      screenWidget: async () => ({ ok: false, error: { code: 'not_paired' } }),
      screenControl: async (input, lang, asker) => {
        seen.push({ input, lang, asker });
        return {
          ok: true,
          result: {
            request: input.request,
            value: 'living-room-ceiling.on',
            outcome: 'confirmed',
            reading: { kind: 'on', on: true },
            at: '2026-12-12T14:32:00+01:00',
            again: false,
          },
        };
      },
    };
    const res = await homeboxScreenControl(
      port,
      { id: 'scr_kitchenwall', name: 'Kitchen wall' },
      layout,
      { device: 'living-room-ceiling', control: 'on', value: true, request: 'req_000001' },
      true,
      'nl-NL',
    );
    expect(res).toMatchObject({ ok: true, request: 'req_000001', outcome: 'confirmed' });
    expect(seen).toEqual([
      {
        input: { device: 'living-room-ceiling', control: 'on', value: true, request: 'req_000001' },
        lang: 'nl',
        asker: {
          screen: 'scr_kitchenwall',
          name: 'Kitchen wall',
          locked: true,
          shows: ['homebox:room:kitchen', 'homebox:lights:living-room', 'homebox:door:garden-gate'],
        },
      },
    ]);

    const noBox = await homeboxScreenControl(
      null,
      { id: 'scr_kitchenwall', name: 'Kitchen wall' },
      layout,
      { device: 'living-room-ceiling', control: 'on', value: true, request: 'req_000002' },
      true,
    );
    expect(noBox).toEqual({ ok: false, error: { code: 'not_linked' } });
  });
});

describe('unpairing the Home box', () => {
  it('takes its widgets off a layout and leaves the rest, and a layout without them as it is', () => {
    const layout: DeskLayout = {
      pages: [
        {
          id: 'p_kitchen',
          name: 'Kitchen',
          layouts: {
            '8x5': [
              { id: 'w_clock', type: 'clock', opts: {}, x: 0, y: 0, w: 2, h: 1 },
              { id: 'w_room', type: 'panel', ref: 'homebox:room:kitchen', opts: {}, x: 2, y: 0, w: 3, h: 2 },
            ],
          },
          last: '8x5',
        },
      ],
      turn: 'touch',
      size: 'normal',
    };
    const left = withoutHomeboxWidgets(layout);
    expect(left?.pages[0]?.layouts['8x5']?.map((w) => w.id)).toEqual(['w_clock']);
    expect(left && withoutHomeboxWidgets(left)).toBeNull();
  });
});
