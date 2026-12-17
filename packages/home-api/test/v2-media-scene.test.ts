import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { HOME_CALLS } from '../src/v2/calls.js';
import { HOME_DASHBOARD_WIDGETS_MINOR } from '../src/v2/dashboards.js';
import { readCall } from '../src/v2/envelope.js';
import { CALL_EXAMPLES } from '../src/v2/examples.js';
import { answerForMinor } from '../src/v2/for-minor.js';
import {
  HOME_MEDIA_SCENE_MINOR,
  SCENE_MEDIA_STEPS_MAX,
  SceneMediaOutcome,
  SceneMediaSteps,
  SceneMediaView,
  sceneApplyOutcome,
  sceneApplyRefusal,
  sceneMediaDraftRefusal,
  sceneMediaInputAt,
  sceneMediaRunsFor,
  sceneMediaView,
  scenesNamedIn,
} from '../src/v2/media-scene.js';
import {
  FILM_NIGHT_SCENE,
  FILM_NIGHT_STEPS,
  FILM_NIGHT_WITHOUT_YES,
  MEDIA_SCENE_CALL_EXAMPLES,
  MEDIA_SCENE_DIGESTS,
  MEDIA_SCENE_IDS,
  MEDIA_SCENE_REFUSED,
  MEDIA_SCENES_LIST,
  MEDIA_SCENES_LIST_2_37,
  MORNING_RADIO_NOT_GRANTED,
  MORNING_RADIO_SCENE,
} from '../src/v2/media-scene-examples.js';
import { HOME_MEDIA_MINOR, MEDIA_FAN_OUT_MAX } from '../src/v2/media-steps.js';
import { SceneSaveOutput } from '../src/v2/operation-reviews.js';
import { SceneApplyOutput, SceneDraftInput, SceneRow, SceneSets, sceneEditRefusal } from '../src/v2/rules.js';

const json = <T>(value: T): T => JSON.parse(JSON.stringify(value));
const BEFORE = HOME_MEDIA_SCENE_MINOR - 1;
const AT = HOME_MEDIA_SCENE_MINOR;
const HOME_BOX = { major: 2, minor: AT } as const;

/** A scene row as an app of 2.38 reads it: no `media`, and something set. */
const SceneRow237 = z.strictObject({ ...SceneRow.shape, sets: SceneSets }).omit({ media: true });
const ScenesList237 = z.strictObject({
  scenes: z.array(SceneRow237).max(100),
  total: z.int().min(0),
  next: z.string().nullable(),
});

/** Every issue path of a refused value, dotted. */
function pathsOf(schema: z.ZodType, value: unknown): string[] {
  const parsed = schema.safeParse(value);
  expect(parsed.success).toBe(false);
  return parsed.success ? [] : parsed.error.issues.map((i) => i.path.join('.'));
}

/** Every string an answer carries, keys and values. */
function strings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === 'object')
    for (const [k, v] of Object.entries(value)) {
      out.push(k);
      strings(v, out);
    }
  return out;
}

