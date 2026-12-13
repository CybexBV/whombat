/**
 * Synthetic Home API 2.13 target, page, query and widget connection builders used by
 * `scripts/home/check-client-state.mts` to test stale-reading and conflicting-state invariants across all clients.
 */
import type { HomeWidgetConnection, HomeWidgetLiveEvent } from '../../apps/mobile/src/live/homeWidgetSync.ts';
import type { householdState } from '../../apps/mobile/src/screens/homeBox/householdHere.ts';
import type { HouseTargets } from '../../packages/client/src/homeBoxApp/household.ts';
import type { RoomMemory } from '../../packages/client/src/homeBoxApp/roomPilotMemory.ts';
import type { LogicalTarget, TargetsPage } from '../../packages/home-api/src/v2/index.ts';

export const BASE_NOW = Date.parse('2026-12-12T21:01:30Z');
export const iso = (ms: number) => new Date(ms).toISOString();

export const EN = { locale: 'en', timeZone: 'Europe/Amsterdam', now: new Date(BASE_NOW) } as const;
export const NL = { locale: 'nl', timeZone: 'Europe/Amsterdam', now: new Date(BASE_NOW) } as const;

export const emptyRoomMemory = (): RoomMemory => ({ policy: 'pilot', press: null, own: [], focus: null });

export function makeTargetId(index: number): LogicalTarget['target'] {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let n = index + 1;
  let body = '';
  for (let i = 0; i < 16; i++) {
    body = alphabet[n % 32] + body;
    n = Math.floor(n / 32);
  }
  return `ht_${body}` as LogicalTarget['target'];
}

export function basePermissions(over: Partial<TargetsPage['permissions']> = {}): TargetsPage['permissions'] {
  return {
    configure: true,
    diagnose: true,
    manageAccess: true,
    pauseHome: true,
    shareSelf: true,
    policy: 'pilot',
    ...over,
  };
}

export function makeLight(
  index: number,
  over: Partial<LogicalTarget> & { room?: string | null; on?: boolean; freshUntilMs?: number } = {},
): LogicalTarget {
  const { on = true, freshUntilMs = BASE_NOW + 600_000, ...rest } = over;
  const device = `lamp-${index}`;
  const value = `${device}.on`;
  return {
    target: makeTargetId(index),
    revision: 4,
    room: 'living-room',
    name: `Lamp ${index}`,
    kind: 'light',
    device,
    channels: { power: value },
    state: {
      basis: 'measured',
      reading: { kind: 'on', on },
      source: value,
      freshness: { state: 'fresh', at: iso(BASE_NOW - 20_000), validUntil: iso(freshUntilMs) },
    },
    capabilities: [{ action: 'power', value, range: { kind: 'on' }, permission: 'ask' }],
    unavailable: null,
    handover: { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
    dependencies: [],
    ...rest,
  };
}

export function makeClimate(
  index: number,
  over: Partial<LogicalTarget> & { tempC?: number; freshUntilMs?: number } = {},
): LogicalTarget {
  const { tempC = 21.1, freshUntilMs = BASE_NOW + 600_000, ...rest } = over;
  const device = `thermostat-${index}`;
  const setpoint = `${device}.setpoint`;
  const temp = `${device}.temperature`;
  return {
    target: makeTargetId(index),
    revision: 3,
    room: 'living-room',
    name: `Thermostat ${index}`,
    kind: 'climate',
    device,
    channels: { setpoint },
    state: {
      basis: 'measured',
      reading: { kind: 'number', value: tempC, unit: '°C' },
      source: temp,
      freshness: { state: 'fresh', at: iso(BASE_NOW - 20_000), validUntil: iso(freshUntilMs) },
    },
    capabilities: [],
    unavailable: null,
    handover: { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
    dependencies: [],
    ...rest,
  };
}

export function makeCharger(
  index: number,
  over: Partial<LogicalTarget> & { amps?: number; freshUntilMs?: number } = {},
): LogicalTarget {
  const { amps = 7, freshUntilMs = BASE_NOW + 600_000, ...rest } = over;
  const device = `charger-${index}`;
  const value = `${device}.current`;
  return {
    target: makeTargetId(index),
    revision: 5,
    room: null,
    name: `Car charger ${index}`,
    kind: 'charging',
    device,
    channels: { current: value },
    state: {
      basis: 'measured',
      reading: { kind: 'number', value: amps, unit: 'A' },
      source: value,
      freshness: { state: 'fresh', at: iso(BASE_NOW - 20_000), validUntil: iso(freshUntilMs) },
    },
    capabilities: [],
    unavailable: null,
    handover: { state: 'active', writer: 'home' },
    hold: null,
    decision: null,
    dependencies: [],
    ...rest,
  };
}

export function makePage(targets: LogicalTarget[], over: Partial<TargetsPage> = {}): TargetsPage {
  return {
    privacy: 'personal',
    permissions: basePermissions(),
    at: iso(BASE_NOW),
    expires: iso(BASE_NOW + 600_000),
    targets,
    next: null,
    ...over,
  };
}

export function makeHouse(pages: TargetsPage[], receivedAt = BASE_NOW): HouseTargets {
  return { pages: pages.map((page) => ({ page, receivedAt })) };
}

type FakeQuery = Parameters<typeof householdState>[2][number];

export function fakeQuery<T>(data: T): FakeQuery {
  return {
    data,
    error: null,
    isError: false,
    isFetching: false,
    status: 'success',
    refetch: async () => fakeQuery(data),
  } as unknown as FakeQuery;
}

export function makeWidgetConnection(
  minor: number,
  handler: (name: string, input: unknown) => Promise<unknown>,
): {
  connection: HomeWidgetConnection;
  open: () => void;
  set: (state: ReturnType<HomeWidgetConnection['state']>) => void;
  send: (event: HomeWidgetLiveEvent) => void;
  calls: { name: string; input: unknown }[];
} {
  let state: ReturnType<HomeWidgetConnection['state']> = { phase: 'connecting' };
  const listeners = new Set<() => void>();
  const live = new Set<(event: HomeWidgetLiveEvent) => void>();
  const calls: { name: string; input: unknown }[] = [];
  const connection: HomeWidgetConnection = {
    state: () => state,
    subscribe: (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    session: () =>
      state.phase === 'open'
        ? {
            call: async (name: string, input: unknown) => {
              calls.push({ name, input });
              return handler(name, input);
            },
          }
        : null,
    onLive: (l) => {
      live.add(l);
      return () => live.delete(l);
    },
  };
  return {
    connection,
    calls,
    open() {
      state = { phase: 'open', api: { major: 2, minor } };
      for (const l of [...listeners]) l();
    },
    set(next) {
      state = next;
      for (const l of [...listeners]) l();
    },
    send(event) {
      for (const l of [...live]) l(event);
    },
  };
}
