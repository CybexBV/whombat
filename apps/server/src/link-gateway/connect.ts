/**
 * The Link Gateway's part of connecting, giving a new code and removing (`connections/connect.ts` calls these): the
 * code in its normal form, one phone per Whombat, the lease's turn that holds from pairing to saving, and the pairing
 * ended on the Pixel when the connection goes.
 */
import { type CatalogEntry, LINK_GATEWAY_CATALOG_ID, normalizeLinkGatewayPairingCode } from '@whombat/core';
import { connectionError, connectionFieldError } from '../connections/errors';
import type { CatalogConnectionRow } from '../connections/types';
import type { Services } from '../services';
import { isLinkGatewayRow, type LinkGatewayService, linkGatewayFor, linkGatewaySecretOf } from './service';
import { LINK_GATEWAY_CODE_TEXT, LINK_GATEWAY_EXISTS_TEXT, LINK_GATEWAY_UNPAIR_BY_HAND_TEXT } from './words';

/**
 * The lease for a create or a new code of a Link Gateway connection, or null for every other connection. The caller
 * runs its whole work in `exclusive`: the renewal never sees a half-saved code, and two connections can't take the
 * Pixel from each other.
 */
export function linkGatewayLeaseOf(services: Services, catalogId: string): LinkGatewayService | null {
  return catalogId === LINK_GATEWAY_CATALOG_ID ? linkGatewayFor(services) : null;
}

/**
 * The pairing code in its normal form for a Link Gateway (any spacing and case the Pixel's code may be typed in), or a
 * field error; every other entry's secret as it is.
 */
export function pairingCodeOf(entry: Pick<CatalogEntry, 'id'>, secret: string): string {
  if (entry.id !== LINK_GATEWAY_CATALOG_ID) return secret;
  const code = normalizeLinkGatewayPairingCode(secret);
  if (!code) throw connectionFieldError({ secret: LINK_GATEWAY_CODE_TEXT }, LINK_GATEWAY_CODE_TEXT);
  return code;
}

/**
 * One Link Gateway phone per Whombat (docs/decisions/link-gateway.md): the box's service keeps one lease, so a
 * second connection would take the Pixel from the first. Refused before its code is tried.
 */
export async function requireNoOtherLinkGateway(
  services: Services,
  entry: Pick<CatalogEntry, 'id'>,
): Promise<void> {
  if (entry.id !== LINK_GATEWAY_CATALOG_ID) return;
  if ((await linkGatewayFor(services).rows()).length)
    throw connectionError('limit_reached', { max: 1 }, LINK_GATEWAY_EXISTS_TEXT);
}

/**
 * The code whose lease comes back when a new code doesn't pair: the connection's own, unless the Pixel had refused
 * it (it needs a new code), or null for every other connection.
 */
export function linkGatewayRestoreOf(services: Services, row: CatalogConnectionRow): string | null {
  return isLinkGatewayRow(row) && row.status !== 'needs_reauth' ? linkGatewaySecretOf(services, row) : null;
}

/** A Link Gateway connection's code, read before it is removed (its lease and pairing end after); null for others. */
export function linkGatewayPairingOf(services: Services, row: CatalogConnectionRow): string | null {
  return isLinkGatewayRow(row) ? linkGatewaySecretOf(services, row) : null;
}

/**
 * Ends a removed Link Gateway connection's lease and asks the Pixel to forget the pairing (it turns Whombat over USB
 * off). The page's notice when the Pixel didn't answer: the pairing stays there until the person turns it off. A Pixel
 * that refused already had no pairing with this code.
 */
export async function unpairLinkGateway(services: Services, secret: string): Promise<string | null> {
  const answer = await linkGatewayFor(services).release(secret, { unpair: true });
  return answer === 'done' || answer === 'refused' ? null : LINK_GATEWAY_UNPAIR_BY_HAND_TEXT;
}
