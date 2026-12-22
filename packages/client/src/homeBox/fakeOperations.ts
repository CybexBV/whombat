/** Operation reviews over the demo's own rule bodies and scenes. No device action is performed here. */
import { sha256Hex } from '@whombat/core/audit';
import {
  type HomeError,
  IMPORT_GAPS_PAGE_DEFAULT,
  ImportOperationGaps,
  OPERATION_PAGE_DEFAULT,
  OPERATION_PEERS_MAX,
  type OperationAcceptance,
  type OperationEffect,
  type OperationGrant,
  type OperationIssue,
  type OperationReview,
  type OperationReviewOf,
  type OperationTerms,
  operationError,
  operationGrantCanonical,
  type RuleBody,
  type RuleDo,
  type RuleSwitchReviewedInput,
  type RulesOperationsInput,
  type RulesOperationsOutput,
  type SceneRow,
} from '@whombat/home-api/v2';
import { OPERATION_GAPS } from '@whombat/home-api/v2/examples';
import { exampleControl, type FlowSubject, reviewFlow } from './fakeFlowSteps';
import { optionIssue } from './fakeLighting';

const digest = (text: string) => sha256Hex(text).slice(0, 32);
// The rule list may name a group, but a review carries only its peers' Home rule ids.
export function automationGroup(takesOver: readonly { entity: string }[]) {
  const first = takesOver[0];
  return first && takesOver.length === 1 ? digest(first.entity) : undefined;
}

type SetStep = SceneRow['sets'][number];
type Subject =
  | FlowSubject
  | { body: RuleBody; together?: string[] }
  | { scene: string; sets: SceneRow['sets'] };
type Demo = {
  seeded: boolean;
  now(): string;
  subject(of: OperationReviewOf): Subject | undefined;
  scene(id: string): SceneRow | undefined;
  /** What a room-off step switches off now (2.54); without it the step is said by its kind. */
  roomOff?(room: string, what: 'lights' | 'lights_and_devices'): { device: string; control: string }[];
  issue(step: SetStep): OperationIssue['problem'] | null;
};

const catalogue = 2;
const controls = new Map<string, [string, string | null, OperationTerms['privilege']]>([
  ['on', ['switch', null, 'everyday']],
  ['running', ['switch', null, 'everyday']],
  ['charging', ['switch', null, 'everyday']],
  ['brightness', ['brightness', '%', 'everyday']],
  ['level', ['brightness', '%', 'everyday']],
  ['position', ['position', '%', 'everyday']],
  ['move', ['move', null, 'everyday']],
  ['air-set-to', ['setpoint', '°C', 'climate']],
  ['min-soc', ['min_soc', '%', 'energy']],
  ['grid-setpoint', ['grid_setpoint', 'W', 'energy']],
  ['inverter', ['inverter_mode', null, 'energy']],
  ['set-to', ['setpoint', '°C', 'climate']],
  ['current', ['current', 'A', 'energy']],
  ['colour', ['colour', null, 'everyday']],
  ['colour-temperature', ['color_temperature', 'K', 'everyday']],
]);
const issue = (problem: OperationIssue['problem']): OperationIssue => ({
  problem,
  option: null,
  range: null,
  blocks: true,
});
const missing = { status: 'refused', why: 'not_found', digest: null } as const;
const changed = (digest: string | null) => ({ status: 'refused', why: 'changed', digest }) as const;

