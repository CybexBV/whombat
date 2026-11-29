/**
 * Incus servers and the guest Whombat runs in, as the screens show them (Whombat incus-unraid.md IU-02…IU-04, IU-08;
 * app docs/decisions/incus-unraid-wi.md AP-1557…AP-1586): the Incus part of a server's page (projects, pools, custom
 * volumes, images, profiles, networks), an instance's tabs, its configuration in groups (the hub's allowlist,
 * hosts/docs/MANAGE.md §2.5), its devices, snapshot schedules, backups, the create form, names and sizes, the
 * words of every Incus change, and the self guest (“This Whombat”: what stays allowed, what the host's power question
 * adds). Pure, shared by the web and Android.
 */
import {
  HOST_ERROR_WORDS,
  HOST_SELF_GUEST_LABEL,
  type HostBackupVolume,
  type HostChoices,
  type HostGuest,
  type HostGuestAction,
  type HostGuestConfig,
  type HostHint,
  type HostIncusDetail,
  type HostIncusImage,
  type HostIncusNetwork,
  type HostIncusPool,
  type HostManageOp,
  type HostRemoteControl,
  type HostServer,
  type HostServerDetail,
  type HostServerInfo,
  type HostStorageVolume,
  type HostTask,
  hostSelfWords,
  INCUS_NAME_PATTERN,
  selfGuestAllows,
} from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { HOSTS_ACTIONS_WORDS } from '../i18n/messages/connectionsHosts/actions';
import { HOSTS_CHECKS_WORDS } from '../i18n/messages/connectionsHosts/hostChecks';
import { HOSTS_INCUS_WORDS } from '../i18n/messages/connectionsHosts/incus';
import { formatBytesBinary } from './format';
import { parseProps } from './props';

/* Contract shapes (contracts 0.83.0, CT-363…CT-368) ------------------------------------------------- */

export type {
  HostIncusDetail,
  HostIncusImage,
  HostIncusNetwork,
  HostIncusPool,
  HostIncusProfile,
  HostIncusProfileSummary,
  HostIncusProject,
  HostNetworkLease,
  HostStorageVolume,
} from '@whombat/core/domain';

/** An image the `images:` server has (`choices.remoteImages`). */
export type HostIncusRemoteImage = NonNullable<HostChoices['remoteImages']>[number];

/* Reading a server and its guests --------------------------------------------------------------------- */

/** A server's page kind; a kind this app doesn't know reads as `standard`. */
export type ServerKind = 'proxmox' | 'standard' | 'incus' | 'unraid';

export function serverKind(s: Pick<HostServerInfo, 'platform'> | Pick<HostServer, 'platform'>): ServerKind {
  const p: string = s.platform;
  return p === 'proxmox' || p === 'incus' || p === 'unraid' ? p : 'standard';
}

/** The Incus part of a server's page (`detail.incus`), or null. */
export function incusDetail(d: HostServerDetail | null | undefined): HostIncusDetail | null {
  return d?.incus ?? null;
}

/** An Incus server gets the Incus page (IU-03): the hub's `incus` kind. */
export function isIncusServer(d: Pick<HostServerDetail, 'server'> | null | undefined): boolean {
  return !!d && serverKind(d.server) === 'incus';
}

/** The guest Whombat itself runs in (IU-02). */
export function isSelfGuest(g: Pick<HostGuest, 'self'> | null | undefined): boolean {
  return g?.self === true;
}

/** Whether this server runs the guest Whombat runs in. */
export function hostsThisWhombat(s: Pick<HostServerInfo, 'hostsThisWhombat'> | null | undefined): boolean {
  return s?.hostsThisWhombat === true;
}

/** Whether a task (an Incus operation) may be cancelled. */
export function taskCancellable(t: Pick<HostTask, 'cancellable'>): boolean {
  return t.cancellable === true;
}

/** When an Incus backup expires: `expiresAt`, else the `expires <iso>` in its notes. */
export function backupExpiresAt(b: HostBackupVolume): string | null {
  if (b.expiresAt) return b.expiresAt;
  const m = /^expires (\S+)$/.exec(b.notes ?? '');
  return m?.[1] ?? null;
}

/** `incus:web` → default project; `incus:ci/job` → project `ci`. */
export function incusRef(guestId: string): { project: string; name: string } {
  const rest = guestId.replace(/^incus:/, '');
  const at = rest.indexOf('/');
  return at < 0
    ? { project: 'default', name: rest }
    : { project: rest.slice(0, at), name: rest.slice(at + 1) };
}

/** The guest id of an instance in a project (`incus:web`, `incus:ci/job`). */
export function incusGuestId(project: string, name: string): string {
  return project && project !== 'default' ? `incus:${project}/${name}` : `incus:${name}`;
}

/* The self guest (IU-02) -------------------------------------------------------------------------------- */

/** The chip on the guest Whombat runs in. */
export const SELF_GUEST_CHIP = HOST_SELF_GUEST_LABEL;
/** The chip on the guest Whombat runs in, in a locale (English when none is given). */
export function selfGuestChip(locale?: string | null): string {
  return hostSelfWords(locale).guestLabel;
}
/** The one line where its changing actions would be, in a locale (English when none is given). */
export function selfGuestLine(locale?: string | null): string {
  return clientTree(locale, HOSTS_INCUS_WORDS).selfLine;
}
/** The one line where its changing actions would be. */
export const SELF_GUEST_LINE = selfGuestLine('en');
/** The hub's and the server's refusal (`self_guest`). */
export const SELF_GUEST_REFUSED = HOST_ERROR_WORDS.self_guest;

/** Whether a power or snapshot action may be done to this guest: anything, unless it's the self guest's refusal. */
export function selfAllowsAction(g: Pick<HostGuest, 'self'>, action: HostGuestAction): boolean {
  return !isSelfGuest(g) || selfGuestAllows({ action });
}

