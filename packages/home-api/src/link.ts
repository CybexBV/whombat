/**
 * The link between a Whombat and its Home box, on the home network.
 *
 * Whombat's box opens Whombat's secure channel (Noise XX, Ed25519 identities) to the Home box with the link prologue
 * (`HOME_LINK_PROLOGUE`). Each side checks that the other's key is the one it kept at pairing and closes the
 * connection otherwise, before a frame is read. Frames are UTF-8 JSON, one per channel message, each at most
 * `HOME_LINK_FRAME_MAX_BYTES`; a side closes the link on a bigger one. Whombat speaks first (`hello`); the Home box
 * answers `welcome`, or `refused` and closes.
 *
 * Whombat asks for the apps (`ask` → `answer`), saying who asks; the Home box sends what changes (`live`). The Home
 * box asks Whombat for the few things it can't do itself, never being on the internet (`box_ask` → `box_answer`):
 * keep and give back its backups, fetch its updates, tell the time, and read Home Assistant for Compare.
 *
 * Bytes travel as `chunk`s with the id of the ask they belong to. An ask that carries bytes (`backup.put`, or an `ask`
 * with `attached`) is followed by its chunks, and its answer comes after the last one. An ask that fetches bytes
 * (`backup.get`, `update.get`) gets its chunks first, then its answer.
 *
 * Unpairing on Whombat's side reaches the Home box as an `ask` for `unpair`, from the owner who unpaired: the Home box
 * forgets Whombat's key, closes the link and shows new letters. A Home box off the network then unpairs on its own
 * screen.
 */
import { z } from 'zod';
import { Bytes, HomeBackupName, HomeReleaseChannel, Lang, Name, Timestamp, Version } from './common.js';
import { HomeMode } from './control.js';
import { HomeCallNameText } from './envelope.js';
import { HomeError } from './errors.js';
import { HA_STATES_PER_ASK, HaStateReading } from './ha-summary.js';
import { HomeLiveCarried } from './live.js';
import { HomeApiVersion, WhoMustUpdate } from './version.js';
import { HomeWidgetRef } from './widgets.js';

export const LinkId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
/** Whombat's own id for a person or a screen: opaque to the Home box, the same each time. */
export const AskerId = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** Who asks, as Whombat tells the Home box. */
export const Asker = z.discriminatedUnion('who', [
  z.object({ who: z.literal('person'), person: AskerId, name: Name, role: z.enum(['owner', 'member']) }),
  /**
   * One of Whombat's screens; `locked` while nobody has unlocked it. Widgets are read as one locked screen for all of
   * them. From 1.2 a screen controls as itself: its name, and the Home widgets it shows (`shows`), which decide what it
   * may control (`screenMayControl`). A screen without `shows` controls nothing.
   */
  z.object({
    who: z.literal('screen'),
    screen: AskerId,
    locked: z.boolean(),
    name: Name.optional(),
    shows: z.array(HomeWidgetRef).max(64).optional(),
  }),
]);
export type Asker = z.infer<typeof Asker>;

/**
 * A Home Assistant connection. Only a 1.0 Whombat sent it, with Bring in; from 1.1 Whombat reads Home Assistant itself
 * (an `attached` summary for Bring in, `ha.states` for Compare) and the Home box never holds a token. A Home box at 1.1
 * ignores it and keeps nothing of it.
 */
export const HomeAssistantAccess = z.object({
  url: z.url({ protocol: /^https?$/ }),
  token: z.string().min(16).max(1024),
});

/**
 * Raw bytes in one chunk. Base64 makes them 43 692 characters, so a `chunk` frame stays well inside one channel message
 * (`HOME_LINK_FRAME_MAX_BYTES`).
 */
export const HOME_LINK_CHUNK_BYTES = 32_768;
const ChunkData = z
  .string()
  .max(Math.ceil(HOME_LINK_CHUNK_BYTES / 3) * 4)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

