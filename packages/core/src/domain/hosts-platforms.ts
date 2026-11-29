/** Servers from the hosts service: what each platform adds (Incus, unRAID, libvirt, macOS, Windows). */

import { z } from 'zod';
import { Timestamp } from './common.js';
import { N } from './hosts-fields.js';

/* Incus (0.83, CT-364; Whombat incus-unraid.md IU-04) ---------------------------------------------- */

/** Incus image and instance types. */
export const HostIncusType = z.enum(['container', 'virtual-machine']);
export type HostIncusType = z.infer<typeof HostIncusType>;

/** An image in an Incus host's image store (`image.download`, `image.refresh`, `image.delete`). */
export const HostIncusImage = z.object({
  fingerprint: z.string().min(1).max(128),
  aliases: z.array(z.string()),
  description: z.string(),
  type: HostIncusType,
  architecture: z.string(),
  sizeBytes: z.number().nonnegative(),
  uploadedAt: Timestamp.nullable(),
  lastUsedAt: Timestamp.nullable(),
  /** Incus refreshes it from where it came from. */
  autoUpdate: z.boolean(),
  /** Downloaded to make an instance (Incus drops unused cached images by itself). */
  cached: z.boolean(),
  project: z.string(),
});
export type HostIncusImage = z.infer<typeof HostIncusImage>;

/** A custom storage volume of an Incus pool (`volume.create`, `volume.resize`, `volume.delete`). */
export const HostStorageVolume = z.object({
  pool: z.string(),
  name: z.string(),
  project: z.string(),
  type: z.literal('custom'),
  contentType: z.enum(['filesystem', 'block', 'iso']),
  sizeBytes: N,
  usedBytes: N,
  /** The guests it is attached to (hub guest ids, `incus:web`). */
  usedBy: z.array(z.string()),
  description: z.string(),
});
export type HostStorageVolume = z.infer<typeof HostStorageVolume>;

export const HostIncusProject = z.object({
  name: z.string(),
  description: z.string(),
  instances: z.number().int().nonnegative(),
  running: z.number().int().nonnegative(),
});
export type HostIncusProject = z.infer<typeof HostIncusProject>;

export const HostIncusPool = z.object({
  name: z.string(),
  driver: z.string(),
  status: z.string(),
  description: z.string(),
  usedBytes: N,
  totalBytes: N,
  volumes: z.number().int().nonnegative(),
});
export type HostIncusPool = z.infer<typeof HostIncusPool>;

export const HostIncusNetwork = z.object({
  name: z.string(),
  /** `bridge`, `macvlan`, `physical`, `ovn`, … */
  type: z.string(),
  /** Incus manages it (it has address leases); else a host interface. */
  managed: z.boolean(),
  description: z.string(),
  ipv4: z.string().nullable(),
  ipv6: z.string().nullable(),
  nat: z.boolean().nullable(),
  usedBy: z.number().int().nonnegative(),
});
export type HostIncusNetwork = z.infer<typeof HostIncusNetwork>;

/** A profile as the detail lists it; `profile.get` reads one whole (`HostIncusProfile`). */
export const HostIncusProfileSummary = z.object({
  name: z.string(),
  project: z.string(),
  description: z.string(),
  usedBy: z.number().int().nonnegative(),
});
export type HostIncusProfileSummary = z.infer<typeof HostIncusProfileSummary>;

/**
 * `HostServerDetail.incus` (0.83, CT-364): an Incus host's own objects from its agent's report (refreshed every five
 * minutes and after every change). `volumes` are custom volumes only.
 */
export const HostIncusDetail = z.object({
  /** `6.0.4`. */
  version: z.string(),
  clustered: z.boolean(),
  projects: z.array(HostIncusProject),
  pools: z.array(HostIncusPool),
  networks: z.array(HostIncusNetwork),
  profiles: z.array(HostIncusProfileSummary),
  images: z.array(HostIncusImage),
  volumes: z.array(HostStorageVolume),
});
export type HostIncusDetail = z.infer<typeof HostIncusDetail>;

/* unRAID (0.83, CT-365; Whombat incus-unraid.md IU-05) --------------------------------------------- */

/** A disk of an unRAID server: parity, data, pool or the flash drive (`disks.ini`). */
export const HostUnraidDisk = z.object({
  /** `parity`, `parity2`, `disk1`, `cache`, `flash`: the name `disk.spin_up` and `disk.spin_down` take. */
  name: z.string(),
  slot: z.enum(['parity', 'data', 'pool', 'flash']),
  device: z.string().nullable(),
  model: z.string().nullable(),
  serial: z.string().nullable(),
  status: z.enum(['ok', 'disabled', 'emulated', 'missing', 'new', 'invalid', 'wrong', 'empty']),
  /** unRAID's own word: `DISK_OK`, `DISK_NP_DSBL`, … */
  statusRaw: z.string(),
  sizeBytes: z.number().nonnegative(),
  usedBytes: N,
  freeBytes: N,
  fsType: z.string().nullable(),
  tempC: N,
  spunDown: z.boolean(),
  /** Read errors since the array started (`numErrors`). */
  errors: z.number().int().nonnegative(),
  rotational: z.boolean().nullable(),
});
export type HostUnraidDisk = z.infer<typeof HostUnraidDisk>;

