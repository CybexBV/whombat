/** Servers from the hosts service: disk usage on request, metrics, settings, maintenance and checks. */

import { z } from 'zod';
import { Timestamp } from './common.js';
import {
  HOST_SERVER_NAME_MAX,
  HostAlert,
  HostAsksFirst,
  HostHint,
  HostRemoteToggles,
  HostSeriesRange,
  HostServerGivenName,
} from './hosts.js';
import {
  HostBackups,
  HostBanner,
  HostCluster,
  HostDisk,
  HostGuest,
  HostHealth,
  HostLive,
  HostPlatformWorkload,
  HostSensor,
  HostServerInfo,
  HostStorage,
  HostVirtualization,
} from './hosts-detail.js';
import { Id, N, OptS } from './hosts-fields.js';
import {
  HostIncusDetail,
  HostLibvirtDetail,
  HostMacosDetail,
  HostUnraidDetail,
  HostWindowsDetail,
} from './hosts-platforms.js';
import { ThingUptime } from './incidents.js';
import { KeptQuiet } from './quiet.js';

/* On-request disk usage breakdown ------------------------------------------------------------------- */

/** One recognised bucket in an on-request disk usage breakdown (container images, journal, caches, VM disks…). */
export const HostDiskUsageCategory = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(120),
  bytes: z.number().nonnegative(),
  reclaimableBytes: z.number().nonnegative().optional(),
  detail: z.string().max(200).optional(),
});
export type HostDiskUsageCategory = z.infer<typeof HostDiskUsageCategory>;

/** One large directory in an on-request disk usage breakdown. */
export const HostDiskUsageFolder = z.object({
  path: z.string().min(1).max(512),
  bytes: z.number().nonnegative(),
  partial: z.boolean().optional(),
});
export type HostDiskUsageFolder = z.infer<typeof HostDiskUsageFolder>;

/** One on-request breakdown of what fills a mounted filesystem on a server. */
export const HostDiskUsage = z.object({
  mount: z.string().min(1).max(512),
  fsType: z.string().max(64).optional(),
  device: z.string().max(256).optional(),
  measuredAt: Timestamp,
  durationMs: z.number().nonnegative().optional(),
  totalBytes: z.number().nonnegative(),
  usedBytes: z.number().nonnegative(),
  partial: z.boolean().optional(),
  skippedSpunDown: z.array(z.string()).optional(),
  categories: z.array(HostDiskUsageCategory),
  folders: z.array(HostDiskUsageFolder),
  /** False when skipped without measuring (`spun_down` when a disk is asleep, `standby_unknown` when sleep state can’t be checked). */
  ok: z.boolean().optional(),
  code: z.string().max(64).optional(),
  message: z.string().max(500).optional(),
});
export type HostDiskUsage = z.infer<typeof HostDiskUsage>;

/** `hosts.diskUsage` body: which mount to inspect and optional safety bounds. */
export const HostDiskUsageBody = z.object({
  mount: z.string().min(1).max(512).optional(),
  maxDepth: z.number().int().min(1).max(12).optional(),
  timeoutS: z.number().int().min(1).max(45).optional(),
});
export type HostDiskUsageBody = z.infer<typeof HostDiskUsageBody>;

/**
 * `hosts.getServer`: everything on a server's page (mock 2): Summary, Guests, Storage, Sensors, Backups, System.
 * `workloads` on standard hosts; `proxmox` on Proxmox nodes; `incus` on Incus hosts and `unraid` on unRAID servers
 * (0.83, CT-364, CT-365); `libvirt` wherever libvirt runs (0.84, CT-370); `macos` on a Mac.
 */
