/**
 * The Link Gateway's part of connecting, giving a new code and removing (`connections/connect.ts` calls these): the
 * code in its normal form, one phone per Whombat, the lease's turn that holds from pairing to saving, and the pairing
 * ended on the Pixel when the connection goes.
 */
import { generateKeyPair, privateDecrypt } from 'node:crypto';
import { promisify } from 'node:util';
import { type CatalogEntry, LINK_GATEWAY_CATALOG_ID, normalizeLinkGatewayPairingCode } from '@whombat/core';
import { externalEffect } from '../commit/scope';
import { connectionError, connectionFieldError } from '../connections/errors';
import type { ConnectionViewer } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import { ownerOnlyError } from '../domain/people-on-whombat';
import { thePerson } from '../domain/the-person';
import { actingAgentId } from '../managed/acting-assistant';
import type { Services } from '../services';
import { LinkGatewayControlFailure, linkGatewayControl } from './control';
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

const makeKeyPair = promisify(generateKeyPair);

/** Only the server can open a one-time USB offer. A normal authenticated report must still follow. */
export async function receivePixelPairing(
  services: Services,
  viewer: ConnectionViewer,
  lease: LinkGatewayService,
): Promise<string> {
  const owner = await thePerson(services.db, viewer.burrowId);
  if (
    !owner ||
    viewer.principal.kind !== 'person' ||
    viewer.principal.memberAccess !== null ||
    owner.memberAccess !== null ||
    owner.id !== viewer.principal.id ||
    owner.accountId !== viewer.accountId ||
    actingAgentId() !== null
  )
    throw ownerOnlyError('Only the owner can pair a Pixel over USB.');
  const { privateKey, publicKey } = await makeKeyPair('rsa', { modulusLength: 2048 });
  const public_key = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
  let wrapped: string;
  try {
    ({ wrapped } = await externalEffect(
      'link_gateway.pair',
      () => linkGatewayControl(lease.socketPath, 'pair', null, { public_key }),
      { idempotent: false },
    ));
  } catch (err) {
    if (!(err instanceof LinkGatewayControlFailure)) throw err;
    if (err.code === 'not_enabled')
      throw connectionError(
        'check_failed',
        {},
        'On the Pixel, tap Pair over USB in Link Gateway. Then connect here within two minutes.',
      );
    throw connectionError(
      'check_failed',
      {},
      'Check the USB cable and turn on Whombat over USB in Link Gateway 0.21.0 or later.',
    );
  }
  let bytes: Buffer | undefined;
  try {
    bytes = privateDecrypt({ key: privateKey, oaepHash: 'sha256' }, Buffer.from(wrapped, 'base64'));
    if (bytes.length === 16) return bytes.toString('hex');
  } catch {
    // Keep the crypto provider's diagnostics and the reply out of errors and logs.
  } finally {
    bytes?.fill(0);
  }
  throw connectionError(
    'check_failed',
    {},
    'Whombat couldn’t open the Pixel’s reply. Tap Pair over USB again on the Pixel.',
  );
}
