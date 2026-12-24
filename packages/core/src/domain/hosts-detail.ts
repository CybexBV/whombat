/** Servers from the hosts service: a server's detail and its guests (`hosts.ts` has the overview). */

import { z } from 'zod';
import { HostAppResult, HostGuestApp } from './app-updates.js';
import { Timestamp } from './common.js';
import {
  HostAsksFirst,
  HostConsoleProtocol,
  HostCpu,
  HostGuestKind,
  HostGuestState,
  HostMaintenanceInfo,
  HostOsFamily,
  HostPlatform,
  HostRemoteControl,
  HostServerPlatform,
  HostServerStatus,
  HostSeverity,
  HostStack,
} from './hosts.js';
import { Id, N, OptN, OptS } from './hosts-fields.js';
import { RestoreTestResult } from './protected.js';

/** A read-only inventory from the hosts service. Even the package database can be controlled by the image. */
const PackageName = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9+_.:-]*$/);
const PackageVersion = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9+_.:~-]*$/);
export const HostContainerPackages = z.object({
  kind: z.literal('container-packages'),
  as_of: Timestamp,
  guest: z
    .string()
    .max(160)
    .regex(/^docker:[A-Za-z0-9][A-Za-z0-9_.-]*$/),
  container_id: z.string().regex(/^[a-f0-9]{64}$/),
  image_id: z.string().regex(/^sha256:[a-f0-9]{64}$/),
  os_id: z.enum(['debian', 'ubuntu', 'alpine']),
  os_name: z.string().max(128),
  os_version: z
    .string()
    .max(24)
    .regex(/^\d+(?:\.\d+){0,2}$/),
  truncated: z.boolean(),
  items: z
    .array(
      z.object({
        name: PackageName,
        version: PackageVersion,
        source: PackageName.optional(),
        source_version: PackageVersion.optional(),
        vendor: z.string().max(256).optional(),
      }),
    )
    .min(1)
    .max(10_000),
});

/* Server detail ----------------------------------------------------------------------------------- */

export const HostCollector = z.object({ name: z.string(), ok: z.boolean(), error: OptS });

export const HostServerInfo = z.object({
  id: Id,
  /** The name a person gave it (kept by Whombat, `HostServerGivenName`); absent: it goes by its id. */
  name: z.string().min(1).max(120).optional(),
  group: z.string(),
  status: HostServerStatus,
  statusNote: OptS,
  roles: z.array(z.string()),
  os: z.object({ name: z.string(), version: z.string(), kernel: z.string() }).nullable(),
  /** What its agent runs on; absent: Linux. */
  osFamily: HostOsFamily.optional(),
  cpu: HostCpu.nullable(),
  memory: z.object({ totalGb: z.number(), type: z.string().nullable() }).nullable(),
  uptimeS: N,
  lastBoot: Timestamp.nullable(),
  address: z.string().nullable(),
  location: z.string().nullable(),
  agent: z.object({
    version: z.string().nullable(),
    lastSyncSAgo: N,
    connected: z.boolean().optional(),
    clockSkewS: OptN,
  }),
  platform: HostServerPlatform,
  remoteControl: HostRemoteControl,
  collectors: z.array(HostCollector).optional(),
  maintenance: HostMaintenanceInfo.nullable().optional(),
  parent: OptS,
  /** One of its guests is this Whombat itself (0.83, CT-363; IU-02); only when true. */
  hostsThisWhombat: z.boolean().optional(),
  /** Whether Whombat asks before its risky calls here (0.86, CT-380; SA-01); absent is `risky`. */
  asksFirst: HostAsksFirst.optional(),
});
export type HostServerInfo = z.infer<typeof HostServerInfo>;

