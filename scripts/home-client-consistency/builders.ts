/**
 * Shared types, constants, target/page/plan builders, and assertion runner for
 * the Whombat Home cross-client consistency suite.
 */
import type { HouseholdInput, HouseTargets } from '../../packages/client/src/homeBoxApp/household.ts';
import {
  HOME_TARGETS_MINOR,
  type LogicalTarget,
  type PlansPage,
  type RuleDecisions,
  type SharedTargetsPage,
  type SourceFreshness,
  type TargetDecision,
  type TargetsPage,
} from '../../packages/home-api/src/v2/index.ts';

export interface ClientViolation {
  readonly family: string;
  readonly id: string;
  readonly kind: 'unmarked_stale' | 'conflicting_confirmed' | 'privacy_or_compat';
  readonly clients: string;
  readonly reason: string;
}

export interface FamilyReport {
  readonly id: string;
  readonly name: string;
  readonly checks: number;
  readonly passed: number;
  readonly violations: number;
  readonly durationMs: number;
}

export interface ConsistencySuiteResult {
  readonly scale: number;
  readonly totalChecks: number;
  readonly passedChecks: number;
  readonly totalViolations: number;
  readonly unmarkedStale: number;
  readonly conflictingConfirmed: number;
  readonly privacyOrCompat: number;
  readonly durationMs: number;
  readonly families: readonly FamilyReport[];
  readonly violations: readonly ClientViolation[];
}

export const BASE_NOW = Date.parse('2026-12-12T21:01:30Z');
export const EN_OPT = { locale: 'en', timeZone: 'Europe/Amsterdam' } as const;
export const NL_OPT = { locale: 'nl', timeZone: 'Europe/Amsterdam' } as const;
export const WIDGET_KEY = 'k'.repeat(43);
export const BOX_ID = 'box_consistency01';

export const iso = (ms: number) => new Date(ms).toISOString();

export function targetId(index: number): LogicalTarget['target'] {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let n = index + 1;
  let body = '';
  for (let i = 0; i < 16; i++) {
    body = alphabet[n % alphabet.length] + body;
    n = Math.floor(n / alphabet.length);
  }
  return `ht_${body}` as LogicalTarget['target'];
}

export function makeLightTarget(overrides: {
  index?: number;
  room?: string | null;
  name?: string;
  revision?: number;
  basis?: 'measured' | 'inferred' | 'unknown';
  reading?: LogicalTarget['state'] extends { basis: 'measured'; reading: infer R } ? R : never;
  freshness?: SourceFreshness;
  unavailable?: LogicalTarget['unavailable'];
  hold?: LogicalTarget['hold'];
  decision?: TargetDecision | null;
  dependencies?: LogicalTarget['dependencies'];
  dimmerOnly?: boolean;
}): LogicalTarget {
  const idx = overrides.index ?? 0;
  const device = `dev-light-${idx}`;
  const powerVal = `${device}.power`;
  const levelVal = `${device}.brightness`;
  const sourceVal = overrides.dimmerOnly ? levelVal : powerVal;
  const freshness: SourceFreshness = overrides.freshness ?? {
    state: 'fresh',
    at: iso(BASE_NOW - 15_000),
    validUntil: iso(BASE_NOW + 60_000),
  };
  const basis = overrides.basis ?? 'measured';
  const state: LogicalTarget['state'] =
    basis === 'unknown'
      ? { basis: 'unknown', why: 'missing' }
      : {
          basis,
          reading: overrides.reading ?? { kind: 'on', on: true },
          source: sourceVal,
          freshness,
        };
  const channels = overrides.dimmerOnly ? { brightness: levelVal } : { power: powerVal };
  const blocked =
    Boolean(overrides.unavailable) ||
    basis === 'unknown' ||
    freshness.state !== 'fresh' ||
    Boolean(overrides.dependencies?.some((d) => d.required && d.freshness.state !== 'fresh')) ||
    overrides.hold?.origin === 'protection';
  const capability = overrides.dimmerOnly
    ? {
        action: 'brightness' as const,
        value: levelVal,
        range: { kind: 'number' as const, min: 0, max: 100, unit: '%' },
        permission: blocked ? ('off' as const) : ('allowed' as const),
      }
    : {
        action: 'power' as const,
        value: powerVal,
        range: { kind: 'on' as const },
        permission: blocked ? ('off' as const) : ('allowed' as const),
      };
  return {
    target: targetId(idx),
    revision: overrides.revision ?? 5,
    room: overrides.room === undefined ? 'living-room' : overrides.room,
    name: overrides.name ?? `Lamp ${idx + 1}`,
    kind: 'light',
    device,
    channels,
    state,
    capabilities: [capability],
    unavailable: overrides.unavailable ?? null,
    handover: { state: 'active', writer: 'home' },
    hold: overrides.hold ?? null,
    decision: overrides.decision ?? null,
    dependencies: overrides.dependencies ?? [],
  };
}

