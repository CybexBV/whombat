import { HOME_NATIVE_CONTROL_MINOR, type RuleRow } from '@whombat/home-api/v2';
import { describe, expect, it } from 'vitest';
import {
  homeOwnershipAsk,
  homeOwnershipOwnerOnly,
  homeOwnershipReviewNote,
  homeRuleGroupDoubt,
  homeRuleOwnershipDoubt,
  homeRuleOwnershipView,
  homeTakeOverPausedSpoken,
} from './takeOverOwnership';

const NOW = HOME_NATIVE_CONTROL_MINOR;
const ENTITY = 'automation.evening_lights';

type Row = Pick<RuleRow, 'rule' | 'on' | 'problem' | 'takesOver' | 'group'>;

function row(over: Partial<Row> = {}): Row {
  return {
    rule: 'hr_eveninglightsaaa',
    on: false,
    problem: { problem: 'counterpart', entity: ENTITY, why: 'refused' },
    takesOver: [{ entity: ENTITY, name: 'Evening lights', state: 'on', switched: null }],
    ...over,
  };
}

describe('a Take over Home paused for the owner', () => {
  it('is spoken from 2.46', () => {
    expect(homeTakeOverPausedSpoken(NOW)).toBe(true);
    expect(homeTakeOverPausedSpoken(NOW - 1)).toBe(false);
    expect(homeTakeOverPausedSpoken(null)).toBe(false);
  });

  it('is the counterpart Home showed on a rule that is off, by its name in Home Assistant', () => {
    expect(homeRuleOwnershipDoubt(row(), NOW)).toEqual({
      rule: 'hr_eveninglightsaaa',
      entity: ENTITY,
      name: 'Evening lights',
      why: 'refused',
    });
    // A counterpart the row doesn't list is named by its id.
    expect(homeRuleOwnershipDoubt(row({ takesOver: [] }), NOW)?.name).toBe(ENTITY);
  });

  it('is nothing below 2.46, on a rule that runs, for another problem, or for a hand back', () => {
    expect(homeRuleOwnershipDoubt(row(), NOW - 1)).toBeNull();
    expect(homeRuleOwnershipDoubt(row({ on: true }), NOW)).toBeNull();
    expect(homeRuleOwnershipDoubt(row({ problem: { problem: 'needs_place' } }), NOW)).toBeNull();
    expect(homeRuleOwnershipDoubt(row({ problem: null }), NOW)).toBeNull();
    // Home switched it off itself when it took it over: Home Assistant didn't take it back, which the rule's note says.
    const handedBack = row({
      takesOver: [
        {
          entity: ENTITY,
          name: 'Evening lights',
          state: 'off',
          switched: { to: 'off', at: '2026-12-14T10:00:00+01:00', by: { who: 'person', name: 'Sam' } },
        } as RuleRow['takesOver'][number],
      ],
    });
    expect(homeRuleOwnershipDoubt(handedBack, NOW)).toBeNull();
    expect(
      homeRuleOwnershipDoubt(
        {
          ...handedBack,
          problem: { problem: 'counterpart', entity: ENTITY, why: 'refused', ownerDecides: true },
        },
        NOW,
      )?.entity,
    ).toBe(ENTITY);
  });

  it('is found on any rule that switches with the one switched', () => {
    const rows = [
      row({ rule: 'hr_a', problem: null, group: 'g1' }),
      row({ rule: 'hr_b', group: 'g1' }),
      row({ rule: 'hr_c', group: 'g2' }),
    ];
    expect(homeRuleGroupDoubt(rows, 'hr_a', NOW)?.rule).toBe('hr_b');
    expect(homeRuleGroupDoubt([row({ rule: 'hr_a', problem: null })], 'hr_a', NOW)).toBeNull();
    expect(homeRuleGroupDoubt(rows, 'hr_unknown', NOW)).toBeNull();
  });
});

describe('what it says', () => {
  const doubt = homeRuleOwnershipDoubt(row(), NOW);
  if (!doubt) throw new Error('no doubt');

  it('gives Take over anyway to the owner alone', () => {
    const owner = homeRuleOwnershipView(doubt, 'owner', { locale: 'en' });
    const admin = homeRuleOwnershipView(doubt, 'admin', { locale: 'en' });
    expect(owner.anyway).toBeTruthy();
    expect(admin.anyway).toBeNull();
    expect(owner.text).toBe(admin.text);
    expect(owner.next).not.toBe(admin.next);
    expect(owner.text).toContain('Evening lights');
    expect(homeOwnershipOwnerOnly({ locale: 'en' })).toBeTruthy();
  });

  it('says why for each answer Home Assistant gave, in English and Dutch', () => {
    const whys = ['refused', 'unreachable', 'not_connected', 'not_found'] as const;
    for (const locale of ['en', 'nl']) {
      const texts = whys.map((why) => homeRuleOwnershipView({ ...doubt, why }, 'owner', { locale }).text);
      expect(new Set(texts).size).toBe(whys.length);
      for (const text of texts) expect(text).toContain('Evening lights');
    }
    expect(homeRuleOwnershipView(doubt, 'owner', { locale: 'nl' }).title).not.toBe(
      homeRuleOwnershipView(doubt, 'owner', { locale: 'en' }).title,
    );
  });

  it('asks the owner first, and the review says it again', () => {
    const ask = homeOwnershipAsk(doubt, { locale: 'en' });
    expect(ask.text).toContain('Evening lights');
    expect(ask.anyway).toBe(homeRuleOwnershipView(doubt, 'owner', { locale: 'en' }).anyway);
    expect(ask.keep).toBeTruthy();
    expect(homeOwnershipReviewNote(doubt, { locale: 'nl' })).toContain('Evening lights');
  });
});
