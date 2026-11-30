/**
 * The box's update channel as its manager says it (Beta is `development`), for what the server allows only on Beta.
 * The managed runtime registers its manager at its start; a server without one (development, tests) reads none.
 */
import type { UpdateChannelResponse } from '@whombat/control-contracts/local';
import type { Services } from '../services';

type ChannelRead = () => Promise<Pick<UpdateChannelResponse, 'channel'>>;

const reads = new WeakMap<Services, ChannelRead>();

/** Remembers how to ask this server's manager for the update channel (an older manager has no such route). */
export function useUpdateChannel(
  services: Services,
  manager: { updateChannel?(): Promise<UpdateChannelResponse> } | null | undefined,
): void {
  const read = manager?.updateChannel?.bind(manager);
  if (read) reads.set(services, read);
}

/** The channel the box follows now; null when there is no manager to ask or it didn't answer clearly. */
export async function updateChannelOf(services: Services): Promise<'development' | 'production' | null> {
  const read = reads.get(services);
  if (!read) return null;
  try {
    const { channel } = await read();
    return channel === 'development' || channel === 'production' ? channel : null;
  } catch {
    return null;
  }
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
