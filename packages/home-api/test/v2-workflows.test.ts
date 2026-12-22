import { describe, expect, it } from 'vitest';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../src/sizes.js';
import {
  BEDS_ZONE,
  CHARGERS,
  CLIMATE_PREVIEW,
  CLIMATE_PREVIEW_BLOCKED,
  CLIMATE_ZONES,
  DRIVE_CHARGER,
  HOUSE_SUPPLY,
  LIVING_VALVE,
  LIVING_ZONE,
  PAYMENT_REQUESTS,
  WATER_INPUTS,
  WATER_SUMMARY,
  WELL_SUPPLY,
  WORKFLOW_CALL_EXAMPLES,
  WORKFLOW_GRANTS,
  WORKFLOW_PEOPLE,
  WORKFLOW_REFS,
  WORKFLOWS_REFUSED,
} from '../src/v2/examples.js';
import {
  askerRefusal,
  Charger,
  ChargerRow,
  ChargingSupply,
  ClimateEquipment,
  ClimateVentilation,
  ClimateZone,
  HOME_API,
  HOME_CALL_NAMES,
  HOME_CALLS,
  HOME_WORKFLOWS_MINOR,
  type HomeAsker,
  PaymentRequestRow,
  paymentCloseCheck,
  readCall,
  WATER_SETUP_LIMITS,
  WaterFaultRow,
  WaterInterlock,
  WaterRunRow,
  WaterSettings,
  WaterZone,
  WORKFLOW_CALL_NAMES,
  WORKFLOW_CONTROL_ACTIONS,
  WORKFLOW_CONTROL_ITEMS_MAX,
  WORKFLOW_GAP_REPAIR,
  WORKFLOW_GAPS,
  WORKFLOW_ITEMS_PAGE_MAX,
  WORKFLOW_STATUS_PAGE_MAX,
  type WorkflowAsker,
  WorkflowControlItem,
  WorkflowFeedGrant,
  WorkflowGap,
  type WorkflowGrantRow,
  WorkflowHoldRow,
  WorkflowInputRow,
  WorkflowLive,
  WorkflowRehearsalRow,
  WorkflowsControlInput,
  WorkflowsGrantsOutput,
  WorkflowsOutput,
  WorkflowsPaymentsOutput,
  WorkflowsSetupInput,
  WorkflowsSetupOutput,
  WorkflowsSummary,
  workflowControlBound,
  workflowControlRefusal,
  workflowEnableCheck,
  workflowGap,
  workflowGrantNeeded,
  workflowGrantOpens,
  workflowIssueCode,
  workflowRepairMine,
  workflowRequestCheck,
  workflowRouteAllowed,
  workflowSaveBound,
  workflowSaveCheck,
  workflowSaveInput,
  workflowsAnswerFits,
  workflowsControlNeed,
  workflowsView,
  workflowUndoCheck,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member'): HomeAsker => ({ who: 'person', role });
const at = (iso: string) => Date.parse(iso);
const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;
const control = (input: unknown) => WorkflowsControlInput.parse(input);

const stopAll = { action: 'water.stop_all', request: 'stop-all-0001' } as const;
const runBeds = WORKFLOW_CALL_EXAMPLES['workflows.control'].input;
const holdSupply = {
  action: 'water.hold',
  revision: 41,
  request: 'hold-well-0001',
  scope: { kind: 'supply', id: 'well' },
  minutes: 60,
} as const;
const holdBeds = { ...holdSupply, request: 'hold-beds-0001', scope: { kind: 'zone', id: 'beds' } } as const;
/** A grant that opens at the examples' time (`2026-12-17T07:30:00+01:00`). */
const AT_FROM = '2026-12-16T07:30:00+01:00';
const AT_UNTIL = '2026-12-18T07:30:00+01:00';

describe('Home API 2.33: Home workflows', () => {
  it('is minor 33 with exactly five calls, unknown below it and to a Whombat', () => {
    expect(HOME_WORKFLOWS_MINOR).toBe(33);
    expect(HOME_API.major).toBe(2);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_WORKFLOWS_MINOR);
    expect(HOME_CALL_NAMES.filter((n) => HOME_CALLS[n].since === HOME_WORKFLOWS_MINOR).sort()).toEqual(
      [...WORKFLOW_CALL_NAMES].sort(),
    );
    for (const call of WORKFLOW_CALL_NAMES) {
      const { input } = WORKFLOW_CALL_EXAMPLES[call];
      expect(readCall('home_box', call, input, 32, HOME_API.minor), call).toEqual({
        ok: false,
        error: { code: 'unknown_call', call },
      });
      // An older Home box doesn't know them either, whatever the app's minor.
      expect(readCall('home_box', call, input, HOME_API.minor, 32).ok, call).toBe(false);
      expect(readCall('home_box', call, input, 33, 33).ok, call).toBe(true);
      expect(readCall('whombat', call, input, 33, 33).ok, call).toBe(false);
    }
  });

  it('never lets a linked Whombat’s screen or assistant ask, and keeps setup, grants and payments to the owner', () => {
    for (const call of WORKFLOW_CALL_NAMES) {
      const spec = HOME_CALLS[call];
      expect([spec.screens, spec.agents, spec.whombatOwner, spec.answeredBy], call).toEqual([
        false,
        false,
        false,
        'home_box',
      ]);
      const { input } = WORKFLOW_CALL_EXAMPLES[call];
      expect(askerRefusal(call, { who: 'screen', jobs: ['screens'] }, input)?.code, call).toBe('not_allowed');
      expect(askerRefusal(call, { who: 'agent', role: 'owner', jobs: ['agents'] }, input)?.code, call).toBe(
        'not_allowed',
      );
    }
    expect(askerRefusal('workflows', person('member'))).toBeNull();
    for (const call of ['workflows.setup', 'workflows.grants', 'workflows.payments'] as const) {
      const { input } = WORKFLOW_CALL_EXAMPLES[call];
      expect(askerRefusal(call, person('owner'), input), call).toBeNull();
      expect(askerRefusal(call, person('admin'), input), call).toEqual({
        code: 'not_allowed',
        need: 'owner',
      });
    }
  });

  it('asks each control’s own role, a member only what a grant may open or to stop watering', () => {
    const need = (input: unknown) => askerRefusal('workflows.control', person('member'), input);
    expect(need(stopAll)).toBeNull();
    expect(need(runBeds)).toBeNull();
    expect(need(holdBeds)).toBeNull();
    expect(need(holdSupply)).toEqual({ code: 'not_allowed', need: 'admin' });
    expect(
      need({ action: 'water.release', revision: 41, request: 'release-0001', scope: { kind: 'system' } }),
    ).toEqual({
      code: 'not_allowed',
      need: 'admin',
    });
    const off = { action: 'water.switch_off', revision: 41, request: 'water-off-0001' };
    expect(askerRefusal('workflows.control', person('admin'), off)).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
    expect(askerRefusal('workflows.control', person('owner'), off)).toBeNull();
    expect(
      askerRefusal('workflows.control', person('admin'), {
        action: 'climate.switch_off',
        revision: 12,
        request: 'climate-off-0001',
      }),
    ).toBeNull();
    // Without an input that is a control, the strictest role.
    expect(workflowsControlNeed({ action: 'water.open_valve' })).toBe('owner');
    expect(askerRefusal('workflows.control', person('admin'))).toEqual({
      code: 'not_allowed',
      need: 'owner',
    });
  });

  it('keeps setup, grants, payments and controls local, and lets anyone stop watering by any route', () => {
    for (const call of ['workflows.setup', 'workflows.grants', 'workflows.payments'] as const) {
      expect(workflowRouteAllowed(call, 'home_network'), call).toBe(true);
      expect(workflowRouteAllowed(call, 'own_link'), call).toBe(true);
      expect(workflowRouteAllowed(call, 'whombat'), call).toBe(false);
    }
    expect(workflowRouteAllowed('workflows', 'whombat')).toBe(true);
    expect(workflowRouteAllowed('workflows.control', 'whombat', stopAll)).toBe(true);
    expect(workflowRouteAllowed('workflows.control', 'whombat', runBeds)).toBe(false);
    expect(workflowRouteAllowed('workflows.control', 'own_link', runBeds)).toBe(true);
    expect(workflowRouteAllowed('workflows.control', 'whombat', { ...stopAll, person: 'x' })).toBe(false);
  });

  it('offers what each person may do, by route and only while connected, and nothing to an older Home box', () => {
    const asker = (
      role: WorkflowAsker['role'],
      route: WorkflowAsker['route'] = 'home_network',
    ): WorkflowAsker => ({
      role,
      route,
      connected: true,
    });
    expect(workflowsView(32, 'water', asker('owner'))).toEqual({ view: 'older' });
    expect(workflowsView(Number.NaN, 'water', asker('owner'))).toEqual({ view: 'older' });
    expect(workflowsView(33, 'water', asker('owner'))).toEqual({
      view: 'shown',
      setup: true,
      grants: true,
      payments: false,
      controls: WORKFLOW_CONTROL_ACTIONS.filter((a) => a.startsWith('water.')),
      change: true,
    });
    expect(workflowsView(33, 'charging', asker('owner'))).toMatchObject({ payments: true });
    expect(workflowsView(33, 'charging', asker('owner', 'whombat'))).toMatchObject({
      setup: false,
      grants: false,
      payments: false,
      controls: [],
    });
    expect(workflowsView(33, 'water', asker('admin'))).toMatchObject({
      setup: false,
      controls: ['water.run', 'water.hold', 'water.release', 'water.stop_all', 'water.clear_fault'],
    });
    expect(workflowsView(33, 'water', asker('member', 'whombat'))).toMatchObject({
      controls: ['water.stop_all'],
    });
    expect(workflowsView(33, 'climate', asker('member'))).toMatchObject({ controls: [] });
    expect(workflowsView(33, 'climate', { ...asker('owner'), connected: false })).toMatchObject({
      change: false,
    });
  });
});

