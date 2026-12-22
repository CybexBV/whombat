/** A bounded, read-only view of the demo's reviewed copies. There is deliberately no command callback. */
import {
  type ControlValue,
  FLOW_DRY_RUN_STEPS_MAX,
  FLOW_TURNS_MAX,
  FLOW_WAIT_MAX_SECONDS,
  type FlowBody,
  type FlowDryRun,
  type FlowDryRunStep,
  type FlowIf,
  type FlowNumber,
  type FlowOf,
  type FlowScript,
  type FlowStep,
  type FlowTerm,
  type FlowVar,
  flowAdmission,
  type OperationEffect,
  type OperationGuard,
  type OperationReview,
  type Reading,
  type SceneRow,
  scriptCopy,
  type ValueTest,
} from '@whombat/home-api/v2';

export type FlowSubject = { flow: FlowBody; copies: FlowScript[] };
export type FlowHome = {
  now(): string;
  scene(id: string): SceneRow | undefined;
  reading(id: string): Reading | null | undefined;
  room(device: string): string | null | undefined;
};

// Extra equipment in the workshop's two stories, separate from the dashboard's fixed inventory.
const readings = new Map<string, Reading>([
  ['landing-motion-2.presence', { kind: 'presence', present: true }],
  ['landing-lux.illuminance', { kind: 'number', value: 18, unit: 'lx' }],
  ['landing-lamp.on', { kind: 'on', on: false }],
  ['landing-lamp.brightness', { kind: 'number', value: 0, unit: '%' }],
  ['bath-fan.on', { kind: 'on', on: false }],
  ['bath-humidity.humidity', { kind: 'number', value: 76, unit: '%' }],
  ['garden-rain.today', { kind: 'number', value: 0, unit: 'mm/h' }],
  ['garden-soil.moisture', { kind: 'number', value: 24, unit: '%' }],
  ...['front', 'back', 'pots'].map((bed): [string, Reading] => [
    `garden-valve-${bed}.open`,
    { kind: 'open', open: false },
  ]),
]);
export const exampleReading = (id: string) => readings.get(id);
export function exampleControl(id: string) {
  return id === 'bath-fan.on' || (id.startsWith('garden-valve-') && exampleReading(id)?.kind === 'open');
}

type Block = { path: string; when: OperationGuard[]; nodes: Node[] };
type Node = {
  step: FlowStep;
  at: string;
  path: string;
  children: Block[];
  script?: FlowScript | undefined;
};
/** Keep both the editor's places and the operation catalogue's paths on the same tree. */
export function tree({ flow, copies }: FlowSubject) {
  function block(steps: FlowStep[], place: string, path: string, when: OperationGuard[]): Block {
    const nodes = steps.map((step, i): Node => {
      const at = `${place}.${i}`,
        here = `${path}[${i}]`;
      const children: Block[] = [];
      const child = (
        steps: FlowStep[],
        part: string,
        suffix: string,
        guard: OperationGuard['guard'],
        index: number | null = null,
      ) => {
        children.push(
          block(steps, `${at}.${part}`, `${here}.${suffix}`, [...when, { at: here, guard, index }]),
        );
      };
      let script: FlowScript | undefined;
      if (step.do === 'choose' || step.do === 'parallel') {
        for (const [j, b] of step.branches.entries()) {
          child(
            b.steps,
            `branches.${j}.steps`,
            `branches[${j}].actions`,
            step.do === 'choose' ? 'branch' : 'parallel',
            j,
          );
        }
        if (step.do === 'choose') child(step.otherwise, 'otherwise', 'otherwise', 'otherwise');
      } else if (step.do === 'repeat') child(step.steps, 'steps', 'actions', 'repeat');
      else if (step.do === 'call') {
        script = copies.find((s) => s.script === step.script);
        if (script)
          child(
            scriptCopy(script, step.args),
            'script',
            'actions',
            step.wait ? 'waited_script' : 'started_script',
          );
      }
      return { step, at, path: here, children, script };
    });
    return { nodes, when, path };
  }
  return block(flow.do, 'do', 'actions', []);
}

type SetStep = SceneRow['sets'][number];
export function reviewFlow(
  subject: FlowSubject,
  effects: OperationEffect[],
  write: (step: SetStep, path: string, when: OperationGuard[], scene: null) => void,
  scene: (id: string, path: string, when: OperationGuard[]) => void,
) {
  function walk({ nodes, when, path }: Block) {
    if (!nodes.length) effects.push({ kind: 'quiet', order: effects.length, path, when, issue: null });
    for (const node of nodes) {
      const { step, path } = node;
      const base = { path, when, order: effects.length, issue: null };
      switch (step.do) {
        case 'set':
          write(step, path, when, null);
          break;
        case 'scene':
          scene(step.scene, path, when);
          break;
        case 'wait':
        case 'delay':
        case 'wait_until':
          effects.push({
            ...base,
            kind: 'wait',
            for: step.do === 'wait_until' ? 'condition' : 'time',
            seconds:
              step.do === 'wait_until'
                ? step.timeout
                : step.do === 'wait'
                  ? step.seconds
                  : FLOW_WAIT_MAX_SECONDS,
          });
          break;
        case 'let':
        case 'stop':
          effects.push({ ...base, kind: 'other', action: step.do });
          break;
        default:
          node.children.forEach(walk);
      }
    }
  }
  walk(tree(subject));
}

