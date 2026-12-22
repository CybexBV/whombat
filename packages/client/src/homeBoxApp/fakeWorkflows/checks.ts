/**
 * The checks on the made-up home's equipment (`workflows.checks`, Home API 2.57 and 2.58). What the box would see moves by
 * itself: four seconds after a step is the one now, so a walkthrough can be followed in a demo and a picture. Nothing is
 * moved for a check, here or on a real box, and no record says a review or a release happened.
 */
import { sha256Hex as hash } from '@whombat/core/audit';
import {
  type ClimateSetupItem,
  type HomeRoute,
  type WaterSetupItem,
  WORKFLOW_CHECK_EVIDENCE_PAGE_MAX,
  WORKFLOW_CHECK_SESSION_MINUTES,
  WORKFLOW_CHECKS,
  WORKFLOW_CHECKS_PAGE_MAX,
  type WorkflowCheckFact,
  type WorkflowCheckName,
  type WorkflowCheckRecord,
  type WorkflowCheckRow,
  type WorkflowCheckSession,
  type WorkflowChecksRefusal,
  type WorkflowItemRef,
  type WorkflowReadyKind,
  type WorkflowsChecksInput,
  type WorkflowsChecksOutput,
  workflowCheckDef,
  workflowCheckMayPass,
  workflowReadyRouteAllowed,
} from '@whombat/home-api/v2';
import { type Family, iso, page, type Reading, same } from './fixtures';
import { readingOf } from './inspect';
import { random } from './setup';

/** How long the made-up equipment takes to do what a step waits for. */
export const FAKE_CHECK_STEP_MS = 4_000;
const BUILD = '0.2.0-example';

type Need = Pick<WorkflowCheckRow, 'check' | 'item' | 'valueId'>;
type Session = WorkflowCheckSession & { person: string; since: number };

/** Every check the saved setup needs, each item's own, then the bench's. */
export function needed(state: Family): Need[] {
  const out: Need[] = [];
  const need = (check: WorkflowCheckName, item: WorkflowItemRef, valueId: string | null = null) =>
    out.push({ check, item, valueId });
  if (state.kind === 'climate')
    for (const s of state.items as ClimateSetupItem[]) {
      if (s.section === 'equipment') {
        const item = { item: 'equipment', id: s.item.id } as const;
        if (s.item.role === 'valve') need('valve_moves', item);
        if (s.item.role === 'source' || s.item.role === 'circulator') need('switch_follows', item);
        if (s.item.role === 'source') need('own_protection', item);
      }
      if (s.section === 'circuit' && s.item.changeover) {
        need('mode_follows', { item: 'circuit', id: s.item.id });
        if (s.item.supply) need('sensor_compares', { item: 'circuit', id: s.item.id }, s.item.supply.valueId);
      }
      if (s.section === 'zone')
        for (const v of [...s.item.temperatures, s.item.humidity, s.item.surface])
          if (v) need('sensor_compares', { item: 'zone', id: s.item.id }, v);
      if (s.section === 'interlock') need('interlock_trips', { item: 'interlock', id: s.item.id });
    }
  if (state.kind === 'water')
    for (const s of state.items as WaterSetupItem[]) {
      if (s.section === 'zone') {
        const item = { item: 'zone', id: s.item.id } as const;
        need('valve_moves', item);
        if (s.item.deviceLimit) need('device_limit', item);
        need('power_returns', item);
      }
      if (s.section === 'supply') {
        const item = { item: 'supply', id: s.item.id } as const;
        if (s.item.mainValve) need('valve_moves', item);
        if (s.item.meter) need('stays_shut', item);
        if (s.item.pump) need('pump_switches', { item: 'pump', id: s.item.id });
      }
      if (s.section === 'interlock') need('interlock_trips', { item: 'interlock', id: s.item.id });
      if (s.section === 'frost' && s.item.localValueId)
        need('sensor_compares', { item: 'system', id: null }, s.item.localValueId);
    }
  const first = new Map(out.map((n) => [n.item.item, n.item]));
  for (const [check, def] of Object.entries(WORKFLOW_CHECKS[state.kind as WorkflowReadyKind])) {
    const item = def.where === 'bench' ? first.get(def.on[0]) : undefined;
    if (item) need(check as WorkflowCheckName, item);
  }
  return out;
}

