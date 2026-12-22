import { ALARM_PHASES, RuleBody } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeAlarmRulePhases, homeAlarmRuleText, homeAlarmRuleWaits } from './alarmRules';
import {
  homeBlankDo,
  homeBlankIf,
  homeBlankWhen,
  homeNewRuleForm,
  homeRuleFormOf,
  homeRuleInput,
  homeRuleKinds,
} from './ruleForm';

const alarm = [{ id: 'house', name: 'House', modes: ['armed_night', 'armed_away'] as const }];
const choices = {
  rooms: [],
  scenes: [],
  people: [],
  person: () => null,
  device: () => null,
  value: () => null,
  alarm,
};
const body = RuleBody.parse({
  kind: 'steps',
  when: [{ on: 'alarm', partition: 'house', to: 'triggered' }],
  onlyIf: [{ if: 'alarm', partition: 'house', is: ['armed', 'entry'] }],
  do: [{ do: 'alarm', partition: 'house', arm: 'armed_night' }],
  until: null,
});

describe('the alarm in an automation', () => {
  it('holds a routine back in a rehearsal only where the alarm is its one start or it looks at it', () => {
    const rule = (over: Partial<Extract<RuleBody, { kind: 'steps' }>>) =>
      homeAlarmRuleWaits({ ...body, onlyIf: [], ...over } as RuleBody);
    const clock = { on: 'time', at: '22:30' } as never;
    const looks = { if: 'alarm', partition: 'house', is: ['armed'] } as never;
    expect(rule({})).toBe(true);
    expect(rule({ when: [clock] })).toBe(false);
    expect(rule({ when: [...(body as Extract<RuleBody, { kind: 'steps' }>).when, clock] })).toBe(false);
    expect(rule({ when: [clock], onlyIf: [looks] })).toBe(true);
    expect(rule({ when: [clock], onlyIf: [{ if: 'any', of: [looks, looks] } as never] })).toBe(true);
  });

  it('is offered from 2.59 only, and never as a way to turn it off', () => {
    const old = homeRuleKinds(58);
    const now = homeRuleKinds(59);
    for (const part of ['when', 'if', 'ifOne', 'do'] as const) {
      expect(old[part]).not.toContain('alarm');
      expect(now[part]).toContain('alarm');
    }
    expect(homeBlankDo('alarm')).toEqual({ do: 'alarm', partition: null, arm: null });
  });

  it('is kept exactly as the Home box has it', () => {
    const form = homeRuleFormOf({ name: 'Night', body, takesOver: [] });
    const out = homeRuleInput(form as never, { choices, minor: 59 });
    expect(out).toMatchObject({ ok: true, input: { body } });
    expect(homeRuleInput(form as never, { choices, minor: 58 })).toMatchObject({
      ok: false,
      problems: [{ why: 'newer_home' }, { why: 'newer_home' }, { why: 'newer_home' }],
    });
  });

  it('asks for a part, a phase and a mode that part has', () => {
    const form = {
      ...homeNewRuleForm(),
      name: 'Night',
      when: [homeBlankWhen('alarm')],
      onlyIf: [{ ...homeBlankIf('alarm'), partition: 'house', is: [] } as never],
      do: [{ do: 'alarm' as const, partition: 'house', arm: 'armed_home' as const }],
    };
    expect(homeRuleInput(form, { choices, minor: 59 })).toMatchObject({
      ok: false,
      problems: [{ why: 'pick_partition' }, { why: 'pick_phase' }, { why: 'pick_mode' }],
    });
  });

  it('never turns it on from who is home', () => {
    const form = {
      ...homeNewRuleForm(),
      name: 'Gone',
      when: [{ on: 'presence' as const, who: 'everyone', change: 'leaves' as const }],
      do: [{ do: 'alarm' as const, partition: 'house', arm: 'armed_away' as const }],
    };
    expect(homeRuleInput(form, { choices, minor: 59 })).toEqual({
      ok: false,
      problems: [{ at: 'do.0', why: 'arms_from_presence' }],
    });
  });

  it('says every phase in both languages, by the part’s name', () => {
    for (const lang of ['en', 'nl'])
      for (const part of ['when', 'is'] as const)
        expect(homeAlarmRulePhases(part, lang).filter((p) => p.label)).toHaveLength(ALARM_PHASES.length);
    const step = { do: 'alarm', partition: 'house', arm: 'armed_night' } as const;
    expect(homeAlarmRuleText(step, 'en', () => 'House')).toBe('Turn the alarm on (Night) · House');
  });
});
