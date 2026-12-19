/**
 * Connecting Google, Microsoft, and catalog OAuth accounts on a managed Whombat.
 * Pure return-URL parsing and tab-storage helpers live in `google-return.ts` so boot code does not import
 * `@whombat/core/contracts`.
 */
import {
  connectionCatalogEndpoints,
  connectionEndpoints,
  FinishConnectionOAuthResponse,
  FinishGoogleResponse,
} from '@whombat/core/contracts';
import type { ApplianceSession } from '../session/types';
import type { GoogleReturn } from './google-return';

export * from './google-return';

/**
 * Finishes the connect on the appliance (`connections.finishGoogle`) and answers the path to go to. `here`: this page's
 * origin. A catalog sign-in started on the hosted app comes back to the Whombat's own page; given `here`, the answer
 * is then the full address on the hosted app (`returnUrl`), so the person ends where they started.
 */
export async function finishGoogleConnection(
  session: ApplianceSession,
  back: GoogleReturn,
  here?: string,
): Promise<string> {
  if (!back.state) throw new Error('Google sent no state');
  if (back.provider === 'connection') {
    const r = await session.call(connectionCatalogEndpoints.finishOAuth, {
      params: {},
      query: {},
      body: {
        state: back.state,
        ...(back.code ? { code: back.code } : {}),
        ...(back.error ? { error: back.error } : {}),
        ...(back.iss ? { iss: back.iss } : {}),
      },
    });
    if (r.status < 200 || r.status >= 300) throw new Error(`connections.finishOAuth answered ${r.status}`);
    const done = FinishConnectionOAuthResponse.parse(r.body);
    if (here && done.returnUrl && new URL(done.returnUrl).origin !== here) return done.returnUrl;
    return done.returnPath;
  }
  const r = await session.call(
    back.provider === 'microsoft' ? connectionEndpoints.finishMicrosoft : connectionEndpoints.finishGoogle,
    {
      params: {},
      query: {},
      body: {
        state: back.state,
        ...(back.code ? { code: back.code } : {}),
        ...(back.error ? { error: back.error } : {}),
      },
    },
  );
  if (r.status < 200 || r.status >= 300) throw new Error(`connections.finishGoogle answered ${r.status}`);
  return FinishGoogleResponse.parse(r.body).returnPath;
}