describe('Home API 2.39: media steps in scenes', () => {
  it('is minor 39, after the dashboard widgets', () => {
    expect(HOME_MEDIA_SCENE_MINOR).toBe(39);
    expect(HOME_MEDIA_SCENE_MINOR).toBe(HOME_DASHBOARD_WIDGETS_MINOR + 1);
  });

  it('takes a scene with values and media steps, or media steps only, there and back', () => {
    for (const [name, { input, output }] of Object.entries(MEDIA_SCENE_CALL_EXAMPLES)) {
      const spec = HOME_CALLS[name as keyof typeof MEDIA_SCENE_CALL_EXAMPLES];
      expect(spec.input.parse(json(input)), name).toEqual(json(input));
      expect(spec.output.parse(json(output)), name).toEqual(json(output));
    }
    expect(SceneApplyOutput.parse(json(FILM_NIGHT_WITHOUT_YES.output))).toEqual(
      json(FILM_NIGHT_WITHOUT_YES.output),
    );
    expect(SceneApplyOutput.parse(json(MORNING_RADIO_NOT_GRANTED))).toEqual(json(MORNING_RADIO_NOT_GRANTED));
    expect(SceneSaveOutput.parse(json(MORNING_RADIO_SCENE))).toEqual(json(MORNING_RADIO_SCENE));
  });

  it('keeps a plain scene as it was, and refuses one that does nothing', () => {
    for (const name of ['scenes', 'scenes.draft', 'scenes.save', 'scenes.apply'] as const) {
      const { input, output } = CALL_EXAMPLES[name];
      expect(HOME_CALLS[name].input.parse(json(input))).toEqual(json(input));
      expect(HOME_CALLS[name].output.parse(json(output))).toEqual(json(output));
      expect(strings(output)).not.toContain('media');
    }
    const empty = { ...json(MORNING_RADIO_SCENE), media: undefined };
    expect(pathsOf(SceneRow, empty)).toEqual(['sets']);
    expect(pathsOf(SceneSaveOutput, empty)).toEqual(['sets']);
    expect(pathsOf(SceneDraftInput, { name: 'Empty', room: 'den', sets: [] })).toEqual(['sets']);
    const nothing = { ...json(MORNING_RADIO_NOT_GRANTED), media: undefined };
    expect(pathsOf(SceneApplyOutput, nothing)).toEqual(['values']);
  });

  it('refuses steps out of the scene’s room, past eight, without a room or with more than the operator’s keys', () => {
    for (const { call, input, why } of MEDIA_SCENE_REFUSED) {
      expect(HOME_CALLS[call].input.safeParse(input).success, why).toBe(false);
    }
    const [wrongRoom, crossRoom] = MEDIA_SCENE_REFUSED;
    expect(pathsOf(SceneDraftInput, wrongRoom.input)).toEqual(['media.0.room']);
    expect(pathsOf(SceneDraftInput, crossRoom.input)).toEqual(['media.0.act.crossRoom']);
    // A whole home's scene may reach several rooms, each step pinned to its own.
    expect(SceneDraftInput.safeParse({ ...wrongRoom.input, room: null }).success).toBe(true);
    expect(SceneDraftInput.safeParse({ ...crossRoom.input, room: null }).success).toBe(true);
    const row = json(FILM_NIGHT_SCENE);
    const steps = row.media.steps.map((step, i) => (i === 2 ? { ...step, room: 'den' } : step));
    expect(pathsOf(SceneRow, { ...row, media: { ...row.media, steps } })).toEqual(['media.steps.2.room']);
  });

  it('names at most 16 players together, and at most eight steps', () => {
    const members = Array.from({ length: MEDIA_FAN_OUT_MAX - 1 }, (_, i) => `speaker-${i}`);
    const join = {
      player: 'leader',
      act: { kind: 'group_join', leader: 'leader', members, crossRoom: true },
      room: 'hall',
    };
    expect(SceneMediaSteps.safeParse([join]).success).toBe(true);
    // The projector is a seventeenth player.
    expect(SceneMediaSteps.safeParse([join, FILM_NIGHT_STEPS[0]]).success).toBe(false);
    expect(SceneMediaSteps.safeParse(Array(SCENE_MEDIA_STEPS_MAX).fill(FILM_NIGHT_STEPS[0])).success).toBe(
      true,
    );
    expect(
      SceneMediaSteps.safeParse(Array(SCENE_MEDIA_STEPS_MAX + 1).fill(FILM_NIGHT_STEPS[0])).success,
    ).toBe(false);
  });

  it('asks only for steps it holds, each once, in order', () => {
    const media = json(FILM_NIGHT_SCENE.media);
    expect(SceneMediaView.safeParse(media).success).toBe(true);
    for (const asks of [[3], [1, 1], [2, 1]])
      expect(SceneMediaView.safeParse({ ...media, asks }).success, String(asks)).toBe(false);
    expect(SceneMediaView.safeParse({ ...media, digest: 'not-a-digest' }).success).toBe(false);
  });
});

