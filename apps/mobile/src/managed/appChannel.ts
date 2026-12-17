/**
 * Which Android app this phone follows (docs/app/decisions/app-channels.md): Beta when one of its Whombats takes its
 * updates from Beta, otherwise Production. A Whombat on Beta may already use what only a newer app understands, while
 * an app newer than a Production Whombat still works with it, so one Beta Whombat is enough.
 *
 * Each Whombat's channel is remembered as the phone last read it, kept beside the Whombats' registry in its file, per
 * registry (the account's, the community Whombats'): a Whombat that left its registry stops counting the next time a
 * Whombat of that registry is read. Pure apart from the storage it is given and its listeners.
 */
import type { AppChannel, SyncStorage } from '@whombat/client/managed';

/** A Whombat's channel as the box says it: Beta is `development`. */
export type BoxChannel = 'production' | 'development';

/** Per registry, per Whombat (its device id). */
export type BoxChannels = Record<string, Record<string, BoxChannel>>;

const KEY = 'whombat.box-channels';

function isBoxChannel(value: unknown): value is BoxChannel {
  return value === 'production' || value === 'development';
}

/** What storage holds, with anything this version can't read left out. */
export function readBoxChannels(raw: string | null): BoxChannels {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: BoxChannels = {};
    for (const [scope, boxes] of Object.entries(parsed)) {
      if (!boxes || typeof boxes !== 'object') continue;
      const kept: Record<string, BoxChannel> = {};
      for (const [device, channel] of Object.entries(boxes))
        if (isBoxChannel(channel)) kept[device] = channel;
      out[scope] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

/** Beta when any remembered Whombat is on Beta. */
export function appChannelOf(channels: BoxChannels): AppChannel {
  for (const boxes of Object.values(channels))
    for (const channel of Object.values(boxes)) if (channel === 'development') return 'beta';
  return 'production';
}

/**
 * `channels` with `device`'s channel in `scope`, and only the Whombats `known` still lists in that scope; null when
 * nothing changed (nothing to write).
 */
export function withBoxChannel(
  channels: BoxChannels,
  scope: string,
  device: string,
  channel: BoxChannel,
  known: readonly string[],
): BoxChannels | null {
  const before = channels[scope] ?? {};
  const stays = new Set([...known, device]);
  const after: Record<string, BoxChannel> = {};
  for (const [d, c] of Object.entries(before)) if (stays.has(d)) after[d] = c;
  after[device] = channel;
  const same =
    Object.keys(after).length === Object.keys(before).length &&
    Object.entries(after).every(([d, c]) => before[d] === c);
  return same ? null : { ...channels, [scope]: after };
}

let kept: SyncStorage | null = null;
const listeners = new Set<(channel: AppChannel) => void>();

/** Where the record lives: the app's registry file, given once at start (none in the demo world and the tests). */
export function keepAppChannelIn(storage: SyncStorage): void {
  kept = storage;
}

function stored(storage: SyncStorage | null): BoxChannels {
  try {
    return readBoxChannels(storage?.getItem(KEY) ?? null);
  } catch {
    return {};
  }
}

/** The channel this phone follows now. */
export function currentAppChannel(storage: SyncStorage | null = kept): AppChannel {
  return appChannelOf(stored(storage));
}

/**
 * A Whombat said which channel it follows: remembered, and when that moves the phone to another channel, the
 * listeners hear it (the update check asks again, the background check gets its new address).
 */
export function noteBoxChannel(
  scope: string,
  device: string,
  channel: BoxChannel,
  known: readonly string[],
  storage: SyncStorage | null = kept,
): void {
  if (!storage) return;
  const before = stored(storage);
  const next = withBoxChannel(before, scope, device, channel, known);
  if (!next) return;
  try {
    storage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Read again the next time the Whombat opens.
    return;
  }
  const was = appChannelOf(before);
  const now = appChannelOf(next);
  if (was !== now) for (const l of listeners) l(now);
}

/** Hears when the phone moves to the other channel. */
export function onAppChannel(listener: (channel: AppChannel) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
