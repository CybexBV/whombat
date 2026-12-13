/**
 * A made-up handover rehearsal for Linden Lane (docs/design-handoff/home-handover/NOTES.md): the twelve paths of
 * Home's offline rehearsal folded into three groups and five devices, one compared week from 6 July 2026 at 10:00 UTC,
 * and the stories the design walks through. Every value is an invented test input, and every report is a dry run: no
 * device, session or other system is reached, and no step can start a real transfer.
 *
 * It answers as Home's rehearsal journal does (whombat-home `services/core/src/handover.ts`): only the owner reads the
 * report; a step made from an older revision or other equipment is refused (`stale`), an action the report doesn't
 * offer is refused (`out of order`), a pause or an unresolved recheck leaves both routines off, and a return is
 * confirmed only by the separate check of its result. The room's line is read on its own (`room`) and never reads the
 * report.
 */
import {
  HANDOVER_STEP_OF,
  type HandoverAction,
  type HandoverGroup,
  type HandoverGroupKey,
  type HandoverRead,
  type HandoverReason,
  type HandoverReport,
  type HandoverRoomNotice,
  type HandoverStep,
  type HandoverStepInput,
  type HandoverStepResult,
  type HomeHandoverRehearsal,
  handoverOffered,
  handoverUnderWay,
} from './handover';

/** The stories the made-up rehearsal can tell. */
export const FAKE_HANDOVER_SCENARIOS = [
  // The proposal: lights rehearsed, the rest with their original routines.
  'ready',
  // Home runs all three groups in the simulation; they go back in reverse order.
  'active',
  // Paused by a restart before the switch was confirmed, or during handback.
  'interrupted',
  'returning',
  // Home is on record for the lights, unconfirmed.
  'recorded',
  // Paused for a reason a recheck doesn't clear.
  'outside',
  'changed',
  'uncertain',
  'permission',
  'hold',
  'restore',
  'protection',
  // The proposal is blocked before anything starts.
  'gap',
  'unsafe',
  'proof',
  // Paused by a restart, then: the equipment changes just before the handback, access ends at the handback, or the
  // handback's result has no reply.
  'stale',
  'revoking',
  'lost',
  // The read itself: never answers, fails once, proposes nothing at first, or answers something that isn't a report.
  'loading',
  'error',
  'offline',
  'empty',
  'invalid',
] as const;
export type FakeHandoverScenario = (typeof FAKE_HANDOVER_SCENARIOS)[number];

export function isFakeHandoverScenario(value: unknown): value is FakeHandoverScenario {
  return typeof value === 'string' && (FAKE_HANDOVER_SCENARIOS as readonly string[]).includes(value);
}

/** The room whose light the rehearsal's lights group switches: the made-up home's living room. */
export const FAKE_HANDOVER_ROOM = 'living-room';

/** The reasons a recheck finds again until the situation outside changes. */
const UNRESOLVED: Partial<Record<FakeHandoverScenario, HandoverReason>> = {
  outside: 'unknown or competing writer',
  changed: 'inventory changed',
  uncertain: 'uncertain delivery',
  permission: 'authority or time uncertain',
  hold: 'cannot keep manual choice',
  restore: 'pause or restore',
  protection: 'check controls and protections',
};

const RESTARTED: ReadonlySet<FakeHandoverScenario> = new Set(['interrupted', 'stale', 'revoking', 'lost']);

