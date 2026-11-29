/** Servers from the hosts service: actions, consoles and inspect, managing Proxmox VE, Incus and unRAID, backup jobs. */

import { z } from 'zod';
import { JsonObject, Timestamp } from './common.js';
import { HostConsoleProtocol, HostGuestKind } from './hosts.js';
import { Id, OptS } from './hosts-fields.js';
import { HostIncusType, HostLibvirtFirmware } from './hosts-platforms.js';

/* Actions, consoles, inspect ---------------------------------------------------------------------- */

export const HOST_POWER_ACTIONS = [
  'start',
  'shutdown',
  'reboot',
  'force_stop',
  'restart',
  'stop',
  'pause',
  'resume',
  'ctrl_alt_del',
] as const;
export const HOST_SNAPSHOT_ACTIONS = ['snapshot_create', 'snapshot_restore', 'snapshot_delete'] as const;
export const HostGuestAction = z.enum([...HOST_POWER_ACTIONS, ...HOST_SNAPSHOT_ACTIONS]);
export type HostGuestAction = z.infer<typeof HostGuestAction>;
/** Actions that need `confirm: true` (the hub refuses them otherwise). */
export const HOST_DESTRUCTIVE_ACTIONS: readonly HostGuestAction[] = [
  'force_stop',
  'stop',
  'reboot',
  'shutdown',
  'restart',
  'snapshot_restore',
  'snapshot_delete',
];

export const HostGuestActionBody = z.object({
  action: HostGuestAction,
  confirm: z.boolean().optional(),
  snapshot: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/)
    .optional(),
  description: z.string().max(200).optional(),
  memory: z.boolean().optional(),
});
export type HostGuestActionBody = z.infer<typeof HostGuestActionBody>;

export const HostServerActionBody = z.object({
  action: z.enum(['host_reboot', 'host_shutdown']),
  confirm: z.literal(true),
});
export type HostServerActionBody = z.infer<typeof HostServerActionBody>;

/** An accepted action; the result arrives as `hosts.task` with the same `actionId`. */
export const HostActionAccepted = z.object({
  actionId: Id,
  auditId: z.string().optional(),
  /** Already in the requested state. */
  noop: z.boolean().optional(),
});
export type HostActionAccepted = z.infer<typeof HostActionAccepted>;

export const HostConsoleCreateBody = z.object({
  /**
   * A guest's console; absent: the host itself (`logs`, or `shell` with the host-shell switch on; on a Mac also `vnc`,
   * its screen through Screen Sharing, which the hub opens by default there when Screen Sharing and the screen
   * account are set).
   */
  guestId: Id.optional(),
  protocol: HostConsoleProtocol.optional(),
  /** One of the caller's sessions to close in its favour. */
  switchFrom: z.string().max(100).optional(),
});
export type HostConsoleCreateBody = z.infer<typeof HostConsoleCreateBody>;

/**
 * A console session (CT-339): open a WebSocket to `path` (absolute on Whombat's origin, under `/api/v1`) offering the
 * subprotocols `HOSTS_CONSOLE_SUBPROTOCOL` and `HOSTS_CONSOLE_TOKEN_PREFIX + token`; the frames are the hosts
 * service's (`kind (1 byte) | channel (uint16 BE) | payload`, docs/REST-API.md “Console and actions”). The token works
 * once, for 30 seconds, for the same person.
 */
export const HostConsoleSession = z.object({
  sessionId: Id,
  path: z.string().regex(/^\/[^\s]{1,500}$/),
  token: z.string().min(1).max(500),
  protocol: HostConsoleProtocol,
  expiresAt: Timestamp,
  idleTimeoutS: z.number().int().positive(),
  requiresConfirmation: z.boolean().optional(),
});
export type HostConsoleSession = z.infer<typeof HostConsoleSession>;

/** The browser ↔ Whombat console subprotocols (Whombat proxies to the hosts service's own). */
export const HOSTS_CONSOLE_SUBPROTOCOL = 'whombat.console.v1';
export const HOSTS_CONSOLE_TOKEN_PREFIX = 'whombat.token.';

export const HostInspectKind = z.enum(['processes', 'ports', 'services', 'updates']);
export type HostInspectKind = z.infer<typeof HostInspectKind>;

