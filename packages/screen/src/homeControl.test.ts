/**
 * A screen's Home controls (docs/decisions/home.md): how it paces what it sends after the Home section's rules, what a
 * control shows between the touch and the device's report, and which word says why one didn't go.
 */
import { describe, expect, it } from 'vitest';
import {
  CONFIRMED_SHOWN_MS,
  CONTROL_PACE_MS,
  CONTROL_PER_DEVICE,
  CONTROL_WINDOW_MS,
  type ControlClock,
  controlShown,
  HomeControlStore,
  type HomeControlTarget,
  newControlRequest,
  REFUSAL_SHOWN_MS,
  RESEND_AFTER_MS,
  refusalOf,
  type ScreenControlAnswer,
  type ScreenControlRequest,
  sameControlValue,
  snapControl,
  stepControl,
} from './homeControl';

/** A clock the test turns by hand. */
function manualClock() {
  let t = 0;
  let id = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const clock: ControlClock = {
    now: () => t,
    setTimeout: (fn, ms) => {
      timers.set(++id, { at: t + ms, fn });
      return id;
    },
    clearTimeout: (h) => {
      timers.delete(h as number);
    },
  };
  const advance = async (ms: number) => {
    const end = t + ms;
    for (;;) {
      const next = [...timers.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      timers.delete(next[0]);
      t = next[1].at;
      next[1].fn();
      await flush();
    }
    t = end;
    await flush();
  };
  return { clock, advance };
}

const flush = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

const LIGHT: HomeControlTarget = {
  device: 'living-room-ceiling',
  control: 'on',
  kind: 'switch',
  min: 0,
  max: 1,
  step: 1,
};
const DIMMER: HomeControlTarget = {
  device: 'kitchen-ceiling',
  control: 'brightness',
  kind: 'dimmer',
  min: 0,
  max: 100,
  step: 1,
};
const BLIND: HomeControlTarget = {
  device: 'living-room-blind-left',
  control: 'closed',
  kind: 'blind',
  min: 0,
  max: 100,
  step: 1,
};
const SETPOINT: HomeControlTarget = {
  device: 'kitchen-thermostat',
  control: 'set-to',
  kind: 'setpoint',
  min: 5,
  max: 30,
  step: 0.5,
};
const GATE: HomeControlTarget = {
  device: 'garden-gate',
  control: 'open',
  kind: 'door',
  min: 0,
  max: 1,
  step: 1,
};

function store(
  answer: (r: ScreenControlRequest) => Promise<ScreenControlAnswer> = async () => ({
    ok: true,
    outcome: 'confirmed',
  }),
) {
  const { clock, advance } = manualClock();
  const sent: ScreenControlRequest[] = [];
  let answers = 0;
  let unlocks = 0;
  let changes = 0;
  const s = new HomeControlStore(
    {
      send: (r) => {
        sent.push(r);
        return answer(r);
      },
      onAnswer: () => {
        answers++;
      },
      onUnlock: () => {
        unlocks++;
      },
    },
    clock,
  );
  s.subscribe(() => {
    changes++;
  });
  return {
    s,
    sent,
    advance,
    answers: () => answers,
    unlocks: () => unlocks,
    changes: () => changes,
  };
}

describe('the values a control sends', () => {
  it('keeps a number to its range and steps, without float dust', () => {
    expect(snapControl(SETPOINT, 21.74)).toBe(21.5);
    expect(snapControl(SETPOINT, 40)).toBe(30);
    expect(snapControl(DIMMER, -3)).toBe(0);
    expect(stepControl(SETPOINT, 21.5, 1)).toBe(22);
    expect(stepControl(SETPOINT, 5, -1)).toBe(5);
    expect(snapControl({ min: 0, max: 1, step: 0.1 }, 0.30000000000000004)).toBe(0.3);
  });

  it('takes what a device reports as what was asked the way the Home box does', () => {
    expect(sameControlValue('dimmer', 60, 61)).toBe(true);
    expect(sameControlValue('blind', 60, 62)).toBe(false);
    expect(sameControlValue('setpoint', 21.5, 21.5)).toBe(true);
    expect(sameControlValue('setpoint', 21.5, 22)).toBe(false);
    expect(sameControlValue('switch', true, true)).toBe(true);
    expect(sameControlValue('switch', true, null)).toBe(false);
  });

  it('makes a request id the contract takes, new each time', () => {
    const a = newControlRequest();
    expect(a).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(newControlRequest()).not.toBe(a);
  });

  it('says why a control didn’t go in the screen’s word for it', () => {
    expect(refusalOf({ code: 'paused' })).toBe('paused');
    expect(refusalOf({ code: 'unreachable' })).toBe('no_answer');
    expect(refusalOf({ code: 'not_confirmed' })).toBe('not_confirmed');
    expect(refusalOf({ code: 'not_controllable', why: 'unlock_first' })).toBe('unlock');
    expect(refusalOf({ code: 'not_controllable', why: 'not_on_this_screen' })).toBe('failed');
    expect(refusalOf({ code: 'rate_limited' })).toBe('failed');
  });
});

describe('what a control shows', () => {
  it('waits hollow, then shows a confirmed value until the screen’s read agrees', () => {
    const sent = { request: 'sAAAAAAAAAA', want: true, phase: 'sent' as const };
    expect(controlShown('switch', sent, false)).toEqual({
      want: true,
      value: null,
      line: { word: 'waiting', warn: false, busy: true },
    });
    const confirmed = { ...sent, phase: 'confirmed' as const, reported: true };
    expect(controlShown('switch', confirmed, false)).toEqual({ want: null, value: true, line: null });
    expect(controlShown('switch', confirmed, true)).toBeNull();
  });

  it('says a blind is on its way until it reports where it was sent', () => {
    const m = { request: 'sBBBBBBBBBB', want: 70, phase: 'on_its_way' as const };
    expect(controlShown('blind', m, 40)?.line?.word).toBe('onItsWay');
    expect(controlShown('blind', m, 70)).toBeNull();
  });

  it('marks “Not confirmed” and “Doesn’t answer” as warnings, the others not', () => {
    const r = (refusal: 'not_confirmed' | 'no_answer' | 'paused') =>
      controlShown('switch', { request: 'sCCCCCCCCCC', want: true, phase: 'refused', refusal }, false)?.line;
    expect(r('not_confirmed')).toMatchObject({ word: 'not_confirmed', warn: true });
    expect(r('no_answer')).toMatchObject({ warn: true });
    expect(r('paused')).toMatchObject({ word: 'paused', warn: false });
  });
});

describe('a screen’s controls', () => {
  it('sends a tap at once, shows it waiting, then what the device reported, and settles when the read agrees', async () => {
    const t = store(async () => ({ ok: true, outcome: 'confirmed', reading: { kind: 'on', on: true } }));
    t.s.tap(LIGHT, true);
    expect(t.sent).toEqual([expect.objectContaining({ device: LIGHT.device, control: 'on', value: true })]);
    expect(t.s.moment('living-room-ceiling.on')?.phase).toBe('sent');
    await t.advance(0);
    const m = t.s.moment('living-room-ceiling.on');
    expect(m).toMatchObject({ phase: 'confirmed', reported: true });
    expect(t.answers()).toBe(1);
    t.s.settle('living-room-ceiling.on', m?.request ?? '');
    expect(t.s.moment('living-room-ceiling.on')).toBeUndefined();
  });

  it('lets a confirmed value go by itself when the read never agrees', async () => {
    const t = store();
    t.s.tap(LIGHT, true);
    await t.advance(0);
    await t.advance(CONFIRMED_SHOWN_MS - 1);
    expect(t.s.moment('living-room-ceiling.on')?.phase).toBe('confirmed');
    await t.advance(1);
    expect(t.s.moment('living-room-ceiling.on')).toBeUndefined();
  });

  it('sends a dimmer while it is dragged at most every 0.6 s, and the last value when let go', async () => {
    const t = store();
    t.s.drag(DIMMER, 20);
    t.s.drag(DIMMER, 30);
    t.s.drag(DIMMER, 40);
    expect(t.sent.map((r) => r.value)).toEqual([20]);
    await t.advance(CONTROL_PACE_MS);
    expect(t.sent.map((r) => r.value)).toEqual([20, 40]);
    t.s.drag(DIMMER, 55);
    t.s.release(DIMMER, 62);
    await t.advance(CONTROL_PACE_MS);
    expect(t.sent.map((r) => r.value)).toEqual([20, 40, 62]);
    // Every control has a request id of its own.
    expect(new Set(t.sent.map((r) => r.request)).size).toBe(3);
  });

  it('sends a blind once, when it is let go', async () => {
    const t = store(async () => ({ ok: true, outcome: 'on_its_way' }));
    t.s.release(BLIND, 70.4);
    await t.advance(0);
    expect(t.sent.map((r) => r.value)).toEqual([70]);
    expect(t.s.moment('living-room-blind-left.closed')?.phase).toBe('on_its_way');
  });

  it('sends taps on plus within 0.6 s of each other as one, showing the figure asked at once', async () => {
    const t = store();
    t.s.step(SETPOINT, stepControl(SETPOINT, 21.5, 1));
    expect(t.s.moment('kitchen-thermostat.set-to')).toMatchObject({ phase: 'held', want: 22 });
    await t.advance(CONTROL_PACE_MS - 100);
    t.s.step(SETPOINT, stepControl(SETPOINT, 22, 1));
    await t.advance(CONTROL_PACE_MS - 1);
    expect(t.sent).toEqual([]);
    await t.advance(1);
    expect(t.sent.map((r) => r.value)).toEqual([22.5]);
  });

  it('keeps to 8 controls per device in 5 s; past that only the newest waits for its turn', async () => {
    const t = store();
    for (let i = 0; i < CONTROL_PER_DEVICE; i++) t.s.tap(LIGHT, i % 2 === 0);
    t.s.tap(LIGHT, true);
    t.s.tap(LIGHT, false);
    expect(t.sent).toHaveLength(CONTROL_PER_DEVICE);
    expect(t.s.moment('living-room-ceiling.on')).toMatchObject({ phase: 'held', want: false });
    // Another device isn't held up.
    t.s.tap(GATE, true);
    expect(t.sent).toHaveLength(CONTROL_PER_DEVICE + 1);
    await t.advance(CONTROL_WINDOW_MS);
    expect(t.sent).toHaveLength(CONTROL_PER_DEVICE + 2);
    expect(t.sent.at(-1)).toMatchObject({ device: LIGHT.device, value: false });
  });

  it('asks again once with the same request id after a lost answer, then says it didn’t work', async () => {
    const t = store(async () => {
      throw new Error('lost');
    });
    t.s.tap(LIGHT, true);
    await t.advance(0);
    expect(t.sent).toHaveLength(1);
    await t.advance(RESEND_AFTER_MS);
    expect(t.sent).toHaveLength(2);
    expect(t.sent[1]?.request).toBe(t.sent[0]?.request);
    expect(t.s.moment('living-room-ceiling.on')).toMatchObject({ phase: 'refused', refusal: 'failed' });
    await t.advance(REFUSAL_SHOWN_MS);
    expect(t.s.moment('living-room-ceiling.on')).toBeUndefined();
  });

  it('a gate on a locked screen asks for the PIN pad, and says to unlock first', async () => {
    const t = store(async (r) => ({
      ok: false,
      error: { code: 'not_controllable', value: `${r.device}.${r.control}`, why: 'unlock_first' },
    }));
    t.s.tap(GATE, true);
    await t.advance(0);
    expect(t.unlocks()).toBe(1);
    expect(t.s.moment('garden-gate.open')).toMatchObject({ phase: 'refused', refusal: 'unlock' });
  });

  it('ignores an older answer once a newer control on the same value went', async () => {
    let release: (a: ScreenControlAnswer) => void = () => {};
    const t = store(
      (r) =>
        new Promise((resolve) => {
          if (r.value === true) release = resolve;
          else resolve({ ok: true, outcome: 'confirmed', reading: { kind: 'on', on: false } });
        }),
    );
    t.s.tap(LIGHT, true);
    t.s.tap(LIGHT, false);
    await t.advance(0);
    release({ ok: false, error: { code: 'paused' } });
    await t.advance(0);
    expect(t.s.moment('living-room-ceiling.on')).toMatchObject({ phase: 'confirmed', reported: false });
  });

  it('lets go of everything when the screen is drawn no more, and still works when drawn again', async () => {
    const t = store();
    t.s.step(SETPOINT, 22);
    t.s.dispose();
    await t.advance(CONTROL_PACE_MS);
    expect(t.sent).toEqual([]);
    expect(t.s.moment('kitchen-thermostat.set-to')).toBeUndefined();
    t.s.tap(LIGHT, true);
    expect(t.sent).toHaveLength(1);
    expect(t.changes()).toBeGreaterThan(0);
  });
});