export const HostLive = z.object({
  refreshIntervalS: z.number(),
  cpuPct: N,
  cpuUserPct: OptN,
  cpuSystemPct: OptN,
  cpuIowaitPct: OptN,
  loadAvg: z.array(z.number()).nullable().optional(),
  memPct: N,
  memUsedGb: N,
  memCacheGb: OptN,
  zfsArcGb: OptN,
  memFreeGb: OptN,
  swapUsedGb: OptN,
  swapTotalGb: OptN,
});
export type HostLive = z.infer<typeof HostLive>;

export const HostBanner = z.object({
  severity: HostSeverity,
  title: z.string(),
  detail: z.string(),
  section: z.string().nullable(),
  /**
   * The alert the banner shows (0.122, CT-1068): its rule and id, as the hosts service sends them (`rule`, `alert_id`),
   * so a client matches the banner to its alert by id, not by title. Absent: the hosts service didn't say.
   */
  rule: z.string().max(80).optional(),
  alertId: z.string().max(200).optional(),
});

export const HostSensor = z.object({
  id: Id,
  label: z.string(),
  group: z.string().optional(),
  source: z.string(),
  nowC: N,
  /** Max over the requested range. */
  maxC: N,
  limitC: N,
});
export type HostSensor = z.infer<typeof HostSensor>;

export const HostSmart = z.object({
  passed: z.boolean().nullable().optional(),
  reallocated: OptN,
  pending: OptN,
  uncorrectable: OptN,
  selfTest: z
    .object({ type: z.string(), result: z.string(), poh: z.number().optional() })
    .nullable()
    .optional(),
  errorLog: OptN,
  crcErrors: OptN,
  criticalWarning: OptN,
  sparePct: OptN,
  spareThreshold: OptN,
  mediaErrors: OptN,
  unsafeShutdowns: OptN,
  standby: z.boolean().optional(),
});

export const HostDiskIo = z.object({
  readMbs: z.number(),
  writeMbs: z.number(),
  utilPct: z.number(),
  awaitMs: z.number(),
});

/** A disk of a standard host or of a Proxmox node (pool instead of role). */
export const HostDisk = z.object({
  device: z.string(),
  type: z.enum(['nvme', 'hdd', 'ssd']).optional(),
  model: z.string(),
  role: z.string().optional(),
  pool: z.string().optional(),
  capacityGb: OptN,
  usedGb: OptN,
  wearPct: N,
  writtenTb: OptN,
  ratedTbw: OptN,
  tempC: N,
  powerOnHours: OptN,
  health: z.enum(['healthy', 'wear_high', 'failing']).optional(),
  healthReason: OptS,
  smart: HostSmart.optional(),
  io: HostDiskIo.nullable().optional(),
});
export type HostDisk = z.infer<typeof HostDisk>;

export const HostVirtualization = z.object({
  stacks: z.array(HostStack),
  capabilities: z
    .object({
      kvm: z.object({ enabled: z.boolean(), module: z.string().nullable(), device: z.string().nullable() }),
      cpuVirtualization: z.object({
        type: z.string().nullable(),
        flag: z.string().nullable(),
        nestedPaging: z.boolean(),
      }),
      iommu: z.object({ enabled: z.boolean(), groups: N, vfioPciDevices: N }),
      nested: z.object({ enabled: z.boolean(), moduleParam: z.string().nullable() }),
      hugepages: z
        .object({ reservedGb: z.number(), pageSize: z.string(), count: z.number() })
        .nullable()
        .optional(),
      ksm: z.object({ savedGb: z.number() }).nullable().optional(),
      ballooning: z
        .object({ state: z.string(), vmsActive: z.number().optional(), vmsTotal: z.number().optional() })
        .nullable()
        .optional(),
    })
    .optional(),
  allocation: z.object({
    vcpuAllocated: z.number(),
    hostThreads: z.number(),
    vcpuOvercommitRatio: z.number(),
    guestMemoryAssignedGb: z.number(),
    hostMemoryGb: z.number(),
    guestMemoryInUseGb: N,
    diskIoMbs: z.object({ total: z.number(), read: z.number(), write: z.number() }).nullable(),
    networkMbps: z.object({ total: z.number(), rx: z.number(), tx: z.number() }).nullable(),
  }),
});
export type HostVirtualization = z.infer<typeof HostVirtualization>;

