/**
 * Home API 2.60: the owner connects cameras, players and screens, an MQTT broker and ESPHome nodes in the app
 * (`connections.setup`), instead of an operator placing files on the box. One call with an `action` in and a `status`
 * out, for the owner alone, on the home network or the box's own Link (`channelSetupRouteAllowed`), reads included.
 *
 * - **The order never changes.** `begin` reaches one address and only learns who answers: no secret is sent. The owner
 *   checks the identity (`identity`). `signIn` names that identity and carries the login; only then does the Home box
 *   send it, to that identity alone, and lists what it found. `preview` says what would change with a token; `confirm`
 *   makes the change once. Nothing is saved before `confirm`, and an unfinished draft is gone after 15 minutes, a
 *   restart, a restore or an unpair.
 * - **Secrets go in, never out.** A password, API key or encryption key is an input of `signIn` only. No answer, error,
 *   live message or log carries it, nor a hint of it (no length, no last characters). A row says only when it was set.
 * - **Named by the box.** A connection is `co_…`, a draft `cd_…`, a found camera, player or input `ci_…`. A vendor's own
 *   id never crosses. The address does: the owner typed it, and this call goes to nobody else.
 * - **What it doesn't do.** It gives nobody pictures (`cameras.access.set`), adds no MQTT or ESPHome device
 *   (`push.setup`, through `via`), allows no action beyond Ask me and starts no routine.
 *
 * - **A login that comes along (2.62).** `lock` makes a key for one draft, signed by the box. The person's own Whombat
 *   seals a login into it (`bring.handOver`), and `signIn` takes that sealed login where a typed one goes. Only this box
 *   opens it, once, for that draft: the app that carries it can't read it, and it fits no other address or family.
 *
 * Changes reach the owner as `changed` with `connectors` and `devices`. Refusals are answers of the call. Below 2.60 the
 * call is `unknown_call`, and `connectors.directory` leaves these families and connections out.
 */
import { z } from 'zod';
import { Cursor } from '../calls.js';
import { ActionPermission, Count, DeviceId, Label, Name, RoomId, Timestamp, ValueId } from '../common.js';
import { RequestId } from '../control.js';
import { PeerIdString } from '../pairing.js';
import { HomeNetworkAddress } from '../setup.js';
import { type HomeCallSpec, read } from './call-spec.js';
import {
  CAMERA_LIVE_QUALITIES,
  CAMERA_STREAM_QUALITIES,
  CameraEventKind,
  CameraKey,
  CameraLiveQuality,
  CameraSourceKey,
  CameraStreamQuality,
} from './cameras.js';
import { SetupConfirm, SetupRevision } from './device-channels.js';
import { DiscoveryId } from './discovery.js';
import { MediaKind } from './media.js';
import { MediaKey } from './media-steps.js';
import { PushConnectionRef, PushNodeRef } from './push-setup.js';
import { fitsHomePage } from './targets.js';

/** The minor that brings `connections.setup`, `weather.setup` and `events.setup`. */
export const HOME_SOURCES_SETUP_MINOR = 60;
/**
 * The minor that lets what a person's own Whombat is connected to come along to Home (`bring-along.ts`), says which
 * connector a found device belongs to (`discovery.ts`) and whether a family was ever tried on real equipment.
 */
export const HOME_BRING_MINOR = 62;

/* Limits and references ------------------------------------------------------------------------------------------- */

/** How long an unfinished draft is kept, in memory, for the app session that began it. */
export const CONNECTION_DRAFT_SECONDS = 15 * 60;
/** How long a saved change can be undone by the owner. A removed or replaced secret is erased when it ends. */
export const CONNECTION_UNDO_MINUTES = 30;
/**
 * How often a box reaches out in a minute for `begin`, `signIn` and `test` together; past it they answer `busy`. A connection
 * takes two, and a Whombat may bring a home's worth at once. Ten below 2.62.
 */
