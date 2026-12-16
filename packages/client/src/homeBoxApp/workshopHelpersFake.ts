import {
  CONTROL_REQUEST_KEPT_SECONDS,
  controlValueFits,
  EventSourceRow,
  fitsHomePage,
  HelperRow,
  type HelperSetTo,
  type HelperSpec,
  helperValueId,
  type RulesWorkshopOutput as Output,
  type RulesWorkshopInput,
  WORKSHOP_HELPERS_MAX,
} from '@whombat/home-api/v2';
import { WORKSHOP_EXAMPLES } from '@whombat/home-api/v2/examples';
import type { FakeWorkshopRules } from './workshopFake';

type Input = Extract<
  RulesWorkshopInput,
  {
    action: 'helpers' | 'helper.save' | 'helper.remove' | 'helper.set' | 'sources' | 'source.permissions.set';
  }
>;
type Held = { row: HelperRow; pausedMs?: number };

function initial(spec: HelperSpec): HelperRow['reading'] {
  switch (spec.kind) {
    case 'toggle':
      return spec.initial === null ? null : { kind: 'on', on: spec.initial };
    case 'number':
      return spec.initial === null ? null : { kind: 'number', value: spec.initial, unit: spec.range.unit };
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
  if (spec.kind === 'choice' && reading?.kind === 'state' && !spec.options.includes(reading.state)) return;
  if (
    spec.kind === 'number' &&
    reading?.kind === 'number' &&
    (reading.unit !== spec.range.unit || !controlValueFits({ kind: 'number', ...spec.range }, reading.value))
  )
    return;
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
    case 'toggle':
      row.reading = { kind: 'on', on: to.on };
      break;
    case 'number':
      if (spec.kind !== 'number' || !controlValueFits({ kind: 'number', ...spec.range }, to.value))
        return false;
      row.reading = { kind: 'number', value: to.value, unit: spec.range.unit };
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
  ticket: (undo: () => Output) => { undo: string; undoUntil: string },
  refused: (why: Extract<Output, { status: 'refused' }>['why']) => Output,
) {
  const helpers = new Map<string, Held>();
  const revisions = new Map<string, number>();
  for (const example of WORKSHOP_EXAMPLES.helpers.output.helpers) {
    const row = HelperRow.parse(example);
    // Start the example's running timer on the demo clock, whatever day the demo opens.
    if (row.endsAt && row.spec.kind === 'timer')
      row.endsAt = new Date(now().getTime() + row.spec.seconds * 1000).toISOString();
    helpers.set(row.helper, { row });
    revisions.set(row.helper, row.revision);
  }
  const sources = WORKSHOP_EXAMPLES.sources.output.sources.map((s) => EventSourceRow.parse(s));
  const names = new Map<string, string>();
  for (const s of sources) for (const r of s.rules) names.set(r.rule, r.name);
  for (const r of WORKSHOP_EXAMPLES['helper.remove'].output.usedBy) names.set(r.rule, r.name);
  const ruleName = (id: string) => rules.get(id)?.name ?? names.get(id);
  const requests = new Map<string, { key: string; until: number }>();

  function checkInputs(helper: string, spec: HelperSpec, seen = new Set<string>()): Output | null {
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
    return revision;
  }

  return (input: Input): Output => {
    const ms = now().getTime();
    for (const { row } of helpers.values()) {
      if (row.endsAt && Date.parse(row.endsAt) <= ms) {
        row.reading = { kind: 'state', state: 'finished' };
        row.endsAt = null;
      }
    }
    switch (input.action) {
      case 'helpers': {
        const offset = Number(input.after ?? 0);
        const rows = [...helpers.values()].slice(offset, offset + 50).map((held) => held.row);
        const page = () => ({
          status: 'helpers' as const,
          helpers: rows,
          next: offset + rows.length < helpers.size ? String(offset + rows.length) : null,
        });
        while (rows.length > 1 && !fitsHomePage(page())) rows.pop();
        return page();
      }
      case 'helper.set': {
        const { helper, request, to } = input;
        const held = helpers.get(helper);
        if (!held) return refused('not_found');
        const key = JSON.stringify([helper, to]);
        for (const [id, entry] of requests) if (entry.until < ms) requests.delete(id);
        const previous = requests.get(request);
        if (previous && previous.key !== key) return refused('conflict');
        if (!previous) {
          if (!set(held, to, ms)) return refused('not_editable');
          requests.set(request, { key, until: ms + CONTROL_REQUEST_KEPT_SECONDS * 1000 });
        }
        return { status: 'helper', helper: held.row, request, again: !!previous };
      }
      case 'helper.save':
      case 'helper.remove': {
        const { helper } = input;
        const before = helpers.get(helper);
        const old = before?.row;
        if (!old && input.revision !== null) return refused('not_found');
        if ((old?.revision ?? null) !== input.revision) return refused('conflict');
        if (!old && helpers.size >= WORKSHOP_HELPERS_MAX) return refused('full');
        if (old?.usedBy.length && (input.action === 'helper.remove' || old.spec.kind !== input.spec.kind))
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
            if (before) {
              const issue = checkInputs(helper, before.row.spec);
              if (issue) return issue;
              carryValue(before, next);
            }
            change(helper, before);
            return { status: 'undone', saved: { what: before ? 'helper' : 'helper_removed', helper } };
          }),
        };
      }
      case 'sources':
        return { status: 'sources', sources, next: null };
      case 'source.permissions.set': {
        const { source } = input;
        const index = sources.findIndex((s) => s.source === source);
        const old = sources[index];
        if (!old || input.fields.some((id) => !old.fields.some((f) => f.field.field === id)))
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
            ? WORKSHOP_EXAMPLES.sources.output.sources[index]?.state === 'not_ready'
              ? 'not_ready'
              : 'ready'
            : 'off',
          fields: old.fields.map((f) => ({ ...f, exposed: input.fields.includes(f.field.field) })),
        };
        sources[index] = updated;
        return {
          status: 'saved',
          saved,
          ...ticket(() => {
            if (sources[index] !== updated) return refused('changed_since');
            sources[index] = { ...old, revision: updated.revision + 1 };
            return { status: 'undone', saved };
          }),
        };
      }
    }
  };
}
