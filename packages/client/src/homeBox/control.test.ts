import { QueryClient } from '@tanstack/query-core';
import type { DeviceRow, HomeLiveMessage, LastSet, Value } from '@whombat/home-api';
import { describe, expect, it } from 'vitest';
import { applyHomeBoxMessage, lastSetAfter } from '../query/homeBox';
import {
  CONTROL_PACE_MS,
  CONTROL_PER_DEVICE,
  CONTROL_WINDOW_MS,
  type HomeControlContext,
  HomeControlPacer,
  type HomeControlSend,
  type HomeControlTarget,
  homeControlSettingView,
  homeHeldFits,
  homePauseCardView,
  homeRangeText,
  homeRowControls,
  homeStep,
  homeValueControl,
  homeValueControlRows,
  type PacerClock,
  readingIsWanted,
} from './control';
import { createFakeHomeBox, fakeHomeBoxApi } from './fake';
import { HomeBoxError } from './index';
import { homeBoxQueryKey } from './react';
import { homeDevicePageView, homeRoomPageView } from './views';

const NOW = new Date('2026-12-12T14:32:00+01:00');
const TZ = 'Europe/Amsterdam';
const EN = { locale: 'en-GB', now: NOW, timeZone: TZ };
const NL = { locale: 'nl-NL', now: NOW, timeZone: TZ };
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const ON: HomeControlContext = { switching: true, paused: false, reachable: true, me: 'Mara Okafor' };