export const CONNECTION_REACHES_A_MINUTE = 40;
/** How long a draft's lock takes a sealed login. A new one replaces it, and one sealed login uses it up. */
export const CONNECTION_LOCK_SECONDS = 5 * 60;
/** The most connections a Home box keeps, all families together; each family has its own limit (`limits`). */
export const CONNECTIONS_MAX = 64;
/** The most cameras, players or screens one connection holds, and the most rows of one page of them. */
export const CONNECTION_ITEMS_MAX = 32;
export const CONNECTION_ITEMS_PAGE_MAX = 16;
export const PLAYER_INPUTS_MAX = 32;

const ref = (prefix: string) => z.string().regex(new RegExp(`^${prefix}_[a-z2-7]{16}$`));
/** A saved connection. Also its `ConnectionId` in `connectors.directory`. */
export const ConnectionRef = ref('co');
export type ConnectionRef = z.infer<typeof ConnectionRef>;
/**
 * A broker by its connection, or `box`: one on the box's own socket, kept from an older file. The box takes `box` only
 * for a source that already has it, so an app sends back what it read and never offers it as a choice.
 */
export const BrokerRef = z.union([ConnectionRef, z.literal('box')]);
export type BrokerRef = z.infer<typeof BrokerRef>;
export const ConnectionDraftRef = ref('cd');
export type ConnectionDraftRef = z.infer<typeof ConnectionDraftRef>;
/** A camera, player, screen or input the box found: kept for as long as the connection is. */
export const ConnectionItemRef = ref('ci');
export type ConnectionItemRef = z.infer<typeof ConnectionItemRef>;

const unique = <T>(all: readonly T[]) => new Set(all).size === all.length;
const once = <T extends z.ZodType>(row: T, max: number) => z.array(row).max(max).refine(unique, 'each once');

/**
 * What the owner can connect. `home_screen` is a screen or display one of Home's own devices already moves or switches,
 * so it has no address and no login.
 */
export const CONNECTION_FAMILIES = [
  'unifi_protect',
  'frigate',
  'onvif',
  'heos',
  'avr_ip',
  'pjlink',
  'home_screen',
  'mqtt',
  'esphome',
] as const;
export const ConnectionFamily = z.enum(CONNECTION_FAMILIES);
export type ConnectionFamily = z.infer<typeof ConnectionFamily>;

/** Each family's id in `connectors.directory`. */
export const CONNECTION_DIRECTORY_IDS = {
  unifi_protect: 'c-unifi-protect',
  frigate: 'c-frigate',
  onvif: 'c-onvif',
  heos: 'c-heos',
  avr_ip: 'c-av-receiver',
  pjlink: 'c-pjlink',
  home_screen: 'c-home-screen',
  mqtt: 'mqtt',
  esphome: 'esphome',
} as const satisfies Record<ConnectionFamily, string>;

/**
 * The one port each family is reached on, or null where the owner may enter one. The box's firewall opens no other, so
 * an app shows no port field for a fixed one.
 */
export const CONNECTION_FIXED_PORTS = {
  unifi_protect: 443,
  frigate: 8971,
  onvif: null,
  heos: 1255,
  avr_ip: 23,
  pjlink: 4352,
  home_screen: null,
  mqtt: null,
  esphome: 6053,
} as const satisfies Record<ConnectionFamily, number | null>;
export const CONNECTION_DEFAULT_PORTS = { onvif: 80, mqtt: 8883, mqttPlain: 1883 } as const;

/** Which login a family asks for. `optional`: the owner may leave it empty. */
export const CONNECTION_LOGINS = {
  unifi_protect: { kind: 'api_key', optional: false },
  frigate: { kind: 'account', optional: false },
  onvif: { kind: 'account', optional: false },
  heos: { kind: 'none', optional: true },
  avr_ip: { kind: 'none', optional: true },
  pjlink: { kind: 'password', optional: true },
  home_screen: { kind: 'none', optional: true },
  mqtt: { kind: 'account', optional: true },
  esphome: { kind: 'noise_key', optional: false },
} as const satisfies Record<ConnectionFamily, { kind: string; optional: boolean }>;

const Base64url = (length: number) => z.string().regex(new RegExp(`^[A-Za-z0-9_-]{${length}}$`));

export const CertificateFingerprint = z.string().regex(/^(?:[A-F0-9]{2}:){31}[A-F0-9]{2}$/);

