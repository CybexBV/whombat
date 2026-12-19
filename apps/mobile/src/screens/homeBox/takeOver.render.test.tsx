/**
 * A Take over Home Assistant didn't confirm, on the phone (Home API 2.46): the automation's row says why Home left it
 * off and what to check in Home Assistant first, in place of the note that Home keeps trying; the owner alone gets
 * Take over anyway, which asks first and then opens the review; an admin hears it is the owner's; a member reads why
 * without a way out; a Home box below 2.46 shows its note as before. The rows are invented; words come from the shared
 * tree.
 */
import { homeRulesWords, NO_RULE_NAMES } from '@whombat/client/home-box';
import {
  HOME_NATIVE_CONTROL_MINOR,
  type HomeRuleOwnershipNeeded,
  type HomeRuleSwitching,
  homeRuleOwnershipDoubt,
  homeRuleOwnershipView,
} from '@whombat/client/home-box-app/react';
import { Alert, type AlertButton } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { homeFill } from '../../data/homeSection';
import { renderOnPhone } from '../../test/render';
import { HomeRuleRow, type HomeRuleRowOptions } from './rules';
import type { RuleRow } from './rulesTypes';
import { askOwnershipAnyway } from './takeOver';

vi.mock('../../ui/haptics', () => ({ haptic: vi.fn() }));

afterEach(() => vi.restoreAllMocks());

const R = homeRulesWords('en');
const STAMP = { at: '2026-12-01T09:00:00+01:00', by: 'Robin Example' } as const;
const ENTITY = 'automation.evening_lights';
// What the rule's note said below 2.46: Home Assistant should run it again, and Home keeps trying.
const KEEPS_TRYING = homeFill(R.note.counterpart.refused, { name: 'Evening lights (HA)' });

function row(fields: Partial<RuleRow> = {}): RuleRow {
  return {
    rule: 'hr_eveninglightsaaa',
    name: 'Evening lights',
    says: 'At sunset the living room lights come on.',
    on: false,
    kind: 'steps',
    rooms: ['living'],
    sets: ['living-lamp.on'],
    takesOver: [{ entity: ENTITY, name: 'Evening lights (HA)', state: 'on', switched: null }],
    lastRun: null,
    problem: { problem: 'counterpart', entity: ENTITY, why: 'refused' },
    made: STAMP,
    changed: STAMP,
    editable: true,
    ...fields,
  };
}

function switching() {
  return {
    pending: new Map(),
    failed: new Set(),
    error: null,
    checkNeeded: null,
    ownershipNeeded: null,
    set: vi.fn<HomeRuleSwitching['set']>(async () => {}),
    askOwnership: vi.fn<HomeRuleSwitching['askOwnership']>(),
    clearOwnershipNeeded: vi.fn<() => void>(),
    clearCheckNeeded: () => {},
    review: null,
    approve: () => {},
    confirm: async () => null,
    cancelReview: () => {},
  } satisfies HomeRuleSwitching;
}

function options(
  sw: HomeRuleSwitching,
  fields: { may?: boolean; role?: string; minor?: number; locale?: string } = {},
): HomeRuleRowOptions {
  return {
    names: NO_RULE_NAMES,
    o: { locale: fields.locale ?? 'en' },
    may: fields.may ?? true,
    switching: sw,
    edit: null,
    agent: null,
    minor: fields.minor ?? HOME_NATIVE_CONTROL_MINOR,
    role: fields.role ?? 'owner',
  };
}

const joined = (texts: string[]) => texts.join(' ');

describe('A Take over Home paused, on the phone', () => {
  it('says why on the row, and gives the owner Take over anyway, which asks first', async () => {
    const sw = switching();
    const drawn = await renderOnPhone(
      <HomeRuleRow row={row()} first options={options(sw)} onOpen={() => {}} />,
    );
    const text = joined(drawn.texts());
    expect(text).toContain(R.ownership.title);
    expect(text).toContain('Evening lights (HA)');
    expect(text).toContain(R.ownership.next);
    // Not the note that Home keeps trying by itself.
    expect(text).not.toContain(KEEPS_TRYING);
    const anyway = drawn.buttons().find((b) => b.label === R.ownership.anyway);
    expect(anyway).toBeDefined();
    await anyway?.press();
    expect(sw.askOwnership).toHaveBeenCalledWith('hr_eveninglightsaaa');
    expect(sw.set).not.toHaveBeenCalled();
  });

  it('tells an admin it is the owner’s, a member only why, and Dutch in Dutch', async () => {
    const sw = switching();
    const admin = await renderOnPhone(
      <HomeRuleRow row={row()} first options={options(sw, { role: 'admin' })} onOpen={() => {}} />,
    );
    expect(joined(admin.texts())).toContain(R.ownership.nextAdmin);
    expect(admin.buttons().some((b) => b.label === R.ownership.anyway)).toBe(false);
    const member = await renderOnPhone(
      <HomeRuleRow
        row={row()}
        first
        options={options(sw, { may: false, role: 'member' })}
        onOpen={() => {}}
      />,
    );
    const said = joined(member.texts());
    expect(said).toContain(R.ownership.title);
    expect(said).not.toContain(R.ownership.nextAdmin);
    expect(said).not.toContain(R.ownership.next);
    const doubt = homeRuleOwnershipDoubt(row(), HOME_NATIVE_CONTROL_MINOR);
    if (!doubt) throw new Error('no doubt');
    const dutch = await renderOnPhone(
      <HomeRuleRow row={row()} first options={options(sw, { locale: 'nl' })} onOpen={() => {}} />,
      { locale: 'nl' },
    );
    expect(joined(dutch.texts())).toContain(homeRuleOwnershipView(doubt, 'owner', { locale: 'nl' }).title);
  });

  it('below 2.46 shows the rule’s note as before', async () => {
    const sw = switching();
    const drawn = await renderOnPhone(
      <HomeRuleRow
        row={row()}
        first
        options={options(sw, { minor: HOME_NATIVE_CONTROL_MINOR - 1 })}
        onOpen={() => {}}
      />,
    );
    const text = joined(drawn.texts());
    expect(text).toContain(KEEPS_TRYING);
    expect(text).not.toContain(R.ownership.title);
    expect(drawn.buttons().some((b) => b.label === R.ownership.anyway)).toBe(false);
  });

  it('asks the owner, and yes says both yeses it has to the switch', () => {
    const sw = switching();
    const alert = vi.spyOn(Alert, 'alert').mockImplementation(() => {});
    const doubt = homeRuleOwnershipDoubt(row(), HOME_NATIVE_CONTROL_MINOR);
    if (!doubt) throw new Error('no doubt');
    const need: HomeRuleOwnershipNeeded = { ...doubt, asked: 'hr_eveninglightsaaa', check: true };
    askOwnershipAnyway(need, sw, { locale: 'en' });
    expect(alert).toHaveBeenCalledOnce();
    const [title, , buttons] = (alert.mock.calls[0] ?? []) as [string?, string?, AlertButton[]?];
    expect(title).toBe(R.ownership.dlgTitle);
    const keep = buttons?.find((b) => b.text === R.ownership.dlgKeep);
    keep?.onPress?.();
    expect(sw.set).not.toHaveBeenCalled();
    expect(sw.clearOwnershipNeeded).toHaveBeenCalledOnce();
    const yes = buttons?.find((b) => b.text === R.ownership.anyway);
    yes?.onPress?.();
    expect(sw.set).toHaveBeenCalledWith('hr_eveninglightsaaa', true, { check: true, ownership: true });
  });
});
