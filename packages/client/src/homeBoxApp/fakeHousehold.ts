/**
 * Whombat Home on each screen on the made-up Home box (docs/design-handoff/home-everywhere/): Linden Lane's household
 * goals and plans, a car that can't reach its charging goal because the busiest phase limits it, the living room's
 * temperature against its 20–22 °C goal, two routine decisions with their original evidence, the owner's replacement
 * impact and energy diagnostics, and the wall's shared projection. It answers `targets` across the house (the room
 * pilot's lights plus the thermostat and the charger), `plans`, `rules.decisions`, `devices.impact`,
 * `energy.diagnostics` and `targets.shared` the way Home API 2.13 says, for fixture mode, the phone's demo and tests.
 *
 * Nothing here reaches a network or equipment. Times follow the room pilot's own Home clock, so they read the same as
 * the room's. The numbers are the shared examples' (`@whombat/home-api/v2/examples`).
 */
import type {
  DeviceImpact,
  EnergyDiagnostics,
  HomeError,
  LogicalTarget,
  PlansPage,
  RuleDecisions,
  SharedTargetsPage,
  TargetsPage,
} from '@whombat/home-api/v2';
import { RULE_IDS } from '@whombat/home-api/v2/examples';
import type { FakeRoomPilot } from './fakeRoomPilot';
import { FAKE_PILOT_ROOM } from './fakeRoomPilot';
import { lightReadingPower, targetCurrent } from './targetFreshness';

/** The stories the made-up household can tell. */
export const FAKE_HOUSEHOLD_SCENARIOS = [
  'ready',
  'calm',
  'stale',
  'private',
  'missing',
  'clipped',
  'empty',
  'denied',
  'error',
  'loading',
  'expired',
] as const;
export type FakeHouseholdScenario = (typeof FAKE_HOUSEHOLD_SCENARIOS)[number];

export function isFakeHouseholdScenario(value: unknown): value is FakeHouseholdScenario {
  return typeof value === 'string' && (FAKE_HOUSEHOLD_SCENARIOS as readonly string[]).includes(value);
}

type Answer = { ok: true; output: unknown } | { ok: false; error: HomeError };

const CLIMATE = {
  target: 'ht_livingclimateaaa',
  device: 'living-thermostat',
  setpoint: 'living-thermostat.setpoint',
  temperature: 'living-thermostat.temperature',
  name: 'Living room thermostat',
};
const CHARGER = {
  target: 'ht_carchargeraaaaaa',
  device: 'car-charger',
  value: 'car-charger.current',
  name: 'Car charger',
};
const COMFORT = 'comfort-living';
const CHARGE = 'charge-car';
const LIMIT = 'power-limit';
/** The living room bridge's whole-device impact, as the owner reviews it before replacing the bridge. */
export const FAKE_IMPACT_DEVICE = 'bridge';

const iso = (ms: number) => new Date(ms).toISOString();

export interface FakeHousehold {
  readonly scenario: FakeHouseholdScenario;
  /** Answers a household call, or null for any other (the room pilot and the rest answer those). */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: { role: 'owner' | 'admin' | 'member' },
  ): Promise<Answer> | null;
}

