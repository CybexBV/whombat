import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, ERROR_EXAMPLES, REFUSED } from '../src/examples.js';
import {
  ALSO_TOLD_TO_HOME_BOX,
  HOME_API,
  HOME_CALL_NAME_RE,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_ERROR_CODES,
  HomeAnswer,
  HomeCall,
  type HomeCallName,
  HomeError,
  homeAnswerOutput,
  readCall,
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

  it('lets only owners pair, unpair, bring in, answer for Compare and see the settings', () => {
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

  it('changes no device and nothing in Home Assistant in this major', () => {
    const changes = new Set(HOME_CALL_NAMES.map((n) => HOME_CALLS[n].changes));
    expect([...changes].sort()).toEqual(['home_backups', 'home_records', 'nothing', 'pairing']);
    const changing = HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].changes !== 'nothing').sort();
    expect(changing).toEqual([
      'backup.restore',
      'backups.delete',
      'compare.homeIsRight',
      'compare.map',
      'import.commit',
      'pair.prove',
      'recovery.written',
      'sources.set',
      'unpair',
    ]);
  });

  it('reads Home Assistant for the Home box only for Bring in', () => {
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].homeAssistant)).toEqual(['import.preview']);
  });

  it('lets a screen ask only for widgets', () => {
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].screens)).toEqual(['widget']);
  });

  it('checks an answer against its own call', () => {
    expect(() => homeAnswerOutput('room', CALL_EXAMPLES.overview.output)).toThrow();
    const wrongMode = { ...CALL_EXAMPLES.overview.output, mode: 'switching' };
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
