/** Servers from the hosts service: the `hosts.manage` requests (Incus reads, read and write operations, app updates, config changes). */

import { z } from 'zod';
import { coreTranslator, coreWords } from '../i18n/catalog.js';
import { APP_UPDATE_MAX } from './app-updates.js';
import { JsonObject } from './common.js';
import {
  HostBackupJob,
  HostBackupVolume,
  HostChoices,
  HostFirewall,
  type HostGuestAction,
  HostGuestConfig,
  HostManagePlatform,
} from './hosts-actions.js';
import { HOST_PACKAGES_MAX, HostPackageNames, HostTask } from './hosts-detail.js';
import { Id } from './hosts-fields.js';
import { HostSnapshot } from './hosts-screen.js';

/* Incus reads (0.83, CT-364) ----------------------------------------------------------------------- */

/**
 * An Incus profile whole (`profile.get`): its configuration and devices as Incus stores them, the instances using it
 * (hub guest ids), the keys Whombat doesn't change (`restricted`: “Change this with the incus command”), and its
 * `digest` to send back with `profile.update`.
 */
export const HostIncusProfile = z.object({
  name: z.string(),
  project: z.string(),
  description: z.string(),
  config: z.record(z.string(), z.string()),
  devices: z.record(z.string(), z.record(z.string(), z.string())),
  usedBy: z.array(z.string()),
  restricted: z.array(z.string()),
  digest: z.string(),
});
export type HostIncusProfile = z.infer<typeof HostIncusProfile>;

/** An address an Incus network handed out (`network.leases`); `guestId` when it is one of the host's guests. */
export const HostNetworkLease = z.object({
  hostname: z.string(),
  address: z.string(),
  hwaddr: z.string(),
  /** `dynamic`, `static`, `gateway`, `uplink`, … */
  type: z.string(),
  guestId: z.string().nullable(),
});
export type HostNetworkLease = z.infer<typeof HostNetworkLease>;

/** An instance's own log (`log.get`): its last lines, 500 by default, at most `HOST_LOG_LINES_MAX`. */
export const HOST_LOG_LINES_DEFAULT = 500;
export const HOST_LOG_LINES_MAX = 2000;

/** An Incus instance's name: what `guest.create`, `guest.clone`, `guest.rename` and a restore as new take. */
export const INCUS_NAME_PATTERN = /^[a-zA-Z][a-zA-Z0-9-]{0,62}$/;

/** What `hosts.manageRead` reads (GET routes of docs/MANAGE.md). */
export const HOST_MANAGE_READ_OPS = [
  'config.get',
  'choices',
  'backup.list',
  'content.list',
  'appliance.list',
  'task.list',
  'firewall.get',
  'snapshot.list',
  /** A server's backup jobs (0.81, CT-353). */
  'backupjob.list',
  /** Incus (0.83, CT-364): one profile whole, a network's address leases, an instance's own log. */
  'profile.get',
  'network.leases',
  'log.get',
] as const;
export const HostManageReadOp = z.enum(HOST_MANAGE_READ_OPS);
export type HostManageReadOp = z.infer<typeof HostManageReadOp>;

/** `hosts.manageRead`'s answer, by op. */
export const HostManageReadResult = z.discriminatedUnion('op', [
  z.object({ op: z.literal('config.get'), config: HostGuestConfig }),
  z.object({ op: z.literal('choices'), choices: HostChoices }),
  z.object({ op: z.literal('backup.list'), items: z.array(HostBackupVolume) }),
  z.object({ op: z.literal('content.list'), items: z.array(JsonObject) }),
  z.object({ op: z.literal('appliance.list'), items: z.array(JsonObject) }),
  z.object({ op: z.literal('task.list'), items: z.array(HostTask) }),
  z.object({ op: z.literal('firewall.get'), firewall: HostFirewall }),
  z.object({ op: z.literal('snapshot.list'), items: z.array(HostSnapshot) }),
  z.object({ op: z.literal('backupjob.list'), items: z.array(HostBackupJob) }),
  z.object({ op: z.literal('profile.get'), profile: HostIncusProfile }),
  z.object({ op: z.literal('network.leases'), items: z.array(HostNetworkLease) }),
  /** `file`: `lxc.log` or `qemu.log`. */
  z.object({
    op: z.literal('log.get'),
    file: z.string(),
    lines: z.array(z.string()).max(HOST_LOG_LINES_MAX),
  }),
]);
export type HostManageReadResult = z.infer<typeof HostManageReadResult>;