/**
 * Installing a server's operating-system updates (0.98, CT-500; Whombat server-updates.md SWU-01…SWU-06): `check`
 * refreshes the package lists and reads the waiting updates again; `install` installs everything waiting, or only the
 * named packages. Each runs on the server as a task `pkg:<16 hex>` outside the agent, one at a time; neither ever
 * restarts the server, changes a repository or upgrades to a new release.
 */
export const HOST_PACKAGE_OPS = ['check', 'install'] as const;
export const HostPackageOp = z.enum(HOST_PACKAGE_OPS);
export type HostPackageOp = z.infer<typeof HostPackageOp>;

/** A package's name as `packages.install` takes it (CT-500): apt, dnf, yum, zypper and apk names, `pkg:arch` too. */
export const HOST_PACKAGE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9+._:@~-]{0,127}$/;
/** At most this many named packages in one Install. */
export const HOST_PACKAGES_MAX = 200;
export const HostPackageNames = z
  .array(z.string().regex(HOST_PACKAGE_NAME_PATTERN))
  .min(1)
  .max(HOST_PACKAGES_MAX);

/**
 * Why a package task ended early (CT-502; `HostTask.code`, `HostPackageLast.code`): `busy`, another program still held
 * the package lock after two minutes; `timeout`, it passed its limit (Check 10 minutes, Install 2 hours). Open on the
 * wire: a client shows the task's `message` for a code it doesn't know.
 */
export const HOST_PACKAGE_TASK_CODES = ['busy', 'timeout'] as const;

/** The package task running on a server (CT-501): Check or Install, since when; `hosts.getTask` with `platform: host`. */
export const HostPackageTask = z.object({
  id: z.string().min(1).max(500),
  op: HostPackageOp,
  startedAt: Timestamp,
});
export type HostPackageTask = z.infer<typeof HostPackageTask>;

/** How the last package task on a server ended (CT-501), kept across agent restarts. */
export const HostPackageLast = z.object({
  op: HostPackageOp,
  status: z.enum(['ok', 'failed']),
  finishedAt: Timestamp,
  /** How many packages Install installed; null for Check (and for an Install that stopped before it counted). */
  installed: z.number().int().nonnegative().nullable(),
  /** Why it failed, or on `ok` a warning in one sentence (SWU-06's Proxmox enterprise repository); null: none. */
  message: z.string().nullable(),
  /** Why it ended early (`HOST_PACKAGE_TASK_CODES`: `busy`, `timeout`); null otherwise (CT-502). */
  code: z.string().max(64).nullable(),
});
export type HostPackageLast = z.infer<typeof HostPackageLast>;

/** Updates, reboots, failed services, time, pressure. */
export const HostSystem = z.object({
  packageManager: z.string().nullable(),
  updates: N,
  securityUpdates: N,
  updatesCheckedAt: Timestamp.nullable(),
  updatesError: z.string().nullable(),
  rebootRequired: z.boolean(),
  rebootReason: z.string().nullable(),
  /** The package task running now, or null (0.98, CT-501); absent: the hosts service didn't say. */
  packageTask: HostPackageTask.nullable().optional(),
  /** How the last package task ended, or null when none ran (0.98, CT-501); absent: the hosts service didn't say. */
  packageLast: HostPackageLast.nullable().optional(),
  initSystem: z.string().nullable(),
  failedCount: z.number().int(),
  failedUnits: z.array(z.string()),
  timeSynced: z.boolean().nullable(),
  timeOffsetMs: N,
  timeSource: z.string().nullable(),
  oomKills: z.number().int(),
  processes: z.number().int(),
  stealPct: N,
  pressure: z
    .object({
      cpu: z.number(),
      memory: z.number(),
      memoryFull: z.number(),
      io: z.number(),
      ioFull: z.number(),
    })
    .nullable(),
});
export type HostSystem = z.infer<typeof HostSystem>;

