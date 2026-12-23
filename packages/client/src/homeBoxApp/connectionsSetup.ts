/**
 * Connecting cameras, players and screens, an MQTT broker and ESPHome nodes in the app (Home API 2.60,
 * `connections.setup`): who may, which families the box offers, and what a connection, a found item, a preview and
 * every problem say. Pure, for the web and the phone; `connectionsGuide.ts` walks through the steps.
 *
 * A login is an input of one call. `connectionLoginOf` turns what was typed into it, and nothing here keeps one.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  CONNECTION_DEFAULT_PORTS,
  CONNECTION_DIRECTORY_IDS,
  CONNECTION_FAMILIES,
  CONNECTION_FIXED_PORTS,
  CONNECTION_LOGINS,
  type ConnectionFamily,
  type ConnectionIdentity,
  type ConnectionItem,
  ConnectionLogin,
  ConnectionPort,
  type ConnectionProblem,
  type ConnectionProtection,
  type ConnectionRefusal,
  type ConnectionRow,
  type ConnectionSettings,
  type ConnectionsSummary,
  type ConnectionTarget,
  type FoundItem,
  HomeNetworkAddress,
  type ItemChoice,
} from '@whombat/home-api/v2';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_CONNECTIONS_WORDS } from '../i18n/messages/homeConnections';
import { homeCamerasWords } from './cameras';
import type { SetupPreviewOf, SetupProblem } from './connectionsSetupChange';
import { fillWords } from './words';

export type {
  CameraEventKind,
  ConnectionFamily,
  ConnectionIdentity,
  ConnectionItem,
  ConnectionProblem,
  ConnectionRefusal,
  ConnectionRow,
  ConnectionSettings,
  ConnectionsSummary,
  FoundItem,
  ItemChoice,
} from '@whombat/home-api/v2';
export {
  CONNECTION_DEFAULT_PORTS,
  CONNECTION_FAMILIES,
  CONNECTION_FIXED_PORTS,
  CONNECTION_LOGINS,
} from '@whombat/home-api/v2';

export type FoundCamera = Extract<FoundItem, { kind: 'camera' }>;
export type FoundPlayer = Extract<FoundItem, { kind: 'player' }>;

export const connectionsWords = (locale?: string | null) => clientTree(locale, HOME_CONNECTIONS_WORDS);
export type ConnectionsWords = ReturnType<typeof connectionsWords>;

const BY_DIRECTORY = new Map<string, ConnectionFamily>(
  CONNECTION_FAMILIES.map((family) => [CONNECTION_DIRECTORY_IDS[family], family]),
);
/** The family behind a row of the connector directory, or null for the others. */
export const connectionFamilyOf = (directory: string) => BY_DIRECTORY.get(directory) ?? null;
/** A row of `connectors.directory` that is one of these connections. */
export const isConnectionRef = (id: string) => /^co_[a-z2-7]{16}$/.test(id);
export const isCameraFamily = (f: ConnectionFamily) =>
  f === 'unifi_protect' || f === 'frigate' || f === 'onvif';
export const isPlayerFamily = (f: ConnectionFamily) =>
  f === 'heos' || f === 'avr_ip' || f === 'pjlink' || f === 'home_screen';

/** Sets the family's name in a sentence, as the design writes it. */
export const connectionFamilyName = (family: ConnectionFamily, locale?: string | null) =>
  connectionsWords(locale).family[family];

/** “10 December”, with the year when it is another one. */
export function connectionDay(iso: string, o: HomeViewOptions = {}, now = new Date()): string {
  const at = new Date(iso);
  return new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
    day: 'numeric',
    month: 'long',
    ...(at.getUTCFullYear() === now.getUTCFullYear() ? {} : { year: 'numeric' }),
    ...(o.timeZone ? { timeZone: o.timeZone } : {}),
  }).format(at);
}

/* Where ------------------------------------------------------------------------------------------------------------- */

export interface ConnectionWhere {
  address: string;
  port: string;
  tls: boolean;
  /** `home_screen` only: the blind or switch behind it, and what it is. */
  screen: { value: string; media: 'projection_screen' | 'tv' | 'projector' } | null;
}

export function connectionWhere(family: ConnectionFamily, address = ''): ConnectionWhere {
  const tls = family === 'mqtt';
  const port = CONNECTION_FIXED_PORTS[family] ?? connectionPort(family, tls);
  return { address, port: port === null ? '' : String(port), tls, screen: null };
}

