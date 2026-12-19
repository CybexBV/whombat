/** Claim letters, invitation codes and box identity for the managed Home test world. */
import { PAIR_LETTERS_ALPHABET, PAIR_LETTERS_LENGTH } from '@whombat/home-api/v2';
import { deserializeIdentity, type Identity } from '@whombat/secure-channel';
import { decodeBase64, encodeBase64 } from '../homeBox/v2/tunnel-pipe';
import { randomBytes } from './fakeBoxIds';

/** Random letters from the Home box's alphabet, as its screen shows them. */
export function fakeWorldLetters(random: (n: number) => Uint8Array = randomBytes): string {
  return [...random(PAIR_LETTERS_LENGTH)]
    .map((b) => PAIR_LETTERS_ALPHABET[b % PAIR_LETTERS_ALPHABET.length])
    .join('');
}

export function base64url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return decodeBase64(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
}

/**
 * The Home box's key from its record's seed, the way libp2p keeps an Ed25519 key: the seed and its public key,
 * checked against each other when it is read. `publicKey` is the seed's, in hex.
 */
export function fakeWorldHomeIdentity(seed: string, publicKey: string): Identity {
  return deserializeIdentity(
    Uint8Array.from([0x08, 0x01, 0x12, 0x40, ...hexBytes(seed), ...hexBytes(publicKey)]),
  );
}
