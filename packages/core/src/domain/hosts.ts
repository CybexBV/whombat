/**
 * Servers from the hosts service (Rackoon folded in; Whombat one-whombat.md ONE-11…ONE-15, contracts 0.80.0, CT-339).
 * The hosts service (`whombat-hosts`, headless) speaks snake_case JSON over its Unix socket
 * (`hosts/web/src/api/types.ts`, `docs/CONTRACT.md`, `docs/REST-API.md`, `docs/MANAGE.md`); the Whombat server
 * maps it to these camelCase `Host*` shapes for its REST API, Home and the Servers tools. Rarely used nested parts are
 * typed but optional, so a hub that leaves them out still parses. Ids are the hub's: a server id (`pve-02`), a guest id
 * `<platform>:<id>` (`pve:101`, `docker:pihole`, `incus:web`), an alert id (`al_…`), a Proxmox UPID for tasks.
 *
 * This file holds the enums, remote control, the fleet, alerts and the service's status; the other `hosts-*.ts` files
 * hold the rest, one part each (a server's detail, platforms, settings, enrolment, actions, a Mac's screen, the manage requests).
 */

import { z } from 'zod';
import { coreTranslator, coreWords } from '../i18n/catalog.js';
import { Timestamp } from './common.js';
import { Id, N, OptN, OptS } from './hosts-fields.js';
import { NoticeQuiet } from './quiet.js';

/* Enums ------------------------------------------------------------------------------------------- */

export const HostSeriesRange = z.enum(['1h', '6h', '24h', '7d', '30d', '90d']);
export type HostSeriesRange = z.infer<typeof HostSeriesRange>;
export const HOST_SERIES_RANGES = HostSeriesRange.options;

/**
 * A server's status as Whombat shows it (CT-339): `ok`, `warn` (the hub's `warning`, or open warning alerts), `bad`
 * (open critical alerts), `offline`, `pending` (enrolled, its agent never reported).
 */
export const HostServerStatus = z.enum(['ok', 'warn', 'bad', 'offline', 'pending']);
export type HostServerStatus = z.infer<typeof HostServerStatus>;

export const HostSeverity = z.enum(['critical', 'warning']);
export type HostSeverity = z.infer<typeof HostSeverity>;
export const HostGuestState = z.enum(['running', 'stopped', 'unhealthy', 'paused']);
export type HostGuestState = z.infer<typeof HostGuestState>;
export const HostPlatform = z.enum(['docker', 'incus', 'libvirt', 'pve']);
export type HostPlatform = z.infer<typeof HostPlatform>;
export const HostStack = z.enum(['incus', 'libvirt', 'proxmox']);
export const HostGuestKind = z.enum(['vm', 'container']);
export type HostGuestKind = z.infer<typeof HostGuestKind>;
/** `logs`: read-only (Docker logs, the host's journal). SPICE is never served by Whombat (ONE-13). */
export const HostConsoleProtocol = z.enum(['vnc', 'spice', 'serial', 'shell', 'tty', 'logs']);
export type HostConsoleProtocol = z.infer<typeof HostConsoleProtocol>;
/**
 * Which page a server gets: `proxmox` (cluster, storages, backups, VMs and containers) or `standard`; since 0.83
 * (CT-363, Whombat incus-unraid.md IU-03) `incus` (Incus without Proxmox VE or unRAID: projects, pools, images,
 * profiles, networks) and `unraid` (array, parity, pools, shares, plugins); since 0.84 (CT-369, IU-13) `libvirt`
 * (“QEMU/KVM”: libvirt without Proxmox VE, unRAID or Incus; pools, networks, ISO images); `macos` a Mac (Whombat
 * macos-servers.md: its own facts, the screen and the helper, `HostServerDetail.macos`); `windows` a Windows PC (Whombat
 * windows-servers.md: its version, protection and BitLocker, `HostServerDetail.windows`; sent only to a session at
 * `WINDOWS_MINOR` or later, an older one sees `standard`). The hub picks Proxmox VE > unRAID > Incus > libvirt >
 * standard on Linux, `macos` for every Mac and `windows` for every Windows PC. A client maps a value it doesn't know to
 * `standard`.
 */
export const HostServerPlatform = z.enum([
  'proxmox',
  'standard',
  'incus',
  'unraid',
  'libvirt',
  'macos',
  'windows',
]);
export type HostServerPlatform = z.infer<typeof HostServerPlatform>;

/**
 * The family of a server's operating system (Whombat macos-servers.md, windows-servers.md): what its agent runs on.
 * Absent is `linux` (every agent before Macs). `windows` only to a session at `WINDOWS_MINOR` or later.
 */
export const HostOsFamily = z.enum(['linux', 'macos', 'windows']);
export type HostOsFamily = z.infer<typeof HostOsFamily>;

