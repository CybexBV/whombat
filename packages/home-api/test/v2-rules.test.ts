import { describe, expect, it } from 'vitest';
import { CALL_EXAMPLES as CALLS_1, WIDGET_EXAMPLES } from '../src/examples.js';
import {
  CALL_EXAMPLES,
  LIVE_EXAMPLES,
  OVERRIDDEN_RULE,
  RULE_IDS,
  SCENE_IDS,
  SET_BY_RULE,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  DOERS,
  HA_COUNTERPART_RE,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_LIVE_ROUTE,
  HOME_RULES_MINOR,
  type HomeCallName,
  type HomeLiveMessage,
  HomeLiveMessage as HomeLiveMessageSchema,
  LastSet,
  liveForMinor,
  Reading,
  RULE_SETS_MAX,
  RULE_STEPS_MAX,
  RULES_MAX,
  RUN_SENT_MAX,
  RuleBody,
  RuleDraft,
  RuleDraftInput,
  RuleRow,
  RuleRun,
  RunReading,
  readCall,
  SCENE_SETS_MAX,
  SceneDeleteOutput,
  SceneRow,
  SetBy,
  screenMayApplyScene,
  UNITS,
} from '../src/v2/index.js';

const RULE_CALLS = [
  'rules',
  'rule',
  'rules.runs',
  'rules.draft',
  'rules.save',
  'rules.switch',
  'rules.delete',
  'scenes',
  'scenes.draft',
  'scenes.save',
  'scenes.delete',
  'scenes.apply',
] as const satisfies readonly HomeCallName[];

const member = { who: 'person', role: 'member' } as const;
const admin = { who: 'person', role: 'admin' } as const;

/** Every string in a value, however deep: keys and values. */
function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object')
    return Object.entries(value).flatMap(([k, v]) => [k, ...strings(v)]);
  return [];
}

