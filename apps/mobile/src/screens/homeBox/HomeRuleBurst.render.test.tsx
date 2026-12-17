/**
 * A rule's burst on the phone (Home API 2.37, `RuleRow.burst`): an automation's row says what is over and what to do
 * with Edit to fix, its switch can't go on and sends nothing, a rule switched on before the update says each run stops
 * and still switches off, the page's card lists the repair's steps, a member reads who can fix it, a rule that can't be
 * changed here says to make a new one, Dutch reads in Dutch, and a Home box that names no burst (below 2.37) shows
 * nothing and switches as before. The rows are invented; words come from the shared tree.
 */
import {
  type HomeRuleBurstView,
  homeRuleBurstView,
  homeRuleBurstWords,
  NO_RULE_NAMES,
} from '@whombat/client/home-box';
import type { HomeRuleSwitching } from '@whombat/client/home-box-app/react';
import type { ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../../test/render';
import { HomeRuleBurstCard } from './HomeRuleBurst';
import { HomeRuleRow, type HomeRuleRowOptions } from './rules';
import type { RuleRow } from './rulesTypes';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

const B = homeRuleBurstWords('en');
const STAMP = { at: '2026-12-01T09:00:00+01:00', by: { who: 'person', name: 'Robin Example' } } as const;
const ALL = { part: 'do', commands: 24, max: 20, windowMs: 1_000, perDevice: false } as const;
const ONE = { part: 'until_do', commands: 12, max: 10, windowMs: 5_000, perDevice: true } as const;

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

function switching(): HomeRuleSwitching & { set: ReturnType<typeof vi.fn> } {
  return {
    pending: new Map(),
    failed: new Set(),
    error: null,
    checkNeeded: null,
    set: vi.fn(async () => {}),
    clearCheckNeeded: () => {},
    review: null,
    approve: () => {},
    confirm: async () => null,
    cancelReview: () => {},
  } as never;
}

function options(may: boolean, sw: HomeRuleSwitching, locale = 'en'): HomeRuleRowOptions {
  return { names: NO_RULE_NAMES, o: { locale }, may, switching: sw, edit: null, agent: null };
}

/** The switch as drawn: its state, its hint and a press. */
function theSwitch(all: (type: string) => ReactTestInstance[]) {
  const node = all('Pressable').find((n) => n.props.accessibilityRole === 'switch');
  if (!node) throw new Error('no switch');
  return node;
}

const joined = (texts: string[]) => texts.join(' ');

describe('A rule’s burst on the phone', () => {
  it('says what is over on the row, keeps its switch from going on and offers Edit to fix', async () => {
    const sw = switching();
    const onChange = vi.fn();
    const drawn = await renderOnPhone(
      <HomeRuleRow
        row={row({ burst: ALL })}
        first
        options={options(true, sw)}
        onOpen={() => {}}
        onChange={onChange}
      />,
    );
    const text = joined(drawn.texts());
    expect(text).toContain(B.title);
    expect(text).toContain('24 commands');
    expect(text).toContain(B.effect.off);
    const toggle = theSwitch(drawn.all);
    expect(toggle.props.accessibilityState).toMatchObject({ checked: false, disabled: true });
    expect(toggle.props.accessibilityHint).toBe(B.blocked);
    expect(toggle.props.disabled).toBe(true);
    // Even if pressed, it sends nothing: the Home box would refuse it.
    toggle.props.onPress?.({});
    expect(sw.set).not.toHaveBeenCalled();
    // Beside the row's own Edit, the note's Edit to fix, named for what it fixes.
    const fix = drawn.buttons().find((b) => b.label === B.editSpoken.replace('{name}', 'Porch welcome'));
    expect(fix).toBeDefined();
    await fix?.press();
    expect(onChange).toHaveBeenCalledOnce();
    // The note is read whole, as one.
    const note = drawn
      .all('View')
      .find((n) => n.props.accessible && n.props.accessibilityLabel?.startsWith(B.title));
    expect(note?.props.accessibilityLabel).toContain(B.effect.off);
  });

  it('says a rule switched on before the update stays on and stops each run, and still switches it off', async () => {
    const sw = switching();
    const drawn = await renderOnPhone(
      <HomeRuleRow row={row({ burst: ALL, on: true })} first options={options(true, sw)} onOpen={() => {}} />,
    );
    const text = joined(drawn.texts());
    expect(text).toContain(B.effect.onDo);
    expect(text).toContain(B.offStill);
    const toggle = theSwitch(drawn.all);
    expect(toggle.props.accessibilityState).toMatchObject({ checked: true, disabled: false });
    expect(toggle.props.accessibilityHint).toBeUndefined();
    toggle.props.onPress?.({});
    expect(sw.set).toHaveBeenCalledWith('hr_porchwelcomeaaaa', false);
    // Without the app's editor here, no Edit to fix.
    expect(drawn.buttons().some((b) => b.label === B.editSpoken.replace('{name}', 'Porch welcome'))).toBe(
      false,
    );
  });

  it('lists the repair’s steps on the page’s card for the undo part and one device’s limit', async () => {
    const view = homeRuleBurstView(row({ burst: ONE, on: true }), {
      locale: 'en',
      may: true,
    }) as HomeRuleBurstView;
    const onEdit = vi.fn();
    const drawn = await renderOnPhone(
      <HomeRuleBurstCard view={view} name="Porch welcome" locale="en" onEdit={onEdit} />,
    );
    const text = joined(drawn.texts());
    expect(text).toContain('12 commands');
    expect(text).toContain('5 seconds');
    for (const step of view.repairSteps) expect(drawn.texts()).toContain(step);
    expect(view.repairSteps).toHaveLength(2);
    expect(text).toContain(B.repair.note);
    expect(text).toContain(view.partName);
    await drawn
      .buttons()
      .find((b) => b.label === B.editSpoken.replace('{name}', 'Porch welcome'))
      ?.press();
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it('tells a member who can fix it, with no switch and no Edit to fix', async () => {
    const drawn = await renderOnPhone(
      <HomeRuleRow
        row={row({ burst: ALL, on: true })}
        first
        options={options(false, switching())}
        onOpen={() => {}}
        onChange={() => {}}
      />,
    );
    const text = joined(drawn.texts());
    expect(text).toContain(B.repair.ask);
    expect(text).not.toContain(B.offStill);
    expect(drawn.all('Pressable').some((n) => n.props.accessibilityRole === 'switch')).toBe(false);
    expect(drawn.buttons().some((b) => b.label.startsWith(B.edit))).toBe(false);
  });

  it('tells an owner to make a new one when the rule can’t be changed here', async () => {
    const view = homeRuleBurstView(row({ burst: ALL, editable: false }), { locale: 'en', may: true });
    const drawn = await renderOnPhone(
      <HomeRuleBurstCard view={view as HomeRuleBurstView} name="Porch welcome" locale="en" onEdit={null} />,
    );
    expect(drawn.texts()).toContain(B.repair.replaceOff);
    expect(drawn.texts()).not.toContain(B.repair.note);
    expect(drawn.buttons()).toHaveLength(0);
  });

  it('reads in Dutch', async () => {
    const nl = homeRuleBurstWords('nl-NL');
    const drawn = await renderOnPhone(
      <HomeRuleRow
        row={row({ burst: ALL })}
        first
        options={options(true, switching(), 'nl-NL')}
        onOpen={() => {}}
      />,
      { locale: 'nl' },
    );
    const text = joined(drawn.texts());
    expect(text).toContain(nl.title);
    expect(text).toContain('24 opdrachten');
    expect(theSwitch(drawn.all).props.accessibilityHint).toBe(nl.blocked);
  });

  it('shows nothing and switches as before when the Home box names no burst, as below 2.37', async () => {
    const sw = switching();
    const drawn = await renderOnPhone(
      <HomeRuleRow row={row()} first options={options(true, sw)} onOpen={() => {}} />,
    );
    expect(drawn.texts()).not.toContain(B.title);
    const toggle = theSwitch(drawn.all);
    expect(toggle.props.accessibilityState).toMatchObject({ checked: false, disabled: false });
    toggle.props.onPress?.({});
    expect(sw.set).toHaveBeenCalledWith('hr_porchwelcomeaaaa', true);
  });
});