/* Remote control ---------------------------------------------------------------------------------- */

/** What may be done on a server: the hub's switches and the agent's, combined, with reasons when off. */
export const HostRemoteControl = z.object({
  console: z.boolean(),
  power: z.boolean(),
  agentConsole: z.boolean().optional(),
  agentPower: z.boolean().optional(),
  consoleReason: OptS,
  powerReason: OptS,
  hostShell: z.boolean().optional(),
  hostPower: z.boolean().optional(),
  agentHostShell: z.boolean().optional(),
  agentHostPower: z.boolean().optional(),
  hostShellReason: OptS,
  hostPowerReason: OptS,
  manage: z.boolean().optional(),
  agentManage: z.boolean().optional(),
  manageReason: OptS,
  diagnose: z.boolean().optional(),
  agentDiagnose: z.boolean().optional(),
  diagnoseReason: OptS,
});
export type HostRemoteControl = z.infer<typeof HostRemoteControl>;

/** The hub's switches for a server (Settings), or the agent's policy. */
export const HostRemoteToggles = z.object({
  console: z.boolean(),
  power: z.boolean(),
  hostShell: z.boolean().optional(),
  hostPower: z.boolean().optional(),
  manage: z.boolean().optional(),
  diagnose: z.boolean().optional(),
});
export type HostRemoteToggles = z.infer<typeof HostRemoteToggles>;

/**
 * Whether Whombat asks a person before its risky calls on a server (0.86, CT-380; Whombat server-asks.md SA-01…SA-03):
 * `never` (the default: Whombat acts on its own there, but for `server_power` and installing updates with
 * `server_update` on the server this Whombat runs on) or `risky` (the Servers catalog's sensitive tools and
 * `SERVERS_SENSITIVE` rules ask). Kept by Whombat, not by the hosts service; the person changes it
 * (`hosts.updateServer`).
 */
export const HOST_ASKS_FIRST = ['risky', 'never'] as const;
export const HostAsksFirst = z.enum(HOST_ASKS_FIRST);
export type HostAsksFirst = z.infer<typeof HostAsksFirst>;
export const HOST_ASKS_FIRST_DEFAULT: HostAsksFirst = 'never';

/**
 * The words of the servers' “Ask me first · Go ahead” (SA-08; since 0.98 they name updates, SWU-09, CT-504), the same
 * three words as everything else the assistant may do (settings-groups.md): the label asks the question
 * and the choices answer it, so no choice contradicts the label. `server` is the server's name; `self` it runs this
 * Whombat.
 */
/** A server's “ask me first” switch and its confirmation, in a locale. */
export function hostAsksFirstWords(locale?: string | null) {
  const tr = coreTranslator(locale);
  return {
    label: tr.t('host.asksFirst.label'),
    /** The same question with the server's name, for screen readers and lists of servers. */
    labelOn: (server: string) => tr.t('host.asksFirst.labelOn', { server }),
    choices: {
      risky: tr.t('host.asksFirst.choices.risky'),
      never: tr.t('host.asksFirst.choices.never'),
    } as Record<HostAsksFirst, string>,
    hint: {
      risky: tr.t('host.asksFirst.hint.risky'),
      never: tr.t('host.asksFirst.hint.never'),
    } as Record<HostAsksFirst, string>,
    selfNote: (server: string) => tr.t('host.asksFirst.selfNote', { server }),
    confirmTitle: (server: string) => tr.t('host.asksFirst.confirmTitle', { server }),
    confirmBody: (server: string) => tr.t('host.asksFirst.confirmBody', { server }),
    confirm: tr.t('host.asksFirst.confirm'),
    /** The toast after a change: “The Titan: Whombat goes ahead without asking.” */
    changed: (server: string, asks: HostAsksFirst) =>
      tr.t(asks === 'never' ? 'host.asksFirst.changedNever' : 'host.asksFirst.changedRisky', { server }),
  };
}

export const HOST_ASKS_FIRST_WORDS = hostAsksFirstWords('en');

/**
 * Whether the Servers catalog's sensitive rules apply to a call on a server (SA-03, SA-06): always on `risky`; on
 * `never` only for `server_power` and `server_update` on the server this Whombat runs on (SWU-08, CT-504: an upgrade
 * there can restart Whombat's own database). `server_update`'s rule asks only for `install`, so Check never asks.
 * `app_update` with `ask: true` asks everywhere too.
 */
export function serverAsksApply(
  tool: string,
  server: { asksFirst?: HostAsksFirst | null; hostsThisWhombat?: boolean },
  args?: Readonly<Record<string, unknown>>,
): boolean {
  if ((server.asksFirst ?? HOST_ASKS_FIRST_DEFAULT) !== 'never') return true;
  // An app update that must ask (a database, a new major version) or that someone started with Update asks on every
  // server (app-updates.md): `ask: true`.
  if (tool === 'app_update' && args?.ask === true) return true;
  return (tool === 'server_power' || tool === 'server_update') && server.hostsThisWhombat === true;
}

