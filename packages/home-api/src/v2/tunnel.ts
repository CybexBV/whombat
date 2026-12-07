/**
 * The sealed tunnel: how a person's app session with the Home box travels when the app can't reach the Home box itself.
 *
 * The app session (`app-session.ts`) is Whombat's secure channel between the app's key and the Home box's key. Over
 * the home network the phone app opens it straight to the Home box. From anywhere else, and always from a browser, it
 * travels as a byte stream inside a tunnel: the app's Whombat carries it over its session and the link (route
 * `whombat`), or the Home box's own Link carries it through Whombat's relay when the owner switched that on (route
 * `own_link`, the same channel as an app's to a Whombat). A carrier sees only sealed bytes, their sizes and times:
 * never who the person is, what they ask or what the Home box answers.
 *
 * Through a Whombat: the app asks its Whombat `tunnel.open` (naming the Home box by its key), sends its bytes with
 * `tunnel.send`, and gets the Home box's as `sealed` live messages on the topic `homebox:<tunnel>`, which only the
 * session that opened the tunnel may follow; `tunnel.close` or `sealed_closed` ends it. The Whombat passes each piece
 * on over the link (`sealed_open`, `sealed`, `sealed_close`) in order, by `seq`. A Whombat carries tunnels only for
 * the sessions signed in to it, and only to a Home box it has a link with.
 */
import { z } from 'zod';

/** A tunnel's id, made by the Whombat that carries it: `tn_` and 16 random bytes, unpadded base64url. */
export const TunnelId = z.string().regex(/^tn_[A-Za-z0-9_-]{22}$/);
export type TunnelId = z.infer<typeof TunnelId>;

/** How a sealed app session reaches the Home box. */
export const HomeRoute = z.enum(['home_network', 'whombat', 'own_link']);
export type HomeRoute = z.infer<typeof HomeRoute>;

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
 * Why a tunnel closed: either end closed it, it sat idle, the link carries too many, the owner removed the link or the
 * way in, or the Home box can't be reached.
 */
export const TunnelClosedWhy = z.enum(['closed', 'idle', 'too_many', 'removed', 'unreachable']);
export type TunnelClosedWhy = z.infer<typeof TunnelClosedWhy>;
