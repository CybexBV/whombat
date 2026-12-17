/**
 * A rule's burst as the apps read it (Home API 2.37, `RuleRow.burst`): which part, how many, the limit and its window,
 * what it means on and off, the repair each reader can make, and that switching on is held back while off never is.
 * A Home box below 2.37 says nothing, and a burst that isn't whole and over its limit is never explained. The rows are
 * invented; the checks read facts (numbers, the part's name, which repair), not whole sentences.
 */
import { answerForMinor, RuleBurst, type RuleRow } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import { homeRuleBurstAllows, homeRuleBurstView, homeRuleBurstWindow, homeRuleBurstWords } from './ruleBurst';
import { homeRuleEditorWords } from './ruleEditor';
import { homeRuleRowView } from './rules';

const STAMP = { at: '2026-12-01T09:00:00+01:00', by: { who: 'person', name: 'Robin Example' } } as const;

function row(fields: Partial<RuleRow> = {}): RuleRow {
  return {
    rule: 'hr_porchwelcomeaaaa',
    name: 'Porch welcome',
    says: 'When the gate opens after dark, every garden light comes on.',
    on: false,
    kind: 'steps',
    rooms: ['garden'],
    sets: ['garden-path.on'],
    takesOver: [],
    lastRun: null,
    problem: null,
    made: STAMP,
    changed: STAMP,
    editable: true,
    ...fields,
  } as RuleRow;
}

const ALL: RuleBurst = { part: 'do', commands: 24, max: 20, windowMs: 1_000, perDevice: false };
const ONE: RuleBurst = { part: 'until_do', commands: 12, max: 10, windowMs: 5_000, perDevice: true };
const owner = { locale: 'en', may: true };
const EN = homeRuleEditorWords('en').rule;