export const HostMaintenanceInfo = z.object({ id: Id, until: Timestamp, note: z.string() });

/* Fleet ------------------------------------------------------------------------------------------- */

export const HostCpu = z.object({ model: z.string(), cores: z.number().int(), threads: z.number().int() });
export type HostCpu = z.infer<typeof HostCpu>;

/** Guests running and in total on one platform of a server (`pve` VMs and containers count together). */
export const HostGuestCount = z.object({
  platform: HostPlatform,
  running: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  unhealthy: z.number().int().nonnegative().optional(),
});
export type HostGuestCount = z.infer<typeof HostGuestCount>;

/** The points of `HostServer.cpu24h`: 24 hours in 30-minute buckets, oldest first. */
export const HOST_CPU24H_POINTS = 48;

/**
 * The name a person gave a server (“The Titan” for `the-titan`), kept by Whombat: what every screen and message calls
 * it, while links, tools and the hosts service keep the id. One line of 1 to 60 characters, spaces allowed.
 */
export const HOST_SERVER_NAME_MAX = 60;
export const HostServerGivenName = z
  .string()
  .trim()
  .min(1, 'Give it a name.')
  .max(HOST_SERVER_NAME_MAX, `At most ${HOST_SERVER_NAME_MAX} characters.`)
  .regex(/^[^\p{Cc}]+$/u, 'One line, without tabs.');

/** A row of the servers table (Home's Servers card, the fleet). */
export const HostServer = z.object({
  id: Id,
  /** The name shown: the name a person gave it, else its host name's capitals (“BlackBox”), else the id. */
  name: z.string().min(1).max(120),
  group: z.string().max(120),
  status: HostServerStatus,
  statusNote: OptS,
  platform: HostServerPlatform,
  /** “Proxmox VE 9.0.10”, “Debian GNU/Linux 13”, “macOS 27.2.1”; null before the agent reported. */
  os: z.string().nullable(),
  /** What its agent runs on; absent: Linux. */
  osFamily: HostOsFamily.optional(),
  cpu: HostCpu.nullable(),
  uptimeS: OptN,
  cpuPct: N,
  memory: z.object({ usedPct: N, usedGb: OptN, totalGb: N }),
  storage: z.object({ usedPct: N, usedTb: OptN, capacityTb: N }),
  /** The hottest sensor against its limit (85 °C when the hub has none). */
  temperature: z.object({ maxC: N, limitC: N }).nullable(),
  diskWearMaxPct: OptN,
  guests: z.array(HostGuestCount).max(8),
  agent: z.object({ version: z.string().nullable(), connected: z.boolean() }),
  lastSeen: Timestamp.nullable(),
  cpu24h: z.array(N).max(HOST_CPU24H_POINTS),
  remoteControl: HostRemoteControl,
  alerts: z
    .object({ critical: z.number().int().nonnegative(), warning: z.number().int().nonnegative() })
    .optional(),
  maintenance: HostMaintenanceInfo.nullable().optional(),
  /** The enrolled server this one runs on. */
  parent: OptS,
  /** One of its guests is this Whombat itself (0.83, CT-363; IU-02); only when true. */
  hostsThisWhombat: z.boolean().optional(),
  /** Whether Whombat asks before its risky calls here (0.86, CT-380; SA-01); absent is `risky`. */
  asksFirst: HostAsksFirst.optional(),
});
export type HostServer = z.infer<typeof HostServer>;

export const HostFleetKpis = z.object({
  serversOnline: z.number().int(),
  serversTotal: z.number().int(),
  cpuAvgPct: N,
  memoryPct: N,
  memoryUsedGb: z.number(),
  memoryTotalGb: z.number(),
  storageUsedTb: z.number(),
  storageTotalTb: z.number(),
  storagePct: N,
  disksOver75Wear: z.number().int(),
  openAlerts: z.number().int(),
  openAlertsCritical: z.number().int(),
  openAlertsWarning: z.number().int(),
  openAlertsAttention: z.number().int().optional(),
});
export type HostFleetKpis = z.infer<typeof HostFleetKpis>;

/* Alerts and hints -------------------------------------------------------------------------------- */

export const HostAlertAck = z.object({
  at: Timestamp,
  by: z.string(),
  note: z.string(),
  /** A snooze: the acknowledgement lapses then. */
  until: Timestamp.nullable(),
});
export type HostAlertAck = z.infer<typeof HostAlertAck>;

