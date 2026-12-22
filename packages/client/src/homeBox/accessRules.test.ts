import type { RuleBody } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  accessWindowDays,
  accessWindowFits,
  accessWindowOf,
  accessWindowWeekdays,
  homeAccessRuleText,
  homeAccessStepActions,
  homeRuleOpens,
} from './accessRules';
import { homeRuleFormOf, homeRuleInput, homeRuleKinds } from './ruleForm';

const school: Extract<RuleBody, { kind: 'steps' }> = {
  kind: 'steps',
  when: [
    { on: 'time', at: '07:45', days: ['mon', 'tue', 'fri'] },
    { on: 'time', at: '08:15', days: ['wed'] },
  ],
  onlyIf: [],
  do: [{ do: 'access', device: 'driveway-gate', action: 'open' }],
  until: null,
};

describe('an automation on a door', () => {
  it('opens only gates, and never a garage door or a lock', () => {
    expect(homeAccessStepActions('gate')).toContain('open');
    expect(homeAccessStepActions('garage')).toEqual(['close']);
    expect(homeAccessStepActions('lock')).toEqual(['lock']);
  });

  it('starts from a quarter of an hour around its own times, on its own days', () => {
    expect(accessWindowOf(school)).toEqual({ days: [1, 2, 3, 5], from: '07:30', to: '08:30' });
  });

  it('has no window when anything but a time of day starts it', () => {
    expect(
      accessWindowOf({ ...school, when: [...school.when, { on: 'sun', event: 'sunrise', offset: 0 }] }),
    ).toBeNull();
  });

  it('takes a window of at most two hours within a day', () => {
    expect(accessWindowFits({ days: [1], from: '07:00', to: '09:00' })).toBe(true);
    expect(accessWindowFits({ days: [1], from: '07:00', to: '09:01' })).toBe(false);
    expect(accessWindowFits({ days: [1], from: '23:00', to: '00:30' })).toBe(false);
    expect(accessWindowFits({ days: [], from: '07:00', to: '08:00' })).toBe(false);
  });

  it('has every day where the row marks none', () => {
    expect(accessWindowDays([])).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(accessWindowWeekdays([1, 2, 3, 4, 5, 6, 7])).toEqual([]);
    expect(accessWindowDays(accessWindowWeekdays([5, 1]))).toEqual([1, 5]);
  });

  it('says the step with the door’s name, and finds what it opens', () => {
    expect(homeRuleOpens(school)).toEqual(['driveway-gate']);
    const step = { do: 'access', device: 'driveway-gate', action: 'close' } as const;
    expect(homeAccessRuleText(step, 'en', () => 'Driveway gate')).toBe('Close Driveway gate');
    expect(homeAccessRuleText(step, 'en')).toBe('Close driveway-gate');
  });

  it('is offered from 2.55 and kept exactly by the form', () => {
    expect(homeRuleKinds(54).do).not.toContain('access');
    expect(homeRuleKinds(55).do).toContain('access');
    const form = homeRuleFormOf({ name: 'School run', body: school, takesOver: [] });
    if (!form) throw new Error('no form');
    const read = homeRuleInput(form, { minor: 55 });
    expect(read.ok && read.input.body).toMatchObject({ do: school.do });
    expect(homeRuleInput(form, { minor: 54 }).ok).toBe(false);
  });
});