export const HostProcess = z.object({
  pid: z.number().int(),
  ppid: z.number().int().optional(),
  user: z.string(),
  name: z.string(),
  command: z.string(),
  cpuPct: z.number(),
  rssBytes: z.number(),
  state: z.string(),
  threads: z.number().optional(),
  container: z.string().optional(),
  started: z.string().optional(),
});
export const HostPort = z.object({
  proto: z.string(),
  address: z.string(),
  port: z.number().int(),
  pid: z.number().int().optional(),
  process: z.string().optional(),
});
export const HostService = z.object({
  name: z.string(),
  description: z.string().optional(),
  load: z.string().optional(),
  active: z.string(),
  sub: z.string().optional(),
  enabled: z.string().optional(),
  since: z.string().optional(),
});
export const HostPackageUpdate = z.object({
  name: z.string(),
  current: z.string().optional(),
  new: z.string(),
  security: z.boolean().optional(),
  source: z.string().optional(),
});

const inspect = <K extends string, T extends z.ZodType>(kind: K, item: T) =>
  z.object({ kind: z.literal(kind), asOf: Timestamp, truncated: z.boolean(), items: z.array(item) });

/** `hosts.inspect`: a view of the host asked from the agent now (not stored). */
export const HostInspectResult = z.discriminatedUnion('kind', [
  inspect('processes', HostProcess),
  inspect('ports', HostPort),
  inspect('services', HostService),
  inspect('updates', HostPackageUpdate),
]);
export type HostInspectResult = z.infer<typeof HostInspectResult>;

/* Manage (Proxmox VE, Incus and unRAID, docs/MANAGE.md) ------------------------------------------- */

/**
 * Whose manage routes: `pve`, `incus`, since 0.83 (CT-365) `unraid` (the host's array, parity, plugins, …), since
 * 0.84 (CT-370) `libvirt` (QEMU/KVM VMs, pools, ISO images, networks — on every host that runs libvirt) and since 0.98
 * (CT-500) `host`: the server's own operating system, only for `packages.check`, `packages.install` and their tasks
 * (`hosts.getTask`, `task.stop`).
 */
export const HostManagePlatform = z.enum(['pve', 'incus', 'unraid', 'libvirt', 'host']);

/**
 * A guest's configuration as the platform stores it (raw values; secrets read `**********`).
 *
 * libvirt (0.84, CT-370; `platform: libvirt`, `digest` the SHA-256 of the inactive domain XML) uses Proxmox-like keys so
 * the same editors work: `name`, `title`, `description`, `vcpus`, `vcpus_max`, `memory_mb`, `memory_max_mb`,
 * `autostart` (`1`/`0`), `boot` (`hd,cdrom,network`, in order), `cpu_mode` (`host-passthrough`, `host-model`,
 * `maximum` or `custom:<model>`), `on_poweroff` / `on_reboot` / `on_crash` (`destroy`, `restart`, `preserve`,
 * `rename-restart`); devices `disk<N>` (`source=<path or pool/volume>,bus=virtio|sata|scsi|ide,format=qcow2|raw,
 * target=vda,size=<bytes>`), `cdrom<N>` (`source=<iso path or pool/volume>|empty,bus=sata|ide`), `net<N>`
 * (`model=virtio|e1000e|rtl8139,network=<name>|bridge=<name>,mac=<mac>,link=up|down`). A new disk is `disk<N>` set to
 * `new=<size>,storage=<pool or folder:domains>,format=qcow2`. In `restricted` (shown locked): `machine`, `firmware`
 * (`bios`/`uefi`), `secure_boot`, `tpm`, `hostdev<N>`, `graphics<N>`, `video`. A running VM takes CD/DVD media, link
 * state, memory and vCPUs up to their maximum, autostart, title and notes at once; the rest is `pending` until it starts.
 */
export const HostGuestConfig = z.object({
  platform: HostManagePlatform,
  kind: HostGuestKind,
  /** Send back with changes: a change made meanwhile fails with `digest_mismatch` (“Changed meanwhile — review again.”). */
  digest: z.string(),
  lock: z.string().optional(),
  running: z.boolean(),
  values: z.record(z.string(), z.string()),
  pending: z.record(z.string(), z.string()).optional(),
  pendingDelete: z.array(z.string()).optional(),
  restricted: z.array(z.string()).optional(),
  inherited: z.array(z.string()).optional(),
  profiles: z.array(z.string()).optional(),
  disks: z
    .array(
      z.object({
        key: z.string(),
        storage: z.string().optional(),
        volume: z.string().optional(),
        sizeBytes: z.number().optional(),
        media: z.enum(['disk', 'cdrom']).optional(),
        path: z.string().optional(),
        unused: z.boolean().optional(),
        boot: z.boolean().optional(),
      }),
    )
    .optional(),
  ha: z
    .object({
      state: z.enum(['started', 'stopped', 'ignored', 'disabled']),
      maxRestart: z.number().optional(),
      maxRelocate: z.number().optional(),
      comment: z.string().optional(),
      status: z.string().optional(),
    })
    .nullable()
    .optional(),
  replication: z
    .array(
      z.object({
        id: z.string(),
        target: z.string(),
        schedule: z.string().optional(),
        rate: z.string().optional(),
        comment: z.string().optional(),
        disabled: z.boolean().optional(),
        lastSync: z.string().nullable().optional(),
        error: z.string().optional(),
      }),
    )
    .optional(),
});
export type HostGuestConfig = z.infer<typeof HostGuestConfig>;