/** Whombat's history read of the hub's alert list over its socket. */
export const HostAlertOverlapQuery = z.object({
  state: z.literal('all'),
  server: Id.optional(),
  rule: z.string().optional(),
  overlaps_since: Timestamp,
  limit: z.number().int().min(1).max(1000),
});

export const HostAlert = z.object({
  id: Id,
  /** Null for hub-level alerts (checks). */
  serverId: z.string().nullable(),
  severity: HostSeverity,
  title: z.string(),
  detail: z.string(),
  openedAt: Timestamp,
  rule: z.string(),
  state: z.enum(['open', 'resolved']),
  resolvedAt: Timestamp.nullable().optional(),
  /** The server page's section (`storage`, `sensors`, `guests`), without `#`. */
  section: OptS,
  acknowledged: HostAlertAck.nullable().optional(),
  /** The server is in maintenance. */
  muted: z.boolean().optional(),
  /** The server it runs on is offline (the cause). */
  suppressedBy: OptS,
  /** Open and none of the above: counts in the Watch badge. */
  attention: z.boolean(),
  /**
   * What it is about within the server (0.122, CT-1066; Whombat quiet-notices.md QN-03, QN-23): the disk, mount, pool,
   * sensor, guest or check (`fs:/mnt/data`, `pool:tank`, `pve/101`, `check:<id>`; `host` for the server itself), as the
   * hosts service names it. Absent: the hosts service didn't say.
   */
  entity: z.string().max(200).optional(),
  /**
   * The hosts service's key of the condition, `<rule>:<entity>` (0.122, CT-1066): the same while it recurs, unlike `id`,
   * which is new each time it opens. Absent: the hosts service didn't say.
   */
  key: z.string().max(300).optional(),
  /**
   * Quiet (0.122, CT-1068; QN-14, QN-23): the runtime's reading of the hosts service's acknowledgement — ignored until it
   * resolves (“until it’s back online”) or snoozed (“until tomorrow 09:00”), by the person who did it. Drawn greyed at
   * the bottom of Worth a look; absent while it asks for attention.
   */
  quiet: NoticeQuiet.optional(),
});
export type HostAlert = z.infer<typeof HostAlert>;

/** A condition worth watching that is not (yet) an alert (`sensor.near_limit`, `disk.wear`, `agent.outdated`, …). */
export const HostHint = z.object({
  serverId: Id,
  kind: z.string(),
  severity: z.enum(['warning', 'info']),
  entity: z.string(),
  title: z.string(),
  detail: z.string(),
  section: z.string(),
  /**
   * The hint's stable id on its server, `<kind>:<entity>` (0.122, CT-1066; QN-23): what Whombat quiets it by. Absent:
   * Whombat joins `kind` and `entity` the same way.
   */
  id: z.string().max(200).optional(),
  /**
   * Quiet in Whombat (0.122, CT-1068; QN-23): ignored or snoozed, from the runtime's own store. A hint whose check is
   * switched off for the server or its item is left out altogether. Absent: not quiet.
   */
  quiet: NoticeQuiet.optional(),
});
export type HostHint = z.infer<typeof HostHint>;

/** `hosts.fleet`. */
export const HostFleet = z.object({
  asOf: Timestamp,
  groups: z.array(z.object({ name: z.string(), count: z.number().int() })),
  kpis: HostFleetKpis,
  servers: z.array(HostServer),
  alerts: z.array(HostAlert),
  hints: z.array(HostHint),
  agentsConnected: z.number().int(),
  pendingEnrollments: z.number().int(),
});
export type HostFleet = z.infer<typeof HostFleet>;

/* The service ------------------------------------------------------------------------------------- */

/**
 * `hosts.status`: whether this Whombat runs the hosts service and it answers. `present` false: no service here
 * (a development stack without it, a production image) and every other `hosts.*` route answers `unavailable`.
 */
export const HostsStatus = z.object({
  present: z.boolean(),
  healthy: z.boolean(),
  version: z.string().optional(),
  /** Why not healthy, in plain words. */
  reason: z.string().max(200).optional(),
  /** Where agents dial in (`wss://10.100.1.5:8443`), for Add a server. */
  agentUrl: z.string().max(300).optional(),
  servers: z.number().int().nonnegative().optional(),
});
export type HostsStatus = z.infer<typeof HostsStatus>;

const HOST_STATUS_LABELS_KEYS = ['ok', 'warn', 'bad', 'offline', 'pending'] as const;

/** A server's page words (mock 2). */
export function hostStatusLabels(
  locale?: string | null,
): Readonly<Record<(typeof HOST_STATUS_LABELS_KEYS)[number], string>> {
  return coreWords(locale, 'host.status', HOST_STATUS_LABELS_KEYS);
}

export const HOST_STATUS_LABELS: Record<HostServerStatus, string> = hostStatusLabels('en');
