import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  CHARGER_CALL_EXAMPLES,
  CHARGER_EXAMPLES,
  CHARGER_REFUSED,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  CHARGER_MODES,
  CHARGER_STEPS_MAX,
  ChargerControl,
  ChargerOutput,
  ChargerSteps,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_CHARGER_MINOR,
  HomeCharger,
  homeAnswerOutput,
  readCall,
} from '../src/v2/index.js';

const CALLS = ['charger', 'charger.plan', 'charger.history', 'charger.set'] as const;
const before = HOME_CHARGER_MINOR - 1;
const waiting = HomeCharger.parse(CHARGER_EXAMPLES.waiting);

describe('Home API 2.51: the car charger', () => {
  it('brings four calls the household makes on the Home box, and one of them chooses', () => {
    expect(HOME_CALL_NAMES.filter((name) => HOME_CALLS[name].since === HOME_CHARGER_MINOR)).toEqual(CALLS);
    for (const call of CALLS) {
      const { input } = CHARGER_CALL_EXAMPLES[call];
      expect(HOME_CALLS[call]).toMatchObject({
        answeredBy: 'home_box',
        need: 'member',
        screens: false,
        agents: false,
        changes: call === 'charger.set' ? 'devices' : 'nothing',
      });
      expect(askerRefusal(call, { who: 'person', role: 'member' }, input)).toBeNull();
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] }, input)).not.toBeNull();
      expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)).not.toBeNull();
    }
  });

  it('is unknown to an older app or an older Home box', () => {
    for (const call of CALLS) {
      const { input } = CHARGER_CALL_EXAMPLES[call];
      for (const [app, box] of [
        [before, HOME_CHARGER_MINOR],
        [HOME_CHARGER_MINOR, before],
      ] as const) {
        expect(readCall('home_box', call, input, app, box)).toEqual({
          ok: false,
          error: { code: 'unknown_call', call },
        });
      }
      expect(readCall('home_box', call, input, HOME_CHARGER_MINOR, HOME_CHARGER_MINOR).ok).toBe(true);
    }
    const energy = homeAnswerOutput('energy', CALL_EXAMPLES.energy.output);
    expect(answerForMinor('energy', energy, before)).toEqual(
      answerForMinor('energy', energy, HOME_CHARGER_MINOR),
    );
  });

  it('reads every example, and refuses a choice that says too little', () => {
    for (const charger of Object.values(CHARGER_EXAMPLES)) {
      expect(HomeCharger.safeParse(charger).error?.issues).toBeUndefined();
    }
    expect(ChargerOutput.safeParse({ charger: null, chargers: [] }).success).toBe(true);
    for (const { call, input, why } of CHARGER_REFUSED) {
      expect(readCall('home_box', call, input, HOME_CHARGER_MINOR, HOME_CHARGER_MINOR), why).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
    }
  });

  it('gives either choices or the reason there are none', () => {
    const none = CHARGER_EXAMPLES.readOnly.control;
    expect(ChargerControl.safeParse(none).success).toBe(true);
    expect(ChargerControl.safeParse({ ...none, blocked: null }).success).toBe(false);
    expect(ChargerControl.safeParse({ ...none, modes: ['off'] }).success).toBe(false);
    expect(ChargerControl.safeParse({ ...waiting.control, mode: null }).success).toBe(false);
    expect(ChargerControl.safeParse({ ...waiting.control, blocked: 'paused' }).success).toBe(false);
    expect(waiting.control.modes).toEqual([...CHARGER_MODES]);
  });

  it('keeps each source’s steps in line with the charge', () => {
    const steps = waiting.charge?.steps;
    if (!steps?.from) throw new Error('the example has steps with sources');
    expect(ChargerSteps.safeParse({ ...steps, from: null }).success).toBe(true);
    expect(
      ChargerSteps.safeParse({ ...steps, from: { ...steps.from, sun: steps.from.sun.slice(1) } }).success,
    ).toBe(false);
    expect(
      ChargerSteps.safeParse({ ...steps, from: null, watts: Array(CHARGER_STEPS_MAX + 1).fill(0) }).success,
    ).toBe(false);
  });
});