describe('Home API 2.33: no live effects, no payment, no free payloads', () => {
  it('reads every example and refuses every refused input', () => {
    for (const call of WORKFLOW_CALL_NAMES) {
      const { input, output } = WORKFLOW_CALL_EXAMPLES[call];
      expect(HOME_CALLS[call].input.safeParse(input).success, call).toBe(true);
      expect(HOME_CALLS[call].output.safeParse(output).success, call).toBe(true);
      expect(homeJsonBytes(input), call).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    }
    for (const { call, input, why } of WORKFLOWS_REFUSED) {
      expect(readCall('home_box', call, input, 33, 33), why).toMatchObject({
        ok: false,
        error: { code: 'invalid_input' },
      });
    }
  });

  it('says that equipment is real only when nothing is outstanding', () => {
    expect(ok(WorkflowLive, { effects: 'real', outstanding: ['physical_validation'] })).toBe(false);
    expect(ok(WorkflowLive, { effects: 'real', outstanding: [] })).toBe(true);
    // Released, while this home still rehearses.
    expect(ok(WorkflowLive, { effects: 'simulated', outstanding: [] })).toBe(true);
    expect(ok(WorkflowLive, { effects: 'live', outstanding: ['physical_validation'] })).toBe(false);
    expect(
      ok(WorkflowLive, { effects: 'simulated', outstanding: ['physical_validation', 'physical_validation'] }),
    ).toBe(false);
    expect(ok(Charger, { ...DRIVE_CHARGER, effects: 'live' })).toBe(false);
    expect(
      ok(WaterRunRow, {
        run: WORKFLOW_REFS.lawnRun,
        zone: 'lawn',
        phase: 'running',
        stopReason: null,
        simulated: false,
      }),
    ).toBe(true); // A run says whether it moved real valves.
    expect(ok(ChargerRow, { ...CHARGERS.chargers[0], simulated: false })).toBe(false);
    expect(
      ok(WorkflowRehearsalRow, {
        ...CLIMATE_PREVIEW.dryRun[0],
        at: '2026-12-17T07:29:30+01:00',
        // Something sent is never called a simulation.
        outcome: 'sent',
        refusal: null,
        simulated: true,
      }),
    ).toBe(false);
    const enabled = {
      status: 'enabled',
      kind: 'water',
      revision: 42,
      digest: WORKFLOW_REFS.waterDigest,
      enabled: true,
      again: false,
      live: { effects: 'simulated', outstanding: ['independent_safety_review'] },
    };
    expect(ok(WorkflowsSetupOutput, enabled)).toBe(true);
    expect(
      ok(WorkflowsSetupOutput, {
        ...enabled,
        live: { effects: 'real', outstanding: ['physical_validation'] },
      }),
    ).toBe(false);
    // A summary counts live effects among its gaps for as long as something is outstanding.
    const noLiveGap = {
      ...WATER_SUMMARY,
      gaps: WATER_SUMMARY.gaps.slice(0, 2),
      counts: { ...WATER_SUMMARY.counts, gaps: 2 },
    };
    expect(ok(WorkflowsSummary, noLiveGap)).toBe(false);
    expect(ok(WorkflowsSummary, { ...noLiveGap, counts: { ...WATER_SUMMARY.counts, gaps: 3 } })).toBe(true);
  });

  it('has no word to pay, only to mark a request settled outside Home or cancel it', () => {
    const list = WORKFLOW_CALL_EXAMPLES['workflows.payments'].output;
    expect(ok(WorkflowsPaymentsOutput, { ...list, connection: 'stripe' })).toBe(false);
    const [awaiting, withheld] = PAYMENT_REQUESTS;
    expect(ok(PaymentRequestRow, { ...awaiting, amountMinor: null })).toBe(false);
    expect(ok(PaymentRequestRow, { ...withheld, status: 'awaiting_review' })).toBe(false);
    expect(
      ok(PaymentRequestRow, {
        ...withheld,
        status: 'settled_outside_home',
        closed: '2026-12-17T08:00:00+01:00',
        closedBy: WORKFLOW_PEOPLE.iris,
      }),
    ).toBe(false);
    expect(
      ok(PaymentRequestRow, {
        ...withheld,
        status: 'cancelled',
        closed: '2026-12-17T08:00:00+01:00',
        closedBy: WORKFLOW_PEOPLE.iris,
      }),
    ).toBe(true);
    expect(ok(PaymentRequestRow, { ...awaiting, status: 'settled_outside_home' })).toBe(false);
    expect(
      ok(WorkflowsPaymentsOutput, {
        ...list,
        requests: [awaiting, { ...awaiting, request: WORKFLOW_REFS.driveWithheld }],
      }),
    ).toBe(false);

    const ledger = PAYMENT_REQUESTS.map((r) => ({ request: r.request, status: r.status }));
    const close = (request: string, decision: 'settled_outside_home' | 'cancelled', revision = 3) =>
      paymentCloseCheck({ revision, request, decision }, { revision: 3, ledger });
    expect(close(WORKFLOW_REFS.drivePaid, 'settled_outside_home')).toEqual({ do: 'close' });
    expect(close(WORKFLOW_REFS.driveWithheld, 'settled_outside_home')).toEqual({
      do: 'refuse',
      why: 'withheld',
    });
    expect(close(WORKFLOW_REFS.driveWithheld, 'cancelled')).toEqual({ do: 'close' });
    expect(close(WORKFLOW_REFS.drivePaid, 'cancelled', 2)).toEqual({ do: 'refuse', why: 'stale' });
    expect(close('pay-0000000000000000', 'cancelled')).toEqual({ do: 'refuse', why: 'unknown_request' });
    expect(
      paymentCloseCheck(
        { revision: 3, request: WORKFLOW_REFS.drivePaid, decision: 'cancelled' },
        { revision: 3, ledger: [{ request: WORKFLOW_REFS.drivePaid, status: 'cancelled' }] },
      ),
    ).toEqual({ do: 'refuse', why: 'already_closed' });
    expect(
      paymentCloseCheck(
        { revision: 3, request: WORKFLOW_REFS.drivePaid, decision: 'cancelled' },
        { revision: 3, ledger: null },
      ),
    ).toEqual({ do: 'refuse', why: 'ledger_unreadable' });
  });

  it('takes no unknown field, raw command, whole document or asker in any input', () => {
    expect(ok(WorkflowsControlInput, { ...runBeds, valueId: 'beds-valve.on' })).toBe(false);
    expect(ok(WorkflowsControlInput, { ...stopAll, revision: 41 })).toBe(false);
    expect(ok(WorkflowsControlInput, { ...runBeds, by: WORKFLOW_PEOPLE.iris })).toBe(false);
    expect(
      ok(WorkflowsSetupInput, {
        kind: 'water',
        action: 'put',
        draft: 2,
        put: { section: 'zone', item: BEDS_ZONE },
        raw: {},
      }),
    ).toBe(false);
    expect(
      ok(WorkflowsSetupInput, {
        kind: 'water',
        action: 'put',
        draft: 2,
        put: { section: 'zone', item: { ...BEDS_ZONE, extra: 1 } },
      }),
    ).toBe(false);
    expect(
      ok(WorkflowsSetupInput, {
        kind: 'water',
        action: 'put',
        draft: 2,
        put: { section: 'zone', item: BEDS_ZONE },
      }),
    ).toBe(true);
    // An item of one family never goes into another's draft.
    expect(
      ok(WorkflowsSetupInput, {
        kind: 'climate',
        action: 'put',
        draft: 2,
        put: { section: 'zone', item: BEDS_ZONE },
      }),
    ).toBe(false);
    expect(
      ok(WorkflowsSetupInput, {
        kind: 'water',
        action: 'save',
        confirm: WORKFLOW_REFS.confirm,
        request: 'save-0001',
        enabled: true,
      }),
    ).toBe(false);
  });
});