/** An OS type a new libvirt VM starts from (0.84, CT-370): `win11` needs UEFI and a TPM. */
export const HostOsVariant = z.object({
  id: z.string().min(1).max(64),
  label: z.string(),
  firmware: z.enum(['bios', 'uefi']),
  tpm: z.boolean(),
});
export type HostOsVariant = z.infer<typeof HostOsVariant>;

/** What the create, clone, backup and download forms offer on a host. */
export const HostChoices = z.object({
  platform: HostManagePlatform,
  node: z.string().optional(),
  cluster: z.boolean().optional(),
  nextId: z.number().int().optional(),
  storages: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      content: z.array(z.string()),
      availBytes: z.number().optional(),
      totalBytes: z.number().optional(),
      shared: z.boolean().optional(),
      thin: z.boolean().optional(),
    }),
  ),
  bridges: z.array(z.string()),
  isos: z.array(JsonObject).optional(),
  ctTemplates: z.array(JsonObject).optional(),
  templates: z
    .array(z.object({ id: z.string(), name: z.string(), kind: HostGuestKind, node: z.string().optional() }))
    .optional(),
  cpuTypes: z.array(z.string()).optional(),
  /** Other cluster nodes (replication and migration targets). */
  nodes: z.array(z.string()).optional(),
  download: z.boolean().optional(),
  /** A Proxmox restore can be asked to make the copy cut off from the start (the server's helper can do it). */
  restoreIsolate: z.boolean().optional(),
  profiles: z.array(z.string()).optional(),
  images: z.array(JsonObject).optional(),
  /** Incus: the projects (0.83, CT-364); `choices` with `project` answers that project's pools, networks, profiles. */
  projects: z.array(z.string()).optional(),
  /**
   * Incus: the common images of the `images:` server to create from (0.83, CT-364: debian/13, ubuntu/24.04,
   * alpine/3.22, …, container and VM, and their `/cloud` variants that take cloud-init). Another alias is accepted too.
   */
  remoteImages: z
    .array(z.object({ alias: z.string(), description: z.string(), type: HostIncusType }))
    .optional(),
  /**
   * libvirt (0.84, CT-370): its networks (`bridges` are the host's bridges; `storages` its active pools, or
   * `folder:domains` on unRAID; `isos` `{volid, name, sizeBytes}` of every pool and the ISO folder).
   */
  networks: z.array(z.string()).optional(),
  /** libvirt: the OS types a new VM starts from (`os_variant`), with the firmware and TPM each needs (Windows 11). */
  osVariants: z.array(HostOsVariant).optional(),
  /** libvirt: what the host's QEMU can give a new VM. */
  firmware: HostLibvirtFirmware.optional(),
});
export type HostChoices = z.infer<typeof HostChoices>;

export const HostFirewall = z.object({
  options: z.record(z.string(), z.string()),
  optionsDigest: z.string().optional(),
  rules: z.array(
    z.object({
      pos: z.number().int(),
      type: z.enum(['in', 'out', 'group']),
      action: z.string(),
      enable: z.boolean(),
      macro: z.string().optional(),
      proto: z.string().optional(),
      source: z.string().optional(),
      dest: z.string().optional(),
      sport: z.string().optional(),
      dport: z.string().optional(),
      iface: z.string().optional(),
      log: z.string().optional(),
      comment: z.string().optional(),
    }),
  ),
  rulesDigest: z.string().optional(),
  groups: z.array(z.string()).optional(),
  clusterEnabled: z.boolean(),
});
export type HostFirewall = z.infer<typeof HostFirewall>;

/**
 * A backup: a Proxmox backup volume, or (0.83, CT-364) an Incus instance's backup — `volume` its name, `storage`
 * `incus`, `guest` the instance, `format` `optimized` or `tar`, `notes` `expires <iso>` or empty, and `expiresAt` — or
 * (0.84, CT-370) a libvirt VM's backup in the backups folder: `volume` its folder's name (`<yyyymmdd-hhmmss>`), `storage`
 * `libvirt`, `guest` the VM, `sizeBytes`, `created`.
 */
