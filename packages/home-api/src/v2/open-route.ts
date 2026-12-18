/**
 * Home API 2.45: open-route relay naming and sealed open-route claiming.
 *
 * - `app_welcome.openRelay` names the relay worker the Home box takes open streams on (`wss://<host>[:<port>]/v1/connect`),
 *   mirroring Whombat's `Welcome.openRelay` (`@whombat/protocol/relay`). Apps remember it per Home box PeerId only after an
 *   authenticated `app_welcome`.
 * - `join_start.claim` carries the unclaimed Home box's six-letter claim secret inside the encrypted letters channel so a
 *   claim can run over the open route without exposing the secret to the relay (the relay sees only the PeerId and
 *   `whombat-home/2 letters\n`).
 */
import { z } from 'zod';
import type { HomeApiVersion } from '../version.js';

/** The minor of major 2 that adds `app_welcome.openRelay` and `join_start.claim`. */
export const HOME_OPEN_ROUTE_MINOR = 45;

/** Whether a Home box (or an app) speaking `api` reads `app_welcome.openRelay` and `join_start.claim`. */
export function homeOpenRouteSpoken(api: HomeApiVersion | null | undefined): boolean {
  return Boolean(api && api.major === 2 && api.minor >= HOME_OPEN_ROUTE_MINOR);
}

/**
 * A relay worker's open-route address, `wss://<host>[:<port>]/v1/connect`: TLS only, lower-case host, nothing after
 * the path. Matches `OpenRelayUrl` in `@whombat/protocol/relay`.
 */
export const OpenRelayUrl = z
  .string()
  .max(256)
  .regex(
    /^wss:[/][/][a-z0-9]([a-z0-9-]*[a-z0-9])?([.][a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:[0-9]{1,5})?[/]v1[/]connect$/,
  );
export type OpenRelayUrl = z.infer<typeof OpenRelayUrl>;

/**
 * The six-letter claim secret an unclaimed Home box requires before running CPace on `/letters`. Matches
 * `OwnAddressClaimSecret` in `@whombat/protocol/own-address`.
 */
export const HomeClaimSecret = z.string().regex(/^[abcdefghjkmnpqrtvwxy]{6}$/);
export type HomeClaimSecret = z.infer<typeof HomeClaimSecret>;
