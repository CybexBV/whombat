import {
  CONTROL_REQUEST_KEPT_SECONDS,
  counterAfter,
  EventSourceRow,
  eventSourceShownAt,
  fitsHomePage,
  RulesHelperRow as HelperRow,
  type RulesHelperSetTo as HelperSetTo,
  type RulesHelperSpec as HelperSpec,
  HOME_API,
  type HomeLiveMessage,
  helperValueId,
  ImportedHelperRow,
  ImportedHelpersSummary,
  importedHelperNeedsAttention,
  type RulesHelpersInput,
  RulesHelpersOutput,
  type RulesWorkshopInput,
  RulesWorkshopOutput,
  rulesHelperValueFits,
  WORKSHOP_HELPERS_MAX,
  workshopHelperRow,
  workshopKeepsSpec,
} from '@whombat/home-api/v2';
import { HALL_TIMER, RULES_HELPERS_EXAMPLES, WORKSHOP_EXAMPLES } from '@whombat/home-api/v2/examples';
import { cameraSources } from './fakeCameraEvents';
import type { FakeWorkshopRules } from './workshopFake';

type Input =
  | RulesHelpersInput
  | Extract<
      RulesWorkshopInput,
      {
        action:
          | 'helpers'
          | 'helper.save'
          | 'helper.remove'
          | 'helper.set'
          | 'sources'
          | 'source.permissions.set';
      }
    >;
type Held = { row: HelperRow; pausedMs?: number };

function initial(spec: HelperSpec): HelperRow['reading'] {
  switch (spec.kind) {
    case 'counter':
      return { kind: 'count', value: spec.initial };
    case 'toggle':
      return spec.initial === null ? null : { kind: 'on', on: spec.initial };
    case 'number':
      return spec.initial === null
        ? null
        : spec.range.unit === null
          ? { kind: 'amount', value: spec.initial }
          : { kind: 'number', value: spec.initial, unit: spec.range.unit };
    case 'choice':
      return spec.initial === null ? null : { kind: 'state', state: spec.initial };
    case 'text':
      return { kind: 'state', state: 'empty' };
    case 'timer':
      return { kind: 'state', state: 'idle' };
    default:
      return null;
  }
}

/** Keep a compatible live reading through an edit or its undo, including a hand change made since. */
function carryValue(target: Held, current?: Held) {
  const { spec } = target.row;
  if (!current || current.row.spec.kind !== spec.kind) return;
  const { row } = current;
  const { reading } = row;
  if (spec.kind === 'counter' && JSON.stringify(row.spec) !== JSON.stringify(spec)) return;
  if (
    spec.kind === 'number' &&
    row.spec.kind === 'number' &&
    (row.spec.range.unit !== spec.range.unit ||
      ((reading?.kind === 'amount' || reading?.kind === 'number') &&
        !rulesHelperValueFits(spec, reading.value)))
  )
    return;
  if (spec.kind === 'choice' && reading?.kind === 'state' && !spec.options.includes(reading.state)) return;
  if (
    (spec.kind === 'derived' || spec.kind === 'schedule' || spec.kind === 'text') &&
    JSON.stringify(row.spec) !== JSON.stringify(spec)
  )
    return;
  target.row.reading = reading;
  target.row.text = row.text;
  target.row.endsAt = row.endsAt;
  target.pausedMs = current.pausedMs;
}

/** Update only the held value. A hand change doesn't advance the definition's revision. */
function set(held: Held, to: HelperSetTo, ms: number): boolean {
  const { row } = held;
  const { spec } = row;
  if (to.kind !== spec.kind) return false;
  switch (to.kind) {
    case 'counter': {
      if (spec.kind !== 'counter' || row.reading?.kind !== 'count') return false;
      const value = counterAfter(spec, row.reading.value, to.change);
      if (value === null) return false;
      row.reading = { kind: 'count', value };
      break;
    }
    case 'toggle':
      row.reading = { kind: 'on', on: to.on };
      break;
    case 'number':
      if (spec.kind !== 'number' || !rulesHelperValueFits(spec, to.value)) return false;
      row.reading =
        spec.range.unit === null
          ? { kind: 'amount', value: to.value }
          : { kind: 'number', value: to.value, unit: spec.range.unit };
      break;
    case 'choice':
      if (spec.kind !== 'choice' || !spec.options.includes(to.value)) return false;
      row.reading = { kind: 'state', state: to.value };
      break;
    case 'text':
      row.text = to.text;
      row.reading = { kind: 'state', state: to.text === null ? 'empty' : 'custom' };
      break;
    case 'timer': {
      if (spec.kind !== 'timer' || (to.do !== 'start' && to.seconds !== undefined)) return false;
      if (to.do === 'pause' && row.endsAt) {
        held.pausedMs = Date.parse(row.endsAt) - ms;
        row.endsAt = null;
        row.reading = { kind: 'state', state: 'paused' };
      } else if (to.do === 'cancel') {
        held.pausedMs = undefined;
        row.endsAt = null;
        row.reading = { kind: 'state', state: 'idle' };
      } else if (to.do === 'start' || to.do === 'resume') {
        const duration = to.do === 'start' ? (to.seconds ?? spec.seconds) * 1000 : held.pausedMs;
        if (duration === undefined) return true;
        row.endsAt = new Date(ms + duration).toISOString();
        row.reading = { kind: 'state', state: 'active' };
        held.pausedMs = undefined;
      }
    }
  }
  return true;
}