function connectionPort(family: ConnectionFamily, tls: boolean) {
  if (family === 'mqtt') return tls ? CONNECTION_DEFAULT_PORTS.mqtt : CONNECTION_DEFAULT_PORTS.mqttPlain;
  return family === 'onvif' ? CONNECTION_DEFAULT_PORTS.onvif : null;
}

/** Turning encryption on or off moves the usual port along, never one the owner typed. */
export function connectionWithTls(
  family: ConnectionFamily,
  w: ConnectionWhere,
  tls: boolean,
): ConnectionWhere {
  const usual = String(connectionPort(family, w.tls));
  return { ...w, tls, port: w.port === usual ? String(connectionPort(family, tls)) : w.port };
}

export const connectionHasPort = (family: ConnectionFamily) => family === 'mqtt' || family === 'onvif';

export function connectionTargetOf(
  family: ConnectionFamily,
  w: ConnectionWhere,
): { target: ConnectionTarget } | { problem: 'badAddress' | 'badPort' | 'whichHint' } {
  if (family === 'home_screen')
    return w.screen ? { target: { family, screen: w.screen } } : { problem: 'whichHint' };
  const address = HomeNetworkAddress.safeParse(w.address.trim());
  if (!address.success) return { problem: 'badAddress' };
  if (family !== 'mqtt' && family !== 'onvif') return { target: { family, address: address.data } };
  const port = ConnectionPort.safeParse(/^\d+$/.test(w.port.trim()) ? Number(w.port) : Number.NaN);
  return port.success
    ? { target: { family, address: address.data, port: port.data, tls: w.tls } }
    : { problem: 'badPort' };
}

/* The login ---------------------------------------------------------------------------------------------------------- */

export interface LoginFields {
  username: string;
  secret: string;
}

/** What is missing or wrong in what was typed; the words are `login`'s in `homeConnections`. */
export type ConnectionLoginProblem = 'both' | 'noKey' | 'noPassword' | 'badKey';
const LOGIN_PROBLEM = {
  account: 'both',
  api_key: 'noKey',
  password: 'noPassword',
  noise_key: 'badKey',
} as const satisfies Record<string, ConnectionLoginProblem>;

/** What was typed, as the one call takes it. An optional login left empty is none. */
export function connectionLoginOf(
  family: ConnectionFamily,
  fields: LoginFields,
): { login: ConnectionLogin } | { problem: ConnectionLoginProblem } {
  const { kind, optional } = CONNECTION_LOGINS[family];
  const { username, secret } = fields;
  if (kind === 'none' || (optional && !username && !secret)) return { login: { kind: 'none' } };
  const login =
    kind === 'account'
      ? { kind, username, password: secret }
      : kind === 'password'
        ? { kind, password: secret }
        : { kind, key: kind === 'noise_key' ? secret.trim() : secret };
  const read = ConnectionLogin.safeParse(login);
  if (read.success) return { login: read.data };
  return { problem: LOGIN_PROBLEM[kind] };
}

export function connectionSecretLabel(family: ConnectionFamily, w: ConnectionsWords): string {
  const { kind } = CONNECTION_LOGINS[family];
  return kind === 'api_key' ? w.login.apiKey : kind === 'noise_key' ? w.login.noiseKey : w.login.password;
}
export const connectionAsksName = (family: ConnectionFamily) => CONNECTION_LOGINS[family].kind === 'account';
export function connectionLoginHint(family: ConnectionFamily, w: ConnectionsWords): string | null {
  return (w.login.hint as Readonly<Record<string, string>>)[family] ?? null;
}

/** `A7:A7:A7:A7` groups, so a person can compare a fingerprint four pairs at a time. */
export function fingerprintGroups(fingerprint: string): string[] {
  const pairs = fingerprint.split(':');
  return Array.from({ length: Math.ceil(pairs.length / 4) }, (_, i) =>
    pairs.slice(i * 4, i * 4 + 4).join(':'),
  );
}

export function connectionIdentityText(identity: ConnectionIdentity | null, w: ConnectionsWords): string {
  if (!identity || identity.kind === 'plain') return w.identity.plain;
  if (identity.kind === 'hardware') return [identity.name, identity.model].filter(Boolean).join(' · ');
  return identity.name ?? w.identity.plain;
}

/* What the owner chooses --------------------------------------------------------------------------------------------- */