export function createFakeHousehold(options: {
  scenario: FakeHouseholdScenario;
  roomPilot: FakeRoomPilot;
}): FakeHousehold {
  const { scenario, roomPilot } = options;
  const refuse: Answer = { ok: false, error: { code: 'not_allowed', need: 'member' } as HomeError };

  /** The house's targets: the room pilot's, then the thermostat and the charger, at the same Home time. */
  const house = async (input: Record<string, unknown>, who: { role: 'owner' | 'admin' | 'member' }) => {
    const pilot = roomPilot.answer('targets', input, who);
    const answer = pilot ? await pilot : null;
    if (!answer?.ok) return answer ?? refuse;
    const page = answer.output as TargetsPage;
    const now = Date.parse(page.at);
    const stale = scenario === 'stale';
    const freshness = stale
      ? ({ state: 'stale', at: iso(now - 45 * 60_000), validUntil: iso(now - 30 * 60_000) } as const)
      : ({ state: 'fresh', at: iso(now - 20_000), validUntil: iso(now + 10 * 60_000) } as const);
    const climate: LogicalTarget = {
      target: CLIMATE.target as LogicalTarget['target'],
      revision: 3,
      room: FAKE_PILOT_ROOM,
      name: CLIMATE.name,
      kind: 'climate',
      device: CLIMATE.device,
      channels: { setpoint: CLIMATE.setpoint },
      state: {
        basis: 'measured',
        reading: { kind: 'number', value: 21.1, unit: '°C' },
        source: CLIMATE.temperature,
        freshness,
      },
      capabilities: [],
      unavailable: stale ? 'stale' : null,
      handover: { state: 'active', writer: 'home' },
      hold: null,
      decision: null,
      dependencies: [],
    };
    const charger: LogicalTarget = {
      target: CHARGER.target as LogicalTarget['target'],
      revision: 5,
      room: null,
      name: CHARGER.name,
      kind: 'charging',
      device: CHARGER.device,
      channels: { current: CHARGER.value },
      state: stale
        ? { basis: 'unknown', why: 'missing' }
        : {
            basis: 'measured',
            reading: { kind: 'number', value: 7, unit: 'A' },
            source: CHARGER.value,
            freshness,
          },
      capabilities: [],
      unavailable: stale ? 'missing' : null,
      handover: { state: 'active', writer: 'home' },
      hold: null,
      decision: null,
      dependencies: [],
    };
    const targets = scenario === 'empty' ? [] : [...page.targets, climate, charger];
    return { ok: true, output: { ...page, targets } satisfies TargetsPage } as Answer;
  };

  /** Home's time now, from the pilot's own clock (a peek moves no story on). */
  const homeNow = async (who: { role: 'owner' | 'admin' | 'member' }) =>
    Date.parse(roomPilot.peek(who.role).at);

  const plans = async (who: { role: 'owner' | 'admin' | 'member' }): Promise<Answer> => {
    if (scenario === 'empty')
      return { ok: true, output: { goals: [], plans: [], next: null } satisfies PlansPage };
    const now = await homeNow(who);
    const at = iso(now - 60_000);
    const expires = iso(now + 3 * 3_600_000);
    const stale = scenario === 'stale';
    const output: PlansPage = {
      goals: [
        {
          goal: COMFORT,
          room: FAKE_PILOT_ROOM,
          priority: 1,
          wanted: { kind: 'comfort', minC: 20, maxC: 22 },
        },
        {
          goal: CHARGE,
          room: null,
          priority: 2,
          wanted: { kind: 'charge', percent: 80, by: iso(now + 75 * 60_000) },
        },
        { goal: LIMIT, room: null, priority: 3, wanted: { kind: 'power_limit', watts: 5000 } },
      ],
      plans: [
        {
          plan: 'charging-01',
          goals: [CHARGE, LIMIT],
          specialist: 'charging',
          at,
          expires,
          inputs: [
            {
              source: CHARGER.value,
              freshness: stale
                ? { state: 'missing' }
                : { state: 'fresh', at, validUntil: iso(now + 10 * 60_000) },
            },
          ],
          steps: [
            {
              target: CHARGER.target as LogicalTarget['target'],
              at: iso(now + 5 * 60_000),
              reason: 'goal',
              intent: { action: 'current', value: 16 },
              blocked: scenario === 'calm' ? null : stale ? 'missing' : 'protection',
            },
          ],
        },
        {
          plan: 'climate-01',
          goals: [COMFORT],
          specialist: 'climate',
          at,
          expires,
          inputs: [{ source: CLIMATE.temperature, freshness: { state: 'fresh', at, validUntil: expires } }],
          steps: [
            {
              target: CLIMATE.target as LogicalTarget['target'],
              at: iso(now + 30 * 60_000),
              reason: 'goal',
              intent: { action: 'setpoint', value: 21 },
              blocked: null,
            },
          ],
        },
      ],
      // A proposal is Home's suggestion only: the apps never show it as a next step.
      proposals: [
        {
          proposal: 'proposal-warmer',
          source: 'home',
          target: CLIMATE.target as LogicalTarget['target'],
          revision: 3,
          choice: { kind: 'set', intent: { action: 'setpoint', value: 23 } },
          expires,
          needsReview: true,
        },
      ],
      next: null,
    };
    return { ok: true, output };
  };

  const decisions = async (who: { role: 'owner' | 'admin' | 'member' }): Promise<Answer> => {
    if (scenario === 'empty')
      return { ok: true, output: { decisions: [], next: null } satisfies RuleDecisions };
    const now = await homeNow(who);
    const heating = {
      rule: RULE_IDS.energy,
      run: 'hn_livingclimateaaa',
      at: iso(now - 7.5 * 3_600_000),
      evidence:
        scenario === 'private'
          ? ({ trigger: 'private' } as const)
          : scenario === 'missing'
            ? null
            : {
                version: '0123456789abcdef0123456789abcdef',
                part: 'do' as const,
                trigger: 'device_change' as const,
                triggerValue: CLIMATE.temperature,
                when: null,
                readings: [
                  {
                    value: CLIMATE.temperature,
                    reading: { kind: 'number' as const, value: 21.1, unit: '°C' },
                  },
                  { value: CLIMATE.setpoint, reading: { kind: 'number' as const, value: 21, unit: '°C' } },
                ],
                failed: [
                  {
                    kind: 'any' as const,
                    value: null,
                    condition: null,
                    alternatives: [
                      {
                        kind: 'value_compare' as const,
                        value: CLIMATE.temperature,
                        operator: 'gte' as const,
                        otherValue: CLIMATE.setpoint,
                        offset: 0.2,
                        threshold: 21.2,
                      },
                      {
                        kind: 'value' as const,
                        value: CLIMATE.temperature,
                        operator: 'lt' as const,
                        threshold: 18,
                      },
                    ],
                  },
                ],
                intended: [
                  {
                    device: 'living-valve',
                    value: 'living-valve.position',
                    wanted: { kind: 'number' as const, value: 0, unit: '%' },
                  },
                ],
                steps: ['command' as const],
                hold: 'condition_false' as const,
                truncated: scenario === 'clipped',
              },
      replies: scenario === 'private' ? null : [],
      repliesTruncated: false,
    };
    const hall = {
      rule: RULE_IDS.hallMotion,
      run: 'hn_hallmotionrunaaa',
      at: iso(now - 61_000),
      evidence:
        scenario === 'private'
          ? ({ trigger: 'private' } as const)
          : {
              version: 'fedcba9876543210fedcba9876543210',
              part: 'until' as const,
              trigger: 'time' as const,
              atTime: '22:00',
              when: null,
              readings: [],
              failed: [],
              intended: [
                { device: 'bridge', value: 'bridge.on-ep3', wanted: { kind: 'on' as const, on: false } },
              ],
              steps: ['command' as const],
              hold: null,
              truncated: false,
            },
      replies:
        scenario === 'private'
          ? null
          : [
              {
                device: 'bridge',
                value: 'bridge.on-ep3',
                status: 'confirmed' as const,
                confirmed: { kind: 'on' as const, on: false },
              },
            ],
      repliesTruncated: scenario === 'clipped',
    };
    return { ok: true, output: { decisions: [hall, heating], next: null } as RuleDecisions };
  };

  const impact = (input: Record<string, unknown>): Answer => {
    const device = String(input.device ?? '');
    if (device !== FAKE_IMPACT_DEVICE)
      return { ok: false, error: { code: 'invalid_input', paths: ['device'] } };
    const output: DeviceImpact = {
      device,
      channels: ['bridge.on-ep2', 'bridge.on-ep3'],
      sharedWith: ['bridge-plug'],
      scenes: [],
      rules: [RULE_IDS.hallMotion],
      favourites: [{ kind: 'value', value: 'bridge.on-ep2' }],
      history: ['bridge.on-ep2'],
    };
    return { ok: true, output };
  };

  const diagnostics = (): Answer => {
    const grid = 'smart-meter.power';
    const output: EnergyDiagnostics = {
      meters: [
        {
          role: 'grid',
          origin: 'manual',
          selected: { value: grid, returnValue: null, state: 'available' },
          billing: { value: grid, returnValue: null, mode: 'power' },
          live: { values: [grid], state: 'available', watts: 1350 },
        },
      ],
      billingTariff: {
        currency: 'EUR',
        importPerKwh: 0.31,
        exportPerKwh: 0.07,
        gasPerM3: 1.35,
        low: null,
      },
      homeAssistant: 'disconnected',
      homeLoad: { source: 'calculated', values: [grid], state: 'available' },
      controller: {
        mode: 'schaduw',
        grid: {
          source: 'victron',
          values: ['victron-gx.grid-l1'],
          watts: 3300,
          state: 'stale',
          fallback: false,
        },
        phases: {
          source: 'external',
          values: [],
          amps: [6, null, null],
          phaseStates: ['available', 'missing', 'stale'],
          singlePhase: false,
          state: 'stale',
          fallback: false,
        },
        tariff: { source: 'slot', fallback: true, perKwh: 0.23, externalState: 'stale', state: 'available' },
      },
    };
    return { ok: true, output };
  };

  const shared = async (who: { role: 'owner' | 'admin' | 'member' }): Promise<Answer> => {
    const page = roomPilot.peek(who.role);
    const now = Date.parse(page.at);
    const lights = page.targets.filter((t) => t.kind === 'light');
    const output: SharedTargetsPage = {
      privacy: 'shared',
      expires: iso(scenario === 'expired' ? now - 1_000 : now + 10 * 60_000),
      targets: lights.map((t) => {
        const fresh = targetCurrent(t, now);
        const pending =
          t.decision?.result.kind === 'chosen' && t.decision.result.feedback.status === 'pending';
        const notConfirmed =
          t.decision?.result.kind === 'chosen' && t.decision.result.feedback.status === 'not_confirmed';
        return {
          target: t.target,
          revision: t.revision,
          kind: 'light' as const,
          power: !fresh ? ('unknown' as const) : lightReadingPower(t),
          percent: null,
          basis: !fresh || t.state.basis === 'unknown' ? ('unknown' as const) : t.state.basis,
          result: pending
            ? ('pending' as const)
            : notConfirmed
              ? ('not_confirmed' as const)
              : t.hold
                ? ('held' as const)
                : fresh
                  ? ('confirmed' as const)
                  : ('unknown' as const),
          end: t.hold?.end ?? null,
          controls:
            fresh && !t.hold && t.capabilities.some((c) => c.action === 'power' && c.permission !== 'off')
              ? ['power' as const]
              : [],
        };
      }),
      next: null,
    };
    // `confirmed` needs a measured reading; an estimate is only that.
    for (const t of output.targets)
      if (t.result === 'confirmed' && t.basis !== 'measured') t.result = 'unknown';
    return { ok: true, output };
  };

  return {
    scenario,
    answer(call, input, who) {
      const household = [
        'targets',
        'plans',
        'rules.decisions',
        'devices.impact',
        'energy.diagnostics',
        'targets.shared',
      ];
      if (!household.includes(call)) return null;
      if (call === 'targets' && input.room !== undefined) return null;
      if (scenario === 'denied') return Promise.resolve(refuse);
      if (scenario === 'error' && call !== 'targets')
        return Promise.resolve({
          ok: false,
          error: { code: 'unreachable', since: new Date().toISOString() } as HomeError,
        });
      if (scenario === 'loading' && call === 'plans') return new Promise<Answer>(() => {});
      switch (call) {
        case 'targets':
          return house(input, who);
        case 'plans':
          return plans(who);
        case 'rules.decisions':
          return decisions(who);
        case 'devices.impact':
          return Promise.resolve(
            who.role === 'member'
              ? { ok: false, error: { code: 'not_allowed', need: 'admin' } as HomeError }
              : impact(input),
          );
        case 'energy.diagnostics':
          return Promise.resolve(
            who.role === 'member'
              ? { ok: false, error: { code: 'not_allowed', need: 'admin' } as HomeError }
              : diagnostics(),
          );
        default:
          return shared(who);
      }
    },
  };
}
