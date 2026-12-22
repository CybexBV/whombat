import {
  climateAnswerBefore257,
  climateItemsAreNew,
  climateReadySetupRefusal,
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
  WORKFLOW_READY_CALL_SPECS,
  WORKFLOW_STATUS_PAGE_MAX,
  WORKFLOW_SUMMARY_GAPS_MAX,
  type WorkflowCallName,
  type WorkflowKind,
  type WorkflowReadyCallName,
  type WorkflowsInput,
  type WorkflowsPaymentsInput,
  type WorkflowsPaymentsOutput,
  WorkflowsSetupInput,
  type WorkflowsSummary,
  waterAnswerBefore258,
  waterFlowSetupRefusal,
  waterItemsAreNew,
  waterItemsUseFlow,
  waterReadySetupRefusal,
  workflowControlKind,
  workflowGap,
  workflowReadySpoken,
  workflowRouteAllowed,
} from '@whombat/home-api/v2';
import { PAYMENT_REQUESTS, WORKFLOW_REFS } from '@whombat/home-api/v2/examples';
import { createChecks } from './checks';
import { createControls, type Person } from './controls';
import { type Family, fixtures, iso, live, page, scopeRef } from './fixtures';
import { inspect, readingOf } from './inspect';
import { candidatesAnswer, liveAnswer } from './live';
import {
  advanceClimate,
  circuitRows,
  comfortRows,
  compareRows,
  gardenRows,
  ownerRows,
  planRows,
  readyClimate,
  readyFound,
  readyState,
  readyWater,
} from './ready';
import { createSetup, digestOf } from './setup';

type AnyWorkflowCall = WorkflowCallName | WorkflowReadyCallName;
export function isWorkflowCall(call: HomeCallName): call is AnyWorkflowCall {
  return Object.hasOwn(WORKFLOW_CALL_SPECS, call) || Object.hasOwn(WORKFLOW_READY_CALL_SPECS, call);
}
type Request = { [C in AnyWorkflowCall]: { call: C; input: HomeCallInput<C> } }[AnyWorkflowCall];