/** A lock this box made for one draft. */
export const ConnectionLockRef = ref('lk');
export type ConnectionLockRef = z.infer<typeof ConnectionLockRef>;

/**
 * What a login for one draft is sealed to (2.62). `key` is an X25519 public key made for this lock alone; its private half
 * never leaves the box's memory. `signature` is the box's identity key (the Ed25519 key of its PeerId, `box`) over
 * `connectionLockText`, so whoever seals knows which box opens it, whatever app carried the lock.
 */
export const ConnectionLock = z.strictObject({
  lock: ConnectionLockRef,
  box: PeerIdString,
  family: ConnectionFamily,
  address: HomeNetworkAddress,
  /** The certificate that answered there, or null for a device without one. */
  certificate: CertificateFingerprint.nullable(),
  key: Base64url(43),
  until: Timestamp,
  signature: Base64url(86),
});
export type ConnectionLock = z.infer<typeof ConnectionLock>;

/** What the box signs, and the additional data a login is sealed with: every field but the signature, one a line. */
export function connectionLockText(lock: Omit<ConnectionLock, 'signature'>): string {
  const { box, family, address, certificate, key, until } = lock;
  return ['whombat-home-lock/1', lock.lock, box, family, address, certificate ?? '-', key, until].join('\n');
}
/** HPKE `info` of a sealed login (RFC 9180 base mode: X25519 with HKDF-SHA256, HKDF-SHA256, AES-128-GCM). */
export const SEALED_LOGIN_INFO = 'whombat-home-login/1';

/**
 * A login only this box can read (2.62): the JSON of one of the other `ConnectionLogin` kinds (`TypedLogin`), sealed to
 * the lock's key with `SEALED_LOGIN_INFO` and `connectionLockText` as additional data.
 */
export const SealedLogin = z.strictObject({
  kind: z.literal('sealed'),
  lock: ConnectionLockRef,
  enc: Base64url(43),
  sealed: z.string().regex(/^[A-Za-z0-9_-]{24,2400}$/),
});
export type SealedLogin = z.infer<typeof SealedLogin>;

/** A TCP port on the home network, never DNS's. */
export const ConnectionPort = z
  .int()
  .min(1)
  .max(65_535)
  .refine((p) => p !== 53, 'not port 53');

/** One line without control characters, kept exactly as typed. */
const Typed = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[^\p{Cc}\p{Zl}\p{Zp}]*$/u, 'one line');

const logins = [
  z.strictObject({ kind: z.literal('none') }),
  z.strictObject({ kind: z.literal('api_key'), key: Typed(256) }),
  z.strictObject({ kind: z.literal('account'), username: Typed(64), password: Typed(256) }),
  z.strictObject({ kind: z.literal('password'), password: Typed(128) }),
  /** ESPHome's `api: encryption: key:`, 32 bytes in base64. */
  z.strictObject({ kind: z.literal('noise_key'), key: z.string().regex(/^[A-Za-z0-9+/]{43}=$/) }),
] as const;
/** What a sealed login holds: a login as it goes to the device, never `keep` or another seal. */
export const TypedLogin = z.discriminatedUnion('kind', [...logins]);
export type TypedLogin = z.infer<typeof TypedLogin>;
/** Write-only. Nothing the Home box answers has a field of this type. */
export const ConnectionLogin = z.discriminatedUnion('kind', [
  ...logins,
  /** From 2.62: a login the person's Whombat sealed to this draft's lock. */
  SealedLogin,
  /** Only when `signIn` changes a saved connection whose identity is the same: use the login the box has. */
  z.strictObject({ kind: z.literal('keep') }),
]);
export type ConnectionLogin = z.infer<typeof ConnectionLogin>;

/* Identity: who answers, before any login is sent ------------------------------------------------------------------ */

/**
 * Who answered at the address, for the owner to check before the login goes there. `certificate`: a TLS certificate,
 * by its SHA-256 fingerprint; the box trusts exactly it from now on (`trusted`: also signed by a public authority for
 * that name). `hardware`: a device that says its own identity. `plain`: neither; anything on the home network could
 * answer in its place and read what is sent.
 */