/** The changes `hosts.manage` makes (docs/MANAGE.md, plus `guest.migrate` within a Proxmox cluster). */
export const HOST_MANAGE_OPS = [
  'config.set',
  'disk.resize',
  'disk.move',
  'guest.create',
  'guest.clone',
  'guest.template',
  'guest.delete',
  'guest.migrate',
  'backup.create',
  'backup.restore',
  'backup.update',
  'backup.delete',
  /** Backup jobs (0.81, CT-353): `run` starts one now, as a task. */
  'backupjob.create',
  'backupjob.update',
  'backupjob.delete',
  'backupjob.run',
  'content.download',
  'content.delete',
  'appliance.download',
  'task.stop',
  'firewall.options',
  'firewall.rule_add',
  'firewall.rule_update',
  'firewall.rule_delete',
  'ha.set',
  'ha.remove',
  'replication.add',
  'replication.delete',
  /** Incus (0.83, CT-364): rename, move to another pool or project, make an image of an instance. */
  'guest.rename',
  'guest.move',
  'guest.publish',
  /** Incus images, profiles and custom volumes (0.83, CT-364). */
  'image.download',
  'image.refresh',
  'image.delete',
  'profile.create',
  'profile.update',
  'profile.delete',
  'volume.create',
  'volume.resize',
  'volume.delete',
  /** unRAID (0.83, CT-365): the array, parity, disks' spin, the mover, plugins, its notifications. */
  'array.start',
  'array.stop',
  'parity.start',
  'parity.pause',
  'parity.resume',
  'parity.cancel',
  'disk.spin_up',
  'disk.spin_down',
  'mover.start',
  'plugin.check',
  'plugin.update',
  'notification.archive',
  /** Docker on unRAID: update a container from its template, check every container for updates (0.83, CT-365). */
  'container.update',
  'containers.check',
  /** Start with the host or not: Docker on unRAID, libvirt (0.83, CT-365). */
  'guest.autostart',
  /** The server's operating-system updates (0.98, CT-500): check for them, install them; `platform: host`. */
  'packages.check',
  'packages.install',
  /**
   * Docker Compose apps (app-updates.md): asks the person, through the approval card, to update these apps
   * (`params.apps`: their guest ids, `params.snapshot`: a snapshot of the server first); answers `approvalNumber`.
   */
  'app.update',
] as const;
export const HostManageOp = z.enum(HOST_MANAGE_OPS);
export type HostManageOp = z.infer<typeof HostManageOp>;

/** The manage ops that run on the server itself (`platform: host`, never a guest; 0.98, CT-500). */
export const HOST_PACKAGE_MANAGE_OPS = [
  'packages.check',
  'packages.install',
] as const satisfies readonly HostManageOp[];

/** Whether a manage op is one of the server's package ops (`HOST_PACKAGE_MANAGE_OPS`). */
export function isHostPackageManageOp(op: HostManageOp): op is (typeof HOST_PACKAGE_MANAGE_OPS)[number] {
  return (HOST_PACKAGE_MANAGE_OPS as readonly HostManageOp[]).includes(op);
}

/** Changes that destroy or move something: Whombat's tools always ask before them. */
export const HOST_MANAGE_DESTRUCTIVE_OPS: readonly HostManageOp[] = [
  'guest.delete',
  'guest.migrate',
  'guest.template',
  'backup.restore',
  'backup.delete',
  'backupjob.delete',
  'content.delete',
  'disk.move',
  /** 0.83 (CT-364, CT-365). */
  'guest.move',
  'profile.delete',
  'volume.delete',
  'image.delete',
  'array.stop',
  'plugin.update',
  'container.update',
  'parity.cancel',
  /** 0.98 (CT-500): installing a server's updates asks like updating a plugin or a container. */
  'packages.install',
];

