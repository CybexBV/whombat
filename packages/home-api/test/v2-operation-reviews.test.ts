import { HomeBoxCallOutput } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  OPERATION_ACCEPTED,
  OPERATION_DRAFT_REVIEW,
  OPERATION_EFFECTS,
  OPERATION_GAPS,
  OPERATION_GRANT,
  OPERATION_REFS,
  OPERATION_REFUSALS,
  OPERATION_REVIEW_EXAMPLES,
  OPERATION_REVIEW_FIRST,
  OPERATION_REVIEW_REST,
  OPERATION_SCENE_REVIEW,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  errorForMinor,
  HeldOperationGrant,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_ENTITY_COVERAGE_MINOR,
  HOME_MESSAGE_MAX_BYTES,
  HOME_OPERATION_REVIEWS_MINOR,
  HomeAnswer,
  HomeError,
  homeBoxTakesReviews,
  homeJsonBytes,
  ImportCommitted,
  ImportOperationGap,
  ImportOperationGaps,
  ImportPreview,
  OPERATION_PAGE_MAX,
  OperationAcceptance,
  OperationEffect,
  OperationGrant,
  OperationIssue,
  OperationPartialScene,
  OperationRefusal,
  OperationReview,
  operationError,
  operationGrantCanonical,
  RuleSaveOutput,
  RuleSwitchOutput,
  RulesOperationsInput,
  RulesOperationsOutput,
  readCall,
  SceneSaveOutput,
} from '../src/v2/index.js';

const CALL = 'rules.operations';
const before = HOME_OPERATION_REVIEWS_MINOR - 1;
const at = HOME_OPERATION_REVIEWS_MINOR;
const BOX = { major: 2, minor: at };
const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const reviews = (review: unknown) => OperationReview.safeParse(review).success;
const effects = (effect: unknown) => OperationEffect.safeParse(effect).success;
const whole = [...OPERATION_REVIEW_FIRST.effects, ...OPERATION_REVIEW_REST.effects];
const write0 = OPERATION_EFFECTS[0];
const moveEffect = OPERATION_EFFECTS[10];

describe('Home API 2.28: operation reviews', () => {
  it('is the minor after entity coverage, with one new call for owners and admins only', () => {
    expect(HOME_OPERATION_REVIEWS_MINOR).toBe(HOME_ENTITY_COVERAGE_MINOR + 1);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(at);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === at)).toEqual([CALL]);
    const spec = HOME_CALLS[CALL];
    expect(spec).toMatchObject({ answeredBy: 'home_box', need: 'admin', screens: false, agents: false });
    expect(spec.changes).toBe('nothing');
    expect(CALL_EXAMPLES[CALL]).toBe(OPERATION_REVIEW_EXAMPLES.first);
  });

  it('is unknown to an older app or an older Home box', () => {
    const { input } = OPERATION_REVIEW_EXAMPLES.first;
    expect(readCall('home_box', CALL, input, before, at)).toEqual({
      ok: false,
      error: { code: 'unknown_call', call: CALL },
    });
    expect(readCall('home_box', CALL, input, at, before).ok).toBe(false);
    expect(readCall('home_box', CALL, input, at, at).ok).toBe(true);
    expect(readCall('whombat', CALL, input, at, at).ok).toBe(false);
  });

  it('answers the owner and admins in their own session, never a member, a screen or an assistant', () => {
    expect(askerRefusal(CALL, person('owner'))).toBeNull();
    expect(askerRefusal(CALL, person('admin'))).toBeNull();
    expect(askerRefusal(CALL, person('member'))).toEqual({ code: 'not_allowed', need: 'admin' });
    expect(askerRefusal(CALL, { who: 'agent', role: 'owner', jobs: ['agents'] })).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
    expect(askerRefusal(CALL, { who: 'screen', jobs: ['screens'] })).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
  });

  it('reads every example, there and back', () => {
    for (const [name, { input, output }] of Object.entries(OPERATION_REVIEW_EXAMPLES)) {
      expect(RulesOperationsInput.safeParse(input).success, name).toBe(true);
      const read = RulesOperationsOutput.safeParse(output);
      expect(read.success, name).toBe(true);
      expect(RulesOperationsOutput.parse(JSON.parse(JSON.stringify(read.data)))).toEqual(read.data);
      expect(HomeAnswer.safeParse({ ok: true, api: BOX, output }).success, name).toBe(true);
    }
  });
});