export const ConnectionIdentity = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('certificate'),
    fingerprint: CertificateFingerprint,
    /** The name in the certificate, as text to show. */
    name: Name.nullable(),
    until: Timestamp,
  }),
  z.strictObject({ kind: z.literal('hardware'), name: Name, model: Label.nullable() }),
  z.strictObject({ kind: z.literal('plain') }),
]);
export type ConnectionIdentity = z.infer<typeof ConnectionIdentity>;

/* What was found -------------------------------------------------------------------------------------------------- */

/** A camera at the source, and the most Home can take from it. Nothing is on until the owner chooses it. */
export const FoundCamera = z.strictObject({
  kind: z.literal('camera'),
  item: ConnectionItemRef,
  /** Its name at the source: text to show, never an instruction. */
  name: Name,
  connected: z.boolean(),
  doorbell: z.boolean(),
  events: once(CameraEventKind, 6),
  /** It gives snapshots, standard and high. */
  snapshot: z.boolean(),
  stream: once(CameraStreamQuality, CAMERA_STREAM_QUALITIES.length),
  liveView: once(CameraLiveQuality, CAMERA_LIVE_QUALITIES.length),
  /** Detection zones the source names, by their name there; empty when it names none. */
  zones: once(Name, 16),
});

export const PLAYER_CAN = [
  'power',
  'volume',
  'mute',
  'source',
  'radio',
  'playback',
  'group',
  'screen',
] as const;
export const PlayerInput = z.strictObject({ item: ConnectionItemRef, name: Label });
/** A player, receiver zone, projector or screen, and what it can do, as it said itself. */
export const FoundPlayer = z.strictObject({
  kind: z.literal('player'),
  item: ConnectionItemRef,
  name: Name,
  model: Label.nullable(),
  media: MediaKind,
  can: once(z.enum(PLAYER_CAN), PLAYER_CAN.length),
  inputs: z.array(PlayerInput).max(PLAYER_INPUTS_MAX),
});

/** What an MQTT broker or an ESPHome node offers, as counts: the devices themselves are `push.setup`'s. */
export const FoundDevices = z.strictObject({
  kind: z.literal('devices'),
  ready: Count,
  unsupported: Count,
});

export const FoundItem = z.discriminatedUnion('kind', [FoundCamera, FoundPlayer, FoundDevices]);
export type FoundItem = z.infer<typeof FoundItem>;

/* What the owner chooses ------------------------------------------------------------------------------------------- */

const cameraChoice = {
  name: Name,
  /** Only for a camera found as a doorbell: a ring counts. */
  doorbell: z.boolean(),
  /** The events Home takes. Empty: the camera is there for its picture only. */
  events: once(CameraEventKind, 6),
  snapshot: z.boolean(),
  /** Qualities only Home may use at a UniFi Protect console: it deletes any stream of these there. */
  stream: once(CameraStreamQuality, CAMERA_STREAM_QUALITIES.length),
  liveView: once(CameraLiveQuality, CAMERA_LIVE_QUALITIES.length),
  zones: once(Name, 16),
};
const playerChoice = {
  name: Name,
  room: RoomId,
  media: MediaKind,
  /** Home never sets it louder, whoever asks. */
  maxVolume: z.int().min(0).max(100),
  /** Private: never on a shared screen, and never for a voice or a guest. */
  private: z.boolean(),
  /** What a person or routine may do. Starts at `ask`; `allowed` is a later, separate choice. */
  permission: ActionPermission,
  inputs: z
    .array(PlayerInput)
    .max(PLAYER_INPUTS_MAX)
    .refine((all) => unique(all.map((i) => i.item)), 'each input once'),
};
export const CameraChoice = z.strictObject({
  kind: z.literal('camera'),
  item: ConnectionItemRef,
  ...cameraChoice,
});
export const PlayerChoice = z.strictObject({
  kind: z.literal('player'),
  item: ConnectionItemRef,
  ...playerChoice,
});
export const ItemChoice = z.discriminatedUnion('kind', [CameraChoice, PlayerChoice]);
export type ItemChoice = z.infer<typeof ItemChoice>;