const PERCENT = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' } as const;
const SET_TO = { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' } as const;

const value = (id: string, name: string, reading: Value['reading'], extra: Partial<Value> = {}): Value => ({
  id,
  name,
  reading,
  since: ago(60),
  compare: 'matches',
  ...extra,
});

const light = (on: boolean, level: number, onExtra: Partial<Value> = {}): DeviceRow => ({
  id: 'kitchen-ceiling',
  name: 'Ceiling',
  room: 'kitchen',
  roomName: 'Kitchen',
  kind: 'light',
  maker: 'knx',
  where: '1/1/1',
  main: value(
    'kitchen-ceiling.on',
    'Power',
    { kind: 'on', on },
    { writable: true, range: { kind: 'on' }, ...onExtra },
  ),
  more: [
    value(
      'kitchen-ceiling.level',
      'Brightness',
      { kind: 'number', value: level, unit: '%' },
      {
        writable: true,
        range: PERCENT,
      },
    ),
  ],
  compare: 'matches',
});

const blind = (closed: number, set: LastSet | null = null): DeviceRow => ({
  id: 'garden-door',
  name: 'Garden door',
  room: 'kitchen',
  roomName: 'Kitchen',
  kind: 'blind',
  maker: 'knx',
  where: '2/1/5',
  main: value(
    'garden-door.closed',
    'Closed',
    { kind: 'number', value: closed, unit: '%' },
    {
      writable: true,
      range: PERCENT,
      lastSet: set,
    },
  ),
  more: [
    value(
      'garden-door.move',
      'Move',
      { kind: 'state', state: 'stop' },
      {
        writable: true,
        range: { kind: 'state', states: ['up', 'down', 'stop'] },
      },
    ),
  ],
  compare: 'matches',
});

const thermostat = (setTo: number, set: LastSet | null = null): DeviceRow => ({
  id: 'kitchen-thermostat',
  name: 'Thermostat',
  room: 'kitchen',
  roomName: 'Kitchen',
  kind: 'climate',
  maker: 'knx',
  where: '3/1/2',
  main: value(
    'kitchen-thermostat.temperature',
    'Temperature',
    { kind: 'number', value: 21.8, unit: '°C' },
    {
      writable: false,
    },
  ),
  more: [
    value(
      'kitchen-thermostat.set-to',
      'Set to',
      { kind: 'number', value: setTo, unit: '°C' },
      {
        writable: true,
        range: SET_TO,
        lastSet: set,
      },
    ),
    value(
      'kitchen-thermostat.heating',
      'Heating',
      { kind: 'number', value: 12, unit: '%' },
      { writable: false },
    ),
  ],
  compare: 'matches',
});

const set = (state: LastSet['state'], wanted: LastSet['wanted'], extra: Partial<LastSet> = {}): LastSet => ({
  request: 'tap-7Qm2xK9a',
  by: { who: 'person', name: 'Mara Okafor' },
  at: ago(0.1),
  wanted,
  state,
  ...extra,
});

describe('which control a value gets', () => {
  it('a light: an orange switch named after it, and its brightness slider that sends while dragged', () => {
    const c = homeRowControls(light(true, 80), ON, EN);
    expect(c?.toggle).toMatchObject({
      kind: 'switch',
      on: true,
      lit: true,
      label: 'Ceiling',
      disabled: false,
    });
    expect(c?.slot).toMatchObject({ kind: 'slider', now: 80, lit: true, live: true });
    expect(c?.slot?.label).toContain('Ceiling');
    expect(c?.toggle?.target).toMatchObject({ device: 'kitchen-ceiling', control: 'on' });
    expect(c?.slot?.target.control).toBe('level');
  });

  it('a blind: a slider in its own words and Stop, sending only when let go', () => {
    const c = homeRowControls(blind(20), ON, EN);
    expect(c?.slot).toMatchObject({ kind: 'slider', live: false, lit: false });
    expect(c?.slot?.kind === 'slider' && c.slot.textOf(20)).toContain('20');
    expect(c?.stop).toMatchObject({ word: 'stop', moving: false });
    expect(c?.stop?.label).toContain('Garden door');
    expect(c?.drawn).toContain('garden-door.move');
  });

  it('a set point: minus and plus that stop at the ends of the range', () => {
    const c = homeRowControls(thermostat(21.5), ON, EN);
    expect(c?.slot).toMatchObject({ kind: 'stepper', now: 21.5 });
    expect(homeStep(SET_TO, 21.5, 1)).toBe(22);
    expect(homeStep(SET_TO, 30, 1)).toBe(30);
    expect(homeStep(SET_TO, 5, -1)).toBe(5);
    // The set point is drawn by its stepper, so the row's small line names only the heating.
    expect(c?.drawn).toEqual(['kitchen-thermostat.set-to']);
  });

  it('says a range as people write it: whole ends, the unit once, the step only when it isn’t one', () => {
    expect(homeRangeText(SET_TO, EN)).toBe('From 5 to 30 °C, in steps of 0.5 °C');
    expect(homeRangeText({ kind: 'number', min: 6, max: 32, step: 1, unit: 'A' }, EN)).toBe('From 6 to 32 A');
    expect(homeRangeText({ kind: 'on' }, EN)).toBeNull();
  });

  it('the inverter: a row of choices, and Off asks once', () => {
    const inverter = value(
      'victron-gx.inverter',
      'Inverter',
      { kind: 'state', state: 'on' },
      {
        writable: true,
        range: { kind: 'state', states: ['on', 'charger_only', 'inverter_only', 'off'] },
      },
    );
    const made = homeValueControl(
      inverter,
      { id: 'victron-gx', name: 'Victron', kind: 'energy', maker: 'victron' },
      'Inverter',
      ON,
      EN,
    );
    expect(made?.control.kind).toBe('choices');
    const options = made?.control.kind === 'choices' ? made.control.options : [];
    expect(options.map((o) => o.state)).toEqual(['on', 'charger_only', 'inverter_only', 'off']);
    expect(options.filter((o) => o.asks).map((o) => o.state)).toEqual(['off']);
  });

  it('nothing while the Home box only watches, or for a value it only reads', () => {
    expect(homeRowControls(light(true, 80), { ...ON, switching: false }, EN)).toBeNull();
    const read = {
      ...light(true, 80),
      main: { ...light(true, 80).main, writable: false } as Value,
      more: [],
    };
    expect(homeRowControls(read, ON, EN)).toBeNull();
  });
});

describe('never ahead of the device', () => {
  it('waits with what was asked, then fills in once the device reports it', () => {
    const waiting = homeRowControls(
      light(false, 0, { lastSet: set('waiting', { kind: 'on', on: true }) }),
      ON,
      EN,
    );
    expect(waiting?.toggle).toMatchObject({ on: false, want: true });
    expect(waiting?.line).toMatchObject({ busy: true, warn: false });
    const there = homeRowControls(
      light(true, 80, { lastSet: set('waiting', { kind: 'on', on: true }) }),
      ON,
      EN,
    );
    expect(there?.toggle).toMatchObject({ on: true, want: null });
    expect(there?.line).toBeNull();
  });

  it('a blind on its way says where to, and Stop is ready', () => {
    const c = homeRowControls(blind(20, set('on_its_way', { kind: 'number', value: 60, unit: '%' })), ON, EN);
    expect(c?.slot).toMatchObject({ now: 20, want: 60 });
    expect(c?.line?.text).toContain('60 %');
    expect(c?.stop?.moving).toBe(true);
  });

  it('not confirmed: back to what the device says, with a note, until the device reports anything newer', () => {
    const sent = set('not_confirmed', { kind: 'on', on: true }, { at: ago(2) });
    const c = homeRowControls(light(false, 0, { lastSet: sent, since: ago(30) }), ON, EN);
    expect(c?.toggle).toMatchObject({ on: false, want: null });
    expect(c?.line?.warn).toBe(true);
    expect(c?.note?.kind).toBe('not_confirmed');
    const later = homeRowControls(light(false, 0, { lastSet: sent, since: ago(1) }), ON, EN);
    expect(later?.note).toBeNull();
    expect(later?.line).toBeNull();
  });

  it('shows an unconfirmed setting until a reading or a later result resolves it', () => {
    const sent = set('confirmed', { kind: 'on', on: true }, { at: ago(2) });
    const report = {
      code: 'not_confirmed' as const,
      request: sent.request,
      sentAt: sent.at,
      value: 'kitchen-ceiling.on',
    };
    const ctx = { ...ON, refusals: new Map([[report.value, report]]) };
    const before = light(false, 0, { since: ago(3) });
    expect(homeRowControls(before, ctx, EN)?.line).toEqual({
      text: 'Not confirmed',
      warn: true,
      busy: false,
    });
    expect(homeRowControls(before, ctx, NL)?.line?.text).toBe('Niet bevestigd');
    expect(homeRowControls(before, ctx, EN)?.note?.kind).toBe('not_confirmed');
    expect(homeRowControls(light(true, 0, { since: ago(1) }), ctx, EN)?.line).toBeNull();
    expect(homeRowControls(light(true, 0, { lastSet: sent }), ctx, EN)?.line).toBeNull();
    const newer = { ...sent, request: 'tap-7Qm2xK9b', at: ago(1) };
    expect(homeRowControls(light(true, 0, { lastSet: newer }), ctx, EN)?.line).toBeNull();
  });

  it('something else changed it: who set what when, and what else may have, by maker', () => {
    const by = (who: LastSet['by']) =>
      homeRowControls(
        blind(0, set('overridden', { kind: 'number', value: 60, unit: '%' }, { at: ago(42), by: who })),
        ON,
        EN,
      )?.note?.text ?? '';
    expect(by({ who: 'person', name: 'Mara Okafor' })).toMatch(/^You .*13:50.*Home Assistant/);
    expect(by({ who: 'person', name: 'Theo Brandt' })).toMatch(/^Theo Brandt /);
    expect(by({ who: 'screen', name: 'Kitchen wall' })).toContain('Kitchen wall');
    // After a day it leaves the row; the device's own page keeps it.
    const old = set('overridden', { kind: 'number', value: 21.5, unit: '°C' }, { at: ago(26 * 60) });
    expect(homeRowControls(thermostat(20, old), ON, EN)?.note).toBeNull();
    const row = thermostat(20, old);
    const rows = homeValueControlRows([...row.more], row, ON, { ...EN, withRange: true, withLastSet: true });
    expect(rows[0]?.note?.kind).toBe('overridden');
    expect(rows[0]?.range).toContain('0.5');
  });

  it('says the same in Dutch, with the time and who', () => {
    const text =
      homeRowControls(
        blind(0, set('overridden', { kind: 'number', value: 60, unit: '%' }, { at: ago(42) })),
        ON,
        NL,
      )?.note?.text ?? '';
    expect(text).toContain('13:50');
    expect(text).toContain('je');
  });
});

describe('paused, or out of reach', () => {
  it('greys every control and says why; nothing shows as waiting', () => {
    const paused = { ...ON, paused: true };
    const c = homeRowControls(
      light(false, 0, { lastSet: set('waiting', { kind: 'on', on: true }) }),
      paused,
      EN,
    );
    expect(c?.toggle).toMatchObject({ disabled: true, want: null });
    expect(c?.toggle?.disabledWhy).toBeTruthy();
    expect(c?.line).toBeNull();
    const away = homeRowControls(light(true, 80), { ...ON, reachable: false }, EN);
    expect(away?.slot?.disabled).toBe(true);
  });

  it('a control the Home box refused says so under its value', () => {
    const refusals = new Map([['kitchen-ceiling.on', 'paused' as const]]);
    expect(homeRowControls(light(false, 0), { ...ON, refusals }, EN)?.line?.warn).toBe(false);
    const gone = new Map([['kitchen-ceiling.on', 'no_answer' as const]]);
    expect(homeRowControls(light(false, 0), { ...ON, refusals: gone }, EN)?.line?.warn).toBe(true);
  });

  it('the pause card names who paused and when; only owners get Settings', () => {
    const pause = { paused: true, since: ago(30), by: 'Mara Okafor' };
    const owner = homePauseCardView(pause, { me: 'Mara Okafor', owner: true }, EN);
    expect(owner?.line).toMatch(/^You .*14:02/);
    expect(owner?.settings).toBeTruthy();
    const member = homePauseCardView(pause, { me: 'Theo Brandt', owner: false }, EN);
    expect(member?.line).toContain('Mara Okafor');
    expect(member?.settings).toBeNull();
    expect(homePauseCardView({ paused: false, since: null, by: null }, { owner: true }, EN)).toBeNull();
  });

  it('the owners’ Control row is on while control works and off while paused', () => {
    expect(homeControlSettingView({ paused: false, since: null, by: null }, 'Mara Okafor', EN).on).toBe(true);
    const off = homeControlSettingView(
      { paused: true, since: ago(30), by: 'Mara Okafor' },
      'Mara Okafor',
      EN,
    );
    expect(off.on).toBe(false);
    expect(off.text).toContain('14:02');
    expect(
      homeControlSettingView({ paused: true, since: ago(30), by: 'Mara Okafor' }, 'Mara Okafor', NL).text,
    ).toContain('jou');
  });
});

/** A clock the test moves by hand. */
function manualClock() {
  let now = 0;
  let timers: { at: number; fn: () => void; id: number }[] = [];
  let next = 1;
  const clock: PacerClock = {
    now: () => now,
    setTimeout(fn, ms) {
      const id = next++;
      timers.push({ at: now + ms, fn, id });
      return id;
    },
    clearTimeout(id) {
      timers = timers.filter((t) => t.id !== id);
    },
  };
  const advance = (ms: number) => {
    const until = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      timers = timers.filter((t) => t !== due);
      now = due.at;
      due.fn();
    }
    now = until;
  };
  return { clock, advance };
}

