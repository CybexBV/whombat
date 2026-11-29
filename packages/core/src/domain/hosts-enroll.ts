/** Servers from the hosts service: adding a server (enrolment, sign in once) and pointing servers at this Whombat. */

import { z } from 'zod';
import { coreTranslator, coreTree, type WordTree } from '../i18n/catalog.js';
import { formatLocaleNumber } from '../i18n/format.js';
import { parseVaultSshHost } from '../vault/ssh.js';
import { Timestamp } from './common.js';
import type { HostRemoteToggles } from './hosts.js';
import { Id, OptS } from './hosts-fields.js';
import { HOST_MACOS_MIN_MAJOR } from './hosts-platforms.js';

/* Enrollment (Add a server, ONE-15) --------------------------------------------------------------- */

/**
 * What Whombat may do on a server it adds (0.85, CT-373; Whombat server-signin.md SI-06), chosen up front and set on
 * both sides at once: the hub's switches (`HOST_CONTROL_LEVEL_SWITCHES`) and the agent's own lock (`install.sh
 * --control <level>`). Exact: after an install the server has exactly that level, lower ones too. `full` is the
 * default in every UI (`HOST_CONTROL_LEVEL_DEFAULT`).
 */
export const HostControlLevel = z.enum(['watch', 'operate', 'full']);
export type HostControlLevel = z.infer<typeof HostControlLevel>;
export const HOST_CONTROL_LEVELS = HostControlLevel.options;
export const HOST_CONTROL_LEVEL_DEFAULT: HostControlLevel = 'full';

/** The hub's switches of each level (SI-06): `watch` read-only checks, `operate` also consoles and power, `full` all. */
export const HOST_CONTROL_LEVEL_SWITCHES: Readonly<Record<HostControlLevel, Required<HostRemoteToggles>>> = {
  watch: { console: false, power: false, hostShell: false, hostPower: false, manage: false, diagnose: true },
  operate: { console: true, power: true, hostShell: false, hostPower: false, manage: false, diagnose: true },
  full: { console: true, power: true, hostShell: true, hostPower: true, manage: true, diagnose: true },
};

const HOST_CONTROL_LEVEL_WORDS_SHAPE = {
  watch: {
    title: 0,
    line: 0,
  },
  operate: {
    title: 0,
    line: 0,
  },
  full: {
    title: 0,
    line: 0,
  },
} as const;

/** Each level's title and the line under the control, on the web and the phone. */
export function hostControlLevelWords(
  locale?: string | null,
): WordTree<typeof HOST_CONTROL_LEVEL_WORDS_SHAPE> {
  return coreTree(locale, 'host.control', HOST_CONTROL_LEVEL_WORDS_SHAPE);
}

export const HOST_CONTROL_LEVEL_WORDS: Readonly<Record<HostControlLevel, { title: string; line: string }>> =
  hostControlLevelWords('en');

/**
 * `hosts.createEnrollment`'s body (0.85, CT-374), optional: an empty POST stays valid and means `full`. Whombat
 * pre-approves every enrollment it makes (SI-07): the server is added the moment its agent asks, named `name` (else
 * its host name; a taken name gets `-2`, `-3`, …) with the level's switches.
 */
export const HostCreateEnrollmentBody = z
  .object({
    control: HostControlLevel.optional(),
    name: z.string().min(1).max(63).optional(),
  })
  .strict();
export type HostCreateEnrollmentBody = z.infer<typeof HostCreateEnrollmentBody>;

/**
 * A new enrollment: the one-line install command that dials the box's LAN address with its CA pinned (CT-374):
 * `control`, the level the command sets (it ends with `--control <level>`), and `preApproved` (SI-07), as far as the
 * hosts service says them. `installCommandWindows` is the same for a Windows PC, one line for PowerShell opened as
 * administrator (Whombat windows-servers.md); absent while the box has no Windows agent.
 */