describe('a press', () => {
  const step = { index: 0, player: 'den-speaker', status: 'confirmed', why: null, uncertain: false } as const;

  it('says how each step went, and never claims what didn’t happen', () => {
    expect(SceneMediaOutcome.safeParse(step).success).toBe(true);
    expect(SceneMediaOutcome.safeParse({ ...step, status: 'refused', why: 'timeout' }).success).toBe(false);
    expect(SceneMediaOutcome.safeParse({ ...step, status: 'refused' }).success).toBe(false);
    expect(SceneMediaOutcome.safeParse({ ...step, why: 'busy' }).success).toBe(false);
    expect(SceneMediaOutcome.safeParse({ ...step, status: 'sent', uncertain: true }).success).toBe(false);
    expect(
      SceneMediaOutcome.safeParse({ ...step, status: 'failed', why: 'timeout', uncertain: true }).success,
    ).toBe(true);
    const press = json(MEDIA_SCENE_CALL_EXAMPLES['scenes.apply'].output);
    expect(pathsOf(SceneApplyOutput, { ...press, outcome: 'confirmed' })).toEqual(['outcome']);
    expect(
      pathsOf(SceneApplyOutput, { ...json(FILM_NIGHT_WITHOUT_YES.output), outcome: 'on_its_way' }),
    ).toEqual(['outcome']);
    expect(SceneApplyOutput.safeParse({ ...press, media: [press.media[1], press.media[0]] }).success).toBe(
      false,
    );
    expect(SceneApplyOutput.safeParse({ ...press, media: [] }).success).toBe(false);
  });

  it('works out its outcome word from its values and steps', () => {
    const confirmed = { outcome: 'confirmed' } as const;
    expect(sceneApplyOutcome([confirmed])).toBe('confirmed');
    expect(sceneApplyOutcome([confirmed], [{ status: 'confirmed' }])).toBe('confirmed');
    expect(sceneApplyOutcome([confirmed], [{ status: 'sent' }])).toBe('on_its_way');
    expect(sceneApplyOutcome([{ outcome: 'on_its_way' }], [{ status: 'confirmed' }])).toBe('on_its_way');
    expect(sceneApplyOutcome([confirmed], [{ status: 'refused' }])).toBe('partly');
    expect(sceneApplyOutcome([], [{ status: 'failed' }])).toBe('partly');
    expect(sceneApplyOutcome([{ outcome: 'refused' }], [{ status: 'confirmed' }])).toBe('partly');
  });

  it('runs media steps for a person who sees them and for a rule, never for a screen or an older app', () => {
    expect(sceneMediaRunsFor({ by: 'person', minor: AT })).toBe(true);
    expect(sceneMediaRunsFor({ by: 'rule' })).toBe(true);
    expect(sceneMediaRunsFor({ by: 'person', minor: BEFORE })).toBe(false);
    expect(sceneMediaRunsFor({ by: 'person', minor: Number.NaN })).toBe(false);
    expect(sceneMediaRunsFor({ by: 'screen', minor: AT })).toBe(false);

    const mixed = { sets: json(FILM_NIGHT_SCENE.sets), media: json(FILM_NIGHT_SCENE.media.steps) };
    const only = { sets: [], media: json(MORNING_RADIO_SCENE.media.steps) };
    // Values only where the steps don't run, and a press that could do nothing it shows is refused.
    expect(sceneApplyRefusal(mixed, { by: 'person', minor: BEFORE }, HOME_BOX)).toBeNull();
    expect(sceneApplyRefusal(mixed, { by: 'screen', minor: AT }, HOME_BOX)).toBeNull();
    expect(sceneApplyRefusal(only, { by: 'person', minor: BEFORE }, HOME_BOX)).toEqual({
      code: 'unsupported_version',
      homeBox: HOME_BOX,
      whoMustUpdate: 'whombat',
    });
    expect(sceneApplyRefusal(only, { by: 'screen', minor: AT }, HOME_BOX)).toEqual({
      code: 'not_controllable',
      value: 'home.scene',
      why: 'not_on_this_screen',
    });
    expect(sceneApplyRefusal(only, { by: 'person', minor: AT }, HOME_BOX)).toBeNull();
    expect(sceneApplyRefusal(only, { by: 'rule' }, HOME_BOX)).toBeNull();
    expect(sceneApplyRefusal({ sets: mixed.sets }, { by: 'screen', minor: 1 }, HOME_BOX)).toBeNull();
  });
});