function value(r: Reading | null | undefined): ControlValue | null {
  switch (r?.kind) {
    case 'on':
      return r.on;
    case 'open':
      return r.open;
    case 'number':
      return r.value;
    case 'state':
      return r.state;
    case 'colour':
      return { hue: r.hue, saturation: r.saturation };
    case 'presence':
      return r.present;
    default:
      return null;
  }
}
function passes(r: Reading | null | undefined, t: ValueTest) {
  switch (t.is) {
    case 'above':
      return r?.kind === 'number' && r.value > t.than;
    case 'below':
      return r?.kind === 'number' && r.value < t.than;
    case 'state':
      return r?.kind === 'state' && t.states.includes(r.state);
    case 'on':
      return r?.kind === 'on' && r.on === t.on;
    case 'open':
      return r?.kind === 'open' && r.open === t.open;
    case 'present':
      return r?.kind === 'presence' && r.present === t.present;
  }
}

type Scope = {
  numbers: Map<string, number>;
  waits: Map<string, boolean>;
  vars: FlowVar[];
  returned?: boolean;
};
type Phase = 'run' | 'later' | 'stops';
export function preview(
  home: FlowHome,
  of: FlowOf,
  subject: FlowSubject,
  review: OperationReview,
): FlowDryRun {
  const at = home.now();
  // The demos' home is in the Netherlands. Use the same clock even on a phone in another zone.
  const local = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Amsterdam',
    month: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(at));
  const part = (type: string) => local.find((p) => p.type === type)?.value;
  const clock = `${part('hour')}:${part('minute')}`;
  const weekday = part('weekday')?.toLowerCase();
  const steps: FlowDryRunStep[] = [];
  const tables = new Map<string, { going: number; waiting: number }>();
  function guard(g: FlowIf, scope: Scope): boolean | null {
    switch (g.if) {
      case 'presence':
      case 'alarm':
        return null; // No consented presence and no alarm in these examples.
      case 'mode':
        return g.is.includes('home') && !g.guests;
      case 'sun':
        return (clock >= '08:30' && clock < '16:30') === (g.is === 'up');
      case 'time':
        return (
          (!g.days || g.days.some((d) => d === weekday)) &&
          (!g.months || g.months.includes(Number(part('month')))) &&
          (g.from <= g.to ? clock >= g.from && clock < g.to : clock >= g.from || clock < g.to)
        );
      case 'any': {
        const results = g.of.map((item) => guard(item, scope));
        return results.includes(true) ? true : results.includes(null) ? null : false;
      }
      case 'value':
        return passes(home.reading(g.value), g.test);
      case 'var': {
        const v = scope.numbers.get(g.var);
        return (
          v !== undefined &&
          (g.test.is === 'above'
            ? v > g.test.than
            : g.test.is === 'below'
              ? v < g.test.than
              : v === g.test.than)
        );
      }
      case 'waited':
        return scope.waits.get(g.wait) === g.came;
    }
  }
  function number(n: FlowNumber, scope: Scope): number {
    function term(t: FlowTerm) {
      if (typeof t === 'number') return t;
      if ('var' in t) return scope.numbers.get(t.var) ?? NaN;
      const r = home.reading(t.read);
      return r?.kind === 'number' ? r.value : NaN;
    }
    if (typeof n === 'number' || !('op' in n)) return term(n);
    const a = term(n.of[0]),
      b = term(n.of[1]);
    switch (n.op) {
      case 'add':
        return a + b;
      case 'subtract':
        return a - b;
      case 'multiply':
        return a * b;
      case 'min':
        return Math.min(a, b);
      case 'max':
        return Math.max(a, b);
    }
  }
  function assign(scope: Scope, v: FlowVar, n: number) {
    scope.numbers.set(v.var, Math.min(v.max, Math.max(v.min, v.whole ? Math.round(n) : n)));
  }
  function initialise(vars: FlowVar[], numbers = new Map<string, number>()): Scope {
    const scope = { vars, numbers, waits: new Map<string, boolean>() };
    for (const v of vars) assign(scope, v, number(v.start, scope));
    return scope;
  }
  const root = initialise(subject.flow.vars);
  const conditions = subject.flow.onlyIf.map((g, i) => ({ at: `onlyIf.${i}`, holds: guard(g, root) }));
  const would = conditions.some((c) => c.holds === false) ? 'not_met' : 'act';
  function walk(block: Block, scope: Scope, phase: Phase): Phase {
    for (const { step, at, path, children, script } of block.nodes) {
      const row: FlowDryRunStep = {
        at,
        do: step.do,
        would: phase,
        branch: null,
        turns: null,
        seconds: null,
        change: null,
        scene: null,
        admission: null,
      };
      steps.push(row);
      if (step.do === 'set') {
        const { device, control } = step;
        const refused = review.effects.find((e) => e.path === path)?.issue?.problem ?? null;
        row.change = {
          target: { device, control },
          to: step.value,
          now: value(home.reading(`${device}.${control}`)),
          refused,
        };
        if (phase === 'run' && refused) row.would = phase = 'stops';
      }
      if (phase === 'stops') return phase;
      if (phase !== 'run') {
        for (const child of children) walk(child, scope, phase);
        continue;
      }
      switch (step.do) {
        case 'set':
          break;
        case 'scene': {
          const scene = home.scene(step.scene);
          row.scene = { scene: step.scene, changes: scene?.sets.length ?? 0 };
          if (!scene || review.partialScenes.some((s) => s.scene === step.scene)) row.would = phase = 'stops';
          break;
        }
        case 'stop':
          scope.returned = !step.error;
          row.would = phase = 'stops';
          break;
        case 'wait':
        case 'delay': {
          const seconds = number(step.seconds, scope);
          if (!Number.isInteger(seconds) || seconds < 1 || seconds > FLOW_WAIT_MAX_SECONDS)
            row.would = phase = 'stops';
          else {
            row.seconds = seconds;
            phase = 'later';
          }
          break;
        }
        case 'wait_until': {
          const ready = step.already && passes(home.reading(step.value), step.test);
          row.seconds = ready ? 0 : step.timeout;
          if (!ready) phase = 'later';
          else if (step.as) scope.waits.set(step.as, true);
          break;
        }
        case 'let': {
          const variable = scope.vars.find((v) => v.var === step.var);
          const n = number(step.to, scope);
          if (!variable || !Number.isFinite(n)) row.would = phase = 'stops';
          else assign(scope, variable, n);
          break;
        }
        case 'choose': {
          const i = step.branches.findIndex((b) => b.if.every((g) => guard(g, scope) === true));
          row.branch = i < 0 ? 'otherwise' : i;
          const chosen = children[i < 0 ? step.branches.length : i];
          if (chosen) phase = walk(chosen, scope, 'run');
          break;
        }
        case 'parallel': {
          const outcomes = children.map((child) =>
            walk(child, { ...scope, waits: new Map(scope.waits) }, 'run'),
          );
          if (outcomes.includes('stops')) phase = 'stops';
          else if (outcomes.includes('later')) phase = 'later';
          break;
        }
        case 'repeat': {
          const turns = number(step.times, scope);
          if (!Number.isInteger(turns) || turns < 0) {
            row.would = phase = 'stops';
            break;
          }
          row.turns = 0;
          while (row.turns < Math.min(turns, FLOW_TURNS_MAX) && children[0] && phase === 'run') {
            if (step.while && !step.while.every((g) => guard(g, scope))) break;
            row.turns++;
            phase = walk(children[0], scope, 'run');
            if (step.until?.every((g) => guard(g, scope))) break;
          }
          break;
        }
        case 'call': {
          const child = children[0];
          if (!script || !child) {
            row.would = phase = 'stops';
            break;
          }
          const args = new Map<string, number>();
          for (const p of script.params) {
            if (p.kind !== 'number') continue;
            const arg = step.args.find((a) => a.param === p.param);
            const n = arg?.kind === 'number' ? number(arg.value, scope) : NaN;
            if (!Number.isFinite(n) || n < p.min || n > p.max || (p.whole && !Number.isInteger(n))) {
              row.would = phase = 'stops';
              break;
            }
            args.set(p.param, n);
          }
          if (row.would === 'stops') break;
          const runs = tables.get(step.script) ?? { going: 0, waiting: 0 };
          tables.set(step.script, runs);
          row.admission = flowAdmission(script.runs, runs);
          if (row.admission === 'turned_away') {
            row.would = 'skip';
            break;
          }
          if (row.admission === 'wait_turn') {
            runs.waiting++;
            walk(child, scope, 'later');
            if (step.wait) phase = 'later';
            break;
          }
          if (row.admission === 'restart') runs.going = 0;
          runs.going++;
          const localScope = initialise(script.vars, args);
          const result = walk(child, localScope, 'run');
          if (result !== 'later') runs.going--;
          if (step.wait && result === 'stops' && !localScope.returned) phase = 'stops';
          if (step.wait && result === 'later') phase = 'later';
          break;
        }
      }
      if (phase === 'stops') return phase;
    }
    return phase;
  }
  if (would === 'act' && conditions.every((c) => c.holds === true)) walk(tree(subject), root, 'run');
  return {
    of,
    at,
    sent: 0,
    would,
    conditions,
    steps: steps.slice(0, FLOW_DRY_RUN_STEPS_MAX),
    stepsMore: Math.max(0, steps.length - FLOW_DRY_RUN_STEPS_MAX),
  };
}