/** Whether a change may be made to this guest (`asNew`: it makes a new guest, as an Incus restore always does). */
export function selfAllowsOp(g: Pick<HostGuest, 'self'>, op: HostManageOp, asNew = false): boolean {
  return !isSelfGuest(g) || selfGuestAllows({ op, asNew });
}

/**
 * What the host's power question says (ONE-12, IU-02): the guests stop, and on a server that runs this Whombat,
 * “This Whombat goes down too.”
 */
export function hostPowerBody(
  action: 'host_reboot' | 'host_shutdown',
  thisWhombat: boolean,
  locale?: string | null,
): string {
  const w = clientTree(locale, HOSTS_ACTIONS_WORDS).power;
  const down = thisWhombat ? ` ${hostSelfWords(locale).serverPower}` : '';
  return interpolate(action === 'host_reboot' ? w.reboot : w.shutdown, { down });
}

/* Tabs ---------------------------------------------------------------------------------------------- */

export type IncusServerTab =
  | 'summary'
  | 'guests'
  | 'storage'
  | 'images'
  | 'network'
  | 'backups'
  | 'sensors'
  | 'system';

export const INCUS_SERVER_TABS: readonly IncusServerTab[] = [
  'summary',
  'guests',
  'storage',
  'images',
  'network',
  'backups',
  'sensors',
  'system',
];

export function incusServerTabWords(locale?: string | null): Record<IncusServerTab, string> {
  return clientTree(locale, HOSTS_CHECKS_WORDS).tabs.incusServer;
}

export const INCUS_SERVER_TAB_WORDS: Record<IncusServerTab, string> = incusServerTabWords('en');

export function parseIncusServerTab(v: unknown): IncusServerTab {
  return typeof v === 'string' && (INCUS_SERVER_TABS as readonly string[]).includes(v)
    ? (v as IncusServerTab)
    : 'summary';
}

export type IncusGuestTab = 'summary' | 'config' | 'devices' | 'snapshots' | 'backups' | 'tasks' | 'log';

export function incusGuestTabWords(locale?: string | null): Record<IncusGuestTab, string> {
  return clientTree(locale, HOSTS_CHECKS_WORDS).tabs.incusGuest;
}

export const INCUS_GUEST_TAB_WORDS: Record<IncusGuestTab, string> = incusGuestTabWords('en');

/**
 * An Incus instance's tabs (IU-04): Summary always; Configuration, Devices, Backups, Tasks and Log with Manage on;
 * Snapshots with power or Manage (the hub lists them under either, HS-29).
 */
export function incusGuestTabs(rc: HostRemoteControl | undefined, manageable: boolean): IncusGuestTab[] {
  const tabs: IncusGuestTab[] = ['summary'];
  if (manageable) tabs.push('config', 'devices');
  if (manageable || rc?.power) tabs.push('snapshots');
  if (manageable) tabs.push('backups', 'tasks', 'log');
  return tabs;
}

export function parseIncusGuestTab(v: unknown, allowed: readonly IncusGuestTab[]): IncusGuestTab {
  return typeof v === 'string' && (allowed as readonly string[]).includes(v)
    ? (v as IncusGuestTab)
    : 'summary';
}

/* Values ------------------------------------------------------------------------------------------------- */

/** Incus's booleans (`true`, `yes`, `on`, `1`). */
export function incusOn(v: string | undefined, fallback = false): boolean {
  if (v === undefined || v === '') return fallback;
  return /^(true|yes|on|1)$/i.test(v.trim());
}

const SIZE_UNITS: Record<string, number> = {
  B: 1,
  kB: 1e3,
  MB: 1e6,
  GB: 1e9,
  TB: 1e12,
  PB: 1e15,
  KiB: 1024,
  MiB: 1024 ** 2,
  GiB: 1024 ** 3,
  TiB: 1024 ** 4,
  PiB: 1024 ** 5,
};

/** An Incus size (“16GiB”, “512MiB”, “10GB”, “1073741824”) in bytes; null for a percentage or nonsense. */
export function incusSizeBytes(v: string | undefined): number | null {
  const m = /^(\d+(?:\.\d+)?)\s*(B|kB|MB|GB|TB|PB|KiB|MiB|GiB|TiB|PiB)?$/.exec(v?.trim() ?? '');
  if (!m) return null;
  return Math.round(Number(m[1]) * (SIZE_UNITS[m[2] ?? 'B'] ?? 1));
}

/** Bytes as Incus writes sizes (“48GiB”, “512MiB”): whole units only, else the next smaller one. */
export function incusSizeString(bytes: number): string {
  for (const [unit, n] of [
    ['TiB', 1024 ** 4],
    ['GiB', 1024 ** 3],
    ['MiB', 1024 ** 2],
    ['KiB', 1024],
  ] as const)
    if (bytes >= n && bytes % n === 0) return `${bytes / n}${unit}`;
  return `${Math.round(bytes)}B`;
}

/** “4 CPUs”, “CPUs 0-3”, “1 CPU”. */
export function cpuWords(v: string | undefined, locale?: string | null): string {
  const s = (v ?? '').trim();
  const w = clientTree(locale, HOSTS_INCUS_WORDS);
  if (/^\d+$/.test(s)) return w.cpus(Number(s));
  return s ? interpolate(w.cpuSet, { set: s }) : '';
}

/** “16 GiB”, “half of the server’s” (50%), the raw value otherwise. */
export function memoryWords(v: string | undefined, locale?: string | null): string {
  const s = (v ?? '').trim();
  const pct = /^(\d+)%$/.exec(s);
  if (pct) return interpolate(clientTree(locale, HOSTS_INCUS_WORDS).memoryPct, { pct: pct[1] ?? '' });
  const b = incusSizeBytes(s);
  return b != null ? formatBytesBinary(b) : s;
}

const pad2 = (n: string) => n.padStart(2, '0');

const ALIAS_KEYS = {
  '@hourly': 'hourly',
  '@daily': 'daily',
  '@midnight': 'midnight',
  '@weekly': 'weekly',
  '@monthly': 'monthly',
  '@annually': 'yearly',
  '@yearly': 'yearly',
  '@startup': 'startup',
  '@never': 'never',
} as const;
const CRON_DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] as const;

