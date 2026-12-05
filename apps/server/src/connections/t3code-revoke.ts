import { outsideCommandScope } from '../commit/scope';
import type { Services } from '../services';
import { openConnectionSecret } from './crypto';
import { connectionFetch, pinOf } from './http';
import type { CatalogConnectionRow } from './types';

/**
 * Ends a T3 Code sign-in at T3 Code (`/oauth/mcp/revoke`, RFC 7009; best effort, never throws): the one a connection
 * replaces or loses. A link's sign-in stays while anyone uses it (docs/decisions/t3code.md), so a copy of an old
 * token must not keep it going.
 */
export async function revokeT3CodeSignIn(services: Services, row: CatalogConnectionRow): Promise<void> {
  try {
    const token = openConnectionSecret(services.custody, row.id, 'secret', row.secretEnc as string);
    await outsideCommandScope(() =>
      connectionFetch(
        services,
        new URL('/oauth/mcp/revoke', row.baseUrl).toString(),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ token, token_type_hint: 'access_token' }).toString(),
        },
        { effect: 'connections.revoke', ...pinOf(row) },
      ),
    );
  } catch {
    // Unreachable or refused: it ends by itself 30 days after its last use, or in T3 Code's Sharing & access. Sent
    // outside the request that replaced or removed it, which never waits for it.
  }
}