/** One parity check, sync or rebuild (`/boot/config/parity-checks.log`, or the superblock's last). */
export const HostUnraidParityRun = z.object({
  at: Timestamp,
  durationS: N,
  speedMbs: N,
  errors: z.number().int().nonnegative(),
  result: z.enum(['ok', 'errors', 'cancelled', 'failed']),
  /** `check`, `correct`, `rebuild`, `clear`, … as unRAID logged it. */
  action: z.string().nullable(),
});
export type HostUnraidParityRun = z.infer<typeof HostUnraidParityRun>;

export const HostUnraidParity = z.object({
  state: z.enum(['idle', 'running', 'paused']),
  /** While running or paused (`mdResyncAction`). */
  action: z.enum(['check', 'correct', 'rebuild', 'clear']).nullable(),
  pct: N,
  speedMbs: N,
  etaS: N,
  /** Errors found so far while running (`mdResyncCorr`). */
  errors: z.number().int().nonnegative(),
  last: HostUnraidParityRun.nullable(),
  /** Newest first, at most 10. */
  history: z.array(HostUnraidParityRun).max(10),
  /** In plain words: “Monthly, day 1 at 00:30, no corrections”; null: no schedule. */
  schedule: z.string().nullable(),
});
export type HostUnraidParity = z.infer<typeof HostUnraidParity>;

export const HostUnraidArrayState = z.enum(['started', 'stopped', 'starting', 'stopping', 'invalid']);
export type HostUnraidArrayState = z.infer<typeof HostUnraidArrayState>;

export const HostUnraidArray = z.object({
  state: HostUnraidArrayState,
  /** unRAID's own word: `STARTED`. */
  stateRaw: z.string(),
  /** The array starts when the server boots (`startArray`). */
  startOnBoot: z.boolean(),
  /** Data disks only. */
  sizeBytes: z.number().nonnegative(),
  usedBytes: z.number().nonnegative(),
  freeBytes: z.number().nonnegative(),
  disabled: z.number().int().nonnegative(),
  invalid: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
  moverRunning: z.boolean(),
  parity: HostUnraidParity,
  /** Parity, parity2, disk1, … in slot order. */
  disks: z.array(HostUnraidDisk),
});
export type HostUnraidArray = z.infer<typeof HostUnraidArray>;

export const HostUnraidPool = z.object({
  name: z.string(),
  fsType: z.string(),
  /** `raidz1`, `mirror`, `single`; null when unRAID doesn't say. */
  profile: z.string().nullable(),
  sizeBytes: z.number().nonnegative(),
  usedBytes: z.number().nonnegative(),
  freeBytes: z.number().nonnegative(),
  disks: z.array(HostUnraidDisk),
});
export type HostUnraidPool = z.infer<typeof HostUnraidPool>;

export const HostUnraidShare = z.object({
  name: z.string(),
  comment: z.string(),
  usedBytes: z.number().nonnegative(),
  freeBytes: z.number().nonnegative(),
  /** `array` or a pool's name. */
  primary: z.string(),
  secondary: z.string().nullable(),
  moverAction: z.enum(['to_array', 'to_pool']).nullable(),
  /** `public`, `secure` or `private`; null: not shared over SMB. */
  smb: z.string().nullable(),
  nfs: z.boolean(),
  encrypted: z.boolean(),
});
export type HostUnraidShare = z.infer<typeof HostUnraidShare>;

export const HostUnraidPlugin = z.object({
  name: z.string(),
  /** The `.plg` file's name: what `plugin.update` takes. */
  file: z.string(),
  version: z.string(),
  /** The newer version, when there is one. */
  update: z.string().nullable(),
  author: z.string().nullable(),
  supportUrl: z.string().nullable(),
});
export type HostUnraidPlugin = z.infer<typeof HostUnraidPlugin>;

/** An unread unRAID notification (`notification.archive` takes its `id`). */
export const HostUnraidNotification = z.object({
  id: z.string().min(1).max(200),
  at: Timestamp,
  importance: z.enum(['alert', 'warning', 'normal']),
  event: z.string(),
  subject: z.string(),
  description: z.string(),
});
export type HostUnraidNotification = z.infer<typeof HostUnraidNotification>;