/**
 * What may still be done to the guest this Whombat runs in (0.83, CT-363; IU-02): reads, consoles, these actions and
 * these manage ops. Everything else that changes it is refused with `self_guest` (“That’s this Whombat itself.”):
 * stopping, restarting, pausing, restoring a snapshot, settings, disks, renaming, moving, deleting, publishing,
 * autostart, firewall and HA. `asNewOnly`: allowed only when it makes a new guest (an Incus restore always does; a
 * Proxmox one with `newId`). Restarting or shutting down the host it runs on still works, but asks with
 * `HOST_SELF_SERVER_POWER_TEXT`.
 */
export const HOST_SELF_GUEST_ALLOWED = {
  actions: ['start', 'resume', 'snapshot_create', 'snapshot_delete'] as readonly HostGuestAction[],
  ops: [
    'backup.create',
    'backup.update',
    'backup.delete',
    'guest.clone',
    'replication.add',
    'replication.delete',
    'task.stop',
  ] as readonly HostManageOp[],
  asNewOnly: ['backup.restore'] as readonly HostManageOp[],
} as const;

/** Whether a change to the guest this Whombat runs in stays allowed (`HOST_SELF_GUEST_ALLOWED`). */
export function selfGuestAllows(
  change: { action: HostGuestAction } | { op: HostManageOp; asNew?: boolean },
): boolean {
  if ('action' in change) return HOST_SELF_GUEST_ALLOWED.actions.includes(change.action);
  if (HOST_SELF_GUEST_ALLOWED.ops.includes(change.op)) return true;
  return change.asNew === true && HOST_SELF_GUEST_ALLOWED.asNewOnly.includes(change.op);
}

const HOST_ERROR_WORDS_KEYS = [
  /** 409: a change to the guest this Whombat runs in (IU-02). */
  'self_guest',
  /** 409: a profile, volume or image something still uses. */
  'in_use',
  /** 403: something Whombat doesn’t change (a restricted key, unRAID’s own OS plugin). */
  'not_allowed',
] as const;

/** The words for the hosts service's codes that came with Incus and unRAID; platform-neutral. */
export function hostErrorWords(
  locale?: string | null,
): Readonly<Record<(typeof HOST_ERROR_WORDS_KEYS)[number], string>> {
  return coreWords(locale, 'host.error', HOST_ERROR_WORDS_KEYS);
}

export const HOST_ERROR_WORDS = hostErrorWords('en');

/** The badge of the guest this Whombat runs in (IU-02). */
export const HOST_SELF_GUEST_LABEL = 'This Whombat';
/** Said in the question before restarting or shutting down the server this Whombat runs on (IU-02). */
export const HOST_SELF_SERVER_POWER_TEXT = 'This Whombat goes down too.';

/** `HOST_SELF_GUEST_LABEL` and `HOST_SELF_SERVER_POWER_TEXT` in a locale. */
export function hostSelfWords(locale?: string | null): { guestLabel: string; serverPower: string } {
  const tr = coreTranslator(locale);
  return { guestLabel: tr.t('hostSelf.guestLabel'), serverPower: tr.t('hostSelf.serverPower') };
}

