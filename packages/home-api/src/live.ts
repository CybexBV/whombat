/**
 * The one live message: what changes on its own reaches the apps as one realtime event of Whombat's session
 * (`HOME_IN_WHOMBAT.event`), carrying one `HomeLiveMessage`. Whether a Home box is paired and whether it can be reached
 * go to everyone signed in, on the Whombat's own topic; what changes often (values, Compare, the box) goes only to apps
 * that show Home, on Home's topic. An app skips a kind it doesn't know (a newer minor's).
 */
import { z } from 'zod';
import { Bytes, CompareState, Count, DeviceId, Reading, Timestamp, ValueId, Version } from './common.js';
import { HOME_MESSAGE_MAX_BYTES, homeJsonBytes } from './sizes.js';
import { HOME_API, HomeApiVersion } from './version.js';

export const HOME_LIVE_VALUES_MAX = 200;

export const HomeLiveMessage = z.discriminatedUnion('kind', [
  /** From Whombat: a Home box was paired or unpaired. The apps add or take away the Home place. */
  z.object({ kind: z.literal('pairing'), paired: z.boolean() }),
  /** From Whombat: the link came up or went down. */
  z.object({ kind: z.literal('link'), state: z.enum(['connected', 'unreachable']), since: Timestamp }),
  /**
   * Values that changed, at most a few times a second in all: the Home box gathers them, and sends more than fit one
   * message as several (`splitLiveValues`).
   */
  z.object({
    kind: z.literal('values'),
    at: Timestamp,
    changes: z
      .array(
        z.object({ value: ValueId, device: DeviceId, reading: Reading.nullable(), compare: CompareState }),
      )
      .min(1)
      .max(HOME_LIVE_VALUES_MAX),
  }),
  /** Compare's counts changed: a difference began or ended, an owner said Home was right, a day turned. */
  z.object({
    kind: z.literal('compare'),
    toExplain: Count,
    values: z.object({ total: Count, match: Count, differ: Count }),
    cleanInARow: Count,
  }),
  /** The Home box itself: its version, its update, its last backup. */
  z.object({
    kind: z.literal('box'),
    version: Version,
    updates: z.enum(['up_to_date', 'available', 'installing', 'went_back']),
    lastBackup: z.object({ at: Timestamp, bytes: Bytes }).nullable(),
  }),
  /** Something an app shows changed shape (Bring in added devices, a room was renamed): read it again. */
  z.object({
    kind: z.literal('changed'),
    what: z
      .array(z.enum(['rooms', 'devices', 'settings']))
      .min(1)
      .max(3),
  }),
]);
export type HomeLiveMessage = z.infer<typeof HomeLiveMessage>;
export type HomeLiveKind = HomeLiveMessage['kind'];

/** Which topic each kind goes on: the Whombat's own (`burrow`, plus invited members' `me` on Whombat's server), or Home's. */
export const HOME_LIVE_TOPIC: Record<HomeLiveKind, 'burrow' | 'homebox'> = {
  pairing: 'burrow',
  link: 'burrow',
  values: 'homebox',
  compare: 'homebox',
  box: 'homebox',
  changed: 'homebox',
};

/** A live message as Whombat carries it: any kind of the right shape, so a newer one passes through. */
export const HomeLiveCarried = z.looseObject({ kind: z.string().regex(/^[a-z][a-z_]{0,31}$/) });

/** Whombat's realtime event for Home. */
export const HomeBoxMessageEvent = z.object({
  type: z.literal('homeBox.message'),
  /** The sender's version of this definition. */
  api: HomeApiVersion,
  message: HomeLiveCarried,
});
export type HomeBoxMessageEvent = z.infer<typeof HomeBoxMessageEvent>;

/** A carried message as an app reads it: null for a kind it doesn't know; throws for a known kind that doesn't fit. */
export function readHomeLive(message: { kind: string }): HomeLiveMessage | null {
  if (!Object.hasOwn(HOME_LIVE_TOPIC, message.kind)) return null;
  return HomeLiveMessage.parse(message);
}

type LiveValues = Extract<HomeLiveMessage, { kind: 'values' }>;
export type HomeLiveChange = LiveValues['changes'][number];

/**
 * Values that changed at `at`, as few `values` messages as it takes: each holds at most `HOME_LIVE_VALUES_MAX` changes,
 * and each as Whombat's event (`HomeBoxMessageEvent`) is at most `HOME_MESSAGE_MAX_BYTES`. Order is kept.
 */
export function splitLiveValues(at: string, changes: readonly HomeLiveChange[]): LiveValues[] {
  const event = (message: LiveValues) => ({ type: 'homeBox.message', api: HOME_API, message });
  const out: LiveValues[] = [];
  let current: HomeLiveChange[] = [];
  let bytes = homeJsonBytes(event({ kind: 'values', at, changes: [] }));
  for (const change of changes) {
    // One more change costs its JSON and a comma.
    const cost = homeJsonBytes(change) + 1;
    if (
      current.length > 0 &&
      (current.length >= HOME_LIVE_VALUES_MAX || bytes + cost > HOME_MESSAGE_MAX_BYTES)
    ) {
      out.push({ kind: 'values', at, changes: current });
      current = [];
      bytes = homeJsonBytes(event({ kind: 'values', at, changes: [] }));
    }
    current.push(change);
    bytes += cost;
  }
  if (current.length > 0) out.push({ kind: 'values', at, changes: current });
  return out;
}
