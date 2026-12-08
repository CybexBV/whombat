import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  DEVICE_UNREACHABLE,
  ERROR_EXAMPLES,
  REFUSED,
  SWITCHING_EXAMPLES,
} from '../src/examples.js';
import {
  ALSO_TOLD_TO_HOME_BOX,
  answerForMinor,
  CONTROL_REQUEST_KEPT_SECONDS,
  ControlInput,
  controlValueFits,
  controlValueId,
  DEVICE_KINDS_1_1,
  deviceKindFor,
  errorForMinor,
  HOME_API,
  HOME_CALL_NAME_RE,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CONTROL_MINOR,
  HOME_ERROR_CODES,
  HomeAnswer,
  HomeCall,
  type HomeCallName,
  HomeError,
  homeAnswerOutput,
  homeModeFor,
  NumberRange,
  readCall,
  roomGroupOf,
  snapToRange,
  ValueRange,
  wantedReading,
} from '../src/index.js';

describe('the calls', () => {
  it.each(HOME_CALL_NAMES)('%s: its example input and answer fit', (name) => {
    const example = CALL_EXAMPLES[name];
    const read = readCall(name, example.input, HOME_API.minor, HOME_API.minor);
    expect(read.ok, JSON.stringify(read)).toBe(true);
    expect(() => homeAnswerOutput(name, example.output)).not.toThrow();
    const answer = HomeAnswer.parse({ ok: true, api: HOME_API, output: example.output });
    expect(answer.ok).toBe(true);
    expect(HomeCall.safeParse({ api: HOME_API, lang: 'nl', call: name, input: example.input }).success).toBe(
      true,
    );
  });

  it.each(REFUSED)('$call refuses $why', ({ call, input }) => {
    const read = readCall(call, input, HOME_API.minor, HOME_API.minor);
    expect(read.ok).toBe(false);
    if (!read.ok) expect(read.error.code).toBe('invalid_input');
  });

  it('answers a call it does not have with unknown_call', () => {
    const read = readCall('lights.switch', { device: 'kitchen-ceiling', on: true }, 9, HOME_API.minor);
    expect(read).toEqual({ ok: false, error: { code: 'unknown_call', call: 'lights.switch' } });
    expect(readCall('toString', {}, 0, 0).ok).toBe(false);
  });

  it('names every call in the call grammar, and all came with this major', () => {
    for (const name of HOME_CALL_NAMES) {
      expect(name).toMatch(HOME_CALL_NAME_RE);
      expect(HOME_CALLS[name].since).toBeLessThanOrEqual(HOME_API.minor);
    }
  });

  it('keeps the calls 1.1 added from an asker at 1.0', () => {
    const added = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === 1).sort();
    expect(added).toEqual([
      'backup.restore',
      'backups',
      'backups.delete',
      'compare.map',
      'compare.mapping',
      'recovery.written',
      'shadow.check',
      'shadow.week',
      'sources',
      'sources.set',
    ]);
    for (const name of added) {
      expect(readCall(name, CALL_EXAMPLES[name].input, 0, HOME_API.minor).ok).toBe(false);
      expect(readCall(name, CALL_EXAMPLES[name].input, 1, 0).ok).toBe(false);
    }
  });

  it('passes unpairing on to the Home box', () => {
    expect(ALSO_TOLD_TO_HOME_BOX).toEqual(['unpair']);
    expect(HOME_CALLS.unpair.answeredBy).toBe('whombat');
  });

  it('lets only owners pair, unpair, bring in, answer for Compare, see the settings and pause control', () => {
    const owners = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].owners).sort();
    expect(owners).toEqual([
      'backup.restore',
      'backups',
      'backups.delete',
      'compare.homeIsRight',
      'compare.map',
      'compare.mapping',
      'import.commit',
      'import.preview',
      'pair.begin',
      'pair.prove',
      'pause',
      'pause.set',
      'recovery.written',
      'settings',
      'shadow.check',
      'sources',
      'sources.set',
      'unpair',
    ]);
  });

  it('has Whombat answer only whether a Home box is paired, the pairing and the backups it keeps', () => {
    const whombat = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].answeredBy === 'whombat').sort();
    expect(whombat).toEqual([
      'backups',
      'backups.delete',
      'box.status',
      'pair.begin',
      'pair.prove',
      'unpair',
    ]);
  });

  it('changes a device only through control, and nothing in Home Assistant', () => {
    const changes = new Set(HOME_CALL_NAMES.map((n) => HOME_CALLS[n].changes));
    expect([...changes].sort()).toEqual(['devices', 'home_backups', 'home_records', 'nothing', 'pairing']);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].changes === 'devices')).toEqual(['control']);
    const changing = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].changes !== 'nothing').sort();
    expect(changing).toEqual([
      'backup.restore',
      'backups.delete',
      'compare.homeIsRight',
      'compare.map',
      'control',
      'import.commit',
      'pair.prove',
      'pause.set',
      'recovery.written',
      'sources.set',
      'unpair',
    ]);
  });

  it('reads Home Assistant for the Home box only for Bring in', () => {
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].homeAssistant)).toEqual(['import.preview']);
  });

  it('lets a screen ask only for widgets, and control what it shows', () => {
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].screens).sort()).toEqual(['control', 'widget']);
  });

  it('checks an answer against its own call', () => {
    expect(() => homeAnswerOutput('room', CALL_EXAMPLES.overview.output)).toThrow();
    const wrongMode = { ...CALL_EXAMPLES.overview.output, mode: 'shadow' };
    expect(() => homeAnswerOutput('overview', wrongMode)).toThrow();
  });

  it('keeps a device page whole: its source reads each of its values, and Compare counts them all', () => {
    const page = CALL_EXAMPLES.device.output;
    const values = page.values.map((v) => v.id).sort();
    expect(page.source.groups.map((g) => g.value).sort()).toEqual(values);
    expect(page.comparison.of).toBe(values.length);
    expect(page.device.roomName).toBe('Kitchen');
  });

  it.each(HOME_ERROR_CODES)('%s: its example fits', (code) => {
    const error = HomeError.parse(ERROR_EXAMPLES[code]);
    expect(error.code).toBe(code);
    expect(HomeAnswer.safeParse({ ok: false, api: HOME_API, error }).success).toBe(true);
  });

  it('says why Bring in could not read Home Assistant', () => {
    expect(HomeError.safeParse({ code: 'home_assistant', problem: 'not_connected' }).success).toBe(true);
    expect(HomeError.safeParse({ code: 'home_assistant' }).success).toBe(false);
  });

  it('keeps the examples to calls that exist', () => {
    expect(Object.keys(CALL_EXAMPLES).sort()).toEqual([...HOME_CALL_NAMES].sort());
    expect(Object.keys(ERROR_EXAMPLES).sort()).toEqual([...HOME_ERROR_CODES].sort());
    const names: readonly HomeCallName[] = REFUSED.map((r) => r.call);
    for (const n of names) expect(HOME_CALL_NAMES).toContain(n);
  });
});