export const HostEnrollment = z.object({
  id: Id,
  expiresAt: Timestamp,
  installCommand: z.string().min(1).max(4000),
  installCommandWindows: z.string().min(1).max(4000).optional(),
  control: HostControlLevel.optional(),
  preApproved: z.boolean().optional(),
});
export type HostEnrollment = z.infer<typeof HostEnrollment>;

/**
 * CT-374: `control`, the level an approval applies (by hand too), and `name`, the name it was made for; null when not
 * given.
 */
export const HostPendingEnrollment = z.object({
  id: Id,
  state: z.enum(['pending', 'issued', 'approved', 'rejected', 'expired']),
  hostname: z.string().nullable(),
  os: z.string().nullable(),
  address: z.string().nullable(),
  agentVersion: z.string().nullable(),
  requestedAt: Timestamp.nullable(),
  createdAt: Timestamp.nullable().optional(),
  expiresAt: Timestamp.nullable().optional(),
  serverId: OptS,
  control: HostControlLevel.nullable().optional(),
  name: z.string().nullable().optional(),
});
export type HostPendingEnrollment = z.infer<typeof HostPendingEnrollment>;

/* Sign in once (Add a server, SI-02) -------------------------------------------------------------- */

/**
 * An install job's state (0.85, CT-375; SI-02): `connecting` (Signing in), `installing` (Installing Whombat’s helper),
 * `waiting` (Waiting for its first report), then `ready` or `failed`.
 */
export const HostInstallState = z.enum(['connecting', 'installing', 'waiting', 'ready', 'failed']);
export type HostInstallState = z.infer<typeof HostInstallState>;

/** Why an install failed (SI-11); `hostInstallErrorText` has the words. */
export const HostInstallErrorCode = z.enum([
  /** SI-05 refused the address (the destination rule's own words). */
  'not_allowed',
  /** Nothing answers on that address and port. */
  'unreachable',
  /** SI-04: the server's key differs from the one the owner's Vault trusts; nothing was sent. */
  'host_key_changed',
  /** Wrong user name, password or key. */
  'sign_in_failed',
  /** Signed in with a key, and `sudo` wants a password. */
  'sudo_password_needed',
  /** The user may not use `sudo`. */
  'sudo_refused',
  /** Neither curl nor wget on the server. */
  'no_downloader',
  /** The server can't reach the agents' address of this Whombat. */
  'cant_reach_whombat',
  /** Not Linux or macOS 13 or later, an unknown architecture or init system. */
  'unsupported',
  /** Its agent reports to another Whombat (SI-08). */
  'other_whombat',
  'timed_out',
  /** Anything else (`detail` says what). */
  'failed',
]);
export type HostInstallErrorCode = z.infer<typeof HostInstallErrorCode>;

/** `HostInstall.detail`'s limit: the installer's last lines (4 KiB). */
export const HOST_INSTALL_DETAIL_MAX = 4096;

/**
 * An install job (0.85, CT-375; SI-02): Whombat signs in to a server over SSH once, installs its agent as root and
 * waits for its first report. Kept in the server's memory only, 30 minutes after it ends; `hosts.install` events say
 * when it changes. Never carries the password or the enrollment token (SI-03).
 */