describe('Home API 2.33: setup items within the Home box’s bounds', () => {
  it('reads the example items and refuses what the box’s own checks refuse', () => {
    expect(ok(ClimateZone, LIVING_ZONE)).toBe(true);
    expect(ok(ClimateZone, { ...LIVING_ZONE, heating: null })).toBe(false);
    const warm = { ...LIVING_ZONE.heating, comfortC: 22.5, overheatC: 24 };
    expect(ok(ClimateZone, { ...LIVING_ZONE, heating: warm })).toBe(true);
    expect(ok(ClimateZone, { ...LIVING_ZONE, heating: { ...warm, comfortC: 23.5 } })).toBe(false);
    const cooling = {
      circuit: 'floor',
      valves: ['living-valve'],
      comfortC: 24,
      hysteresisC: 0.6,
      dewMarginC: 2,
    };
    expect(ok(ClimateZone, { ...LIVING_ZONE, cooling })).toBe(true);
    expect(ok(ClimateZone, { ...LIVING_ZONE, cooling: { ...cooling, comfortC: 21.5 } })).toBe(false);
    expect(ok(ClimateZone, { ...LIVING_ZONE, surface: null, cooling })).toBe(false);
    expect(ok(ClimateZone, { ...LIVING_ZONE, temperatures: ['a.b', 'a.b'] })).toBe(false);

    expect(ok(ClimateEquipment, LIVING_VALVE)).toBe(true);
    expect(ok(ClimateEquipment, { ...LIVING_VALVE, openMinPercent: 100, openPercent: 90 })).toBe(false);
    expect(ok(ClimateEquipment, { ...LIVING_VALVE, role: 'pump' })).toBe(false);

    const ventilation = {
      fan: 'mvhr',
      humidity: ['bath-sensor.humidity'],
      stages: [
        { levelPercent: 20, upPct: 50, downPct: 50 },
        { levelPercent: 50, upPct: 65, downPct: 58 },
        { levelPercent: 90, upPct: 80, downPct: 70 },
      ],
      baseStage: 0,
      stageDwellS: 300,
      outdoor: null,
      frostOutdoorC: -5,
      frostMaxStage: 1,
    };
    expect(ok(ClimateVentilation, ventilation)).toBe(true);
    expect(
      ok(ClimateVentilation, {
        ...ventilation,
        stages: [ventilation.stages[0], { ...ventilation.stages[1], levelPercent: 10 }],
      }),
    ).toBe(false);
    expect(ok(ClimateVentilation, { ...ventilation, frostMaxStage: 3 })).toBe(false);
    expect(ok(ClimateVentilation, { ...ventilation, baseStage: 2, frostMaxStage: 1 })).toBe(false);

    expect(ok(WaterZone, BEDS_ZONE)).toBe(true);
    expect(
      ok(WaterZone, { ...BEDS_ZONE, feedback: { ...BEDS_ZONE.feedback, valueId: 'beds-valve.on' } }),
    ).toBe(false);
    expect(ok(WaterZone, { ...BEDS_ZONE, maxRunS: WATER_SETUP_LIMITS.zoneRunS.max + 1 })).toBe(false);
    expect(
      ok(WaterSettings, {
        id: 'garden',
        name: 'Garden',
        timeZone: 'Europe/Amsterdam',
        feedbackTimeoutS: 60,
        stopConfirmS: 120,
        maxActiveZones: 1,
        queueTtlMinutes: 120,
      }),
    ).toBe(true);
    const leak = {
      id: 'shed-leak',
      name: 'Shed leak',
      valueId: 'shed-leak.on',
      when: { kind: 'on', on: true },
      maxAgeS: 600,
      scope: { zones: [], supplies: ['well'] },
      effect: 'stop',
    };
    expect(ok(WaterInterlock, leak)).toBe(true);
    expect(ok(WaterInterlock, { ...leak, scope: { zones: [], supplies: [] } })).toBe(false);
    expect(ok(WaterInterlock, { ...leak, effect: 'lift' })).toBe(false);

    expect(ok(Charger, DRIVE_CHARGER)).toBe(true);
    expect(ok(Charger, { ...DRIVE_CHARGER, words: { ...DRIVE_CHARGER.words, current: null } })).toBe(false);
    expect(ok(Charger, { ...DRIVE_CHARGER, limits: { ...DRIVE_CHARGER.limits, minCurrentA: 20 } })).toBe(
      false,
    );
    expect(
      ok(Charger, { ...DRIVE_CHARGER, meter: { powerValueId: 'drive-charger.power', maxAgeS: 30 } }),
    ).toBe(false);
    expect(ok(ChargingSupply, HOUSE_SUPPLY)).toBe(true);
    expect(ok(ChargingSupply, { ...HOUSE_SUPPLY, chargers: ['drive', 'drive'] })).toBe(false);
    expect(
      ok(WorkflowsSetupInput, {
        kind: 'water',
        action: 'put',
        draft: 1,
        put: { section: 'supply', item: WELL_SUPPLY },
      }),
    ).toBe(true);
  });

  it('pages a section of the largest items within the Home answer limit', () => {
    const long = (prefix: string, n: number) => `${prefix}${'a'.repeat(n - prefix.length)}`;
    const value = (i: number, v: string) => `${long(`d${i}`, 64)}.${long(v, 40)}`;
    const zone = (i: number) => ({
      section: 'zone',
      item: {
        id: long(`z${i}`, 24),
        temperatures: [value(i, 't1'), value(i, 't2'), value(i, 't3')],
        humidity: value(i, 'h'),
        surface: value(i, 's'),
        maxSpreadC: 6,
        heating: {
          circuit: long('heat', 24),
          valves: [1, 2, 3, 4].map((v) => long(`v${i}x${v}`, 24)),
          comfortC: 19.25,
          hysteresisC: 0.5,
          frostC: 5,
          overheatC: 26,
        },
        cooling: {
          circuit: long('cool', 24),
          valves: [1, 2, 3, 4].map((v) => long(`c${i}x${v}`, 24)),
          comfortC: 26.75,
          hysteresisC: 0.5,
          dewMarginC: 2.5,
        },
      },
    });
    const page = {
      status: 'items',
      kind: 'climate',
      draft: 1_000_000_000,
      items: Array.from({ length: WORKFLOW_ITEMS_PAGE_MAX }, (_, i) => zone(i)),
      next: long('n', 64),
    };
    expect(ok(WorkflowsSetupOutput, page)).toBe(true);
    expect(ok(WorkflowsSetupOutput, { ...page, items: [...page.items, zone(99)] })).toBe(false);
    expect(ok(WorkflowsSetupOutput, { ...page, items: [page.items[0], page.items[0]] })).toBe(false);

    const input = (i: number) => ({
      valueId: value(i, 'x'),
      feed: null,
      role: 'temperature',
      usedBy: Array.from({ length: 8 }, (_, j) => ({ item: 'zone', id: long(`z${i}y${j}`, 24) })),
      freshness: 'fresh',
      at: '2026-12-17T07:29:00.000+01:00',
      reading: { kind: 'number', value: -123.456789, unit: '°C' },
    });
    const inputs = {
      part: 'inputs',
      kind: 'climate',
      revision: 1_000_000_000,
      checked: '2026-12-17T07:30:00.000+01:00',
      inputs: Array.from({ length: WORKFLOW_STATUS_PAGE_MAX }, (_, i) => input(i)),
      next: long('n', 64),
    };
    expect(ok(WorkflowsOutput, inputs)).toBe(true);
  });

  it('gives a save token only for a preview with nothing blocking', () => {
    expect(ok(WorkflowsSetupOutput, CLIMATE_PREVIEW)).toBe(true);
    expect(ok(WorkflowsSetupOutput, CLIMATE_PREVIEW_BLOCKED)).toBe(true);
    expect(
      ok(WorkflowsSetupOutput, {
        ...CLIMATE_PREVIEW_BLOCKED,
        confirm: WORKFLOW_REFS.confirm,
        expires: CLIMATE_PREVIEW.expires,
      }),
    ).toBe(false);
    expect(ok(WorkflowsSetupOutput, { ...CLIMATE_PREVIEW, issuesMore: 1 })).toBe(false);
    expect(ok(WorkflowsSetupOutput, { ...CLIMATE_PREVIEW, expires: null })).toBe(false);
    expect(
      ok(WorkflowsSetupOutput, {
        ...CLIMATE_PREVIEW,
        issues: [{ path: 'zones[0]', code: 'raw text', blocking: false }],
      }),
    ).toBe(false);
    // A save is always switched off.
    const saved = {
      status: 'saved',
      kind: 'climate',
      revision: 13,
      digest: WORKFLOW_REFS.climateDigest,
      enabled: false,
      again: false,
      undo: WORKFLOW_REFS.undo,
      undoUntil: '2026-12-17T08:00:00+01:00',
    };
    expect(ok(WorkflowsSetupOutput, saved)).toBe(true);
    expect(ok(WorkflowsSetupOutput, { ...saved, enabled: true })).toBe(false);
  });
});

