/**
 * Older automations on a device in House (docs/decisions/house-moving.md): the `house` trigger's matching and the
 * capabilities live automations follow, the trigger's and the step's words in English and Dutch, and what validation
 * takes.
 */
import { describe, expect, it } from 'vitest';
import { EVENT_TYPES } from '../domain/audit.js';
import type { HouseStep, HouseTrigger } from '../domain/automation.js';
import {
  HOUSE_STATE_CHANGED,
  HouseStateChanged,
  houseChangeSummary,
  houseListenedOf,
  houseNumberWords,
  houseStateKey,
  houseStateTriggerMatches,
  houseStateWords,
  houseStepDoneText,
  houseStepProblemText,
  houseStepText,
  houseWhenText,
  startedByHouse,
} from './house.js';
import { validateDefinition } from './validate.js';

const DEVICE = 'hdv_lamp01';
const CAP = 'hcp_lamp01';

const trigger = (
  t: Partial<HouseTrigger['trigger']> = {},
  deviceName = 'Living room lamp',
): HouseTrigger => ({
  kind: 'house',
  deviceName,
  trigger: { kind: 'state', deviceId: DEVICE, capabilityId: CAP, to: 'on', ...t },
});

const step = (command: 'turn_on' | 'turn_off'): HouseStep =>
  ({
    id: 's1',
    kind: 'house',
    deviceName: 'Living room lamp',
    step: {
      kind: 'capability',
      deviceId: DEVICE,
      capabilityId: CAP,
      command: { kind: command },
      onError: 'continue',
    },
  }) as HouseStep;

const facts = (from: string | null, to: string, capabilityId = CAP) => ({
  kind: 'house' as const,
  deviceId: DEVICE,
  capabilityId,
  from,
  to,
  changedAt: null,
});