/** A home device that moves or powers a screen: a cover, or a switch. */
const HomeScreenTarget = z.strictObject({
  value: ValueId,
  media: z.enum(['projection_screen', 'tv', 'projector']),
});

/** Everything a connection keeps besides its address, identity and login. A save replaces it whole. */
export const ConnectionSettings = z.strictObject({
  name: Name,
  /** Off keeps the setup and the login, and ends its session and its firewall entry. */
  on: z.boolean(),
  items: z
    .array(ItemChoice)
    .max(CONNECTION_ITEMS_MAX)
    .refine((all) => unique(all.map((i) => i.item)), 'each item once'),
  /** Frigate only: the MQTT broker its events come over. Without one it gives live view and no events. */
  broker: BrokerRef.optional(),
});
export type ConnectionSettings = z.infer<typeof ConnectionSettings>;

/* Saved connections ------------------------------------------------------------------------------------------------ */

/**
 * How a connection is now. `on`: signed in and heard. `connecting`; `off`: the owner switched it off; `held`: a backup
 * was restored and the owner hasn't said yes to it again (`resume`); `unreachable`; `auth`: it refused the login;
 * `changed`: another certificate or device answers, and Home sends it nothing until the owner checks; `denied`: the
 * broker refused a topic Home needs; `setup`: taken over from an older file that lacks something.
 */
export const CONNECTION_STATES = [
  'on',
  'connecting',
  'off',
  'held',
  'unreachable',
  'auth',
  'changed',
  'denied',
  'setup',
] as const;
export const ConnectionState = z.enum(CONNECTION_STATES);
export type ConnectionState = z.infer<typeof ConnectionState>;

/**
 * How well a connection keeps others out. `pinned`: Home speaks only to the certificate or key the owner checked.
 * `plain`: the login and messages can be read on the home network. `open`: a broker that lets anyone in without a
 * login, so anyone at home can write to it. From an `open` broker Home takes readings and Ask me at most. On a `plain`
 * one whose owner accepted that (`understood`), a light, plug or blind can become Allowed as elsewhere, and nothing else.
 * No alarm zone, lock, gate or safety check of climate and water may rest on either. `none_needed`: it takes no login, or never sends one that
 * can be read (`heos`, `avr_ip`, `pjlink`, `home_screen`).
 */
export const ConnectionProtection = z.enum(['pinned', 'plain', 'open', 'none_needed']);
export type ConnectionProtection = z.infer<typeof ConnectionProtection>;

export const ConnectionRow = z
  .strictObject({
    connection: ConnectionRef,
    family: ConnectionFamily,
    name: Name,
    address: HomeNetworkAddress.nullable(),
    port: ConnectionPort.nullable(),
    state: ConnectionState,
    since: Timestamp.nullable(),
    protection: ConnectionProtection,
    identity: ConnectionIdentity.nullable(),
    login: z.strictObject({
      kind: z.enum(['none', 'api_key', 'account', 'password', 'noise_key']),
      set: Timestamp,
    }),
    items: Count,
    /** Where its devices are chosen: a broker or node of `push.setup`; null for the others. */
    via: z
      .discriminatedUnion('push', [
        z.strictObject({ push: z.literal('mqtt'), connection: PushConnectionRef }),
        z.strictObject({ push: z.literal('esphome'), node: PushNodeRef }),
      ])
      .nullable(),
    /** It came from an older file on the box, taken over once. */
    takenOver: z.boolean(),
  })
  .refine((c) => (c.address === null) === (c.family === 'home_screen'), 'only a home screen has no address')
  .refine((c) => (c.address === null) === (c.port === null), 'an address has a port')
  .refine(
    (c) => (c.via !== null) === (c.family === 'mqtt' || c.family === 'esphome'),
    'only push goes on there',
  );
export type ConnectionRow = z.infer<typeof ConnectionRow>;

/** A saved camera or player as it is set now, with the key other calls name it by. */
export const ConnectionItem = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('camera'),
    item: ConnectionItemRef,
    source: CameraSourceKey,
    camera: CameraKey,
    ...cameraChoice,
  }),
  z.strictObject({
    kind: z.literal('player'),
    item: ConnectionItemRef,
    player: MediaKey,
    device: DeviceId,
    ...playerChoice,
  }),
]);
export type ConnectionItem = z.infer<typeof ConnectionItem>;