/** A snapshot schedule in words: “Every day at 03:00”, “Every 6 hours”, “cron 0 3 * * 1” for the rest. */
export function scheduleWords(v: string | undefined, locale?: string | null): string {
  const s = (v ?? '').trim();
  if (!s) return '';
  const w = clientTree(locale, HOSTS_INCUS_WORDS).schedule;
  const alias = Object.hasOwn(ALIAS_KEYS, s) ? ALIAS_KEYS[s as keyof typeof ALIAS_KEYS] : undefined;
  if (alias) return w.aliases[alias];
  const f = s.split(/\s+/);
  if (f.length === 5) {
    const [min, hour, dom, mon, dow] = f as [string, string, string, string, string];
    const num = (x: string) => /^\d{1,2}$/.test(x);
    const time = `${pad2(hour)}:${pad2(min)}`;
    if (num(min) && num(hour) && dom === '*' && mon === '*' && dow === '*')
      return interpolate(w.everyDayAt, { time });
    const every = /^\*\/(\d+)$/.exec(hour);
    if (num(min) && every && dom === '*' && mon === '*' && dow === '*')
      return every[1] === '1' ? w.aliases.hourly : interpolate(w.everyHours, { hours: every[1] ?? '' });
    if (num(min) && hour === '*' && dom === '*' && mon === '*' && dow === '*') return w.aliases.hourly;
    const day = CRON_DAYS[Number(dow) % 7];
    if (num(min) && num(hour) && dom === '*' && mon === '*' && /^[0-7]$/.test(dow) && day)
      return interpolate(w.dayAt, { day: w.days[day], time });
  }
  return interpolate(w.cron, { cron: s });
}

/** A schedule Incus takes: a cron line (5 fields) or one of its @words; empty is fine (none). */
export function scheduleError(v: string, locale?: string | null): string | null {
  const s = v.trim();
  if (!s) return null;
  if (s.startsWith('@')) return Object.hasOwn(ALIAS_KEYS, s) ? null : checks(locale).scheduleAlias;
  const f = s.split(/\s+/);
  if (f.length !== 5 || !f.every((x) => /^[0-9*/,-]+$/.test(x))) return checks(locale).scheduleCron;
  return null;
}

const checks = (locale?: string | null) => clientTree(locale, HOSTS_CHECKS_WORDS).incus;

/** How long Incus keeps a snapshot (“2w” → “2 weeks”, “1d 12H” → “1 day 12 hours”); Incus's M is minutes, m months. */
export function expiryWords(v: string | undefined, locale?: string | null): string {
  const s = (v ?? '').trim();
  if (!s) return '';
  const parts = s.split(/\s+/).map((p) => /^(\d+)([MHdwmy])$/.exec(p));
  if (parts.some((p) => !p)) return s;
  const units = clientTree(locale, HOSTS_INCUS_WORDS).expiry;
  return parts
    .map((p) => {
      const [, n, u] = p as RegExpExecArray;
      return units[u as keyof typeof units](Number(n));
    })
    .join(' ');
}

export function expiryError(v: string, locale?: string | null): string | null {
  const s = v.trim();
  if (!s) return null;
  return s.split(/\s+/).every((p) => /^\d+[MHdwmy]$/.test(p)) ? null : checks(locale).expiry;
}

export function cpuError(v: string, locale?: string | null): string | null {
  const s = v.trim();
  if (!s) return null;
  if (/^\d+$/.test(s)) return Number(s) >= 1 && Number(s) <= 512 ? null : checks(locale).cpus;
  return /^\d{1,4}(-\d{1,4})?(,\d{1,4}(-\d{1,4})?)*$/.test(s) ? null : checks(locale).cpuSet;
}

export function memoryError(v: string, locale?: string | null): string | null {
  const s = v.trim();
  if (!s) return null;
  const w = checks(locale);
  const pct = /^(\d{1,3})%$/.exec(s);
  if (pct) return Number(pct[1]) >= 1 && Number(pct[1]) <= 100 ? null : w.memoryShare;
  const b = incusSizeBytes(s);
  if (b == null || !/[A-Za-z]$/.test(s)) return w.memorySize;
  return b >= 16 * 1024 ** 2 ? null : w.memoryMin;
}

export function wholeError(v: string, max = 4_000_000_000, locale?: string | null): string | null {
  const s = v.trim();
  if (!s) return null;
  return /^\d{1,10}$/.test(s) && Number(s) <= max ? null : checks(locale).whole;
}

