import {
  type HomeRole,
  WATER_SETUP_LIMITS,
  type WaterRunRow,
  type WaterScope,
  type WaterZone,
  WORKFLOW_GRANTS_MAX,
  WORKFLOW_GRANTS_PAGE_MAX,
  type WorkflowControlItem,
  type WorkflowControlRefusal,
  type WorkflowGrantRow,
  type WorkflowHoldRow,
  type WorkflowItemRef,
  type WorkflowKind,
  type WorkflowsControlInput,
  type WorkflowsControlOutput,
  type WorkflowsGrantsInput,
  type WorkflowsGrantsOutput,
  workflowControlBound,
  workflowGrantNeeded,
  workflowGrantOpens,
  workflowRequestCheck,
} from '@whombat/home-api/v2';
import { type Family, type Item, iso, page, same, scopeRef } from './fixtures';
import { inspect } from './inspect';
import { climateControl, readyState } from './ready';
import { digestOf, hex, random } from './setup';

export type Person = { name: string; role: HomeRole };
const zones = (state: Family) =>
  state.items.flatMap((s) => (s.section === 'zone' && 'supplyId' in s.item ? [s.item] : []));
const GRANTED_SECTION = { climate: 'equipment', water: 'zone', charging: 'charger' } as const;
function has(items: Item[], kind: WorkflowKind, id: string) {
  return items.some((s) => s.section === GRANTED_SECTION[kind] && s.item.id === id);
}
function covers(scope: WaterScope, zone: WaterZone) {
  return scope.kind === 'system' || (scope.kind === 'zone' ? zone.id : zone.supplyId) === scope.id;
}
function measured(state: Family, zone: WaterZone, at: number, on: boolean, reason: string) {
  const supply = state.items.find((s) => s.section === 'supply' && s.item.id === zone.supplyId);
  const pump = supply?.section === 'supply' && 'pump' in supply.item ? supply.item.pump : null;
  const outputs: { item: WorkflowItemRef; valueId: string }[] = [
    { item: { item: 'zone', id: zone.id }, valueId: zone.output.valueId },
  ];
  if (pump) outputs.push({ item: { item: 'pump', id: zone.supplyId }, valueId: pump.output.valueId });
  if (!on) {
    outputs.reverse();
    state.pumpReady = at + (pump?.minRestS ?? 0) * 1000;
  }
  for (const output of outputs)
    state.records.unshift({
      ...output,
      at: iso(at),
      command: { op: 'switch', on },
      reason,
      protective: !on,
      outcome: 'recorded',
      refusal: null,
      simulated: true,
    });
  state.records.length = Math.min(256, state.records.length);
}

function stop(state: Family, scope: WaterScope, reason: NonNullable<WaterRunRow['stopReason']>, now: number) {
  const affected = zones(state).filter((z) => covers(scope, z));
  state.runs = state.runs.filter((r) => {
    const zone = affected.find((z) => z.id === r.zone);
    if (!zone) return true;
    measured(state, zone, now, false, reason);
    const program = state.watering?.program ?? null;
    state.history.unshift({
      at: iso(now),
      run: r.run,
      zone: r.zone,
      program,
      source: program ? 'program' : 'manual',
      outcome: reason === 'completed' ? 'completed' : 'stopped',
      reason,
      ranS: Math.min(zone.maxRunS, Math.max(0, Math.floor((now - state.started) / 1000))),
      simulated: true,
    });
    state.history.length = Math.min(256, state.history.length);
    delete state.watering;
    return false;
  });
  state.queue = state.queue.filter((q) => !affected.some((z) => z.id === q.zone));
}

// The bench has one well. A queued run waits for the current one and the pump's rest,
// then the simulated flow switch and power reading follow the valve and pump together.
function advanceWater(state: Family, now: number, authorized: (person: string, zone: string) => boolean) {
  if (!state.enabled) return;
  const run = state.runs[0];
  if (run && state.watering) {
    const end = state.started + state.watering.seconds * 1000;
    if (now < end) return;
    stop(state, { kind: 'zone', id: run.zone }, 'completed', end);
    state.revision++;
  }
  if (!state.queue.length) return;
  const settings = state.items.find((i) => i.section === 'settings' && 'queueTtlMinutes' in i.item);
  const ttl =
    settings?.section === 'settings' && 'queueTtlMinutes' in settings.item
      ? settings.item.queueTtlMinutes * 60000
      : 0;
  const active = state.queue.filter(
    (q) => Date.parse(q.queued) + ttl > now && (!q.by || authorized(q.by, q.zone)),
  );
  if (active.length !== state.queue.length) {
    state.queue = active;
    state.revision++;
  }
  if (!active.length || now < (state.pumpReady ?? 0)) return;
  const { interlocks, inputs } = inspect(state, state.items, now);
  const frost = state.items.find((i) => i.section === 'frost');
  const outdoor = inputs.find((i) => i.role === 'outdoor')?.reading;
  if (
    frost?.section !== 'frost' ||
    outdoor?.kind !== 'number' ||
    outdoor.value <= frost.item.minOutdoorC ||
    frost.item.forecastHours > 0
  )
    return;
  for (const q of active) {
    if (now < Date.parse(q.queued) + 2000) continue;
    const zone = zones(state).find((z) => z.id === q.zone);
    if (!zone || state.faults.some((f) => covers(f.scope, zone))) continue;
    const affects = (ref: WorkflowItemRef) =>
      ref.item === 'system' ||
      (ref.item === 'supply' && ref.id === zone.supplyId) ||
      (ref.item === 'zone' && ref.id === zone.id);
    if (
      state.holds.some((h) => affects(h.item)) ||
      interlocks.some((i) => i.state !== 'clear' && i.scope.some(affects))
    )
      continue;
    state.started = now;
    state.watering = { seconds: q.seconds, program: q.program };
    state.queue = state.queue.filter((row) => row !== q);
    state.runs.push({ run: q.entry, zone: q.zone, phase: 'running', stopReason: null, simulated: true });
    measured(state, zone, now, true, q.source);
    state.revision++;
    break;
  }
}

