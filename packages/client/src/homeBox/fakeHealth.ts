/**
 * Device health in the made-up home (Home API 2.8), for fixture mode, the phone's demo and tests: the weather station
 * in the garden stopped answering two hours ago, the kitchen's presence sensor and the bathroom window's contact run on
 * a low battery, the KNX interface can't tell, and every other device is fine. `decorate` puts each device's health on
 * the answers that carry it (`overview`, `room`, `devices`, `device`); `answer` answers `health` from the home's own
 * device list, not responding first, then battery low, paged.
 */
import type { DeviceHealth, DeviceRow } from '@whombat/home-api';
import { HEALTH_ROWS_MAX, type HealthCounts, type HealthList, type HealthRow } from '@whombat/home-api/v2';

export interface FakeHomeHealthOptions {
  now: () => Date;
  /** Reads one of the made-up home's calls (`devices`), as its 1.2 answer. */
  read: (call: 'devices', input: Record<string, unknown>) => Promise<unknown>;
}

export interface FakeHomeHealth {
  /** The answer with each device's health on it; anything else unchanged. */
  decorate(call: string, output: unknown): unknown;
  /** The answer to `health`; null for any other call. */
  answer(call: string, input: Record<string, unknown>): Promise<HealthList> | null;
}

const HOUR = 3_600_000;

/** Who needs a look, and how. */
const ISSUES: Record<string, (now: number) => DeviceHealth> = {
  'garden-weather': (now) => ({
    state: 'not_responding',
    since: new Date(now - 2 * HOUR).toISOString(),
    lastSeen: new Date(now - 2 * HOUR).toISOString(),
    battery: null,
    reason: 'No reading for 2 hours',
  }),
  'kitchen-presence': (now) => ({
    state: 'battery_low',
    since: new Date(now - 26 * HOUR).toISOString(),
    lastSeen: new Date(now - 60_000).toISOString(),
    battery: 12,
    reason: 'Battery at 12%',
  }),
  'bathroom-window': (now) => ({
    state: 'battery_low',
    since: new Date(now - 50 * HOUR).toISOString(),
    lastSeen: new Date(now - 5 * 60_000).toISOString(),
    battery: 18,
    reason: 'Battery at 18%',
  }),
  'knx-interface': (now) => ({
    state: 'unknown',
    since: new Date(now - 72 * HOUR).toISOString(),
    lastSeen: null,
    battery: null,
    reason: null,
  }),
};

const ORDER: Record<string, number> = { not_responding: 0, battery_low: 1 };

export function createFakeHomeHealth(options: FakeHomeHealthOptions): FakeHomeHealth {
  const healthOf = (device: string): DeviceHealth => {
    const now = options.now().getTime();
    return (
      ISSUES[device]?.(now) ?? {
        state: 'ok',
        since: new Date(now - 24 * HOUR).toISOString(),
        lastSeen: new Date(now - 60_000).toISOString(),
        battery: null,
        reason: null,
      }
    );
  };
  const withHealth = <R extends { id: string }>(row: R): R & { health: DeviceHealth } => ({
    ...row,
    health: healthOf(row.id),
  });

  const allDevices = async (): Promise<DeviceRow[]> => {
    const rows: DeviceRow[] = [];
    let after: string | undefined;
    for (let page = 0; page < 20; page++) {
      const out = (await options.read('devices', { limit: 200, ...(after ? { after } : {}) })) as {
        rows: DeviceRow[];
        next: string | null;
      };
      rows.push(...out.rows);
      if (!out.next) break;
      after = out.next;
    }
    return rows;
  };

  const counts = (all: readonly DeviceRow[]): HealthCounts => {
    const c = { ok: 0, notResponding: 0, batteryLow: 0, unknown: 0 };
    for (const d of all) {
      const state = healthOf(d.id).state;
      if (state === 'ok') c.ok++;
      else if (state === 'not_responding') c.notResponding++;
      else if (state === 'battery_low') c.batteryLow++;
      else c.unknown++;
    }
    return c;
  };

  return {
    decorate(call, output) {
      if (!output || typeof output !== 'object') return output;
      switch (call) {
        case 'device': {
          const page = output as { device: DeviceRow };
          return { ...page, device: withHealth(page.device), health: healthOf(page.device.id) };
        }
        case 'devices': {
          const list = output as { rows: DeviceRow[] };
          return { ...list, rows: list.rows.map(withHealth) };
        }
        case 'room': {
          const page = output as { groups: { devices: DeviceRow[] }[] };
          return {
            ...page,
            groups: page.groups.map((g) => ({ ...g, devices: g.devices.map(withHealth) })),
          };
        }
        case 'overview': {
          // The overview's counts take the whole home; the made-up home's list is small enough to count here.
          const ids = Object.keys(ISSUES);
          const base = (output as { devices: number }).devices;
          const c = { ok: 0, notResponding: 0, batteryLow: 0, unknown: 0 };
          for (const id of ids) {
            const state = healthOf(id).state;
            if (state === 'not_responding') c.notResponding++;
            else if (state === 'battery_low') c.batteryLow++;
            else if (state === 'unknown') c.unknown++;
          }
          c.ok = Math.max(0, base - c.notResponding - c.batteryLow - c.unknown);
          return { ...output, health: c };
        }
        default:
          return output;
      }
    },
    answer(call, input) {
      if (call !== 'health') return null;
      return (async () => {
        const all = await allDevices();
        const state = input.state as string | undefined;
        const issues: HealthRow[] = all
          .map((d) => ({ d, h: healthOf(d.id) }))
          .filter(
            ({ h }) =>
              (h.state === 'not_responding' || h.state === 'battery_low') && (!state || h.state === state),
          )
          .sort((a, b) => (ORDER[a.h.state] ?? 9) - (ORDER[b.h.state] ?? 9))
          .map(({ d, h }) => ({
            device: d.id,
            name: d.name,
            room: d.room,
            roomName: d.roomName,
            state: h.state as HealthRow['state'],
            since: h.since,
            lastSeen: h.lastSeen,
            battery: h.battery,
            reason: h.reason ?? (h.state === 'not_responding' ? 'Not responding' : 'Battery low'),
          }));
        const limit = Math.min(Number(input.limit ?? 50), HEALTH_ROWS_MAX);
        const start = typeof input.after === 'string' ? Number(input.after.slice(1)) || 0 : 0;
        const rows = issues.slice(start, start + limit);
        const end = start + rows.length;
        return {
          rows,
          total: issues.length,
          counts: counts(all),
          next: end < issues.length ? `h${end}` : null,
        };
      })();
    },
  };
}