/** One workshop's state. Only the examples and rules in this demo can grant access to an event. */
export function createFakeWorkshopHelpers(
  now: () => Date,
  rules: FakeWorkshopRules,
  ticket: (
    undo: () => RulesWorkshopOutput,
    person: string,
    camera?: boolean,
  ) => { undo: string; undoUntil: string },
  emit: (message: HomeLiveMessage) => void,
  hasImport: () => boolean = () => true,
  seeded = true,
) {
  const refused = (why: Extract<RulesHelpersOutput, { status: 'refused' }>['why']) =>
    ({ status: 'refused', why, usedBy: [] }) satisfies RulesHelpersOutput;
  const helpers = new Map<string, Held>();
  const revisions = new Map<string, number>();
  for (const example of seeded
    ? [...WORKSHOP_EXAMPLES.helpers.output.helpers, ...RULES_HELPERS_EXAMPLES.helpers.output.helpers]
    : []) {
    const row = HelperRow.parse({ imported: null, ...example });
    if (row.imported) continue;
    // Start the example's running timer on the demo clock, whatever day the demo opens.
    if (row.endsAt && row.spec.kind === 'timer')
      row.endsAt = new Date(now().getTime() + row.spec.seconds * 1000).toISOString();
    helpers.set(row.helper, { row });
    revisions.set(row.helper, row.revision);
  }
  const sources = seeded ? WORKSHOP_EXAMPLES.sources.output.sources.map((s) => EventSourceRow.parse(s)) : [];
  const names = new Map<string, string>();
  for (const s of sources) for (const r of s.rules) names.set(r.rule, r.name);
  if (seeded) for (const r of WORKSHOP_EXAMPLES['helper.remove'].output.usedBy) names.set(r.rule, r.name);
  const ruleName = (id: string) => rules.get(id)?.name ?? names.get(id);
  // The standalone helper tests have no box or seeded rules.
  const cameras = cameraSources(now().getTime());
  if (cameras.some((s) => s.rules.some((r) => rules.get(r.rule)))) sources.push(...cameras);
  const requests = new Map<string, { key: string; until: number }>();

  function checkInputs(
    helper: string,
    spec: HelperSpec,
    seen = new Set<string>(),
  ): ReturnType<typeof refused> | null {
    if (spec.kind !== 'derived') return null;
    const inputs = spec.of.op === 'threshold' ? [spec.of.input] : spec.of.inputs;
    for (const id of inputs) {
      if (!id.startsWith('helper.') || seen.has(id)) continue;
      if (id === helperValueId(helper)) return refused('cycle');
      seen.add(id);
      const source = helpers.get(id.slice('helper.'.length));
      if (!source) return refused('not_found');
      const issue = checkInputs(helper, source.row.spec, seen);
      if (issue) return issue;
    }
    return null;
  }

  // Keep the last revision even after removal, so reusing a word never revives a stale edit or ticket.
  function change(helper: string, held: Held | undefined) {
    const revision = (revisions.get(helper) ?? 0) + 1;
    revisions.set(helper, revision);
    if (held) {
      held.row.revision = revision;
      helpers.set(helper, held);
    } else helpers.delete(helper);
    emit({ kind: 'changed', what: ['rules'] });
    return revision;
  }

  // The workshop can outlive a Bring in or a clear. Keep local changes, and never adopt
  // a word someone else took while there was no import.
  const installed = new Map<string, HelperRow>();
  // The workshop and Bring in examples share the very same running timer.
  const timer = helpers.get(HALL_TIMER.helper);
  if (timer) installed.set(HALL_TIMER.helper, timer.row);
  let imported = false;
  function refreshImport() {
    const active = hasImport();
    if (active === imported) return;
    imported = active;
    for (const example of RULES_HELPERS_EXAMPLES.helpers.output.helpers) {
      if (!example.imported) continue;
      const row = HelperRow.parse(example);
      const old = helpers.get(row.helper)?.row;
      if (active) {
        if (old) {
          if (old === installed.get(row.helper)) old.imported = row.imported;
          continue;
        }
        if (helpers.size >= WORKSHOP_HELPERS_MAX) continue;
        if (row.spec.kind === 'timer')
          row.endsAt = new Date(now().getTime() + row.spec.seconds * 1000).toISOString();
        row.revision = Math.max(row.revision, (revisions.get(row.helper) ?? 0) + 1);
        helpers.set(row.helper, { row });
        installed.set(row.helper, row);
        revisions.set(row.helper, row.revision);
      } else if (old && old.imported === row.imported) {
        if (old.usedBy.length || installed.get(row.helper) !== old) old.imported = null;
        else change(row.helper, undefined);
      }
    }
  }

  function answer(input: Input, person: string, legacy = false, minor = HOME_API.minor): unknown {
    refreshImport();
    if (legacy && 'helper' in input) {
      const row = helpers.get(input.helper)?.row;
      if (row && !workshopKeepsSpec(row.spec))
        return refused(input.action === 'helper.save' ? 'conflict' : 'not_found');
    }
    const ms = now().getTime();
    for (const { row } of helpers.values()) {
      if (row.endsAt && Date.parse(row.endsAt) <= ms) {
        row.reading = { kind: 'state', state: 'finished' };
        row.endsAt = null;
      }
    }
    switch (input.action) {
      case 'imported': {
        const offset = Number(input.after ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) return refused('not_found');
        const sample = RULES_HELPERS_EXAMPLES.imported.output;
        if (!imported) {
          const summary = ImportedHelpersSummary.parse(RULES_HELPERS_EXAMPLES.unreadable.output.summary);
          return { status: 'imported', summary: { ...summary, record: 'ok' }, rows: [], next: null };
        }
        const summary = ImportedHelpersSummary.parse(sample.summary);
        const rows = sample.rows
          .map((example) => {
            const row = ImportedHelperRow.parse(example);
            const held = row.word && helpers.get(row.word)?.row;
            if (row.revision !== null && held && held.imported === row.ref) {
              if (installed.get(held.helper) !== held) row.takeover = 'needs_changed';
              row.revision = held.revision;
            } else if (row.outcome === 'installed' && held) {
              summary.outcomes.installed--;
              summary.outcomes.word_taken++;
              row.outcome = 'word_taken';
              row.usable = false;
              row.revision = null;
            } else if (row.outcome === 'installed') row.takeover = 'removed';
            return row;
          })
          .sort(
            (a, b) =>
              Number(importedHelperNeedsAttention(b)) - Number(importedHelperNeedsAttention(a)) ||
              a.name.localeCompare(b.name),
          );
        const attention = rows.filter(importedHelperNeedsAttention);
        summary.attention = attention.length;
        return {
          status: 'imported',
          summary,
          rows: (input.attention ? attention : rows).slice(offset),
          next: null,
        };
      }
      case 'helpers': {
        const offset = Number(input.after ?? 0);
        if (!Number.isSafeInteger(offset) || offset < 0) return refused('not_found');
        const all = [...helpers.values()].map(({ row }) => row);
        const visible = legacy ? all.flatMap((row) => workshopHelperRow(row) ?? []) : all;
        const rows = visible.slice(offset, offset + 50);
        const page = () => ({
          status: 'helpers' as const,
          helpers: rows,
          next: offset + rows.length < visible.length ? String(offset + rows.length) : null,
        });
        while (rows.length > 1 && !fitsHomePage(page())) rows.pop();
        return page();
      }
      case 'helper.set': {
        const { helper, request, to } = input;
        const held = helpers.get(helper);
        if (!held) return refused('not_found');
        const key = JSON.stringify([helper, to]);
        for (const [id, entry] of requests) if (entry.until <= ms) requests.delete(id);
        const requestKey = JSON.stringify([person, request]);
        const previous = requests.get(requestKey);
        if (previous && previous.key !== key) return refused('conflict');
        if (!previous) {
          if (!set(held, to, ms)) return refused('not_editable');
          requests.set(requestKey, { key, until: ms + CONTROL_REQUEST_KEPT_SECONDS * 1000 });
          emit({ kind: 'changed', what: ['rules'] });
        }
        return {
          status: 'helper',
          helper: legacy ? (workshopHelperRow(held.row) ?? held.row) : held.row,
          request,
          again: !!previous,
        };
      }
      case 'helper.save':
      case 'helper.remove': {
        const { helper } = input;
        const before = helpers.get(helper);
        const old = before?.row;
        if (!old && input.revision !== null) return refused('not_found');
        if ((old?.revision ?? null) !== input.revision) return refused('conflict');
        if (!old && helpers.size >= WORKSHOP_HELPERS_MAX) return refused('full');
        if (
          old?.usedBy.length &&
          (input.action === 'helper.remove' ||
            old.spec.kind !== input.spec.kind ||
            (old.spec.kind === 'number' &&
              input.spec.kind === 'number' &&
              (old.spec.range.unit !== input.spec.range.unit ||
                input.spec.range.min > old.spec.range.min ||
                input.spec.range.max < old.spec.range.max ||
                input.spec.range.step !== old.spec.range.step)))
        )
          return {
            status: 'refused',
            why: 'in_use',
            usedBy: old.usedBy.map((rule) => ({ rule, name: ruleName(rule) ?? rule })),
          };
        let next: Held | undefined;
        if (input.action === 'helper.save') {
          const { spec, name } = input;
          const issue = checkInputs(helper, spec);
          if (issue) return issue;
          next = {
            row: {
              helper,
              imported: old?.imported ?? null,
              value: helperValueId(helper),
              name,
              spec,
              reading: initial(spec),
              text: null,
              endsAt: null,
              usedBy: old?.usedBy ?? [],
              usedByMore: old?.usedByMore ?? 0,
              problem: null,
              revision: 1,
            },
          };
          carryValue(next, before);
        }
        const revision = change(helper, next);
        return {
          status: 'saved',
          saved: { what: next ? 'helper' : 'helper_removed', helper },
          ...ticket(() => {
            if (revisions.get(helper) !== revision) return refused('changed_since');
            if (!next && helpers.size >= WORKSHOP_HELPERS_MAX) return refused('full');
            if (before?.row.imported && !hasImport()) return refused('changed_since');
            if (before) {
              const issue = checkInputs(helper, before.row.spec);
              if (issue) return issue;
              carryValue(before, next);
            }
            change(helper, before);
            return { status: 'undone', saved: { what: before ? 'helper' : 'helper_removed', helper } };
          }, person),
        };
      }
      case 'sources':
        return { status: 'sources', sources, next: null };
      case 'source.permissions.set': {
        const { source } = input;
        const index = sources.findIndex((s) => s.source === source);
        const old = sources[index];
        if (
          !old ||
          !eventSourceShownAt(old.kind, minor) ||
          input.fields.some((id) => !old.fields.some((f) => f.field.field === id))
        )
          return refused('not_found');
        if (input.revision !== old.revision) return refused('conflict');
        const allowed = [];
        for (const rule of input.rules) {
          const name = ruleName(rule);
          if (!name) return refused('not_found');
          allowed.push({ rule, name });
        }
        const saved = { what: 'permissions' as const, source };
        const updated: EventSourceRow = {
          ...old,
          rules: allowed,
          revision: old.revision + 1,
          state: allowed.length
            ? WORKSHOP_EXAMPLES.sources.output.sources[index]?.state === 'not_ready' ||
              old.value === 'event.garden-path'
              ? 'not_ready'
              : 'ready'
            : 'off',
          fields: old.fields.map((f) => ({ ...f, exposed: input.fields.includes(f.field.field) })),
        };
        sources[index] = updated;
        return {
          status: 'saved',
          saved,
          ...ticket(
            () => {
              if (sources[index] !== updated) return refused('changed_since');
              sources[index] = { ...old, revision: updated.revision + 1 };
              return { status: 'undone', saved };
            },
            person,
            old.kind === 'camera',
          ),
        };
      }
    }
  }
  return {
    permitted(value: string, rule: string) {
      const source = sources.find((s) => s.kind === 'camera' && s.value === value);
      return !source || source.rules.some((r) => r.rule === rule);
    },
    workshop: (
      input: Extract<RulesWorkshopInput, { action: Input['action'] }>,
      person: string,
      minor: number,
    ) => RulesWorkshopOutput.parse(answer(input, person, true, minor)),
    helpers: (input: RulesHelpersInput, person: string) => RulesHelpersOutput.parse(answer(input, person)),
  };
}