describe('older apps', () => {
  it('read a scene without its media steps, and never a scene of media steps only', () => {
    const heard = answerForMinor('scenes', json(MEDIA_SCENES_LIST) as never, BEFORE);
    expect(heard).toEqual(json(MEDIA_SCENES_LIST_2_37));
    expect(ScenesList237.parse(heard)).toEqual(heard);
    for (const minor of [HOME_MEDIA_MINOR - 1, HOME_MEDIA_MINOR, 8, 1])
      expect(
        ScenesList237.safeParse(answerForMinor('scenes', json(MEDIA_SCENES_LIST) as never, minor)).success,
      ).toBe(true);
    const given = json(MEDIA_SCENES_LIST);
    expect(answerForMinor('scenes', given as never, AT)).toBe(given);
    const plain = json(CALL_EXAMPLES.scenes.output) as never;
    expect(answerForMinor('scenes', plain, BEFORE)).toBe(plain);
  });

  it('hear a press, a draft and a save without media', () => {
    const press = json(MEDIA_SCENE_CALL_EXAMPLES['scenes.apply'].output);
    const heard = answerForMinor('scenes.apply', press as never, BEFORE);
    const { media: _media, ...rest } = press;
    expect(heard).toEqual(rest);
    const draft = json(MEDIA_SCENE_CALL_EXAMPLES['scenes.draft'].output);
    expect(answerForMinor('scenes.draft', draft as never, BEFORE)).not.toHaveProperty('media');
    expect(answerForMinor('scenes.save', json(FILM_NIGHT_SCENE) as never, BEFORE)).not.toHaveProperty(
      'media',
    );
    expect(
      SceneRow237.safeParse(answerForMinor('scenes.save', json(FILM_NIGHT_SCENE) as never, BEFORE)).success,
    ).toBe(true);
  });

  it('can’t edit a scene with media steps, and edit a plain one as before', () => {
    const { sets, media } = FILM_NIGHT_SCENE;
    expect(sceneEditRefusal(sets, BEFORE, HOME_BOX, media.steps)).toEqual({
      code: 'unsupported_version',
      homeBox: HOME_BOX,
      whoMustUpdate: 'whombat',
    });
    expect(sceneEditRefusal([], HOME_MEDIA_MINOR, HOME_BOX, media.steps)).not.toBeNull();
    expect(sceneEditRefusal(sets, AT, HOME_BOX, media.steps)).toBeNull();
    expect(sceneEditRefusal(sets, BEFORE, HOME_BOX)).toBeNull();
    expect(sceneEditRefusal(sets, 1, HOME_BOX, [])).toBeNull();
  });

  it('can’t send a scene’s media step or a yes', () => {
    const { input: draft } = MEDIA_SCENE_CALL_EXAMPLES['scenes.draft'];
    const { input: press } = MEDIA_SCENE_CALL_EXAMPLES['scenes.apply'];
    for (const [call, input, path] of [
      ['scenes.draft', draft, 'media'],
      ['scenes.apply', press, 'confirm'],
    ] as const) {
      expect(readCall('home_box', call, input, AT, AT)).toMatchObject({ ok: true });
      for (const [app, box] of [
        [BEFORE, AT],
        [AT, BEFORE],
      ] as const) {
        expect(readCall('home_box', call, input, app, box)).toEqual({
          ok: false,
          error: { code: 'invalid_input', paths: [path] },
        });
      }
    }
    expect(sceneMediaInputAt('scenes.draft', draft)).toBe('media');
    expect(sceneMediaInputAt('scenes.apply', press)).toBe('confirm');
    expect(sceneMediaInputAt('scenes.draft', CALL_EXAMPLES['scenes.draft'].input)).toBeNull();
    expect(sceneMediaInputAt('scenes.apply', CALL_EXAMPLES['scenes.apply'].input)).toBeNull();
    expect(sceneMediaInputAt('rules.draft', draft)).toBeNull();
    expect(sceneMediaInputAt('scenes.draft', null)).toBeNull();
  });

  it('can’t make a rule newly apply a scene with media steps, but keep one it had', () => {
    const withMedia = new Set<string>([MEDIA_SCENE_IDS.filmNight, MEDIA_SCENE_IDS.morningRadio]);
    const rule = {
      body: {
        do: [
          { do: 'wait', seconds: 5 },
          { do: 'scene', scene: MEDIA_SCENE_IDS.filmNight },
        ],
      },
    };
    const flow = { steps: [{ kind: 'scene', param: 'which', scene: MEDIA_SCENE_IDS.morningRadio }] };
    const refused = { code: 'unsupported_version', homeBox: HOME_BOX, whoMustUpdate: 'whombat' };
    expect(sceneMediaDraftRefusal(rule, null, withMedia, BEFORE, HOME_BOX)).toEqual(refused);
    expect(sceneMediaDraftRefusal(flow, null, withMedia, 1, HOME_BOX)).toEqual(refused);
    expect(sceneMediaDraftRefusal(rule, rule.body, withMedia, BEFORE, HOME_BOX)).toBeNull();
    expect(sceneMediaDraftRefusal(rule, null, withMedia, AT, HOME_BOX)).toBeNull();
    expect(sceneMediaDraftRefusal(rule, null, new Set(), BEFORE, HOME_BOX)).toBeNull();
    expect(scenesNamedIn([rule, flow, rule])).toEqual([
      MEDIA_SCENE_IDS.filmNight,
      MEDIA_SCENE_IDS.morningRadio,
    ]);
    expect(scenesNamedIn({ scene: 'not-a-scene' })).toEqual([]);
  });

  it('offer nothing of it below 2.39, and owners and admins put steps in scenes from it', () => {
    expect(sceneMediaView(BEFORE, { role: 'owner' })).toEqual({ view: 'older' });
    expect(sceneMediaView(AT, { role: 'member' })).toEqual({ view: 'shown', edit: false });
    expect(sceneMediaView(AT, { role: 'admin' })).toEqual({ view: 'shown', edit: true });
  });
});

describe('what crosses', () => {
  it('never carries an address, a stream or a secret', () => {
    const all = strings([MEDIA_SCENE_CALL_EXAMPLES, FILM_NIGHT_WITHOUT_YES, MORNING_RADIO_NOT_GRANTED]);
    for (const s of all) {
      expect(s).not.toMatch(/:\/\/|\b\d{1,3}(?:\.\d{1,3}){3}\b|token|password|secret/i);
    }
    expect(MEDIA_SCENE_DIGESTS.filmNight).toMatch(/^[0-9a-f]{32}$/);
  });
});