/**
 * `hosts.manage`: one change. `params` are the route's body fields in camelCase (`set`, `delete`, `revert`, `size`,
 * `storage`, `newId`, `name`, `target`, …; docs/MANAGE.md; `guest.migrate` takes `target` and `storage`, the service
 * decides whether it moves online); a backup job's (0.81, CT-353) are `HostBackupJobParams`: `jobId` (every op but
 * `backupjob.create`), `enabled`, `schedule`, `storage`, `node`, `selection`, `guests`, `exclude`, `pool`, `mode`,
 * `compress`, `keep`, `notesTemplate`, `comment`. `digest` from the read it was reviewed on (for `backupjob.update` the
 * job's own); `confirm` for changes that destroy data (`backupjob.delete` too); `confirmName` the guest's name for a
 * delete. `backupjob.create` answers the new job's id as `newId`, `backupjob.run` a `task`.
 *
 * Incus (0.83, CT-364; `platform: incus` on host routes): `guest.create` adds `project`, `pool`, `network`, `profiles`,
 * `cloudInit` (user data, ≤ 64 KiB) and takes the image alias as `template`; `guest.clone` takes `name`, `storage`
 * (the pool), `project`, `instanceOnly`; `guest.rename` `name` (`INCUS_NAME_PATTERN`, stopped only); `guest.move`
 * `pool?`, `project?` and `confirm`; `guest.publish` `alias?`, `description?`, `snapshot?` (else stopped only), its
 * `newId` the image's fingerprint; `backup.create` `name?` (default `whombat-<yyyymmdd-hhmm>`), `expiresAt?` (default
 * 7 days), `instanceOnly?`, `optimized?`, `compression?` (`zstd`, `gzip`, `none`); `backup.restore` `guest` (whose
 * backup), `volume` (its name), `name` (the new instance, default `<name>-restored`), `storage?`, `start?` — always a
 * new instance; `backup.delete` `guest`, `volume`; `task.stop` an operation that is `cancellable`;
 * `image.download` `alias`, `type`, `project?`, `autoUpdate?` (default true); `image.refresh` and `image.delete`
 * `fingerprint`, `project?`; `profile.create` `name`, `description?`, `copyFrom?`, `project?`; `profile.update`
 * `profile`, `project?`, `set`, `delete`, `devices` (`{name: {…} | null}`), `description?` with the profile's `digest`;
 * `profile.delete` `profile`, `project?`, `confirm` (`in_use` while used, `default` never); `volume.create` `pool`,
 * `name`, `size` (`10GiB`), `contentType?` (`filesystem`, `block`), `project?`, `description?`; `volume.resize`
 * `pool`, `volume`, `size` (grow only), `project?`; `volume.delete` `pool`, `volume`, `project?`, `confirm` (`in_use`
 * while attached). Attaching a volume, adding a network card and the snapshot schedule stay `config.set` (`devices`,
 * `snapshots.schedule`). Long ones answer a `task` (`incus:<uuid>`).
 *
 * unRAID (0.83, CT-365; `platform: unraid`): `array.start`; `array.stop` `confirm`; `parity.start` `correct` (default
 * false); `parity.pause`, `parity.resume`, `parity.cancel` (`confirm`); `disk.spin_up` and `disk.spin_down` `disk` (a
 * disk's name from the detail, or `all`); `mover.start`; `plugin.check`; `plugin.update` `plugin` (a plugin's `file`,
 * or `all`; never unRAID's own: `not_allowed`) and `confirm`; `notification.archive` `id?` (left out: all);
 * `containers.check`. Guest ops on a Docker guest of unRAID with a template: `container.update` `confirm`; on Docker of
 * unRAID or libvirt: `guest.autostart` `on`. Each command answers a `task` (`unraid:<16 hex>`) but
 * `notification.archive` and `guest.autostart`, which are done at once.
 *
 * libvirt (0.84, CT-370; `platform: libvirt`, on every host that runs it): `config.get` / `config.set` with the keys of
 * `HostGuestConfig` (CD/DVD media through `cdrom<N>`, a new disk through `disk<N>` `new=`); `disk.resize` `disk`,
 * `size` (grows, live while running); `guest.create` `kind: vm`, `name` (`LIBVIRT_NAME_PATTERN`), `osVariant`, `set`,
 * `iso`, `storage` (a pool or `folder:domains`), `diskGb`, `network` or `bridge`, `start`; `guest.clone` (stopped)
 * `name`, `storage?`; `guest.rename` (stopped) `name`; `guest.delete` (stopped) `purge` (its disks and NVRAM too);
 * `backup.create` `compress?`; `backup.restore` (always a new VM, new UUID and MACs) `guest`, `volume`, `name`,
 * `storage?`, `start?`; `backup.delete` `guest`, `volume`; `volume.create` / `volume.resize` / `volume.delete` on a
 * pool (`in_use` while a VM uses it); `content.download` `url`, `filename`, `storage` (a pool or `folder:isos`);
 * `content.delete` an ISO no VM uses; `task.stop` aborts a backup or a copy; `guest.autostart` as above. Long ones
 * answer a `task` (`libvirt:<16 hex>`).
 *
 * The server's own updates (0.98, CT-500; Whombat server-updates.md SWU-01…SWU-06; `platform: host` or left out, never
 * a `guestId`): `packages.check`; `packages.install` `packages?` (only these names, `HostPackageNames`; left out:
 * everything waiting). Both answer a `task` (`pkg:<16 hex>`) at once; `task.stop` with `platform: host` stops a Check,
 * never an Install. The hosts service refuses with `unsupported` (no package manager it installs with, NixOS, unRAID,
 * an agent too old), `not_allowed` (TrueNAS, named packages on pacman), `busy` (a package task already running) and
 * `manage_disabled`.
 */
