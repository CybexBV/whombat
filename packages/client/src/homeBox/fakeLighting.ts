/** The workshop's lighting examples, alongside the lights and sensors already in the demo.
 * Like the workshop, this reads ordinary saved rules. It never simulates a successful run. */

import { sha256Hex } from '@whombat/core/audit';
import {
  deviceOfValue,
  LIGHT_OPTIONS_PAGE_MAX,
  LIGHTING_CANDIDATES_MAX,
  LIGHTING_FIELDS,
  LIGHTING_IMPORTS_PAGE_MAX,
  LIGHTING_STEPS_MAX,
  type LightingGap,
  type LightingGuard,
  type LightingProblem,
  type LightingReplace,
  type LightingRoutine,
  type LightingWrite,
  LightOptionsRow,
  type OperationIssue,
  type Reading,
  type ReviewedHold,
  type RuleBody,
  type RuleDetail,
  type RuleDo,
  type RuleDraft,
  type RuleIf,
  type RulesLightingInput,
  type RulesLightingOutput,
  type SceneRow,
  StepsBody,
} from '@whombat/home-api/v2';
import {
  LIGHT_OPTIONS,
  LIGHTING_EXAMPLES,
  LIGHTING_REFS,
  NIGHT_LANDING_BODY,
  NIGHT_LANDING_ROUTINE,
} from '@whombat/home-api/v2/examples';

const digest = (text: string) => sha256Hex(text).slice(0, 32);

type Steps = Extract<RuleBody, { kind: 'steps' }>;
type SetLight = Extract<RuleDo, { do: 'set' }>;
type Stored = Pick<RuleDetail, 'name' | 'body' | 'rooms' | 'on' | 'editable'> & {
  takesOver: { entity: string }[];
};
type Equipment = {
  id: string;
  name: string;
  room: string | null;
  kind: string;
  maker: string;
  values: readonly { id: string; reading: Reading | null; writable?: boolean }[];
};
type ReadingOfRule = Extract<RulesLightingOutput, { status: 'not_lighting' | 'routine' | 'refused' }>;
type Repair = Extract<RulesLightingOutput, { status: 'repair' }>;
type Prepared = {
  input: { rule: string; name: string; body: Steps; takesOver: string[] };
  finish(draft: RuleDraft): Repair;
};
type Slot = LightingProblem['slot'];
type Source = { value: string; name: string; room: string | null; slot: Slot; stale?: boolean };
const { landing, landingImported } = LIGHTING_REFS;
const original = NIGHT_LANDING_ROUTINE;
const lights = LIGHT_OPTIONS.map((l) => LightOptionsRow.parse(l));
const sensor = original.problems[0];
const spare = sensor?.candidates[0];
if (!sensor || !spare) throw new Error('Missing lighting repair example');
// The extra equipment belongs to the API's workshop story, not the dashboard's fixed inventory.
const sensors: Source[] = [
  { value: sensor.value, name: original.name, room: original.room, slot: 'occupancy', stale: true },
  { ...spare, room: original.room, slot: 'occupancy' },
  { value: original.guards[0].value, name: original.name, room: original.room, slot: 'level' },
];
export const exampleLight = (id: string) => lights.find((l) => l.value === id);
export const exampleSource = (id: string) => sensors.find((s) => s.value === id);

export const exampleDevices = new Set([...lights, ...sensors].map((s) => deviceOfValue(s.value)));
export function landingRule(imported: boolean, made: RuleDetail['made']): RuleDetail {
  const body = StepsBody.parse(NIGHT_LANDING_BODY);
  if (imported)
    for (const step of [...body.do, ...(body.until?.do ?? [])])
      if (step.do === 'set') {
        delete step.transitionMs;
        delete step.minLevel;
      }
  return {
    rule: imported ? landingImported : landing,
    name: original.name,
    says: original.name,
    kind: 'steps',
    body,
    rooms: [original.room],
    sets: [original.onSteps[0].value],
    on: !imported,
    takesOver: [],
    lastRun: null,
    problem: null,
    made,
    changed: made,
    editable: true,
    settings: [],
    runs: [],
  };
}

