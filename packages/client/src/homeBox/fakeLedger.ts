/** Linden Lane's six example originals, kept separately for each demo box. */
import {
  type HomeRoute,
  LEDGER_DETAIL_TASKS_MAX,
  LEDGER_STAGES,
  type LedgerBinding,
  type LedgerCounts,
  type LedgerEssentials,
  type LedgerGroup,
  LedgerOriginal,
  type LedgerRefusal,
  type LedgerScore,
  type LedgerSummary,
  LedgerTask,
  ledgerIndependentNeeded,
  ledgerTargetMet,
  ledgerTaskAddCheck,
  type MigrationLedgerInput,
  type MigrationLedgerOutput,
  migrationLedgerRouteAllowed,
} from '@whombat/home-api/v2';
import { LEDGER_EXAMPLES, LEDGER_REFS, LEDGER_SUMMARY } from '@whombat/home-api/v2/examples';

type Input = MigrationLedgerInput;
type Output = MigrationLedgerOutput;
type Change = Extract<Input, { request: string }>;
type Saved = Extract<Output, { status: 'saved' }>;
type Page = Extract<Input, { limit: number }>;

const changed = (row: LedgerOriginal) => row.source.version !== row.source.baseline;
const essentialFor = (tasks: LedgerTask[], ref: string) =>
  tasks.filter((task) => task.essential && task.originals.includes(ref));

function count(rows: LedgerOriginal[]): LedgerCounts {
  const stages = { identified: 0, drafted: 0, accepted: 0, verified: 0, independent: 0 };
  for (const row of rows) stages[row.stage]++;
  return {
    total: rows.length,
    stages,
    disabled: rows.filter((row) => row.enabled.frozen === false).length,
    changed: rows.filter(changed).length,
    incomplete: rows.filter((row) => row.source.completeness !== 'complete').length,
    compatibility: rows.filter((row) => row.effects.some((e) => e.via === 'compatibility')).length,
    essential: rows.filter((row) => row.essential).length,
  };
}

function essentialCounts(tasks: LedgerTask[]): LedgerEssentials {
  const result = { total: 0, passed: 0, failed: 0, untested: 0, stale: 0 };
  for (const task of tasks) {
    if (!task.essential) continue;
    result.total++;
    result[task.result]++;
  }
  return result;
}

function score(
  baseline: LedgerScore['baseline'],
  originals: LedgerCounts,
  essentials: LedgerEssentials,
): LedgerScore {
  return {
    baseline,
    originals,
    essentials,
    needed: ledgerIndependentNeeded(originals.total),
    met: ledgerTargetMet(originals, essentials),
  };
}

function groupsOf(rows: LedgerOriginal[]): LedgerGroup[] {
  return LEDGER_EXAMPLES.groups.output.groups.flatMap(({ ref, name }) => {
    const members = rows.filter((row) => row.group === ref);
    if (!members.length) return [];
    const { stages, essential } = count(members);
    return [
      {
        ref,
        name,
        originals: members.length,
        stages,
        essential,
        // The hall's other writers aren't among the six example originals.
        sharedTargets: 0,
        controller: members.every((row) => row.controller === 'home')
          ? 'home'
          : members.every((row) => row.controller === 'home_assistant')
            ? 'home_assistant'
            : 'mixed',
      },
    ];
  });
}

function binding(effect: LedgerBinding['effect'], value: string, guessed = false): LedgerBinding {
  return { effect, value, match: guessed ? 'inferred' : 'exact', fresh: true, writable: !guessed };
}

function detail(original: LedgerOriginal, tasks: LedgerTask[], revision: number): Output {
  const fan = LEDGER_EXAMPLES.original.output;
  const isFan = original.ref === fan.original.ref;
  const bindings: LedgerBinding[] = [];
  if (isFan) bindings.push(...fan.bindings);
  if (original.ref === LEDGER_REFS.hallLights) {
    bindings.push(
      binding('power', 'hall-ceiling.on'),
      binding('power', 'hall-east.on'),
      binding('power', 'hall-west.on'),
      binding('level', 'hall-east.level'),
      binding('level', 'hall-west.level'),
    );
  }
  if (original.ref === LEDGER_REFS.porchLight) bindings.push(binding('power', 'porch-light.on'));
  if (original.ref === LEDGER_REFS.wakeUp) {
    bindings.push(binding('level', 'bedroom-lamp.level'), binding('level', 'bedroom-ceiling.level', true));
  }
  return {
    status: 'original',
    revision,
    original,
    parts: isFan
      ? fan.parts.map((part) => ({ ...part, changed: changed(original) ? part.changed : null }))
      : [],
    partsMore: 0,
    bindings,
    bindingsMore: 0,
    rules: isFan ? [...fan.rules] : original.rules ? [original.ref.replace('lo_', 'hr_')] : [],
    tasks: essentialFor(tasks, original.ref)
      .slice(0, LEDGER_DETAIL_TASKS_MAX)
      .map((t) => t.ref),
  };
}