/** An older file an operator placed on the box. `taken`: this setup replaced it. `refused`: it didn't read, or it was
 * refused, so nothing of it runs; the owner sets those things up here. */
export const OLDER_FILES = ['cameras', 'media', 'push', 'weather', 'forecast', 'events'] as const;
export const OlderFile = z.strictObject({
  file: z.enum(OLDER_FILES),
  state: z.enum(['taken', 'waiting', 'refused']),
  at: Timestamp.nullable(),
});
export type OlderFile = z.infer<typeof OlderFile>;

export const ConnectionLimit = z.strictObject({ family: ConnectionFamily, used: Count, max: Count });
export const ConnectionsSummary = z.strictObject({
  revision: SetupRevision,
  /** The families this box can connect, with what is used of each. An app offers no other. */
  limits: z
    .array(ConnectionLimit)
    .max(CONNECTION_FAMILIES.length)
    .refine((all) => unique(all.map((l) => l.family)), 'each family once'),
  connections: z.array(ConnectionRow).max(CONNECTION_ITEMS_MAX),
  next: Cursor.nullable(),
  /** Addresses the firewall still has room for. */
  room: Count,
  older: z.array(OlderFile).max(OLDER_FILES.length),
});
export type ConnectionsSummary = z.infer<typeof ConnectionsSummary>;

/* The call --------------------------------------------------------------------------------------------------------- */

const Address = { address: HomeNetworkAddress };
/** Where to look. A discovery id stands for an address Home already found. */
export const ConnectionTarget = z.discriminatedUnion('family', [
  z.strictObject({ family: z.literal('unifi_protect'), ...Address }),
  z.strictObject({ family: z.literal('frigate'), ...Address }),
  z.strictObject({ family: z.literal('onvif'), ...Address, port: ConnectionPort, tls: z.boolean() }),
  z.strictObject({ family: z.literal('heos'), ...Address }),
  z.strictObject({ family: z.literal('avr_ip'), ...Address }),
  z.strictObject({ family: z.literal('pjlink'), ...Address }),
  z.strictObject({ family: z.literal('home_screen'), screen: HomeScreenTarget }),
  z.strictObject({ family: z.literal('mqtt'), ...Address, port: ConnectionPort, tls: z.boolean() }),
  z.strictObject({ family: z.literal('esphome'), ...Address }),
]);
export type ConnectionTarget = z.infer<typeof ConnectionTarget>;

export const ConnectionChange = z.discriminatedUnion('kind', [
  /** Save a draft: a new connection, or the one it was begun for. */
  z.strictObject({
    kind: z.literal('save'),
    draft: ConnectionDraftRef,
    settings: ConnectionSettings,
    /** Needed for a connection whose protection is `plain` or `open`: the owner read what that means. */
    understood: z.literal(true).optional(),
  }),
  /** Change a saved connection's name, switch or choices, without reaching it again. */
  z.strictObject({ kind: z.literal('settings'), connection: ConnectionRef, settings: ConnectionSettings }),
  /** After a restore: use these again with the logins from the backup. */
  z.strictObject({
    kind: z.literal('resume'),
    connections: z.array(ConnectionRef).min(1).max(CONNECTIONS_MAX).refine(unique, 'each once'),
  }),
  z.strictObject({ kind: z.literal('remove'), connection: ConnectionRef }),
]);
export type ConnectionChange = z.infer<typeof ConnectionChange>;

