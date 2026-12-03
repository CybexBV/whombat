/**
 * Pure direct-route ordering for the phone app: prefer the local network, then Tailscale, then the box's own address
 * (`*.whombat.app`). Private LAN addresses are skipped on cellular so the phone dials Tailscale or the own address at
 * once without wasting sockets or waiting on a stagger timer.
 */
import { ownAddressRoute } from '@whombat/client/managed';
import { type DirectAddresses, type DirectRoute, directRoutesFor } from '@whombat/protocol/session';
import type { NetSnapshot } from './background';

/** Head start for local routes before dialing the next route on the phone. */
export const MOBILE_DIRECT_STAGGER_MS = 150;

export function mobileDirectRoutes(input: {
  direct?: DirectAddresses | null | undefined;
  own?: string | null | undefined;
  network?: NetSnapshot | null | undefined;
}): DirectRoute[] {
  const direct = directRoutesFor(input.direct, { secureOnly: false });
  const own = ownAddressRoute(input.own);
  const local = input.network?.type === 'cellular' ? direct.filter((r) => r.way !== 'lan') : direct;
  return [...local, ...(own ? [own] : [])];
}
