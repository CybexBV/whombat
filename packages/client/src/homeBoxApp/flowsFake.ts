/**
 * A stand-in Home box's flows and scripts (Home API 2.36, `rules.flows`) for tests and the visual check: drafts checked
 * with the contract's own `flowExpand`, reviews of every effect of a draft (`rules.operations` with `{of: 'draft'}`),
 * saves only naming that review and always switched off, undo tickets, script saves and removals with the contract's
 * own checks in its order (`flowSaveCheck`, `scriptSaveCheck`, `scriptRemoveCheck`, `flowUndoCheck`), and a try-out
 * that sends nothing. Every answer is read through the contract's schema, so a screen tested against it sees only what
 * a real Home box may say. The home is invented: values of the made-up home the other stand-ins use.
 */
import {
  FLOW_UNDO_MINUTES,
  type FlowBody,
  type FlowDetail,
  type FlowDryRun,
  type FlowDryRunStep,
  type FlowIf,
  type FlowProblem,
  type FlowScript,
  type FlowStep,
  flowDraftAnswer,
  flowExpand,
  flowSaveCheck,
  flowUndoCheck,
  type OperationEffect,
  type OperationGuard,
  type OperationReview,
  operationGrantCanonical,
  RulesFlowsInput,
  RulesFlowsOutput,
  RulesOperationsInput,
  RulesOperationsOutput,
  scriptCopy,
  scriptRemoveCheck,
  scriptSaveCheck,
} from '@whombat/home-api/v2';

type Input = RulesFlowsInput;
/** An effect before its place in the list is known. */
type NoOrder<T> = T extends unknown ? Omit<T, 'order'> : never;
type Output = RulesFlowsOutput;

export interface FakeFlowsOptions {
  now?: () => Date;
  /** Who asks: their person id, and their name as `changed.by` says it. */
  person?: string;
  by?: string;
  /** Whether the home has a value (`device.word`); every value when left out. */
  known?: (value: string) => boolean;
  /** Whether the home has a scene; every scene when left out. */
  scene?: (scene: string) => boolean;
  /** What a value reads now, for a try-out; unknown when left out. */
  reading?: (value: string) => boolean | number | string | null;
  /** Start with Home's invented flows and scripts, or with none. */
  seed?: 'examples' | 'empty';
}

const B32 = 'abcdefghijklmnopqrstuvwxyz234567';
function id16(prefix: string, n: number, seed: string): string {
  let tail = '';
  for (let x = n; tail.length < 6; x = Math.floor(x / 32)) tail = (B32[x % 32] ?? 'a') + tail;
  return `${prefix}_${`${seed.replace(/[^a-z2-7]/g, '')}aaaaaaaaaa`.slice(0, 10)}${tail}`;
}

