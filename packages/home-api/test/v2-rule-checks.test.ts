/** Home API 2.14: rule checks, rule groups and rules that can't be changed here (`rule-checks.ts`). */
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, RULE_CHECK_ERRORS, RULE_CHECK_ROWS } from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  errorForMinor,
  HOME_API,
  HOME_CALLS,
  HOME_MESSAGE_MAX_BYTES,
  HOME_RULE_CHECKS_MINOR,
  homeJsonBytes,
  RULE_CHECK_COMPARISONS_MAX,
  RuleCheckDetail,
  RuleRow,
  RulesList,
  readCall,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const ROWS = Object.values(RULE_CHECK_ROWS);

describe('Home API 2.14: rule checks', () => {
  it('only lets the owner acknowledge uncertain control explicitly from 2.45', () => {
    const input = { rule: RULE_CHECK_ROWS.wind.rule, on: true, confirmOwnership: true };
    expect(readCall('home_box', 'rules.switch', input, 44, 45).ok).toBe(false);
    expect(readCall('home_box', 'rules.switch', input, 45, 44).ok).toBe(false);
    expect(readCall('home_box', 'rules.switch', { ...input, on: false }, 45, 45).ok).toBe(false);
    expect(readCall('home_box', 'rules.switch', input, 45, 45)).toMatchObject({ ok: true, input });
    expect(askerRefusal('rules.switch', person('admin'), input)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal('rules.switch', person('owner'), input)).toBeNull();
  });

  it('is 2.14: the check is an admin’s to read, and taking over anyway the owner’s', () => {
    expect(HOME_RULE_CHECKS_MINOR).toBe(14);
    const { input } = CALL_EXAMPLES['rules.check'];
    expect(HOME_CALLS['rules.check'].since).toBe(HOME_RULE_CHECKS_MINOR);
    expect(readCall('home_box', 'rules.check', input, 13, 14).ok).toBe(false);
    expect(readCall('home_box', 'rules.check', input, 14, 14).ok).toBe(true);
    expect(askerRefusal('rules.check', person('member'))).toEqual({ code: 'not_allowed', need: 'admin' });
    expect(askerRefusal('rules.check', person('admin'))).toBeNull();

    const anyway = { rule: RULE_CHECK_ROWS.wind.rule, on: true, anyway: true };
    expect(readCall('home_box', 'rules.switch', anyway, 13, 14)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['anyway'] },
    });
    expect(readCall('home_box', 'rules.switch', anyway, 14, 14).ok).toBe(true);
    expect(askerRefusal('rules.switch', person('admin'), anyway)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal('rules.switch', person('owner'), anyway)).toBeNull();
    expect(askerRefusal('rules.switch', person('admin'), { ...anyway, anyway: false })).toBeNull();
  });

  it('tells an asker at 2.14 each rule’s check, group and whether it can be changed here', () => {
    for (const row of ROWS) expect(RuleRow.parse(row)).toEqual(row);
    const list = RulesList.parse({ rules: ROWS, total: ROWS.length, next: null });
    expect(answerForMinor('rules', list, 14)).toEqual(list);
    const at13 = answerForMinor('rules', list, 13);
    for (const row of at13.rules) {
      expect(row).not.toHaveProperty('editable');
      expect(row).not.toHaveProperty('check');
      expect(row).not.toHaveProperty('group');
    }
    for (const call of ['rules.switch', 'rule', 'rules.save'] as const) {
      const row = { ...CALL_EXAMPLES[call].output, ...RULE_CHECK_ROWS.wind };
      expect(answerForMinor(call, row as never, 14), call).toEqual(row);
      expect(Object.keys(answerForMinor(call, row as never, 13)), call).not.toContain('editable');
    }
  });

  it('answers an older app that would edit a rule it can’t, or take one over before its check, to update', () => {
    for (const error of Object.values(RULE_CHECK_ERRORS)) {
      expect(errorForMinor(error, 14, HOME_API)).toEqual(error);
      expect(errorForMinor(error, 13, HOME_API)).toEqual({
        code: 'unsupported_version',
        homeBox: HOME_API,
        whoMustUpdate: 'whombat',
      });
    }
  });

  it('lists a rule’s comparisons within one message', () => {
    const sentence =
      'Would have closed the living room blinds to 80 % and switched the terrace lights on at 40 %.';
    const detail = RuleCheckDetail.parse({
      ...CALL_EXAMPLES['rules.check'].output,
      comparisons: Array.from({ length: RULE_CHECK_COMPARISONS_MAX }, () => ({
        at: '2026-12-13T18:42:00+01:00',
        home: sentence.repeat(3),
        ha: sentence.repeat(3),
        verdict: 'differ',
      })),
    });
    expect(homeJsonBytes({ ok: true, api: HOME_API, output: detail })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
  });
});
