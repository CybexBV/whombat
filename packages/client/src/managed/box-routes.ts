/**
 * The ways an app tries to reach a box, best first (Whombat docs/decisions/open-route.md; the app's open-speed.md): its
 * address on the local network (the phone), its Tailscale name, the open route through the relay by its PeerId, then its
 * own address (the door, `wss://<name>.whombat.app/v1/direct`, kept until nothing uses it). `createDirectConnector`
 * dials them a moment apart, so a way that doesn't answer never holds up the next.
 *
 * On cellular the local network goes last: its private addresses can't answer there, except over a VPN.
 */
import { type DirectAddresses, type DirectRoute, directRoutesFor } from '@whombat/protocol/session';
import { type ConnectRoute, type OpenRelayMemory, openRelayRoute } from '../session/open';
import { ownAddressRoute } from './own-address';

/**
 * Older apps saved false for every locally provisioned box, even one that named a relay. A Whombat Link
 * address lets us try the default relay again even when that address is closed. Keep local-only peers private.
 */
export function rememberedBoxRelay(memory: OpenRelayMemory, peerId: string, own: string | null | undefined) {
  const saved = memory.get(peerId);
  return saved === false && ownAddressRoute(own) ? null : saved;
}

export interface BoxRoutesInput {
  /** The box's direct ways as its last welcome said (`welcome.direct`), or a link's. */
  direct?: DirectAddresses | null | undefined;
  /** The box's own address (`https://<name>.whombat.app/`). */
  own?: string | null | undefined;
  /**
   * The relay the box named in its last welcome (`Welcome.openRelay`); the default relay without one; false leaves
   * the open route out for a local-only box.
   */
  openRelay?: string | false | null | undefined;
  /** An `https://` page may open only `wss://` sockets: the local network's `ws://` ways are left out. */
  secureOnly: boolean;
  /** The phone on a mobile network. */
  cellular?: boolean;
}

export function boxRoutes(input: BoxRoutesInput): ConnectRoute[] {
  const direct = directRoutesFor(input.direct, { secureOnly: input.secureOnly });
  const lan = direct.filter((r) => r.way === 'lan');
  const tailscale = direct.filter((r) => r.way !== 'lan');
  const door = ownAddressRoute(input.own);
  const doors = door && !direct.some((r) => r.socket === door.socket) ? [door] : [];
  const open = input.openRelay === false ? [] : [openRelayRoute(input.openRelay)];
  return input.cellular
    ? [...tailscale, ...open, ...doors, ...lan]
    : [...lan, ...tailscale, ...open, ...doors];
}

/** `ws://192.168.1.20:4480/v1/direct` → its host and port (no `URL`: React Native's has no getters). */
function hostPort(socket: string): { host: string; port: number } | null {
  const m = /^wss?:\/\/(\[[^\]]+\]|[^/:]+):(\d+)\//i.exec(socket);
  if (!m?.[1] || !m[2]) return null;
  return { host: m[1].replace(/^\[|\]$/g, ''), port: Number(m[2]) };
}

/**
 * The box's direct ways as a link names them, in the shape `welcome.direct` has (`DirectAddresses`): the first session
 * tries them in the link's order, and the box's own `welcome.direct` replaces them as soon as it opens.
 */
export function linkAddresses(routes: readonly DirectRoute[]): DirectAddresses {
  const first = routes[0] ? hostPort(routes[0].socket) : null;
  const lan: string[] = [];
  let tailscale: string | null = null;
  for (const r of routes) {
    const hp = hostPort(r.socket);
    if (!hp) continue;
    if (r.way === 'lan') lan.push(hp.host);
    else tailscale ??= hp.host;
  }
  return { port: first?.port ?? 4480, lan, tailscale, routes: [...routes] };
}