export const HostBackupVolume = z.object({
  volume: z.string(),
  storage: z.string(),
  guest: z.string().optional(),
  kind: HostGuestKind.optional(),
  sizeBytes: z.number().optional(),
  created: z.string().optional(),
  format: z.string().optional(),
  notes: z.string().optional(),
  protected: z.boolean().optional(),
  encrypted: z.boolean().optional(),
  verified: z.enum(['ok', 'failed', '']).optional(),
  /** When Incus deletes it by itself (0.83, CT-364); null: never. */
  expiresAt: Timestamp.nullable().optional(),
});
export type HostBackupVolume = z.infer<typeof HostBackupVolume>;

/* Backup jobs (0.81, CT-353; Whombat proxmox.md PX-03) ------------------------------------------- */

export const HostBackupJobSelection = z.enum(['all', 'guests', 'pool']);
export type HostBackupJobSelection = z.infer<typeof HostBackupJobSelection>;
export const HostBackupMode = z.enum(['snapshot', 'suspend', 'stop']);
export type HostBackupMode = z.infer<typeof HostBackupMode>;
/** How a job compresses its backups (`0`: not at all). */
export const HostBackupCompress = z.enum(['zstd', 'lzo', 'gzip', '0']);
export type HostBackupCompress = z.infer<typeof HostBackupCompress>;

const Keep = z.number().int().nonnegative();
/** How many backups a job keeps (Proxmox's prune-backups): the newest `last`, then one per hour, day, … */
export const HostBackupKeep = z.object({
  last: Keep.optional(),
  hourly: Keep.optional(),
  daily: Keep.optional(),
  weekly: Keep.optional(),
  monthly: Keep.optional(),
  yearly: Keep.optional(),
});
export type HostBackupKeep = z.infer<typeof HostBackupKeep>;

/**
 * A scheduled backup job of a Proxmox server or cluster (`backupjob.list`; the hub's `BackupJob`, docs/MANAGE.md).
 * `selection` says which guests: `all` (but `exclude`), the `guests` listed (hub guest ids, `pve:101`) or a `pool`.
 * `node` null: every node. `keep` null: the storage's own retention. `digest`: send it back with `backupjob.update`
 * (a change made meanwhile fails with `digest_mismatch`). `compress` is read as text, so a value Proxmox adds later
 * still parses.
 */
export const HostBackupJob = z.object({
  id: Id,
  enabled: z.boolean(),
  /** Proxmox's calendar event: `04:00`, `sat 02:00`, `daily`. */
  schedule: z.string(),
  storage: z.string(),
  node: OptS,
  selection: HostBackupJobSelection,
  guests: z.array(Id).optional(),
  exclude: z.array(Id).optional(),
  pool: OptS,
  mode: HostBackupMode,
  compress: OptS,
  keep: HostBackupKeep.nullable().optional(),
  notesTemplate: OptS,
  comment: OptS,
  nextRun: Timestamp.nullable().optional(),
  digest: z.string().optional(),
});
export type HostBackupJob = z.infer<typeof HostBackupJob>;

/**
 * `params` of `backupjob.create` and `backupjob.update` (0.81, CT-353): the job's fields, `jobId` naming the job for
 * every op but `backupjob.create` (`backupjob.delete` and `backupjob.run` take only `jobId`). An update sends what
 * changes; `null` clears `node`, `pool`, `compress`, `keep`, `notesTemplate` or `comment`. Strict: a field it doesn't
 * know is refused, naming it (PX-08).
 */
export const HostBackupJobParams = z
  .object({
    jobId: Id.optional(),
    enabled: z.boolean().optional(),
    schedule: z.string().min(1).max(200).optional(),
    storage: z.string().min(1).max(100).optional(),
    node: z.string().min(1).max(100).nullable().optional(),
    selection: HostBackupJobSelection.optional(),
    guests: z.array(Id).max(1000).optional(),
    exclude: z.array(Id).max(1000).optional(),
    pool: z.string().min(1).max(100).nullable().optional(),
    mode: HostBackupMode.optional(),
    compress: HostBackupCompress.nullable().optional(),
    keep: HostBackupKeep.nullable().optional(),
    notesTemplate: z.string().max(1000).nullable().optional(),
    comment: z.string().max(500).nullable().optional(),
  })
  .strict();
export type HostBackupJobParams = z.infer<typeof HostBackupJobParams>;