function baseGroups(): HandoverGroup[] {
  const common = {
    comparison: 'complete',
    returnChecked: true,
    phase: 'original',
    returning: false,
    recorded: 'original',
    reason: null,
    ready: false,
    returned: false,
  } as const;
  return [
    {
      ...common,
      key: 'lights',
      original: ['Home Assistant'],
      devices: [
        {
          target: 'ht_g4nxa73wsyfkcazv',
          name: 'Reading lamp',
          glyph: 'lamp',
          original: 'Home Assistant · Motion',
          candidate: 'lights',
        },
      ],
      path: { kind: 'chain', trigger: 'Motion', script: 'Evening', scene: 'Reading', timerOff: true },
      differences: [
        {
          target: 'ht_g4nxa73wsyfkcazv',
          hours: [27, 142],
          previous: { kind: 'switch', on: true },
          home: { kind: 'switch', on: false },
          expected: { kind: 'switch', on: false },
          why: 'restartHold',
          safe: true,
        },
      ],
    },
    {
      ...common,
      key: 'blinds',
      original: ['Sun controller'],
      devices: [
        {
          target: 'ht_windowblindaaaaa',
          name: 'Window blind',
          glyph: 'blinds',
          original: 'Sun controller',
          candidate: 'shade',
        },
      ],
      path: { kind: 'schedule' },
      differences: [
        {
          target: 'ht_windowblindaaaaa',
          hours: [27, 142],
          previous: { kind: 'percent', value: 0 },
          home: { kind: 'percent', value: 80 },
          expected: { kind: 'percent', value: 80 },
          why: 'restartPosition',
          safe: true,
        },
      ],
    },
    {
      ...common,
      key: 'energy-climate',
      original: ['Garage timer', 'Comfort'],
      devices: [
        {
          target: 'ht_carchargeraaaaaa',
          name: 'Car charger',
          glyph: 'car',
          original: 'Garage timer',
          candidate: 'energy',
        },
        {
          target: 'ht_ventilationaaaaa',
          name: 'Ventilation',
          glyph: 'thermometer',
          original: 'Home Assistant · Comfort',
          candidate: 'energy',
        },
        {
          target: 'ht_floorvalveaaaaaa',
          name: 'Floor valve',
          glyph: 'settings',
          original: 'Home Assistant · Comfort',
          candidate: 'floorHeating',
        },
      ],
      path: { kind: 'linked' },
      differences: [
        {
          target: 'ht_carchargeraaaaaa',
          hours: [1],
          previous: { kind: 'switch', on: true },
          home: { kind: 'switch', on: false },
          expected: { kind: 'switch', on: false },
          why: 'stalePhase',
          safe: true,
        },
        {
          target: 'ht_ventilationaaaaa',
          hours: [62, 110],
          previous: { kind: 'celsius', value: 20 },
          home: { kind: 'celsius', value: 23 },
          expected: { kind: 'celsius', value: 23 },
          why: 'staleHumidity',
          safe: true,
        },
        {
          target: 'ht_floorvalveaaaaaa',
          hours: [62, 110],
          previous: { kind: 'percent', value: 100 },
          home: { kind: 'percent', value: 0 },
          expected: { kind: 'percent', value: 0 },
          why: 'staleHumidityValve',
          safe: true,
        },
      ],
    },
  ];
}

/** The report a story starts from. */
export function fakeHandoverReport(scenario: FakeHandoverScenario): HandoverReport {
  const groups = baseGroups();
  const [lights] = groups as [HandoverGroup, HandoverGroup, HandoverGroup];
  const pause = (reason: HandoverReason, returning = false) => {
    Object.assign(lights, {
      phase: 'interrupted',
      reason,
      returning,
      recorded: returning ? 'original' : 'candidate',
    });
  };
  const unresolved = UNRESOLVED[scenario];
  if (scenario === 'active')
    for (const g of groups) Object.assign(g, { phase: 'active', recorded: 'candidate' });
  else if (scenario === 'returning') pause('restart', true);
  else if (RESTARTED.has(scenario)) pause('restart');
  else if (scenario === 'recorded') Object.assign(lights, { phase: 'recorded', recorded: 'candidate' });
  else if (unresolved) {
    pause(unresolved);
    if (scenario === 'changed') lights.comparison = 'outdated';
  } else if (scenario === 'gap') lights.comparison = 'gap';
  else if (scenario === 'unsafe') Object.assign(lights.differences[0] ?? {}, { safe: false });
  else if (scenario === 'proof') lights.returnChecked = false;
  else Object.assign(lights, { phase: 'rehearsed' });
  return {
    dryRun: true,
    revision: 1,
    inventory: 'inv_linden_lane_1',
    week: { start: '2026-07-06T10:00:00.000Z', days: 7, checks: 168 },
    groups,
  };
}

export interface FakeHandoverOptions {
  scenario?: FakeHandoverScenario;
  /** Whether the person is the owner; anyone else is refused the report. */
  owner?: boolean;
  /** How long each answer takes (a fixture shows its loading state; tests leave it at 0). */
  delayMs?: number;
}

export interface FakeHandover extends HomeHandoverRehearsal {
  readonly scenario: FakeHandoverScenario;
  /** How often the owner's report was read, and the room's line. */
  readonly reads: number;
  readonly roomReads: number;
  /** Every step asked for, accepted or not. */
  readonly steps: readonly HandoverStepInput[];
  /** Ends the person's access, as Home would when it refuses them. */
  revoke(): void;
  /** The equipment changes outside the rehearsal: every open review is out of date. */
  changeOutside(): void;
}

const copy = <T>(value: T): T => structuredClone(value);

/** The action a step answers on the page, to check the report offered it. */
const ACTION_OF: Record<HandoverStep, HandoverAction> = Object.fromEntries(
  Object.entries(HANDOVER_STEP_OF).map(([action, step]) => [step, action]),
) as Record<HandoverStep, HandoverAction>;

