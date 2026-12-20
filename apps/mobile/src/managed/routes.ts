/**
 * The phone's order of a box's ways (`boxRoutes`, Whombat open-route.md): the local network, then Tailscale, then the
 * relay by the box's PeerId (the open route), then the box's own address (`*.whombat.app`). On cellular, Tailscale, the
 * open route and the own address move ahead of private LAN addresses so mobile opens dial immediately without waiting on
 * unreachable LAN routes, while keeping LAN as a last-resort fallback for VPNs over cellular and direct-only boxes.
 */
import { boxRoutes } from '@whombat/client/managed';
import type { ConnectRoute } from '@whombat/client/session';
import type { DirectAddresses } from '@whombat/protocol/session';
import type { NetSnapshot } from './background';

/** Head start for local routes before dialing the next route on the phone. */
export const MOBILE_DIRECT_STAGGER_MS = 150;

export function mobileDirectRoutes(input: {
  direct?: DirectAddresses | null | undefined;
  own?: string | null | undefined;
  /** The relay the box named in its last welcome; the default relay without one; false for a local-only box. */
  openRelay?: string | false | null | undefined;
  network?: NetSnapshot | null | undefined;
}): ConnectRoute[] {
  return boxRoutes({
    direct: input.direct,
    own: input.own,
    openRelay: input.openRelay,
    secureOnly: false,
    cellular: input.network?.type === 'cellular',
  });
}