const fact = (
  f: WorkflowCheckFact['fact'],
  value: number,
  unit: WorkflowCheckFact['unit'],
  ok: boolean | null = true,
): WorkflowCheckFact => ({ fact: f, value, unit, ok });

/** What the box works out from the steps it saw. */
function factsOf(s: Session): WorkflowCheckFact[] {
  const made = (step: string) => s.steps.find((x) => x.step === step && x.state === 'made');
  const out: WorkflowCheckFact[] = [];
  const water = s.kind === 'water';
  if (s.check === 'valve_moves') {
    if (made('opened')) {
      out.push(fact('opened_in', water ? 3 : 94, 's'));
      out.push(water ? fact('litres', 12, 'L') : fact('highest', 100, '%'));
    }
    if (made('closed')) {
      out.push(fact('closed_in', water ? 4 : 101, 's'));
      if (!water) out.push(fact('lowest', 0, '%'));
      out.push(fact('report_delay', 3, 's'));
    }
  }
  if (made('switched_off')) {
    out.push(fact('report_delay', 2, 's'));
    if (water) out.push(fact('watts_on', 510, 'W'), fact('watts_off', 0, 'W'));
  }
  if (made('still')) out.push(fact('idle_litres', 0, 'L'), fact('still_for', 600, 's'));
  const beside = made('beside')?.measured;
  const own = s.valueId ? readingOf(s.valueId) : null;
  if (beside && own?.kind === 'number') {
    const off = Math.round(Math.abs(own.value - beside.value) * 10) / 10;
    const unit = beside.unit === '%' ? '%' : '°C';
    out.push(fact('difference', off, unit, off <= (unit === '%' ? 5 : 1)));
  }
  return out;
}

/** What the box reads of the item now: a valve on its way opens or closes as the step asks. */
function readingsOf(s: Session, now: number): WorkflowCheckSession['readings'] {
  const at = s.steps.findIndex((x) => x.state === 'now');
  const step = at < 0 ? null : s.steps[at];
  const part = Math.min(1, Math.max(0, (now - s.since) / FAKE_CHECK_STEP_MS));
  const was = (name: string) => s.steps.some((x) => x.step === name && x.state === 'made');
  const row = (reading: Reading) => [
    { valueId: s.valueId ?? `${s.item.id ?? 'home'}.measured`, reading, at: iso(now) },
  ];
  if (s.valueId) {
    const own = readingOf(s.valueId);
    return own ? row(own) : [];
  }
  if (s.check === 'valve_moves' && s.kind === 'climate') {
    const open = was('closed') ? 0 : was('opened') ? 1 : 0;
    const value = step?.step === 'opened' ? part : step?.step === 'closed' ? 1 - part : open;
    return row({ kind: 'number', value: Math.round(value * 100), unit: '%' });
  }
  if (s.check === 'mode_follows') {
    const other = was('mode_changed') && !was('mode_back');
    return row({ kind: 'state', state: other ? 'cooling' : 'heating' });
  }
  if (s.check === 'own_protection' || s.check === 'no_own_programs') return [];
  if (['valve_moves', 'device_limit', 'power_returns', 'stays_shut'].includes(s.check))
    return row({
      kind: 'open',
      open: was('opened') && !was('closed') && !was('closed_after') && !was('closed_itself'),
    });
  return row({
    kind: 'on',
    on: (was('switched_on') && !was('switched_off')) || (was('tripped') && !was('cleared')),
  });
}