describe('Home API 2.33: save, switch on and undo, once and by the owner who saw it', () => {
  const bound = workflowSaveBound('climate', 6, WORKFLOW_REFS.climateDigest);
  const box = {
    now: at('2026-12-17T07:31:00+01:00'),
    person: WORKFLOW_PEOPLE.iris,
    revision: 12,
    earlier: null,
    pending: {
      confirm: WORKFLOW_REFS.confirm,
      person: WORKFLOW_PEOPLE.iris,
      revision: 12,
      expires: at(CLIMATE_PREVIEW.expires),
      bound,
    },
    bound,
  };
  const save = { confirm: WORKFLOW_REFS.confirm, request: 'save-climate-0001' };

  it('saves what the preview checked, and nothing after a put or for another family', () => {
    expect(workflowSaveCheck(save, box)).toEqual({ do: 'save' });
    expect(
      workflowSaveCheck(save, {
        ...box,
        bound: workflowSaveBound('climate', 7, WORKFLOW_REFS.climateDigest),
      }),
    ).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(
      workflowSaveCheck(save, { ...box, bound: workflowSaveBound('water', 6, WORKFLOW_REFS.climateDigest) }),
    ).toEqual({
      do: 'refuse',
      why: 'stale',
    });
    expect(workflowSaveCheck(save, { ...box, bound: null })).toEqual({ do: 'refuse', why: 'stale' });
    expect(workflowSaveCheck(save, { ...box, person: WORKFLOW_PEOPLE.teun })).toMatchObject({ do: 'refuse' });
    expect(workflowSaveCheck(save, { ...box, now: at('2026-12-17T07:36:00+01:00') })).toMatchObject({
      do: 'refuse',
    });
    expect(workflowSaveCheck(save, { ...box, revision: 13 })).toMatchObject({ do: 'refuse' });
  });

  it('switches on only the digest reviewed, and only while the box’s checks pass', () => {
    const saved = {
      revision: 13,
      saved: { digest: WORKFLOW_REFS.climateDigest, enabled: false },
      blockingIssues: 0,
    };
    const enable = { revision: 13, digest: WORKFLOW_REFS.climateDigest };
    expect(workflowEnableCheck(enable, saved)).toEqual({ do: 'enable' });
    expect(workflowEnableCheck({ ...enable, revision: 12 }, saved)).toEqual({ do: 'refuse', why: 'stale' });
    expect(workflowEnableCheck(enable, { ...saved, saved: null })).toEqual({
      do: 'refuse',
      why: 'not_saved',
    });
    expect(workflowEnableCheck({ ...enable, digest: WORKFLOW_REFS.chargingDigest }, saved)).toEqual({
      do: 'refuse',
      why: 'review_changed',
    });
    expect(workflowEnableCheck(enable, { ...saved, blockingIssues: 1 })).toEqual({
      do: 'refuse',
      why: 'invalid',
    });
    expect(workflowEnableCheck(enable, { ...saved, saved: { ...saved.saved, enabled: true } })).toEqual({
      do: 'again',
    });
  });

  it('undoes a save only for its owner, in time, while nothing changed and it is still off', () => {
    const ticket = {
      undo: WORKFLOW_REFS.undo,
      person: WORKFLOW_PEOPLE.iris,
      revision: 13,
      until: at('2026-12-17T08:01:00+01:00'),
    };
    const undoBox = {
      now: at('2026-12-17T07:40:00+01:00'),
      revision: 13,
      person: WORKFLOW_PEOPLE.iris,
      ticket,
      enabled: false,
    };
    const undo = { revision: 13, undo: WORKFLOW_REFS.undo };
    expect(workflowUndoCheck(undo, undoBox)).toEqual({ do: 'undo' });
    expect(workflowUndoCheck(undo, { ...undoBox, person: WORKFLOW_PEOPLE.teun })).toEqual({
      do: 'refuse',
      why: 'unknown_undo',
    });
    expect(workflowUndoCheck(undo, { ...undoBox, now: ticket.until })).toEqual({
      do: 'refuse',
      why: 'unknown_undo',
    });
    expect(workflowUndoCheck(undo, { ...undoBox, now: Number.NaN })).toEqual({
      do: 'refuse',
      why: 'unknown_undo',
    });
    expect(workflowUndoCheck(undo, { ...undoBox, ticket: null })).toEqual({
      do: 'refuse',
      why: 'unknown_undo',
    });
    expect(workflowUndoCheck(undo, { ...undoBox, revision: 14 })).toEqual({
      do: 'refuse',
      why: 'changed_since',
    });
    expect(workflowUndoCheck({ ...undo, revision: 12 }, undoBox)).toEqual({ do: 'refuse', why: 'stale' });
    expect(workflowUndoCheck(undo, { ...undoBox, enabled: true })).toEqual({
      do: 'refuse',
      why: 'switched_on',
    });
  });

  it('sends a held preview’s save only to its box, for the draft and digest seen, while it holds', () => {
    const held = {
      box: 'elm-court',
      kind: 'climate' as const,
      draft: 6,
      digest: WORKFLOW_REFS.climateDigest,
      confirm: WORKFLOW_REFS.confirm,
      expires: CLIMATE_PREVIEW.expires,
    };
    const to = { box: 'elm-court', kind: 'climate' as const, draft: 6, digest: WORKFLOW_REFS.climateDigest };
    const now = at('2026-12-17T07:31:00+01:00');
    expect(workflowSaveInput(held, to, now, 'save-climate-0001')).toEqual({
      kind: 'climate',
      action: 'save',
      confirm: WORKFLOW_REFS.confirm,
      request: 'save-climate-0001',
    });
    expect(WorkflowsSetupInput.safeParse(workflowSaveInput(held, to, now, 'save-climate-0001')).success).toBe(
      true,
    );
    expect(workflowSaveInput(held, { ...to, draft: 7 }, now, 'save-climate-0001')).toBeNull();
    expect(workflowSaveInput(held, { ...to, box: 'other' }, now, 'save-climate-0001')).toBeNull();
    expect(workflowSaveInput(held, { ...to, kind: 'water' }, now, 'save-climate-0001')).toBeNull();
    expect(
      workflowSaveInput({ ...held, confirm: null, expires: null }, to, now, 'save-climate-0001'),
    ).toBeNull();
    expect(workflowSaveInput(held, to, at(CLIMATE_PREVIEW.expires), 'save-climate-0001')).toBeNull();
    expect(workflowSaveInput(held, to, now, 'bad')).toBeNull();
  });
});