const LEVEL: HomeControlTarget = {
  device: 'kitchen-ceiling',
  control: 'level',
  value: 'kitchen-ceiling.level',
  range: PERCENT,
};
const POWER: HomeControlTarget = {
  device: 'kitchen-ceiling',
  control: 'on',
  value: 'kitchen-ceiling.on',
  range: { kind: 'on' },
};
const SETPOINT: HomeControlTarget = {
  device: 'kitchen-thermostat',
  control: 'set-to',
  value: 'kitchen-thermostat.set-to',
  range: SET_TO,
};

describe('sending, within the limit per device', () => {
  const pacer = () => {
    const sent: (HomeControlSend & { at: number })[] = [];
    const { clock, advance } = manualClock();
    const p = new HomeControlPacer((s) => sent.push({ ...s, at: clock.now() }), clock);
    return { p, sent, advance };
  };

  it('a tap goes at once, each with a request id of its own', () => {
    const { p, sent } = pacer();
    p.tap(POWER, true);
    p.tap(POWER, false);
    expect(sent.map((s) => s.value)).toEqual([true, false]);
    expect(sent[0]?.request).not.toBe(sent[1]?.request);
    expect(sent[0]?.request).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it('a dimmer sends while dragged at most every 0.6 s, and its last value once let go', () => {
    const { p, sent, advance } = pacer();
    p.drag(LEVEL, 10);
    advance(100);
    p.drag(LEVEL, 20);
    advance(100);
    p.drag(LEVEL, 30);
    expect(sent.map((s) => s.value)).toEqual([10]);
    advance(CONTROL_PACE_MS);
    expect(sent.map((s) => s.value)).toEqual([10, 30]);
    p.release(LEVEL, 30);
    expect(sent).toHaveLength(2);
    p.drag(LEVEL, 50);
    p.release(LEVEL, 55);
    expect(sent.map((s) => s.value)).toEqual([10, 30, 50, 55]);
  });

  it('taps on plus within 0.6 s go as one, with the last figure', () => {
    const { p, sent, advance } = pacer();
    p.step(SETPOINT, homeStep(SET_TO, 21.5, 1));
    advance(300);
    expect(p.pendingStep(SETPOINT.value)).toBe(22);
    p.step(SETPOINT, homeStep(SET_TO, 22, 1));
    advance(CONTROL_PACE_MS - 1);
    expect(sent).toHaveLength(0);
    advance(1);
    expect(sent.map((s) => s.value)).toEqual([22.5]);
  });

  it('past 8 controls a device in 5 s, the newest waiting value goes on the next free turn', () => {
    const { p, sent, advance } = pacer();
    for (let i = 0; i < CONTROL_PER_DEVICE; i++) p.tap(POWER, i % 2 === 0);
    p.tap(LEVEL, 40);
    p.tap(LEVEL, 70);
    expect(sent).toHaveLength(CONTROL_PER_DEVICE);
    advance(CONTROL_WINDOW_MS);
    expect(sent.slice(CONTROL_PER_DEVICE).map((s) => s.value)).toEqual([70]);
    // Another device has its own limit.
    p.tap(SETPOINT, 21);
    expect(sent.at(-1)?.value).toBe(21);
  });
});

describe('Home’s held answer to a control (Home API 2.46)', () => {
  const held = {
    value: 'living-blind.position',
    request: 'wTapBlind0001',
    intent: { action: 'position', value: 80 },
  } as const;
  const sent = { value: held.value, request: held.request, set: 80 };

  it('fits only the control this app sent: its value, its request and the change the person made', () => {
    expect(homeHeldFits(held, sent)).toBe(true);
    expect(homeHeldFits(held, { ...sent, request: 'wTapBlind0002' })).toBe(false);
    expect(homeHeldFits(held, { ...sent, value: 'living-blind.move' })).toBe(false);
    expect(homeHeldFits(held, { ...sent, set: 20 })).toBe(false);
  });

  it('reads a switch as power, Stop as stop and a figure as itself, and nothing else', () => {
    const on = { ...held, intent: { action: 'power', value: true } } as const;
    expect(homeHeldFits(on, { ...sent, set: true })).toBe(true);
    expect(homeHeldFits(on, { ...sent, set: false })).toBe(false);
    expect(homeHeldFits(on, { ...sent, set: 1 })).toBe(false);
    const stop = { ...held, intent: { action: 'stop', value: 'stop' } } as const;
    expect(homeHeldFits(stop, { ...sent, set: 'stop' })).toBe(true);
    expect(homeHeldFits(stop, { ...sent, set: 80 })).toBe(false);
    // A state's word or a colour has no target intent of its own: never offered for review.
    expect(homeHeldFits(held, { ...sent, set: 'open' })).toBe(false);
    expect(homeHeldFits(held, { ...sent, set: { hue: 20, saturation: 50 } })).toBe(false);
  });
});

describe('live values move a set on', () => {
  const waiting = set('waiting', { kind: 'number', value: 60, unit: '%' });
  const change = {
    value: 'garden-door.closed',
    device: 'garden-door',
    reading: null,
    compare: 'matches',
  } as const;

  it('on its way, then confirmed; never back', () => {
    const moving = lastSetAfter(waiting, { ...change, request: waiting.request, confirmed: false });
    expect(moving?.state).toBe('on_its_way');
    const there = lastSetAfter(moving, { ...change, request: waiting.request, confirmed: true });
    expect(there?.state).toBe('confirmed');
    expect(lastSetAfter(there, { ...change, request: waiting.request, confirmed: false })?.state).toBe(
      'confirmed',
    );
    // Another request's live value doesn't touch this set.
    expect(lastSetAfter(waiting, { ...change, request: 'other-request-1', confirmed: true })).toBe(waiting);
  });

  it('overridden, wherever the value shows', async () => {
    const api = fakeHomeBoxApi(createFakeHomeBox({ world: 'paired', owner: 'Mara Okafor', now: () => NOW }));
    const qc = new QueryClient();
    qc.setQueryData(
      homeBoxQueryKey('room', { room: 'kitchen' }),
      await api.call('room', { room: 'kitchen' }),
    );
    qc.setQueryData(
      homeBoxQueryKey('device', { device: 'kitchen-thermostat' }),
      await api.call('device', { device: 'kitchen-thermostat' }),
    );
    const screenSet = {
      request: 'plus-earlier-kitchen',
      by: { who: 'screen', name: 'Kitchen wall' },
      at: ago(22),
    } as const;
    applyHomeBoxMessage(qc, {
      kind: 'values',
      at: NOW.toISOString(),
      changes: [
        {
          value: 'kitchen-thermostat.set-to',
          device: 'kitchen-thermostat',
          reading: { kind: 'number', value: 20, unit: '°C' },
          compare: 'matches',
          overridden: { ...screenSet, wanted: { kind: 'number', value: 21.5, unit: '°C' } },
        },
      ],
    });
    const room = qc.getQueryData(homeBoxQueryKey('room', { room: 'kitchen' })) as Awaited<
      ReturnType<typeof api.call<'room'>>
    >;
    const row = room.groups.flatMap((g) => g.devices).find((d) => d.id === 'kitchen-thermostat');
    expect(row?.more.find((v) => v.id === 'kitchen-thermostat.set-to')?.lastSet?.state).toBe('overridden');
    const page = qc.getQueryData(homeBoxQueryKey('device', { device: 'kitchen-thermostat' })) as Awaited<
      ReturnType<typeof api.call<'device'>>
    >;
    expect(page.values.find((v) => v.id === 'kitchen-thermostat.set-to')?.lastSet?.state).toBe('overridden');
  });
});

describe('the made-up Home box at 1.2', () => {
  const box = (world: 'paired' | 'paused' = 'paired') =>
    createFakeHomeBox({
      world,
      owner: 'Mara Okafor',
      now: () => NOW,
      controlTiming: { reportMs: 0, stepMs: 1 },
    });

  it('switches a light, and says so live with the request', async () => {
    const b = box();
    const api = fakeHomeBoxApi(b);
    const live: HomeLiveMessage[] = [];
    b.subscribeLive?.((m) => live.push(m));
    const out = await api.call('control', {
      device: 'kitchen-dining-table',
      control: 'on',
      value: true,
      request: 'tap-light-001',
    });
    expect(out).toMatchObject({ outcome: 'confirmed', again: false, reading: { kind: 'on', on: true } });
    expect(
      live.some(
        (m) => m.kind === 'values' && m.changes.some((c) => c.request === 'tap-light-001' && c.confirmed),
      ),
    ).toBe(true);
    const again = await api.call('control', {
      device: 'kitchen-dining-table',
      control: 'on',
      value: true,
      request: 'tap-light-001',
    });
    expect(again.again).toBe(true);
  });

  it('moves a blind there in steps, and the room page shows what it may set', async () => {
    const b = box();
    const api = fakeHomeBoxApi(b);
    const done = new Promise<void>((resolve) =>
      b.subscribeLive?.((m) => {
        if (m.kind === 'values' && m.changes.some((c) => c.request === 'slide-blind-01' && c.confirmed))
          resolve();
      }),
    );
    const out = await api.call('control', {
      device: 'kitchen-blind',
      control: 'position',
      value: 60,
      request: 'slide-blind-01',
    });
    expect(out.outcome).toBe('on_its_way');
    await done;
    const kitchen = await api.call('room', { room: 'kitchen' });
    const view = homeRoomPageView(kitchen, EN, ON);
    const rows = view.columns.flat().flatMap((g) => g.rows);
    expect(rows.find((r) => r.id === 'kitchen-blind')?.controls?.slot).toMatchObject({ now: 60 });
    expect(rows.find((r) => r.id === 'kitchen-floor-valve')?.controls?.note?.kind).toBe('overridden');
    const device = homeDevicePageView(await api.call('device', { device: 'kitchen-thermostat' }), EN, ON);
    expect(device.setItHere?.rows.map((r) => r.id)).toEqual(['kitchen-thermostat.set-to']);
    expect(device.source.groups.filter((g) => g.sends).map((g) => g.address)).toEqual(['3/2/2']);
  });

  it('refuses everything while paused, and an owner lets it go on', async () => {
    const b = box('paused');
    const api = fakeHomeBoxApi(b);
    expect((await api.call('overview', {})).pause?.paused).toBe(true);
    const refused = await api
      .call('control', { device: 'kitchen-ceiling', control: 'on', value: false, request: 'tap-paused-01' })
      .catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(HomeBoxError);
    expect((refused as HomeBoxError).code).toBe('paused');
    const live: HomeLiveMessage[] = [];
    b.subscribeLive?.((m) => live.push(m));
    expect((await api.call('pause.set', { paused: false })).paused).toBe(false);
    expect(live).toContainEqual(expect.objectContaining({ kind: 'control', paused: false }));
    const out = await api.call('control', {
      device: 'kitchen-ceiling',
      control: 'on',
      value: false,
      request: 'tap-paused-02',
    });
    expect(out.outcome).toBe('confirmed');
  });

  it('keeps what may be set to its range', async () => {
    const api = fakeHomeBoxApi(box());
    const wrong = await api
      .call('control', {
        device: 'kitchen-thermostat',
        control: 'set-to',
        value: 31,
        request: 'plus-too-far',
      })
      .catch((e: unknown) => e);
    expect((wrong as HomeBoxError).code).toBe('out_of_range');
  });
});

describe('a light’s colour and colour temperature (Home API 2.8)', () => {
  const WARMTH = { kind: 'number', min: 2000, max: 6500, step: 50, unit: 'K' } as const;
  const lamp = (set: LastSet | null = null): DeviceRow => ({
    ...light(true, 60),
    id: 'hue-living-lamp',
    name: 'Floor lamp',
    maker: 'hue',
    more: [
      value(
        'hue-living-lamp.level',
        'Brightness',
        { kind: 'number', value: 60, unit: '%' },
        { writable: true, range: PERCENT },
      ),
      value(
        'hue-living-lamp.colour-temp',
        'Colour temperature',
        { kind: 'number', value: 2700, unit: 'K' },
        { writable: true, range: WARMTH },
      ),
      value(
        'hue-living-lamp.colour',
        'Colour',
        { kind: 'colour', hue: 0, saturation: 100 },
        { writable: true, range: { kind: 'colour' }, lastSet: set },
      ),
    ],
  });

  it('gives a room’s row its brightness slider, a colour swatch and a warm-to-cool slider', () => {
    const row = homeRowControls(lamp(), ON, EN);
    expect(row?.slot?.target.control).toBe('level');
    expect(row?.warmth?.target.control).toBe('colour-temp');
    expect(row?.warmth?.track?.length).toBeGreaterThan(1);
    expect(row?.warmth?.label).toContain('Floor lamp');
    expect(row?.colour).toMatchObject({ kind: 'colour', now: { hue: 0, saturation: 100 }, hex: '#ff0000' });
    expect(row?.drawn).toEqual(
      expect.arrayContaining(['hue-living-lamp.colour', 'hue-living-lamp.colour-temp']),
    );
  });

  it('shows the colour asked for, hollow, until the light reports it', () => {
    const asked: LastSet = {
      request: 'pick-green',
      by: { who: 'person', name: 'Mara Okafor' },
      at: ago(0),
      wanted: { kind: 'colour', hue: 120, saturation: 100 },
      state: 'waiting',
    };
    const colour = homeRowControls(lamp(asked), ON, EN)?.colour;
    expect(colour?.want).toEqual({ hue: 120, saturation: 100 });
    expect(colour?.hex).toBe('#00ff00');
  });

  it('gives a device page a row for each, the colour without a figure', () => {
    const d = lamp();
    const rows = homeValueControlRows(
      [...d.more],
      { id: d.id, name: d.name, kind: d.kind, maker: d.maker },
      ON,
      { ...EN, withRange: true },
    );
    expect(rows.map((r) => r.control.kind)).toEqual(['slider', 'slider', 'colour']);
    expect(rows[1]?.value).toMatch(/2[.,]?700 K/);
    expect(rows[2]?.value).toBeNull();
  });

  it('counts a close colour reading as arrived, as the Home box does', () => {
    const k = (value: number) => ({ kind: 'number', value, unit: 'K' }) as const;
    const c = (hue: number, saturation: number) => ({ kind: 'colour', hue, saturation }) as const;
    expect(readingIsWanted(k(5988), k(6000))).toBe(true);
    expect(readingIsWanted(k(6050), k(6000))).toBe(true);
    expect(readingIsWanted(k(6051), k(6000))).toBe(false);
    expect(readingIsWanted(c(0, 100), c(359, 100))).toBe(true);
    expect(readingIsWanted(c(357, 98), c(2, 100))).toBe(false);
    expect(readingIsWanted(c(358, 97), c(1, 100))).toBe(true);
    expect(readingIsWanted(c(120, 96), c(120, 100))).toBe(false);
    expect(readingIsWanted(c(200, 3), c(10, 0))).toBe(true);
    expect(readingIsWanted(c(200, 4), c(10, 0))).toBe(false);
  });
});