describe('the complete ordered effects', () => {
  it('pages through one review in order, each page bound to its digest', () => {
    expect(whole.map((e) => e.order)).toEqual([...Array(11).keys()]);
    expect(OPERATION_REVIEW_FIRST.next).toEqual({ digest: OPERATION_REVIEW_FIRST.digest, from: 6 });
    expect(OPERATION_REVIEW_REST.from).toBe(6);
    const count = (kind: string) => whole.filter((e) => e.kind === kind).length;
    expect(OPERATION_REVIEW_FIRST.counts).toEqual({
      effects: whole.length,
      writes: count('write'),
      scenes: count('scene'),
      quiet: count('quiet'),
      waits: count('wait'),
      other: count('other'),
      issues: whole.filter((e) => e.issue !== null).length,
      blocking: whole.filter((e) => e.issue?.blocks).length,
    });
  });

  it('keeps nested branches, quiet paths, waits, scripts and each scene’s steps in place', () => {
    const scene = whole.findIndex((e) => e.kind === 'scene');
    expect(whole[scene]).toMatchObject({
      scene: OPERATION_REFS.scene,
      when: [{ guard: 'branch', index: 0 }],
    });
    // The scene's steps follow its header in order, each under the same branch.
    expect(whole.slice(scene + 1, scene + 4).map((e) => (e.kind === 'write' ? e.inScene : null))).toEqual([
      { scene: OPERATION_REFS.scene, step: 0 },
      { scene: OPERATION_REFS.scene, step: 1 },
      { scene: OPERATION_REFS.scene, step: 2 },
    ]);
    const quiet = whole.filter((e) => e.kind === 'quiet');
    expect(quiet.map((e) => [e.path, e.when.map((w) => w.guard)])).toEqual([
      ['actions[1].otherwise', ['otherwise']],
      ['actions[5].branches[0]', ['parallel']],
    ]);
    expect(whole.find((e) => e.when.some((w) => w.guard === 'waited_script'))).toMatchObject({
      kind: 'write',
      operation: 'position',
    });
    expect(whole.find((e) => e.kind === 'wait')).toMatchObject({ for: 'time', seconds: 300 });
    expect(whole.find((e) => e.kind === 'other')).toMatchObject({ action: 'notify' });
  });

  it('shows a stale grant without refusing what a switch would approve anew', () => {
    expect(moveEffect.issue).toEqual({ problem: 'stale_grant', option: null, range: null, blocks: false });
    expect(OPERATION_REVIEW_FIRST.held).toMatchObject({ state: 'reviewed', changed: ['move'] });
    expect(OPERATION_REVIEW_FIRST.accepts).toBe(true);
    expect(OPERATION_REVIEW_FIRST.grant).toEqual(OPERATION_GRANT);
    expect(OPERATION_REVIEW_FIRST.grant?.operations.map((o) => o.operation)).toEqual([
      'brightness',
      'color_temperature',
      'move',
      'position',
      'switch',
    ]);
  });

  it('accepts only a whole list with no blocking problem and no partial scene', () => {
    const r = OPERATION_REVIEW_REST;
    expect(reviews(r)).toBe(true);
    expect(reviews({ ...r, complete: false })).toBe(false);
    expect(reviews({ ...r, counts: { ...r.counts, issues: 2, blocking: 1 } })).toBe(false);
    expect(
      reviews({
        ...r,
        partialScenes: [{ scene: OPERATION_REFS.partScene, why: 'bring_in', steps: 2, leftOut: 2 }],
      }),
    ).toBe(false);
    expect(reviews({ ...r, partialScenesMore: 1 })).toBe(false);
    expect(reviews({ ...r, grant: null })).toBe(false);
    expect(reviews({ ...r, grant: { ...OPERATION_GRANT, catalogue: 1 } })).toBe(false);
    const d = OPERATION_DRAFT_REVIEW;
    expect(reviews(d)).toBe(true);
    expect(reviews({ ...d, accepts: true })).toBe(false);
    expect(reviews({ ...d, grant: OPERATION_GRANT })).toBe(false);
    expect(reviews({ ...d, held: OPERATION_REVIEW_FIRST.held })).toBe(false);
  });

  it('lets only an approval or a channel still to set up pass; a partial scene or a wrong option always blocks', () => {
    const issue = (problem: string, blocks: boolean) =>
      OperationIssue.safeParse({ problem, option: null, range: null, blocks }).success;
    expect(issue('stale_grant', false)).toBe(true);
    expect(issue('unapproved_destination', false)).toBe(true);
    for (const problem of [
      'partial_scene',
      'too_many_steps',
      'not_for_scenes',
      'unknown_operation',
      'wrong_target',
    ])
      expect(issue(problem, false), problem).toBe(false);
    expect(
      OperationIssue.safeParse({ problem: 'out_of_range', option: 'percent', range: null, blocks: false })
        .success,
    ).toBe(false);
  });

  it('says a partial scene with its steps and those a run leaves out', () => {
    expect(OPERATION_DRAFT_REVIEW.partialScenes).toEqual([
      { scene: OPERATION_REFS.partScene, why: 'bring_in', steps: 1, leftOut: 1 },
    ]);
    const partial = (s: unknown) => OperationPartialScene.safeParse(s).success;
    const scene = OPERATION_REFS.partScene;
    expect(partial({ scene, why: 'bring_in', steps: 4, leftOut: 3 })).toBe(false);
    expect(partial({ scene, why: 'steps', steps: 4, leftOut: 5 })).toBe(false);
    expect(partial({ scene, why: 'steps', steps: 4, leftOut: 0 })).toBe(false);
    expect(partial({ scene, why: 'too_many_steps', steps: 40, leftOut: 8 })).toBe(true);
    expect(partial({ scene: null, why: 'gone', steps: 0, leftOut: 0 })).toBe(true);
    expect(partial({ scene: null, why: 'steps', steps: 2, leftOut: 1 })).toBe(false);
    expect(partial({ scene, why: 'empty', steps: 1, leftOut: 0 })).toBe(false);
  });

  it('refuses a page out of order, past its bound or bound to another review', () => {
    const f = OPERATION_REVIEW_FIRST;
    expect(reviews({ ...f, next: { ...f.next, digest: OPERATION_SCENE_REVIEW.digest } })).toBe(false);
    expect(reviews({ ...f, next: { ...f.next, from: 7 } })).toBe(false);
    expect(reviews({ ...f, next: null })).toBe(false);
    expect(reviews({ ...f, effects: [...f.effects].reverse() })).toBe(false);
    expect(reviews({ ...f, from: 1 })).toBe(false);
    const many = Array.from({ length: OPERATION_PAGE_MAX + 1 }, (_, i) => ({ ...write0, order: i }));
    const counts = {
      ...f.counts,
      effects: many.length,
      writes: many.length,
      scenes: 0,
      quiet: 0,
      waits: 0,
      other: 0,
    };
    expect(reviews({ ...f, counts: { ...counts, issues: 0 }, effects: many, next: null })).toBe(false);
    const limit = (n: number) =>
      RulesOperationsInput.safeParse({ view: 'review', of: f.of, limit: n }).success;
    expect(limit(OPERATION_PAGE_MAX)).toBe(true);
    expect(limit(OPERATION_PAGE_MAX + 1)).toBe(false);
  });

  it('keeps a full page within one message, and refuses one that would not fit', () => {
    const deep = `actions[0]${'.branches[0].actions[0]'.repeat(3)}`;
    const guards = [0, 1, 2].map((i) => ({
      at: `actions[0]${'.branches[0].actions[0]'.repeat(i)}`,
      guard: 'branch',
      index: 0,
    }));
    const page = (path: string, when: unknown[]) =>
      Array.from({ length: OPERATION_PAGE_MAX }, (_, i) => ({ ...write0, order: i, path, when }));
    const counts = {
      effects: OPERATION_PAGE_MAX,
      writes: OPERATION_PAGE_MAX,
      scenes: 0,
      quiet: 0,
      waits: 0,
      other: 0,
      issues: 0,
      blocking: 0,
    };
    const base = { ...OPERATION_REVIEW_FIRST, from: 0, counts, next: null, held: null };
    const usual = { ...base, effects: page(deep, guards) };
    expect(reviews(usual)).toBe(true);
    expect(homeJsonBytes({ status: 'review', review: usual })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    // Eight levels of long places on every effect: the Home box sends fewer and `next` goes on.
    const longest = `actions[0]${'.branches[0].actions[0]'.repeat(10)}`;
    const eight = Array.from({ length: 8 }, () => ({ at: longest, guard: 'branch', index: 0 }));
    expect(reviews({ ...base, effects: page(longest, eight) })).toBe(false);
  });
});

describe('no value, message or Home Assistant id crosses', () => {
  it('refuses an effect carrying what it would set', () => {
    expect(effects(write0)).toBe(true);
    expect(effects({ ...write0, percent: 40 })).toBe(false);
    expect(effects({ ...write0, wanted: { kind: 'on', on: true } })).toBe(false);
    expect(effects({ ...OPERATION_EFFECTS[8], message: 'Everyone left' })).toBe(false);
  });

  it('names a place by step words and numbers only', () => {
    expect(effects({ ...write0, path: 'actions[0].data.message' })).toBe(false);
    expect(effects({ ...write0, path: 'actions[0] then' })).toBe(false);
    expect(effects({ ...write0, path: `actions[0]${'.actions[0]'.repeat(30)}` })).toBe(false);
    expect(effects({ ...write0, when: [{ at: 'actions[0]', guard: 'branch', index: null }] })).toBe(false);
    expect(effects({ ...write0, when: [{ at: 'actions[0]', guard: 'otherwise', index: 1 }] })).toBe(false);
  });

  it('never repeats an operation the catalogue doesn’t have', () => {
    const unknown = { problem: 'unknown_operation', option: null, range: null, blocks: true };
    expect(effects({ ...write0, operation: null, terms: null, issue: unknown })).toBe(true);
    expect(effects({ ...write0, operation: 'turn_on', terms: null, issue: unknown })).toBe(false);
    expect(effects({ ...write0, operation: 'turn_on', issue: unknown })).toBe(false);
    expect(effects({ ...write0, operation: null, terms: null, issue: null })).toBe(false);
    expect(effects({ ...OPERATION_EFFECTS[8], action: null, issue: null })).toBe(false);
  });

  it('names an option and its range, never its value', () => {
    const issue = (i: object) =>
      OperationIssue.safeParse({ option: null, range: null, blocks: true, ...i }).success;
    expect(issue({ problem: 'missing_option', option: 'percent' })).toBe(true);
    expect(issue({ problem: 'wrong_target', option: 'percent' })).toBe(false);
    expect(issue({ problem: 'missing_option', range: { kind: 'word' } })).toBe(false);
    expect(issue({ problem: 'out_of_range', option: 'percent', value: 140 })).toBe(false);
    expect(
      issue({
        problem: 'out_of_range',
        option: 'percent',
        range: { kind: 'number', min: 100, max: 0, unit: '%' },
      }),
    ).toBe(false);
  });

  it('refuses a review of a Home Assistant id', () => {
    expect(
      RulesOperationsInput.safeParse({ view: 'review', of: { of: 'scene', scene: 'scene.evening' } }).success,
    ).toBe(false);
  });
});

describe('grants', () => {
  it('holds each operation once, in order, and a changed one is one it holds', () => {
    expect(OperationGrant.safeParse(OPERATION_GRANT).success).toBe(true);
    const ops = OPERATION_GRANT.operations;
    expect(OperationGrant.safeParse({ ...OPERATION_GRANT, operations: [...ops].reverse() }).success).toBe(
      false,
    );
    expect(OperationGrant.safeParse({ ...OPERATION_GRANT, operations: [ops[0], ops[0]] }).success).toBe(
      false,
    );
    const held = { state: 'reviewed', ...OPERATION_GRANT, changed: ['valve'] };
    expect(HeldOperationGrant.safeParse(held).success).toBe(false);
    expect(HeldOperationGrant.safeParse({ ...held, changed: ['move'] }).success).toBe(true);
    expect(HeldOperationGrant.safeParse({ state: 'unreadable' }).success).toBe(true);
  });

  it('hashes the same operations the same, whatever the order or catalogue version', () => {
    const ops = OPERATION_GRANT.operations;
    expect(operationGrantCanonical([...ops].reverse())).toBe(operationGrantCanonical(ops));
    expect(operationGrantCanonical(ops)).toBe(JSON.stringify(ops.map((o) => [o.operation, o.digest])));
    expect(operationGrantCanonical(ops.slice(1))).not.toBe(operationGrantCanonical(ops));
  });
});

describe('saves and switches name the review and answer the grant', () => {
  const switchOn = { rule: OPERATION_REFS.rule, on: true, reviewed: OPERATION_REVIEW_FIRST.digest };

  it('names each other member of a reviewed group exactly once, only when switching on', () => {
    const peer = { rule: 'hr_aaaaaaaaaaaaaaaa', reviewed: OPERATION_REVIEW_FIRST.digest };
    const input = { ...switchOn, together: [peer] };
    const read = (v: unknown) => readCall('home_box', 'rules.switch', v, at, at).ok;
    expect(read(input)).toBe(true);
    expect(readCall('home_box', 'rules.switch', input, before, at).ok).toBe(false);
    expect(read({ ...input, reviewed: undefined })).toBe(false);
    expect(read({ ...input, on: false })).toBe(false);
    expect(read({ ...input, together: [peer, peer] })).toBe(false);
    expect(read({ ...input, together: [{ ...peer, rule: switchOn.rule }] })).toBe(false);
    const page = (together: string[]) =>
      OperationReview.safeParse({ ...OPERATION_REVIEW_FIRST, together }).success;
    expect(page([peer.rule])).toBe(true);
    expect(page([peer.rule, peer.rule])).toBe(false);
    expect(page([switchOn.rule])).toBe(false);
    expect(OperationReview.safeParse({ ...OPERATION_DRAFT_REVIEW, together: [peer.rule] }).success).toBe(
      false,
    );
  });

  it('takes `reviewed` from 2.28, and refuses it from an older app', () => {
    for (const [call, input] of [
      ['rules.switch', switchOn],
      ['rules.save', { draft: OPERATION_REFS.draft, reviewed: OPERATION_DRAFT_REVIEW.digest }],
      ['scenes.save', { draft: OPERATION_REFS.draft, reviewed: OPERATION_SCENE_REVIEW.digest }],
    ] as const) {
      expect(readCall('home_box', call, input, at, at), call).toMatchObject({ ok: true, input });
      expect(readCall('home_box', call, input, before, at), call).toEqual({
        ok: false,
        error: { code: 'invalid_input', paths: ['reviewed'] },
      });
      const { reviewed: _reviewed, ...older } = input;
      expect(readCall('home_box', call, older, before, at).ok, call).toBe(true);
      expect(readCall('home_box', call, { ...input, grant: 'all' }, at, at).ok, call).toBe(false);
    }
    expect(homeBoxTakesReviews({ major: 2, minor: before })).toBe(false);
    expect(homeBoxTakesReviews(BOX)).toBe(true);
    expect(homeBoxTakesReviews({ major: 3, minor: 0 })).toBe(false);
  });

  it('answers the grant a switch or save stored, which an older app never hears', () => {
    expect(OperationAcceptance.safeParse(OPERATION_ACCEPTED).success).toBe(true);
    expect(
      OperationAcceptance.safeParse({ ...OPERATION_ACCEPTED, grant: { ...OPERATION_GRANT, digest: 'grant' } })
        .success,
    ).toBe(false);
    for (const [call, schema] of [
      ['rules.switch', RuleSwitchOutput],
      ['rules.save', RuleSaveOutput],
      ['scenes.save', SceneSaveOutput],
    ] as const) {
      const row = CALL_EXAMPLES[call].output;
      const answer = { ...row, accepted: OPERATION_ACCEPTED };
      expect(schema.safeParse(answer).success, call).toBe(true);
      expect(HOME_CALLS[call].output.safeParse(answer).success, call).toBe(true);
      expect(answerForMinor(call, answer as never, at)).toEqual(answer);
      expect(answerForMinor(call, answer as never, before)).toEqual(row);
    }
  });
});

describe('typed refusals beside the errors older apps know', () => {
  const VALUE = 'reading-lamp.on';

  it('says each refusal as the error Home gave before, with why', () => {
    expect(operationError(OPERATION_REFUSALS.outOfRange, null)).toEqual({
      code: 'invalid_input',
      paths: ['actions[1]'],
      operation: OPERATION_REFUSALS.outOfRange,
    });
    expect(operationError(OPERATION_REFUSALS.partialScene, null)).toMatchObject({
      code: 'invalid_input',
      paths: ['actions[0]'],
    });
    expect(operationError(OPERATION_REFUSALS.otherWriter, VALUE)).toMatchObject({
      code: 'not_controllable',
      value: VALUE,
      why: 'read_only',
    });
    expect(operationError(OPERATION_REFUSALS.otherWriter, null)).toMatchObject({ code: 'invalid_input' });
    expect(operationError(OPERATION_REFUSALS.reviewChanged, null)).toMatchObject({ code: 'expired' });
    expect(
      operationError({ ...OPERATION_REFUSALS.otherWriter, problem: 'stale_grant' }, VALUE),
    ).toMatchObject({ code: 'expired' });
    expect(operationError(OPERATION_REFUSALS.incomplete, null)).toMatchObject({
      code: 'invalid_input',
      paths: ['actions'],
    });
  });

  it('is heard in full from 2.28 and as before below it, also through Whombat’s session', () => {
    const legacy = [
      { code: 'invalid_input', paths: ['actions[1]'] },
      { code: 'invalid_input', paths: ['actions[0]'] },
      { code: 'not_controllable', value: VALUE, why: 'read_only' },
      { code: 'expired' },
      { code: 'invalid_input', paths: ['actions'] },
    ];
    const errors = [
      operationError(OPERATION_REFUSALS.outOfRange, null),
      operationError(OPERATION_REFUSALS.partialScene, null),
      operationError(OPERATION_REFUSALS.otherWriter, VALUE),
      operationError(OPERATION_REFUSALS.reviewChanged, null),
      operationError(OPERATION_REFUSALS.incomplete, null),
    ];
    errors.forEach((error, i) => {
      expect(HomeError.parse(error)).toEqual(error);
      expect(HomeAnswer.safeParse({ ok: false, api: BOX, error }).success).toBe(true);
      expect(errorForMinor(error, at, BOX)).toEqual(error);
      expect(errorForMinor(error, before, BOX)).toEqual(legacy[i]);
      expect(errorForMinor(error, 13, BOX)).toEqual(legacy[i]);
      // Whombat's session request carries it and drops what it doesn't know.
      const carried = HomeBoxCallOutput.parse({ ok: false, api: BOX, error });
      expect(carried).toEqual({ ok: false, api: BOX, error: legacy[i] });
    });
  });

  it('keeps a long place within an error’s path', () => {
    const long = `actions[0]${'.branches[0].actions[0]'.repeat(8)}`;
    const error = operationError({ ...OPERATION_REFUSALS.outOfRange, at: long }, null);
    expect(HomeError.safeParse(error).success).toBe(true);
    expect(error).toMatchObject({ paths: [long.slice(0, 120)], operation: { at: long } });
  });

  it('refuses a refusal that carries a value or repeats an unknown operation', () => {
    const refusal = (r: object) =>
      OperationRefusal.safeParse({ ...OPERATION_REFUSALS.outOfRange, ...r }).success;
    expect(refusal({})).toBe(true);
    expect(refusal({ value: 140 })).toBe(false);
    expect(refusal({ at: null })).toBe(false);
    expect(refusal({ problem: 'unknown_operation', operation: 'turn_on', option: null, range: null })).toBe(
      false,
    );
    expect(
      OperationRefusal.safeParse({ ...OPERATION_REFUSALS.reviewChanged, at: 'actions[0]' }).success,
    ).toBe(false);
    expect(HomeError.safeParse({ code: 'expired', operation: { problem: 'review_changed' } }).success).toBe(
      false,
    );
  });
});

describe('Bring in’s report', () => {
  const counts = { gaps: 3, skipped: 0, partialScenes: 1 };

  it('counts gaps and partial scenes in its preview and commit, which an older app never hears', () => {
    const preview = { ...CALL_EXAMPLES['import.preview'].output, operations: counts };
    expect(ImportPreview.safeParse(preview).success).toBe(true);
    expect(answerForMinor('import.preview', preview as never, at)).toEqual(preview);
    expect(answerForMinor('import.preview', preview as never, before)).toEqual(
      CALL_EXAMPLES['import.preview'].output,
    );
    const committed = { added: 12, rooms: 4, operations: counts };
    expect(ImportCommitted.safeParse(committed).success).toBe(true);
    expect(HOME_CALLS['import.commit'].output.safeParse(committed).success).toBe(true);
    expect(answerForMinor('import.commit', committed, before)).toEqual({ added: 12, rooms: 4 });
    expect(
      ImportCommitted.safeParse({ ...committed, operations: { ...counts, service: 'light.turn_on' } })
        .success,
    ).toBe(false);
  });

  it('pages through the gaps by reason, family and the ledger’s own references', () => {
    expect(ImportOperationGaps.safeParse(OPERATION_GAPS).success).toBe(true);
    const g = OPERATION_GAPS;
    expect(ImportOperationGaps.safeParse({ ...g, total: 4 }).success).toBe(false);
    expect(ImportOperationGaps.safeParse({ ...g, next: { at: g.at, from: 3 }, total: 3 }).success).toBe(
      false,
    );
    const more = { ...g, total: 4, codes: [...g.codes.slice(0, 2), { code: 'unknown_service', count: 2 }] };
    const families = [
      { family: 'device', count: 2 },
      { family: 'other', count: 2 },
    ];
    expect(ImportOperationGaps.safeParse({ ...more, families, next: { at: g.at, from: 3 } }).success).toBe(
      true,
    );
    expect(
      ImportOperationGaps.safeParse({ ...more, families, next: { at: '2026-12-18T08:00:00+01:00', from: 3 } })
        .success,
    ).toBe(false);
  });

  it('never carries Home Assistant’s ids, files, templates or a household’s own service names', () => {
    const [light, templated, shell] = OPERATION_GAPS.gaps;
    const gap = (g: object) => ImportOperationGap.safeParse(g).success;
    expect([light, templated, shell].every(gap)).toBe(true);
    expect(gap({ ...light, original: 'automation.hall_motion' })).toBe(false);
    expect(gap({ ...light, id: 'hall_motion' })).toBe(false);
    expect(gap({ ...light, sourceFile: 'packages/hall.yaml' })).toBe(false);
    expect(gap({ ...light, part: OPERATION_REFS.part })).toBe(false);
    expect(gap({ ...shell, original: OPERATION_REFS.original })).toBe(false);
    expect(gap({ ...shell, service: 'open_garage' })).toBe(false);
    expect(gap({ ...light, family: 'message', domain: 'notify', service: 'mobile_app_phone' })).toBe(false);
    expect(gap({ ...templated, domain: 'light' })).toBe(false);
    expect(gap({ ...light, service: 'turn_{{ mode }}' })).toBe(false);
    expect(gap({ ...light, at: 'actions[0].data.message' })).toBe(false);
    expect(gap({ ...light, at: 'actions[0].then[0]{{ x }}' })).toBe(false);
    expect(gap({ ...light, code: 'unknown_service' })).toBe(false);
    expect(gap({ ...light, transition: 5 })).toBe(false);
  });
});
