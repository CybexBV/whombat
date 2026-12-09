/**
 * Your passkey on a Home box (Whombat docs/decisions/home.md, “Your passkey on a Home box”): the bits a Home session
 * needs for it. A passkey touch names one key of the app's; the app's Home key is never its Whombat key, so a touch made
 * for the Whombat key (at the account, or linking Whombats and Home boxes together) counts on a Home box only with that
 * key's signature over this session (`homePasskeyEndpointMessage`). Pure: web, phone and Node alike.
 */
import {
  homePasskeyChallenge,
  homePasskeyEndpointMessage,
  type PasskeyEndpoint,
  type PeerIdString,
} from '@whombat/home-api/v2';
import { base64urlEncode } from '@whombat/protocol';
import type { Identity } from '@whombat/secure-channel';
import type { HomePasskeyContext } from './app-session';

/** The proof that this app holds `endpoint` (its Whombat key), for the Home session `ctx`. */
export async function homePasskeyEndpointOf(
  ctx: HomePasskeyContext | { homeBoxPeerId: string; appPeerId: string; nonce: string },
  endpoint: Pick<Identity, 'peerId' | 'privateKey'>,
): Promise<PasskeyEndpoint> {
  const message = homePasskeyEndpointMessage({
    homeBoxPeerId: ctx.homeBoxPeerId,
    appPeerId: ctx.appPeerId,
    nonce: ctx.nonce,
    endpoint: endpoint.peerId,
  });
  const signature = await endpoint.privateKey.sign(message);
  return { peerId: endpoint.peerId as PeerIdString, proof: base64urlEncode(signature) };
}

/** The challenge of a sign-in at home with nobody else (`homePasskeyChallenge`), as WebAuthn takes it. */
export function homePasskeyChallengeBase64url(ctx: {
  homeBoxPeerId: string;
  appPeerId: string;
  nonce: string;
}): string {
  return base64urlEncode(homePasskeyChallenge(ctx));
}