function options(device: Equipment): LightOptionsRow[] {
  if (device.kind !== 'light') return [];
  return device.values.flatMap(({ id, reading, writable }) => {
    const sets =
      reading?.kind === 'on'
        ? 'switch'
        : reading?.kind === 'colour'
          ? 'colour'
          : reading?.kind === 'number' && reading.unit === 'K'
            ? 'colour_temperature'
            : reading?.kind === 'number' && reading.unit === '%'
              ? 'level'
              : null;
    if (!sets || writable === false) return [];
    return [
      {
        device: device.id,
        name: device.name,
        room: device.room,
        value: id,
        sets,
        transition: device.maker === 'knx' ? ('no' as const) : ('unknown' as const),
        stepMs: null,
        maxTransitionMs: null,
        minLevel: null,
        maxLevel: null,
        floor: false,
      },
    ];
  });
}

export function optionIssue(
  step: Pick<SetLight, 'device' | 'control' | 'value' | 'transitionMs' | 'minLevel'>,
): OperationIssue | null {
  const row = exampleLight(`${step.device}.${step.control}`);
  const unsupported = (option: string): OperationIssue => ({
    problem: 'unsupported_option',
    option,
    range: null,
    blocks: true,
  });
  if (
    step.transitionMs !== undefined &&
    (!row?.stepMs ||
      step.transitionMs % row.stepMs !== 0 ||
      (row.maxTransitionMs !== null && step.transitionMs > row.maxTransitionMs))
  )
    return unsupported('transition_ms');
  if (step.minLevel !== undefined && !row?.floor) return unsupported('min_level');
  if (row?.sets === 'colour' && typeof step.value !== 'object')
    return { problem: 'wrong_type', option: null, range: null, blocks: true };
  if (
    row?.sets === 'level' &&
    typeof step.value === 'number' &&
    step.value !== 0 &&
    (step.value < (row.minLevel ?? 0) || step.value > (row.maxLevel ?? 100))
  )
    return {
      problem: 'out_of_range',
      option: 'percent',
      range: { kind: 'number', min: row.minLevel ?? 0, max: row.maxLevel ?? 100, unit: '%' },
      blocks: true,
    };
  return null;
}

function guards(c: RuleIf): LightingGuard[] {
  switch (c.if) {
    case 'time': {
      const result: LightingGuard[] = c.months ? [{ kind: 'season', months: c.months }] : [];
      if (c.to !== '24:00' || c.days) result.push({ kind: 'clock' });
      return result;
    }
    case 'sun':
      return [{ kind: 'sun' }];
    case 'value':
      return c.test.is === 'below' || c.test.is === 'above'
        ? [{ kind: 'level', value: c.value, test: c.test.is, than: c.test.than }]
        : [{ kind: 'state', value: c.value }];
    default:
      return [{ kind: 'other' }];
  }
}

/** Only rename reference fields. A state word, notification or requested setting is never a reference. */
function renamed(body: Steps, mapping: LightingReplace[]) {
  const result = StepsBody.parse(body);
  const rename = (value: string) => mapping.find((r) => r.from === value)?.to ?? value;
  for (const w of [...result.when, result.until?.when]) if (w?.on === 'value') w.value = rename(w.value);
  for (const c of result.onlyIf)
    for (const test of c.if === 'any' ? c.of : [c]) if (test.if === 'value') test.value = rename(test.value);
  for (const s of [...result.do, ...(result.until?.do ?? [])])
    if (s.do === 'set') {
      const id = rename(`${s.device}.${s.control}`);
      s.device = deviceOfValue(id);
      s.control = id.slice(s.device.length + 1);
    }
  return result;
}

function differences(a: LightingRoutine, b: LightingRoutine, left: Steps, right: Steps) {
  // The wire summary deliberately omits settings and clock bounds. Compare the full steps instead.
  function fields(r: LightingRoutine, body: Steps) {
    return {
      ...r,
      guards: body.onlyIf,
      ...(r.kind === 'button' ? { steps: body.do } : { onSteps: body.do, offSteps: body.until?.do }),
    };
  }
  const first: Record<string, unknown> = fields(a, left);
  const second: Record<string, unknown> = fields(b, right);
  return LIGHTING_FIELDS.filter((k) => JSON.stringify(first[k]) !== JSON.stringify(second[k]));
}

