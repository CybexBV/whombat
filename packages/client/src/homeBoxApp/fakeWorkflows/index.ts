import {
  HOME_API,
  type HomeApiVersion,
  type HomeCallInput,
  type HomeCallName,
  type HomeError,
  type HomeRole,
  type HomeRoute,
  PaymentRequestRow,
  paymentCloseCheck,
  WORKFLOW_CALL_SPECS,
  WORKFLOW_PAYMENTS_PAGE_MAX,
  WORKFLOW_STATUS_PAGE_MAX,
  WORKFLOW_SUMMARY_GAPS_MAX,
  type WorkflowCallName,
  type WorkflowKind,
  type WorkflowsInput,
  type WorkflowsPaymentsInput,
  type WorkflowsPaymentsOutput,
  WorkflowsSetupInput,
  type WorkflowsSummary,
  waterFlowSetupRefusal,
  waterItemsUseFlow,
  workflowControlKind,
  workflowGap,
  workflowRouteAllowed,
} from '@whombat/home-api/v2';
import { PAYMENT_REQUESTS, WORKFLOW_REFS } from '@whombat/home-api/v2/examples';
import { createControls, type Person } from './controls';
import { type Family, fixtures, iso, live, page, scopeRef } from './fixtures';
import { inspect } from './inspect';
import { createSetup, digestOf } from './setup';

export function isWorkflowCall(call: HomeCallName): call is WorkflowCallName {
  return Object.hasOwn(WORKFLOW_CALL_SPECS, call);
}
type Request = { [C in WorkflowCallName]: { call: C; input: HomeCallInput<C> } }[WorkflowCallName];

function seed(now: number, nl: boolean, flow: boolean) {
  const initial = fixtures(nl, { flow });
  function family(kind: WorkflowKind): Family {
    const items = initial[kind];
    return {
      items,
      kind,
      digest: digestOf(kind, items),
      enabled: true,
      revision: 1,
      started: now,
      queue: [],
      runs: [],
      faults: [],
      history: [],
      records: [],
      holds: [],
    };
  }
  const climate = family('climate'),
    water = family('water'),
    charging = family('charging');
  water.started = now - 60000;
  water.watering = { seconds: 480, program: 'morning' };
  water.runs.push({
    run: WORKFLOW_REFS.lawnRun,
    zone: 'lawn',
    phase: 'running',
    stopReason: null,
    simulated: true,
  });
  water.faults.push({
    fault: 'feedback_lost.zone:herbs',
    scope: { kind: 'zone', id: 'herbs' },
    latched: true,
    kind: 'feedback_lost',
    opened: iso(now - 3600000),
  });
  water.history.push({
    at: iso(now - 3600000),
    run: 'k0-21da0359',
    zone: 'herbs',
    program: null,
    source: 'manual',
    outcome: 'stopped',
    reason: 'feedback_lost',
    ranS: 30,
    simulated: true,
  });
  water.records.push({
    at: iso(water.started),
    item: { item: 'zone', id: 'lawn' },
    command: { op: 'switch', on: true },
    valueId: 'lawn-valve.on',
    reason: 'program',
    protective: false,
    simulated: true,
    outcome: 'recorded',
    refusal: null,
  });
  charging.holds.push({ item: { item: 'charger', id: 'garage' }, hold: 'yielded', until: null, by: null });
  for (const state of [charging, climate]) {
    state.records = inspect(state, state.items, now).dryRun.map((command) => ({
      ...command,
      at: iso(now),
      simulated: true,
      outcome: 'recorded',
      refusal: null,
    }));
  }
  return { climate, water, charging };
}

function status(
  state: Family,
  { part, after }: WorkflowsInput,
  now: number,
  controlItems: () => WorkflowsSummary['controlItems'],
) {
  const { kind, revision, holds, queue, runs, faults, history, records } = state;
  const { inputs, feeds, interlocks, equipment, zones, chargers, supplies } = inspect(
    state,
    state.items,
    now,
  );
  const checked = iso(now);
  const gaps = [workflowGap('live_blocked')];
  if (!state.enabled) gaps.push(workflowGap('switched_off'));
  const stale = inputs.filter((i) => i.freshness !== 'fresh');
  for (const i of stale)
    gaps.push(workflowGap(i.freshness === 'not_granted' ? 'input_not_granted' : 'input_stale', i.usedBy[0]));
  for (const f of faults) gaps.push(workflowGap('fault_latched', scopeRef(f.scope)));
  for (const h of holds) if (h.hold === 'yielded') gaps.push(workflowGap('yielded', h.item));
  if (part === 'summary')
    return {
      part,
      kind,
      revision,
      checked,
      setup: state.enabled ? 'on' : 'off',
      digest: state.digest,
      live,
      feeds,
      step: { at: checked, outcome: state.enabled ? 'ran' : 'off' },
      counts: {
        gaps: gaps.length,
        staleInputs: stale.length,
        activeInterlocks: interlocks.filter((i) => i.state !== 'clear').length,
        holds: holds.length,
        faults: faults.length,
        queued: queue.length,
        running: runs.length + chargers.filter((c) => c.phase === 'active').length,
      },
      gaps: gaps.slice(0, WORKFLOW_SUMMARY_GAPS_MAX),
      controlItems: controlItems(),
    } satisfies WorkflowsSummary;
  const key = part === 'rehearsal' ? 'records' : part;
  const rows: readonly unknown[] = {
    gaps,
    inputs,
    interlocks,
    holds,
    records,
    zones,
    equipment,
    queue,
    runs,
    faults,
    history,
    chargers,
    supplies,
    circuits: [],
    comfort: [],
    owners: [],
    compare: [],
    garden: [],
    plan: [],
  }[key];
  const result = page(rows, after, WORKFLOW_STATUS_PAGE_MAX);
  return { part, kind, revision, checked, [key]: result.rows, next: result.next };
}