export const HostServerDetail = z.object({
  asOf: Timestamp,
  server: HostServerInfo,
  live: HostLive.nullable(),
  banner: HostBanner.nullable(),
  sensors: z.array(HostSensor),
  disks: z.array(HostDisk),
  virtualization: HostVirtualization.nullable(),
  hints: z.array(HostHint),
  alerts: z.array(HostAlert).optional(),
  health: HostHealth.optional(),
  /** Recent on-request disk usage breakdowns (measured within 24 hours), newest first. */
  diskUsage: z.array(HostDiskUsage).optional(),
  /**
   * The platforms the host runs (a Docker host has only `docker`). A partial record (0.80.2, CT-351): Zod 4's `z.record`
   * over an enum requires every key, which refused every normal host's page.
   */
  workloads: z.partialRecord(z.enum(['docker', 'incus', 'libvirt']), HostPlatformWorkload).optional(),
  proxmox: z
    .object({
      cluster: HostCluster.nullable(),
      storages: z.array(HostStorage),
      backups: HostBackups.nullable(),
      guests: z.object({ vm: HostPlatformWorkload.optional(), container: HostPlatformWorkload.optional() }),
    })
    .optional(),
  /** Incus's own objects (0.83, CT-364): on an Incus host (and on any host whose agent reports Incus). */
  incus: HostIncusDetail.optional(),
  /** unRAID's own objects (0.83, CT-365): on an unRAID server. */
  unraid: HostUnraidDetail.optional(),
  /** libvirt's objects (0.84, CT-370): on every host that runs libvirt, whatever its kind (an unRAID server too). */
  libvirt: HostLibvirtDetail.optional(),
  /** A Mac's own facts, its screen and its helper: on a Mac. */
  macos: HostMacosDetail.optional(),
  /** A Windows PC's own facts and protection: on a Windows PC (a session at `WINDOWS_MINOR` or later). */
  windows: HostWindowsDetail.optional(),
  /**
   * Its week in one line (session minor 9), from its offline alerts and Whombat's
   * incidents: “Up 99.6 % this week · down 3 times, 41 min”. Absent: Whombat has nothing to tell.
   */
  uptime: ThingUptime.optional(),
  /**
   * Kept quiet until a time: the page draws its words with End now when
   * `canEnd`; its alerts are muted by a maintenance window meanwhile.
   */
  keptQuiet: KeptQuiet.optional(),
});
export type HostServerDetail = z.infer<typeof HostServerDetail>;

/** `hosts.listGuests`: guests of the fleet or of one server, with the filter counts. */
export const HostGuestPage = z.object({
  guests: z.array(HostGuest),
  total: z.number().int(),
  nextCursor: z.string().nullable(),
  counts: z
    .object({ all: z.number(), running: z.number(), stopped: z.number(), unhealthy: z.number() })
    .optional(),
  platforms: z.record(z.string(), z.number()).optional(),
  tags: z.record(z.string(), z.number()).optional(),
});
export type HostGuestPage = z.infer<typeof HostGuestPage>;

/* Metrics ----------------------------------------------------------------------------------------- */

/**
 * A server's or guest's history: `timestamps` and each series (`cpu_pct`, `mem_pct`, `temp_max_c`, `net_rx_mbps`,
 * `net_tx_mbps`, `disk.<entity>.used_pct`, …) point for point; null for a gap.
 */
export const HostSeries = z.object({
  serverId: Id,
  guestId: Id.optional(),
  range: z.union([HostSeriesRange, z.literal('custom')]),
  stepSeconds: z.number().int().positive(),
  asOf: Timestamp,
  timestamps: z.array(Timestamp),
  series: z.record(z.string(), z.array(N)),
  summary: z
    .record(z.string(), z.object({ avg: N, max: N, maxAt: Timestamp.nullable() }).nullable())
    .optional(),
});
export type HostSeries = z.infer<typeof HostSeries>;

/* Settings ---------------------------------------------------------------------------------------- */

/**
 * Why a server's agent can or can't take a signed update (0.99, CT-510; Whombat agent-updates.md AU-07, AU-08), as the
 * hosts service says it: `no_build` (no signed agent build on this Whombat), `not_connected`, `up_to_date`, `no_key`
 * (the agent was built without the update key: it needs one more install), `other_key` (built with another key: the
 * same), `turned_off` (the server's own `[update] allow = false`), `newer_running` (it runs a newer version than the
 * build, never downgraded). The hosts service's English `reason` comes beside it.
 */
export const HOST_AGENT_UPDATE_REASON_CODES = [
  'no_build',
  'not_connected',
  'up_to_date',
  'no_key',
  'other_key',
  'turned_off',
  'newer_running',
] as const;
export const HostAgentUpdateReasonCode = z.enum(HOST_AGENT_UPDATE_REASON_CODES);
export type HostAgentUpdateReasonCode = z.infer<typeof HostAgentUpdateReasonCode>;