/** A found thing's starting choice: the box's own suggestion, else its name and nothing that shows pictures. */
export function connectionChoiceOf(item: FoundItem, suggested: readonly ItemChoice[]): ItemChoice | null {
  if (item.kind === 'devices') return null;
  const own = suggested.find((c) => c.item === item.item);
  if (own) return own;
  if (item.kind === 'camera')
    return {
      kind: 'camera',
      item: item.item,
      name: item.name,
      doorbell: item.doorbell,
      events: [...item.events],
      snapshot: false,
      stream: [],
      liveView: [],
      zones: [],
    };
  return {
    kind: 'player',
    item: item.item,
    name: item.name,
    room: '',
    media: item.media,
    maxVolume: 50,
    private: false,
    permission: 'ask',
    inputs: [...item.inputs],
  };
}

/** A saved camera or player as a choice: without the keys other calls name it by. */
export function connectionSavedChoice(item: ConnectionItem): ItemChoice {
  if (item.kind === 'camera') {
    const { source: _source, camera: _camera, ...choice } = item;
    return choice;
  }
  const { player: _player, device: _device, ...choice } = item;
  return choice;
}

/**
 * What a saved item can be changed to without reaching its source: only what it already has, so nothing is offered that
 * the source may not do. “Look again” brings the rest.
 */
export function connectionFoundOf(item: ConnectionItem): FoundCamera | FoundPlayer {
  if (item.kind === 'camera')
    return {
      kind: 'camera',
      item: item.item,
      name: item.name,
      connected: true,
      doorbell: item.doorbell,
      events: item.events,
      snapshot: item.snapshot,
      stream: item.stream,
      liveView: item.liveView,
      zones: item.zones,
    };
  return {
    kind: 'player',
    item: item.item,
    name: item.name,
    model: null,
    media: item.media,
    can: ['volume'],
    inputs: item.inputs,
  };
}

/** What stops a choice from being sent, in words; null when it can go. */
export function connectionChoiceProblem(
  family: ConnectionFamily,
  settings: ConnectionSettings,
  w: ConnectionsWords,
): string | null {
  if (!settings.name.trim()) return w.choose.needName;
  if (!isCameraFamily(family) && !isPlayerFamily(family)) return null;
  if (!settings.items.length) return w.choose.needOne;
  const names = settings.items.map((i) => i.name.trim().toLocaleLowerCase());
  if (names.some((n) => !n) || new Set(names).size !== names.length) return w.choose.needName;
  const homeless = settings.items.find((i) => i.kind === 'player' && !i.room);
  return homeless ? fillWords(w.choose.needRoom, { name: homeless.name }) : null;
}

/** The names a person typed, tidied at the ends only. */
export function connectionSettingsToSend(s: ConnectionSettings): ConnectionSettings {
  return { ...s, name: s.name.trim(), items: s.items.map((i) => ({ ...i, name: i.name.trim() })) };
}

export const toggled = <T>(all: readonly T[], one: T, on: boolean): T[] =>
  on ? (all.includes(one) ? [...all] : [...all, one]) : all.filter((x) => x !== one);

export function connectionOptionWords(locale?: string | null) {
  const w = connectionsWords(locale);
  return { events: homeCamerasWords(locale).kinds, qualities: w.choose.quality };
}

/* What a person reads ------------------------------------------------------------------------------------------------ */

/** Needs the owner's own “I understand”: others at home can read along, or write, there. */
export const connectionNeedsUnderstood = (p: ConnectionProtection | null) => p === 'plain' || p === 'open';

/**
 * What an unprotected connection means, in full. From an unencrypted broker with a login, lights, plugs and blinds can
 * become Allowed later; from an open one nothing gets past Ask me.
 */
export function connectionRiskLines(
  family: ConnectionFamily,
  protection: ConnectionProtection | null,
  w: ConnectionsWords,
): string[] {
  switch (protection) {
    case 'pinned':
      return [w.check.pinned];
    case 'none_needed':
      return [w.check.noneNeeded];
    case 'plain':
      return family === 'mqtt' ? [w.check.plain, w.check.limitsPlain] : [w.check.plainDevice];
    case 'open':
      return [w.check.open, w.check.limitsOpen];
    default:
      return [];
  }
}

export function connectionProblemText(
  problem: ConnectionProblem,
  family: ConnectionFamily,
  w: ConnectionsWords,
  triesLeft: number | null = null,
): string {
  if (problem === 'login_refused' && triesLeft !== null)
    return triesLeft > 0 ? fillWords(w.login.tries, { count: String(triesLeft) }) : w.login.last;
  return fillWords(w.problem[problem], { family: w.family[family] });
}