/**
 * `HostServerDetail.unraid` (0.83, CT-365): an unRAID server's own objects from its agent's report (every 30 seconds;
 * plugins and update checks every six hours). `osUpdate`: a newer unRAID exists (updating it stays in unRAID, IU-10).
 */
export const HostUnraidDetail = z.object({
  /** `7.3.1`. */
  version: z.string(),
  /** The server's name in unRAID: `BlackBox`. */
  name: z.string(),
  /** The licence: `Pro`. */
  license: z.string().nullable(),
  osUpdate: z.object({ version: z.string() }).nullable(),
  array: HostUnraidArray,
  pools: z.array(HostUnraidPool),
  flash: HostUnraidDisk.nullable(),
  shares: z.array(HostUnraidShare),
  plugins: z.array(HostUnraidPlugin),
  /** Unread, newest first, at most 50. */
  notifications: z.array(HostUnraidNotification).max(50),
  docker: z.object({ enabled: z.boolean(), imageUsedPct: N }),
  vms: z.object({ enabled: z.boolean() }),
});
export type HostUnraidDetail = z.infer<typeof HostUnraidDetail>;

/* libvirt: QEMU/KVM (0.84, CT-370; Whombat incus-unraid.md IU-13) ---------------------------------------------- */

/** A libvirt storage pool (`volume.create`, `volume.resize`, `volume.delete` take its volumes). */
export const HostLibvirtPool = z.object({
  name: z.string(),
  /** `dir`, `logical`, `zfs`, `netfs`, … */
  type: z.string(),
  active: z.boolean(),
  autostart: z.boolean(),
  path: z.string().nullable(),
  usedBytes: z.number().nonnegative(),
  totalBytes: z.number().nonnegative(),
  availBytes: z.number().nonnegative(),
  volumes: z.number().int().nonnegative(),
});
export type HostLibvirtPool = z.infer<typeof HostLibvirtPool>;

/** A libvirt network (`network.leases` reads its DHCP leases). */
export const HostLibvirtNetwork = z.object({
  name: z.string(),
  active: z.boolean(),
  autostart: z.boolean(),
  bridge: z.string().nullable(),
  /** `nat`, `route`, `bridge`, `open`, `none`; null when libvirt doesn't say. */
  forward: z.string().nullable(),
  ipv4: z.string().nullable(),
  dhcp: z.boolean(),
  usedBy: z.number().int().nonnegative(),
});
export type HostLibvirtNetwork = z.infer<typeof HostLibvirtNetwork>;

/** What the host's QEMU can give a new VM: UEFI (OVMF), Secure Boot, a TPM (swtpm). */
export const HostLibvirtFirmware = z.object({ uefi: z.boolean(), secureBoot: z.boolean(), tpm: z.boolean() });
export type HostLibvirtFirmware = z.infer<typeof HostLibvirtFirmware>;

/**
 * `HostServerDetail.libvirt` (0.84, CT-370): a host's libvirt from its agent's report (refreshed every five minutes and
 * after every change), on every host that runs it — a `libvirt` server, and unRAID's VM Manager too. `folders`: unRAID's
 * VM folders (`DOMAINDIR`, `MEDIADIR` of `/boot/config/domain.cfg`) where there are no pools, else null. `backupsDir`:
 * where Whombat's VM backups go.
 */
export const HostLibvirtDetail = z.object({
  /** libvirt's version: `12.2.0`. */
  version: z.string(),
  /** QEMU's version: `10.1.0`. */
  qemu: z.string().nullable(),
  pools: z.array(HostLibvirtPool),
  networks: z.array(HostLibvirtNetwork),
  folders: z.object({ domains: z.string().nullable(), isos: z.string().nullable() }).nullable(),
  firmware: HostLibvirtFirmware,
  backupsDir: z.string().nullable(),
});
export type HostLibvirtDetail = z.infer<typeof HostLibvirtDetail>;

/** The storage id of unRAID's VM folders where a pool's name goes (`storage` of create, clone, restore, downloads). */
export const LIBVIRT_DOMAINS_FOLDER = 'folder:domains';
export const LIBVIRT_ISOS_FOLDER = 'folder:isos';
/** A libvirt VM's name: what `guest.create`, `guest.clone`, `guest.rename` and a restore as new take. */
export const LIBVIRT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/* macOS (Whombat macos-servers.md) ------------------------------------------------------------------- */

/**
 * A Mac's screen as its agent sees it: whether Screen Sharing answers on the Mac itself, the account
 * the agent signs in to it with (the password stays on the Mac), how the last sign-in went, whether the screen is
 * locked (from the helper; null when unknown) and the screen's size in pixels from the last sign-in (what clicks count
 * in).
 */
