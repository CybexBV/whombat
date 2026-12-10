/** Home API 2.8: rules extended with mode, presence and phone messages (`notify`), and backward safety for 2.7 askers. */
import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES, PEOPLE, RULE_2_8_EXAMPLES } from '../src/v2/examples.js';
import {
  answerForMinor,
  HOME_API,
  HOME_RULES_MINOR,
  HOME_RULES_PEOPLE_MINOR,
  HomeLiveMessage,
  liveForMinor,
  RuleBody,
  RuleDetail,
  RuleRow,
  RuleRuns,
  readCall,
  ruleBodyMinMinor,
  ruleEditRefusal,
} from '../src/v2/index.js';

describe('Home API 2.8: rules with mode, presence and notify', () => {
  it('parses 2.8 triggers, conditions, steps, runs.notified and person_gone problems', () => {
    expect(HOME_RULES_PEOPLE_MINOR).toBe(8);
    expect(RuleRow.parse(RULE_2_8_EXAMPLES.everyoneLeavesRow)).toEqual(RULE_2_8_EXAMPLES.everyoneLeavesRow);
    expect(RuleDetail.parse(RULE_2_8_EXAMPLES.everyoneLeavesDetail)).toEqual(
      RULE_2_8_EXAMPLES.everyoneLeavesDetail,
    );
    expect(RuleDetail.parse(RULE_2_8_EXAMPLES.nightModeDetail)).toEqual(RULE_2_8_EXAMPLES.nightModeDetail);
    expect(RuleRuns.parse(RULE_2_8_EXAMPLES.runs)).toEqual(RULE_2_8_EXAMPLES.runs);
    expect(HomeLiveMessage.parse(RULE_2_8_EXAMPLES.ruleRanLive)).toEqual(RULE_2_8_EXAMPLES.ruleRanLive);

    // Named-person presence trigger and condition.
    const namedPersonBody = RuleBody.parse({
      kind: 'steps',
      when: [{ on: 'presence', who: PEOPLE.mara.person, change: 'arrives' }],
      onlyIf: [{ if: 'presence', who: PEOPLE.teo.person, is: 'away' }],
      do: [
        {
          do: 'notify',
          to: { people: [PEOPLE.mara.person, PEOPLE.teo.person] },
          title: 'Welcome home',
          says: 'Mara arrived while Teo is away.',
          urgent: true,
        },
      ],
      until: null,
    });
    expect(ruleBodyMinMinor(namedPersonBody)).toBe(8);
  });

  it('identifies rules that need 2.8 and keeps them read-only for older apps', () => {
    const legacyBody = RuleBody.parse(CALL_EXAMPLES['rules.draft'].input.body);
    expect(ruleBodyMinMinor(legacyBody)).toBe(HOME_RULES_MINOR);
    expect(ruleEditRefusal(legacyBody, 7, HOME_API)).toBeNull();

    const body28 = RuleBody.parse(RULE_2_8_EXAMPLES.everyoneLeavesDetail.body);
    expect(ruleBodyMinMinor(body28)).toBe(8);
    expect(ruleEditRefusal(body28, 8, HOME_API)).toBeNull();
    expect(ruleEditRefusal(body28, 7, HOME_API)).toEqual({
      code: 'unsupported_version',
      homeBox: HOME_API,
      whoMustUpdate: 'whombat',
    });

    // A rule using 2.8 inside `any` or `until` also needs 2.8.
    const nestedAny = RuleBody.parse({
      ...legacyBody,
      onlyIf: [
        {
          if: 'any',
          of: [
            { if: 'sun', is: 'down' },
            { if: 'mode', is: ['night'] },
          ],
        },
      ],
    });
    expect(ruleBodyMinMinor(nestedAny)).toBe(8);

    const nestedUntil = RuleBody.parse({
      ...legacyBody,
      until: {
        when: { on: 'mode', to: 'away' },
        do: [{ do: 'notify', to: { everyone: true }, title: 'Done', says: 'All clear.', urgent: false }],
      },
    });
    expect(ruleBodyMinMinor(nestedUntil)).toBe(8);

    // readCall refuses 2.8 rule drafts when either side is below 2.8.
    const draft28 = { name: 'Away', body: body28, takesOver: [] };
    expect(readCall('home_box', 'rules.draft', draft28, 7, 8)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['body'] },
    });
    expect(readCall('home_box', 'rules.draft', draft28, 8, 7).ok).toBe(false);
    expect(readCall('home_box', 'rules.draft', draft28, 8, 8).ok).toBe(true);
  });

  it('scrubs 2.8 rule details, runs and live messages so a 2.7 asker sees nothing new', () => {
    // 1. `rules` list: keeps `says` and `on`, downgrades `lastRun` and `person_gone`.
    const list = {
      rules: [RULE_2_8_EXAMPLES.everyoneLeavesRow, RULE_2_8_EXAMPLES.nightModeDetail],
      total: 2,
      next: null,
    };
    const list27 = answerForMinor('rules', list as never, 7);
    expect(list27.rules[0]?.says).toBe(RULE_2_8_EXAMPLES.everyoneLeavesRow.says);
    expect(list27.rules[0]?.lastRun?.because).toEqual({
      by: 'program',
      reason: 'presence_changed',
      figures: [],
    });
    expect(list27.rules[1]?.problem).toBeNull();

    // 2. `rule` detail: keeps `says` and valid 2.7 body with zero 2.8 words.
    const detail27 = answerForMinor('rule', RULE_2_8_EXAMPLES.everyoneLeavesDetail as never, 7);
    expect(detail27.says).toBe(RULE_2_8_EXAMPLES.everyoneLeavesDetail.says);
    expect(RuleDetail.safeParse(detail27).success).toBe(true);
    expect(ruleBodyMinMinor(detail27.body)).toBe(HOME_RULES_MINOR);
    expect(JSON.stringify(detail27.body)).not.toContain('"notify"');
    expect(JSON.stringify(detail27.body)).not.toContain('"presence"');
    expect(JSON.stringify(detail27.body)).not.toContain('"mode"');

    // A mixed rule keeps its 2.7 steps/conditions in `body` for 2.7 display while dropping 2.8 ones.
    const mixed27 = answerForMinor('rule', RULE_2_8_EXAMPLES.nightModeDetail as never, 7);
    expect(ruleBodyMinMinor(mixed27.body)).toBe(HOME_RULES_MINOR);
    if (mixed27.body.kind === 'steps') {
      expect(mixed27.body.do).toEqual([
        { do: 'set', device: 'living-room-blind-left', control: 'closed', value: 100 },
      ]);
    }

    // 3. `rules.runs`: drops `notified`, downgrades `because` and 2.8 `notMet`.
    const runs27 = answerForMinor('rules.runs', RULE_2_8_EXAMPLES.runs as never, 7);
    expect(RuleRuns.safeParse(runs27).success).toBe(true);
    for (const run of runs27.runs) {
      expect('notified' in run).toBe(false);
    }
    expect(runs27.runs[2]?.notMet).toBeNull();
    // At 2.8 everything stays intact.
    expect(answerForMinor('rules.runs', RULE_2_8_EXAMPLES.runs as never, 8)).toEqual(RULE_2_8_EXAMPLES.runs);

    // 4. `rule_ran` live message: downgrades `because` for 2.7, drops completely for 2.0.
    const live = HomeLiveMessage.parse(RULE_2_8_EXAMPLES.ruleRanLive);
    expect(liveForMinor(live, 8)).toEqual(live);
    expect(liveForMinor(live, 7)).toEqual({
      kind: 'rule_ran',
      rule: RULE_2_8_EXAMPLES.ruleRanLive.rule,
      run: {
        ...RULE_2_8_EXAMPLES.ruleRanLive.run,
        because: { by: 'program', reason: 'presence_changed', figures: [] },
      },
    });
    expect(liveForMinor(live, 0)).toBeNull();
  });
});
