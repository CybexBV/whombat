/**
 * Examples of Home API 2.8's device health (`health.ts`), in the made-up home (Linden Lane).
 * `examples.ts` merges these with the rest.
 */
import { CALL_EXAMPLES as CALLS_1 } from '../examples.js';

const NOW = '2026-12-12T14:32:00+01:00';
const TWO_HOURS_AGO = '2026-12-12T12:15:00+01:00';
const YESTERDAY = '2026-12-11T09:10:00+01:00';

export const HEALTH_COUNTS_EXAMPLE = {
  ok: 42,
  notResponding: 1,
  batteryLow: 1,
  unknown: 2,
} as const;

export const HEALTH_OK_EXAMPLE = {
  state: 'ok',
  since: YESTERDAY,
  lastSeen: NOW,
  battery: null,
  reason: null,
} as const;

export const HEALTH_NOT_RESPONDING_EXAMPLE = {
  state: 'not_responding',
  since: TWO_HOURS_AGO,
  lastSeen: TWO_HOURS_AGO,
  battery: null,
  reason: 'No reading for 2 hours',
} as const;

export const HEALTH_BATTERY_LOW_EXAMPLE = {
  state: 'battery_low',
  since: YESTERDAY,
  lastSeen: NOW,
  battery: 12,
  reason: 'Battery at 12%',
} as const;

export const HEALTH_CALL_EXAMPLES = {
  health: {
    input: { limit: 50 },
    output: {
      rows: [
        {
          device: 'garden-shed-sensor',
          name: 'Shed sensor',
          room: 'garden',
          roomName: 'Garden',
          state: 'not_responding',
          since: TWO_HOURS_AGO,
          lastSeen: TWO_HOURS_AGO,
          battery: null,
          reason: 'No reading for 2 hours',
        },
        {
          device: 'hallway-motion',
          name: 'Hallway motion',
          room: 'hallway',
          roomName: 'Hallway',
          state: 'battery_low',
          since: YESTERDAY,
          lastSeen: NOW,
          battery: 12,
          reason: 'Battery at 12%',
        },
      ],
      total: 2,
      counts: HEALTH_COUNTS_EXAMPLE,
      next: null,
    },
  },
} as const;

export const HEALTH_OLDER_CALLS = {
  overview: {
    output: {
      ...CALLS_1.overview.output,
      health: HEALTH_COUNTS_EXAMPLE,
    },
  },
  device: {
    output: {
      ...CALLS_1.device.output,
      device: {
        ...CALLS_1.device.output.device,
        health: HEALTH_OK_EXAMPLE,
      },
      health: HEALTH_OK_EXAMPLE,
    },
  },
  devices: {
    output: {
      ...CALLS_1.devices.output,
      rows: CALLS_1.devices.output.rows.map((r, i) => ({
        ...r,
        health: i === 0 ? HEALTH_OK_EXAMPLE : HEALTH_BATTERY_LOW_EXAMPLE,
      })),
    },
  },
} as const;

export const HEALTH_LIVE = {
  changed: { kind: 'changed' as const, what: ['health'] as 'health'[] },
} as const;

export const HEALTH_REFUSED = [
  { call: 'health', input: { state: 'ok' }, why: 'health filters only problem states' },
  { call: 'health', input: { limit: 201 }, why: 'at most 200 rows per page' },
] as const;
