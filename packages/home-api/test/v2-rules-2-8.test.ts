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
  RuleDraft,
  RuleRow,
  RuleRuns,
  RulesList,
  readCall,
  ruleBodyMinMinor,
  ruleEditRefusal,
  SceneApplyOutput,
  SceneDraft,
  SceneRow,
  ScenesList,
  sceneEditRefusal,
  UNITS_BEFORE_2_8,
} from '../src/v2/index.js';

const UNITS_2_7 = new Set<string>(UNITS_BEFORE_2_8);

/** Verifies no 2.8 colour control value, colour reading, or 2.8 unit (`K`, `m³`) remains anywhere in a 2.7 answer. */
function expectNo28ColourOrReading(value: unknown, path = '$'): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      expectNo28ColourOrReading(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (!value || typeof value !== 'object') return;
  const obj = value as Record<string, unknown>;
  expect(obj.kind, `${path}.kind`).not.toBe('colour');
  if (obj.kind === 'number' && typeof obj.unit === 'string') {
    expect(UNITS_2_7.has(obj.unit), `${path}.unit=${obj.unit}`).toBe(true);
  }
  if (
    obj.do === 'set' ||
    (typeof obj.device === 'string' && typeof obj.control === 'string' && 'value' in obj)
  ) {
    expect(typeof obj.value, `${path}.value`).not.toBe('object');
  }
  for (const [k, v] of Object.entries(obj)) {
    expectNo28ColourOrReading(v, `${path}.${k}`);
  }
}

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

  it('treats colour set steps (in do and until.do) as 2.8 so 2.7 askers cannot save over them', () => {
    const colourStep = {
      do: 'set' as const,
      device: 'hue-living-lamp',
      control: 'colour',
      value: { hue: 38, saturation: 65 },
    };
    const boolStep = { do: 'set' as const, device: 'hue-living-lamp', control: 'on', value: true };
    const numberStep = { do: 'set' as const, device: 'hue-living-lamp', control: 'level', value: 80 };
    const stateStep = { do: 'set' as const, device: 'ventilation', control: 'mode', value: 'comfort' };

    const inDo = RuleBody.parse({
      kind: 'steps',
      when: [{ on: 'sun', event: 'sunset', offset: 0 }],
      onlyIf: [],
      do: [boolStep, colourStep],
      until: null,
    });
    expect(ruleBodyMinMinor(inDo)).toBe(HOME_RULES_PEOPLE_MINOR);
    expect(ruleEditRefusal(inDo, 7, HOME_API)).toEqual({
      code: 'unsupported_version',
      homeBox: HOME_API,
      whoMustUpdate: 'whombat',
    });
    expect(ruleEditRefusal(inDo, 8, HOME_API)).toBeNull();
    expect(readCall('home_box', 'rules.draft', { name: 'Warm', body: inDo, takesOver: [] }, 7, 8)).toEqual({
      ok: false,
      error: { code: 'invalid_input', paths: ['body'] },
    });
    expect(readCall('home_box', 'rules.draft', { name: 'Warm', body: inDo, takesOver: [] }, 8, 8).ok).toBe(
      true,
    );

    const inUntilDo = RuleBody.parse({
      kind: 'steps',
      when: [{ on: 'sun', event: 'sunset', offset: 0 }],
      onlyIf: [],
      do: [boolStep],
      until: {
        when: { on: 'time', at: '23:00' },
        do: [colourStep],
      },
    });
    expect(ruleBodyMinMinor(inUntilDo)).toBe(HOME_RULES_PEOPLE_MINOR);
    expect(ruleEditRefusal(inUntilDo, 7, HOME_API)).toEqual({
      code: 'unsupported_version',
      homeBox: HOME_API,
      whoMustUpdate: 'whombat',
    });
    expect(ruleEditRefusal(inUntilDo, 8, HOME_API)).toBeNull();

    const plainSets = RuleBody.parse({
      kind: 'steps',
      when: [{ on: 'sun', event: 'sunset', offset: 0 }],
      onlyIf: [],
      do: [boolStep, numberStep, stateStep],
      until: {
        when: { on: 'time', at: '23:00' },
        do: [boolStep, numberStep, stateStep],
      },
    });
    expect(ruleBodyMinMinor(plainSets)).toBe(HOME_RULES_MINOR);
    expect(ruleEditRefusal(plainSets, 7, HOME_API)).toBeNull();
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

  it('strips colour set steps in rules (`do` and `until.do`) for 2.7 askers and leaves 2.8 unchanged', () => {
    const baseDetail = CALL_EXAMPLES['rules.save'].output;
    const baseDraft = CALL_EXAMPLES['rules.draft'].output;
    const colourStep = {
      do: 'set' as const,
      device: 'hue-living-lamp',
      control: 'colour',
      value: { hue: 38, saturation: 65 },
    };
    const onStep = {
      do: 'set' as const,
      device: 'hue-living-lamp',
      control: 'on',
      value: true,
    };

    // 1. Colour-only `do` falls back to wait 1s; `until` with a colour step becomes null.
    const colourOnlyDetail = RuleDetail.parse({
      ...baseDetail,
      body: {
        kind: 'steps',
        when: [{ on: 'sun', event: 'sunset', offset: 0 }],
        onlyIf: [],
        do: [colourStep],
        until: {
          when: { on: 'time', at: '23:00' },
          do: [colourStep],
        },
      },
    });
    expect(answerForMinor('rule', colourOnlyDetail, 8)).toEqual(colourOnlyDetail);
    expect(answerForMinor('rules.save', colourOnlyDetail, 8)).toEqual(colourOnlyDetail);
    for (const call of ['rule', 'rules.save'] as const) {
      const at27 = answerForMinor(call, colourOnlyDetail, 7);
      expect(RuleDetail.safeParse(at27).success, call).toBe(true);
      expectNo28ColourOrReading(at27);
      if (at27.body.kind === 'steps') {
        expect(at27.body.do).toEqual([{ do: 'wait', seconds: 1 }]);
        expect(at27.body.until).toBeNull();
      }
    }

    // 2. Mixed `do` drops only the colour step; `until` with colour step in `rules.draft` becomes null.
    const mixedDraft = RuleDraft.parse({
      ...baseDraft,
      body: {
        kind: 'steps',
        when: [{ on: 'sun', event: 'sunset', offset: 0 }],
        onlyIf: [],
        do: [onStep, colourStep],
        until: {
          when: { on: 'time', at: '23:00' },
          do: [onStep, colourStep],
        },
      },
    });
    expect(answerForMinor('rules.draft', mixedDraft, 8)).toEqual(mixedDraft);
    const draftAt27 = answerForMinor('rules.draft', mixedDraft, 7);
    expect(RuleDraft.safeParse(draftAt27).success).toBe(true);
    expectNo28ColourOrReading(draftAt27);
    if (draftAt27.body.kind === 'steps') {
      expect(draftAt27.body.do).toEqual([onStep]);
      expect(draftAt27.body.until).toBeNull();
    }
  });

  it('scrubs 2.8 readings in run summaries, rule runs and live rule_ran messages for 2.7 askers', () => {
    const colourReading = { kind: 'colour' as const, hue: 38, saturation: 65 };
    const kelvinReading = { kind: 'number' as const, value: 2700, unit: 'K' as const };
    const gasReading = { kind: 'number' as const, value: 12.4, unit: 'm³' as const };
    const wattsReading = { kind: 'number' as const, value: 4210, unit: 'W' as const };
    const levelReading = { kind: 'number' as const, value: 80, unit: '%' as const };

    const whenRunWith28 = {
      run: 'hn_colourrunaaaaaaa',
      at: '2026-12-12T19:00:00+01:00',
      because: {
        by: 'when' as const,
        part: 'do' as const,
        when: {
          on: 'value' as const,
          value: 'hue-living-lamp.colour',
          test: { is: 'on' as const, on: true },
        },
        reading: colourReading,
      },
      outcome: 'not_met' as const,
      notMet: {
        onlyIf: {
          if: 'value' as const,
          value: 'hue-living-lamp.temp',
          test: { is: 'above' as const, than: 3000 },
        },
        reading: kelvinReading,
      },
      sent: [
        {
          device: 'hue-living-lamp',
          value: 'hue-living-lamp.colour',
          wanted: colourReading,
          request: 'rule-colour-0001',
          state: 'confirmed' as const,
          refused: null,
        },
        {
          device: 'hue-living-lamp',
          value: 'hue-living-lamp.temp',
          wanted: kelvinReading,
          request: 'rule-colour-0002',
          state: 'confirmed' as const,
          refused: null,
        },
        {
          device: 'hue-living-lamp',
          value: 'hue-living-lamp.level',
          wanted: levelReading,
          request: 'rule-colour-0003',
          state: 'confirmed' as const,
          refused: null,
        },
      ],
    };

    const programRunWith28 = {
      run: 'hn_programrunaaaaaa',
      at: '2026-12-12T19:05:00+01:00',
      because: {
        by: 'program' as const,
        reason: 'sun_to_spare',
        figures: [
          { value: 'victron-gx.sun', reading: wattsReading },
          { value: 'hue-living-lamp.temp', reading: kelvinReading },
          { value: 'smart-meter.gas', reading: gasReading },
          { value: 'hue-living-lamp.colour', reading: colourReading },
        ],
      },
      outcome: 'done' as const,
      notMet: null,
      sent: [],
    };

    // `rules.runs`
    const runsInput = RuleRuns.parse({ runs: [whenRunWith28, programRunWith28], next: null });
    expect(answerForMinor('rules.runs', runsInput, 8)).toEqual(runsInput);
    const runsAt27 = answerForMinor('rules.runs', runsInput, 7);
    expect(RuleRuns.safeParse(runsAt27).success).toBe(true);
    expectNo28ColourOrReading(runsAt27);
    expect(runsAt27.runs[0]?.because).toMatchObject({ by: 'when', reading: null });
    expect(runsAt27.runs[0]?.notMet).toMatchObject({
      onlyIf: whenRunWith28.notMet.onlyIf,
      reading: null,
    });
    expect(runsAt27.runs[0]?.sent).toEqual([whenRunWith28.sent[2]]);
    expect(runsAt27.runs[1]?.because).toEqual({
      by: 'program',
      reason: 'sun_to_spare',
      figures: [{ value: 'victron-gx.sun', reading: wattsReading }],
    });

    // `rules` list (`lastRun`), `rules.switch` (`lastRun`), `rule` detail (`lastRun` + `runs`) and `rule_ran` live.
    const { sent: _s1, ...whenSummary } = whenRunWith28;
    const { sent: _s2, ...programSummary } = programRunWith28;
    const rowWith28 = RuleRow.parse({ ...CALL_EXAMPLES.rules.output.rules[0], lastRun: whenSummary });
    const listWith28 = RulesList.parse({ rules: [rowWith28], total: 1, next: null });
    expect(answerForMinor('rules', listWith28, 8)).toEqual(listWith28);
    const listAt27 = answerForMinor('rules', listWith28, 7);
    expect(RulesList.safeParse(listAt27).success).toBe(true);
    expectNo28ColourOrReading(listAt27);
    expect(listAt27.rules[0]?.lastRun?.because).toMatchObject({ by: 'when', reading: null });
    expect(listAt27.rules[0]?.lastRun?.notMet).toMatchObject({ reading: null });

    const switchAt27 = answerForMinor('rules.switch', rowWith28, 7);
    expect(RuleRow.safeParse(switchAt27).success).toBe(true);
    expectNo28ColourOrReading(switchAt27);

    const detailWith28 = RuleDetail.parse({
      ...CALL_EXAMPLES.rule.output,
      lastRun: programSummary,
      runs: [whenSummary, programSummary],
    });
    expect(answerForMinor('rule', detailWith28, 8)).toEqual(detailWith28);
    const detailAt27 = answerForMinor('rule', detailWith28, 7);
    expect(RuleDetail.safeParse(detailAt27).success).toBe(true);
    expectNo28ColourOrReading(detailAt27);
    expect(detailAt27.runs[0]?.because).toMatchObject({ by: 'when', reading: null });
    expect(detailAt27.runs[1]?.because).toEqual({
      by: 'program',
      reason: 'sun_to_spare',
      figures: [{ value: 'victron-gx.sun', reading: wattsReading }],
    });

    const liveWith28 = HomeLiveMessage.parse({
      kind: 'rule_ran',
      rule: rowWith28.rule,
      run: whenSummary,
    });
    expect(liveForMinor(liveWith28, 8)).toEqual(liveWith28);
    const liveAt27 = liveForMinor(liveWith28, 7);
    expect(HomeLiveMessage.safeParse(liveAt27).success).toBe(true);
    expectNo28ColourOrReading(liveAt27);
    if (liveAt27?.kind === 'rule_ran') {
      expect(liveAt27.run.because).toMatchObject({ by: 'when', reading: null });
      expect(liveAt27.run.notMet).toMatchObject({ onlyIf: whenSummary.notMet.onlyIf, reading: null });
    }

    // Live `rule_ran` carrying program figures, `sent`, and `notified` also strips 2.8 readings and `notified`.
    const liveWithExtra = {
      kind: 'rule_ran' as const,
      rule: rowWith28.rule,
      run: {
        ...programRunWith28,
        sent: whenRunWith28.sent,
        notified: RULE_2_8_EXAMPLES.runs.runs[0].notified,
      },
    };
    const liveWithExtraAt27 = liveForMinor(liveWithExtra as never, 7);
    expect(HomeLiveMessage.safeParse(liveWithExtraAt27).success).toBe(true);
    expectNo28ColourOrReading(liveWithExtraAt27);
    if (liveWithExtraAt27?.kind === 'rule_ran') {
      expect('notified' in liveWithExtraAt27.run).toBe(false);
      expect(liveWithExtraAt27.run.because).toEqual({
        by: 'program',
        reason: 'sun_to_spare',
        figures: [{ value: 'victron-gx.sun', reading: wattsReading }],
      });
      expect((liveWithExtraAt27.run as { sent?: unknown[] }).sent).toEqual([whenRunWith28.sent[2]]);
    }
  });

  it('strips colour sets and 2.8 readings in scenes (`scenes`, `scenes.save`, `scenes.draft`, `scenes.apply`) for 2.7 askers', () => {
    const baseScene = CALL_EXAMPLES['scenes.save'].output;
    const baseDraft = CALL_EXAMPLES['scenes.draft'].output;
    const baseApply = CALL_EXAMPLES['scenes.apply'].output;

    const colourSet = {
      device: 'hue-living-lamp',
      control: 'colour',
      value: { hue: 38, saturation: 65 },
    };
    const onSet = {
      device: 'hue-living-lamp',
      control: 'on',
      value: true,
    };

    const mixedScene = SceneRow.parse({
      ...baseScene,
      scene: 'hs_mixedsceneaaaaaa',
      name: 'Warm evening',
      sets: [onSet, colourSet],
    });
    const colourOnlyScene = SceneRow.parse({
      ...baseScene,
      scene: 'hs_colouronlyaaaaaa',
      name: 'Amber glow',
      sets: [colourSet],
    });
    const plainScene = SceneRow.parse(baseScene);

    // 1. `scenes` list: mixed scene drops colour set; colour-only scene is omitted and total adjusted.
    const scenesList = ScenesList.parse({
      scenes: [plainScene, mixedScene, colourOnlyScene],
      total: 3,
      next: null,
    });
    expect(answerForMinor('scenes', scenesList, 8)).toEqual(scenesList);
    const scenesAt27 = answerForMinor('scenes', scenesList, 7);
    expect(ScenesList.safeParse(scenesAt27).success).toBe(true);
    expectNo28ColourOrReading(scenesAt27);
    expect(scenesAt27.scenes.map((s) => s.scene)).toEqual([plainScene.scene, mixedScene.scene]);
    expect(scenesAt27.scenes[1]?.sets).toEqual([onSet]);
    expect(scenesAt27.total).toBe(2);

    // 2. `scenes.save`: mixed drops colour; colour-only keeps a valid 2.7 placeholder set.
    expect(answerForMinor('scenes.save', mixedScene, 8)).toEqual(mixedScene);
    const savedMixedAt27 = answerForMinor('scenes.save', mixedScene, 7);
    expect(SceneRow.safeParse(savedMixedAt27).success).toBe(true);
    expectNo28ColourOrReading(savedMixedAt27);
    expect(savedMixedAt27.sets).toEqual([onSet]);

    expect(answerForMinor('scenes.save', colourOnlyScene, 8)).toEqual(colourOnlyScene);
    const savedColourOnlyAt27 = answerForMinor('scenes.save', colourOnlyScene, 7);
    expect(SceneRow.safeParse(savedColourOnlyAt27).success).toBe(true);
    expectNo28ColourOrReading(savedColourOnlyAt27);
    expect(savedColourOnlyAt27.sets).toEqual([
      { device: 'hue-living-lamp', control: 'colour', value: 'unsupported' },
    ]);

    // 3. `scenes.draft`: mixed drops colour; colour-only keeps a valid 2.7 placeholder set.
    const mixedDraft = SceneDraft.parse({ ...baseDraft, sets: [onSet, colourSet] });
    const colourOnlyDraft = SceneDraft.parse({ ...baseDraft, sets: [colourSet] });
    expect(answerForMinor('scenes.draft', mixedDraft, 8)).toEqual(mixedDraft);
    const draftMixedAt27 = answerForMinor('scenes.draft', mixedDraft, 7);
    expect(SceneDraft.safeParse(draftMixedAt27).success).toBe(true);
    expectNo28ColourOrReading(draftMixedAt27);
    expect(draftMixedAt27.sets).toEqual([onSet]);

    expect(answerForMinor('scenes.draft', colourOnlyDraft, 8)).toEqual(colourOnlyDraft);
    const draftColourOnlyAt27 = answerForMinor('scenes.draft', colourOnlyDraft, 7);
    expect(SceneDraft.safeParse(draftColourOnlyAt27).success).toBe(true);
    expectNo28ColourOrReading(draftColourOnlyAt27);
    expect(draftColourOnlyAt27.sets).toEqual([
      { device: 'hue-living-lamp', control: 'colour', value: 'unsupported' },
    ]);

    // 4. `scenes.apply`: 2.8 readings (colour, K) become null; 2.7 readings stay.
    const applyWith28 = SceneApplyOutput.parse({
      ...baseApply,
      values: [
        { value: 'kitchen-ceiling.on', outcome: 'confirmed', reading: { kind: 'on', on: true } },
        {
          value: 'hue-living-lamp.colour',
          outcome: 'confirmed',
          reading: { kind: 'colour', hue: 38, saturation: 65 },
        },
        {
          value: 'hue-living-lamp.temp',
          outcome: 'confirmed',
          reading: { kind: 'number', value: 2700, unit: 'K' },
        },
      ],
    });
    expect(answerForMinor('scenes.apply', applyWith28, 8)).toEqual(applyWith28);
    const applyAt27 = answerForMinor('scenes.apply', applyWith28, 7);
    expect(SceneApplyOutput.safeParse(applyAt27).success).toBe(true);
    expectNo28ColourOrReading(applyAt27);
    expect(applyAt27.values).toEqual([
      { value: 'kitchen-ceiling.on', outcome: 'confirmed', reading: { kind: 'on', on: true } },
      { value: 'hue-living-lamp.colour', outcome: 'confirmed', reading: null },
      { value: 'hue-living-lamp.temp', outcome: 'confirmed', reading: null },
    ]);

    // 5. 2.7 askers are refused from editing scenes containing 2.8 colours or sending colour values.
    expect(sceneEditRefusal([onSet, colourSet], 7, HOME_API)).toEqual({
      code: 'unsupported_version',
      homeBox: HOME_API,
      whoMustUpdate: 'whombat',
    });
    expect(sceneEditRefusal([onSet, colourSet], 8, HOME_API)).toBeNull();
    expect(sceneEditRefusal([onSet], 7, HOME_API)).toBeNull();

    const sceneDraftColour = readCall(
      'home_box',
      'scenes.draft',
      { name: 'Warm', room: 'living', sets: [colourSet] },
      7,
      8,
    );
    expect(sceneDraftColour).toEqual({ ok: false, error: { code: 'invalid_input', paths: ['sets'] } });
    expect(
      readCall('home_box', 'scenes.draft', { name: 'Warm', room: 'living', sets: [colourSet] }, 8, 8).ok,
    ).toBe(true);

    const controlColour = readCall(
      'home_box',
      'control',
      {
        device: 'hue-living-lamp',
        control: 'colour',
        value: { hue: 38, saturation: 65 },
        request: 'req_12345678',
      },
      7,
      8,
    );
    expect(controlColour).toEqual({ ok: false, error: { code: 'invalid_input', paths: ['value'] } });
    expect(
      readCall(
        'home_box',
        'control',
        {
          device: 'hue-living-lamp',
          control: 'colour',
          value: { hue: 38, saturation: 65 },
          request: 'req_12345678',
        },
        8,
        8,
      ).ok,
    ).toBe(true);
  });
});