// Only closed sessions are in this book. Workflow actions cannot read or append to it.
function createLedger(start: number) {
  const ledger = PAYMENT_REQUESTS.map((row, i) =>
    PaymentRequestRow.parse({ ...row, created: iso(start - (i + 1) * 86400000) }),
  );
  let revision = 1;
  return (
    input: WorkflowsPaymentsInput,
    person: string,
    local: boolean,
    now: number,
  ): WorkflowsPaymentsOutput => {
    if (!local) return { status: 'refused', why: 'route', revision };
    if (input.action === 'list') {
      const { rows, next } = page(
        ledger.filter((r) => !input.status || input.status.includes(r.status)),
        input.after,
        WORKFLOW_PAYMENTS_PAGE_MAX,
      );
      return { status: 'requests', revision, connection: 'none', requests: rows, next };
    }
    const check = paymentCloseCheck(input, { ledger, revision });
    if (check.do === 'refuse') return { status: 'refused', why: check.why, revision };
    const request = ledger.find((r) => r.request === input.request);
    if (!request) return { status: 'refused', why: 'unknown_request', revision };
    request.closed = iso(now);
    request.closedBy = person;
    request.status = input.decision;
    return { status: 'closed', revision: ++revision, request };
  };
}

/**
 * The dispatcher checks the negotiated minor, schema, current role and personal session before entering here, and asks
 * `refusal` before `answer`. `flowZones`: the garden's flow switches are held as such (`measures: 'flow'`), as a Home
 * box at 2.43 or later holds them; left out, as the valve's position.
 */
export function createDemoWorkflows(
  clock: () => number,
  find: (id: string) => Person | undefined,
  o: { flowZones?: boolean } = {},
) {
  const controls = createControls(find);
  const setup = createSetup(controls.replace);
  const payments = createLedger(clock());
  let families: ReturnType<typeof seed> | undefined;
  const state = (now: number, lang: 'en' | 'nl') => {
    families ??= seed(now, lang === 'nl', o.flowZones === true);
    return families;
  };
  function refresh() {
    const now = clock();
    controls.refresh(now);
    if (!families) return;
    for (const state of Object.values(families)) {
      const active = state.holds.filter((h) => !h.until || now < Date.parse(h.until));
      if (active.length !== state.holds.length) {
        state.holds = active;
        state.revision++;
      }
    }
  }
  function answer(
    call: WorkflowCallName,
    input: unknown,
    person: string,
    role: HomeRole,
    route: HomeRoute,
    lang: 'en' | 'nl' = 'en',
  ) {
    const now = clock();
    const allowed = workflowRouteAllowed(call, route, input);
    const request = { call, input } as Request;
    families = state(now, lang);
    refresh();
    if (request.call === 'workflows' && request.input.kind === 'water') controls.advance(families.water, now);
    switch (request.call) {
      case 'workflows': {
        const state = families[request.input.kind];
        return status(state, request.input, now, () => controls.controlItems(state, person, now));
      }
      case 'workflows.setup':
        return setup(families[request.input.kind], request.input, person, now, allowed);
      case 'workflows.control':
        return controls.control(
          families[workflowControlKind(request.input.action)],
          request.input,
          person,
          role,
          allowed,
          now,
        );
      case 'workflows.grants':
        return controls.grant(request.input, allowed, now, families);
      case 'workflows.payments':
        return payments(request.input, person, allowed, now);
    }
  }
  /**
   * What an asker below 2.43 hears instead of an answer: `unsupported_version` for a water setup it can't edit without
   * losing what a zone measures, as the Home box answers it. Null when the call goes on to `answer`.
   */
  function refusal(
    call: WorkflowCallName,
    input: unknown,
    person: string,
    minor: number,
    lang: 'en' | 'nl' = 'en',
    homeBox: HomeApiVersion = HOME_API,
  ): HomeError | null {
    if (call !== 'workflows.setup') return null;
    const read = WorkflowsSetupInput.safeParse(input);
    if (!read.success || read.data.kind !== 'water') return null;
    const now = clock();
    const water = state(now, lang).water;
    const box = {
      saved:
        waterItemsUseFlow(water.items) ||
        (read.data.action === 'undo' && waterItemsUseFlow(setup.undoItems(water, read.data, person, now))),
      draft: waterItemsUseFlow(setup.draftOf(person, 'water', now) ?? []),
    };
    return waterFlowSetupRefusal(read.data, minor, box, homeBox);
  }
  return { answer, refresh, refusal };
}