/** A short digest the way a Home box shows one: 32 hex characters, the same for the same text. */
function digest(text: string): string {
  let out = '';
  for (let k = 0; k < 4; k++) {
    let h = (0x811c9dc5 ^ (k * 0x9e3779b1)) >>> 0;
    for (let i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    out += h.toString(16).padStart(8, '0');
  }
  return out;
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/* The invented home's flows and scripts -------------------------------------------------------------------------- */

export const FAKE_FLOW_REFS = {
  light: 'hp_lightawhileaaaaa',
  warm: 'hp_lightsinturnaaaa',
  bath: 'hr_bathafteraaaaaaa',
  evening: 'hr_eveninglightsaaa',
} as const;

const LIGHT_SCRIPT: FlowScript = {
  script: FAKE_FLOW_REFS.light,
  name: 'Light for a while',
  about: 'Switches a light on for some minutes, then off again.',
  runs: { mode: 'restart', max: 1 },
  params: [
    { kind: 'target', param: 'light', name: 'Light', required: true, ranges: ['on'], at: ['do.0', 'do.2'] },
    { kind: 'number', param: 'minutes', name: 'Minutes', min: 1, max: 60, whole: true },
  ],
  vars: [
    {
      var: 'seconds',
      name: 'Seconds',
      min: 60,
      max: 3600,
      whole: true,
      start: { op: 'multiply', of: [{ var: 'minutes' }, 60] },
    },
  ],
  do: [
    { do: 'set', device: 'bedroom-lamp', control: 'on', value: true },
    { do: 'delay', seconds: { var: 'seconds' } },
    { do: 'set', device: 'bedroom-lamp', control: 'on', value: false },
  ],
  revision: 3,
  changed: { by: 'Mara', at: '2026-12-10T09:12:00+01:00' },
};

const WARM_SCRIPT: FlowScript = {
  script: FAKE_FLOW_REFS.warm,
  name: 'Lights in turn',
  about: 'Puts one light on for a minute. Lights take turns.',
  runs: { mode: 'queued', max: 4 },
  params: [
    { kind: 'target', param: 'light', name: 'Light', required: true, ranges: ['on'], at: ['do.0', 'do.2'] },
  ],
  vars: [],
  do: [
    { do: 'set', device: 'kitchen-island', control: 'on', value: true },
    { do: 'wait', seconds: 60 },
    { do: 'set', device: 'kitchen-island', control: 'on', value: false },
  ],
  revision: 2,
  changed: { by: 'Mara', at: '2026-12-11T17:40:00+01:00' },
};

const lightCall = (light: string, minutes: unknown) =>
  ({
    do: 'call',
    script: FAKE_FLOW_REFS.light,
    revision: 3,
    wait: false,
    args: [
      { kind: 'target', param: 'light', device: light, control: 'on' },
      { kind: 'number', param: 'minutes', value: minutes },
    ],
  }) as FlowStep;

const turnCall = (light: string) =>
  ({
    do: 'call',
    script: FAKE_FLOW_REFS.warm,
    revision: 2,
    wait: true,
    args: [{ kind: 'target', param: 'light', device: light, control: 'on' }],
  }) as FlowStep;

const BATH: FlowBody = {
  when: [{ on: 'value', value: 'bathroom-thermostat.temperature', test: { is: 'above', than: 24 } }],
  onlyIf: [],
  runs: { mode: 'restart', max: 1 },
  vars: [{ var: 'minutes', name: 'Light minutes', min: 5, max: 30, whole: true, start: 10 }],
  do: [
    {
      do: 'choose',
      branches: [
        { if: [{ if: 'time', from: '22:00', to: '07:00' }], steps: [{ do: 'let', var: 'minutes', to: 5 }] },
      ],
      otherwise: [],
    },
    lightCall('bedroom-lamp', { var: 'minutes' }),
    {
      do: 'wait_until',
      value: 'bathroom-thermostat.temperature',
      test: { is: 'below', than: 22 },
      timeout: 1800,
      already: true,
      onTimeout: 'go_on',
      as: 'cooled',
    },
    {
      do: 'choose',
      branches: [
        { if: [{ if: 'waited', wait: 'cooled', came: false }], steps: [lightCall('bedroom-lamp', 10)] },
      ],
      otherwise: [],
    },
  ],
};

const EVENING: FlowBody = {
  when: [{ on: 'time', at: '20:00' }],
  onlyIf: [{ if: 'value', value: 'garden-weather.humidity', test: { is: 'below', than: 95 } }],
  runs: { mode: 'single', max: 1 },
  vars: [],
  do: [
    {
      do: 'parallel',
      branches: [{ steps: [turnCall('kitchen-ceiling')] }, { steps: [turnCall('living-reading-lamp')] }],
    },
    {
      do: 'repeat',
      times: 3,
      until: [{ if: 'value', value: 'bathroom-window.open', test: { is: 'open', open: false } }],
      steps: [turnCall('kitchen-dining-table'), { do: 'wait', seconds: 300 }],
    },
  ],
};

/* The stand-in --------------------------------------------------------------------------------------------------- */

interface Flow {
  rule: string;
  name: string;
  on: boolean;
  revision: number;
  body: FlowBody;
  changed: { by: string; at: string } | null;
}

interface Draft {
  draft: string;
  person: string;
  rule: string | null;
  seen: number | null;
  name: string;
  body: FlowBody;
  problems: number;
  expires: number;
}

interface Ticket {
  undo: string;
  person: string;
  until: number;
  revision: number;
  kind: 'flow' | 'script' | 'script_removed';
  id: string;
  /** What the save replaced; null when it made something new. */
  before: Flow | FlowScript | null;
}

export interface FakeFlows {
  answer(input: unknown): Output;
  /** A review of a flow's draft (`rules.operations` with `{of: 'draft'}`); null when the draft isn't a flow's. */
  review(input: unknown): RulesOperationsOutput | null;
  /** Switches a flow on or off, as `rules.switch` would after its own review. */
  setOn(rule: string, on: boolean): void;
  /** Someone else changes a script or a flow (a new revision), for stale answers. */
  touchScript(script: string): void;
  touchFlow(rule: string): void;
  /** What the drafts' reviews say changes from now on, as when the home changes while a review is read. */
  shiftReviews(): void;
  /** The next answer to `save` is lost: the Home box saves, but no answer comes. */
  loseNextSave(): void;
  flows(): FlowDetail[];
  scripts(): FlowScript[];
  /** How many times each save request was carried out. */
  saves(): number;
}

export function createFakeFlows(options: FakeFlowsOptions = {}): FakeFlows {
  const now = options.now ?? (() => new Date());
  const person = options.person ?? 'p_mara';
  const by = options.by ?? 'Mara';
  const known = options.known ?? (() => true);
  const sceneKnown = options.scene ?? (() => true);
  const flows = new Map<string, Flow>();
  const scripts = new Map<string, FlowScript>();
  const drafts = new Map<string, Draft>();
  const tickets = new Map<string, Ticket>();
  const requests = new Map<string, { what: string; answer: Output }>();
  let n = 0;
  let shift = 0;
  let lose = false;
  let saved = 0;

  if ((options.seed ?? 'examples') === 'examples') {
    scripts.set(LIGHT_SCRIPT.script, clone(LIGHT_SCRIPT));
    scripts.set(WARM_SCRIPT.script, clone(WARM_SCRIPT));
    flows.set(FAKE_FLOW_REFS.bath, {
      rule: FAKE_FLOW_REFS.bath,
      name: 'Bathroom light after a warm shower',
      on: true,
      revision: 4,
      body: clone(BATH),
      changed: { by, at: '2026-12-12T08:30:00+01:00' },
    });
    flows.set(FAKE_FLOW_REFS.evening, {
      rule: FAKE_FLOW_REFS.evening,
      name: 'Evening lights in turn',
      on: false,
      revision: 1,
      body: clone(EVENING),
      changed: null,
    });
  }

  const iso = (ms: number) => new Date(ms).toISOString();
  const lookup = (id: string) => scripts.get(id) ?? null;
  const out = (o: unknown): Output => RulesFlowsOutput.parse(o);
  const refused = (
    why: Extract<Output, { status: 'refused' }>['why'],
    extra: Partial<Extract<Output, { status: 'refused' }>> = {},
  ): Output =>
    out({ status: 'refused', why, revision: null, problems: [], usedBy: [], operation: null, ...extra });

  function callsOf(body: { do: readonly FlowStep[] }): string[] {
    const ids: string[] = [];
    const visit = (steps: readonly FlowStep[]) => {
      for (const s of steps) {
        if (s.do === 'call') ids.push(s.script);
        if (s.do === 'choose') {
          for (const b of s.branches) visit(b.steps);
          visit(s.otherwise);
        }
        if (s.do === 'repeat') visit(s.steps);
        if (s.do === 'parallel') for (const b of s.branches) visit(b.steps);
      }
    };
    visit(body.do);
    return [...new Set(ids)];
  }

  const callers = (script: string) => [...flows.values()].filter((f) => callsOf(f.body).includes(script));

  function behind(f: Flow): boolean {
    const visit = (steps: readonly FlowStep[]): boolean =>
      steps.some(
        (s) =>
          (s.do === 'call' && (lookup(s.script)?.revision ?? s.revision) > s.revision) ||
          (s.do === 'choose' && (s.branches.some((b) => visit(b.steps)) || visit(s.otherwise))) ||
          (s.do === 'repeat' && visit(s.steps)) ||
          (s.do === 'parallel' && s.branches.some((b) => visit(b.steps))),
      );
    return visit(f.body.do);
  }

  /** The home's own checks of a draft: each value and scene it names is still there. */
  function homeProblems(body: FlowBody): FlowProblem[] {
    const problems: FlowProblem[] = [];
    const visit = (steps: readonly FlowStep[], at: string, call: string | null) =>
      steps.forEach((s, i) => {
        const here = call ?? `${at}.${i}`;
        const missing =
          (s.do === 'set' && !known(`${s.device}.${s.control}`)) ||
          (s.do === 'wait_until' && !known(s.value)) ||
          (s.do === 'scene' && !sceneKnown(s.scene));
        if (missing && !problems.some((p) => p.at === here && p.why === 'not_found'))
          problems.push({ at: here, why: 'not_found', script: null, param: null });
        if (s.do === 'choose') {
          for (const [j, b] of s.branches.entries()) visit(b.steps, `${here}.branches.${j}.steps`, call);
          visit(s.otherwise, `${here}.otherwise`, call);
        }
        if (s.do === 'repeat') visit(s.steps, `${here}.steps`, call);
        if (s.do === 'parallel')
          for (const [j, b] of s.branches.entries()) visit(b.steps, `${here}.branches.${j}.steps`, call);
        if (s.do === 'call') {
          const script = lookup(s.script);
          if (script) visit(scriptCopy(script, s.args), here, here);
        }
      });
    visit(body.do, 'do', null);
    return problems;
  }

  function detail(f: Flow): FlowDetail {
    const expanded = flowExpand(f.body, lookup);
    return {
      rule: f.rule,
      name: f.name,
      on: f.on,
      revision: f.revision,
      body: clone(f.body),
      scripts: expanded.scripts,
      size: expanded.size,
      changed: f.changed,
    };
  }

  function ticket(t: Omit<Ticket, 'undo' | 'person' | 'until'>): Ticket {
    const undo = `fu_${digest(`${t.kind}.${t.id}.${++n}`).slice(0, 22)}`;
    const full = { ...t, undo, person, until: now().getTime() + FLOW_UNDO_MINUTES * 60_000 };
    tickets.set(undo, full);
    return full;
  }

  /** The same request again answers as the first time; for something else it is refused. */
  function again(request: string, what: string): Output | null {
    const held = requests.get(request);
    if (!held) return null;
    if (held.what !== what) return refused('request_reused');
    const answer = clone(held.answer) as Extract<Output, { status: 'saved' }>;
    return answer.status === 'saved' ? out({ ...answer, again: true }) : answer;
  }

  /* Reviews ------------------------------------------------------------------------------------------------------ */

  function effectsOf(body: FlowBody): OperationEffect[] {
    const effects: OperationEffect[] = [];
    const push = (e: NoOrder<OperationEffect>) =>
      effects.push({ ...e, order: effects.length } as OperationEffect);
    const visit = (steps: readonly FlowStep[], path: string, when: OperationGuard[]) => {
      for (const [i, s] of steps.entries()) one(s, `${path}[${i}]`, when);
    };
    const one = (s: FlowStep, at: string, when: OperationGuard[]) => {
      switch (s.do) {
        case 'set':
          return push({
            kind: 'write',
            path: at,
            when,
            issue: null,
            operation: s.control === 'on' ? 'switch' : s.control.replace(/-/g, '_'),
            terms: { privilege: 'everyday', retry: 'same_value', feedback: 'reading', unit: null },
            device: s.device,
            value: `${s.device}.${s.control}`,
            inScene: null,
          });
        case 'scene':
          return push({ kind: 'scene', path: at, when, issue: null, scene: s.scene });
        case 'wait':
          return push({ kind: 'wait', path: at, when, issue: null, for: 'time', seconds: s.seconds });
        case 'delay':
          return push({ kind: 'wait', path: at, when, issue: null, for: 'time', seconds: 3600 });
        case 'wait_until':
          return push({ kind: 'wait', path: at, when, issue: null, for: 'condition', seconds: s.timeout });
        case 'let':
          return push({ kind: 'other', path: at, when, issue: null, action: 'let_number' });
        case 'stop':
          return push({ kind: 'other', path: at, when, issue: null, action: 'stop' });
        case 'choose':
          for (const [j, b] of s.branches.entries())
            visit(b.steps, `${at}.branches[${j}].actions`, [...when, { at, guard: 'branch', index: j }]);
          if (s.otherwise.length)
            visit(s.otherwise, `${at}.otherwise.actions`, [...when, { at, guard: 'otherwise', index: null }]);
          else
            push({
              kind: 'quiet',
              path: `${at}.otherwise`,
              when: [...when, { at, guard: 'otherwise', index: null }],
              issue: null,
            });
          return;
        case 'repeat':
          return visit(s.steps, `${at}.actions`, [
            ...when,
            { at, guard: s.until ? 'until' : 'repeat', index: null },
          ]);
        case 'parallel':
          for (const [j, b] of s.branches.entries())
            visit(b.steps, `${at}.branches[${j}].actions`, [...when, { at, guard: 'parallel', index: j }]);
          return;
        case 'call': {
          const script = lookup(s.script);
          if (!script) return;
          return visit(scriptCopy(script, s.args), `${at}.actions`, [
            ...when,
            { at, guard: s.wait ? 'waited_script' : 'started_script', index: null },
          ]);
        }
      }
    };
    visit(body.do, 'actions', []);
    return effects;
  }

  function reviewOf(d: Draft) {
    const effects = effectsOf(d.body);
    const catalogue = 7;
    const ops = [
      ...new Set(effects.flatMap((e) => (e.kind === 'write' && e.operation ? [e.operation] : []))),
    ].sort();
    const operations = ops.map((operation) => ({ operation, digest: digest(`op.${operation}`) }));
    const grant = { catalogue, operations, digest: digest(operationGrantCanonical(operations)) };
    const count = (k: OperationEffect['kind']) => effects.filter((e) => e.kind === k).length;
    return {
      effects,
      catalogue,
      grant,
      digest: digest(`${JSON.stringify(effects)}#${shift}`),
      counts: {
        effects: effects.length,
        writes: count('write'),
        scenes: count('scene'),
        quiet: count('quiet'),
        waits: count('wait'),
        other: count('other'),
        issues: 0,
        blocking: 0,
      },
    };
  }

  function review(raw: unknown): RulesOperationsOutput | null {
    const parsed = RulesOperationsInput.safeParse(raw);
    if (!parsed.success || parsed.data.view !== 'review' || parsed.data.of.of !== 'draft') return null;
    const d = drafts.get(parsed.data.of.draft);
    if (!d) return null;
    if (d.person !== person || now().getTime() >= d.expires)
      return RulesOperationsOutput.parse({ status: 'refused', why: 'not_found', digest: null });
    const r = reviewOf(d);
    const page = parsed.data.page;
    if (page && page.digest !== r.digest)
      return RulesOperationsOutput.parse({ status: 'refused', why: 'changed', digest: r.digest });
    const from = page?.from ?? 0;
    const limit = parsed.data.limit ?? 32;
    const effects = r.effects.slice(from, from + limit);
    const end = from + effects.length;
    const full: OperationReview = {
      of: { of: 'draft', draft: d.draft },
      at: now().toISOString(),
      catalogue: r.catalogue,
      digest: r.digest,
      complete: true,
      accepts: true,
      counts: r.counts,
      partialScenes: [],
      partialScenesMore: 0,
      held: null,
      grant: r.grant,
      from,
      effects,
      next: end < r.effects.length ? { digest: r.digest, from: end } : null,
    };
    return RulesOperationsOutput.parse({ status: 'review', review: full });
  }

  /* The try-out -------------------------------------------------------------------------------------------------- */

  function holds(g: FlowIf, vars: Map<string, number>): boolean | null {
    if (g.if === 'var') {
      const v = vars.get(g.var);
      if (v === undefined) return null;
      return g.test.is === 'above'
        ? v > g.test.than
        : g.test.is === 'below'
          ? v < g.test.than
          : v === g.test.than;
    }
    if (g.if === 'time') {
      const t = now().toISOString().slice(11, 16);
      return g.from <= g.to ? t >= g.from && t < g.to : t >= g.from || t < g.to;
    }
    if (g.if === 'presence') return null;
    return false;
  }

  function dryRun(body: FlowBody, of: FlowDryRun['of']): FlowDryRun {
    const steps: FlowDryRunStep[] = [];
    let more = 0;
    let later = false;
    const vars = new Map<string, number>();
    for (const v of body.vars) if (typeof v.start === 'number') vars.set(v.var, v.start);
    const blank = { branch: null, turns: null, seconds: null, change: null, scene: null, admission: null };
    const add = (s: FlowDryRunStep) => {
      if (steps.length >= 64) more++;
      else steps.push(s);
    };
    const visit = (block: readonly FlowStep[], path: string) => {
      for (const [i, s] of block.entries()) one(s, `${path}.${i}`);
    };
    const one = (s: FlowStep, at: string) => {
      const would = later ? 'later' : 'run';
      switch (s.do) {
        case 'set': {
          const value = `${s.device}.${s.control}`;
          const read = options.reading?.(value);
          return add({
            ...blank,
            at,
            do: 'set',
            would,
            change: {
              target: { device: s.device, control: s.control },
              to: s.value,
              now: read === undefined ? null : read,
              refused: known(value) ? null : 'unknown_device',
            },
          });
        }
        case 'scene':
          return add({ ...blank, at, do: 'scene', would, scene: { scene: s.scene, changes: 2 } });
        case 'wait':
          add({ ...blank, at, do: 'wait', would, seconds: s.seconds });
          later = true;
          return;
        case 'delay': {
          add({ ...blank, at, do: 'delay', would, seconds: later ? null : 600 });
          later = true;
          return;
        }
        case 'wait_until':
          add({ ...blank, at, do: 'wait_until', would, seconds: s.timeout });
          later = true;
          return;
        case 'let':
          if (!later && typeof s.to === 'number') vars.set(s.var, s.to);
          return add({ ...blank, at, do: 'let', would });
        case 'stop':
          return add({ ...blank, at, do: 'stop', would: later ? 'later' : 'stops' });
        case 'choose': {
          if (later) return add({ ...blank, at, do: 'choose', would });
          const j = s.branches.findIndex((b) => b.if.every((g) => holds(g, vars) === true));
          add({ ...blank, at, do: 'choose', would, branch: j >= 0 ? j : 'otherwise' });
          if (j >= 0) visit((s.branches[j] as { steps: FlowStep[] }).steps, `${at}.branches.${j}.steps`);
          else visit(s.otherwise, `${at}.otherwise`);
          return;
        }
        case 'repeat':
          add({
            ...blank,
            at,
            do: 'repeat',
            would,
            turns: later ? null : typeof s.times === 'number' ? s.times : 1,
          });
          return visit(s.steps, `${at}.steps`);
        case 'parallel':
          add({ ...blank, at, do: 'parallel', would });
          for (const [j, b] of s.branches.entries()) visit(b.steps, `${at}.branches.${j}.steps`);
          return;
        case 'call': {
          add({ ...blank, at, do: 'call', would, admission: later ? null : 'start' });
          const script = lookup(s.script);
          if (script) visit(scriptCopy(script, s.args), `${at}.script`);
          return;
        }
      }
    };
    visit(body.do, 'do');
    return {
      of,
      at: now().toISOString(),
      sent: 0,
      would: 'act',
      conditions: body.onlyIf.map((_, i) => ({ at: `onlyIf.${i}`, holds: true })),
      steps,
      stepsMore: more,
    };
  }

  /* The call ----------------------------------------------------------------------------------------------------- */

  function answer(raw: unknown): Output {
    const input: Input = RulesFlowsInput.parse(raw);
    const at = now().getTime();
    switch (input.action) {
      case 'flows':
        return out({
          status: 'flows',
          flows: [...flows.values()].map((f) => ({
            rule: f.rule,
            name: f.name,
            on: f.on,
            revision: f.revision,
            runs: f.body.runs,
            calls: callsOf(f.body),
            behind: behind(f),
          })),
          next: null,
        });
      case 'flow': {
        const f = flows.get(input.rule);
        return f ? out({ status: 'flow', flow: detail(f) }) : refused('not_found');
      }
      case 'draft': {
        if (input.rule) {
          const f = flows.get(input.rule);
          if (!f) return refused('not_found');
          if (f.revision !== input.revision) return refused('stale', { revision: f.revision });
        }
        const expanded = flowExpand(input.body, lookup);
        const problems = [...expanded.problems, ...homeProblems(input.body)];
        const draft = id16('hd', ++n, 'flowdraft');
        const expires = at + 7 * 24 * 3600_000;
        const answered = flowDraftAnswer({ ...expanded, problems }, { draft, expires: iso(expires) });
        if (answered.draft)
          drafts.set(draft, {
            draft,
            person,
            rule: input.rule ?? null,
            seen: input.revision ?? null,
            name: input.name,
            body: clone(input.body),
            problems: problems.length,
            expires,
          });
        return out(answered);
      }
      case 'dry_run': {
        if (input.of.of === 'rule') {
          const f = flows.get(input.of.rule);
          return f ? out({ status: 'dry_run', dryRun: dryRun(f.body, input.of) }) : refused('not_found');
        }
        const d = drafts.get(input.of.draft);
        return d && d.person === person
          ? out({ status: 'dry_run', dryRun: dryRun(d.body, input.of) })
          : refused('not_found');
      }
      case 'save': {
        const held = requests.get(input.request);
        const d = drafts.get(input.draft) ?? null;
        const f = d?.rule ? (flows.get(d.rule) ?? null) : null;
        const problems = d ? [...flowExpand(d.body, lookup).problems, ...homeProblems(d.body)] : [];
        const r = d ? reviewOf(d) : null;
        const check = flowSaveCheck(input, {
          request: held ? { same: held.what === `save.${input.draft}` } : null,
          draft: d
            ? {
                mine: d.person === person && at < d.expires,
                rule: d.rule
                  ? { flow: !!f, revision: f?.revision ?? -1, seen: d.seen ?? -1, on: f?.on ?? false }
                  : null,
                problems: problems.length,
              }
            : null,
          review: { digest: r?.digest ?? '', accepted: true },
        });
        if (check.do === 'again') return again(input.request, `save.${input.draft}`) as Output;
        if (check.do === 'refuse') {
          if (check.why === 'review_changed')
            return refused('review_changed', {
              operation: {
                problem: 'review_changed',
                at: null,
                operation: null,
                option: null,
                range: null,
                scene: null,
                review: r?.digest ?? digest('none'),
              },
            });
          if (check.why === 'problems') return refused('problems', { problems: problems.slice(0, 64) });
          if (check.why === 'stale') return refused('stale', { revision: f?.revision ?? null });
          return refused(check.why);
        }
        const draft = d as Draft;
        const before = f ? clone(f) : null;
        const rule = f?.rule ?? id16('hr', ++n, 'flowsaved');
        const revision = (f?.revision ?? 0) + 1;
        flows.set(rule, {
          rule,
          name: draft.name,
          on: false,
          revision,
          body: clone(draft.body),
          changed: { by, at: iso(at) },
        });
        drafts.delete(draft.draft);
        const t = ticket({ kind: 'flow', id: rule, revision, before });
        const result = out({
          status: 'saved',
          saved: { kind: 'flow', rule, revision, on: false },
          again: false,
          undo: t.undo,
          undoUntil: iso(t.until),
        });
        requests.set(input.request, { what: `save.${input.draft}`, answer: result });
        saved++;
        if (lose) {
          lose = false;
          throw new Error('no answer');
        }
        return result;
      }
      case 'scripts':
        return out({
          status: 'scripts',
          scripts: [...scripts.values()].map((s) => ({
            script: s.script,
            name: s.name,
            revision: s.revision,
            runs: s.runs,
            params: s.params.length,
            usedBy: callers(s.script).length,
          })),
          next: null,
        });
      case 'script': {
        const s = scripts.get(input.script);
        if (!s) return refused('not_found');
        const by = callers(s.script);
        return out({
          status: 'script',
          script: clone(s),
          usedBy: by.slice(0, 32).map((f) => ({ rule: f.rule, name: f.name, on: f.on, behind: behind(f) })),
          usedByMore: Math.max(0, by.length - 32),
        });
      }
      case 'script.save': {
        const what = `script.save.${input.script ?? 'new'}.${digest(JSON.stringify({ ...input, request: '' }))}`;
        const current = input.script ? (scripts.get(input.script) ?? null) : null;
        const check = scriptSaveCheck(input, {
          request: requests.has(input.request) ? { same: requests.get(input.request)?.what === what } : null,
          current,
          edit: input.script !== undefined,
          count: scripts.size,
          callers: input.script ? callers(input.script).map((f) => f.rule) : [],
        });
        if (check.do === 'again') return again(input.request, what) as Output;
        if (check.do === 'refuse')
          return refused(check.why, {
            ...(check.why === 'stale' ? { revision: current?.revision ?? null } : {}),
            ...(check.why === 'in_use' && input.script
              ? {
                  usedBy: callers(input.script)
                    .map((f) => f.rule)
                    .slice(0, 32),
                }
              : {}),
          });
        const script = input.script ?? id16('hp', ++n, 'script');
        const revision = (current?.revision ?? 0) + 1;
        scripts.set(script, {
          script,
          name: input.name,
          about: input.about,
          runs: input.runs,
          params: input.params,
          vars: input.vars,
          do: input.do,
          revision,
          changed: { by, at: iso(at) },
        });
        const t = ticket({ kind: 'script', id: script, revision, before: current ? clone(current) : null });
        const result = out({
          status: 'saved',
          saved: { kind: 'script', script, revision },
          again: false,
          undo: t.undo,
          undoUntil: iso(t.until),
        });
        requests.set(input.request, { what, answer: result });
        return result;
      }
      case 'script.remove': {
        const what = `script.remove.${input.script}.${input.revision}`;
        const current = scripts.get(input.script) ?? null;
        const check = scriptRemoveCheck(input, {
          request: requests.has(input.request) ? { same: requests.get(input.request)?.what === what } : null,
          current,
          callers: callers(input.script).map((f) => f.rule),
        });
        if (check.do === 'again') return again(input.request, what) as Output;
        if (check.do === 'refuse')
          return refused(check.why, {
            ...(check.why === 'stale' ? { revision: current?.revision ?? null } : {}),
            ...(check.why === 'in_use'
              ? {
                  usedBy: callers(input.script)
                    .map((f) => f.rule)
                    .slice(0, 32),
                }
              : {}),
          });
        const gone = current as FlowScript;
        scripts.delete(input.script);
        const t = ticket({
          kind: 'script_removed',
          id: gone.script,
          revision: gone.revision,
          before: clone(gone),
        });
        const result = out({
          status: 'saved',
          saved: { kind: 'script_removed', script: gone.script },
          again: false,
          undo: t.undo,
          undoUntil: iso(t.until),
        });
        requests.set(input.request, { what, answer: result });
        return result;
      }
      case 'undo': {
        const t = tickets.get(input.undo) ?? null;
        const flow = t?.kind === 'flow' ? flows.get(t.id) : undefined;
        const script = t && t.kind !== 'flow' ? scripts.get(t.id) : undefined;
        // A removed script has no revision now; its ticket holds the one it was removed at (an open question of the
        // contract's: the stand-in reads the removal's own revision as the one to name).
        const revisionNow =
          t?.kind === 'script_removed'
            ? script
              ? -1
              : t.revision
            : (flow?.revision ?? script?.revision ?? null);
        const check = flowUndoCheck(input, {
          now: at,
          person,
          ticket: t ? { undo: t.undo, person: t.person, revision: t.revision, until: t.until } : null,
          revision: revisionNow,
          on: flow?.on ?? false,
          newCallers: [],
        });
        if (check.do === 'refuse') return refused(check.why);
        const ticketNow = t as Ticket;
        tickets.delete(ticketNow.undo);
        if (ticketNow.kind === 'flow') {
          const before = ticketNow.before as Flow | null;
          if (!before) {
            flows.delete(ticketNow.id);
            return out({ status: 'undone', undone: { kind: 'flow', rule: ticketNow.id, revision: null } });
          }
          const revision = ticketNow.revision + 1;
          flows.set(ticketNow.id, { ...before, on: false, revision, changed: { by, at: iso(at) } });
          return out({ status: 'undone', undone: { kind: 'flow', rule: ticketNow.id, revision } });
        }
        const before = ticketNow.before as FlowScript | null;
        if (!before) {
          scripts.delete(ticketNow.id);
          return out({ status: 'undone', undone: { kind: 'script', script: ticketNow.id, revision: null } });
        }
        const revision = ticketNow.revision + 1;
        scripts.set(ticketNow.id, { ...before, revision, changed: { by, at: iso(at) } });
        return out({ status: 'undone', undone: { kind: 'script', script: ticketNow.id, revision } });
      }
    }
  }

  return {
    answer,
    review,
    setOn(rule, on) {
      const f = flows.get(rule);
      if (f) f.on = on;
    },
    touchScript(id) {
      const s = scripts.get(id);
      if (s) s.revision++;
    },
    touchFlow(rule) {
      const f = flows.get(rule);
      if (f) f.revision++;
    },
    shiftReviews() {
      shift++;
    },
    loseNextSave() {
      lose = true;
    },
    flows: () => [...flows.values()].map(detail),
    scripts: () => [...scripts.values()].map(clone),
    saves: () => saved,
  };
}