export function createControls(find: (id: string) => Person | undefined) {
  const grants = new Map<string, WorkflowGrantRow>();
  let revision = 1;
  const controls = new Map<string, { person: string; bound: string; output: WorkflowsControlOutput }>();
  function remove(id: string) {
    if (grants.delete(id)) revision++;
  }
  function refresh(now: number) {
    for (const g of grants.values()) {
      const current = find(g.person);
      if (current?.role !== 'member' || Date.parse(g.until) <= now) remove(g.grant);
      else g.name = current.name;
    }
  }
  function replace(state: Family, items: Item[], now: number) {
    // A previous permission must never silently open a replacement device under the same id.
    for (const grant of grants.values()) if (grant.kind === state.kind) remove(grant.grant);
    if (state.kind === 'water') stop(state, { kind: 'system' }, 'config_changed', now);
    state.holds = [];
    state.faults = state.faults.filter(
      (f) =>
        f.scope.kind === 'system' ||
        items.some(
          (i) => i.section === f.scope.kind && 'id' in i.item && 'id' in f.scope && i.item.id === f.scope.id,
        ),
    );
    state.records = [];
    state.ready = readyState();
    state.items = items;
    state.digest = digestOf(state.kind, items);
    state.enabled = false;
    state.revision++;
  }
  function grant(
    input: WorkflowsGrantsInput,
    local: boolean,
    now: number,
    families: Record<WorkflowKind, Family>,
  ): WorkflowsGrantsOutput {
    const refuse = (why: Extract<WorkflowsGrantsOutput, { status: 'refused' }>['why']) =>
      ({ status: 'refused', why, revision }) as const;
    if (!local) return refuse('route');
    if (input.action === 'list') {
      const { rows, next } = page([...grants.values()], input.after, WORKFLOW_GRANTS_PAGE_MAX);
      return { status: 'grants', grants: rows, next, revision };
    }
    if (revision !== input.revision) return refuse('stale');
    if (input.action === 'revoke') {
      if (!grants.has(input.grant)) return refuse('unknown_grant');
      remove(input.grant);
      return { status: 'revoked', revision };
    }
    const { person, kind, item, ops, days } = input;
    const current = find(person);
    if (!current) return refuse('unknown_person');
    if (current.role !== 'member') return refuse('not_member');
    if (!has(families[kind].items, kind, item)) return refuse('unknown_item');
    const old = [...grants.values()].find((g) => g.kind === kind && g.person === person && g.item === item);
    if (!old && grants.size >= WORKFLOW_GRANTS_MAX) return refuse('too_many');
    if (old) grants.delete(old.grant);
    const grant: WorkflowGrantRow = {
      grant: `wg_${random(16)}`,
      person,
      kind,
      item,
      ops,
      from: iso(now),
      until: iso(now + 86400000 * days),
      name: current.name,
      role: 'member',
      roleNow: current.role,
    };
    grants.set(grant.grant, grant);
    return { status: 'granted', revision: ++revision, grant };
  }
  function control(
    state: Family,
    input: WorkflowsControlInput,
    person: string,
    role: HomeRole,
    allowed: boolean,
    now: number,
  ): WorkflowsControlOutput {
    const { action, request } = input;
    const refuse = (why: WorkflowControlRefusal) =>
      ({ status: 'refused', why, revision: state.revision }) as const;
    if (!allowed) return refuse('route');
    const want = workflowGrantNeeded(input);
    if (
      role === 'member' &&
      action !== 'water.stop_all' &&
      action !== 'climate.target' &&
      (!want || ![...grants.values()].some((g) => g.person === person && workflowGrantOpens(g, want, now)))
    )
      return refuse('no_grant');
    const earlier = controls.get(request) ?? null;
    const bound = workflowControlBound(input);
    const check = workflowRequestCheck({ request, bound }, { earlier, person });
    if (check.do === 'refuse') return refuse(check.why);
    if (earlier)
      return earlier.output.status === 'done' ? { ...earlier.output, again: true } : earlier.output;
    function apply(): WorkflowsControlOutput {
      if ('revision' in input && input.revision !== state.revision) return refuse('stale');
      if (!state.enabled && action !== 'water.stop_all' && !action.endsWith('.switch_off'))
        return refuse('off');
      if (want && !has(state.items, want.kind, want.item)) return refuse('unknown_item');
      let entry: string | null = null,
        until: string | null = null;
      const hold = (item: WorkflowItemRef, hold: WorkflowHoldRow['hold'], minutes: number | null) => {
        state.holds = state.holds.filter((h) => !same(h.item, item) || h.hold === 'yielded');
        if (minutes !== null) {
          until = iso(now + 60000 * minutes);
          state.holds.push({ item, hold, by: person, until });
        }
      };
      switch (input.action) {
        case 'climate.target':
        case 'climate.changeover': {
          const did = climateControl(state, input, person, now);
          if ('refused' in did) return refuse(did.refused);
          until = did.until;
          break;
        }
        case 'climate.override':
          hold({ item: 'equipment', id: input.equipment }, 'override', input.minutes);
          break;
        case 'charging.override':
          hold(
            { item: 'charger', id: input.charger },
            input.override?.kind ?? 'pause',
            input.override?.minutes ?? null,
          );
          break;
        case 'charging.resume':
          if (!has(state.items, 'charging', input.charger)) return refuse('unknown_item');
          if (!state.holds.some((h) => h.item.id === input.charger && h.hold === 'yielded'))
            return refuse('not_yielded');
          state.holds = state.holds.filter((h) => h.item.id !== input.charger || h.hold !== 'yielded');
          break;
        case 'water.run': {
          const zone = zones(state).find((z) => z.id === input.zone);
          if (!zone) return refuse('unknown_item');
          const used = state.history
            .filter((row) => row.zone === zone.id && row.at.slice(0, 10) === iso(now).slice(0, 10))
            .reduce((n, r) => n + r.ranS, 0);
          if (input.seconds > zone.maxRunS || input.seconds + used > zone.maxDailyS)
            return refuse('over_limit');
          if (state.faults.some((f) => covers(f.scope, zone))) return refuse('fault');
          if (state.queue.some((q) => q.zone === zone.id) || state.runs.some((r) => r.zone === zone.id))
            return refuse('already_queued');
          if (state.queue.length >= WATER_SETUP_LIMITS.queue) return refuse('queue_full');
          entry = `${now.toString(36)}-${hex(8)}`;
          state.queue.push({
            entry,
            zone: zone.id,
            supply: zone.supplyId,
            seconds: input.seconds,
            source: 'manual',
            program: null,
            by: person,
            queued: iso(now),
          });
          break;
        }
        case 'water.hold':
        case 'water.release': {
          const scope = input.scope;
          if (
            scope.kind !== 'system' &&
            !state.items.some((s) => s.section === scope.kind && s.item.id === scope.id)
          )
            return refuse('unknown_item');
          if (input.action === 'water.hold') stop(state, scope, 'owner_hold', now);
          hold(scopeRef(scope), 'owner_hold', input.action === 'water.hold' ? input.minutes : null);
          break;
        }
        case 'water.clear_fault':
          if (!state.faults.some((f) => f.fault === input.fault)) return refuse('unknown_item');
          state.faults = state.faults.filter((f) => f.fault !== input.fault);
          break;
        case 'water.stop_all':
          stop(state, { kind: 'system' }, 'owner_stop', now);
          break;
        default:
          if (state.kind === 'water') stop(state, { kind: 'system' }, 'mode_off', now);
          state.enabled = false;
          state.holds = [];
      }
      return {
        status: 'done',
        request,
        action,
        again: false,
        revision: ++state.revision,
        at: iso(now),
        entry,
        until,
      };
    }
    const output = apply();
    controls.set(request, { person, bound, output });
    return output;
  }
  /**
   * Every configured item of the family a grant can open, as the summary lists them, with the asker's own grant only
   * while it opens now and they are still the member it was given to. Nobody else's grant, and never a grant's id.
   */
  function controlItems(state: Family, person: string, now: number): WorkflowControlItem[] {
    const asker = find(person);
    return state.items.flatMap((s) => {
      if (s.section !== GRANTED_SECTION[state.kind] || !('id' in s.item)) return [];
      const id = s.item.id;
      const name = state.kind === 'water' && 'name' in s.item ? (s.item.name ?? null) : null;
      const want = {
        kind: state.kind,
        item: id,
        ops: ['override', 'run', 'hold', 'pause', 'charge_now'],
      } as const;
      const grant =
        asker?.role === 'member'
          ? [...grants.values()].find((g) => g.person === person && workflowGrantOpens(g, want, now))
          : undefined;
      return [{ id, name, mine: grant ? { ops: grant.ops, from: grant.from, until: grant.until } : null }];
    });
  }
  function advance(state: Family, now: number) {
    advanceWater(state, now, (person, item) => {
      const current = find(person);
      if (!current) return false;
      return (
        current.role !== 'member' ||
        [...grants.values()].some(
          (g) => g.person === person && workflowGrantOpens(g, { kind: 'water', item, ops: ['run'] }, now),
        )
      );
    });
  }
  return { replace, control, grant, refresh, advance, controlItems };
}
