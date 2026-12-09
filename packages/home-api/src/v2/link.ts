/**
 * The link between a linked Whombat and a Home box, in Home API 2.
 *
 * A link is one person's way in of kind `whombat`, made by joining (`join.ts`). Whombat's box opens Whombat's secure
 * channel to the Home box with 1.x's link prologue, so a 1.x side and a 2.x side refuse each other in the first frame:
 * Whombat says `hello` with its version; the Home box answers `welcome` with the link's person, role and jobs, or
 * `refused` and closes. A Whombat links each Home box once, for its person; a Home box keeps any number of links.
 *
 * On the link Whombat speaks for nobody. It carries its people's sealed app sessions (`sealed_open`, `sealed`,
 * `sealed_close`; `tunnel.ts`), and does the jobs the owner allowed it (`LinkJob`): it asks for its screens' widgets as
 * a locked screen (`screens`), its assistant reads Home as the link's person and never more than that person's role
 * (`agents`), a screen controls what it shows (`screens`, as 1.2), it keeps the Home box's sealed backups (`backups`)
 * and fetches Home's signed updates (`updates`). Home Assistant isn't the link's: the Home box reads it itself. The
 * Home box asks Whombat the time on any link, and the owner's links to tell the owner someone waits to join (`notify`);
 * from 2.4 also owners' and admins' links to tell them Home is ready to take over from Home Assistant.
 * The Home box tells Whombat
 * when the owner changes its jobs (`jobs`) and when the owner removes it (`unlinked`); a Whombat leaving says
 * `unlinked` too. A job that is off is refused on both sides (`job_off`).
 *
 * Frames are 1.x's otherwise: UTF-8 JSON, one per channel message, at most `HOME_LINK_FRAME_MAX_BYTES`; bytes as
 * `chunk`s of at most `HOME_LINK_CHUNK_BYTES`.
 */
import { z } from 'zod';
import { base64Data } from '../base64.js';
import {
  Bytes,
  Count,
  HomeBackupName,
  HomeReleaseChannel,
  Lang,
  Name,
  Timestamp,
  Version,
} from '../common.js';
import { HomeMode } from '../control.js';
import { HomeCallNameText } from '../envelope.js';
import { AskerId, LinkId } from '../link.js';
import { HomeLiveCarried } from '../live.js';
import { HomeApiVersion, WhoMustUpdate } from '../version.js';
import { HomeWidgetRef } from '../widgets.js';
import { HomeError } from './errors.js';
import { HomeRole, JoinId, type LinkJob, LinkJobs, PersonId, WayInId } from './people.js';
import { SealedData, SealedSeq, TunnelClosedWhy, TunnelId } from './tunnel.js';