/**
 * An agent update's state (CT-511): `updating` (rolling out now), `failed` (the last try failed; not tried again for
 * that version until Try again or a newer version), `waiting` (busy, see `waitingFor`; tried again at the next round,
 * AU-04), `halted` (a new version didn't come back on some server, so automatic updates to it stopped everywhere,
 * AU-05).
 */
export const HOST_AGENT_UPDATE_STATES = ['updating', 'failed', 'waiting', 'halted'] as const;
export const HostAgentUpdateState = z.enum(HOST_AGENT_UPDATE_STATES);
export type HostAgentUpdateState = z.infer<typeof HostAgentUpdateState>;

/** What a `waiting` update waits for (CT-511, AU-04): a package task, an open console or shell, a task in the agent. */
export const HOST_AGENT_UPDATE_WAITS = ['packages', 'console', 'task'] as const;
export const HostAgentUpdateWait = z.enum(HOST_AGENT_UPDATE_WAITS);
export type HostAgentUpdateWait = z.infer<typeof HostAgentUpdateWait>;

/**
 * `HostServerSettings.agent.update`: whether the server's agent can be updated and how its update goes (CT-511). Optional,
 * as far as the hosts service says them: `reasonCode`; `auto` (the automatic round would take this server);
 * `waitingFor` (with `state: waiting`); `failedVersion` (the version that failed here); `updatedAt` (its last
 * successful update); `canInstall` (AU-07: it needs one more install and Whombat may run it as root there, so
 * `hosts.updateAgent` does that install).
 */
export const HostAgentUpdate = z.object({
  available: z.boolean(),
  version: z.string().optional(),
  reason: z.string().optional(),
  reasonCode: HostAgentUpdateReasonCode.optional(),
  auto: z.boolean().optional(),
  state: HostAgentUpdateState.optional(),
  waitingFor: HostAgentUpdateWait.optional(),
  message: z.string().optional(),
  failedVersion: z.string().optional(),
  updatedAt: Timestamp.optional(),
  canInstall: z.boolean().optional(),
});
export type HostAgentUpdate = z.infer<typeof HostAgentUpdate>;

export const HostServerSettings = z.object({
  id: Id,
  /** The name a person gave it (kept by Whombat); null when it goes by its id. */
  name: z.string().max(HOST_SERVER_NAME_MAX).nullable().optional(),
  group: z.string(),
  location: z.string().nullable(),
  remoteControl: HostRemoteToggles,
  agentPolicy: HostRemoteToggles,
  /** Whether Whombat asks before its risky calls here (0.86, CT-380; SA-01, kept by Whombat); absent is `risky`. */
  asksFirst: HostAsksFirst.optional(),
  /** `''` = detected automatically, `'-'` = none, else a server id. */
  parent: z.string().optional(),
  detectedParent: OptS,
  agent: z
    .object({
      version: z.string().nullable(),
      arch: z.string().optional(),
      install: OptS,
      certExpiresAt: Timestamp.nullable().optional(),
      update: HostAgentUpdate.optional(),
    })
    .optional(),
});
export type HostServerSettings = z.infer<typeof HostServerSettings>;

/**
 * `hosts.agentSettings` (0.99, CT-512; AU-06): “Keep server agents up to date”, kept by the hosts service, on by
 * default. `halted`: automatic updates stopped because a new version didn't come back on a server (AU-05); Update now on
 * any server clears it.
 */
export const HostAgentSettings = z.object({
  autoUpdate: z.boolean(),
  halted: z.boolean(),
});
export type HostAgentSettings = z.infer<typeof HostAgentSettings>;

/** `hosts.updateAgentSettings`'s body (owners). Off, nothing updates by itself; Update now still works. */
export const HostAgentSettingsPatch = z.object({ autoUpdate: z.boolean() });
export type HostAgentSettingsPatch = z.infer<typeof HostAgentSettingsPatch>;

/**
 * `hosts.updateAgent`'s answer (CT-513): `updating` (a signed update is rolling out; it clears the server's failed mark
 * and the halt) or `installing` (AU-07, the one last install, run as root on a server with `canInstall`). How it ends
 * comes with the server's settings (`agent.update`).
 */
export const HOST_AGENT_UPDATE_STARTS = ['updating', 'installing'] as const;
export const HostAgentUpdateAccepted = z.object({ state: z.enum(HOST_AGENT_UPDATE_STARTS) });
export type HostAgentUpdateAccepted = z.infer<typeof HostAgentUpdateAccepted>;

