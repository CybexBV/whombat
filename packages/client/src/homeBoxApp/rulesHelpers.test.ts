/**
 * Counters, numbers without a unit and Bring in's outcomes in the apps (Home API 2.29): which Home box keeps them, the
 * form of a counter and of a number without a unit and back, what each reads and offers by hand, each imported helper
 * and the counts in words, and the automation editor's choices with them. Checked against the contract's examples.
 */
import {
  type ImportedHelperRow,
  ImportedHelpersSummary,
  RulesHelperRow,
  RulesHelperSpec,
} from '@whombat/home-api/v2';
import {
  FAN_LEVEL,
  GUESTS_TONIGHT,
  IMPORTED_HELPER_ROWS,
  IMPORTED_HELPERS_SUMMARY,
  RULES_HELPERS_EXAMPLES,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { homeRuleChoicesIn, homeRuleEditorWords } from '../homeBox/ruleEditor';
import { homeEditorChoices } from '../homeBox/ruleForm';
import { homeRuleWorkshopValues } from '../homeBox/ruleWorkshopChoices';
import { homeRulesHelpersSpoken, importedHelperView, importedSummaryView } from './rulesHelpers';
import {
  helperAboutText,
  helperCounterActs,
  helperCounterTo,
  helperCountTo,
  helperDraftKind,
  helperDraftOf,
  helperDraftSpec,
  helperHand,
  helperKindsOf,
  helperNumberTo,
  helperReadingText,
  helperValues,
  homeWorkshopHelpersWords,
  newHelperDraft,
} from './workshopHelpers';

const en = homeWorkshopHelpersWords('en');
const nl = homeWorkshopHelpersWords('nl-NL');
const guests = RulesHelperRow.parse(GUESTS_TONIGHT);
const fan = RulesHelperRow.parse(FAN_LEVEL);
const NOW = Date.parse('2026-12-16T10:00:00+01:00');

describe('which Home box keeps them', () => {
  it('is Home API 2 from minor 29 only', () => {
    expect(homeRulesHelpersSpoken({ major: 2, minor: 28 })).toBe(false);
    expect(homeRulesHelpersSpoken({ major: 2, minor: 29 })).toBe(true);
    expect(homeRulesHelpersSpoken({ major: 2, minor: 31 })).toBe(true);
    expect(homeRulesHelpersSpoken({ major: 3, minor: 29 })).toBe(false);
    expect(homeRulesHelpersSpoken(null)).toBe(false);
  });

  it('offers a counter as a kind only where the Home box keeps one', () => {
    expect(helperKindsOf('workshop')).not.toContain('counter');
    expect(helperKindsOf('rules')).toContain('counter');
    expect(helperKindsOf('rules').filter((k) => k !== 'counter')).toEqual(helperKindsOf('workshop'));
  });
});

describe('a counter as a form', () => {
  const named = (patch: Partial<ReturnType<typeof newHelperDraft>>) => ({
    ...newHelperDraft('counter'),
    helper: 'guests-tonight',
    name: 'Guests tonight',
    ...patch,
  });

  it('saves whole numbers between a million either way, starting between its ends', () => {
    const ok = helperDraftSpec(
      named({ min: '0', max: '12', step: '1', initial: '0', restore: true }),
      [],
      'rules',
    );
    expect(ok).toEqual({
      ok: true,
      helper: 'guests-tonight',
      name: 'Guests tonight',
      spec: GUESTS_TONIGHT.spec,
    });
    const kept = helperDraftSpec(
      named({ min: '−5', max: '5', step: '2', initial: '1', restore: false }),
      [],
      'rules',
    );
    expect(kept.ok && kept.spec).toEqual({
      kind: 'counter',
      min: -5,
      max: 5,
      step: 2,
      initial: 1,
      restore: false,
    });
  });

  it('says what keeps it from saving, beside the field', () => {
    const problems = (patch: Partial<ReturnType<typeof newHelperDraft>>) => {
      const out = helperDraftSpec(named(patch), [], 'rules');
      return out.ok ? [] : out.problems;
    };
    // A number that isn't whole says so once: its range or start isn't also called wrong.
    expect(problems({ step: '0,5' })).toEqual(['whole']);
    expect(problems({ max: '2000000' })).toEqual(['whole']);
    expect(problems({ initial: '1.5' })).toEqual(['whole']);
    expect(problems({ step: '' })).toEqual(['range']);
    expect(problems({ min: '10', max: '10' })).toContain('range');
    expect(problems({ max: '12', step: '13' })).toContain('range');
    expect(problems({ max: '12', initial: '20' })).toEqual(['initial']);
    expect(problems({ initial: '' })).toEqual(['initial']);
  });

  it('is never one on a Home box below 2.29', () => {
    expect(helperDraftSpec(named({}), [], 'workshop')).toEqual({ ok: false, problems: ['invalid'] });
  });

  it('opens a saved counter as it is and saves it unchanged', () => {
    const d = helperDraftOf(guests);
    expect(d).toMatchObject({ kind: 'counter', min: '0', max: '12', step: '1', initial: '0', restore: true });
    expect(d.revision).toBe(5);
    expect(helperDraftSpec(d, [], 'rules')).toMatchObject({ ok: true, spec: GUESTS_TONIGHT.spec });
  });

  it('starts at 0 when the kind changes to a counter', () => {
    const d = helperDraftKind({ ...newHelperDraft('toggle'), name: 'Guests' }, 'counter');
    expect(d).toMatchObject({ kind: 'counter', initial: '0', name: 'Guests' });
  });
});

describe('a number without a unit as a form', () => {
  it('keeps no unit where the Home box keeps one, and a unit below 2.29', () => {
    const d = { ...newHelperDraft('number'), helper: 'fan', name: 'Fan', max: '5', noUnit: true };
    const rules = helperDraftSpec(d, [], 'rules');
    expect(rules.ok && rules.spec.kind === 'number' && rules.spec.range.unit).toBeNull();
    const older = helperDraftSpec(d, [], 'workshop');
    expect(older.ok && older.spec.kind === 'number' && older.spec.range.unit).toBe('%');
  });

  it('opens a saved one without a unit and saves it unchanged', () => {
    const d = helperDraftOf(fan);
    expect(d.noUnit).toBe(true);
    const back = helperDraftSpec(d, [], 'rules');
    expect(back.ok && RulesHelperSpec.parse(back.spec)).toEqual(FAN_LEVEL.spec);
  });
});

describe('what a counter and a number without a unit read and offer', () => {
  it('reads a whole number and an amount, in the page’s language, without a unit', () => {
    expect(helperReadingText(guests, en, NOW, 'en')).toBe('3');
    expect(helperReadingText({ ...fan, reading: { kind: 'amount', value: 2.5 } }, nl, NOW, 'nl-NL')).toBe(
      '2,5',
    );
    expect(helperReadingText({ ...guests, reading: null }, en, NOW, 'en')).toBe(en.reading.unknown);
  });

  it('says its limits, its start and whether it keeps its count', () => {
    const about = helperAboutText(guests, en, (v) => v, 'en');
    expect(about).toContain('12');
    expect(about).toContain(en.about.counterKeeps);
    const restarts = helperAboutText(
      { spec: { ...GUESTS_TONIGHT.spec, restore: false } },
      en,
      (v) => v,
      'en',
    );
    expect(restarts).not.toContain(en.about.counterKeeps);
    expect(helperAboutText(fan, en, (v) => v, 'en')).not.toMatch(/%/);
  });

  it('counts up, down and back to its start, stopping at its ends', () => {
    expect(helperHand(guests)).toBe('counter');
    expect(helperCounterActs(guests)).toEqual({ down: true, up: true, reset: true });
    expect(helperCounterActs({ ...guests, reading: { kind: 'count', value: 0 } })).toEqual({
      down: false,
      up: true,
      reset: false,
    });
    expect(helperCounterActs({ ...guests, reading: { kind: 'count', value: 12 } }).up).toBe(false);
    expect(helperCounterTo('increment')).toEqual(RULES_HELPERS_EXAMPLES.set.input.to);
  });

  it('is set by hand to a whole number between its ends only', () => {
    expect(helperCountTo(guests, '7')).toEqual({ kind: 'counter', change: { do: 'set', value: 7 } });
    expect(helperCountTo(guests, '2,5')).toBeNull();
    expect(helperCountTo(guests, '13')).toBeNull();
    expect(helperCountTo(fan, '1')).toBeNull();
    expect(helperNumberTo(fan, '3')).toEqual({ kind: 'number', value: 3 });
    expect(helperNumberTo(fan, '6')).toBeNull();
  });

  it('is no value a combined value reads', () => {
    expect(helperValues([guests, fan]).map((v) => v.reads)).toEqual(['count', 'amount']);
  });
});

describe('what Bring in did with each helper', () => {
  const rows = Object.values(IMPORTED_HELPER_ROWS) as unknown as ImportedHelperRow[];
  const names = new Map([['hr_hallmotionaaaaaa', 'Hall light on movement']]);
  const view = (row: ImportedHelperRow, helpers: string[] = ['night-mode', 'hall-timer', 'coffee-cups']) =>
    importedHelperView(row, en, { ruleName: (r) => names.get(r) ?? null, helpers, locale: 'en' });
  const byName = (name: string) => rows.find((r) => r.name === name) as ImportedHelperRow;

  it('says why one wasn’t made, by its fixed code, and offers nothing to change', () => {
    const v = view(byName('Alarm note'));
    expect(v).toMatchObject({
      outcome: 'refused',
      tone: 'problem',
      usable: false,
      value: null,
      change: null,
    });
    expect(v.why).toBe(en.imported.refusals.text_private);
    expect(v.behind).toContain('1');
    expect(v.attention).toBe(true);
  });

  it('names the word the home already uses, never as the imported helper’s', () => {
    const v = view(byName('Guest mode'));
    expect(v.value).toBeNull();
    expect(v.why).toContain('helper.guest-mode');
    expect(v.change).toBeNull();
  });

  it('says what keeps a kept helper’s automations on Home Assistant, and lets it be changed', () => {
    const v = view(byName('Night mode'));
    expect(v).toMatchObject({ outcome: 'kept_live', tone: 'problem', change: 'night-mode', attention: true });
    expect(v.why).toBe(en.imported.conflict);
    expect(v.blocked).toContain(en.imported.blocks.needs_changed);
    expect(v.rules).toEqual([{ rule: 'hr_hallmotionaaaaaa', name: 'Hall light on movement' }]);
  });

  it('lets a usable helper be changed only while the home has it', () => {
    expect(view(byName('Hall timer'))).toMatchObject({ tone: 'ok', usable: true, change: 'hall-timer' });
    expect(view(byName('Hall timer'), []).change).toBeNull();
    const withRules = view(byName('Doorbell rings'));
    expect(withRules).toMatchObject({
      value: null,
      change: null,
      why: en.imported.withRules,
      attention: false,
    });
  });

  it('names a rule it doesn’t know as gone, and counts the rest', () => {
    const v = view({ ...byName('Night mode'), rules: ['hr_somethingelseaa'], rulesMore: 2 });
    expect(v.rules[0]?.name).toBe(en.imported.gone);
    expect(v.rulesMore).toContain('2');
  });

  it('shows Home’s references, names and words only', () => {
    // A row carries no Home Assistant id or text; the words built from it show none of its references either.
    for (const row of rows) {
      const shown = Object.values(view(row))
        .filter((x) => typeof x === 'string')
        .join(' ');
      expect(shown.replace(row.ref, '')).not.toMatch(/ih_|input_text|input_boolean|counter\./);
    }
  });

  it('counts each outcome that happened, and how many need a person', () => {
    const s = importedSummaryView(ImportedHelpersSummary.parse(IMPORTED_HELPERS_SUMMARY), en, {
      locale: 'en',
    });
    expect(s.readable).toBe(true);
    expect(s.attention).toBe(4);
    expect(s.attentionText).toContain('4');
    expect(s.counts.map((c) => c.outcome)).toEqual([
      'installed',
      'with_rules',
      'kept_owner_edit',
      'kept_live',
      'word_taken',
      'refused',
    ]);
    expect(s.at).toContain('2026');
  });

  it('counts nothing while the record can’t be read', () => {
    const out = RULES_HELPERS_EXAMPLES.unreadable.output;
    const s = importedSummaryView(ImportedHelpersSummary.parse(out.summary), nl, { locale: 'nl-NL' });
    expect(s).toMatchObject({ readable: false, at: null, counts: [], attentionText: nl.imported.calm });
  });
});

describe('in the automation editor', () => {
  const values = homeRuleWorkshopValues([guests, fan], []);

  it('reads a counter and a number without a unit as numbers with no unit to show', () => {
    const [count, amount] = values.helpers;
    expect(count).toMatchObject({ kind: 'counter', reads: { kind: 'number', unit: '' } });
    expect(count?.range).toMatchObject({ kind: 'number', min: 0, max: 12, step: 1, unit: '' });
    expect(count?.reading).toMatchObject({ kind: 'number', value: 3, unit: '' });
    expect(amount?.range).toMatchObject({ kind: 'number', min: 0, max: 5, step: 1, unit: '' });
  });

  it('offers both to a start, a condition and a step', () => {
    const choices = homeRuleChoicesIn(homeEditorChoices([]), values, homeRuleEditorWords('en'));
    for (const use of ['when', 'read', 'set'] as const) {
      const ids = choices.more?.[use].flatMap((room) =>
        room.devices.flatMap((d) => d.values.map((v) => v.id)),
      );
      expect(ids).toEqual(['helper.guests-tonight', 'helper.bathroom-fan-level']);
    }
  });
});