describe('house trigger', () => {
  it('fires on its device and capability going to its state, from its state when it names one', () => {
    expect(houseStateTriggerMatches(trigger(), facts('off', 'on'))).toBe(true);
    expect(houseStateTriggerMatches(trigger(), facts('off', 'ON'))).toBe(true);
    expect(houseStateTriggerMatches(trigger(), facts('on', 'off'))).toBe(false);
    expect(houseStateTriggerMatches(trigger(), facts('off', 'on', 'hcp_other'))).toBe(false);
    expect(houseStateTriggerMatches(trigger({ from: 'unavailable' }), facts('off', 'on'))).toBe(false);
    expect(houseStateTriggerMatches(trigger({ from: 'off' }), facts('off', 'on'))).toBe(true);
    // Not a change: the same state again.
    expect(houseStateTriggerMatches(trigger(), facts('on', 'on'))).toBe(false);
  });

  it('compares numbers as numbers: a power of 0.0 is the trigger’s 0', () => {
    expect(houseStateKey('0.0')).toBe(houseStateKey('0'));
    expect(houseStateKey(' 12.50 ')).toBe('12.5');
    expect(houseStateKey('-0')).toBe('0');
    expect(houseStateKey(' ON ')).toBe('on');
    expect(houseStateKey('1e3')).toBe('1000');
    expect(houseStateKey('v1.2')).toBe('v1.2');
    expect(houseStateTriggerMatches(trigger({ to: '0' }), facts('1500.0', '0.0'))).toBe(true);
    expect(houseStateTriggerMatches(trigger({ to: '0' }), facts('0', '0.00'))).toBe(false);
  });

  it('lists the capabilities and states live definitions follow, and ignores what isn’t a house trigger', () => {
    const listened = houseListenedOf([
      { triggers: [trigger(), { kind: 'manual' }] },
      { triggers: [trigger({ capabilityId: 'hcp_lamp02', to: '0.0', from: 'ON' })] },
      { triggers: 'nonsense' },
      null,
    ]);
    const caps = listened.get(DEVICE);
    expect([...(caps?.keys() ?? [])].sort()).toEqual([CAP, 'hcp_lamp02']);
    expect([...(caps?.get(CAP) ?? [])]).toEqual(['on']);
    expect([...(caps?.get('hcp_lamp02') ?? [])].sort()).toEqual(['0', 'on']);
    expect(startedByHouse({ triggers: [trigger()] })).toBe(true);
    expect(startedByHouse({ triggers: [{ kind: 'manual' }] })).toBe(false);
  });

  it('is a known signed event with ids and states only', () => {
    expect(EVENT_TYPES[HOUSE_STATE_CHANGED]).toBe('System');
    const ok = HouseStateChanged.safeParse({
      houseId: 'hse_home01',
      deviceId: DEVICE,
      capabilityId: CAP,
      name: 'Living room lamp',
      from: 'off',
      to: 'on',
      changedAt: 1_700_000_000_000,
    });
    expect(ok.success).toBe(true);
  });

  it('says what starts it and what happened in both languages, naming the device', () => {
    for (const locale of ['en', 'nl']) {
      expect(houseWhenText(trigger(), locale)).toContain('Living room lamp');
      expect(houseWhenText(trigger({ forSeconds: 600 }), locale)).toContain('10');
      expect(houseChangeSummary({ name: 'Living room lamp', to: 'on' }, locale)).toContain(
        'Living room lamp',
      );
    }
    expect(houseWhenText(trigger(), 'en')).not.toBe(houseWhenText(trigger(), 'nl'));
  });

  it('says a state in the viewer’s words, and a number as their language writes it', () => {
    const door = trigger({ to: 'unlocked' }, 'Voordeur');
    expect(houseWhenText(door, 'en')).toContain('is unlocked');
    expect(houseWhenText(door, 'nl')).not.toContain('unlocked');
    expect(houseStateWords('unlocked', 'nl')).not.toBe('unlocked');
    expect(houseStateWords('Locked', 'en')).toBe('locked');
    expect(houseStateWords('heat_pump_mode_7', 'nl')).toBe('heat_pump_mode_7');
    expect(houseStateWords('21.5', 'nl')).toBe('21,5');
    expect(houseNumberWords(21.5, 'en')).toBe('21.5');
    expect(houseNumberWords(1250, 'nl')).toBe('1250');
    const turned = trigger({ from: 'locked', to: 'unlocked' }, 'Voordeur');
    expect(houseWhenText(turned, 'nl')).toContain(houseStateWords('locked', 'nl'));
    expect(houseWhenText(turned, 'nl')).toContain(houseStateWords('unlocked', 'nl'));
  });
});

describe('house step', () => {
  it('says what it does and did, and why it didn’t, in both languages', () => {
    for (const locale of ['en', 'nl']) {
      for (const text of [
        houseStepText(step('turn_on'), locale),
        houseStepDoneText(step('turn_off'), locale),
        houseStepProblemText('try', step('turn_on'), locale),
        houseStepProblemText('not_answering', step('turn_on'), locale),
      ])
        expect(text).toContain('Living room lamp');
    }
    expect(houseStepText(step('turn_on'), 'en')).not.toBe(houseStepText(step('turn_off'), 'en'));
    expect(houseStepProblemText('owner_only', step('turn_on'), 'nl')).not.toBe(
      houseStepProblemText('owner_only', step('turn_on'), 'en'),
    );
  });
});

describe('validation', () => {
  const definition = (triggers: unknown[], steps: unknown[] = [step('turn_on')]) => ({
    version: 1,
    conversationId: 'cnv_chat',
    triggers,
    steps,
  });

  it('takes a moved trigger and an on/off step', () => {
    const res = validateDefinition(definition([trigger()]));
    expect(res.problems).toEqual([]);
  });

  it('refuses an attribute, a change to the same state and a step that does more than switch', () => {
    expect(validateDefinition(definition([trigger({ attribute: 'on' })])).ok).toBe(false);
    expect(validateDefinition(definition([trigger({ from: 'on' })])).ok).toBe(false);
    const dim = {
      ...step('turn_on'),
      step: { ...step('turn_on').step, command: { kind: 'set_brightness', brightness: 40 } },
    };
    expect(validateDefinition(definition([trigger()], [dim])).ok).toBe(false);
  });
});