export { HOME_LINK_CHUNK_BYTES, LinkId } from '../link.js';
export { HOME_LINK_PROLOGUE } from '../pairing.js';
export { HOME_LINK_FRAME_MAX_BYTES, HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from '../sizes.js';

/**
 * Who asks over the link: one of the Whombat's screens for its widgets (`screens`), or its assistant for the link's
 * person (`agents`). A person asks only in their own sealed session.
 */
export const LinkAsker = z.discriminatedUnion('who', [
  /** As 1.2: a screen controls as itself, by its name and the Home widgets it shows (`screenMayControl`). */
  z.object({
    who: z.literal('screen'),
    screen: AskerId,
    locked: z.boolean(),
    name: Name.optional(),
    shows: z.array(HomeWidgetRef).max(64).optional(),
  }),
  z.object({ who: z.literal('agent') }),
]);
export type LinkAsker = z.infer<typeof LinkAsker>;

const ChunkData = base64Data(32_768);
const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

/** What the Home box asks Whombat, the job each needs (null: any link), and what each answer holds. */
export const BOX_ASKS = {
  'backup.put': {
    job: 'backups',
    input: z.object({ name: HomeBackupName, bytes: Bytes, sha256: Sha256Hex }),
    output: z.object({ kept: z.literal(true), at: Timestamp }),
  },
  'backup.list': {
    job: 'backups',
    input: z.object({}),
    output: z.object({
      backups: z.array(z.object({ name: HomeBackupName, bytes: Bytes, at: Timestamp })).max(60),
    }),
  },
  'backup.get': {
    job: 'backups',
    input: z.object({ name: HomeBackupName }),
    output: z.object({ name: HomeBackupName, bytes: Bytes, sha256: Sha256Hex }),
  },
  'update.check': {
    job: 'updates',
    input: z.object({ channel: HomeReleaseChannel, current: Version }),
    output: z.object({
      available: z.object({ version: Version, bytes: Bytes, sha256: Sha256Hex }).nullable(),
    }),
  },
  'update.get': {
    job: 'updates',
    input: z.object({ channel: HomeReleaseChannel, version: Version }),
    output: z.object({ version: Version, bytes: Bytes, sha256: Sha256Hex }),
  },
  'update.signed': {
    job: 'updates',
    input: z.object({ channel: HomeReleaseChannel, version: Version.nullable() }),
    output: z.object({
      channel: z.record(z.string(), z.unknown()),
      release: z.record(z.string(), z.unknown()).nullable(),
    }),
  },
  time: { job: null, input: z.object({}), output: z.object({ now: Timestamp }) },
  /**
   * Tell the link's person something, as a notification from their Whombat; the words are the Whombat's.
   * `join_waiting`: someone proved the letters and waits for the owner's yes, with the name the joiner gave; the Home
   * box asks it only on the owner's links. From 2.4, `take_over_ready`: Home had `goodDays` good days in a row in
   * Shadow and offers to take over from Home Assistant (“Home is ready to take over”); the Home box asks it once per
   * offer, on each owner's and admin's links, and only on a link agreed at 2.4 or later (`HOME_MIGRATION_MINOR`): a
   * Whombat at 2.3 refuses it as `invalid_input`.
   */
  notify: {
    job: null,
    input: z.discriminatedUnion('what', [
      z.object({ what: z.literal('join_waiting'), join: JoinId, name: Name, until: Timestamp }),
      z.object({ what: z.literal('take_over_ready'), goodDays: Count, at: Timestamp }),
    ]),
    output: z.object({ told: z.boolean() }),
  },
} as const satisfies Record<string, { job: LinkJob | null; input: z.ZodType; output: z.ZodType }>;
export type BoxAskName = keyof typeof BOX_ASKS;

/** Why Whombat didn't do what the Home box asked: 1.x's reasons, and `job_off` for a job the owner didn't allow. */
export const BoxAskError = z.object({
  code: z.enum([
    'not_found',
    'no_backup_place',
    'offline',
    'busy',
    'too_big',
    'invalid_input',
    'no_channel',
    'job_off',
  ]),
});

/** The Home box's refusal of a link, and why. Then it closes. `unsupported_version` keeps 1.x's shape. */
export const LinkRefused = z.discriminatedUnion('reason', [
  z.object({
    t: z.literal('refused'),
    reason: z.literal('unsupported_version'),
    api: HomeApiVersion,
    whoMustUpdate: WhoMustUpdate,
  }),
  /** This Whombat's key is no way in here. */
  z.object({ t: z.literal('refused'), reason: z.literal('not_linked') }),
  /** It proved the letters and the owner hasn't said yes yet. */
  z.object({ t: z.literal('refused'), reason: z.literal('waiting_approval'), until: Timestamp }),
  /** The owner removed this link or its person. */
  z.object({ t: z.literal('refused'), reason: z.literal('removed') }),
]);
export type LinkRefused = z.infer<typeof LinkRefused>;

export const LinkFrame = z.discriminatedUnion('t', [
  /** Whombat → Home box, first; 1.x's shape. */
  z.object({
    t: z.literal('hello'),
    api: HomeApiVersion,
    whombat: z.object({ version: z.string().max(40) }),
  }),
  /** Home box → Whombat: what it is, and what this link is. */
  z.object({
    t: z.literal('welcome'),
    api: HomeApiVersion,
    homeBox: z.object({ version: Version, mode: HomeMode, name: Name }),
    link: z.object({ person: PersonId, name: Name, role: HomeRole, way: WayInId, jobs: LinkJobs }),
  }),
  LinkRefused,
  /** Whombat → Home box: a screen's widget (`screens`) or the assistant's read (`agents`). */
  z.object({
    t: z.literal('ask'),
    id: LinkId,
    asker: LinkAsker,
    minor: z.number().int().min(0).max(65_535),
    lang: Lang,
    call: HomeCallNameText,
    input: z.unknown(),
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
  /** Home box → Whombat: what its screens and assistant show changed (only with `screens` or `agents`). */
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
  /** Home box → Whombat: the owner changed this link's jobs. */
  z.object({ t: z.literal('jobs'), jobs: LinkJobs }),
  /** Either side, last: the owner removed this link (`removed`) or the Whombat left (`left`). Both forget the other. */
  z.object({ t: z.literal('unlinked'), why: z.enum(['removed', 'left']) }),
  /** Whombat → Home box: a sealed app session starts on this tunnel. */
  z.object({ t: z.literal('sealed_open'), tunnel: TunnelId }),
  /** Either side: the tunnel's next piece of sealed bytes. */
  z.object({ t: z.literal('sealed'), tunnel: TunnelId, seq: SealedSeq, data: SealedData }),
  /** Either side: the tunnel ended. */
  z.object({ t: z.literal('sealed_close'), tunnel: TunnelId, why: TunnelClosedWhy }),
  z.object({ t: z.literal('ping'), n: z.number().int().min(0).max(0xffff_ffff) }),
  z.object({ t: z.literal('pong'), n: z.number().int().min(0).max(0xffff_ffff) }),
]);
export type LinkFrame = z.infer<typeof LinkFrame>;

/** What a Home box at `own` answers a `hello` it can read: go on at a minor, or this refusal. */
export function answerHello(
  hello: unknown,
  own: HomeApiVersion,
):
  | { ok: true; minor: number }
  | { ok: false; refused: Extract<LinkRefused, { reason: 'unsupported_version' }> } {
  const parsed = z.object({ t: z.literal('hello'), api: HomeApiVersion }).parse(hello);
  if (parsed.api.major === own.major) return { ok: true, minor: Math.min(parsed.api.minor, own.minor) };
  return {
    ok: false,
    refused: {
      t: 'refused',
      reason: 'unsupported_version',
      api: own,
      whoMustUpdate: parsed.api.major < own.major ? 'whombat' : 'home_box',
    },
  };
}

/** Whether a link with these jobs may carry this ask of the Home box's. */
export function boxAskAllowed(ask: BoxAskName, jobs: readonly LinkJob[]): boolean {
  const job = BOX_ASKS[ask].job;
  return job === null || jobs.includes(job);
}
