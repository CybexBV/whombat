import { type DeskLayout, type DeskWidgetSpec, DeskWidgetView } from '@whombat/core';
import type { HomeWidgetView } from '@whombat/home-api';
import { WIDGET_EXAMPLES } from '@whombat/home-api/examples';
import { describe, expect, it } from 'vitest';
import type { PrincipalRow } from '../../read/principals';
import type { Services } from '../../services';
import {
  energyShare,
  type HomeboxAnswer,
  homeboxGroup,
  homeboxItem,
  homeboxStartRefs,
  homeboxView,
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
