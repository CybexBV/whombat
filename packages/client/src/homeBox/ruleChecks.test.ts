import type { Proposal, RuleCheck, RuleRow } from '@whombat/home-api/v2';
import { RULE_CHECK_ROWS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  homeMoveAiHolding,
  homeRuleCheckLine,
  homeRuleChecksSpoken,
  homeRuleEditable,
  homeRuleHold,
  homeRuleLockView,
  homeTakeOverAsk,
  homeTakeOverOwnerOnly,
} from './ruleChecks';
import { homeRulesWords } from './rules';

const NOW = new Date('2026-12-14T14:32:00+01:00');
const o = { locale: 'en', now: NOW, timeZone: 'Europe/Amsterdam' };
const hall = RULE_CHECK_ROWS.hall as unknown as RuleRow;
const wind = RULE_CHECK_ROWS.wind as unknown as RuleRow;
const check = (c: Partial<RuleCheck>): RuleCheck => ({
  state: 'waiting',
  matched: 0,
  differed: 0,
  since: '2026-12-07T00:00:00+01:00',
  ...c,
});

describe('a rule’s check', () => {
  it('is spoken from 2.14', () => {
    expect(homeRuleChecksSpoken({ major: 2, minor: 14 })).toBe(true);
    expect(homeRuleChecksSpoken({ major: 2, minor: 13 })).toBe(false);
  });

  it('says on a rule’s page how its check stands while it is off', () => {
    expect(homeRuleCheckLine(hall, o)).toBeTruthy();
    expect(homeRuleCheckLine(wind, o)).toBeTruthy();
    expect(homeRuleCheckLine({ ...wind, on: true }, o)).toBeNull();
    expect(homeRuleCheckLine({ ...wind, check: check({ state: 'unsupported' }) }, o)).toBe(
      homeRulesWords('en').check.line.unsupported,
    );
  });
});

describe('can’t be changed here', () => {
  it('locks only a rule the Home box says the apps can’t show', () => {
    expect(homeRuleEditable(wind)).toBe(false);
    expect(homeRuleEditable(hall)).toBe(true);
    expect(homeRuleEditable({ editable: undefined })).toBe(true);
    expect(homeRuleLockView(wind, o)?.locked).toBeTruthy();
    expect(homeRuleLockView(hall, o)).toBeNull();
  });
});

describe('take over anyway', () => {
  // Still run by Home Assistant: the example's row was switched over once and handed back since.
  const still = {
    ...hall,
    takesOver: hall.takesOver.map((c) => ({ ...c, state: 'on' as const, switched: null })),
  } as RuleRow;
  const nightA = {
    ...still,
    rule: 'hr_nightaaaaaaaaaaa',
    name: 'Good night lights',
    group: 'automation.good_night',
    takesOver: [{ entity: 'automation.good_night', name: 'Good night', state: 'on', switched: null }],
  } as RuleRow;
  const nightB = { ...nightA, rule: 'hr_nightbbbbbbbbbbb', name: 'Good night blinds' } as RuleRow;

  it('asks first, naming the rule that isn’t ready and what goes off', () => {
    const one = homeTakeOverAsk([wind], o);
    expect(one.text).toContain(wind.name);
    const group = homeTakeOverAsk([nightA, { ...nightB, check: check({ matched: 1 }) } as RuleRow], o);
    expect(group.text).toContain(nightB.name);
    expect(group.text).toContain('Good night');
  });
});

describe('a Home box without checks', () => {
  const w = homeRulesWords('en').check;
  const bare = (rule: string, entity: string): RuleRow =>
    ({
      ...hall,
      rule,
      on: false,
      check: undefined,
      group: undefined,
      takesOver: [{ entity, name: entity, state: 'unknown', switched: null }],
    }) as unknown as RuleRow;
  const free = bare('hr_freeaaaaaaaaaaaa', 'automation.free');
  const suggested = bare('hr_suggestedaaaaaa', 'automation.suggested');
  const proposal = (state: Proposal['state'], takesOver: string[]) =>
    ({ kind: 'rule', state, payload: { takesOver } }) as unknown as Proposal;
  const holding = homeMoveAiHolding({
    items: [
      proposal('proposed', ['automation.suggested']),
      proposal('declined', ['automation.declined']),
      proposal('accepted', ['automation.free']),
    ],
  });

  it('holds only what a suggestion nobody accepted names', () => {
    expect([...holding].sort()).toEqual(['automation.declined', 'automation.suggested']);
    expect(homeMoveAiHolding(null).size).toBe(0);
  });

  it('says nothing on the page of a rule without a check that nothing holds', () => {
    expect(homeRuleCheckLine(free, { ...o, holding })).toBeNull();
  });

  it('says a rule waits for the AI move’s suggestion, on its page and when asked', () => {
    expect(homeRuleCheckLine(suggested, { ...o, holding })).toBe(w.line.held);
    expect(homeRuleCheckLine({ ...suggested, on: true }, { ...o, holding })).toBeNull();
    expect(homeRuleHold(suggested, holding)).toBe('suggestion');
    const ask = homeTakeOverAsk([suggested], { ...o, holding });
    expect(ask).toMatchObject({ title: w.dlgHeldTitle, keep: w.dlgHeldKeep, anyway: w.anyway });
    expect(ask.text).toContain(suggested.name);
    expect(ask.text).not.toContain(w.dlgNone.split('{name}')[1]?.trim() ?? '');
  });

  it('says a refused rule nothing suggests waits for a deleted part, and it is the owner’s to take', () => {
    expect(homeRuleHold(free, holding)).toBe('deleted_part');
    expect(homeTakeOverAsk([free], { ...o, holding }).title).toBe(w.dlgHeldTitle);
    expect(homeTakeOverOwnerOnly(free, o)).toBe(w.ownerOnlyHeld);
    expect(homeTakeOverOwnerOnly(wind, o)).toBe(w.ownerOnly);
  });
});