export function createFakeHandover(options: FakeHandoverOptions = {}): FakeHandover {
  const scenario = options.scenario ?? 'ready';
  const owner = options.owner ?? true;
  const delay = options.delayMs ?? 0;
  const report = fakeHandoverReport(scenario);
  let refused = !owner;
  let unresolved: HandoverReason | null = UNRESOLVED[scenario] ?? null;
  let firstRead = true;
  let changeBeforeHandback = scenario === 'stale';
  let revokeAtHandback = scenario === 'revoking';
  let loseResult = scenario === 'lost';
  let reads = 0;
  let roomReads = 0;
  const steps: HandoverStepInput[] = [];

  const answer = <T>(value: () => T): Promise<T> =>
    new Promise((resolve) => {
      setTimeout(() => resolve(value()), delay);
    });
  const fail = (): Promise<never> =>
    new Promise((_, reject) => {
      setTimeout(() => reject(new Error(scenario === 'offline' ? 'offline' : 'no reply')), delay);
    });

  const changeOutside = () => {
    report.revision++;
    report.inventory = `inv_linden_lane_${report.revision}`;
    unresolved = 'inventory changed';
    for (const g of report.groups) {
      g.ready = false;
      if (g.phase !== 'original') g.comparison = 'outdated';
    }
    const lights = report.groups[0];
    if (lights && lights.phase === 'interrupted') lights.reason = 'inventory changed';
  };

  const groupOf = (key: HandoverGroupKey) => report.groups.find((g) => g.key === key);

  function apply(input: HandoverStepInput): HandoverStepResult {
    if (refused) return { ok: false, problem: 'refused' };
    if (input.step === 'handback' && changeBeforeHandback) {
      changeBeforeHandback = false;
      changeOutside();
    }
    if (input.step === 'handback' && revokeAtHandback) {
      revokeAtHandback = false;
      refused = true;
      return { ok: false, problem: 'refused' };
    }
    if (input.revision !== report.revision || input.inventory !== report.inventory)
      return { ok: false, problem: 'stale', report: copy(report) };
    const g = groupOf(input.group);
    const action = ACTION_OF[input.step];
    if (!g || !action || !handoverOffered(report, input.group, action))
      return { ok: false, problem: 'out of order', report: copy(report) };
    // Any new revision invalidates every other group's recheck.
    for (const other of report.groups) if (other !== g) other.ready = false;
    report.revision++;
    switch (input.step) {
      case 'pause':
        // The owner's own pause: a recheck then finds only what was already open outside the rehearsal.
        Object.assign(g, { phase: 'interrupted', reason: 'cancelled', ready: false, returned: false });
        return { ok: true, report: copy(report) };
      case 'check':
        if (unresolved) {
          g.reason = unresolved;
          return { ok: true, report: copy(report), unresolved: true };
        }
        g.ready = true;
        return { ok: true, report: copy(report) };
      case 'handback':
        // Stop, settle, refresh, record and enable, folded together: the original routines are on record, unconfirmed.
        Object.assign(g, {
          phase: 'enabled',
          returning: true,
          recorded: 'original',
          reason: null,
          ready: false,
          returned: false,
        });
        return { ok: true, report: copy(report) };
      default:
        if (!handoverUnderWay(g)) return { ok: false, problem: 'out of order', report: copy(report) };
        if (loseResult) {
          loseResult = false;
          unresolved = 'uncertain delivery';
          Object.assign(g, { phase: 'interrupted', reason: 'uncertain delivery', ready: false });
          return { ok: true, report: copy(report) };
        }
        Object.assign(g, { phase: 'original', returning: false, recorded: 'original', returned: true });
        return { ok: true, report: copy(report) };
    }
  }

  return {
    scenario,
    get reads() {
      return reads;
    },
    get roomReads() {
      return roomReads;
    },
    get steps() {
      return steps;
    },
    revoke() {
      refused = true;
    },
    changeOutside,
    read(): Promise<HandoverRead> {
      reads++;
      const first = firstRead;
      firstRead = false;
      if (scenario === 'loading') return new Promise(() => {});
      if (first && (scenario === 'error' || scenario === 'offline')) return fail();
      return answer((): HandoverRead => {
        if (refused) return { kind: 'refused' };
        if (first && scenario === 'empty') return { kind: 'none' };
        if (scenario === 'invalid')
          return { kind: 'report', report: { ...copy(report), dryRun: false } as never };
        return { kind: 'report', report: copy(report) };
      });
    },
    step(input) {
      steps.push({ ...input });
      return answer(() => apply(input));
    },
    room(room): Promise<HandoverRoomNotice | null> {
      roomReads++;
      if (room !== FAKE_HANDOVER_ROOM) return answer(() => null);
      if (scenario === 'loading') return new Promise(() => {});
      if (scenario === 'error' || scenario === 'offline') return fail();
      return answer((): HandoverRoomNotice | null => {
        const lights = report.groups[0];
        const device = lights?.devices[0]?.name ?? '';
        if (!lights || !device) return null;
        // What a resident may know: the room's light routines run, are paused, or Home can't say.
        let state: HandoverRoomNotice['state'] = 'running';
        if (handoverUnderWay(lights)) state = 'unknown';
        else if (lights.phase === 'interrupted')
          state = ['restart', 'cancelled', 'pause or restore', 'unknown or competing writer'].includes(
            lights.reason ?? '',
          )
            ? 'paused'
            : 'unknown';
        return { room, device, state };
      });
    },
  };
}