describe('a rule’s burst', () => {
  it('is nothing on a rule within every limit and on a Home box below 2.37', () => {
    expect(homeRuleBurstView(row(), owner)).toBeNull();
    expect(homeRuleBurstAllows(row(), true)).toBe(true);
    // A Home box at 2.37 answering an app at 2.36 leaves it out: the older app shows and blocks nothing.
    const said = answerForMinor('rules', { rules: [row({ burst: ALL })], total: 1, next: null }, 36);
    const heard = said.rules[0] as RuleRow;
    expect(heard.burst).toBeUndefined();
    expect(homeRuleBurstView(heard, owner)).toBeNull();
    expect(homeRuleBurstAllows(heard, true)).toBe(true);
    // At 2.37 it is kept.
    const now = answerForMinor('rule', row({ burst: ALL }) as never, 37) as RuleRow;
    expect(now.burst).toEqual(ALL);
  });

  it('says which part, how many, the limit and the window, and holds the switch back from going on', () => {
    const view = homeRuleBurstView(row({ burst: ALL }), owner);
    expect(view).not.toBeNull();
    if (!view) return;
    expect(view.part).toBe('do');
    expect(view.partName).toBe(EN.do);
    expect(view.perDevice).toBe(false);
    expect(view.over).toContain('24 commands');
    expect(view.over).toContain('1 second');
    expect(view.over).toContain('20');
    expect(view.over).toContain(EN.do);
    expect(view.effect).toBe(homeRuleBurstWords('en').effect.off);
    expect(view.blocked).toBe(homeRuleBurstWords('en').blocked);
    expect(view.offStill).toBeNull();
    expect(view.repair).toBe('edit');
    expect(view.repairSteps).toHaveLength(2);
    expect(view.repairSteps.join(' ')).toContain('20');
    expect(view.spoken).toContain(view.title);
    expect(view.spoken).toContain(view.over);
    expect(homeRuleBurstAllows(row({ burst: ALL }), true)).toBe(false);
    expect(homeRuleBurstAllows(row({ burst: ALL }), false)).toBe(true);
  });

  it('says a rule switched on before the upgrade stays on, stops each run, and may still go off', () => {
    const on = row({ burst: ALL, on: true });
    const view = homeRuleBurstView(on, owner);
    expect(view?.effect).toBe(homeRuleBurstWords('en').effect.onDo);
    expect(view?.blocked).toBeNull();
    expect(view?.offStill).toBe(homeRuleBurstWords('en').offStill);
    expect(view?.spoken).toContain(homeRuleBurstWords('en').offStill);
    expect(homeRuleBurstAllows(on, false)).toBe(true);
    // The row's own note says nothing of it: the burst has its own, so they never repeat each other.
    expect(homeRuleRowView(on, { locale: 'en' }).note).toBeNull();
  });

  it('names the undo part and one device’s limit, and only that part stops while on', () => {
    const view = homeRuleBurstView(row({ burst: ONE, on: true }), owner);
    expect(view?.part).toBe('until_do');
    expect(view?.partName).toBe(EN.until);
    expect(view?.perDevice).toBe(true);
    expect(view?.over).toContain('12 commands');
    expect(view?.over).toContain('5 seconds');
    expect(view?.over).toContain('10');
    expect(view?.effect).toContain(EN.until);
    expect(view?.effect).not.toBe(homeRuleBurstWords('en').effect.onDo);
    expect(view?.over).not.toBe(homeRuleBurstView(row({ burst: { ...ONE, perDevice: false } }), owner)?.over);
  });

  it('offers each reader the repair they can make', () => {
    const locked = homeRuleBurstView(row({ burst: ALL, editable: false }), owner);
    expect(locked?.repair).toBe('replace');
    expect(locked?.repairSteps).toEqual([]);
    expect(locked?.repairLine).toBe(homeRuleBurstWords('en').repair.replaceOff);
    const lockedOn = homeRuleBurstView(row({ burst: ALL, editable: false, on: true }), owner);
    expect(lockedOn?.repairLine).toBe(homeRuleBurstWords('en').repair.replaceOn);
    expect(homeRuleBurstView(row({ burst: ALL, kind: 'program' }), owner)?.repair).toBe('replace');
    // Below 2.14 a Home box never says whether a rule is editable: it is.
    const { editable: _editable, ...older } = row({ burst: ALL });
    expect(homeRuleBurstView(older, owner)?.repair).toBe('edit');
    const member = homeRuleBurstView(row({ burst: ALL, on: true }), { locale: 'en', may: false });
    expect(member?.repair).toBe('ask');
    expect(member?.repairSteps).toEqual([]);
    expect(member?.offStill).toBeNull();
  });

  it('reads in Dutch with Dutch numbers and the editor’s own part names', () => {
    const nl = homeRuleBurstView(row({ burst: { ...ONE, windowMs: 1_500 } }), { locale: 'nl-NL', may: true });
    expect(nl?.partName).toBe(homeRuleEditorWords('nl-NL').rule.until);
    expect(nl?.over).toContain('12 opdrachten');
    expect(nl?.over).toContain('1,5 seconden');
    expect(nl?.title).toBe(homeRuleBurstWords('nl-NL').title);
    expect(nl?.title).not.toBe(homeRuleBurstWords('en').title);
  });

  it('writes the window in whole minutes or seconds where it can, else in seconds with decimals', () => {
    expect(homeRuleBurstWindow(1_000, 'en')).toBe('1 second');
    expect(homeRuleBurstWindow(5_000, 'en')).toBe('5 seconds');
    expect(homeRuleBurstWindow(60_000, 'en')).toBe('1 minute');
    expect(homeRuleBurstWindow(120_000, 'en')).toBe('2 minutes');
    expect(homeRuleBurstWindow(90_000, 'en')).toBe('90 seconds');
    expect(homeRuleBurstWindow(250, 'en')).toBe('0.25 seconds');
    expect(homeRuleBurstWindow(5_000, 'nl-NL')).toBe('5 seconden');
  });

  it('explains nothing it can’t explain truthfully', () => {
    const odd = (burst: unknown) => homeRuleBurstView(row({ burst: burst as RuleBurst }), owner);
    expect(odd({ ...ALL, commands: 20 })).toBeNull();
    expect(odd({ ...ALL, part: 'when' })).toBeNull();
    expect(odd({ ...ALL, windowMs: 0 })).toBeNull();
    expect(odd({ ...ALL, commands: 1.5 })).toBeNull();
    // Every burst the contract allows is one the apps explain.
    for (const burst of [ALL, ONE, { part: 'do', commands: 1, max: 0, windowMs: 1, perDevice: true }])
      expect(homeRuleBurstView(row({ burst: RuleBurst.parse(burst) }), owner)).not.toBeNull();
  });
});