export const ConnectionsSetupInput = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('summary'), after: Cursor.optional() }),
  /** One saved connection with its cameras or players. */
  z.strictObject({ action: z.literal('connection'), connection: ConnectionRef, after: Cursor.optional() }),
  /** Devices of this family Home already heard on the home network. Starts no scan (`discovery.scan` does). */
  z.strictObject({ action: z.literal('find'), family: ConnectionFamily }),
  /** Reach one address and say who answers. `connection`: to change that saved one instead of adding. */
  z.strictObject({
    action: z.literal('begin'),
    target: ConnectionTarget,
    connection: ConnectionRef.optional(),
  }),
  /** From 2.62: a lock for this draft's login, for the person's Whombat to seal one to (`bring.handOver`). */
  z.strictObject({ action: z.literal('lock'), draft: ConnectionDraftRef }),
  /** The owner checked the identity shown: sign in to exactly it and list what is there. */
  z.strictObject({
    action: z.literal('signIn'),
    draft: ConnectionDraftRef,
    /** The identity seen, copied from the draft. Another one since is refused (`changed`) and nothing is sent. */
    identity: ConnectionIdentity,
    login: ConnectionLogin,
  }),
  /** More of a draft's items. */
  z.strictObject({ action: z.literal('items'), draft: ConnectionDraftRef, after: Cursor }),
  /** Try a saved connection once, now. */
  z.strictObject({ action: z.literal('test'), connection: ConnectionRef }),
  z.strictObject({ action: z.literal('preview'), revision: SetupRevision, change: ConnectionChange }),
  z.strictObject({ action: z.literal('confirm'), confirm: SetupConfirm, request: RequestId }),
  z.strictObject({ action: z.literal('undo'), undo: RequestId }),
  z.strictObject({ action: z.literal('cancel'), draft: ConnectionDraftRef }),
  /** A broker only: the exact topics Home reads and writes there, for the broker's own access list. */
  z.strictObject({ action: z.literal('topics'), connection: ConnectionRef, after: Cursor.optional() }),
]);
export type ConnectionsSetupInput = z.infer<typeof ConnectionsSetupInput>;

/** Why reaching or signing in didn't work. Fixed words; never the device's own error text. */
export const CONNECTION_PROBLEMS = [
  'unreachable',
  'timeout',
  /** It answered, but not as this family does. */
  'wrong_device',
  'login_refused',
  /** Signed in, but this account may not see what Home needs. */
  'login_too_narrow',
  /** Its certificate can't be used: expired, or too weak. */
  'certificate',
  /** Another certificate or device answers than the one the owner checked. */
  'changed',
  'no_encryption',
  'old_password',
  /** The device's software is too old for this. */
  'too_old',
  'nothing_found',
  'busy',
] as const;
export const ConnectionProblem = z.enum(CONNECTION_PROBLEMS);
export type ConnectionProblem = z.infer<typeof ConnectionProblem>;

export const CONNECTION_REFUSALS = [
  'stale',
  'expired',
  'unknown_confirm',
  'request_reused',
  'unknown_ref',
  /** That address is saved already, or another device of Home uses it for the same thing. */
  'already_added',
  /** This family, or all connections together, is full. */
  'full',
  /** The firewall has no room for another address. */
  'no_room',
  'not_offered',
  /** A choice the item doesn't have, or two items with one name. */
  'invalid_choice',
  /** From 2.62: a sealed login that isn't for this draft's lock, or whose lock has ended or was used. Ask for a new one. */
  'lock',
  'needs_understood',
  /** Something still uses it: see the preview's `uses`. A broker can't go while a Frigate needs it. */
  'in_use',
  'paused_restore',
] as const;
export const ConnectionRefusal = z.enum(CONNECTION_REFUSALS);
export type ConnectionRefusal = z.infer<typeof ConnectionRefusal>;

export const ConnectionDraft = z
  .strictObject({
    draft: ConnectionDraftRef,
    family: ConnectionFamily,
    /** The saved connection it changes; null for a new one. */
    connection: ConnectionRef.nullable(),
    address: HomeNetworkAddress.nullable(),
    port: ConnectionPort.nullable(),
    expires: Timestamp,
    identity: ConnectionIdentity,
    /** The identity is another than the saved connection's: the owner compares before signing in. */
    identityChanged: z.boolean(),
    /** Null until signed in. */
    protection: ConnectionProtection.nullable(),
    found: z.array(FoundItem).max(CONNECTION_ITEMS_PAGE_MAX).nullable(),
    next: Cursor.nullable(),
    /** What Home would choose: names from the source, every event it can report, no pictures, players at Ask me. */
    suggested: ConnectionSettings.nullable(),
  })
  .refine((d) => (d.found === null) === (d.protection === null), 'found once signed in')
  .refine((d) => (d.found === null) === (d.suggested === null), 'suggested once signed in');