describe('Home API 2.33: controls exactly once, and members only by a narrow grant', () => {
  const [lot, ruben] = WORKFLOW_GRANTS as unknown as readonly WorkflowGrantRow[];
  const now = at('2026-12-20T12:00:00+01:00');

  it('opens a member’s control only for the item, operation and time granted, while they stay a member', () => {
    const want = (input: unknown) => workflowGrantNeeded(control(input));
    const runWant = want(runBeds);
    expect(runWant).toEqual({ kind: 'water', item: 'beds', ops: ['run'] });
    if (!lot || !ruben || !runWant) throw new Error('examples');
    expect(workflowGrantOpens(lot, runWant, now)).toBe(true);
    expect(workflowGrantOpens(lot, { ...runWant, item: 'lawn' }, now)).toBe(false);
    expect(workflowGrantOpens(lot, { ...runWant, kind: 'charging' }, now)).toBe(false);
    expect(workflowGrantOpens(lot, runWant, at(lot.until))).toBe(false);
    expect(workflowGrantOpens(lot, runWant, at(lot.from) - 1)).toBe(false);
    expect(workflowGrantOpens(lot, runWant, Number.NaN)).toBe(false);
    expect(workflowGrantOpens({ ...lot, roleNow: 'admin' }, runWant, now)).toBe(false);
    expect(workflowGrantOpens({ ...lot, ops: ['hold'] }, runWant, now)).toBe(false);
    expect(want(holdSupply)).toBeNull();
    expect(want(stopAll)).toBeNull();

    // Ruben became an admin: his grant opens nothing, and his role does what it allows by itself.
    const pause = {
      action: 'charging.override',
      revision: 9,
      request: 'pause-drive-0001',
      charger: 'drive',
      override: { kind: 'pause', minutes: 60 },
    };
    const pauseWant = want(pause);
    if (!pauseWant) throw new Error('a grant opens a pause');
    expect(workflowGrantOpens(ruben, pauseWant, now)).toBe(false);
    expect(workflowGrantOpens({ ...ruben, roleNow: 'member' }, pauseWant, now)).toBe(true);
    // Ending a pause takes either operation; charging now takes its own.
    const end = want({ ...pause, override: null });
    if (!end) throw new Error('a grant ends a pause');
    expect(workflowGrantOpens({ ...ruben, roleNow: 'member' }, end, now)).toBe(true);
    const chargeNow = want({ ...pause, override: { kind: 'charge_now', minutes: 60 } });
    if (!chargeNow) throw new Error('a grant opens charge_now');
    expect(workflowGrantOpens({ ...ruben, roleNow: 'member' }, chargeNow, now)).toBe(false);
  });

  it('grants only members, for operations and items of one family, for at most 90 days', () => {
    const [lotRow] = WORKFLOW_GRANTS;
    const granted = WORKFLOW_CALL_EXAMPLES['workflows.grants'].output;
    expect(ok(WorkflowsGrantsOutput, granted)).toBe(true);
    expect(
      ok(WorkflowsGrantsOutput, { ...granted, grant: { ...lotRow, role: 'admin', roleNow: 'admin' } }),
    ).toBe(false);
    expect(ok(WorkflowsGrantsOutput, { ...granted, grant: { ...lotRow, roleNow: 'admin' } })).toBe(false);
    expect(ok(WorkflowsGrantsOutput, { ...granted, grant: { ...lotRow, ops: ['override'] } })).toBe(false);
    expect(
      ok(WorkflowsGrantsOutput, { ...granted, grant: { ...lotRow, until: '2027-03-17T07:30:01+01:00' } }),
    ).toBe(false);
    expect(
      ok(WorkflowsGrantsOutput, {
        ...granted,
        grant: { ...lotRow, kind: 'charging', item: 'beds', ops: ['pause'] },
      }),
    ).toBe(true);
    expect(
      ok(WorkflowsGrantsOutput, {
        ...granted,
        grant: { ...lotRow, kind: 'charging', item: 'beds_1', ops: ['pause'] },
      }),
    ).toBe(false);
    const list = { status: 'grants', revision: 8, grants: WORKFLOW_GRANTS, next: null };
    expect(ok(WorkflowsGrantsOutput, list)).toBe(true);
    expect(
      ok(WorkflowsGrantsOutput, {
        ...list,
        grants: [lotRow, { ...lotRow, grant: WORKFLOW_REFS.rubenDrive }],
      }),
    ).toBe(false);
  });

  it('answers the same request from the same person again, and refuses an id reused for anything else', () => {
    const bound = workflowControlBound(control(runBeds));
    expect(
      workflowControlBound(
        control({ seconds: 600, zone: 'beds', request: 'other-0001', revision: 41, action: 'water.run' }),
      ),
    ).toBe(bound);
    expect(workflowControlBound(control({ ...holdBeds, scope: { id: 'beds', kind: 'zone' } }))).toBe(
      workflowControlBound(control(holdBeds)),
    );
    expect(workflowControlBound(control({ ...runBeds, seconds: 601 }))).not.toBe(bound);
    const lotAsks = { person: WORKFLOW_PEOPLE.lot };
    expect(workflowRequestCheck({ request: runBeds.request, bound }, { ...lotAsks, earlier: null })).toEqual({
      do: 'go',
    });
    expect(
      workflowRequestCheck(
        { request: runBeds.request, bound },
        { ...lotAsks, earlier: { person: WORKFLOW_PEOPLE.lot, bound } },
      ),
    ).toEqual({ do: 'again' });
    expect(
      workflowRequestCheck(
        { request: runBeds.request, bound },
        { ...lotAsks, earlier: { person: WORKFLOW_PEOPLE.teun, bound } },
      ),
    ).toEqual({ do: 'refuse', why: 'request_reused' });
    expect(
      workflowRequestCheck(
        { request: runBeds.request, bound: workflowControlBound(control({ ...runBeds, seconds: 900 })) },
        { ...lotAsks, earlier: { person: WORKFLOW_PEOPLE.lot, bound } },
      ),
    ).toEqual({ do: 'refuse', why: 'request_reused' });
  });

  it('bounds every control as the workflows do', () => {
    expect(ok(WorkflowsControlInput, { ...runBeds, seconds: WATER_SETUP_LIMITS.zoneRunS.max })).toBe(true);
    expect(ok(WorkflowsControlInput, { ...runBeds, seconds: WATER_SETUP_LIMITS.zoneRunS.max + 1 })).toBe(
      false,
    );
    expect(ok(WorkflowsControlInput, { ...holdBeds, minutes: 7 * 24 * 60 })).toBe(true);
    expect(ok(WorkflowsControlInput, { ...holdBeds, minutes: 7 * 24 * 60 + 1 })).toBe(false);
    expect(ok(WorkflowsControlInput, { ...holdBeds, minutes: 0 })).toBe(false);
    const pause = { action: 'charging.override', revision: 9, request: 'pause-drive-0001', charger: 'drive' };
    expect(ok(WorkflowsControlInput, { ...pause, override: { kind: 'pause', minutes: 1440 } })).toBe(true);
    expect(ok(WorkflowsControlInput, { ...pause, override: { kind: 'pause', minutes: 1441 } })).toBe(false);
    expect(ok(WorkflowsControlInput, { ...pause, override: { kind: 'max_current', minutes: 60 } })).toBe(
      false,
    );
    expect(
      ok(WorkflowsControlInput, {
        action: 'water.clear_fault',
        revision: 41,
        request: 'clear-0001',
        fault: 'feedback_lost.zone:lawn',
      }),
    ).toBe(true);
    expect(
      ok(WorkflowsControlInput, {
        action: 'water.clear_fault',
        revision: 41,
        request: 'clear-0001',
        fault: 'all',
      }),
    ).toBe(false);
    expect(ok(WorkflowsControlInput, { ...runBeds, revision: 0 })).toBe(false);
    expect(ok(WorkflowsControlInput, { ...runBeds, request: 'short' })).toBe(false);
  });

  it('turns what the runtimes answer into fixed refusals, and anything else into stale', () => {
    expect(workflowControlRefusal('owners_or_admins_only')).toBe('no_grant');
    expect(workflowControlRefusal('unknown_zone')).toBe('unknown_item');
    expect(workflowControlRefusal('not_yielded')).toBe('not_yielded');
    expect(workflowControlRefusal('toString')).toBe('stale');
    expect(workflowControlRefusal('Live effects are blocked: physical_validation')).toBe('stale');
    expect(workflowIssueCode('conflicting_writer')).toBe('other_writer');
    expect(workflowIssueCode('feedback_not_independent')).toBe('feedback_not_independent');
    expect(workflowIssueCode('constructor')).toBe('invalid');
    expect(workflowIssueCode('Sensor at 192.0.2.4 failed')).toBe('invalid');
  });
});