export function connectionRefusalText(why: ConnectionRefusal, w: ConnectionsWords): string {
  return why === 'unknown_confirm' || why === 'request_reused' ? w.refused.stale : w.refused[why];
}

export function connectionChangeProblemText(
  problem: SetupProblem<ConnectionRefusal>,
  w: ConnectionsWords,
): string {
  if (problem.is === 'refused') return connectionRefusalText(problem.why, w);
  return problem.is === 'lost' ? w.lost : w.access.failed;
}

export interface ConnectionRowView {
  state: string;
  /** Something the owner can put right. */
  attention: boolean;
  address: string | null;
  protection: string;
  login: string | null;
  loginKind: ConnectionRow['login']['kind'];
}

export function connectionRowView(
  row: ConnectionRow,
  o: HomeViewOptions = {},
  now = new Date(),
): ConnectionRowView {
  const w = connectionsWords(o.locale);
  return {
    state: w.state[row.state],
    attention: row.state !== 'on' && row.state !== 'off' && row.state !== 'connecting',
    address: row.address && row.port ? `${row.address}:${row.port}` : null,
    protection: w.page.protections[row.protection],
    login:
      row.login.kind === 'none'
        ? null
        : fillWords(w.login.saved, { date: connectionDay(row.login.set, o, now) }),
    loginKind: row.login.kind,
  };
}

export interface ConnectionPreviewView {
  network: string | null;
  items: string | null;
  uses: { key: string; name: string; what: string }[];
  more: string | null;
}

export function connectionPreviewView(
  p: SetupPreviewOf<'connections.setup'>,
  w: ConnectionsWords,
): ConnectionPreviewView {
  const { added, changed, removed } = p.items;
  const vars = p.network ? { address: p.network.address, port: String(p.network.port) } : null;
  return {
    network: vars
      ? fillWords(p.network?.effect === 'close' ? w.check.networkClose : w.check.network, vars)
      : null,
    items:
      [
        added && w.check.added(added),
        changed && w.check.changed(changed),
        removed && w.check.removed(removed),
      ]
        .filter(Boolean)
        .join(' ') || null,
    uses: p.uses.map((u, i) => ({ key: `${u.what}-${i}`, name: u.name, what: w.check.use[u.what] })),
    more: p.usesMore ? fillWords(w.check.more, { count: String(p.usesMore) }) : null,
  };
}

export const connectionUndoText = (until: string, o: HomeViewOptions) =>
  fillWords(connectionsWords(o.locale).undoUntil, { time: homeClock(until, o) });

/** The families this box can connect, in the contract's order. Another one is never offered. */
export const connectionFamiliesOffered = (summary: ConnectionsSummary | null | undefined) =>
  CONNECTION_FAMILIES.filter((f) => summary?.limits.some((l) => l.family === f));

/** What the top of Connectors says after a restore or an older file that didn't read; null for neither. */
export function connectionsAttention(summary: ConnectionsSummary | null | undefined) {
  const held = summary?.connections.filter((c) => c.state === 'held') ?? [];
  const refused = !!summary?.older.some(
    (f) => f.state === 'refused' && ['cameras', 'media', 'push'].includes(f.file),
  );
  return held.length || refused ? { held, refused } : null;
}

/** Mosquitto's own lines for its access list, one topic each. */
export const brokerAccessList = (topics: readonly { topic: string; access: 'read' | 'write' }[]) =>
  topics.map((t) => `topic ${t.access} ${t.topic}`).join('\n');

/**
 * Home's own blinds and switches, for the screen one of them moves or powers. `rows` are the devices of either app; the
 * value is the one that moves or switches it, never a reading.
 */
export function connectionScreens(
  rows: readonly {
    id: string;
    name: string;
    roomName: string | null;
    kind: string;
    main: { id: string } | null;
    more: readonly { id: string }[];
  }[],
): { value: string; name: string; room: string | null }[] {
  return rows.flatMap((row) => {
    if (row.kind !== 'blind' && row.kind !== 'power') return [];
    const ids = [row.main, ...row.more].flatMap((v) => (v ? [v.id] : []));
    const value = ids.find((id) => (row.kind === 'blind' ? /\.(position|move)$/ : /\.on$/).test(id));
    return value ? [{ value, name: row.name, room: row.roomName }] : [];
  });
}