describe('Home API 2.1: rules and scenes', () => {
  it('came with 2.1, and its rules and scenes are its new calls', () => {
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_RULES_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_RULES_MINOR).sort()).toEqual(
      [...RULE_CALLS].sort(),
    );
    for (const name of RULE_CALLS) expect(HOME_CALLS[name].answeredBy).toBe('home_box');
  });

  it('keeps them from an asker at 2.0 and from a Home box at 2.0', () => {
    for (const name of RULE_CALLS) {
      const input = CALL_EXAMPLES[name].input;
      expect(readCall('home_box', name, input, 0, HOME_RULES_MINOR)).toEqual({
        ok: false,
        error: { code: 'unknown_call', call: name },
      });
      expect(readCall('home_box', name, input, HOME_RULES_MINOR, 0).ok).toBe(false);
      expect(readCall('home_box', name, input, HOME_RULES_MINOR, HOME_RULES_MINOR).ok).toBe(true);
    }
  });

  it('lets everyone read rules and apply scenes, and admins and the owner make, switch and delete them', () => {
    for (const name of ['rules', 'rule', 'rules.runs', 'scenes', 'scenes.apply'] as const)
      expect(askerRefusal(name, member), name).toBeNull();
    for (const name of [
      'rules.draft',
      'rules.save',
      'rules.switch',
      'rules.delete',
      'scenes.draft',
      'scenes.save',
      'scenes.delete',
    ] as const) {
      expect(askerRefusal(name, member), name).toEqual({ code: 'not_allowed', need: 'admin' });
      expect(askerRefusal(name, admin), name).toBeNull();
      expect(askerRefusal(name, { who: 'person', role: 'owner' }), name).toBeNull();
    }
  });

  it('has the assistant draft and a person confirm: only a person saves, switches, deletes or applies', () => {
    const agent = { who: 'agent', role: 'owner', jobs: ['agents'] } as const;
    expect(askerRefusal('rules.draft', agent)).toBeNull();
    expect(askerRefusal('scenes.draft', agent)).toBeNull();
    for (const name of [
      'rules.save',
      'rules.switch',
      'rules.delete',
      'scenes.save',
      'scenes.delete',
      'scenes.apply',
    ])
      expect(askerRefusal(name as HomeCallName, agent)?.code, name).toBe('not_allowed');
    // The assistant's draft names who it drafted for; a new rule would start off.
    const draft = CALL_EXAMPLES['rules.draft'].output;
    expect(draft.by.who).toBe('agent');
    expect(draft.willBe).toBe('off');
  });

  it('starts a new rule off, and switching on takes over from Home Assistant', () => {
    expect(CALL_EXAMPLES['rules.save'].output.on).toBe(false);
    const on = CALL_EXAMPLES['rules.switch'].output;
    expect(on.on).toBe(true);
    for (const counterpart of on.takesOver) {
      expect(counterpart.state).toBe('off');
      expect(counterpart.switched?.to).toBe('off');
    }
    expect(CALL_EXAMPLES['rules.delete'].output.handedBack).toEqual(['automation.hall_motion_light']);
  });

  it('switches only Home Assistant automations and the energy manager’s switches, by entity id', () => {
    for (const ok of ['automation.hall_motion_light', 'switch.energie_manager_control'])
      expect(HA_COUNTERPART_RE.test(ok), ok).toBe(true);
    for (const no of [
      'light.hall_ceiling',
      'switch.garden_pump',
      'script.siren_owner',
      'input_boolean.energie_manager_x',
      'automation.',
      'automation.Hall',
    ])
      expect(HA_COUNTERPART_RE.test(no), no).toBe(false);
  });

  it('reads a rule as steps or one of the Home box’s programs, never as anything else', () => {
    expect(RuleBody.safeParse(CALL_EXAMPLES['rules.draft'].input.body).success).toBe(true);
    expect(RuleBody.safeParse(CALL_EXAMPLES.rule.output.body).success).toBe(true);
    const unknownProgram = { kind: 'program', program: 'garden_watering', settings: [] };
    expect(RuleDraftInput.safeParse({ name: 'x', body: unknownProgram, takesOver: [] }).success).toBe(false);
  });

  it('names the Home box itself as a doer, with its rule', () => {
    expect([...DOERS].sort()).toEqual(SetBy.options.map((o) => o.shape.who.value).sort());
    expect(LastSet.parse(SET_BY_RULE).by).toEqual({
      who: 'system',
      rule: RULE_IDS.livingSun,
      name: 'Afternoon sun',
    });
    expect(SetBy.safeParse({ who: 'system', rule: null, name: 'Home box' }).success).toBe(true);
    expect(SetBy.safeParse({ who: 'system', name: 'Home box' }).success).toBe(false);
    expect(HomeLiveMessageSchema.parse(OVERRIDDEN_RULE)).toEqual(OVERRIDDEN_RULE);
  });

  it('lets a screen apply only the scenes of a room whose Room widget it shows', () => {
    expect(screenMayApplyScene(['homebox:room:kitchen'], 'kitchen')).toBe(true);
    expect(screenMayApplyScene(['homebox:lights:kitchen', 'homebox:climate:kitchen'], 'kitchen')).toBe(false);
    expect(screenMayApplyScene(['homebox:room:hall'], 'kitchen')).toBe(false);
    expect(screenMayApplyScene(['homebox:room:kitchen'], null)).toBe(false);
  });

  it('uses no house, home. or automation names of its own', () => {
    const names = [...RULE_CALLS, 'rule_ran'];
    expect(names.filter((n) => /house|automation|^home\./i.test(n))).toEqual([]);
    expect(HOME_LIVE_ROUTE.rule_ran).toBe('sealed');
  });
});