function matches(row: LedgerOriginal, filter: Extract<Input, { action: 'originals' }>) {
  return (
    (!filter.stage || row.stage === filter.stage) &&
    (!filter.group || row.group === filter.group) &&
    (!filter.essential || row.essential) &&
    (!filter.changed || changed(row)) &&
    (!filter.reason || row.reasons.some((item) => item.reason === filter.reason))
  );
}

function ordered(a: LedgerOriginal, b: LedgerOriginal) {
  return (
    Number(b.essential) - Number(a.essential) ||
    LEDGER_STAGES.indexOf(a.stage) - LEDGER_STAGES.indexOf(b.stage) ||
    a.name.localeCompare(b.name)
  );
}

// Only invented ids. No Home Assistant identifier or owner-supplied name in a reference.
function randomId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  return Array.from({ length: 16 }, () => alphabet[Math.floor(Math.random() * 32)]).join('');
}

/** `broughtIn` is when the box's Bring in read Home Assistant, or null before it. */
export function createDemoLedger(now: () => string, broughtIn: string | null, owner: string) {
  let revision: number = broughtIn ? LEDGER_SUMMARY.revision : 1;
  let baseline: LedgerScore['baseline'] | null = null;
  let earlier: LedgerScore | null = null;
  let homeAssistant: LedgerSummary['homeAssistant'] = null;
  let rows: LedgerOriginal[] = [];
  let tasks: LedgerTask[] = [];
  const saved = new Map<string, { input: Change; output: Saved }>();
  const cursors = new Map<string, { query: string; start: number }>();

  function recount() {
    for (const row of rows) {
      row.tasks = essentialFor(tasks, row.ref).length;
      row.essential = row.tasks > 0;
    }
  }

  function seed(broughtIn: string) {
    // Lay the examples' days from Bring in to the check between this box's own Bring in and now, preserving which tasks
    // were chosen at each freeze: Home Assistant was read at Bring in, as the move says, and nothing is later than now.
    // A Bring in less than the examples' two days ago squeezes them.
    const read = now();
    const from = Date.parse(LEDGER_SUMMARY.homeAssistant.read);
    const start = Math.min(Date.parse(broughtIn), Date.parse(read));
    const scale = Math.min(1, (Date.parse(read) - start) / (Date.parse(LEDGER_SUMMARY.checked) - from));
    const at = (time: string) =>
      new Date(start + Math.round((Date.parse(time) - from) * scale)).toISOString();
    homeAssistant = { ...LEDGER_SUMMARY.homeAssistant, read: at(LEDGER_SUMMARY.homeAssistant.read) };
    baseline = {
      version: LEDGER_SUMMARY.score.baseline.version,
      frozen: at(LEDGER_SUMMARY.score.baseline.frozen),
    };
    rows = LEDGER_EXAMPLES.originals.output.rows.map((row) =>
      LedgerOriginal.parse({ ...row, source: { ...row.source, read } }),
    );
    const first = LEDGER_SUMMARY.earlier.baseline;
    const importedTasks = LEDGER_EXAMPLES.tasks.output.tasks.map((task) =>
      LedgerTask.parse({
        ...task,
        at: task.at && at(task.at),
        chosen: task.chosen && { by: owner, at: at(task.chosen.at) },
      }),
    );
    // At the first freeze the fan hadn't changed, only two tasks were chosen and nothing had been tried.
    const previous = importedTasks.filter((task) => task.chosen?.at === at(first.frozen));
    earlier = score(
      { version: first.version, frozen: at(first.frozen) },
      {
        ...count(rows),
        changed: 0,
        compatibility: 0,
        stages: { identified: rows.length, drafted: 0, accepted: 0, verified: 0, independent: 0 },
        essential: rows.filter((row) => essentialFor(previous, row.ref).length).length,
      },
      { total: previous.length, passed: 0, failed: 0, stale: 0, untested: previous.length },
    );
    tasks = [...importedTasks, ...tasks];
    recount();
  }
  if (broughtIn) seed(broughtIn);

  function summary(checked: string): LedgerSummary {
    const originals = count(rows);
    const essentials = essentialCounts(tasks);
    return {
      revision,
      checked,
      homeAssistant,
      originals,
      essentials,
      score: baseline && score(baseline, originals, essentials),
      earlier,
      groups: groupsOf(rows).length,
      changes: originals.changed,
    };
  }
  const refuse = (why: LedgerRefusal): Output => ({ status: 'refused', why, revision });

  function page(input: Page): Output {
    const { after, limit, ...filters } = input;
    const query = JSON.stringify(filters);
    const cursor = after && cursors.get(after);
    if (after && (!cursor || cursor.query !== query)) return refuse('stale');
    const start = cursor ? cursor.start : 0;
    const end = start + limit;
    const next = (total: number) => {
      if (end >= total) return null;
      for (const [token, page] of cursors) {
        if (page.query === query && page.start === end) return token;
      }
      const token = `p${revision}_${randomId()}`;
      cursors.set(token, { query, start: end });
      return token;
    };
    if (input.action === 'groups') {
      const groups = groupsOf(rows);
      return { status: 'groups', revision, groups: groups.slice(start, end), next: next(groups.length) };
    }
    if (input.action === 'tasks') {
      return { status: 'tasks', revision, tasks: tasks.slice(start, end), next: next(tasks.length) };
    }
    if (input.group && !rows.some((row) => row.group === input.group)) return refuse('unknown_ref');
    const filtered = rows.filter((row) => matches(row, input)).sort(ordered);
    return { status: 'originals', revision, rows: filtered.slice(start, end), next: next(filtered.length) };
  }

  function change(input: Change, by: string): Output {
    const prior = saved.get(input.request);
    const at = now();
    const before = summary(at).score;
    const chosen = { by, at };
    let task: LedgerTask | undefined;
    if (input.action === 'task.add') {
      const check = ledgerTaskAddCheck(input, {
        revision,
        earlier: prior?.input ?? null,
        holds: (ref) => rows.some((row) => row.ref === ref),
        added: tasks.filter((t) => t.from === 'owner').length,
      });
      if (check.do === 'refuse') return refuse(check.why);
      if (prior) return { ...prior.output, again: true };
      task = {
        ref: `lt_${randomId()}`,
        name: input.name,
        kind: input.kind,
        from: 'owner',
        essential: true,
        originals: input.originals,
        originalsMore: 0,
        result: 'untested',
        at: null,
        chosen,
      };
      tasks.push(task);
    } else {
      if (prior)
        return JSON.stringify(prior.input) === JSON.stringify(input)
          ? { ...prior.output, again: true }
          : refuse('request_reused');
      if (input.revision !== revision) return refuse('stale');
      if (input.action === 'essential.set') {
        const choices = new Map(input.tasks.map((c) => [c.task, c.essential]));
        if (input.tasks.some((c) => !tasks.some((t) => t.ref === c.task))) return refuse('unknown_ref');
        tasks = tasks.map((t) => {
          const essential = choices.get(t.ref);
          return essential === undefined ? t : { ...t, essential, chosen };
        });
      } else {
        const selected: LedgerOriginal[] = [];
        for (const choice of input.originals) {
          const row = rows.find((r) => r.ref === choice.original);
          if (!row) return refuse('unknown_ref');
          if (choice.version !== row.source.version) return refuse('version_changed');
          if (!changed(row)) return refuse('not_changed');
          selected.push(row);
        }
        for (const row of selected) {
          row.source.baseline = row.source.version;
          row.reasons = row.reasons.filter((r) => r.reason !== 'source_changed');
          row.next = row.next.filter((n) => n !== 'review_change');
          row.trials = { pinned: row.trials.pinned, matched: 0, differed: 0, unobserved: row.trials.pinned };
        }
      }
    }
    if (before) {
      earlier = before;
      baseline = { version: before.baseline.version + 1, frozen: at };
    }
    revision++;
    cursors.clear();
    recount();
    const output: Saved = {
      status: 'saved',
      request: input.request,
      again: false,
      ...(task && { task }),
      summary: summary(at),
    };
    saved.set(input.request, { input, output });
    return output;
  }

  return {
    clear() {
      revision++;
      baseline = earlier = homeAssistant = null;
      rows = [];
      tasks = [];
      cursors.clear();
      saved.clear();
    },
    bringIn(at: string) {
      if (homeAssistant) return;
      revision = Math.max(revision + 1, LEDGER_SUMMARY.revision);
      cursors.clear();
      seed(at);
    },
    answer(input: Input, route: HomeRoute, by: string): Output {
      if (!migrationLedgerRouteAllowed(route, input)) return refuse('route');
      switch (input.action) {
        case 'summary':
          return { status: 'summary', summary: summary(now()) };
        case 'original': {
          const row = rows.find((row) => row.ref === input.original);
          return row ? detail(row, tasks, revision) : refuse('unknown_ref');
        }
        case 'originals':
        case 'groups':
        case 'tasks':
          return page(input);
        default:
          return change(input, by);
      }
    },
  };
}
