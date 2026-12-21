/**
 * Home API 2.8: device health (`health`, `DeviceRow.health`, `DevicePage.health`, `HomeOverview.health`, and `health`
 * in `changed`). Lists devices that need a look — not responding first, then battery low — and counts every health
 * state for the overview.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { Count, DeviceId, Name, Percent, RoomId, Timestamp } from '../common.js';
import { HealthReason } from '../model.js';

export { DEVICE_HEALTH_STATES, DeviceHealth, DeviceHealthState, HealthReason } from '../model.js';

/** The minor of major 2 that adds device health tracking and the `health` list. */
export const HOME_HEALTH_MINOR = 8;
export const HOME_DEVICE_WIFI_MINOR = 47;

/** The most health rows returned in one page. */
export const HEALTH_ROWS_MAX = 200;

/** The states that need a look and appear in `health`. */
export const HEALTH_ISSUE_STATES = ['not_responding', 'battery_low'] as const;
export const HealthIssueState = z.enum(HEALTH_ISSUE_STATES);
export type HealthIssueState = z.infer<typeof HealthIssueState>;

/** Counts of devices by health state across the home, shown in the overview and in `health`. */
export const HealthCounts = z.object({
  ok: Count,
  notResponding: Count,
  batteryLow: Count,
  unknown: Count,
});
export type HealthCounts = z.infer<typeof HealthCounts>;

/** One device needing a look in `health`. */
export const HealthRow = z.object({
  device: DeviceId,
  name: Name,
  room: RoomId.nullable(),
  roomName: Name.nullable(),
  state: HealthIssueState,
  since: Timestamp,
  lastSeen: Timestamp.nullable(),
  battery: Percent.nullable(),
  reason: HealthReason,
});
export type HealthRow = z.infer<typeof HealthRow>;

export const HealthInput = z.object({
  /** Filter to one problem state (`not_responding` or `battery_low`); omit for both, not responding first. */
  state: HealthIssueState.optional(),
  after: Cursor.optional(),
  limit: z.number().int().min(1).max(HEALTH_ROWS_MAX).default(50),
});
export type HealthInput = z.infer<typeof HealthInput>;

export const HealthList = z.object({
  /** Devices needing a look: `not_responding` first, then `battery_low`, paged via `next`. */
  rows: z.array(HealthRow).max(HEALTH_ROWS_MAX),
  total: Count,
  counts: HealthCounts,
  next: Cursor.nullable(),
});
export type HealthList = z.infer<typeof HealthList>;