describe('an asker at 2.0 is unaffected', () => {
  const roomWidget = WIDGET_EXAMPLES.find((w) => w.view.view === 'room')?.view;

  it('hears a room page and a Room widget without scene buttons, exactly as 2.0 made them', () => {
    expect(answerForMinor('room', CALL_EXAMPLES.room.output as never, 0)).toEqual(CALLS_1.room.output);
    expect(answerForMinor('widget', CALL_EXAMPLES.widget.output as never, 0)).toEqual(roomWidget);
    // At 2.1 they stay.
    expect(answerForMinor('room', CALL_EXAMPLES.room.output as never, 1)).toEqual(CALL_EXAMPLES.room.output);
  });

  it('never hears the Home box as a doer, nor anything of rules and scenes', () => {
    const device = CALLS_1.device.output;
    const byRule = {
      ...device,
      device: { ...device.device, main: { ...device.device.main, lastSet: SET_BY_RULE } },
    };
    const heard = answerForMinor('device', byRule as never, 0);
    expect(heard).toEqual({ ...byRule, device: { ...device.device, main: device.device.main } });
    expect(strings(heard)).not.toContain('system');
    // A person's own `lastSet` stays.
    const byPerson = { ...SET_BY_RULE, by: { who: 'person', name: 'Mara Okafor' } };
    const kept = {
      ...device,
      device: { ...device.device, main: { ...device.device.main, lastSet: byPerson } },
    };
    expect(answerForMinor('device', kept as never, 0)).toEqual(kept);

    for (const name of HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since < HOME_RULES_MINOR)) {
      const words = strings(answerForMinor(name, CALL_EXAMPLES[name].output as never, 0));
      expect(words, name).not.toContain('system');
      expect(
        words.filter((w) => /^h[rs]_/.test(w)),
        name,
      ).toEqual([]);
    }
  });

  it('hears no rule’s live messages, and a value a rule had set without its note', () => {
    expect(liveForMinor(LIVE_EXAMPLES.rule_ran as unknown as HomeLiveMessage, 0)).toBeNull();
    expect(liveForMinor({ kind: 'changed', what: ['rules', 'scenes'] }, 0)).toBeNull();
    expect(liveForMinor({ kind: 'changed', what: ['rooms', 'rules'] }, 0)).toEqual({
      kind: 'changed',
      what: ['rooms'],
    });
    const values = liveForMinor(OVERRIDDEN_RULE as unknown as HomeLiveMessage, 0);
    expect(values).toEqual({
      ...OVERRIDDEN_RULE,
      changes: OVERRIDDEN_RULE.changes.map(({ overridden: _o, ...change }) => change),
    });
    const newerLiveKinds = new Set([
      'rule_ran',
      'zigbee_permit_join',
      'zigbee_joined',
      'zigbee_left',
      'matter_commissioning',
      'connector_build',
      'connector_setup',
      'move_ai',
      'button_heard',
    ]);
    for (const message of Object.values(LIVE_EXAMPLES)) {
      const heard = liveForMinor(message as unknown as HomeLiveMessage, 0);
      if (newerLiveKinds.has(message.kind)) {
        expect(heard).toBeNull();
        continue;
      }
      expect(heard).toEqual(message);
      expect(liveForMinor(message as unknown as HomeLiveMessage, 1)).toEqual(message);
    }
  });

  it('reads where the sun stands only in a rule’s runs, never in a unit the pages know', () => {
    expect(RunReading.safeParse({ kind: 'sun', degrees: 201.4 }).success).toBe(true);
    expect(Reading.safeParse({ kind: 'sun', degrees: 201.4 }).success).toBe(false);
    expect(UNITS).not.toContain('°');
    for (const name of HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since < HOME_RULES_MINOR))
      expect(JSON.stringify(CALL_EXAMPLES[name].output), name).not.toContain('"kind":"sun"');
  });

  it('sizes its answers from what it takes in, so whatever was saved can be listed', () => {
    expect(RUN_SENT_MAX).toBe(RULE_STEPS_MAX * SCENE_SETS_MAX);
    expect(RULE_SETS_MAX).toBe(2 * RUN_SENT_MAX);
    const { rules, scenes, 'rules.runs': runs, 'rules.draft': draft } = CALL_EXAMPLES;
    const run = runs.output.runs[0];
    const sent = run?.sent[0];
    const row = rules.output.rules[0];
    const scene = scenes.output.scenes[0];
    const values = (n: number) => Array.from({ length: n }, (_, i) => `device-${i}.on`);
    // Distinct rule ids: each number written in binary with a and b for its digits.
    const ids = (n: number) =>
      Array.from(
        { length: n },
        (_, i) => `hr_${i.toString(2).padStart(16, '0').replaceAll('0', 'a').replaceAll('1', 'b')}`,
      );
    expect(RuleRun.safeParse({ ...run, sent: Array(RUN_SENT_MAX).fill(sent) }).success).toBe(true);
    expect(RuleRun.safeParse({ ...run, sent: Array(RUN_SENT_MAX + 1).fill(sent) }).success).toBe(false);
    expect(RuleRow.safeParse({ ...row, sets: values(RULE_SETS_MAX) }).success).toBe(true);
    expect(RuleRow.safeParse({ ...row, sets: values(RULE_SETS_MAX + 1) }).success).toBe(false);
    expect(RuleDraft.safeParse({ ...draft.output, sets: values(RULE_SETS_MAX) }).success).toBe(true);
    expect(RuleDraft.safeParse({ ...draft.output, sets: values(RULE_SETS_MAX + 1) }).success).toBe(false);
    expect(SceneRow.safeParse({ ...scene, usedBy: ids(RULES_MAX) }).success).toBe(true);
    expect(SceneRow.safeParse({ ...scene, usedBy: ids(RULES_MAX + 1) }).success).toBe(false);
    expect(SceneDeleteOutput.safeParse({ deleted: true, usedBy: ids(RULES_MAX) }).success).toBe(true);
    expect(SceneDeleteOutput.safeParse({ deleted: true, usedBy: ids(RULES_MAX + 1) }).success).toBe(false);
  });

  it('names the examples’ ids as the Home box makes them', () => {
    for (const id of [...Object.values(RULE_IDS), ...Object.values(SCENE_IDS)])
      expect(id).toMatch(/^h[rs]_[a-z2-7]{16}$/);
  });
});