export function createDemoOperations(demo: Demo) {
  const held = new Map<string, OperationGrant>();
  const partial = new Map<string, string>();
  let importedAt: string | null = null;
  let lastImport = 0;
  const counts = { gaps: OPERATION_GAPS.total, skipped: OPERATION_GAPS.skipped, partialScenes: 1 };
  function bringIn(scene: SceneRow | undefined) {
    // Repeated imports in one tick still invalidate a page of the preceding import.
    lastImport = Math.max(lastImport + 1, Date.parse(demo.now()));
    importedAt = new Date(lastImport).toISOString();
    if (scene) partial.set(scene.scene, JSON.stringify(scene.sets));
  }
  function gaps({ page, limit }: Extract<RulesOperationsInput, { view: 'gaps' }>): RulesOperationsOutput {
    if (page && page.at !== importedAt) return changed(null);
    if (!importedAt) return { status: 'gaps', gaps: null };
    const from = page?.from ?? 0;
    if (from >= counts.gaps) return changed(null);
    const rows = OPERATION_GAPS.gaps
      .slice(from, from + (limit ?? IMPORT_GAPS_PAGE_DEFAULT))
      .map((row) => ({ ...row, original: null, part: null })); // No corresponding originals in this demo's ledger.
    const end = from + rows.length;
    return {
      status: 'gaps',
      gaps: ImportOperationGaps.parse({
        ...OPERATION_GAPS,
        at: importedAt,
        from,
        gaps: rows,
        next: end < counts.gaps ? { at: importedAt, from: end } : null,
      }),
    };
  }

  function build(of: OperationReviewOf, subject = demo.subject(of)): OperationReview | null {
    if (!subject) return null;
    const together = 'body' in subject ? (subject.together ?? []) : [];
    const effects: OperationEffect[] = [];
    const steps: SetStep[] = [];
    const partialScenes: OperationReview['partialScenes'] = [];
    const entries = new Map<string, string>();
    function write(
      step: SetStep,
      path: string,
      when: OperationEffect['when'],
      inScene: { scene: string; step: number } | null,
    ) {
      const fixture =
        demo.seeded && subject && 'flow' in subject && exampleControl(`${step.device}.${step.control}`);
      const entry = controls.get(fixture ? 'on' : step.control);
      const operation = entry?.[0] === 'move' && step.value === 'stop' ? 'stop' : (entry?.[0] ?? null);
      const terms: OperationTerms | null = entry
        ? {
            unit: entry[1],
            privilege: entry[2],
            retry: operation === 'move' ? 'never' : 'same_value',
            feedback: operation === 'move' ? 'movement' : operation === 'stop' ? 'none' : 'reading',
          }
        : null;
      const problem = fixture ? null : entry ? demo.issue(step) : ('unknown_operation' as const);
      let reason = problem ? issue(problem) : null;
      if ((!problem || problem === 'out_of_range') && terms?.unit === '%') {
        if (typeof step.value !== 'number') reason = issue('wrong_type');
        else if (step.value < 0 || step.value > 100 || !Number.isInteger(step.value))
          reason = {
            ...issue('out_of_range'),
            option: 'percent',
            range: { kind: 'number', min: 0, max: 100, unit: '%' },
          };
      } else if (!problem && operation === 'switch' && typeof step.value !== 'boolean')
        reason = issue('wrong_type');
      if (!problem && operation === 'setpoint') {
        if (typeof step.value !== 'number') reason = issue('wrong_type');
        else if (step.value < 5 || step.value > 30 || !Number.isInteger(step.value * 2))
          reason = {
            ...issue('out_of_range'),
            option: 'celsius',
            range: { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' },
          };
      }
      if (!problem && operation === 'current') {
        if (typeof step.value !== 'number') reason = issue('wrong_type');
        else if (step.value < 6 || step.value > 32 || !Number.isInteger(step.value))
          reason = {
            ...issue('out_of_range'),
            option: 'amps',
            range: { kind: 'number', min: 6, max: 32, step: 1, unit: 'A' },
          };
      }
      if (!reason) reason = optionIssue(step);
      if (operation && inScene && demo.scene(inScene.scene)?.from && terms?.privilege === 'energy')
        reason = issue('not_for_scenes');
      if (operation) entries.set(operation, digest(JSON.stringify([operation, terms])));
      steps.push(step);
      effects.push({
        kind: 'write',
        order: effects.length,
        path,
        when,
        issue: reason,
        device: step.device,
        value: `${step.device}.${step.control}`,
        operation,
        terms,
        inScene,
      });
    }
    function expand(
      scene: string,
      sets: SceneRow['sets'] | undefined,
      path: string,
      when: OperationEffect['when'],
    ) {
      const incomplete = !sets || partial.get(scene) === JSON.stringify(sets);
      const order = effects.length;
      effects.push({
        kind: 'scene',
        order,
        path,
        when,
        scene,
        issue: incomplete ? issue('partial_scene') : null,
      });
      sets?.forEach((step, i) => {
        write(step, `${path}.scene[${i}]`, when, { scene, step: i });
      });
      const leftOut = incomplete
        ? (sets?.length ?? 0)
        : effects.slice(order + 1).filter((e) => e.issue?.blocks).length;
      if (incomplete || leftOut)
        partialScenes.push({
          scene,
          why: !sets ? 'gone' : incomplete ? 'bring_in' : 'steps',
          steps: sets?.length ?? 0,
          leftOut,
        });
    }
    function actions(list: RuleDo[], at: string, when: OperationEffect['when']) {
      list.forEach((step, index) => {
        const path = `${at}[${index}]`;
        const base = { path, when, order: effects.length, issue: null };
        if (step.do === 'set') write(step, path, when, null);
        else if (step.do === 'scene') expand(step.scene, demo.scene(step.scene)?.sets, path, when);
        else if (step.do === 'wait')
          effects.push({ ...base, kind: 'wait', for: 'time', seconds: step.seconds });
        // A room off is each light and device it switches off now, named one by one.
        else if (step.do === 'room_off' && demo.roomOff)
          demo.roomOff(step.room, step.what).forEach((off, n) => {
            write({ ...off, value: false }, `${path}.actions[${n}]`, when, null);
          });
        else effects.push({ ...base, kind: 'other', action: step.do === 'media' ? 'media_action' : step.do });
      });
    }
    if ('scene' in subject) expand(subject.scene, subject.sets, 'scene', []);
    else if ('flow' in subject)
      reviewFlow(subject, effects, write, (id, path, when) => expand(id, demo.scene(id)?.sets, path, when));
    else if (subject.body.kind === 'program')
      effects.push({ kind: 'other', action: 'program', order: 0, path: 'actions[0]', when: [], issue: null });
    else {
      const body = subject.body;
      actions(body.do, 'actions', []);
      if (body.until) {
        const at = `actions[${body.do.length}]`;
        actions(body.until.do, `${at}.actions`, [{ at, guard: 'until', index: null }]);
      }
    }
    const count = (kind: OperationEffect['kind']) => effects.filter((e) => e.kind === kind).length;
    const blocking = effects.filter((e) => e.issue?.blocks).length;
    const complete = together.length <= OPERATION_PEERS_MAX;
    const accepts = complete && !blocking && !partialScenes.length;
    const operations = [...entries]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([operation, digest]) => ({ operation, digest }));
    const grant = { catalogue, operations, digest: digest(operationGrantCanonical(operations)) };
    const current = of.of === 'draft' ? undefined : held.get(of.of === 'rule' ? of.rule : of.scene);
    return {
      of,
      ...(complete && together.length ? { together } : {}),
      at: demo.now(),
      catalogue,
      complete,
      accepts,
      // Include requested settings and expanded scene values only in the hash, never in the answer.
      digest: digest(JSON.stringify([catalogue, subject, steps, effects])),
      counts: {
        effects: effects.length,
        writes: count('write'),
        scenes: count('scene'),
        quiet: count('quiet'),
        waits: count('wait'),
        other: count('other'),
        issues: blocking,
        blocking,
      },
      partialScenes,
      partialScenesMore: 0,
      held: current ? { ...current, state: 'reviewed', changed: [] } : null,
      grant: accepts ? grant : null,
      effects,
      from: 0,
      next: null,
    };
  }

  function read(input: RulesOperationsInput): RulesOperationsOutput {
    if (input.view === 'gaps') return gaps(input);
    const review = build(input.of);
    if (!review) return missing;
    const from = input.page?.from ?? 0;
    if (input.page && (input.page.digest !== review.digest || from > review.effects.length))
      return changed(review.digest);
    const effects = review.effects.slice(from, from + (input.limit ?? OPERATION_PAGE_DEFAULT));
    const end = from + effects.length;
    return {
      status: 'review',
      review: {
        ...review,
        from,
        effects,
        next: end < review.effects.length ? { from: end, digest: review.digest } : null,
      },
    };
  }

  /** No grant is written until the caller has checked every peer and the save can commit. */
  function check(
    of: OperationReviewOf,
    reviewed?: string,
    together: RuleSwitchReviewedInput['together'] = [],
    activate = true,
  ): { error: HomeError } | { commit(id: string): { accepted?: OperationAcceptance } } {
    const review = build(of);
    if (!review) return { error: { code: 'not_found', what: of.of } };
    const peers = review.together ?? [];
    const named = reviewed !== undefined;
    const grants = new Map<string, OperationGrant>();
    const refused = (problem: 'review_changed' | 'incomplete', digest = review.digest) => ({
      error: operationError(
        { problem, at: null, operation: null, range: null, option: null, scene: null, review: digest },
        null,
      ),
    });
    if (
      named &&
      (reviewed !== review.digest ||
        together.length !== peers.length ||
        peers.some((id) => !together.some((t) => t.rule === id)))
    )
      return refused('review_changed');
    // An unsupported fade or floor must not disappear even from a new rule saved off.
    if (
      !activate &&
      !review.effects.some(
        (e) => e.issue?.problem === 'unsupported_option' || e.issue?.problem === 'conflicting_options',
      )
    )
      return { commit: () => ({}) };
    for (const id of [null, ...peers]) {
      const current = id === null ? review : build({ of: 'rule', rule: id });
      if (!current) return refused('review_changed');
      if (named && id !== null && together.find((t) => t.rule === id)?.reviewed !== current.digest)
        return refused('review_changed', current.digest);
      const bad = current.effects.find((e) => e.issue?.blocks);
      if (bad?.issue) {
        const { problem, range, option } = bad.issue;
        return {
          error: operationError(
            {
              problem,
              range,
              option,
              at: bad.path,
              review: current.digest,
              operation: bad.kind === 'write' ? bad.operation : null,
              scene:
                bad.kind === 'scene' ? bad.scene : bad.kind === 'write' ? (bad.inScene?.scene ?? null) : null,
            },
            bad.kind === 'write' ? bad.value : null,
          ),
        };
      }
      if (!current.grant) return refused('incomplete', current.digest);
      if (id !== null) grants.set(id, current.grant);
    }
    return {
      commit(id) {
        if (!review.grant) return {};
        held.set(id, review.grant);
        for (const [peer, grant] of grants) held.set(peer, grant);
        return { accepted: { review: review.digest, named, grant: review.grant } };
      },
    };
  }
  return {
    read,
    build,
    check,
    counts,
    bringIn,
    incomplete(scene: string) {
      return !!build({ of: 'scene', scene })?.partialScenes.length;
    },
    clear() {
      importedAt = null;
      partial.clear();
    },
    remove(id: string) {
      held.delete(id);
      partial.delete(id);
    },
  };
}
