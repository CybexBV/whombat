import {
  FLOW_TURNS_MAX,
  type FlowExpansion,
  type FlowIf,
  type FlowNumber,
  type FlowProblem,
  type OperationReview,
  type ValueTest,
} from '@whombat/home-api/v2';
import { type FlowHome, type FlowSubject, tree } from './fakeFlowSteps';

// A block can start or end in the middle of a burst. Preserve both ends across calls and loop
// iterations. For parallel branches, reserve their peaks together. Choices need only the largest.
// Use the demo's normal command limits (20 in a second, 10 per device in five seconds).
type Counts = Map<string, number>;
type Cost = { visits: number; first: Counts; last: Counts; peak: Counts; split: Set<string> };
const empty = (): Cost => ({
  visits: 0,
  first: new Map(),
  last: new Map(),
  peak: new Map(),
  split: new Set(),
});
function append(total: Cost, next: Cost) {
  total.visits += next.visits;
  for (const id of new Set([...total.peak.keys(), ...next.peak.keys()])) {
    const first = next.first.get(id) ?? 0,
      last = total.last.get(id) ?? 0;
    total.peak.set(id, Math.max(total.peak.get(id) ?? 0, next.peak.get(id) ?? 0, last + first));
    const split = (cost: Cost) => cost.split.has('all') || (id === '*' && cost.split.has('*'));
    if (!split(total)) total.first.set(id, (total.first.get(id) ?? 0) + first);
    total.last.set(id, (split(next) ? 0 : last) + (next.last.get(id) ?? 0));
  }
  for (const id of next.split) total.split.add(id);
}
function command(cost: Cost, id: string, count = 1) {
  const n = (cost.last.get(id) ?? 0) + count;
  cost.last.set(id, n);
  if (!cost.split.has('all') && !(id === '*' && cost.split.has('*'))) cost.first.set(id, n);
  cost.peak.set(id, Math.max(cost.peak.get(id) ?? 0, n));
}

export function checkHome(
  home: FlowHome,
  subject: FlowSubject,
  expansion: FlowExpansion,
  review: OperationReview,
) {
  const problems = expansion.problems;
  const issue = (at: string | null, why: FlowProblem['why'], script: string | null = null) => {
    if (!problems.some((p) => p.at === at && p.why === why)) problems.push({ at, why, script, param: null });
  };
  function read(id: string, at: string, test?: ValueTest) {
    const r = home.reading(id);
    const kind =
      !test || test.is === 'above' || test.is === 'below'
        ? 'number'
        : test.is === 'present'
          ? 'presence'
          : test.is;
    if (!r) issue(at, 'not_found');
    else if (r.kind !== kind) issue(at, 'not_readable');
  }
  function number(n: FlowNumber, at: string) {
    const terms = typeof n === 'object' && 'op' in n ? n.of : [n];
    for (const t of terms) if (typeof t === 'object' && 'read' in t) read(t.read, at);
  }
  function guard(g: FlowIf, at: string) {
    if (g.if === 'value') read(g.value, at, g.test);
    if (g.if === 'any') for (const [i, v] of g.of.entries()) guard(v, `${at}.of.${i}`);
  }
  subject.flow.when.forEach((w, i) => {
    if (w.on === 'value') read(w.value, `when.${i}`, w.test);
  });
  for (const [i, g] of subject.flow.onlyIf.entries()) guard(g, `onlyIf.${i}`);
  for (const [i, v] of subject.flow.vars.entries()) number(v.start, `vars.${i}`);
  function walk(block: ReturnType<typeof tree>, script: string | null = null): Cost {
    const sum = empty();
    for (const { step, at, path, children, script: called } of block.nodes) {
      sum.visits++;
      if (step.do === 'wait_until') read(step.value, at, step.test);
      if (step.do === 'delay') number(step.seconds, at);
      if (step.do === 'let') number(step.to, at);
      if (step.do === 'repeat') {
        number(step.times, at);
        for (const g of step.while ?? step.until ?? []) guard(g, at);
      }
      if (step.do === 'choose')
        for (const [j, b] of step.branches.entries())
          for (const [i, g] of b.if.entries()) guard(g, `${at}.branches.${j}.if.${i}`);
      if (step.do === 'call' && called) {
        sum.visits += called.vars.length;
        for (const v of called.vars) number(v.start, at);
        for (const arg of step.args) {
          if (arg.kind === 'number') number(arg.value, at);
          if (arg.kind !== 'target') continue;
          const param = called.params.find((p) => p.param === arg.param);
          const reading = home.reading(`${arg.device}.${arg.control}`);
          if (param?.kind === 'target' && reading && !param.ranges.some((k) => k === reading.kind))
            problems.push({ at, why: 'param_kind', script: called.script, param: arg.param });
        }
      }
      if (step.do === 'set' || step.do === 'scene') {
        if (step.do === 'scene' && !home.scene(step.scene)) issue(at, 'not_found', script);
        const effects = review.effects.filter((e) => e.path === path || e.path.startsWith(`${path}.scene[`));
        for (const e of effects) {
          if (e.kind !== 'write') continue;
          command(sum, '*');
          if (e.device) command(sum, e.device);
          if (e.issue) {
            const why = e.issue.problem;
            issue(
              at,
              why === 'unknown_device' || why === 'wrong_target'
                ? 'not_found'
                : why === 'unsupported_option' || why === 'conflicting_options'
                  ? 'unsupported_option'
                  : 'not_controllable',
              script,
            );
          }
        }
      }
      if (step.do === 'wait' || step.do === 'delay') {
        const all = step.do === 'wait' && step.seconds >= 5;
        sum.split.add(all ? 'all' : '*');
        if (all) sum.last.clear();
        else sum.last.delete('*');
      }
      const branches = children.map((child) => walk(child, called?.script ?? script));
      if (step.do === 'choose' || step.do === 'parallel') {
        const peaks: Counts = new Map();
        const merge = step.do === 'choose' ? Math.max : (a: number, b: number) => a + b;
        let visits = 0;
        for (const child of branches) {
          visits = merge(visits, child.visits);
          for (const [id, n] of child.peak) peaks.set(id, merge(peaks.get(id) ?? 0, n));
        }
        sum.visits += visits;
        for (const [id, n] of peaks) command(sum, id, n);
      } else if (branches[0]) {
        const child = branches[0];
        if (step.do === 'call' && !step.wait) {
          sum.visits += child.visits;
          for (const [id, n] of child.peak) command(sum, id, n);
        } else {
          const count =
            step.do === 'repeat' ? (typeof step.times === 'number' ? step.times : FLOW_TURNS_MAX) : 1;
          for (let i = 0; i < count; i++) append(sum, child);
        }
      }
      for (const [id, n] of sum.peak) if (n > (id === '*' ? 20 : 10)) issue(at, 'burst', script);
    }
    return sum;
  }
  if (walk(tree(subject)).visits + subject.flow.vars.length > 256) issue(null, 'budget');
}
