/**
 * A touch before your passkeys change (session minor 146; Whombat docs/decisions/passkeys.md PK-15). Once an account has a
 * passkey for app.whombat.com on a Whombat, adding another one there, of whatever kind, first asks for a touch of one it
 * already has. So a device or a browser session in someone else's hands can't add a passkey of its own.
 *
 * - `passkey.confirm.begin {change}` (enrolled; ephemeral): what comes before the change (`ask`), and for a touch this
 *   session's nonce and its options.
 * - `passkey.confirm {nonce, response}` (enrolled; ephemeral): the touch. It counts for that one change, in that session,
 *   for `PASSKEY_CONFIRM_TTL_S`: the operation that makes the change uses it up.
 *
 * Removing a passkey never waits for anything: someone who lost theirs must be able to. Only when the account's last
 * passkey for app.whombat.com goes without a touch, the next one can be added `PASSKEY_WAIT_S` later (`passkey_wait`), and
 * the person's devices hear of it at once.
 */
import { canonicalJson, sha256Bytes } from '@whombat/core/audit';
import { Timestamp } from '@whombat/core/domain';
import { z } from 'zod';
import { base64urlEncode } from '../bytes.js';
import { PeerIdString } from './common.js';
import {
  PasskeyCredentialId,
  PasskeyNonce,
  WebAuthnAuthenticationResponse,
  WebAuthnRequestOptions,
} from './passkeys.js';

export const PASSKEY_CHANGE_PURPOSE = 'whombat-passkey-change/1';
/** How long a begin waits for its touch, and how long the touch then counts for its change. */
export const PASSKEY_CONFIRM_TTL_S = 300;
/** How long the next passkey waits once the last one for app.whombat.com was removed without a touch. */
export const PASSKEY_WAIT_S = 24 * 60 * 60;

/** What the touch says yes to: one more passkey, or removing exactly this one. */
export const PasskeyChange = z.discriminatedUnion('do', [
  z.strictObject({ do: z.literal('add') }),
  z.strictObject({ do: z.literal('remove'), id: PasskeyCredentialId }),
]);
export type PasskeyChange = z.infer<typeof PasskeyChange>;

/**
 * The touch's challenge: `SHA-256(utf8(canonicalJson({purpose: 'whombat-passkey-change/1', nonce, appliance, endpoint,
 * change})))`, `nonce` the Whombat's from `passkey.confirm.begin`, `appliance` its PeerId and `endpoint` the caller's
 * session PeerId. The device computes it itself from what it knows and never signs one it was only handed: a touch made
 * for another Whombat, another device or another change confirms nothing here. Throws on malformed input.
 */
export function passkeyChangeChallenge(input: {
  nonce: string;
  appliance: string;
  endpoint: string;
  change: PasskeyChange;
}): Uint8Array {
  const change = PasskeyChange.parse(input.change);
  return sha256Bytes(
    canonicalJson({
      purpose: PASSKEY_CHANGE_PURPOSE,
      nonce: PasskeyNonce.parse(input.nonce),
      appliance: PeerIdString.parse(input.appliance),
      endpoint: PeerIdString.parse(input.endpoint),
      change: change.do === 'add' ? { do: 'add' } : { do: 'remove', id: change.id },
    }),
  );
}

export function passkeyChangeChallengeBase64url(input: Parameters<typeof passkeyChangeChallenge>[0]): string {
  return base64urlEncode(passkeyChangeChallenge(input));
}

export const PasskeyConfirmBeginInput = z.strictObject({ change: PasskeyChange });

/**
 * What comes before the change:
 *
 * - `nothing`: go on.
 * - `touch`: one of `options` first (`nonce` and `options` are there), then `passkey.confirm`.
 * - `elsewhere`: a touch is needed and none of the account's passkeys works on this page. A passkey is added at
 *   app.whombat.com or in the app then; one can still be removed here, without a touch.
 * - `wait` (adding only): the last one was removed without a touch; from `until` a new one can be added.
 */
export const PasskeyConfirmBeginOutput = z.object({
  ask: z.enum(['nothing', 'touch', 'elsewhere', 'wait']),
  nonce: PasskeyNonce.nullable(),
  options: WebAuthnRequestOptions.nullable(),
  until: Timestamp.nullable(),
});
export type PasskeyConfirmBeginOutput = z.infer<typeof PasskeyConfirmBeginOutput>;

/** Every failed check is `passkey_invalid`; the begin is used up either way. */
export const PasskeyConfirmInput = z.strictObject({
  nonce: PasskeyNonce,
  response: WebAuthnAuthenticationResponse,
});
