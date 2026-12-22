import type { RuleBody } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  accessWindowDays,
  accessWindowFits,
  accessWindowOf,
  accessWindowWeekdays,
  homeAccessRefused,
  homeAccessRuleText,
  homeAccessStepActions,
  homeNoDoor,
  homeRuleOpens,
  homeStepKinds,
} from './accessRules';
import { homeBlankWhen, homeRuleFormOf, homeRuleInput, homeRuleKinds } from './ruleForm';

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

describe('where no step may move a door', () => {
  const close: typeof school = {
    ...school,
    do: [{ do: 'access', device: 'driveway-gate', action: 'close' }],
  };
  const left = { on: 'presence', who: 'everyone', change: 'leaves' } as const;
  const home = { if: 'presence', who: 'anyone', is: 'home' } as const;
  const dark = { if: 'time', after: '20:00', before: '06:00' } as const;
  const answered = { on: 'alert_answer', incident: 'open', action: 'close' } as const;
  const later: typeof school = {
    ...school,
    do: [{ do: 'wait', minutes: 1 }] as never,
    until: { when: { on: 'time', at: '22:00' }, do: close.do } as never,
  };

  it('is on who is home, as a start or a condition, on an answer, and in what it undoes later', () => {
    expect(homeNoDoor(close)).toBeNull();
    expect(homeNoDoor({ ...close, when: [...close.when, left] })).toBe('door_presence');
    expect(homeNoDoor({ ...close, onlyIf: [home] })).toBe('door_presence');
    expect(homeNoDoor({ ...close, onlyIf: [{ if: 'any', of: [dark, home] }] })).toBe('door_presence');
    expect(homeNoDoor({ ...close, onlyIf: [dark] })).toBeNull();
    expect(homeNoDoor({ ...close, when: [answered] })).toBe('door_answer');
    expect(homeNoDoor(close, true)).toBe('door_later');
  });

  it('is refused at the step itself, and so is one that doesn’t fit the door', () => {
    expect(homeAccessRefused(close)).toBeNull();
    expect(homeAccessRefused({ ...close, when: [left] })).toBe('body.do.0.do');
    expect(homeAccessRefused(later)).toBe('body.until.do.0.do');
    expect(homeAccessRefused(close, () => 'action')).toBe('body.do.0.action');
  });

  it('isn’t offered there, but a step that is one already keeps its name', () => {
    const kinds = homeRuleKinds(55).do;
    expect(homeStepKinds(kinds, null, 'set')).toContain('access');
    expect(homeStepKinds(kinds, 'door_presence', 'set')).not.toContain('access');
    expect(homeStepKinds(kinds, 'door_presence', 'access')).toContain('access');
  });

  it('says so at the step, before anything is asked of Home', () => {
    const form = homeRuleFormOf({ name: 'Close up', body: close, takesOver: [] });
    if (!form) throw new Error('no form');
    expect(homeRuleInput(form, { minor: 55 }).ok).toBe(true);
    expect(homeRuleInput({ ...form, when: [homeBlankWhen('presence')] }, { minor: 55 })).toEqual({
      ok: false,
      problems: [{ at: 'do.0', why: 'door_presence' }],
    });
    const undo = { when: homeBlankWhen('time'), do: form.do };
    const read = homeRuleInput({ ...form, do: form.do, until: undo }, { minor: 55 });
    expect(read.ok ? [] : read.problems).toContainEqual({ at: 'until.do.0', why: 'door_later' });
  });
});