function seed(now: number, nl: boolean, flow: boolean, minor: number) {
  const plain = fixtures(nl, { flow });
  const initial = {
    ...plain,
    ...(workflowReadySpoken('climate', minor) && { climate: readyClimate(nl) }),
    ...(workflowReadySpoken('water', minor) && { water: readyWater(plain.water) }),
  };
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
      ready: readyState(),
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
    circuits:
      kind === 'climate'
        ? circuitRows(state, new Set(zones.filter((z) => z.heat || z.cool).map((z) => z.zone)), now)
        : [],
    comfort: kind === 'climate' ? comfortRows(state, zones, readingOf, now) : [],
    owners: kind === 'climate' ? ownerRows(state) : [],
    compare: kind === 'climate' ? compareRows(state, now) : [],
    garden: kind === 'water' ? gardenRows(state, now) : [],
    plan: kind === 'water' ? planRows(state, now) : [],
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
 * box at 2.43 or later holds them; left out, as the valve's position. `minor`: the Home box's own; from 2.57 and 2.58 its
 * climate and garden are the ones of `ready.ts`, left out the ones of 2.33.
 */
export function createDemoWorkflows(
  clock: () => number,
  find: (id: string) => Person | undefined,
  o: { flowZones?: boolean; minor?: number } = {},
) {
  const controls = createControls(find);
  let dutch = false;
  const setup = createSetup(controls.replace, (kind) =>
    kind !== 'charging' && workflowReadySpoken(kind, o.minor ?? 0) ? readyFound(kind, dutch) : [],
  );
  const payments = createLedger(clock());
  let families: ReturnType<typeof seed> | undefined;
  const state = (now: number, lang: 'en' | 'nl') => {
    dutch = lang === 'nl';
    families ??= seed(now, dutch, o.flowZones === true, o.minor ?? 0);
    return families;
  };
  const checks = createChecks((kind) => state(clock(), dutch ? 'nl' : 'en')[kind]);
  function refresh() {
    const now = clock();
    controls.refresh(now);
    if (!families) return;
    advanceClimate(families.climate, now);
    for (const state of Object.values(families)) {
      const active = state.holds.filter((h) => !h.until || now < Date.parse(h.until));
      if (active.length !== state.holds.length) {
        state.holds = active;
        state.revision++;
      }
    }
  }
  function answer(
    call: AnyWorkflowCall,
    input: unknown,
    person: string,
    role: HomeRole,
    route: HomeRoute,
    lang: 'en' | 'nl' = 'en',
    minor: number = HOME_API.minor,
  ) {
    const out = given(call, input, person, role, route, lang);
    return waterAnswerBefore258(call, climateAnswerBefore257(call, out, minor), minor);
  }
  function given(
    call: AnyWorkflowCall,
    input: unknown,
    person: string,
    role: HomeRole,
    route: HomeRoute,
    lang: 'en' | 'nl',
  ) {
    const now = clock();
    const allowed = Object.hasOwn(WORKFLOW_CALL_SPECS, call)
      ? workflowRouteAllowed(call as WorkflowCallName, route, input)
      : true;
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
      case 'workflows.checks':
        return checks.answer(request.input, person, route, now);
      case 'workflows.live': {
        const state = families[request.input.kind];
        return liveAnswer(state, checks.missing(state), request.input, route, now);
      }
      case 'workflows.candidates':
        return candidatesAnswer(request.input, route, now, lang === 'nl');
    }
  }
  /**
   * What an older asker hears instead of an answer: `unsupported_version` for a setup it can't edit without losing a word
   * of 2.43 (what a zone measures), 2.57 or 2.58, as the Home box answers it. Null when the call goes on to `answer`.
   */
  function refusal(
    call: AnyWorkflowCall,
    input: unknown,
    person: string,
    minor: number,
    lang: 'en' | 'nl' = 'en',
    homeBox: HomeApiVersion = HOME_API,
  ): HomeError | null {
    if (call !== 'workflows.setup') return null;
    const read = WorkflowsSetupInput.safeParse(input);
    if (!read.success || read.data.kind === 'charging') return null;
    const now = clock();
    if (read.data.kind === 'climate') {
      const held = state(now, lang).climate;
      return climateReadySetupRefusal(
        read.data,
        minor,
        {
          saved:
            climateItemsAreNew(held.items) ||
            (read.data.action === 'undo' &&
              climateItemsAreNew(setup.undoItems(held, read.data, person, now))),
          draft: climateItemsAreNew(setup.draftOf(person, 'climate', now) ?? []),
        },
        homeBox,
      );
    }
    const water = state(now, lang).water;
    const box = {
      saved:
        waterItemsUseFlow(water.items) ||
        (read.data.action === 'undo' && waterItemsUseFlow(setup.undoItems(water, read.data, person, now))),
      draft: waterItemsUseFlow(setup.draftOf(person, 'water', now) ?? []),
    };
    const ready = {
      saved:
        waterItemsAreNew(water.items) ||
        (read.data.action === 'undo' && waterItemsAreNew(setup.undoItems(water, read.data, person, now))),
      draft: waterItemsAreNew(setup.draftOf(person, 'water', now) ?? []),
    };
    return (
      waterFlowSetupRefusal(read.data, minor, box, homeBox) ??
      waterReadySetupRefusal(read.data, minor, ready, homeBox)
    );
  }
  /** A call from a session of the made-up world: what an older app is refused first, then the answer. */
  function reply(
    call: AnyWorkflowCall,
    input: unknown,
    person: { readonly person: string; readonly role: HomeRole },
    who: { readonly route: HomeRoute; readonly lang: 'en' | 'nl' },
    minor: number,
  ): { ok: true; output: unknown } | { ok: false; error: HomeError } {
    const error = refusal(call, input, person.person, minor, who.lang);
    if (error) return { ok: false, error };
    return { ok: true, output: answer(call, input, person.person, person.role, who.route, who.lang, minor) };
  }
  return { answer, refresh, refusal, reply };
}
