import type { Proposal, RuleCheck, RuleComparison, RuleRow } from '@whombat/home-api/v2';
import { RULE_CHECK_CALL_EXAMPLES, RULE_CHECK_ROWS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import {
  homeMoveAiHolding,
  homeRuleCheckLine,
  homeRuleChecksSpoken,
  homeRuleCheckView,
  homeRuleEditable,
  homeRuleHold,
  homeRuleLockView,
  homeTakeOverAsk,
  homeTakeOverOwnerOnly,
  homeTakeOverView,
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

  it('counts matches and differences, with since when', () => {
    const v = homeRuleCheckView(hall.check as RuleCheck, o);
    expect(v.chips).toEqual([{ tone: 'ok', icon: 'check', label: 'Matched 4 times' }]);
    expect(v.since).toContain('7 December');
    expect(v.last).toBeNull();
  });

  it('waits, and a quiet week is never a match', () => {
    const v = homeRuleCheckView(wind.check as RuleCheck, o);
    expect(v.chips.map((c) => c.icon)).toEqual(['clock']);
    expect(v.needs).toContain('3');
    expect(v.since).toBeNull();
    expect(homeRuleCheckLine(wind, o)).toBeTruthy();
    expect(homeRuleCheckLine({ ...wind, on: true }, o)).toBeNull();
  });

  it('shows the last comparison that differed, from rules.check', () => {
    const differed: RuleComparison = {
      at: '2026-12-10T18:30:00+01:00',
      home: 'Would have set the kitchen to Dinner.',
      ha: 'Set the kitchen to Dinner and turned on the hood light.',
      verdict: 'differ',
    };
    const comparisons: RuleComparison[] = [
      ...RULE_CHECK_CALL_EXAMPLES['rules.check'].output.comparisons,
      differed,
    ];
    const v = homeRuleCheckView(check({ state: 'different', matched: 3, differed: 1 }), {
      ...o,
      comparisons,
    });
    expect(v.chips.map((c) => c.tone)).toEqual(['ok', 'warn']);
    expect(v.last?.home).toBe(differed.home);
    expect(v.last?.when).toContain('10 December');
    expect(v.last?.when).toContain('18:30');
  });

  it('says what it can’t check', () => {
    expect(homeRuleCheckView(check({ state: 'unsupported' }), o).chips[0]?.icon).toBe('info');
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

describe('take over', () => {
  // Still run by Home Assistant: the example's row was switched over once and handed back since.
  const still = {
    ...hall,
    takesOver: hall.takesOver.map((c) => ({ ...c, state: 'on' as const, switched: null })),
  } as RuleRow;
  const ready = { ...still, rule: 'hr_readyaaaaaaaaaaa' } as RuleRow;
  const nightA = {
    ...still,
    rule: 'hr_nightaaaaaaaaaaa',
    name: 'Good night lights',
    group: 'automation.good_night',
    takesOver: [{ entity: 'automation.good_night', name: 'Good night', state: 'on', switched: null }],
  } as RuleRow;
  const nightB = { ...nightA, rule: 'hr_nightbbbbbbbbbbb', name: 'Good night blinds' } as RuleRow;
  const differs = {
    ...still,
    rule: 'hr_differsaaaaaaaaa',
    check: check({ state: 'different', matched: 3, differed: 1 }),
  } as RuleRow;
  const cant = { ...still, rule: 'hr_cantaaaaaaaaaaaa', check: check({ state: 'unsupported' }) } as RuleRow;
  const on = { ...still, rule: 'hr_onaaaaaaaaaaaaaa', on: true } as RuleRow;
  const rules = [ready, nightA, nightB, wind, differs, cant, on];

  it('meters the rules waiting to take over by their check', () => {
    const v = homeTakeOverView(rules, { ...o, role: 'owner' });
    expect(v.meter.parts.map((p) => [p.key, p.count])).toEqual([
      ['ready', 3],
      ['waiting', 1],
      ['different', 1],
      ['cant', 1],
    ]);
    expect(v.rules.has(on.rule)).toBe(false);
    expect(v.sections.map((s) => s.section)).toEqual(['ready', 'checking', 'cant']);
  });

  it('takes a group over together, and a ready one with Take over', () => {
    const v = homeTakeOverView(rules, { ...o, role: 'admin' });
    const readySec = v.sections.find((s) => s.section === 'ready');
    const group = readySec?.entries.find((e) => e.type === 'group');
    expect(group?.type === 'group' && group.rows.map((r) => r.rule.name)).toEqual([
      'Good night blinds',
      'Good night lights',
    ]);
    expect(group?.type === 'group' && group.name).toBe('Good night');
    expect(group?.action).toEqual({ label: 'Take both over', anyway: false });
    expect(readySec?.title).toContain('3');
  });

  it('leaves Take over anyway to the owner', () => {
    const owner = homeTakeOverView(rules, { ...o, role: 'owner' }).sections.find(
      (s) => s.section === 'checking',
    );
    expect(owner?.entries.every((e) => e.action?.anyway === true && e.ownerOnly === null)).toBe(true);
    const admin = homeTakeOverView(rules, { ...o, role: 'admin' }).sections.find(
      (s) => s.section === 'checking',
    );
    expect(admin?.entries.every((e) => e.action === null && e.ownerOnly !== null)).toBe(true);
    const member = homeTakeOverView(rules, { ...o, role: 'member' }).sections.find(
      (s) => s.section === 'checking',
    );
    expect(member?.entries.every((e) => e.action === null && e.ownerOnly === null)).toBe(true);
  });

  it('a group waits while one of its rules does', () => {
    const v = homeTakeOverView([nightA, { ...nightB, check: check({ matched: 1 }) } as RuleRow], {
      ...o,
      role: 'owner',
    });
    expect(v.sections.map((s) => s.section)).toEqual(['checking']);
  });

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

  it('counts a rule without a check as ready: nothing waits on the Take over page', () => {
    const v = homeTakeOverView([free, suggested], { ...o, role: 'owner' });
    expect(v.rules.size).toBe(0);
    expect(v.sections).toEqual([]);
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