export const HostMacScreen = z.object({
  sharing: z.boolean(),
  /** The user the agent signs in as; null: no account set. */
  account: z.string().nullable(),
  /** `ok`, `failed` (the account was refused), null: not tried yet. */
  signIn: z.enum(['ok', 'failed']).nullable(),
  signInAt: Timestamp.nullable(),
  locked: z.boolean().nullable(),
  w: z.number().int().nonnegative().nullable(),
  h: z.number().int().nonnegative().nullable(),
});
export type HostMacScreen = z.infer<typeof HostMacScreen>;

/**
 * Whombat Helper on a Mac: installed, its version, whether it answered in the last minute in the
 * session of the person at the screen (`user`), and whether it has Accessibility (`ax`; null when it isn't running).
 */
export const HostMacHelper = z.object({
  installed: z.boolean(),
  version: z.string().nullable(),
  running: z.boolean(),
  ax: z.boolean().nullable(),
  user: z.string().nullable(),
  /** Seconds since someone last used the Mac's keyboard or mouse (helper 1.1.0 and later; null: unknown). */
  idleS: z.number().int().nonnegative().nullable().optional(),
});
export type HostMacHelper = z.infer<typeof HostMacHelper>;

/**
 * `HostServerDetail.macos`: a Mac's own facts from its agent's report. `autoLogin` is the user the Mac signs
 * in by itself after a restart (null: none); `consoleUser` who is at the screen now (null: the login window).
 */
export const HostMacosDetail = z.object({
  /** `27.2.1`. */
  version: z.string(),
  /** `26B131`. */
  build: z.string().nullable(),
  /** `Mac14,14`. */
  model: z.string().nullable(),
  /** `Mac Studio`. */
  modelName: z.string().nullable(),
  /** `Apple M2 Ultra`. */
  chip: z.string().nullable(),
  sip: z.boolean().nullable(),
  filevault: z.boolean().nullable(),
  autoLogin: z.string().nullable(),
  consoleUser: z.string().nullable(),
  screen: HostMacScreen,
  helper: HostMacHelper,
});
export type HostMacosDetail = z.infer<typeof HostMacosDetail>;

/** The oldest macOS Whombat's helper runs on. */
export const HOST_MACOS_MIN_MAJOR = 13;

/* Windows (Whombat windows-servers.md) ----------------------------------------------------------------- */

/**
 * A Windows PC's antivirus: `on` (Microsoft Defender with real-time protection, or another product Windows Security
 * lists as on), `off`, or `unknown` (a Windows Server whose own antivirus Windows doesn't name). `product` names the one
 * that is on.
 */
export const HostWindowsProtection = z.object({
  state: z.enum(['on', 'off', 'unknown']),
  product: z.string().nullable(),
  defender: z
    .object({
      running: z.boolean(),
      /** `normal` (Defender protects the PC), `passive` or `edr_block` (another antivirus does), `off`. */
      mode: z.string(),
      realTime: z.boolean(),
      tamper: z.boolean().nullable(),
      signaturesAt: Timestamp.nullable(),
      quickScanAt: Timestamp.nullable(),
    })
    .nullable(),
  antivirus: z.array(z.object({ name: z.string(), on: z.boolean(), upToDate: z.boolean() })),
});
export type HostWindowsProtection = z.infer<typeof HostWindowsProtection>;

/** One drive's BitLocker: `on`, `off` or `unknown` (locked, or BitLocker can't say); `system` the Windows drive. */
export const HostWindowsVolume = z.object({
  drive: z.string(),
  protection: z.enum(['on', 'off', 'unknown']),
  system: z.boolean(),
});
export type HostWindowsVolume = z.infer<typeof HostWindowsVolume>;

/**
 * `HostServerDetail.windows`: a Windows PC's own facts from its agent's report. Windows Update's counts and restart are
 * in the detail's `health.system` as on Linux; here when it last looked and last installed. `bitlocker` null: the PC
 * doesn't say (no BitLocker there).
 */
export const HostWindowsDetail = z.object({
  /** `Windows 11 Pro`. */
  product: z.string(),
  /** `24H2`. */
  displayVersion: z.string().nullable(),
  /** `26100.2605`. */
  build: z.string().nullable(),
  edition: z.string().nullable(),
  server: z.boolean(),
  manufacturer: z.string().nullable(),
  model: z.string().nullable(),
  updatesCheckedAt: Timestamp.nullable(),
  updatesInstalledAt: Timestamp.nullable(),
  protection: HostWindowsProtection,
  bitlocker: z.array(HostWindowsVolume).nullable(),
});
export type HostWindowsDetail = z.infer<typeof HostWindowsDetail>;

/**
 * Removes the agent from a Windows PC, in PowerShell opened as administrator; its identity stays (as `install.sh
 * --uninstall` does on Linux), and the person deletes the PC in Whombat to revoke it.
 */
export const HOST_WINDOWS_UNINSTALL_COMMAND = '& "$env:ProgramFiles\\Whombat\\whombat-agent.exe" uninstall';
