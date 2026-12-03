// Types, constants and sealed config schema for the DoorBird LAN-2-LAN HTTP integration.
import { z } from 'zod';

/** Observed mDNS service type DoorBird stations advertise on the local network (shared with Axis devices). */
export const DOORBIRD_MDNS_SERVICE = '_axis-video._tcp';

/** Bird Home Automation GmbH IEEE OUI prefix used to separate DoorBird stations from Axis cameras. */
export const DOORBIRD_OUI = '1ccae3';

/** DoorBird's local HTTP LAN API port (always 80). */
export const DOORBIRD_HTTP_PORT = 80;

/** Coalescing grace window for an unnumbered `monitor.cgi` ring when doorbell callbacks are active. */
export const MONITOR_RING_COALESCE_MS = 1_500;

/** Deduplication window for rings and motion seen on both `monitor.cgi` and HTTP callbacks. */
export const DUAL_PATH_DEDUP_WINDOW_MS = 5_000;

/** Auto-clear window for motion reported through one-shot HTTP callbacks (DoorBird sends no motion-cleared hook). */
export const MOTION_CALLBACK_CLEAR_MS = 30_000;

/** Health check polling cadence and exponential backoff bounds. */
export const HEALTH_POLL_INTERVAL_MS = 60_000;
export const HEALTH_BACKOFF_INITIAL_MS = 5_000;
export const HEALTH_BACKOFF_MAX_MS = 60_000;

/** Periodic recheck cadence to verify Whombat's registered callback URLs and schedules are still intact. */
export const CALLBACK_RECHECK_INTERVAL_MS = 15 * 60_000;

/** Reconnect backoff bounds for the monitor.cgi stream. */
export const MONITOR_BACKOFF_INITIAL_MS = 2_000;
export const MONITOR_BACKOFF_MAX_MS = 30_000;
export const MONITOR_BUSY_BACKOFF_MS = 30_000;

/** Maximum buffered chars for a single unterminated line from `monitor.cgi`. */
export const MAX_MONITOR_BUFFER_CHARS = 8_192;

/** Default HTTP timeout for single-shot CGI requests. */
export const REQUEST_TIMEOUT_MS = 10_000;

/** Discovery listen window for mDNS. */
export const MDNS_DISCOVERY_WAIT_MS = 2_000;

export const DoorBirdConfigSchema = z.object({
  host: z.string().min(1).max(255),
  username: z.string().min(1).max(128),
  password: z.string().min(1).max(256),
  /** Normalized 12-char lowercase hex MAC (`PRIMARY_MAC_ADDR`, falling back to `WIFI_MAC_ADDR`). */
  mac: z
    .string()
    .regex(/^[0-9a-f]{12}$/)
    .nullable()
    .default(null),
  deviceType: z.string().max(120).nullable().default(null),
  firmware: z.string().max(64).nullable().default(null),
  /** Relay identifiers reported by `info.cgi` (e.g. `1`, `2`, `ghch1@1`). */
  relays: z.array(z.string().min(1).max(64)).default([]),
  /** Doorbell button parameters discovered from `schedule.cgi` (defaults to `['1']`). */
  doorbellParams: z.array(z.string().min(1).max(32)).min(1).default(['1']),
  /** Per-instance opaque token embedded in Whombat's registered HTTP callback URL. */
  callbackToken: z.string().min(16).max(128),
});
export type DoorBirdConfig = z.infer<typeof DoorBirdConfigSchema>;

export interface DoorBirdTarget {
  host: string;
  username: string;
  password: string;
}

export interface DoorBirdInfo {
  firmware: string | null;
  buildNumber: string | null;
  primaryMac: string | null;
  wifiMac: string | null;
  /** Preferred hardware MAC: `PRIMARY_MAC_ADDR` first, then `WIFI_MAC_ADDR`. */
  mac: string | null;
  deviceType: string | null;
  relays: string[];
}

export interface DoorBirdFavorite {
  id: string;
  title: string;
  value: string;
}

export interface DoorBirdScheduleWeekday {
  from: string;
  to: string;
}

export interface DoorBirdScheduleOutput {
  enabled?: string;
  event: string;
  param?: string;
  schedule: {
    weekdays?: DoorBirdScheduleWeekday[];
    once?: { from: string; to: string }[];
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

export interface DoorBirdScheduleEntry {
  input: string;
  param?: string;
  output: DoorBirdScheduleOutput[];
  [key: string]: unknown;
}

export type DoorBirdMonitorEvent =
  | {
      kind: 'doorbell' /** Explicit button param when present, or null for an unnumbered ring. */;
      param: string | null;
      active: boolean;
    }
  | { kind: 'motion'; active: boolean };

export type DoorBirdCallbackEvent = { kind: 'doorbell'; param: string } | { kind: 'motion' };

/** Normalizes a MAC address string to 12 lowercase hex digits, or null if invalid. */
export function normalizeMac(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  return /^[0-9a-f]{12}$/.test(cleaned) ? cleaned : null;
}