function refused(
  rule: string | null,
  why: Extract<RulesLightingOutput, { status: 'refused' }>['why'],
  value: string | null = null,
  current: string | null = null,
): ReadingOfRule {
  return { status: 'refused', rule, why, value, digest: current };
}
function page<T>(items: readonly T[], after: string | undefined, limit: number) {
  const cursor = (index: number) => `p${index}_${digest(JSON.stringify(items))}`;
  const start = after ? Number(after.slice(1).split('_')[0]) : 0;
  if (
    after !== undefined &&
    (!Number.isSafeInteger(start) || start < 1 || start >= items.length || after !== cursor(start))
  )
    return null;
  const slice = items.slice(start, start + limit);
  const end = start + slice.length;
  return { slice, next: end < items.length ? cursor(end) : null };
}

export function createDemoLighting(
  devices: () => Iterable<Equipment>,
  get: (id: string) => Stored | undefined,
  scene: (id: string) => SceneRow | undefined,
  partial: (id: string) => boolean,
) {
  const holds = new Map<string, ReviewedHold | null>([[landing, { ...original.hold }]]);
  let importedAt: string | null = null;
  const allLights = () => [...lights, ...Array.from(devices()).flatMap(options)];
  function sources(): Source[] {
    const all = [...sensors];
    for (const d of devices())
      for (const { id, reading } of d.values) {
        const slot =
          reading?.kind === 'presence'
            ? 'occupancy'
            : reading?.kind === 'number' && reading.unit === 'lx'
              ? 'level'
              : d.kind === 'button' && reading?.kind === 'state'
                ? 'button'
                : null;
        if (slot && !all.some((s) => s.value === id))
          all.push({ value: id, name: d.name, room: d.room, slot });
      }
    return all;
  }

  function references(body: Steps) {
    const used = new Set<string>();
    for (const w of [...body.when, body.until?.when]) if (w?.on === 'value') used.add(w.value);
    for (const c of body.onlyIf)
      for (const test of c.if === 'any' ? c.of : [c]) if (test.if === 'value') used.add(test.value);
    for (const w of [...body.do, ...(body.until?.do ?? [])]) {
      if (w.do === 'set') used.add(`${w.device}.${w.control}`);
      if (w.do === 'scene') for (const s of scene(w.scene)?.sets ?? []) used.add(`${s.device}.${s.control}`);
    }
    return used;
  }

  function read(rule: string, r = get(rule)): ReadingOfRule {
    if (!r) return refused(rule, 'not_found');
    const gap = (
      code: LightingGap['code'],
      part: LightingGap['part'],
      index: number | null = null,
      route: LightingGap['route'] = 'R4',
    ): ReadingOfRule => ({ status: 'not_lighting', rule, gaps: [{ code, part, index, route }], gapsMore: 0 });
    const body = r.body;
    if (body.kind !== 'steps') return gap('unreadable', 'rule');
    const first = body.when[0];
    const off = body.do.findIndex((d) => d.do === 'room_off');
    if (first?.on === 'button' && off >= 0) return gap('not_lighting_step', 'do', off);
    if (first?.on !== 'value') return gap('start_kind', 'when', 0);
    const button = first.test.is === 'state';
    if (body.when.length !== 1) return gap(button ? 'not_one_button' : 'quiet_per_input', 'when', 1, 'B2');
    if (first.for) return gap('held_movement', 'when', 0);
    if (!button && !(first.test.is === 'present' && first.test.present)) return gap('start_kind', 'when', 0);
    if (button && body.until) return gap('button_waits', 'until_when');
    if (!button) {
      if (!body.until) return gap('no_off', 'rule');
      const end = body.until.when;
      if (end.on !== 'value' || end.test.is !== 'present' || end.test.present)
        return gap('off_not_quiet', 'until_when', 0);
      if (end.value !== first.value) return gap('quiet_other_inputs', 'until_when', 0, 'B2');
    }
    const rows = allLights();
    const inputs = sources();
    const room = r.rooms.length === 1 ? (r.rooms[0] ?? null) : null;
    const problems: LightingProblem[] = [];
    const used = references(body);
    const checks = new Map<string, SetLight[]>();
    const output: LightingWrite[][] = [];
    for (const [part, list] of [
      ['do', body.do],
      ['until_do', body.until?.do ?? []],
    ] as const) {
      const writes: LightingWrite[] = [];
      let count = 0;
      for (const [index, s] of list.entries()) {
        if (s.do === 'scene') {
          const target = scene(s.scene);
          count += target?.sets.length ?? 0;
          if (!target || partial(s.scene))
            problems.push({
              slot: 'scene',
              value: null,
              scene: s.scene,
              why: target ? 'partial_scene' : 'gone',
              route: 'R5',
              option: null,
              candidates: [],
              candidatesMore: 0,
            });
          writes.push({ kind: 'scene', scene: s.scene });
        } else if (s.do === 'set') {
          const value = `${s.device}.${s.control}`;
          if (
            !rows.some((l) => l.value === value) &&
            !['level', 'brightness', 'on', 'colour', 'colour-temperature'].includes(s.control)
          )
            return gap('not_lighting_step', part, index);
          checks.set(value, [...(checks.get(value) ?? []), s]);
          writes.push({
            kind: 'set',
            value,
            transitionMs: s.transitionMs ?? null,
            minLevel: s.minLevel ?? null,
          });
          count++;
        } else return gap(s.do === 'wait' ? 'flow_step' : 'not_lighting_step', part, index);
        if (count > LIGHTING_STEPS_MAX) return gap('burst', part, index);
      }
      output.push(writes);
    }
    const onSteps = output[0] ?? [],
      offSteps = output[1] ?? [];
    if (!button) {
      const values = (list: LightingWrite[]) =>
        list.map((w) => (w.kind === 'set' ? w.value : w.scene)).sort();
      if (JSON.stringify(values(onSteps)) !== JSON.stringify(values(offSteps)))
        return gap('other_lights_off', 'until_do');
      if (body.do.some((s) => s.do === 'set' && (s.value === false || s.value === 0)))
        return gap('no_light_on', 'do');
      if (body.until?.do.some((s) => s.do === 'set' && s.value !== false && s.value !== 0))
        return gap('no_light_off', 'until_do');
    }
    const conditions = body.onlyIf.flatMap(guards);
    function problem(
      slot: Slot,
      value: string,
      why: LightingProblem['why'],
      available: { value: string; name: string; room: string | null }[],
      option: LightingProblem['option'] = null,
    ) {
      const choices = available.filter((c) => c.room === room && !used.has(c.value));
      const candidates = choices
        .slice(0, LIGHTING_CANDIDATES_MAX)
        .map(({ value, name }) => ({ value, name }));
      problems.push({
        slot,
        value,
        scene: null,
        why,
        route: null,
        option,
        candidates,
        candidatesMore: choices.length - candidates.length,
      });
    }
    function checkSource(slot: Slot, value: string) {
      const source = inputs.find((s) => s.value === value);
      const exists = Array.from(devices()).some((d) => d.values.some((v) => v.id === value));
      const why = !source
        ? exists
          ? 'not_readable'
          : 'gone'
        : source.slot !== slot
          ? 'not_readable'
          : source.stale
            ? 'stale'
            : null;
      if (why)
        problem(
          slot,
          value,
          why,
          inputs.filter((s) => s.slot === slot && !s.stale),
        );
    }
    checkSource(button ? 'button' : 'occupancy', first.value);
    for (const g of conditions) if (g.kind === 'level') checkSource('level', g.value);
    for (const [value, steps] of checks) {
      const row = rows.find((l) => l.value === value);
      const compatible = rows.filter(
        (l) =>
          l.sets === (row?.sets ?? (value.endsWith('.on') ? 'switch' : 'level')) &&
          steps.every(
            (s) => !optionIssue({ ...s, device: l.device, control: l.value.slice(l.device.length + 1) }),
          ),
      );
      if (!row) problem('light', value, 'gone', compatible);
      else
        for (const s of steps) {
          const issue = optionIssue(s);
          if (issue?.option === 'transition_ms' || issue?.option === 'min_level')
            problem('light', value, 'option', compatible, issue.option);
        }
    }
    const base = {
      rule,
      name: r.name,
      on: r.on,
      room,
      guards: conditions,
      hold: holds.get(rule) ?? null,
      problems,
      problemsMore: 0,
    };
    const hash = digest(
      JSON.stringify([
        base,
        body,
        r.takesOver,
        [...checks.keys()].map((id) => rows.find((l) => l.value === id)),
        [...onSteps, ...offSteps].flatMap((w) => (w.kind === 'scene' ? [scene(w.scene)?.sets] : [])),
      ]),
    );
    const routine: LightingRoutine =
      first.test.is === 'state'
        ? {
            ...base,
            digest: hash,
            kind: 'button',
            button: first.value,
            presses: [...new Set(first.test.states)].sort(),
            steps: onSteps,
          }
        : {
            ...base,
            digest: hash,
            kind: 'occupancy',
            occupancy: [first.value],
            quietOn: [first.value],
            quietSeconds: body.until?.when.on === 'value' ? (body.until.when.for ?? 0) : 0,
            onSteps,
            offSteps,
          };
    return { status: 'routine', routine };
  }

  function answer(input: RulesLightingInput): RulesLightingOutput | Prepared {
    if (input.action === 'options') {
      const result = page(
        allLights().filter((l) => !input.device || input.device === l.device),
        input.after,
        input.limit ?? LIGHT_OPTIONS_PAGE_MAX,
      );
      return result
        ? { status: 'options', lights: result.slice, next: result.next }
        : refused(null, 'not_found');
    }
    if (input.action === 'imports') {
      if (!importedAt) return { status: 'imports', imports: null };
      const example = LIGHTING_EXAMPLES.imports.output.imports;
      const result = page(example.items, input.after, LIGHTING_IMPORTS_PAGE_MAX);
      if (!result) return refused(null, 'not_found');
      const { slice, next } = result;
      // This demo's migration ledger doesn't hold the example originals.
      return {
        status: 'imports',
        imports: {
          ...example,
          at: importedAt,
          items: slice.map((item) => ({ ...item, original: null })),
          next,
        },
      };
    }
    if (input.action === 'routine') return read(input.rule);
    const rule = input.action === 'compare' ? input.a : input.rule;
    const r = get(rule);
    if (!r) return refused(rule, 'not_found');
    if (input.action === 'repair' && r.editable === false) return refused(rule, 'not_editable');
    const before = read(rule, r);
    if (before.status !== 'routine' || r.body.kind !== 'steps')
      return before.status === 'refused' ? before : refused(rule, 'not_lighting');
    const a = before.routine;
    if (input.action === 'compare') {
      const other = get(input.b);
      if (!other) return refused(input.b, 'not_found');
      const b = read(input.b, other);
      if (b.status !== 'routine' || other.body.kind !== 'steps') return refused(input.b, 'not_lighting');
      const left = renamed(r.body, input.mapping ?? []);
      const mapped = read(rule, { ...r, body: left });
      if (mapped.status !== 'routine') return refused(rule, 'not_lighting');
      const diff = differences(mapped.routine, b.routine, left, other.body);
      return { status: 'compare', a: rule, b: input.b, same: !diff.length, differences: diff };
    }
    if (input.seen !== a.digest) return refused(rule, 'changed', null, a.digest);
    const used = references(r.body);
    for (const { from, to } of input.replace) {
      if (!used.has(from)) return refused(rule, 'not_in_routine', from);
      if (used.has(to)) return refused(rule, 'in_use', to);
      if (!a.problems.some((p) => p.value === from && p.candidates.some((c) => c.value === to)))
        return refused(rule, 'not_candidate', to);
    }
    const body = renamed(r.body, input.replace);
    const after = read(rule, { ...r, body });
    if (after.status !== 'routine') return refused(rule, 'not_lighting');
    return {
      input: { rule, name: r.name, body, takesOver: r.takesOver.map((c) => c.entity) },
      finish: (draft) => ({
        status: 'repair',
        rule,
        draft,
        replaced: input.replace,
        routine: after.routine,
        differences: [],
      }),
    };
  }
  return {
    answer,
    holds,
    bringIn(at: string | null) {
      importedAt = at;
    },
    current(rule: string, seen: string) {
      const snap = read(rule);
      return snap.status === 'routine' && snap.routine.digest === seen;
    },
  };
}