export function makeClimateTarget(overrides: {
  index?: number;
  room?: string | null;
  name?: string;
  tempC?: number;
  freshness?: SourceFreshness;
  unavailable?: LogicalTarget['unavailable'];
  dependencies?: LogicalTarget['dependencies'];
}): LogicalTarget {
  const idx = overrides.index ?? 50;
  const device = `dev-climate-${idx}`;
  const setpoint = `${device}.setpoint`;
  const temp = `${device}.temperature`;
  const freshness: SourceFreshness = overrides.freshness ?? {
    state: 'fresh',
    at: iso(BASE_NOW - 10_000),
    validUntil: iso(BASE_NOW + 60_000),
  };
  return {
    target: targetId(idx),
    revision: 3,
    room: overrides.room === undefined ? 'living-room' : overrides.room,
    name: overrides.name ?? 'Living room thermostat',
    kind: 'climate',
    device,
    channels: { setpoint },
    state: {
      basis: 'measured',
      reading: { kind: 'number', value: overrides.tempC ?? 21.1, unit: '°C' },
      source: temp,
      freshness,
    },
    capabilities: [],
    unavailable: overrides.unavailable ?? null,
    handover: { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
    dependencies: overrides.dependencies ?? [],
  };
}

export function makeChargerTarget(overrides: {
  index?: number;
  amps?: number;
  unit?: string;
  freshness?: SourceFreshness;
  unavailable?: LogicalTarget['unavailable'];
  dependencies?: LogicalTarget['dependencies'];
}): LogicalTarget {
  const idx = overrides.index ?? 80;
  const device = `dev-charger-${idx}`;
  const current = `${device}.current`;
  const freshness: SourceFreshness = overrides.freshness ?? {
    state: 'fresh',
    at: iso(BASE_NOW - 10_000),
    validUntil: iso(BASE_NOW + 60_000),
  };
  return {
    target: targetId(idx),
    revision: 4,
    room: null,
    name: 'Car charger',
    kind: 'charging',
    device,
    channels: { current },
    state: {
      basis: 'measured',
      reading: { kind: 'number', value: overrides.amps ?? 7, unit: overrides.unit ?? 'A' },
      source: current,
      freshness,
    },
    capabilities: [],
    unavailable: overrides.unavailable ?? null,
    handover: { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
    dependencies: overrides.dependencies ?? [],
  };
}

export function makeTargetsPage(
  targets: LogicalTarget[],
  opts: { at?: number; expires?: number; configure?: boolean; diagnose?: boolean } = {},
): TargetsPage {
  const at = opts.at ?? BASE_NOW;
  const expires = opts.expires ?? at + 600_000;
  return {
    privacy: 'personal',
    permissions: {
      configure: opts.configure ?? false,
      diagnose: opts.diagnose ?? false,
      manageAccess: false,
      pauseHome: false,
      shareSelf: true,
      policy: 'pilot',
    },
    at: iso(at),
    expires: iso(expires),
    targets,
    next: null,
  };
}

export function makePlans(
  chargerTarget: LogicalTarget['target'],
  opts: {
    at?: number;
    expires?: number;
    inputFreshness?: SourceFreshness;
    blocked?: LogicalTarget['unavailable'];
  } = {},
): PlansPage {
  const at = opts.at ?? BASE_NOW - 30_000;
  const expires = opts.expires ?? BASE_NOW + 3_600_000;
  const inputFreshness: SourceFreshness = opts.inputFreshness ?? {
    state: 'fresh',
    at: iso(BASE_NOW - 10_000),
    validUntil: iso(BASE_NOW + 300_000),
  };
  return {
    goals: [
      {
        goal: 'comfort-living',
        room: 'living-room',
        priority: 1,
        wanted: { kind: 'comfort', minC: 20, maxC: 22 },
      },
      {
        goal: 'charge-car',
        room: null,
        priority: 2,
        wanted: { kind: 'charge', percent: 80, by: iso(BASE_NOW + 75 * 60_000) },
      },
      {
        goal: 'power-limit',
        room: null,
        priority: 3,
        wanted: { kind: 'power_limit', watts: 5000 },
      },
    ],
    plans: [
      {
        plan: 'charging-01',
        goals: ['charge-car', 'power-limit'],
        specialist: 'charging',
        at: iso(at),
        expires: iso(expires),
        inputs: [{ source: 'smart-meter.power', freshness: inputFreshness }],
        steps: [
          {
            target: chargerTarget,
            at: iso(Math.max(at, BASE_NOW + 60_000)),
            reason: 'goal',
            intent: { action: 'current', value: 16 },
            blocked: opts.blocked ?? null,
          },
        ],
      },
    ],
    next: null,
  };
}

export function makeHouseInput(
  page: TargetsPage,
  opts: {
    receivedAt?: number;
    localNow?: number;
    plans?: PlansPage | null;
    decisions?: RuleDecisions | null;
    locale?: 'en' | 'nl';
    rooms?: ReadonlyMap<string, string>;
  } = {},
): HouseholdInput {
  const receivedAt = opts.receivedAt ?? BASE_NOW;
  const house: HouseTargets = { pages: [{ page, receivedAt }] };
  return {
    minor: HOME_TARGETS_MINOR,
    house,
    plans: opts.plans ?? null,
    decisions: opts.decisions ?? null,
    rooms: opts.rooms ?? new Map([['living-room', 'Living room']]),
    localNow: opts.localNow ?? receivedAt,
    o: opts.locale === 'nl' ? NL_OPT : EN_OPT,
  };
}

export function makeSharedPage(
  targets: SharedTargetsPage['targets'],
  expiresMs: number = BASE_NOW + 600_000,
): SharedTargetsPage {
  return {
    privacy: 'shared',
    expires: iso(expiresMs),
    targets,
    next: null,
  };
}

export function toSharedTarget(t: LogicalTarget, now: number): SharedTargetsPage['targets'][number] {
  const depFresh = (f: SourceFreshness) =>
    f.state === 'fresh' && Date.parse(f.at) <= now && now < Date.parse(f.validUntil);
  const stateFresh = t.state.basis !== 'unknown' && depFresh(t.state.freshness);
  const allFresh = stateFresh && t.dependencies.every((d) => !d.required || depFresh(d.freshness));
  const reading = t.state.basis !== 'unknown' ? t.state.reading : null;
  const pending = t.decision?.result.kind === 'chosen' && t.decision.result.feedback.status === 'pending';
  const notConfirmed =
    t.decision?.result.kind === 'chosen' && t.decision.result.feedback.status === 'not_confirmed';
  const power =
    !allFresh || !reading
      ? ('unknown' as const)
      : reading.kind === 'on'
        ? reading.on
          ? ('on' as const)
          : ('off' as const)
        : reading.kind === 'number' && reading.unit === '%'
          ? reading.value > 0
            ? ('on' as const)
            : ('off' as const)
          : ('unknown' as const);
  const basis = !allFresh || t.state.basis === 'unknown' ? ('unknown' as const) : t.state.basis;
  let result: SharedTargetsPage['targets'][number]['result'] = pending
    ? 'pending'
    : notConfirmed
      ? 'not_confirmed'
      : t.hold
        ? 'held'
        : basis === 'measured'
          ? 'confirmed'
          : 'unknown';
  if (result === 'confirmed' && basis !== 'measured') result = 'unknown';
  return {
    target: t.target,
    revision: t.revision,
    kind: 'light',
    power,
    percent: null,
    basis,
    result,
    end: t.hold?.end ?? null,
    controls:
      allFresh &&
      !t.hold &&
      !pending &&
      t.capabilities.some((c) => c.action === 'power' && c.permission !== 'off')
        ? ['power']
        : [],
  };
}

export class FamilyRunner {
  checks = 0;
  readonly violations: ClientViolation[] = [];

  constructor(private readonly family: string) {}

  assert(
    id: string,
    condition: boolean,
    kind: ClientViolation['kind'],
    clients: string,
    reason: string,
  ): void {
    this.checks++;
    if (!condition) {
      this.violations.push({ family: this.family, id, kind, clients, reason });
    }
  }
}