/** A `user.*` key Incus takes. */
export function userKeyError(key: string, locale?: string | null): string | null {
  return /^user\.[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(key.trim()) ? null : checks(locale).userKey;
}

/** An instance name Incus takes (§2.2: `^[a-zA-Z][a-zA-Z0-9-]{0,62}$`). */
export function incusNameError(name: string, locale?: string | null): string | null {
  const w = clientTree(locale, HOSTS_INCUS_WORDS).name;
  const n = name.trim();
  if (!n) return w.empty;
  if (!/^[a-zA-Z]/.test(n)) return w.letter;
  if (!INCUS_NAME_PATTERN.test(n)) return w.chars;
  if (n.endsWith('-')) return w.end;
  return null;
}

/** A profile, volume or alias name (letters, digits, “.”, “_”, “-”; aliases may have “/”). */
export function incusObjectNameError(
  name: string,
  opts: { slash?: boolean } = {},
  locale?: string | null,
): string | null {
  const w = checks(locale);
  const n = name.trim();
  if (!n) return w.giveName;
  const re = opts.slash
    ? /^[A-Za-z0-9][A-Za-z0-9._-]*(\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/
    : /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
  return re.test(n) ? null : opts.slash ? w.objectCharsSlash : w.objectChars;
}

/** A size typed in GiB (“10”) as Incus's “10GiB”, or the error. */
export function gibError(v: string, min = 1, locale?: string | null): string | null {
  const s = v.trim();
  if (!/^\d+$/.test(s)) return checks(locale).gibWhole;
  return Number(s) >= min && Number(s) <= 1_048_576 ? null : interpolate(checks(locale).gibMin, { min });
}

/* Configuration in groups (MANAGE.md §2.5) -------------------------------------------------------------- */

export type IncusFieldKind =
  | 'cpu'
  | 'memory'
  | 'bool'
  | 'int'
  | 'seconds'
  | 'schedule'
  | 'expiry'
  | 'text'
  | 'notes';

export interface IncusField {
  key: string;
  label: string;
  kind: IncusFieldKind;
  /** What it means when the key isn't set. */
  unset: string;
  hint?: string;
  /** Words for on and off (booleans). */
  on?: string;
  off?: string;
  containersOnly?: boolean;
}

export type IncusGroupId = 'resources' | 'boot' | 'security' | 'snapshots' | 'notes';

export interface IncusGroup {
  id: IncusGroupId;
  title: string;
  fields: IncusField[];
}

type FieldShape = Pick<IncusField, 'key' | 'kind' | 'containersOnly'>;

const INCUS_GROUP_SHAPES: readonly { id: IncusGroupId; fields: FieldShape[] }[] = [
  {
    id: 'resources',
    fields: [
      { key: 'limits.cpu', kind: 'cpu' },
      { key: 'limits.memory', kind: 'memory' },
      { key: 'limits.memory.swap', kind: 'bool', containersOnly: true },
      { key: 'limits.processes', kind: 'int', containersOnly: true },
    ],
  },
  {
    id: 'boot',
    fields: [
      { key: 'boot.autostart', kind: 'bool' },
      { key: 'boot.autostart.priority', kind: 'int' },
      { key: 'boot.autostart.delay', kind: 'seconds' },
      { key: 'boot.host_shutdown_timeout', kind: 'seconds' },
    ],
  },
  {
    id: 'security',
    fields: [
      { key: 'security.protection.delete', kind: 'bool' },
      { key: 'security.nesting', kind: 'bool', containersOnly: true },
    ],
  },
  {
    id: 'snapshots',
    fields: [
      { key: 'snapshots.schedule', kind: 'schedule' },
      { key: 'snapshots.expiry', kind: 'expiry' },
      { key: 'snapshots.pattern', kind: 'text' },
    ],
  },
  { id: 'notes', fields: [{ key: 'description', kind: 'notes' }] },
];

/** The settings Whombat changes, grouped as the Configuration tab shows them (Profiles come after), in a language. */
export function incusGroups(locale?: string | null): readonly IncusGroup[] {
  const w = clientTree(locale, HOSTS_CHECKS_WORDS).incusConfig;
  return INCUS_GROUP_SHAPES.map((g) => ({
    id: g.id,
    title: w.groups[g.id],
    fields: g.fields.map((f) => ({ ...f, ...w.fields[f.key.replaceAll('.', '_') as keyof typeof w.fields] })),
  }));
}

export const INCUS_GROUPS: readonly IncusGroup[] = incusGroups();

/** The fields of a group that apply to this kind of instance. */
export function groupFields(g: IncusGroup, kind: HostGuest['kind']): IncusField[] {
  return g.fields.filter((f) => !f.containersOnly || kind === 'container');
}

/** Every key a group shows. */
export const INCUS_GROUP_KEYS: ReadonlySet<string> = new Set(
  INCUS_GROUPS.flatMap((g) => g.fields.map((f) => f.key)),
);

/** How a field's value reads (“4 CPUs”, “Every day at 03:00”), or its unset words. */
export function fieldWords(f: IncusField, v: string | undefined, locale?: string | null): string {
  if (v === undefined || v === '') return f.unset;
  switch (f.kind) {
    case 'cpu':
      return cpuWords(v, locale);
    case 'memory':
      return memoryWords(v, locale);
    case 'bool':
      return incusOn(v) ? (f.on ?? checks(locale).yes) : (f.off ?? checks(locale).no);
    case 'seconds':
      return `${v} s`;
    case 'schedule':
      return scheduleWords(v, locale);
    case 'expiry':
      return expiryWords(v, locale);
    default:
      return v;
  }
}

/** What is wrong with a value typed for a field. */
export function fieldError(f: IncusField, v: string, locale?: string | null): string | null {
  switch (f.kind) {
    case 'cpu':
      return cpuError(v, locale);
    case 'memory':
      return memoryError(v, locale);
    case 'int':
    case 'seconds':
      return wholeError(v, undefined, locale);
    case 'schedule':
      return scheduleError(v, locale);
    case 'expiry':
      return expiryError(v, locale);
    case 'text':
      return v.trim().length > 200 || /\s/.test(v.trim()) ? checks(locale).oneWord : null;
    default:
      return null;
  }
}

/** The instance's own `user.*` keys and the ones from its profiles, in order. */
export function userKeys(values: Record<string, string>): string[] {
  return Object.keys(values)
    .filter((k) => k.startsWith('user.'))
    .sort();
}

/**
 * Keys no group shows and that aren't `user.*` or devices (`raw.*`, `security.privileged`, `image.*`,
 * `environment.*`, `cloud-init.*` …): shown as they are, the restricted ones locked.
 */
export function incusOtherKeys(values: Record<string, string>): string[] {
  return Object.keys(values)
    .filter(
      (k) =>
        !INCUS_GROUP_KEYS.has(k) &&
        !k.startsWith('user.') &&
        !k.startsWith('device.') &&
        !k.startsWith('image.'),
    )
    .sort();
}

/** Keys that come from a profile (the instance doesn't set them itself). */
export function isInherited(cfg: Pick<HostGuestConfig, 'inherited'> | undefined, key: string): boolean {
  return !!cfg?.inherited?.includes(key);
}

/** The words a locked Incus key shows (“Change this with the incus command”). */
export function incusLockWords(locale?: string | null): string {
  return clientTree(locale, HOSTS_INCUS_WORDS).lockWords;
}

/** The words a locked Incus key shows, in English. */
export const INCUS_LOCK_WORDS = incusLockWords('en');

/* Devices ------------------------------------------------------------------------------------------------ */

export interface IncusDevice {
  name: string;
  type: string;
  props: Record<string, string>;
  /** The config value (`type=disk,path=/,pool=default`). */
  raw: string;
  /** From a profile: the instance can't remove it. */
  inherited: boolean;
  /** Only the incus command changes it (a macvlan NIC, a host path, a GPU). */
  restricted: boolean;
}

/** A device string's options (an item without “=” continues the previous value: `vlan.tagged=10,20`). */
function propsOf(raw: string): Record<string, string> {
  return Object.fromEntries(parseProps(raw).map((i) => [i.key, i.value]));
}

/** The instance's devices (`device.<name>`, its profiles' included), root disk first, then NICs, then the rest. */
export function incusDevices(
  cfg: Pick<HostGuestConfig, 'values' | 'inherited' | 'restricted'> | undefined,
): IncusDevice[] {
  if (!cfg) return [];
  const rank = (d: IncusDevice) => (isRootDisk(d) ? 0 : d.type === 'nic' ? 1 : d.type === 'disk' ? 2 : 3);
  return Object.entries(cfg.values)
    .filter(([k]) => k.startsWith('device.'))
    .map(([k, raw]) => {
      const props = propsOf(raw);
      return {
        name: k.slice('device.'.length),
        type: props.type ?? '',
        props,
        raw,
        inherited: !!cfg.inherited?.includes(k),
        restricted: !!cfg.restricted?.includes(k),
      };
    })
    .sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

export function isRootDisk(d: Pick<IncusDevice, 'type' | 'props'>): boolean {
  return d.type === 'disk' && d.props.path === '/' && !d.props.source;
}

/** A device in words: its title and its line under it. */
export function deviceWords(d: IncusDevice, sizeBytes?: number | null): { title: string; sub: string } {
  const p = d.props;
  if (d.type === 'nic') {
    const on = p.network
      ? `On the ${p.network} network`
      : p.nictype === 'bridged' && p.parent
        ? `On the host bridge ${p.parent}`
        : p.nictype && p.parent
          ? `${p.nictype} on ${p.parent}`
          : p.nictype
            ? p.nictype
            : 'Network card';
    const extra = [
      p.name ? `${p.name} inside` : '',
      p['ipv4.address'] ? `fixed address ${p['ipv4.address']}` : '',
    ]
      .filter(Boolean)
      .join(' · ');
    return { title: 'Network card', sub: [on, extra].filter(Boolean).join(' · ') };
  }
  if (d.type === 'disk') {
    if (isRootDisk(d)) {
      const size = p.size ? memoryWords(p.size) : sizeBytes ? formatBytesBinary(sizeBytes) : null;
      return {
        title: 'Root disk',
        sub: size ? `${size} on pool ${p.pool ?? '?'}` : `On pool ${p.pool ?? '?'}, the pool’s default size`,
      };
    }
    if (p.pool && p.source)
      return { title: 'Volume', sub: `${p.source} on pool ${p.pool}${p.path ? ` · at ${p.path}` : ''}` };
    if (p.source) return { title: 'Host folder', sub: `${p.source}${p.path ? ` → ${p.path}` : ''}` };
    return { title: 'Disk', sub: p.path ?? '' };
  }
  return { title: d.type ? `${d.type.charAt(0).toUpperCase()}${d.type.slice(1)}` : 'Device', sub: d.raw };
}

/** The first free device name with a stem (`eth1`, `data0`). */
export function freeDeviceName(values: Record<string, string>, stem: string): string {
  for (let i = 0; i < 64; i++) if (!(`device.${stem}${i}` in values)) return `${stem}${i}`;
  return `${stem}${Date.now() % 1000}`;
}

/** A NIC as Incus stores it: on an Incus network, or bridged to a host bridge (the hub's allowlist). */
export function nicValue(o: { network?: string; bridge?: string; name: string }): string {
  return o.network
    ? `type=nic,name=${o.name},network=${o.network}`
    : `type=nic,name=${o.name},nictype=bridged,parent=${o.bridge ?? ''}`;
}

/** A custom volume of a pool, mounted in a container at `path` (a VM gets it as a disk without a path). */
export function volumeDiskValue(o: { pool: string; volume: string; path?: string }): string {
  return ['type=disk', ...(o.path ? [`path=${o.path}`] : []), `pool=${o.pool}`, `source=${o.volume}`].join(
    ',',
  );
}

/** A folder inside a container: absolute, no spaces or commas. */
export function incusPathError(path: string, locale?: string | null): string | null {
  const p = path.trim();
  if (!p) return checks(locale).pathEmpty;
  return /^\/[^\s,]*$/.test(p) && p !== '/' ? null : checks(locale).pathAbsolute;
}

/** The root disk's size: its `size=`, else what the hub read from the pool (`disks`). */
export function rootDiskBytes(cfg: HostGuestConfig | undefined): number | null {
  const root = incusDevices(cfg).find(isRootDisk);
  const own = incusSizeBytes(root?.props.size);
  if (own != null) return own;
  return cfg?.disks?.find((d) => d.path === '/')?.sizeBytes ?? null;
}

/* Snapshots, backups ------------------------------------------------------------------------------------ */

export const SCHEDULE_PRESETS: readonly { value: string; label: string }[] = [
  { value: '', label: 'None' },
  { value: '@hourly', label: 'Every hour' },
  { value: '@daily', label: 'Every day' },
  { value: '@weekly', label: 'Every week' },
  { value: 'custom', label: 'Custom…' },
];

export const EXPIRY_PRESETS: readonly { value: string; label: string }[] = [
  { value: '', label: 'Until removed' },
  { value: '1d', label: '1 day' },
  { value: '1w', label: '1 week' },
  { value: '2w', label: '2 weeks' },
  { value: '1m', label: '1 month' },
  { value: '3m', label: '3 months' },
  { value: 'custom', label: 'Custom…' },
];

/** Which preset a value is (`custom` for any other). */
export function presetOf(list: readonly { value: string }[], v: string | undefined): string {
  const s = (v ?? '').trim();
  return list.some((p) => p.value === s && p.value !== 'custom') ? s : 'custom';
}

const two = (n: number) => String(n).padStart(2, '0');

/** A backup's default name (§2.2): `whombat-20261017-1430`. */
export function incusBackupName(now: number): string {
  const d = new Date(now);
  return `whombat-${d.getFullYear()}${two(d.getMonth() + 1)}${two(d.getDate())}-${two(d.getHours())}${two(d.getMinutes())}`;
}

export const BACKUP_KEEP_DAYS: readonly { value: string; label: string }[] = [
  { value: '1', label: '1 day' },
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];

export const BACKUP_COMPRESSION: readonly { value: string; label: string }[] = [
  { value: 'zstd', label: 'ZSTD (fast and small)' },
  { value: 'gzip', label: 'GZIP (works everywhere)' },
  { value: 'none', label: 'None' },
];

/** `backup.create` params for an Incus instance: it expires after `days` (Incus deletes it then). */
export function incusBackupParams(o: {
  name: string;
  days: number;
  instanceOnly: boolean;
  optimized: boolean;
  compression: string;
  now: number;
}) {
  return {
    ...(o.name.trim() ? { name: o.name.trim() } : {}),
    expiresAt: new Date(o.now + Math.max(1, o.days) * 86_400_000).toISOString(),
    instanceOnly: o.instanceOnly,
    optimized: o.optimized,
    compression: o.compression,
  };
}

/** A backup name Incus takes (no “/”). */
export function backupNameError(name: string, locale?: string | null): string | null {
  const n = name.trim();
  if (!n) return null;
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(n) ? null : checks(locale).objectChars;
}

/** “expires in 6 days”, “expired”, “kept until deleted”. */
export function expiryText(at: string | null, now: number, locale?: string | null): string {
  const w = clientTree(locale, HOSTS_INCUS_WORDS).expires;
  if (!at) return w.kept;
  const ms = Date.parse(at) - now;
  if (!Number.isFinite(ms)) return '';
  if (ms <= 0) return w.expired;
  const days = Math.round(ms / 86_400_000);
  if (days >= 1) return w.days(days);
  return w.hours(Math.max(1, Math.round(ms / 3_600_000)));
}

/** Whether a snapshot schedule covers the instance (its own or a profile's: `config.get` reads the expanded one). */
export function hasSnapshotSchedule(values: Record<string, string> | undefined): boolean {
  const s = values?.['snapshots.schedule']?.trim();
  return !!s && s !== '@never';
}

/* Create (IU-04) ---------------------------------------------------------------------------------------- */

export interface IncusNewForm {
  name: string;
  project: string;
  type: 'container' | 'vm';
  /** A local alias or fingerprint, or `images:debian/13`. */
  image: string;
  profiles: string[];
  pool: string;
  /** '' = from the profiles. */
  network: string;
  cpu: string;
  memory: string;
  /** GiB; '' = the pool's default. */
  diskGb: string;
  cloudInit: string;
  start: boolean;
}

/** The `images:` server's common images (§2.2), when the host's choices don't list them. */
export const INCUS_COMMON_IMAGES: readonly string[] = [
  'debian/13',
  'debian/12',
  'ubuntu/24.04',
  'ubuntu/22.04',
  'alpine/3.22',
  'fedora/42',
  'archlinux',
  'rockylinux/9',
  'nixos/25.05',
];

/** An image a create can pick: from the server first, then the `images:` server. */
export interface IncusImageOption {
  value: string;
  label: string;
  group: 'On this server' | 'From images.linuxcontainers.org';
  cloud: boolean;
}

interface ChoiceImage {
  fingerprint?: string;
  aliases?: string[];
  description?: string;
  type?: string;
}

function remoteImagesOf(c: HostChoices | undefined): HostIncusRemoteImage[] {
  const listed = (c as { remoteImages?: HostIncusRemoteImage[] } | undefined)?.remoteImages;
  if (listed?.length) return listed;
  return INCUS_COMMON_IMAGES.flatMap((alias) => [
    { alias, description: alias, type: 'container' as const },
    { alias, description: alias, type: 'virtual-machine' as const },
    { alias: `${alias}/cloud`, description: `${alias} with cloud-init`, type: 'container' as const },
    { alias: `${alias}/cloud`, description: `${alias} with cloud-init`, type: 'virtual-machine' as const },
  ]);
}

/** Whether an image reads cloud-init user data (the `/cloud` variants, or a local image that says so). */
export function isCloudImage(ref: string, description = ''): boolean {
  return /\/cloud$/.test(ref.trim()) || /cloud/i.test(description);
}

/** The images a create offers for a type: the server's first (by alias), then the `images:` server's. */
export function incusImageOptions(
  c: HostChoices | undefined,
  type: IncusNewForm['type'],
): IncusImageOption[] {
  const want = type === 'vm' ? 'virtual-machine' : 'container';
  const local: IncusImageOption[] = ((c?.images ?? []) as ChoiceImage[])
    .filter((i) => i.type === want)
    .map((i) => {
      const ref = i.aliases?.[0] ?? i.fingerprint?.slice(0, 12) ?? '';
      return {
        value: ref,
        label: i.description ? `${i.description}${i.aliases?.[0] ? ` (${i.aliases[0]})` : ''}` : ref,
        group: 'On this server' as const,
        cloud: isCloudImage(ref, i.description ?? ''),
      };
    })
    .filter((o) => o.value);
  const remote: IncusImageOption[] = remoteImagesOf(c)
    .filter((i) => i.type === want)
    .map((i) => ({
      value: `images:${i.alias}`,
      label: `images:${i.alias}`,
      group: 'From images.linuxcontainers.org' as const,
      cloud: isCloudImage(i.alias, i.description),
    }));
  const seen = new Set<string>();
  return [...local, ...remote].filter((o) => !seen.has(o.value) && seen.add(o.value));
}

/** The projects a create can go to (`choices.projects`, else `default`). */
export function incusProjects(c: HostChoices | undefined): string[] {
  const p = (c as { projects?: string[] } | undefined)?.projects;
  return p?.length ? p : ['default'];
}

export function incusNewDefaults(c: HostChoices | undefined, project = 'default'): IncusNewForm {
  const first = incusImageOptions(c, 'container').find((o) => o.group === 'On this server');
  return {
    name: '',
    project,
    type: 'container',
    image: first?.value ?? 'images:debian/13',
    profiles: c?.profiles?.includes('default') ? ['default'] : [],
    pool: c?.storages.find((s) => s.id === 'default')?.id ?? c?.storages[0]?.id ?? '',
    network: '',
    cpu: '',
    memory: '',
    diskGb: '',
    cloudInit: '',
    start: true,
  };
}

export type IncusNewErrors = Partial<Record<keyof IncusNewForm, string>>;

export function incusNewErrors(f: IncusNewForm, locale?: string | null): IncusNewErrors {
  const w = checks(locale);
  const e: IncusNewErrors = {};
  const name = incusNameError(f.name, locale);
  if (name) e.name = name;
  if (!f.image.trim()) e.image = w.pickOrTypeImage;
  else if (!/^[A-Za-z0-9:][A-Za-z0-9._:/-]*$/.test(f.image.trim())) e.image = w.imageAlias;
  const cpu = cpuError(f.cpu, locale);
  if (cpu) e.cpu = cpu;
  const mem = memoryError(f.memory, locale);
  if (mem) e.memory = mem;
  if (f.diskGb.trim()) {
    const d = gibError(f.diskGb, undefined, locale);
    if (d) e.diskGb = d;
  }
  if (new TextEncoder().encode(f.cloudInit).length > 64 * 1024) e.cloudInit = w.cloudInitMax;
  else if (f.cloudInit.trim() && !/^#cloud-config|^#!/.test(f.cloudInit.trim()))
    e.cloudInit = w.cloudInitStart;
  return e;
}

/** `guest.create` params for an Incus instance (§2.2): what is left empty comes from the profiles. */
export function incusNewParams(f: IncusNewForm, cloud: boolean) {
  const set: Record<string, string> = {};
  if (f.cpu.trim()) set['limits.cpu'] = f.cpu.trim();
  if (f.memory.trim()) set['limits.memory'] = f.memory.trim();
  if (f.diskGb.trim())
    set['device.root'] = `type=disk,path=/,pool=${f.pool || 'default'},size=${f.diskGb.trim()}GiB`;
  return {
    platform: 'incus' as const,
    kind: f.type,
    name: f.name.trim(),
    image: f.image.trim(),
    profiles: f.profiles,
    ...(f.project && f.project !== 'default' ? { project: f.project } : {}),
    ...(f.pool ? { pool: f.pool } : {}),
    ...(f.network ? { network: f.network } : {}),
    ...(cloud && f.cloudInit.trim() ? { cloudInit: f.cloudInit } : {}),
    start: f.start,
    set,
  };
}

/** The platform's field errors on the create form's fields. */
export const INCUS_NEW_ERROR_FIELDS: Record<string, keyof IncusNewForm> = {
  name: 'name',
  image: 'image',
  project: 'project',
  pool: 'pool',
  network: 'network',
  cloud_init: 'cloudInit',
  cloudInit: 'cloudInit',
  'limits.cpu': 'cpu',
  'limits.memory': 'memory',
  'device.root': 'diskGb',
};

/** “# cloud-config” to start from. */
export const CLOUD_INIT_EXAMPLE = `#cloud-config
packages:
  - curl
`;

/* Host level ----------------------------------------------------------------------------------------- */

/** A pool's use in percent, or null. */
export function poolPct(p: Pick<HostIncusPool, 'usedBytes' | 'totalBytes'>): number | null {
  return p.usedBytes != null && p.totalBytes ? (p.usedBytes / p.totalBytes) * 100 : null;
}

/** “84 GiB / 1.5 TiB”. */
export function poolUseText(p: Pick<HostIncusPool, 'usedBytes' | 'totalBytes'>): string {
  return p.totalBytes
    ? `${formatBytesBinary(p.usedBytes)} / ${formatBytesBinary(p.totalBytes)}`
    : formatBytesBinary(p.usedBytes);
}

/** The pool hint's threshold (IU-08). */
export const POOL_FULL_PCT = 85;

/** “Container image”, “VM image”. */
export function imageTypeWord(t: HostIncusImage['type']): string {
  return t === 'virtual-machine' ? 'VM' : 'Container';
}

/** An image's name: its first alias, else its description, else the short fingerprint. */
export function imageName(i: Pick<HostIncusImage, 'aliases' | 'description' | 'fingerprint'>): string {
  return i.aliases[0] ?? (i.description || i.fingerprint.slice(0, 12));
}

/** Images newest first within their project. */
export function sortImages(list: readonly HostIncusImage[]): HostIncusImage[] {
  return [...list].sort(
    (a, b) => a.project.localeCompare(b.project) || (b.uploadedAt ?? '').localeCompare(a.uploadedAt ?? ''),
  );
}

/** An alias the images server knows: `debian/13`, `ubuntu/24.04/cloud` (no `images:` in front). */
export function remoteAliasError(alias: string, locale?: string | null): string | null {
  const a = alias.trim().replace(/^images:/, '');
  if (!a) return checks(locale).remoteEmpty;
  return /^[a-z0-9][a-z0-9._-]*(\/[a-z0-9][a-z0-9._-]*)*$/i.test(a) ? null : checks(locale).remoteAlias;
}

/** “incusbr0 · 10.62.52.1/24 · NAT”. */
export function networkWords(n: HostIncusNetwork): string {
  return [n.ipv4, n.ipv6, n.nat ? 'NAT' : null].filter(Boolean).join(' · ');
}

/** “Used by 4”, “Not used”. */
export function usedByText(n: number, locale?: string | null): string {
  const w = checks(locale);
  return n ? interpolate(w.usedBy, { n }) : w.notUsed;
}

/** The volume's content type in words. */
export function volumeContentWord(t: HostStorageVolume['contentType'], locale?: string | null): string {
  const w = checks(locale);
  return t === 'block' ? w.contentBlock : t === 'iso' ? w.contentIso : w.contentFolder;
}

/** A server's Incus warnings (the existing platform warnings), most seen first. */
export function incusWarnings(d: HostServerDetail) {
  return [...(d.workloads?.incus?.warnings ?? [])].sort((a, b) => b.count - a.count);
}

/** Incus guests of a server's page. */
export function incusGuests(d: HostServerDetail): HostGuest[] {
  return d.workloads?.incus?.guests ?? [];
}

/* Words for changes --------------------------------------------------------------------------------- */

/** What an Incus change that runs as a task is called (“Backup of web”, “Copy of web”). */
export function incusTaskWhat(op: HostManageOp, name: string, locale?: string | null): string {
  const w = clientTree(locale, HOSTS_CHECKS_WORDS).incusTask;
  const key = INCUS_TASK_KEYS[op];
  if (key) return interpolate(w[key], { name });
  return name ? interpolate(w.other, { name }) : w.otherUnnamed;
}

const INCUS_TASK_KEYS: Partial<Record<HostManageOp, keyof typeof HOSTS_CHECKS_WORDS.tree.incusTask>> = {
  'guest.clone': 'clone',
  'guest.rename': 'rename',
  'guest.move': 'move',
  'guest.publish': 'publish',
  'image.download': 'imageDownload',
  'image.refresh': 'imageRefresh',
  'image.delete': 'imageDelete',
  'backup.create': 'backupCreate',
  'backup.restore': 'backupRestore',
  'guest.create': 'create',
  'guest.delete': 'delete',
};

/** The toast when an Incus change was done at once. */
export function incusDoneText(op: HostManageOp, name: string, locale?: string | null): string {
  const w = clientTree(locale, HOSTS_CHECKS_WORDS).incusDone;
  const key = INCUS_DONE_KEYS[op];
  return key ? interpolate(w[key], { name }) : w.other;
}

const INCUS_DONE_KEYS: Partial<Record<HostManageOp, keyof typeof HOSTS_CHECKS_WORDS.tree.incusDone>> = {
  'profile.create': 'profileCreate',
  'profile.update': 'profileUpdate',
  'profile.delete': 'profileDelete',
  'volume.create': 'volumeCreate',
  'volume.resize': 'volumeResize',
  'volume.delete': 'volumeDelete',
  'image.delete': 'imageDelete',
  'image.refresh': 'imageRefresh',
  'guest.rename': 'rename',
  'backup.delete': 'backupDelete',
  'task.stop': 'taskStop',
};

/** “Backup of web”: an Incus operation's words (its description, which Incus writes as “Backing up instance”). */
export function incusOperationText(
  t: Pick<HostTask, 'type' | 'message' | 'guestId'>,
  locale?: string | null,
): string {
  const op = Object.hasOwn(INCUS_OP_WORDS, t.type) ? INCUS_OP_WORDS[t.type] : undefined;
  const what = (op && clientTree(locale, HOSTS_CHECKS_WORDS).incusOp[op]) ?? t.message ?? t.type;
  const g = t.guestId ? incusRef(t.guestId).name : '';
  return g ? `${what} · ${g}` : what;
}

const INCUS_OP_WORDS: Record<string, keyof typeof HOSTS_CHECKS_WORDS.tree.incusOp> = {
  create: 'create',
  'instance.create': 'create',
  copy: 'copy',
  'instance.copy': 'copy',
  backup: 'backup',
  'backup.create': 'backup',
  'backup.restore': 'restore',
  snapshot: 'snapshot',
  'snapshot.create': 'snapshot',
  'snapshot.restore': 'snapshotRestore',
  delete: 'delete',
  start: 'start',
  stop: 'stop',
  restart: 'restart',
  rename: 'rename',
  move: 'move',
  publish: 'publish',
  'image.download': 'imageDownload',
  'image.refresh': 'imageRefresh',
  update: 'update',
};

/* Hints with their way out (IU-08) ------------------------------------------------------------------------ */

export type IncusHintFix =
  | { kind: 'guest'; guestId: string; gtab: 'snapshots'; label: string }
  | { kind: 'tab'; tab: 'storage' | 'system'; label: string };

/**
 * The Incus hints' ways out: no snapshot schedule → the instance's Snapshots tab (“Set a schedule”), a full pool →
 * Storage, an Incus warning → System. Null for a hint that isn't Incus's.
 */
export function incusHintFixes(h: HostHint, guests: readonly HostGuest[]): IncusHintFix[] | null {
  switch (h.kind) {
    case 'incus.no_snapshots': {
      // “web, db, … · no backup in 30 days either”: the names come before the middle dot.
      const named = (h.detail.split(' · ')[0] ?? '')
        .split(', ')
        .map((n) => n.replace(/\s*\(.*\)$/, '').trim())
        .filter((n) => n && n !== '…');
      const found = guests.filter(
        (g) =>
          g.platform === 'incus' &&
          (named.includes(g.name) || g.id === h.entity || `incus:${h.entity}` === g.id),
      );
      return found.slice(0, 3).map((g) => ({
        kind: 'guest',
        guestId: g.id,
        gtab: 'snapshots',
        label: found.length > 1 ? `Set a schedule for ${g.name}` : 'Set a schedule',
      }));
    }
    case 'incus.pool_full':
      return [{ kind: 'tab', tab: 'storage', label: 'Open Storage' }];
    case 'incus.warning':
      return [{ kind: 'tab', tab: 'system', label: 'Open System' }];
    default:
      return null;
  }
}
