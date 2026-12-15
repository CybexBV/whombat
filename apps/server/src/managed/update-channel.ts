/**
 * The box's update channel as its manager says it (Beta is `development`), for what the server allows only on Beta.
 * The managed runtime registers its manager at its start; a server without one (development, tests) reads none.
 *
 * The manager's channel route also resolves the newest release in its verified update repository, which takes seconds
 * once thousands of targets accumulate, while the channel itself changes only when the owner switches it. Reads are
 * therefore cached per server instance, deduplicated while in flight, refreshed in the background once stale, and
 * updated immediately when `updates.channel.set` succeeds.
 */
import type { UpdateChannelResponse } from '@whombat/control-contracts/local';
import type { Services } from '../services';

export type UpdateChannelName = 'development' | 'production';
type ChannelRead = () => Promise<Pick<UpdateChannelResponse, 'channel'>>;

/** A remembered channel stays fresh this long before a background read checks the manager again. */
export const UPDATE_CHANNEL_FRESH_MS = 5 * 60_000;
/** After a failed background refresh, keep the last known channel this long before asking again. */
const UPDATE_CHANNEL_RETRY_MS = 30_000;

interface CachedChannel {
  channel: UpdateChannelName | null;
  at: number;
  pending: Promise<UpdateChannelName | null> | null;
}

const reads = new WeakMap<Services, ChannelRead>();
const cache = new WeakMap<Services, CachedChannel>();

function validChannel(channel: unknown): UpdateChannelName | null {
  return channel === 'development' || channel === 'production' ? channel : null;
}

/** Remembers how to ask this server's manager for the update channel (an older manager has no such route). */
export function useUpdateChannel(
  services: Services,
  manager: { updateChannel?(): Promise<UpdateChannelResponse> } | null | undefined,
): void {
  cache.delete(services);
  const read = manager?.updateChannel?.bind(manager);
  if (read) reads.set(services, read);
  else reads.delete(services);
}

/** Records a channel the manager just confirmed (after `updates.channel.set`), skipping the next read. */
export function rememberUpdateChannel(services: Services, channel: unknown): void {
  const valid = validChannel(channel);
  if (!valid) {
    cache.delete(services);
    return;
  }
  cache.set(services, { channel: valid, at: Date.now(), pending: null });
}

function startRead(
  services: Services,
  read: ChannelRead,
  entry: CachedChannel,
): Promise<UpdateChannelName | null> {
  const pending = read()
    .then(
      ({ channel }) => validChannel(channel),
      () => null,
    )
    .then((channel) => {
      // Ignore the result if a new manager was registered or the owner switched channels while this was in flight.
      if (reads.get(services) !== read || cache.get(services) !== entry || entry.pending !== pending) {
        return channel;
      }
      const now = Date.now();
      entry.pending = null;
      if (channel) {
        entry.channel = channel;
        entry.at = now;
      } else if (entry.channel) {
        entry.at = now - UPDATE_CHANNEL_FRESH_MS + UPDATE_CHANNEL_RETRY_MS;
      } else {
        cache.delete(services);
      }
      return channel;
    });
  entry.pending = pending;
  return pending;
}

/** The channel the box follows now; null when there is no manager to ask or it didn't answer clearly. */
export async function updateChannelOf(services: Services): Promise<UpdateChannelName | null> {
  const read = reads.get(services);
  if (!read) return null;
  const now = Date.now();
  const existing = cache.get(services);
  if (existing?.channel) {
    if (!existing.pending && now - existing.at >= UPDATE_CHANNEL_FRESH_MS) {
      void startRead(services, read, existing);
    }
    return existing.channel;
  }
  if (existing?.pending) return existing.pending;
  const entry: CachedChannel = { channel: null, at: 0, pending: null };
  cache.set(services, entry);
  return startRead(services, read, entry);
}

/**
 * Whether something meant for Beta only may be switched on: on a box that follows Beta, and on a development or test
 * server without a manager. A box on Production, or a real box whose manager doesn't say, keeps it off.
 */
export function betaOnlyAllowed(
  channel: 'development' | 'production' | null,
  nodeEnv: 'development' | 'test' | 'production',
): boolean {
  if (channel) return channel === 'development';
  return nodeEnv !== 'production';
}