describe('Home API 2.33: status, gaps and inputs', () => {
  it('gives each gap its fixed repair, by the people who can make it', () => {
    for (const gap of WORKFLOW_GAPS)
      expect(ok(WorkflowGap, workflowGap(gap, null, 'zones[0]')), gap).toBe(true);
    expect(ok(WorkflowGap, { ...workflowGap('input_not_granted'), by: 'owner' })).toBe(false);
    expect(ok(WorkflowGap, { ...workflowGap('live_blocked'), repair: 'switch_on' })).toBe(false);
    expect(ok(WorkflowGap, workflowGap('box_check'))).toBe(false);
    expect(WORKFLOW_GAP_REPAIR.live_blocked).toEqual({ repair: 'code_release', by: 'nobody' });
    expect(workflowRepairMine(workflowGap('switched_off'), 'owner')).toBe(true);
    expect(workflowRepairMine(workflowGap('switched_off'), 'admin')).toBe(false);
    expect(workflowRepairMine(workflowGap('fault_latched'), 'admin')).toBe(true);
    expect(workflowRepairMine(workflowGap('fault_latched'), 'member')).toBe(false);
    expect(workflowRepairMine(workflowGap('input_not_granted'), 'owner')).toBe(false);
    expect(workflowRepairMine(workflowGap('live_blocked'), 'owner')).toBe(false);
  });

  it('lists stale and ungranted inputs as such, never with a reading, and never presence', () => {
    const [weather, outdoor] = WATER_INPUTS.inputs;
    expect(ok(WorkflowInputRow, { ...weather, reading: { kind: 'number', value: 3, unit: '°C' } })).toBe(
      false,
    );
    expect(ok(WorkflowInputRow, { ...outdoor, freshness: 'stale' })).toBe(false);
    expect(ok(WorkflowInputRow, { ...outdoor, freshness: 'stale', reading: null })).toBe(true);
    expect(ok(WorkflowInputRow, { ...outdoor, reading: { kind: 'presence', present: true } })).toBe(false);
    expect(ok(WorkflowInputRow, { ...outdoor, feed: 'weather' })).toBe(false);
    expect(ok(WorkflowInputRow, { ...weather, role: 'temperature' })).toBe(false);
    const feed = WATER_SUMMARY.feeds[0];
    expect(ok(WorkflowFeedGrant, { ...feed, granted: false })).toBe(false);
    expect(ok(WorkflowFeedGrant, { ...feed, granted: false, sources: 0 })).toBe(false);
    expect(
      ok(WorkflowFeedGrant, { ...feed, granted: false, sources: 0, freshness: 'not_granted', at: null }),
    ).toBe(true);
    // Water reads weather; a tariff is charging's.
    expect(ok(WorkflowsSummary, { ...WATER_SUMMARY, feeds: [{ ...feed, feed: 'tariff' }] })).toBe(false);
    expect(ok(WorkflowsSummary, { ...WATER_SUMMARY, setup: 'none' })).toBe(false);
  });

  it('answers only parts of the family asked, holds with their time and faults of their own scope', () => {
    expect(ok(WorkflowsOutput, CLIMATE_ZONES)).toBe(true);
    expect(ok(WorkflowsOutput, { ...CLIMATE_ZONES, kind: 'water' })).toBe(false);
    expect(ok(WorkflowsOutput, { ...CHARGERS, kind: 'climate' })).toBe(false);
    expect(
      workflowsAnswerFits({ kind: 'climate', part: 'zones' }, WorkflowsOutput.parse(CLIMATE_ZONES)),
    ).toBe(true);
    expect(
      workflowsAnswerFits({ kind: 'climate', part: 'summary' }, WorkflowsOutput.parse(CLIMATE_ZONES)),
    ).toBe(false);
    const hold = {
      item: { item: 'zone', id: 'beds' },
      hold: 'owner_hold',
      until: '2026-12-17T09:00:00+01:00',
      by: WORKFLOW_PEOPLE.teun,
    };
    expect(ok(WorkflowHoldRow, hold)).toBe(true);
    expect(ok(WorkflowHoldRow, { ...hold, until: null })).toBe(false);
    expect(ok(WorkflowHoldRow, { ...hold, hold: 'hand' })).toBe(false);
    const fault = {
      fault: 'feedback_lost.zone:lawn',
      kind: 'feedback_lost',
      scope: { kind: 'zone', id: 'lawn' },
      latched: true,
      opened: '2026-12-17T06:00:00+01:00',
    };
    expect(ok(WaterFaultRow, fault)).toBe(true);
    expect(ok(WaterFaultRow, { ...fault, scope: { kind: 'zone', id: 'beds' } })).toBe(false);
    expect(ok(WaterFaultRow, { ...fault, fault: 'feedback_lost.system', scope: { kind: 'system' } })).toBe(
      true,
    );
    expect(ok(WaterFaultRow, { ...fault, kind: 'excess_flow' })).toBe(false);
  });

  it('lists every configured item a grant can open, with only the asker’s own grant while it opens', () => {
    // An idle zone with its saved name, a zone this member may run until the grant ends, and one nobody runs now.
    const lotsBeds = { ops: ['run', 'hold'], from: WORKFLOW_GRANTS[0].from, until: WORKFLOW_GRANTS[0].until };
    const water = {
      ...WATER_SUMMARY,
      controlItems: [
        { id: 'beds', name: 'Beds by the shed', mine: lotsBeds },
        { id: 'lawn', name: 'Lawn', mine: null },
        { id: 'herbs', name: 'Herbs', mine: null },
      ],
    };
    expect(ok(WorkflowsSummary, water)).toBe(true);
    // Absent: a Home box that doesn't list them, which an app reads as nothing granted.
    expect(ok(WorkflowsSummary, WATER_SUMMARY)).toBe(true);
    expect(ok(WorkflowsSummary, { ...WATER_SUMMARY, controlItems: [] })).toBe(true);
    const items = (controlItems: unknown[]) => ({ ...water, controlItems });
    const beds = water.controlItems[0];
    // Each item once, of the family's own form, within what a setup may have.
    expect(ok(WorkflowsSummary, items([beds, { ...beds, mine: null }]))).toBe(false);
    expect(ok(WorkflowsSummary, items([{ ...beds, id: 'living_valve' }]))).toBe(false);
    const zones = (n: number) =>
      Array.from({ length: n }, (_, i) => ({ id: `zone-${i}`, name: `Zone ${i}`, mine: null }));
    expect(WORKFLOW_CONTROL_ITEMS_MAX).toEqual({ climate: 48, water: 24, charging: 8 });
    expect(ok(WorkflowsSummary, items(zones(24)))).toBe(true);
    expect(ok(WorkflowsSummary, items(zones(25)))).toBe(false);
    // Expired, not yet started or longer than a grant may be: never listed as the asker's.
    expect(
      ok(WorkflowsSummary, items([{ ...beds, mine: { ...lotsBeds, from: AT_FROM, until: water.checked } }])),
    ).toBe(false);
    expect(
      ok(WorkflowsSummary, items([{ ...beds, mine: { ...lotsBeds, from: '2026-12-17T07:31:00+01:00' } }])),
    ).toBe(false);
    expect(
      ok(WorkflowsSummary, items([{ ...beds, mine: { ...lotsBeds, until: '2027-03-17T07:31:00+01:00' } }])),
    ).toBe(false);
    // Operations of the family only, each once.
    expect(ok(WorkflowsSummary, items([{ ...beds, mine: { ...lotsBeds, ops: ['pause'] } }]))).toBe(false);
    expect(ok(WorkflowsSummary, items([{ ...beds, mine: { ...lotsBeds, ops: ['run', 'run'] } }]))).toBe(
      false,
    );
    expect(ok(WorkflowsSummary, items([{ ...beds, mine: { ...lotsBeds, ops: [] } }]))).toBe(false);
    // No grant id, nobody else's grant, nothing about who gave it, and nothing more about the item.
    for (const extra of [
      { grant: WORKFLOW_GRANTS[0].grant },
      { person: WORKFLOW_PEOPLE.lot },
      { name: 'Lot' },
      { role: 'member' },
      { by: WORKFLOW_PEOPLE.teun },
    ])
      expect(
        ok(WorkflowsSummary, items([{ ...beds, mine: { ...lotsBeds, ...extra } }])),
        Object.keys(extra)[0],
      ).toBe(false);
    expect(ok(WorkflowControlItem, { ...beds, grants: [] })).toBe(false);
    expect(ok(WorkflowControlItem, { ...beds, people: [WORKFLOW_PEOPLE.lot] })).toBe(false);
    expect(ok(WorkflowControlItem, { ...beds, supplyId: 'well' })).toBe(false);
    // Nothing set up, or a setup the box can't read: no items.
    expect(ok(WorkflowsSummary, { ...items([beds]), setup: 'unreadable' })).toBe(false);
    expect(ok(WorkflowsSummary, { ...items([]), setup: 'unreadable' })).toBe(true);

    // Only water's zones have names; climate's equipment allows an underscore; charging's chargers are at most 8.
    const climate = {
      ...WATER_SUMMARY,
      kind: 'climate',
      feeds: [],
      controlItems: [
        { id: 'living_valve', name: null, mine: { ops: ['override'], from: AT_FROM, until: AT_UNTIL } },
        { id: 'extract', name: null, mine: null },
      ],
    };
    expect(ok(WorkflowsSummary, climate)).toBe(true);
    expect(
      ok(WorkflowsSummary, { ...climate, controlItems: [{ id: 'extract', name: 'Extract', mine: null }] }),
    ).toBe(false);
    expect(
      ok(WorkflowsSummary, {
        ...climate,
        controlItems: [{ id: 'extract', name: null, mine: { ops: ['run'], from: AT_FROM, until: AT_UNTIL } }],
      }),
    ).toBe(false);
    const charging = {
      ...climate,
      kind: 'charging',
      controlItems: [
        { id: 'drive', name: null, mine: { ops: ['charge_now'], from: AT_FROM, until: AT_UNTIL } },
      ],
    };
    expect(ok(WorkflowsSummary, charging)).toBe(true);
    expect(
      ok(WorkflowsSummary, {
        ...charging,
        controlItems: [{ id: 'drive', name: null, mine: { ops: ['hold'], from: AT_FROM, until: AT_UNTIL } }],
      }),
    ).toBe(false);
    expect(
      ok(WorkflowsSummary, {
        ...charging,
        controlItems: Array.from({ length: 9 }, (_, i) => ({ id: `charger-${i}`, name: null, mine: null })),
      }),
    ).toBe(false);
    expect(
      ok(WorkflowsSummary, {
        ...climate,
        controlItems: Array.from({ length: 48 }, (_, i) => ({ id: `valve_${i}`, name: null, mine: null })),
      }),
    ).toBe(true);
  });
});
