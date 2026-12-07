/**
 * Whombat (initiator) side of `CPACE-RISTR255-SHA512` key confirmation for pairing with a Home box
 * (docs/decisions/home.md). Uses `@whombat/protocol/claim` for the CPace curve exchange and Node's
 * native HKDF-SHA512 / HMAC-SHA512 for confirmation tags.
 */
import { createHmac, hkdfSync, randomBytes as nodeRandomBytes, timingSafeEqual } from 'node:crypto';
import {
  HOME_PAIR_CONFIRM_INFO,
  HOME_PAIR_ROLES,
  homePairCpaceInputs,
  PAIR_CONFIRM_TAG_BYTES,
  type PairId,
  type PairLetters,
  type PeerIdString,
} from '@whombat/home-api';
import { HOME_JOIN_CONFIRM_INFO, HOME_JOIN_ROLES, homeJoinCpaceInputs } from '@whombat/home-api/v2';
import { cpaceInitiatorFinish, cpaceInitiatorStart, cpaceResponderRespond } from '@whombat/protocol/claim';

const CONFIRM_INFO_BYTES = Buffer.from(HOME_PAIR_CONFIRM_INFO, 'utf8');
const WHOMBAT_ROLE_BYTES = Buffer.from(HOME_PAIR_ROLES.whombat, 'utf8');
const HOME_BOX_ROLE_BYTES = Buffer.from(HOME_PAIR_ROLES.homeBox, 'utf8');
const JOIN_CONFIRM_INFO_BYTES = Buffer.from(HOME_JOIN_CONFIRM_INFO, 'utf8');
const JOINER_ROLE_BYTES = Buffer.from(HOME_JOIN_ROLES.joiner, 'utf8');
const JOIN_HOME_BOX_ROLE_BYTES = Buffer.from(HOME_JOIN_ROLES.homeBox, 'utf8');

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url');
}

function fromBase64Url(encoded: string, expectedBytes: number): Uint8Array {
  const buf = Buffer.from(encoded, 'base64url');
  if (buf.byteLength !== expectedBytes || buf.toString('base64url') !== encoded) {
    throw new Error(`Invalid base64url value (expected ${expectedBytes} bytes)`);
  }
  return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
}

export interface HomePairConfirmTags {
  readonly whombat: string;
  readonly homeBox: string;
}

/** Derives both 32-byte base64url key-confirmation tags from CPace ISK and transcript. */
export function deriveHomePairConfirmTags(isk: Uint8Array, transcript: Uint8Array): HomePairConfirmTags {
  const key = Buffer.from(hkdfSync('sha512', isk, Buffer.alloc(0), CONFIRM_INFO_BYTES, 64));
  const whombatTag = createHmac('sha512', key)
    .update(WHOMBAT_ROLE_BYTES)
    .update(transcript)
    .digest()
    .subarray(0, PAIR_CONFIRM_TAG_BYTES);
  const homeBoxTag = createHmac('sha512', key)
    .update(HOME_BOX_ROLE_BYTES)
    .update(transcript)
    .digest()
    .subarray(0, PAIR_CONFIRM_TAG_BYTES);
  return {
    whombat: whombatTag.toString('base64url'),
    homeBox: homeBoxTag.toString('base64url'),
  };
}

/** Constant-time comparison of two base64url confirmation tags. */
export function homePairConfirmEqual(expected: string, actual: string): boolean {
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(actual, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export interface HomePairInitiator {
  readonly share: string;
  finish(homeBoxShare: string): HomePairConfirmTags;
}

/** Starts Whombat's initiator side of CPace for one pairing channel. */
export function startHomePairInitiator(
  params: {
    readonly letters: PairLetters;
    readonly homeBoxPeerId: PeerIdString;
    readonly whombatPeerId: PeerIdString;
    readonly pairId: PairId;
  },
  randomBytes?: (n: number) => Uint8Array,
): HomePairInitiator {
  const inputs = homePairCpaceInputs(params);
  const state = cpaceInitiatorStart(inputs, randomBytes ?? ((n) => new Uint8Array(nodeRandomBytes(n))));
  return {
    share: toBase64Url(state.share),
    finish(homeBoxShare: string): HomePairConfirmTags {
      const peerBytes = fromBase64Url(homeBoxShare, 32);
      const finished = cpaceInitiatorFinish(state, peerBytes);
      return deriveHomePairConfirmTags(finished.isk, finished.transcript);
    },
  };
}

export interface HomeJoinConfirmTags {
  readonly joiner: string;
  readonly homeBox: string;
}

/** Derives Home API 2 CPace key-confirmation tags (`whombat-home-join-confirm/2`). */
export function deriveHomeJoinConfirmTags(isk: Uint8Array, transcript: Uint8Array): HomeJoinConfirmTags {
  const key = Buffer.from(hkdfSync('sha512', isk, Buffer.alloc(0), JOIN_CONFIRM_INFO_BYTES, 64));
  const joinerTag = createHmac('sha512', key)
    .update(JOINER_ROLE_BYTES)
    .update(transcript)
    .digest()
    .subarray(0, PAIR_CONFIRM_TAG_BYTES);
  const homeBoxTag = createHmac('sha512', key)
    .update(JOIN_HOME_BOX_ROLE_BYTES)
    .update(transcript)
    .digest()
    .subarray(0, PAIR_CONFIRM_TAG_BYTES);
  return {
    joiner: joinerTag.toString('base64url'),
    homeBox: homeBoxTag.toString('base64url'),
  };
}

/** Responder side of Home API 2 CPace (used by the in-process fake Home box in tests). */
export function respondHomeJoinCpace(
  params: {
    readonly letters: PairLetters;
    readonly homeBoxPeerId: PeerIdString;
    readonly joinerPeerId: PeerIdString;
    readonly pairId: PairId;
    readonly joinerShare: string;
  },
  randomBytes?: (n: number) => Uint8Array,
): { readonly share: string; readonly tags: HomeJoinConfirmTags } {
  const inputs = homeJoinCpaceInputs(params);
  const peerBytes = fromBase64Url(params.joinerShare, 32);
  const resp = cpaceResponderRespond(
    inputs,
    peerBytes,
    randomBytes ?? ((n) => new Uint8Array(nodeRandomBytes(n))),
  );
  return {
    share: toBase64Url(resp.share),
    tags: deriveHomeJoinConfirmTags(resp.isk, resp.transcript),
  };
}
