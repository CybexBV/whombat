/**
 * How each channel reaches the Home box, and the sealed tunnel that carries an app's channel where the app can't reach
 * the Home box itself.
 *
 * The Home box has three channels, each Whombat's secure channel with its own prologue: the letters (joining,
 * `join.ts`), the link (a Whombat, `link.ts`) and the app session (a person's app, `app-session.ts`). On the home network
 * each has a port of its own (`HOME_BOX_PORTS`). The letters keep 1.x's one port, and the Home box's mDNS record names
 * it, so a 1.x Whombat that tries to pair reaches 2.x's letters and hears the version. Through Whombat's relay, when the owner switched the Home box's own Link
 * on, one connection carries one channel, named by its first line before the handshake (`homeRelayPreface`).
 *
 * Where the app can't reach the Home box (a browser always; a phone away from home), a Whombat carries it as a tunnel:
 *
 * - **`letters`**: to a Home box showing letters on the Whombat's home network (by its handle from `join.find`). The
 *   Whombat connects to its letters port and passes the app's bytes both ways, nothing else. This is how a browser
 *   joins, and names the Whombat as its link.
 * - **`home_box`**: to a Home box the Whombat links (by its key). The bytes go over the link (`sealed_open`, `sealed`,
 *   `sealed_close`) to the Home box's app session.
 *
 * The app asks `tunnel.open`, sends with `tunnel.send` and gets the Home box's bytes as `sealed` live messages on the
 * topic `homebox:<tunnel>`, which only the session that opened the tunnel may follow; `tunnel.close` or
 * `sealed_closed` ends it. Pieces go on in order by `seq`. A carrier sees only sealed bytes, their sizes and times:
 * never the letters, who the person is, what they ask or what the Home box answers. Anyone signed in to a Whombat may
 * open tunnels through it; the Home box checks who they are.
 */
import { z } from 'zod';

/** A tunnel's id, made by the Whombat that carries it: `tn_` and 16 random bytes, unpadded base64url. */
export const TunnelId = z.string().regex(/^tn_[A-Za-z0-9_-]{22}$/);
export type TunnelId = z.infer<typeof TunnelId>;

/** The Home box's channels. */
export const HomeChannel = z.enum(['letters', 'link', 'app']);
export type HomeChannel = z.infer<typeof HomeChannel>;

/** Each channel's port on the home network. The letters keep the port 1.x Home boxes use for their one channel. */
export const HOME_BOX_PORTS: Record<HomeChannel, number> = { letters: 4790, link: 4791, app: 4792 };

/**
 * Through the relay, the first line the initiator sends before the handshake: `whombat-home/2 <channel>` and a newline.
 * The Home box reads at most `HOME_RELAY_PREFACE_MAX` bytes, then handshakes with that channel's prologue (which binds
 * it again) or closes.
 */
export const HOME_RELAY_PREFACE_MAX = 32;
export function homeRelayPreface(channel: HomeChannel): string {
  return `whombat-home/2 ${HomeChannel.parse(channel)}\n`;
}
export function readHomeRelayPreface(line: string): HomeChannel | null {
  const m = /^whombat-home\/2 ([a-z]+)\n$/.exec(line);
  const parsed = HomeChannel.safeParse(m?.[1]);
  return line.length <= HOME_RELAY_PREFACE_MAX && parsed.success ? parsed.data : null;
}

/** How a sealed app session reaches the Home box. */
export const HomeRoute = z.enum(['home_network', 'whombat', 'own_link']);
export type HomeRoute = z.infer<typeof HomeRoute>;

/**
 * A Home box's own address hostname (`<label>.whombat.app`), used when reaching its own Link directly via its TLS
 * door (`wss://<host>/app`, `/letters`, `/link`, or `/channel`). Rejects bare IPs, ports, paths and credentials.
 */
export const OwnLinkHost = z
  .string()
  .min(3)
  .max(253)
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/)
  .refine((host) => !/^\d+(?:\.\d+)+$/.test(host), 'must be a hostname, not an IP address');
export type OwnLinkHost = z.infer<typeof OwnLinkHost>;

/**
 * Sealed bytes in one piece: the secure channel's own bytes, cut anywhere. Base64 makes them 43 692 characters at
 * most, so a piece fits one link frame and one session request or live message with room to spare.
 */
export const HOME_SEALED_PIECE_BYTES = 32_768;
export const SealedData = z
  .string()
  .min(4)
  .max(Math.ceil(HOME_SEALED_PIECE_BYTES / 3) * 4)
  .regex(/^[A-Za-z0-9+/]*={0,2}$/);

/** Pieces count up from 0 in each direction of a tunnel; a gap or a repeat closes it. */
export const SealedSeq = z.number().int().min(0).max(0xffff_ffff);

/** Tunnels one link carries at once, and how long one may sit idle before its carrier closes it. */
export const HOME_TUNNELS_PER_LINK_MAX = 16;
export const HOME_TUNNEL_IDLE_SECONDS = 600;

/**
 * A tunnel belongs to the session that opened it. Only that session sends on it, closes it or follows its topic; any
 * other session's ask about it answers `not_found` (`tunnel`). When that session ends, its tunnels close with it, and
 * the app opens a new tunnel and a new sealed session when it comes back. A session holds at most this many at once;
 * `tunnel.open` past it answers `tunnel` (`too_many`).
 */
export const HOME_TUNNELS_PER_SESSION_MAX = 4;

/**
 * Pieces an app may send on a tunnel before the oldest unanswered `tunnel.send` is answered. The carrier passes pieces
 * on in `seq` order: one that arrives ahead of its turn waits for those before it, up to this many; a repeat, or one
 * further ahead, closes the tunnel (`closed`). The Home box's pieces come back as live messages in order, unasked.
 */
export const HOME_TUNNEL_PIECES_IN_FLIGHT = 8;

/**
 * Why a tunnel closed: either end closed it, it sat idle, the link carries too many, the owner removed the link or the
 * way in, or the Home box can't be reached.
 */
export const TunnelClosedWhy = z.enum(['closed', 'idle', 'too_many', 'removed', 'unreachable']);
export type TunnelClosedWhy = z.infer<typeof TunnelClosedWhy>;