export function createChecks(find: (kind: WorkflowReadyKind) => Family) {
  const open = new Map<WorkflowReadyKind, Session>();
  const records = new Map<WorkflowReadyKind, WorkflowCheckRecord[]>();
  const answered = new Map<string, { bound: string; output: WorkflowsChecksOutput }>();

  const record = (
    state: Family,
    s: Omit<
      WorkflowCheckRecord,
      'record' | 'where' | 'samples' | 'setup' | 'binding' | 'build' | 'before' | 'hash' | 'current'
    >,
  ): WorkflowCheckRecord => {
    const all = kept(state);
    const body = {
      ...s,
      record: `wr_${random(16)}`,
      where: 'home' as const,
      samples: 41,
      setup: state.digest,
      binding: hash(JSON.stringify([s.item, s.valueId])),
      build: BUILD,
      before: all.at(-1)?.hash ?? null,
    };
    const row: WorkflowCheckRecord = { ...body, hash: hash(JSON.stringify(body)), current: true };
    all.push(row);
    return row;
  };
  /** The results kept, starting with two made yesterday, so a new home shows both what is done and what isn't. */
  function kept(state: Family): WorkflowCheckRecord[] {
    const kind = state.kind as WorkflowReadyKind;
    const have = records.get(kind);
    if (have) return have;
    const fresh: WorkflowCheckRecord[] = [];
    records.set(kind, fresh);
    const day = state.started - 86_400_000;
    const seen = needed(state).filter((n) =>
      kind === 'climate'
        ? n.check === 'valve_moves' && n.item.id === 'bedroom-valve'
        : n.check === 'pump_switches',
    );
    for (const n of seen) {
      const def = workflowCheckDef(kind, n.check);
      record(state, {
        ...n,
        kind,
        verdict: 'passed',
        by: 'hp_marademohomeabcd',
        witness: null,
        note: null,
        started: iso(day),
        ended: iso(day + 480_000),
        moved: 'by_hand',
        steps: (def?.steps ?? []).map(([step, k]) => ({
          step,
          kind: k,
          state: 'made' as const,
          at: iso(day + 60_000),
          yes: k === 'answer' ? true : null,
          measured: null,
        })),
        facts: [fact('report_delay', 3, 's')],
      });
    }
    return fresh;
  }

  const latest = (state: Family, n: Need) =>
    kept(state)
      .filter((r) => r.check === n.check && same(r.item, n.item) && r.valueId === n.valueId)
      .at(-1) ?? null;

  function rows(state: Family): WorkflowCheckRow[] {
    const walk = open.get(state.kind as WorkflowReadyKind);
    return needed(state).map((n) => {
      const where = workflowCheckDef(state.kind as WorkflowReadyKind, n.check)?.where ?? 'home';
      const r = where === 'home' ? latest(state, n) : null;
      const under = walk?.check === n.check && same(walk.item, n.item) && walk.valueId === n.valueId;
      return {
        ...n,
        where,
        state: under ? 'open' : r ? r.verdict : 'missing',
        record: r?.record ?? null,
        at: r?.ended ?? null,
      };
    });
  }

  const now1 = (s: Session) => s.steps.find((x) => x.state === 'now');
  function made(s: Session, now: number) {
    const at = s.steps.findIndex((x) => x.state === 'now');
    s.steps = s.steps.map((x, i) =>
      i === at
        ? { ...x, state: 'made' as const, at: iso(now) }
        : i === at + 1
          ? { ...x, state: 'now' as const }
          : x,
    );
    s.since = now;
  }
  /** Lets the made-up equipment do what the box waits for, and works out what follows. */
  function look(s: Session, now: number): WorkflowCheckSession {
    while (now1(s)?.kind === 'watch' && now >= s.since + FAKE_CHECK_STEP_MS)
      made(s, s.since + FAKE_CHECK_STEP_MS);
    s.facts = factsOf(s).slice(0, 8);
    s.readings = readingsOf(s, now);
    s.mayPass = workflowCheckMayPass(s);
    const { person: _person, since: _since, ...shown } = s;
    return structuredClone(shown);
  }

  function answer(
    input: WorkflowsChecksInput,
    person: string,
    route: HomeRoute,
    now: number,
  ): WorkflowsChecksOutput {
    const state = find(input.kind);
    const { kind } = input;
    const refuse = (why: WorkflowChecksRefusal) =>
      ({ status: 'refused', why, revision: state.revision }) as const;
    if (!workflowReadyRouteAllowed('workflows.checks', route, input)) return refuse('route');
    const walk = open.get(kind);
    if (walk && now >= Date.parse(walk.expires)) open.delete(kind);
    if (input.action === 'list') {
      const all = rows(state);
      const home = all.filter((r) => r.where === 'home');
      const { rows: shown, next } = page(all, input.after, WORKFLOW_CHECKS_PAGE_MAX);
      return {
        status: 'checks',
        kind,
        revision: state.revision,
        bench: false,
        checks: shown,
        counts: {
          home: home.length,
          homePassed: home.filter((r) => r.state === 'passed').length,
          bench: all.length - home.length,
        },
        open: open.get(kind)?.session ?? null,
        next,
      };
    }
    if (input.action === 'evidence') {
      const { rows: shown, next } = page(kept(state), input.after, WORKFLOW_CHECK_EVIDENCE_PAGE_MAX);
      return { status: 'evidence', kind, records: shown, whole: true, next };
    }
    if (input.action === 'samples') {
      const r = kept(state).find((x) => x.record === input.record);
      if (!r) return refuse('unknown_record');
      const samples = [0, 50, 100].map((value, i) => ({
        at: iso(Date.parse(r.started) + i * 47_000),
        valueId: r.valueId ?? `${r.item.id ?? 'home'}.measured`,
        reading: { kind: 'number' as const, value, unit: '%' as const },
      }));
      return { status: 'samples', record: r.record, samples, next: null };
    }
    if ('request' in input) {
      const { request, ...rest } = input;
      const bound = JSON.stringify([person, rest]);
      const earlier = answered.get(request);
      if (earlier)
        return earlier.bound === bound
          ? earlier.output.status === 'recorded'
            ? { ...earlier.output, again: true }
            : earlier.output
          : refuse('request_reused');
      const output = change(state, input, person, now, refuse);
      if (output.status !== 'refused') answered.set(request, { bound, output });
      return output;
    }
    const mine = open.get(kind);
    if (!mine || mine.session !== input.session) return refuse('no_session');
    if (input.action === 'leave') {
      open.delete(kind);
      return { status: 'left' };
    }
    return { status: 'session', session: look(mine, now) };
  }

  function change(
    state: Family,
    input: Extract<WorkflowsChecksInput, { request: string }>,
    person: string,
    now: number,
    refuse: (why: WorkflowChecksRefusal) => WorkflowsChecksOutput,
  ): WorkflowsChecksOutput {
    const { kind } = input;
    if (input.action === 'begin') {
      const def = workflowCheckDef(kind, input.check);
      if (def?.where === 'bench') return refuse('bench_only');
      if (input.revision !== state.revision) return refuse('stale');
      const need = needed(state).find(
        (n) => n.check === input.check && same(n.item, input.item) && n.valueId === input.valueId,
      );
      if (!def || !need) return refuse('unknown_item');
      if (open.has(kind)) return refuse('already_open');
      const session: Session = {
        session: `ws_${random(16)}`,
        kind,
        ...need,
        steps: def.steps.map(([step, k], i) => ({
          step,
          kind: k,
          state: i === 0 ? ('now' as const) : ('ahead' as const),
          at: null,
          yes: null,
          measured: null,
        })),
        facts: [],
        readings: [],
        moved: 'by_hand',
        started: iso(now),
        expires: iso(now + WORKFLOW_CHECK_SESSION_MINUTES * 60_000),
        mayPass: false,
        person,
        since: now,
      };
      open.set(kind, session);
      return { status: 'session', session: look(session, now) };
    }
    const s = open.get(kind);
    if (!s || s.session !== input.session) return refuse('no_session');
    look(s, now);
    if (input.action === 'step') {
      const step = now1(s);
      const fits = { do: 'done', answer: 'answer', measure: 'measured', watch: null } as const;
      if (!step || step.step !== input.step || fits[step.kind] !== input.made.as) return refuse('wrong_step');
      if (input.made.as === 'answer') step.yes = input.made.yes;
      if (input.made.as === 'measured') step.measured = input.made.measured;
      made(s, now);
      return { status: 'session', session: look(s, now) };
    }
    if (input.verdict === 'passed' && !s.mayPass) return refuse('not_seen');
    open.delete(kind);
    const r = record(state, {
      kind,
      check: s.check,
      item: s.item,
      valueId: s.valueId,
      verdict: input.verdict,
      by: person,
      witness: input.witness,
      note: input.note,
      started: s.started,
      ended: iso(now),
      moved: s.moved,
      steps: s.steps,
      facts: s.facts,
    });
    return { status: 'recorded', again: false, record: structuredClone(r) };
  }

  /** Checks of a home not passed yet, for what stands in the way of real use. */
  const missing = (state: Family) => rows(state).filter((r) => r.where === 'home' && r.state !== 'passed');
  return { answer, missing };
}