export const HostInstall = z.object({
  id: Id,
  /** As typed: `host[:port]`. */
  address: z.string(),
  username: z.string(),
  control: HostControlLevel,
  state: HostInstallState,
  /** The key the server showed (`SHA256:…`); null before it did. */
  hostKey: z.object({ algorithm: z.string(), fingerprint: z.string() }).nullable(),
  /** True: first contact, the key was trusted as shown (SI-04); false: it matched the key the owner's Vault trusts. */
  hostKeyNew: z.boolean(),
  serverId: z.string().nullable(),
  /** What it is called in Whombat (may be `pve-03-2`, SI-07). */
  serverName: z.string().nullable(),
  /** “Proxmox VE 9.0 · Debian GNU/Linux 13 (trixie) · amd64”. */
  system: z.string().nullable(),
  /** SI-08: it had been added before; its agent was updated in place. */
  already: z.boolean(),
  /** SI-09: a Vault key was left on it. */
  keptKey: z.boolean(),
  error: z.object({ code: HostInstallErrorCode, message: z.string() }).nullable(),
  /**
   * With `host_key_changed` (Whombat connect-in-chat.md): the person's Vault SSH servers that trust the old key, which
   * “Trust the new one” trusts again with the key in `hostKey` (`vault.trustSshHostKey`). Absent otherwise.
   */
  pins: z
    .array(z.object({ entryId: Id, serverId: Id }))
    .max(10)
    .optional(),
  /** On failure only: the installer's last lines, password and token removed. */
  detail: z.string().max(HOST_INSTALL_DETAIL_MAX).nullable(),
  startedAt: Timestamp,
  updatedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type HostInstall = z.infer<typeof HostInstall>;

/**
 * `hosts.startInstall`'s body (0.85, CT-375; SI-02, SI-09). The password is used for this install only (and for
 * `sudo`), then forgotten (SI-03): the op is a `secret` one. `auth.kind: vault` signs in with one of the person's own
 * Vault SSH keys, its `password` only for `sudo`. `keepKey` (SI-09, off by default) leaves that entry's key, or a new
 * one, on the server.
 */
export const HostInstallBody = z
  .object({
    address: z.string().min(1).max(255),
    username: z.string().min(1).max(64),
    auth: z.discriminatedUnion('kind', [
      z.strictObject({ kind: z.literal('password'), password: z.string().min(1).max(1024) }),
      z.strictObject({
        kind: z.literal('vault'),
        entryId: Id,
        password: z.string().min(1).max(1024).optional(),
      }),
    ]),
    control: HostControlLevel,
    name: z.string().min(1).max(63).optional(),
    keepKey: z
      .union([z.strictObject({ entryId: Id }), z.strictObject({ create: z.literal(true) })])
      .optional(),
  })
  .strict();
export type HostInstallBody = z.infer<typeof HostInstallBody>;

/** The SSH port an address without one gets. */
export const HOST_INSTALL_SSH_PORT = 22;

/**
 * Reads an address as typed in Sign in once (SI-02): a host name or IP address with an optional `:port` (22 by
 * default); IPv6 in brackets when it has a port (`[2001:db8::7]:2222`), bare without. Null when it isn't one.
 */
export function parseHostInstallAddress(
  text: string,
): { host: string; hostKind: 'name' | 'ipv4' | 'ipv6'; port: number } | null {
  const raw = text.trim();
  let hostText = raw;
  let portText: string | null = null;
  if (raw.startsWith('[')) {
    const end = raw.indexOf(']');
    if (end < 0) return null;
    hostText = raw.slice(0, end + 1);
    const rest = raw.slice(end + 1);
    if (rest !== '') {
      if (!rest.startsWith(':')) return null;
      portText = rest.slice(1);
    }
  } else if (raw.split(':').length === 2) {
    const at = raw.indexOf(':');
    hostText = raw.slice(0, at);
    portText = raw.slice(at + 1);
  }
  let port = HOST_INSTALL_SSH_PORT;
  if (portText !== null) {
    if (!/^[0-9]{1,5}$/.test(portText)) return null;
    port = Number(portText);
    if (port < 1 || port > 65_535) return null;
  }
  const host = parseVaultSshHost(hostText);
  return host ? { ...host, port } : null;
}

/**
 * The words of a failed install (SI-11), as `HostInstall.error.message` carries them: `address` as typed, `name` the
 * server's name when known (`host_key_changed`, `cant_reach_whombat`), `whombat` the agents' address of this Whombat
 * (`10.100.1.160:8443`), `withKey` when the sign-in used a Vault key, `installed` when only the first report is
 * missing (`timed_out` while `waiting`), `mac` when the server is a Mac (Whombat macos-servers.md: its
 * `version` when macOS is too old). `not_allowed` takes the destination rule's own words when there are some; `failed`
 * is the fallback when nothing better is known.
 */
export function hostInstallErrorText(
  code: HostInstallErrorCode,
  ctx: {
    address: string;
    name?: string | null;
    whombat?: string | null;
    withKey?: boolean;
    installed?: boolean;
    mac?: { version: string | null };
  },
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  const address = ctx.address;
  const server = ctx.name || address;
  const min = HOST_MACOS_MIN_MAJOR;
  switch (code) {
    case 'not_allowed':
    case 'unreachable':
    case 'no_downloader':
    case 'failed':
      return tr.t(`hostInstall.${code}`, { address });
    case 'host_key_changed':
      return tr.t('hostInstall.host_key_changed', { server });
    case 'sign_in_failed':
      return tr.t(ctx.withKey ? 'hostInstall.sign_in_failed.key' : 'hostInstall.sign_in_failed.password', {
        address,
      });
    case 'sudo_password_needed':
      return tr.t('hostInstall.sudo_password_needed', { address });
    case 'sudo_refused':
      return tr.t(ctx.mac ? 'hostInstall.sudo_refused.mac' : 'hostInstall.sudo_refused', { address });
    case 'cant_reach_whombat':
      return ctx.whombat
        ? tr.t('hostInstall.cant_reach_whombat.at', { server, whombat: ctx.whombat })
        : tr.t('hostInstall.cant_reach_whombat', { server });
    case 'unsupported':
      if (ctx.mac)
        return ctx.mac.version
          ? tr.t('hostInstall.unsupported.macOld', { min, address, version: ctx.mac.version })
          : tr.t('hostInstall.unsupported.macUnknown', { min, address });
      return tr.t('hostInstall.unsupported', { address, min });
    case 'other_whombat':
      return tr.t('hostInstall.other_whombat');
    case 'timed_out':
      return ctx.installed
        ? tr.t('hostInstall.timed_out.installed')
        : tr.t('hostInstall.timed_out', { address });
  }
}

/* The Whombat's address and pointing servers here (0.117, CT-910…CT-914; Whombat backup-file.md BF-15, BF-16) ---- */

/** The port agents dial when an agent URL names none, and the one an address as people read it leaves out. */
export const HOSTS_AGENT_PORT_DEFAULT = 8443;

/**
 * An agent URL as people read it (BF-15): `wss://10.100.1.160:8443` → `10.100.1.160`, `wss://whombat.lan:9443/x` →
 * `whombat.lan:9443`, `wss://[fd00::5]:8443` → `fd00::5` (`[fd00::5]:9443` with another port). Null when it isn't a URL.
 */
export function hostsAgentAddress(agentUrl: string): string | null {
  const m =
    /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?(\[[0-9A-Fa-f:.]+\]|[^:/?#[\]]+)(?::([0-9]{1,5}))?(?:[/?#]|$)/i.exec(
      agentUrl.trim(),
    );
  if (!m) return null;
  const host = (m[1] as string).toLowerCase();
  const port = m[2] === undefined ? null : Number(m[2]);
  if (port === null || port === HOSTS_AGENT_PORT_DEFAULT) return host.replace(/^\[(.*)\]$/, '$1');
  return `${host}:${port}`;
}

/** A server that hasn't found this Whombat since its address changed: its id, name and its own address (null: unknown). */
export const HostWaitingServer = z.object({
  id: Id,
  name: z.string().min(1).max(200),
  address: z.string().min(1).max(300).nullable(),
});
export type HostWaitingServer = z.infer<typeof HostWaitingServer>;

/**
 * `hosts.addressChange` (owners; BF-16): this Whombat's address changed (`from`, `to`: addresses as people read them,
 * `hostsAgentAddress`) at `changedAt`, and these servers haven't found it five minutes later. The read answers null
 * while there is nothing to say (no change, or every server is back).
 */
export const HostAddressChange = z.object({
  from: z.string().min(1).max(300),
  to: z.string().min(1).max(300),
  changedAt: Timestamp,
  waiting: z.array(HostWaitingServer).max(500),
});
export type HostAddressChange = z.infer<typeof HostAddressChange>;

/**
 * BF-16's sentence (the Needs you item, the Servers page): “Your Whombat’s address changed from 10.100.1.160 to
 * 10.100.1.158, and 5 servers haven’t found it yet.” One server is named.
 */
export function hostsAddressChangeText(
  c: {
    from: string;
    to: string;
    waiting: readonly { name: string }[];
  },
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  const n = c.waiting.length;
  const who =
    n === 1
      ? tr.t('hostAddressChange.one', { name: `${c.waiting[0]?.name}` })
      : tr.t('hostAddressChange.many', {
          n: tr.language === 'en' ? n.toLocaleString('en-US') : formatLocaleNumber(n, locale),
        });
  return tr.t('hostAddressChange.text', { from: c.from, to: c.to, who });
}

/** The most servers one `hosts.repoint` takes. */
export const HOST_REPOINT_MAX = 100;

/** `hosts.repoint`'s body (owners; BF-15, BF-16): the servers (the hosts service's ids) to point at this Whombat. */
export const HostRepointBody = z.strictObject({
  servers: z
    .array(Id)
    .min(1)
    .max(HOST_REPOINT_MAX)
    .refine((ids) => new Set(ids).size === ids.length, 'List each server once.'),
});
export type HostRepointBody = z.infer<typeof HostRepointBody>;

/**
 * One server of a repoint job: `waiting`, `pointing` (signing in with the restorer's Vault SSH key for its address and
 * updating its agent in place), then `pointed`, `no_key` (no Vault SSH key for its address: Add a server, filled in)
 * or `failed` (`error`: the sign-in's reason, `hostInstallErrorText`'s words).
 */
export const HOST_REPOINT_SERVER_STATES = ['waiting', 'pointing', 'pointed', 'no_key', 'failed'] as const;
export const HostRepointServerState = z.enum(HOST_REPOINT_SERVER_STATES);
export type HostRepointServerState = z.infer<typeof HostRepointServerState>;

export const HostRepointState = z.enum(['running', 'done']);
export type HostRepointState = z.infer<typeof HostRepointState>;

export const HostRepointServer = z.object({
  id: Id,
  name: z.string().min(1).max(200),
  address: z.string().min(1).max(300).nullable(),
  state: HostRepointServerState,
  error: z.object({ code: HostInstallErrorCode, message: z.string() }).nullable(),
});
export type HostRepointServer = z.infer<typeof HostRepointServer>;

/**
 * A repoint job (0.117, CT-911; BF-15): Whombat signs in to each server with the owner's Vault SSH key for its address
 * (Sign in once, SI-02) and updates its agent in place to dial this Whombat at `to` (as people read it). Kept in the
 * server's memory like an install job; `hosts.repoint` events say when it changes.
 */
export const HostRepoint = z.object({
  id: Id,
  to: z.string().min(1).max(300),
  state: HostRepointState,
  servers: z.array(HostRepointServer).max(HOST_REPOINT_MAX),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type HostRepoint = z.infer<typeof HostRepoint>;

const HOST_REPOINT_WORDS_SHAPE = {
  pointThemHere: 0,
  pointItHere: 0,
  leaveThem: 0,
  states: {
    waiting: 0,
    pointing: 0,
    pointed: 0,
    no_key: 0,
    failed: 0,
  } satisfies Record<HostRepointServerState, 0>,
  /** Under a `no_key` server: what Add a server, filled in, does. */
  noKey: 0,
} as const;

/** The words of pointing servers here: the buttons and a server's state. */
export function hostRepointWords(locale?: string | null): WordTree<typeof HOST_REPOINT_WORDS_SHAPE> {
  return coreTree(locale, 'host.repoint', HOST_REPOINT_WORDS_SHAPE);
}

export const HOST_REPOINT_WORDS = hostRepointWords('en');