export const HostServerSettingsPatch = z.object({
  group: z.string().trim().min(1).max(63).optional(),
  location: z.string().max(120).optional(),
  parent: z.string().max(63).optional(),
  remoteControl: HostRemoteToggles.partial().optional(),
  /** Owners only (0.86, CT-380; SA-05); a body with only this doesn't reach the hosts service. */
  asksFirst: HostAsksFirst.optional(),
  /** The name it goes by (kept by Whombat, as `asksFirst`); null puts its id back. */
  name: HostServerGivenName.nullable().optional(),
});
export type HostServerSettingsPatch = z.infer<typeof HostServerSettingsPatch>;

/* Maintenance and checks -------------------------------------------------------------------------- */

export const HostMaintenance = z.object({
  id: Id,
  scope: z.enum(['server', 'group', 'all']),
  target: z.string(),
  startsAt: Timestamp,
  endsAt: Timestamp.nullable(),
  /** Weekly windows: 0 = Sunday. Empty for one-off windows. */
  weekdays: z.array(z.number().int().min(0).max(6)),
  startTime: z.string(),
  durationMin: z.number().int(),
  tz: z.string(),
  note: z.string(),
  createdBy: z.string(),
  createdAt: Timestamp,
  active: z.boolean(),
  activeUntil: Timestamp.nullable(),
  nextStart: Timestamp.nullable(),
});
export type HostMaintenance = z.infer<typeof HostMaintenance>;

export const HostMaintenanceCreate = z.object({
  scope: z.enum(['server', 'group', 'all']),
  target: z.string().max(120).optional(),
  startsAt: Timestamp.optional(),
  endsAt: Timestamp.optional(),
  durationMin: z.number().int().min(1).max(525_600).optional(),
  weekdays: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  startTime: z
    .string()
    .regex(/^\d{2}:\d{2}$/)
    .optional(),
  tz: z.string().max(64).optional(),
  note: z.string().max(256).optional(),
});
export type HostMaintenanceCreate = z.infer<typeof HostMaintenanceCreate>;

export const HostCheckKind = z.enum(['http', 'tcp', 'ping', 'dns', 'heartbeat']);
export type HostCheckKind = z.infer<typeof HostCheckKind>;

export const HostCheckOptions = z.object({
  expectStatus: z.string().optional(),
  keyword: z.string().optional(),
  tls: z.boolean().optional(),
  insecure: z.boolean().optional(),
  dnsType: z.string().optional(),
  dnsServer: z.string().optional(),
  expect: z.string().optional(),
  certWarnDays: z.number().int().optional(),
});

/** An uptime or heartbeat check the hub (or a server's agent) runs. */
export const HostCheck = z.object({
  id: Id,
  name: z.string(),
  kind: HostCheckKind,
  target: z.string(),
  /** `hub` or a server id. */
  runner: z.string(),
  intervalS: z.number().int(),
  timeoutS: z.number().int(),
  graceS: z.number().int(),
  options: HostCheckOptions,
  enabled: z.boolean(),
  owner: z.string().max(160).optional(),
  stale: z.boolean().optional(),
  status: z.enum(['up', 'down', 'pending', 'disabled']),
  since: Timestamp.nullable(),
  last: z
    .object({
      at: Timestamp,
      ok: z.boolean(),
      latencyMs: N,
      error: z.string().optional(),
      statusCode: z.number().optional(),
      certNotAfter: z.string().optional(),
      answer: z.array(z.string()).optional(),
    })
    .nullable(),
  lastPing: Timestamp.nullable(),
  uptime24h: N,
  latency24h: z.array(N),
  /** Heartbeat checks, owners only. */
  pingUrl: z.string().nullable(),
  createdBy: z.string(),
});
export type HostCheck = z.infer<typeof HostCheck>;

export const HostCheckInput = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  kind: HostCheckKind.optional(),
  target: z.string().max(500).optional(),
  runner: z.string().max(63).optional(),
  intervalS: z.number().int().min(10).max(86_400).optional(),
  timeoutS: z.number().int().min(1).max(120).optional(),
  graceS: z.number().int().min(0).max(86_400).optional(),
  options: HostCheckOptions.optional(),
  enabled: z.boolean().optional(),
});
export type HostCheckInput = z.infer<typeof HostCheckInput>;