export const HostNetIface = z.object({
  name: z.string(),
  kind: z.string(),
  up: z.boolean(),
  carrier: z.boolean(),
  speedMbps: N,
  mtu: N,
  addresses: z.array(z.string()),
  master: z.string().nullable(),
  members: z.array(z.string()),
  rxMbps: z.number(),
  txMbps: z.number(),
  errors: z.number(),
  drops: z.number(),
});

export const HostVolume = z.object({
  entity: z.string(),
  kind: z.enum(['fs', 'pool', 'storage']),
  label: z.string(),
  usedGb: z.number(),
  totalGb: z.number(),
  usedPct: z.number(),
  fullInDays: N,
  fsType: OptS,
  device: OptS,
  inodesPct: OptN,
  readOnly: z.boolean().optional(),
  remote: z.boolean().optional(),
  error: OptS,
  health: OptS,
  layout: OptS,
  scrub: z
    .object({ state: z.string(), end: z.string().nullable(), errors: z.number() })
    .nullable()
    .optional(),
  errors: z.object({ read: z.number(), write: z.number(), checksum: z.number() }).nullable().optional(),
  fragPct: OptN,
  faulted: z.array(z.string()).optional(),
  status: OptS,
});
export type HostVolume = z.infer<typeof HostVolume>;

/**
 * A Proxmox task, an Incus operation (`incus:<uuid>`; running ones and the last 48 hours since 0.83), an unRAID
 * command the agent runs (`unraid:<16 hex>`, 0.83, CT-365) or a libvirt job the agent runs (`libvirt:<16 hex>`: clone,
 * backup, restore, download, disk copy; 0.84, CT-370) — the server's Tasks — or a manage task's status with its log.
 * Since 0.98 (CT-501) also a package task on the server itself (`pkg:<16 hex>`, `platform: host`; Check is
 * `cancellable`, Install never), with `packages` once it ended.
 */
export const HostTask = z.object({
  id: z.string().min(1).max(500),
  type: z.string(),
  platform: z.string().optional(),
  guestId: OptS,
  node: z.string().optional(),
  user: OptS,
  started: Timestamp,
  ended: Timestamp.nullable().optional(),
  status: z.enum(['running', 'ok', 'warning', 'error']),
  message: z.string().optional(),
  log: z.array(z.string()).optional(),
  logNext: z.number().int().optional(),
  /** It can be stopped with `task.stop` (an Incus operation that says `may_cancel`; 0.83, CT-364). */
  cancellable: z.boolean().optional(),
  /**
   * A package task's outcome once it ended (0.98, CT-501): how many packages it installed (0 for Check), the ones the
   * package manager kept back, and a warning in one sentence (SWU-06), or null.
   */
  packages: z
    .object({
      installed: z.number().int().nonnegative(),
      keptBack: z.array(z.string()),
      warning: z.string().nullable(),
    })
    .optional(),
  /** Set only when a package task ended early (`HOST_PACKAGE_TASK_CODES`: `busy`, `timeout`; CT-502). */
  code: z.string().max(64).optional(),
  /** An app update's outcome per app once it ended (`app:<16 hex>`, `platform: host`; app-updates.md). */
  apps: z.array(HostAppResult).optional(),
});
export type HostTask = z.infer<typeof HostTask>;

