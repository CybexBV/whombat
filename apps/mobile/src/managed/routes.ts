/**
 * Pure direct-route ordering for the phone app: prefer the local network, then Tailscale, then the box's own address
 * (`*.whombat.app`). On cellular, Tailscale and the own address move ahead of private LAN addresses so mobile opens
 * dial immediately without waiting on unreachable LAN routes, while keeping LAN as a last-resort fallback for VPNs
 * over cellular and direct-only boxes.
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
  if (input.network?.type === 'cellular') {
    const nonLan = direct.filter((r) => r.way !== 'lan');
    const lan = direct.filter((r) => r.way === 'lan');
    return [...nonLan, ...(own ? [own] : []), ...lan];
  }
  return [...direct, ...(own ? [own] : [])];
}