/** `app.update`'s params: the apps (Docker guest ids) and whether to take a snapshot of the server first. */
export const HostAppUpdateParams = z.object({
  apps: z
    .array(z.string().regex(/^docker:[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/))
    .min(1)
    .max(APP_UPDATE_MAX),
  /** A snapshot of the Proxmox guest the server is, first. Unsaid: whenever Whombat can take one. */
  snapshot: z.boolean().optional(),
});
export type HostAppUpdateParams = z.infer<typeof HostAppUpdateParams>;

export const HostManageRequest = z
  .object({
    op: HostManageOp,
    guestId: Id.optional(),
    /** Host routes: `pve`, `incus`, `unraid`, `libvirt`, or `host` for the package ops (default: the host's). */
    platform: HostManagePlatform.optional(),
    params: JsonObject.default({}),
    digest: z.string().max(128).optional(),
    confirm: z.boolean().optional(),
    confirmName: z.string().max(100).optional(),
  })
  .superRefine((req, ctx) => {
    if (req.op === 'app.update') {
      if (req.guestId !== undefined)
        ctx.addIssue({ code: 'custom', path: ['guestId'], message: 'Name the apps in params.apps.' });
      if (req.platform !== undefined && req.platform !== 'host')
        ctx.addIssue({
          code: 'custom',
          path: ['platform'],
          message: 'App updates run on the server itself.',
        });
      if (!HostAppUpdateParams.safeParse(req.params).success)
        ctx.addIssue({
          code: 'custom',
          path: ['params', 'apps'],
          message: `Apps are 1 to ${APP_UPDATE_MAX} Docker guests (docker:name).`,
        });
      return;
    }
    const packageOp = isHostPackageManageOp(req.op);
    if (!packageOp) {
      // `task.stop` stops a Check (`pkg:…`) with `platform: host`.
      if (req.platform === 'host' && req.op !== 'task.stop')
        ctx.addIssue({
          code: 'custom',
          path: ['platform'],
          message: 'Only the package ops run on the host itself.',
        });
      return;
    }
    if (req.platform !== undefined && req.platform !== 'host')
      ctx.addIssue({
        code: 'custom',
        path: ['platform'],
        message: 'The package ops run on the host itself.',
      });
    if (req.guestId !== undefined)
      ctx.addIssue({ code: 'custom', path: ['guestId'], message: 'The package ops take no guest.' });
    const packages = req.params.packages;
    if (packages === undefined) return;
    if (req.op !== 'packages.install')
      ctx.addIssue({ code: 'custom', path: ['params', 'packages'], message: 'Only Install takes packages.' });
    else if (!HostPackageNames.safeParse(packages).success)
      ctx.addIssue({
        code: 'custom',
        path: ['params', 'packages'],
        message: `Packages are 1 to ${HOST_PACKAGES_MAX} names.`,
      });
  });
export type HostManageRequest = z.infer<typeof HostManageRequest>;

export const HostConfigChange = z.object({
  key: z.string(),
  old: z.string().optional(),
  new: z.string().optional(),
  /** Applies at the next restart. */
  pending: z.boolean().optional(),
});
export type HostConfigChange = z.infer<typeof HostConfigChange>;

/** A change's answer: done (`changes`) or still running on the host (`task`; `hosts.task` follows it). */
export const HostManageResult = z.object({
  ok: z.boolean(),
  task: z.object({ id: z.string() }).optional(),
  newId: z.string().optional(),
  changes: z.array(HostConfigChange).optional(),
  auditId: z.string().optional(),
  /** `app.update`: the approval that asks the person (the page opens it, `?approval=`). */
  approvalNumber: z.number().int().positive().optional(),
});
export type HostManageResult = z.infer<typeof HostManageResult>;