/** The host health parts of a detail (Storage, Sensors, System tabs); each absent when the hosts service sends none. */
export const HostHealth = z.object({
  system: HostSystem.nullable().optional(),
  network: z.array(HostNetIface).optional(),
  volumes: z.array(HostVolume).optional(),
  arrays: z
    .array(
      z.object({
        name: z.string(),
        level: z.string(),
        state: z.string(),
        devices: z.number(),
        active: z.number(),
        members: z.array(z.string()),
        failed: z.array(z.string()),
        syncPct: N,
        sizeGb: N,
        lastCheck: z.string().nullable(),
        checkErrors: N,
      }),
    )
    .optional(),
  ups: z
    .array(
      z.object({
        name: z.string(),
        model: z.string().nullable(),
        status: z.string(),
        chargePct: N,
        runtimeS: N,
        loadPct: N,
      }),
    )
    .optional(),
  gpus: z
    .array(
      z.object({
        index: z.number(),
        name: z.string(),
        vendor: z.string(),
        utilPct: N,
        memUsedGb: N,
        memTotalGb: N,
        tempC: N,
        powerW: N,
      }),
    )
    .optional(),
  fans: z.array(z.object({ label: z.string(), source: z.string(), rpm: z.number(), minRpm: N })).optional(),
  tasks: z.array(HostTask).optional(),
  pveReplication: z
    .array(
      z.object({
        id: z.string(),
        guest: z.string(),
        target: z.string(),
        lastSync: z.string().nullable(),
        error: z.string().nullable(),
        fails: z.number(),
      }),
    )
    .optional(),
  ceph: z
    .object({ status: z.string(), summary: z.array(z.string()) })
    .nullable()
    .optional(),
});
export type HostHealth = z.infer<typeof HostHealth>;

/* Guests ------------------------------------------------------------------------------------------ */

export const HostGuestConsole = z.object({
  available: z.boolean(),
  protocols: z.array(HostConsoleProtocol).optional(),
  defaultProtocol: HostConsoleProtocol.optional(),
  resolution: OptS,
  /** Protocols the platform has but Whombat can't serve, with why. */
  unavailable: z.record(z.string(), z.string()).optional(),
});

/** A VM or container (`pve:101`, `incus:web`, `docker:pihole`, `libvirt:win11`). */
export const HostGuest = z.object({
  id: Id,
  serverId: Id,
  /** False when the server is offline (the guest comes from its last report). */
  serverOnline: z.boolean().optional(),
  name: z.string(),
  platform: HostPlatform,
  kind: HostGuestKind,
  image: z.string(),
  /** A container's image id (`sha256:…`), when its agent says it: a new image under the same tag has another. */
  imageId: z.string().max(160).optional(),
  state: HostGuestState,
  vcpu: OptN,
  cpuPct: N,
  memoryUsedMb: N,
  memoryLimitMb: N,
  diskReadMbs: OptN,
  diskWriteMbs: OptN,
  netRxMbps: OptN,
  netTxMbps: OptN,
  snapshots: OptN,
  uptimeS: N,
  lastExit: OptS,
  console: HostGuestConsole,
  vmid: z.number().int().optional(),
  node: z.string().optional(),
  lastBackup: z.object({ result: z.string(), at: Timestamp }).nullable().optional(),
  addresses: z.array(z.string()).optional(),
  lock: z.string().optional(),
  restarts: z.number().optional(),
  exitCode: z.number().optional(),
  oomKilled: z.boolean().optional(),
  project: z.string().optional(),
  updateAvailable: z.boolean().optional(),
  diskUsedGb: z.number().optional(),
  processes: z.number().optional(),
  tags: z.array(z.string()).optional(),
  pendingChanges: z.number().optional(),
  guestAgent: z.enum(['running', 'not_running']).nullable().optional(),
  oldestSnapshot: OptS,
  backupJob: z.boolean().nullable().optional(),
  haState: OptS,
  /**
   * This Whombat itself (0.83, CT-363; IU-02): one of the guest's network MAC addresses is the hub machine's own. Only
   * when true. Changing it is refused (`self_guest`, `HOST_ERROR_WORDS`) but for `HOST_SELF_GUEST_ALLOWED`.
   */
  self: z.boolean().optional(),
  /** Starts with its host (0.83, CT-365): Docker on unRAID (dockerMan's autostart list), libvirt everywhere. */
  autostart: z.boolean().optional(),
  /**
   * The container's web page (0.83, CT-365): the dockerMan template's `<WebUI>` with `[IP]` and `[PORT:n]` filled in
   * (Docker on unRAID); null when the template has none.
   */
  webUi: z.string().max(2000).nullable().optional(),
  /** A dockerMan template exists for the container, so `container.update` works (Docker on unRAID; 0.83, CT-365). */
  template: z.boolean().optional(),
  /**
   * The container's labels Whombat reads (`whombat.service`: one of Whombat's own services), only those; the apps hide
   * Whombat's own containers from the person's lists by it. Absent on a hosts service that doesn't send them.
   */
  labels: z.record(z.string().max(100), z.string().max(200)).optional(),
  /**
   * A Docker container Docker Compose started, which Whombat can update and put back (app-updates.md): absent for one
   * `docker run` started, and on every container of an agent older than app updates (`appUpdateState`).
   */
  app: HostGuestApp.optional(),
});
export type HostGuest = z.infer<typeof HostGuest>;

