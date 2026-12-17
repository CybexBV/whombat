/**
 * Reading the Link Gateway Pixel (docs/decisions/link-gateway.md): one `status` call to the box's USB phone service,
 * kept 15 seconds and shared by the page, its settings tab and the health pass. It only looks, and nothing it gives
 * back is the phone's own text, the secret or the daemon's words.
 */
import type { LinkGatewayStatus } from '@whombat/core';
import type { CatalogConnectionRow } from '../../../connections/types';
import { LinkGatewayControlFailure, type LinkGatewayFailureCode } from '../../../link-gateway/control';
import { linkGatewayFor, linkGatewaySecretOf } from '../../../link-gateway/service';
import type { Services } from '../../../services';
import { LIVE_CACHE_MS, latestRead } from '../read';

/** The Pixel's report, which the service has only while the phone answers. */
export type Report = NonNullable<LinkGatewayStatus['phone']['report']>;

export const LINK_GATEWAY_NAME = 'Link Gateway';
/** The Pixel's report is fresh for 15 s: a page reads it again after that. */
export const PAGE_TTL_MS = 15_000;

export const keyOf = (row: Pick<CatalogConnectionRow, 'id'>) => `link-gateway:${row.id}`;

/** Why the page has no reading: the control call's failure, or a connection without a code. */
export type LinkGatewayUnreadCode = LinkGatewayFailureCode | 'no_code';

/** A read that gave nothing. Its message is its code: never the secret, never the daemon's text. */
export class LinkGatewayUnread extends Error {
  override name = 'LinkGatewayUnread';
  constructor(readonly code: LinkGatewayUnreadCode) {
    super(`link gateway status: ${code}`);
  }
}

export const unreadOf = (err: unknown): LinkGatewayUnreadCode =>
  err instanceof LinkGatewayUnread ? err.code : 'unreachable';

/** The Pixel and the backup as the box's USB phone service sees them now. It only looks. */
export async function readLinkGateway(
  services: Services,
  row: CatalogConnectionRow,
): Promise<LinkGatewayStatus> {
  const secret = linkGatewaySecretOf(services, row);
  if (!secret) throw new LinkGatewayUnread('no_code');
  try {
    return await linkGatewayFor(services).control('status', secret, {});
  } catch (err) {
    throw new LinkGatewayUnread(err instanceof LinkGatewayControlFailure ? err.code : 'unreachable');
  }
}

// During a short computer session, refresh the countdown with the page's five-second poll.
export async function pageRead(services: Services, row: CatalogConnectionRow) {
  const read = (ttlMs: number) =>
    latestRead(services, keyOf(row), row, () => readLinkGateway(services, row), { ttlMs });
  const result = await read(PAGE_TTL_MS);
  return result.ok && result.value.adb && result.value.adb.session !== 'closed' && !result.refreshing
    ? read(LIVE_CACHE_MS)
    : result;
}