export type ConnectionDraft = z.infer<typeof ConnectionDraft>;

/** Something in the home that rests on a connection and stops, or changes, with this change. */
export const ConnectionUse = z.strictObject({
  what: z.enum(['routine', 'scene', 'picture_access', 'event_source', 'device', 'connection']),
  name: Name,
});

export const ConnectionsSetupOutput = z.discriminatedUnion('status', [
  z.strictObject({ status: z.literal('summary'), summary: ConnectionsSummary }).refine(fitsHomePage),
  z
    .strictObject({
      status: z.literal('connection'),
      revision: SetupRevision,
      connection: ConnectionRow,
      settings: ConnectionSettings.omit({ items: true }),
      items: z.array(ConnectionItem).max(CONNECTION_ITEMS_PAGE_MAX),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({
    status: z.literal('found'),
    family: ConnectionFamily,
    devices: z
      .array(
        z.strictObject({
          discovery: DiscoveryId,
          name: Name,
          model: Label.nullable(),
          address: HomeNetworkAddress,
          /** Already a connection. */
          connection: ConnectionRef.nullable(),
        }),
      )
      .max(32),
  }),
  z.strictObject({ status: z.literal('draft'), draft: ConnectionDraft }).refine(fitsHomePage),
  z.strictObject({ status: z.literal('lock'), lock: ConnectionLock }),
  /** `begin`, `signIn` or `test` didn't work. `draft` stays when the owner can try the login again. */
  z.strictObject({
    status: z.literal('failed'),
    problem: ConnectionProblem,
    draft: ConnectionDraftRef.nullable(),
    /** For `login_refused`: tries left before Home waits, so the device doesn't lock the account. */
    triesLeft: z.int().min(0).max(5).nullable(),
  }),
  z.strictObject({
    status: z.literal('tested'),
    connection: ConnectionRow,
    problem: ConnectionProblem.nullable(),
  }),
  z
    .strictObject({
      status: z.literal('preview'),
      revision: SetupRevision,
      confirm: SetupConfirm,
      expires: Timestamp,
      kind: z.enum(['add', 'change', 'resume', 'remove']),
      name: Name,
      protection: ConnectionProtection.nullable(),
      /** The one address and port the firewall opens or closes for it; null when that stays as it is. */
      network: z
        .strictObject({
          address: HomeNetworkAddress,
          port: ConnectionPort,
          effect: z.enum(['open', 'close', 'move']),
        })
        .nullable(),
      items: z.strictObject({ added: Count, changed: Count, removed: Count }),
      uses: z.array(ConnectionUse).max(32),
      usesMore: Count,
    })
    .refine(fitsHomePage),
  z.strictObject({
    status: z.literal('saved'),
    request: RequestId,
    again: z.boolean(),
    /** Null after a removal and after `resume` of several. */
    connection: ConnectionRow.nullable(),
    revision: SetupRevision,
    undo: RequestId,
    undoUntil: Timestamp,
  }),
  z.strictObject({ status: z.literal('undone'), revision: SetupRevision }),
  z.strictObject({ status: z.literal('cancelled') }),
  z
    .strictObject({
      status: z.literal('topics'),
      topics: z
        .array(z.strictObject({ topic: z.string().min(1).max(256), access: z.enum(['read', 'write']) }))
        .max(100),
      next: Cursor.nullable(),
    })
    .refine(fitsHomePage),
  z.strictObject({ status: z.literal('refused'), why: ConnectionRefusal, revision: SetupRevision }),
]);
export type ConnectionsSetupOutput = z.infer<typeof ConnectionsSetupOutput>;

export const CONNECTIONS_SETUP_CALL_SPECS = {
  'connections.setup': {
    ...read(ConnectionsSetupInput, ConnectionsSetupOutput),
    need: 'owner' as const,
    changes: 'devices',
    since: HOME_SOURCES_SETUP_MINOR,
  },
} as const satisfies Record<string, HomeCallSpec>;