/** What the Home box asks Whombat, and what each answer holds. */
export const BOX_ASKS = {
  /** Keep this backup at the backup place. It is locked with the Home box's own key; Whombat can't read it. */
  'backup.put': {
    input: z.object({ name: HomeBackupName, bytes: Bytes, sha256: Sha256Hex }),
    output: z.object({ kept: z.literal(true), at: Timestamp }),
  },
  'backup.list': {
    input: z.object({}),
    output: z.object({
      backups: z.array(z.object({ name: HomeBackupName, bytes: Bytes, at: Timestamp })).max(60),
    }),
  },
  /** Give a backup back (its chunks come first). */
  'backup.get': {
    input: z.object({ name: HomeBackupName }),
    output: z.object({ name: HomeBackupName, bytes: Bytes, sha256: Sha256Hex }),
  },
  /** Whether Home's release channel has a newer release. Whombat fetches it unread; the Home box checks its signature. */
  'update.check': {
    input: z.object({ channel: HomeReleaseChannel, current: Version }),
    output: z.object({
      available: z.object({ version: Version, bytes: Bytes, sha256: Sha256Hex }).nullable(),
    }),
  },
  'update.get': {
    input: z.object({ channel: HomeReleaseChannel, version: Version }),
    output: z.object({ version: Version, bytes: Bytes, sha256: Sha256Hex }),
  },
  /**
   * The signed papers of Home's release channel, unread: the channel's index, and the release's own when a version is
   * named. The Home box checks every signature against Home's update key, which Whombat doesn't hold.
   */
  'update.signed': {
    input: z.object({ channel: HomeReleaseChannel, version: Version.nullable() }),
    output: z.object({
      channel: z.record(z.string(), z.unknown()),
      release: z.record(z.string(), z.unknown()).nullable(),
    }),
  },
  /** Whombat's clock, for a box that never reaches the internet. */
  time: { input: z.object({}), output: z.object({ now: Timestamp }) },
  /**
   * Home Assistant's states of these entities now, read by Whombat through its own connection, with only the
   * attributes Compare reads. An entity Home Assistant doesn't have is left out of the answer.
   */
  'ha.states': {
    input: z.object({ entities: z.array(z.string().min(3).max(255)).min(1).max(HA_STATES_PER_ASK) }),
    output: z.object({ states: z.array(HaStateReading).max(HA_STATES_PER_ASK), readAt: Timestamp }),
  },
} as const satisfies Record<string, { input: z.ZodType; output: z.ZodType }>;
export type BoxAskName = keyof typeof BOX_ASKS;

/**
 * Why Whombat didn't do what the Home box asked. `no_home_assistant`: this Whombat has no Home Assistant connection;
 * `home_assistant`: Home Assistant didn't answer or turned Whombat away; `no_channel`: no release channel is set.
 */
export const BoxAskError = z.object({
  code: z.enum([
    'not_found',
    'no_backup_place',
    'offline',
    'busy',
    'too_big',
    'invalid_input',
    'no_home_assistant',
    'home_assistant',
    'no_channel',
  ]),
});

export const LinkFrame = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    api: HomeApiVersion,
    whombat: z.object({ version: z.string().max(40) }),
  }),
  z.object({
    t: z.literal('welcome'),
    api: HomeApiVersion,
    /** `watching` to a Whombat below 1.2 (`homeModeFor`). */
    homeBox: z.object({ version: Version, mode: HomeMode }),
  }),
  /** The Home box speaks another major: it says which version it speaks and who must update, then closes. */
  z.object({
    t: z.literal('refused'),
    reason: z.literal('unsupported_version'),
    api: HomeApiVersion,
    whoMustUpdate: WhoMustUpdate,
  }),
  z.object({
    t: z.literal('ask'),
    id: LinkId,
    asker: Asker,
    /** The asking app's minor; the Home box answers at the lower of it and its own. */
    minor: z.number().int().min(0).max(65_535),
    lang: Lang,
    call: HomeCallNameText,
    input: z.unknown(),
    homeAssistant: HomeAssistantAccess.optional(),
    /**
     * Bytes that come with this ask as its `chunk`s, after it: the Home Assistant summary Bring in reads
     * (`HomeAssistantSummary`, as JSON).
     */
    attached: z
      .object({ kind: z.literal('home_assistant_summary'), bytes: Bytes, sha256: Sha256Hex })
      .optional(),
    deadlineMs: z.number().int().min(100).max(120_000),
  }),
  z.object({
    t: z.literal('answer'),
    id: LinkId,
    result: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), output: z.unknown() }),
      z.object({ ok: z.literal(false), error: HomeError }),
    ]),
  }),
  /** `seq` counts up from 0 on each link; a gap means messages were dropped, and Whombat tells the apps to read again. */
  z.object({ t: z.literal('live'), seq: z.number().int().min(0), message: HomeLiveCarried }),
  z.object({
    t: z.literal('box_ask'),
    id: LinkId,
    ask: z.enum(Object.keys(BOX_ASKS) as [BoxAskName, ...BoxAskName[]]),
    input: z.unknown(),
  }),
  z.object({
    t: z.literal('box_answer'),
    id: LinkId,
    result: z.discriminatedUnion('ok', [
      z.object({ ok: z.literal(true), output: z.unknown() }),
      z.object({ ok: z.literal(false), error: BoxAskError }),
    ]),
  }),
  z.object({
    t: z.literal('chunk'),
    id: LinkId,
    seq: z.number().int().min(0),
    last: z.boolean(),
    data: ChunkData,
  }),
  z.object({ t: z.literal('ping'), n: z.number().int().min(0).max(0xffff_ffff) }),
  z.object({ t: z.literal('pong'), n: z.number().int().min(0).max(0xffff_ffff) }),
]);
export type LinkFrame = z.infer<typeof LinkFrame>;