/** Words Home API 1.1 never had: an asker at 1.1 must never meet one, as a key or a value. */
const WORDS_OF_1_2 = new Set([
  'switching',
  'valve',
  'writable',
  'range',
  'lastSet',
  'pause',
  'paused',
  'controls',
  'setpoint',
  'request',
  'confirmed',
  'overridden',
  'registers',
  'channels',
  'superseded',
]);

function wordsIn(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) wordsIn(v, out);
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      wordsIn(v, out);
    }
  }
  return out;
}

/** What 1.1 held fixed, which 1.2 opened: the mode, what a source sends, the kinds. */
function fitsHomeApi11(value: unknown): boolean {
  const words = wordsIn(value);
  const modes = JSON.stringify(value).match(/"mode":"[a-z]+"/g) ?? [];
  const sends = JSON.stringify(value).match(/"sends":("nothing"|\{)/g) ?? [];
  return (
    words.every((w) => !WORDS_OF_1_2.has(w)) &&
    modes.every((m) => m === '"mode":"watching"') &&
    sends.every((x) => x === '"sends":"nothing"')
  );
}

describe('control (1.2)', () => {
  it('is 1.2’s, and an asker at 1.1 or a Home box at 1.1 does not have it', () => {
    const added = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_CONTROL_MINOR).sort();
    expect(added).toEqual(['control', 'pause', 'pause.set']);
    for (const name of added) {
      expect(readCall(name, CALL_EXAMPLES[name].input, 1, HOME_API.minor)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall(name, CALL_EXAMPLES[name].input, HOME_API.minor, 1).ok).toBe(false);
    }
  });

  it('lets everyone on the Whombat control, and only owners pause', () => {
    expect(HOME_CALLS.control.owners).toBe(false);
    expect(HOME_CALLS.pause.owners).toBe(true);
    expect(HOME_CALLS['pause.set'].owners).toBe(true);
    expect(HOME_CALLS.pause.screens).toBe(false);
  });

  it.each(SWITCHING_EXAMPLES.map((e, i) => ({ ...e, i })))(
    '$call ($i): a 1.2 answer fits, and an asker at 1.1 still gets watching and nothing',
    ({ call, input, output }) => {
      expect(readCall(call, input, HOME_API.minor, HOME_API.minor).ok).toBe(true);
      const at12 = homeAnswerOutput(call, output);
      expect(answerForMinor(call, at12, HOME_API.minor)).toBe(at12);
      expect(fitsHomeApi11(at12)).toBe(false);
      const at11 = answerForMinor(call, at12, 1);
      expect(() => homeAnswerOutput(call, at11)).not.toThrow();
      expect(fitsHomeApi11(at11), JSON.stringify(at11)).toBe(true);
    },
  );

  it('answers an asker at 1.1 as before', () => {
    for (const name of HOME_CALL_NAMES) {
      const output = homeAnswerOutput(name, CALL_EXAMPLES[name].output);
      if (HOME_CALLS[name].since < HOME_CONTROL_MINOR) {
        expect(answerForMinor(name, output, 1), name).toEqual(output);
        expect(answerForMinor(name, output, 0), name).toEqual(output);
      }
    }
  });

  it('tells an asker at 1.1 watching and a valve as climate, whatever Home does', () => {
    expect(homeModeFor(1, 'switching')).toBe('watching');
    expect(homeModeFor(0, 'switching')).toBe('watching');
    expect(homeModeFor(2, 'switching')).toBe('switching');
    expect(deviceKindFor(1, 'valve')).toBe('climate');
    expect(deviceKindFor(2, 'valve')).toBe('valve');
    expect(DEVICE_KINDS_1_1).not.toContain('valve');
    expect(roomGroupOf('valve')).toBe('climate');
    const overview = SWITCHING_EXAMPLES.find((e) => e.call === 'overview');
    const at11 = answerForMinor('overview', homeAnswerOutput('overview', overview?.output), 1);
    expect(at11.noRoom.kinds.filter((k) => k.maker === 'knx' && k.kind === 'climate')).toEqual([
      { maker: 'knx', kind: 'climate', count: 2 },
    ]);
  });

  it('names a device that does not answer only to an asker at 1.2', () => {
    expect(HomeError.parse(DEVICE_UNREACHABLE)).toEqual(DEVICE_UNREACHABLE);
    expect(errorForMinor(DEVICE_UNREACHABLE, 2)).toEqual(DEVICE_UNREACHABLE);
    expect(errorForMinor(DEVICE_UNREACHABLE, 1)).toEqual({
      code: 'unreachable',
      since: DEVICE_UNREACHABLE.since,
    });
    expect(errorForMinor(ERROR_EXAMPLES.paused, 1)).toEqual(ERROR_EXAMPLES.paused);
  });

  it('tells an asker below 1.1 Home Assistant’s admin and KNX problems as refused', () => {
    for (const problem of ['not_admin', 'no_knx'] as const) {
      const error = HomeError.parse({ code: 'home_assistant', problem });
      expect(errorForMinor(error, 0)).toEqual({ code: 'home_assistant', problem: 'refused' });
      expect(errorForMinor(error, 1)).toEqual(error);
      expect(errorForMinor(error, 2)).toEqual(error);
    }
    const unreachable = HomeError.parse({ code: 'home_assistant', problem: 'unreachable' });
    expect(errorForMinor(unreachable, 0)).toEqual(unreachable);
  });

  it('says what a control may set, in the error that refuses it', () => {
    const error = HomeError.parse(ERROR_EXAMPLES.out_of_range);
    expect(error.code === 'out_of_range' && error.range).toMatchObject({
      kind: 'number',
      min: 5,
      max: 30,
      step: 0.5,
    });
    expect(
      HomeError.safeParse({ code: 'not_controllable', value: 'garden-gate.open', why: 'busy' }).success,
    ).toBe(false);
    expect(HomeError.safeParse({ code: 'paused', since: ERROR_EXAMPLES.paused.since }).success).toBe(false);
  });

  it('keeps a value within its range, on its steps', () => {
    const setTo = NumberRange.parse({ kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' });
    expect(controlValueFits(setTo, 21.5)).toBe(true);
    expect(controlValueFits(setTo, 5)).toBe(true);
    expect(controlValueFits(setTo, 30)).toBe(true);
    expect(controlValueFits(setTo, 21.3)).toBe(false);
    expect(controlValueFits(setTo, 30.5)).toBe(false);
    expect(controlValueFits(setTo, 4.5)).toBe(false);
    expect(controlValueFits(setTo, Number.POSITIVE_INFINITY)).toBe(false);
    expect(controlValueFits(setTo, true)).toBe(false);
    const tenths = NumberRange.parse({ kind: 'number', min: 0, max: 1, step: 0.1, unit: '%' });
    expect(controlValueFits(tenths, 0.1 + 0.2)).toBe(true);
    expect(snapToRange(tenths, 0.1 + 0.2)).toBe(0.3);
    expect(snapToRange(setTo, 21.3)).toBe(21.5);
    expect(snapToRange(setTo, 99)).toBe(30);
    expect(snapToRange(setTo, -3)).toBe(5);
    // A max off the steps: the last step below it, never max itself.
    for (const [min, max, step, value, want] of [
      [0, 11, 3, 10.9, 9],
      [0, 100, 15, 99, 90],
      [5.5, 30.5, 1, 21.4, 21.5],
      [5.5, 30.5, 1, 30.5, 30.5],
      [0.25, 2, 0.5, 2, 1.75],
    ] as const) {
      const range = NumberRange.parse({ kind: 'number', min, max, step, unit: '°C' });
      const snapped = snapToRange(range, value);
      expect(snapped, `${min}..${max} by ${step}: ${value}`).toBe(want);
      expect(controlValueFits(range, snapped)).toBe(true);
    }
    // Whatever a slider gives, what it sends fits.
    for (const [min, max, step] of [
      [5, 30, 0.5],
      [0, 11, 3],
      [5.5, 30.5, 1],
      [-20, 50, 0.1],
      [6, 32, 1],
      [0.25, 2, 0.5],
    ] as const) {
      const range = NumberRange.parse({ kind: 'number', min, max, step, unit: '°C' });
      for (let x = min - 3; x <= max + 3; x += 0.07) {
        expect(controlValueFits(range, snapToRange(range, x)), `${min}..${max} by ${step}: ${x}`).toBe(true);
      }
    }
    // Steps JavaScript writes in exponent form keep their decimals.
    const tiny = NumberRange.parse({ kind: 'number', min: 0, max: 1e-5, step: 1e-7, unit: '%' });
    expect(snapToRange(tiny, 3.3e-7)).toBe(3e-7);
    expect(snapToRange(tiny, 2.5e-8)).toBe(0);
    expect(controlValueFits(tiny, snapToRange(tiny, 4.4e-6))).toBe(true);
    const tinier = NumberRange.parse({ kind: 'number', min: 0, max: 1e-10, step: 2.5e-12, unit: '%' });
    expect(snapToRange(tinier, 5.1e-12)).toBe(5e-12);
    // On a range of very many steps, a value halfway between two is still off the steps.
    const many = NumberRange.parse({ kind: 'number', min: 0, max: 2e9, step: 1, unit: '%' });
    expect(controlValueFits(many, 5e8)).toBe(true);
    expect(controlValueFits(many, 5e8 + 0.5)).toBe(false);
    expect(controlValueFits(many, 1.5e9 + 0.5)).toBe(false);
    expect(snapToRange(many, 5e8 + 0.4)).toBe(5e8);
    const on = ValueRange.parse({ kind: 'on' });
    expect(controlValueFits(on, true)).toBe(true);
    expect(controlValueFits(on, 1)).toBe(false);
    const states = ValueRange.parse({ kind: 'state', states: ['comfort', 'standby'] });
    expect(controlValueFits(states, 'standby')).toBe(true);
    expect(controlValueFits(states, 'frost')).toBe(false);
    expect(ValueRange.safeParse({ kind: 'number', min: 30, max: 5, step: 1, unit: '°C' }).success).toBe(
      false,
    );
    expect(ValueRange.safeParse({ kind: 'number', min: 0, max: 1, step: 0, unit: '%' }).success).toBe(false);
  });

  it('says what a control wants the value to read', () => {
    const setTo = ValueRange.parse({ kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' });
    expect(wantedReading(setTo, 21)).toEqual({ kind: 'number', value: 21, unit: '°C' });
    expect(wantedReading(setTo, 31)).toBeNull();
    expect(wantedReading({ kind: 'open' }, true)).toEqual({ kind: 'open', open: true });
    expect(controlValueId('kitchen-thermostat', 'set-to')).toBe('kitchen-thermostat.set-to');
  });

  it('remembers a request long enough to send a lost tap only once', () => {
    const input = ControlInput.parse(CALL_EXAMPLES.control.input);
    expect(input.request).toBe(CALL_EXAMPLES.control.output.request);
    expect(CONTROL_REQUEST_KEPT_SECONDS).toBeGreaterThanOrEqual(60);
  });
});