/** `hosts.getGuest`: the guest with what may be done to it. */
export const HostGuestDetail = HostGuest.extend({
  remoteControl: HostRemoteControl,
  /** Configuration and lifecycle (Proxmox VE, Incus) are possible: the Manage switch is on both sides. */
  manageable: z.boolean(),
  /**
   * The newest restore test of this machine (Whombat backup-trust.md): whether its backup came back when Whombat tried
   * it. Absent from an older Whombat, and for machines never tested.
   */
  restoreTest: RestoreTestResult.nullable().optional(),
});
export type HostGuestDetail = z.infer<typeof HostGuestDetail>;

/** One platform's guests on a standard host. */
export const HostPlatformWorkload = z.object({
  running: z.number().int(),
  total: z.number().int(),
  cpuPct: N,
  memoryGb: N,
  containers: z.number().int().optional(),
  vms: z.number().int().optional(),
  paused: z.number().int().optional(),
  guests: z.array(HostGuest),
  warnings: z
    .array(
      z.object({
        type: z.string(),
        message: z.string(),
        count: z.number(),
        lastSeen: z.string().nullable(),
        project: z.string().nullable(),
      }),
    )
    .optional(),
});
export type HostPlatformWorkload = z.infer<typeof HostPlatformWorkload>;

export const HostCluster = z.object({
  name: z.string(),
  quorate: z.boolean(),
  votes: z.object({ have: z.number(), expected: z.number() }),
  ha: z.object({ resourcesStarted: z.number() }),
  nodes: z.array(
    z.object({
      name: z.string(),
      thisNode: z.boolean(),
      status: z.string(),
      cpuPct: N,
      memPct: N,
      vms: z.number(),
      containers: z.number(),
      agent: z.enum(['connected', 'offline', 'not_enrolled']),
      serverId: OptS,
    }),
  ),
  note: z.string().nullable(),
});
export type HostCluster = z.infer<typeof HostCluster>;

export const HostStorage = z.object({
  id: z.string(),
  type: z.string(),
  content: z.string(),
  usedGb: z.number(),
  capacityGb: z.number(),
});
export type HostStorage = z.infer<typeof HostStorage>;

export const HostBackups = z.object({
  lastJob: z
    .object({
      at: Timestamp,
      schedule: z.string(),
      mode: z.string(),
      result: z.string(),
      guestsOk: z.number(),
      guestsTotal: z.number(),
      warnings: z.number(),
      writtenGb: z.number(),
      dedupRatio: N,
      durationMin: z.number(),
      avgDurationMinWeek: N,
    })
    .nullable(),
  nextRun: Timestamp.nullable(),
  target: z.string().nullable(),
});
export type HostBackups = z.infer<typeof HostBackups>;
