/**
 * Person's app joining a Home box in Home API 2 (docs/decisions/home.md):
 * - By the six letters on the Home box's screen (claim, second person waiting for owner's yes, or owner recovery), or
 * - By an owner's invite from anywhere (`join_invite`).
 *
 * Runs over any `HomeSealedPipe` (a `letters` tunnel through a Whombat, a direct LAN connection on the phone, or the
 * Home box's own Link). The app uses its own Home identity and optionally names a Whombat as its link
 * (`JoinLink`). Pure JS (`@whombat/protocol/claim` + `@noble/hashes`) so browsers, phones, and Node run identically.
 */
import { hkdf } from '@noble/hashes/hkdf.js';
import { hmac } from '@noble/hashes/hmac.js';
import { sha512 } from '@noble/hashes/sha2.js';
import {
  HOME_API,
  HOME_JOIN_CONFIRM_INFO,
  HOME_JOIN_ROLES,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_FRAME_MAX_BYTES,
  type HomeApiVersion,
  HomeClaimSecret,
  homeJoinCpaceInputs,
  homeOpenRouteSpoken,
  JOIN_START,
  JoinFrame,
  type JoinRefused,
  type JoinState,
  joinStep,
  PAIR_CPACE_SUITE,
  type PairLetters,
  type PeerIdString,
  type Version,
} from '@whombat/home-api/v2';
import { cpaceInitiatorFinish, cpaceInitiatorStart } from '@whombat/protocol/claim';
import {
  type Identity,
  type InitiatorOptions,
  openInitiator,
  openPairingInitiator,
  type SecureConnection,
} from '@whombat/secure-channel';
import type { HomeSealedPipe } from './session';
import { decodeBase64, encodeBase64, pipeByteStream } from './tunnel-pipe';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const CONFIRM_INFO = encoder.encode(HOME_JOIN_CONFIRM_INFO);
const JOINER_ROLE = encoder.encode(HOME_JOIN_ROLES.joiner);
const HOME_BOX_ROLE = encoder.encode(HOME_JOIN_ROLES.homeBox);
const CONFIRM_TAG_BYTES = 32;

function toBase64Url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(text: string, expectedBytes: number): Uint8Array {
  const padded = text.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (text.length % 4)) % 4);
  const bytes = decodeBase64(padded);
  if (bytes.byteLength !== expectedBytes) {
    throw new Error(`Expected ${expectedBytes} bytes in base64url, got ${bytes.byteLength}`);
  }
  return bytes;
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export interface HomeJoinConfirmTags {
  readonly joiner: string;
  readonly homeBox: string;
}

/** Derives Home API 2 CPace key-confirmation tags (`whombat-home-join-confirm/2`). */
export function deriveHomeJoinConfirmTags(isk: Uint8Array, transcript: Uint8Array): HomeJoinConfirmTags {
  const key = hkdf(sha512, isk, undefined, CONFIRM_INFO, 64);
  const tag = (role: Uint8Array) => {
    const msg = new Uint8Array(role.byteLength + transcript.byteLength);
    msg.set(role, 0);
    msg.set(transcript, role.byteLength);
    return toBase64Url(hmac(sha512, key, msg).subarray(0, CONFIRM_TAG_BYTES));
  };
  return {
    joiner: tag(JOINER_ROLE),
    homeBox: tag(HOME_BOX_ROLE),
  };
}

export type JoinByLettersOutcome =
  | {
      readonly ok: true;
      readonly homeBoxPeerId: PeerIdString;
      readonly homeBoxVersion: Version;
      readonly homeBoxApi: HomeApiVersion;
      readonly homeBoxName: string;
      readonly done: Extract<JoinFrame, { t: 'join_done' }>;
    }
  | {
      readonly ok: 'waiting';
      readonly homeBoxPeerId: PeerIdString;
      readonly homeBoxVersion: Version;
      readonly homeBoxApi: HomeApiVersion;
      readonly homeBoxName: string;
      readonly waiting: Extract<JoinFrame, { t: 'join_waiting' }>;
    }
  | {
      readonly ok: false;
      readonly refused:
        | JoinRefused
        | Extract<JoinFrame, { t: 'pair_refused' }>
        | { readonly reason: 'bad_confirm' };
    };

async function recvJoinFrame(ch: SecureConnection, timeoutMs: number): Promise<JoinFrame> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const raw = await Promise.race([
      ch.receive(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Join channel timed out')), timeoutMs);
      }),
    ]);
    if (raw === null) throw new Error('Join channel closed unexpectedly');
    return JoinFrame.parse(JSON.parse(decoder.decode(raw)));
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function sendJoinFrame(ch: SecureConnection, frame: JoinFrame): Promise<void> {
  await ch.send(encoder.encode(JSON.stringify(JoinFrame.parse(frame))));
}

export interface JoinLinkInput {
  readonly key: PeerIdString;
  readonly device: string;
}

/** Runs the person's app side of Home API 2 joining by the six letters (claim, join, or owner recovery). */
export async function joinHomeBoxOverPipe(params: {
  readonly pipe: HomeSealedPipe;
  readonly appIdentity: Identity;
  readonly letters: PairLetters;
  readonly name: string;
  readonly joiner: { readonly kind: 'phone' | 'browser'; readonly device: string };
  readonly link?: JoinLinkInput | null;
  readonly as?: 'join' | 'recover';
  readonly recoveryCode?: string;
  /** Six-letter claim secret for claiming an unclaimed Home box over the open route (Home API 2.45+). */
  readonly claim?: string;
  readonly expectedHomeBoxPeerId?: PeerIdString;
  readonly expectedFingerprintPrefix?: string;
  readonly api?: HomeApiVersion;
  readonly handshakeTimeoutMs?: number;
  readonly waitTimeoutMs?: number;
  readonly randomBytes?: (n: number) => Uint8Array;
  readonly crypto?: InitiatorOptions['crypto'];
  /**
   * The join waits for the owner's yes. `box` is the Home box as the letters proved it, so the app can have the Whombat it
   * named open the link while it waits (`boxes.add`).
   */
  readonly onWaiting?: (
    frame: Extract<JoinFrame, { t: 'join_waiting' }>,
    box: { readonly homeBoxPeerId: PeerIdString; readonly homeBoxName: string },
  ) => void;
  readonly stopOnWaiting?: boolean;
}): Promise<JoinByLettersOutcome> {
  const api = params.api ?? HOME_API;
  const timeout = params.handshakeTimeoutMs ?? 10_000;
  const random =
    params.randomBytes ??
    ((n: number) => {
      const b = new Uint8Array(n);
      crypto.getRandomValues(b);
      return b;
    });

  const channel = params.expectedHomeBoxPeerId
    ? await openInitiator({
        stream: pipeByteStream(params.pipe),
        identity: params.appIdentity,
        expectedAppliancePeerId: params.expectedHomeBoxPeerId,
        prologue: HOME_LETTERS_PROLOGUE,
        limits: { handshakeTimeoutMs: timeout, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
        ...(params.crypto ? { crypto: params.crypto } : {}),
      })
    : await openPairingInitiator({
        stream: pipeByteStream(params.pipe),
        identity: params.appIdentity,
        prologue: HOME_LETTERS_PROLOGUE,
        ...(params.expectedFingerprintPrefix
          ? { expectedFingerprintPrefix: params.expectedFingerprintPrefix }
          : {}),
        limits: { handshakeTimeoutMs: timeout, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
        ...(params.crypto ? { crypto: params.crypto } : {}),
      });

  let state: JoinState = JOIN_START;
  const step = (from: 'home_box' | 'joiner', frame: JoinFrame) => {
    const next = joinStep(state, from, frame);
    if (!next) throw new Error(`Join protocol order violation: ${from} sent ${frame.t} in ${state.at}`);
    state = next;
  };

  try {
    const ready = await recvJoinFrame(channel, timeout);
    step('home_box', ready);
    if (ready.t === 'join_refused' || ready.t === 'pair_refused') {
      return { ok: false, refused: ready };
    }
    if (ready.t !== 'pair_ready') throw new Error(`Expected pair_ready, got ${ready.t}`);

    const homeBoxPeerId = channel.remotePeerId as PeerIdString;
    const cpaceInputs = homeJoinCpaceInputs({
      letters: params.letters,
      homeBoxPeerId,
      joinerPeerId: params.appIdentity.peerId as PeerIdString,
      pairId: ready.pairId,
    });
    const cpaceState = cpaceInitiatorStart(cpaceInputs, random);

    const claim =
      !ready.claimed &&
      homeOpenRouteSpoken(api) &&
      homeOpenRouteSpoken(ready.api) &&
      params.claim &&
      HomeClaimSecret.safeParse(params.claim).success
        ? params.claim
        : undefined;
    const startFrame: JoinFrame = {
      t: 'join_start',
      api,
      suite: PAIR_CPACE_SUITE,
      share: toBase64Url(cpaceState.share),
      as: params.as ?? 'join',
      name: params.name,
      joiner: params.joiner,
      link: params.link ?? null,
      ...(claim ? { claim } : {}),
    };
    step('joiner', startFrame);
    await sendJoinFrame(channel, startFrame);

    const share = await recvJoinFrame(channel, timeout);
    step('home_box', share);
    if (share.t === 'join_refused' || share.t === 'pair_refused') {
      return { ok: false, refused: share };
    }
    if (share.t !== 'join_share') throw new Error(`Expected join_share, got ${share.t}`);

    const finished = cpaceInitiatorFinish(cpaceState, fromBase64Url(share.share, 32));
    const tags = deriveHomeJoinConfirmTags(finished.isk, finished.transcript);
    const confirmFrame: JoinFrame = { t: 'join_confirm', confirm: tags.joiner };
    step('joiner', confirmFrame);
    await sendJoinFrame(channel, confirmFrame);

    const proved = await recvJoinFrame(channel, timeout);
    step('home_box', proved);
    if (proved.t === 'join_refused' || proved.t === 'pair_refused') {
      return { ok: false, refused: proved };
    }
    if (proved.t !== 'join_proved') throw new Error(`Expected join_proved, got ${proved.t}`);
    if (!constantTimeEqual(tags.homeBox, proved.confirm)) {
      return { ok: false, refused: { reason: 'bad_confirm' } };
    }

    if ((params.as ?? 'join') === 'recover') {
      if (!params.recoveryCode) throw new Error('recoveryCode is required for owner recovery');
      const recFrame: JoinFrame = { t: 'join_recover', recoveryCode: params.recoveryCode };
      step('joiner', recFrame);
      await sendJoinFrame(channel, recFrame);
    }

    const next = await recvJoinFrame(channel, timeout);
    step('home_box', next);
    if (next.t === 'join_refused' || next.t === 'pair_refused') {
      return { ok: false, refused: next };
    }
    if (next.t === 'join_done') {
      return {
        ok: true,
        homeBoxPeerId,
        homeBoxVersion: proved.homeBox.version,
        homeBoxApi: proved.homeBox.api,
        homeBoxName: proved.homeBox.name,
        done: next,
      };
    }
    if (next.t === 'join_waiting') {
      params.onWaiting?.(next, { homeBoxPeerId, homeBoxName: proved.homeBox.name });
      if (params.stopOnWaiting) {
        return {
          ok: 'waiting',
          homeBoxPeerId,
          homeBoxVersion: proved.homeBox.version,
          homeBoxApi: proved.homeBox.api,
          homeBoxName: proved.homeBox.name,
          waiting: next,
        };
      }
      const finalFrame = await recvJoinFrame(channel, params.waitTimeoutMs ?? 30_000);
      step('home_box', finalFrame);
      if (finalFrame.t === 'join_refused' || finalFrame.t === 'pair_refused') {
        return { ok: false, refused: finalFrame };
      }
      if (finalFrame.t !== 'join_done') throw new Error(`Expected join_done, got ${finalFrame.t}`);
      return {
        ok: true,
        homeBoxPeerId,
        homeBoxVersion: proved.homeBox.version,
        homeBoxApi: proved.homeBox.api,
        homeBoxName: proved.homeBox.name,
        done: finalFrame,
      };
    }
    throw new Error(`Unexpected frame after join_proved: ${next.t}`);
  } finally {
    await channel.close().catch(() => channel.abort(new Error('Join finished')));
    await params.pipe.close().catch(() => {});
  }
}

/** Runs the person's app side of joining a Home box by an owner's invite (`join_invite`). */
export async function joinHomeBoxByInviteOverPipe(params: {
  readonly pipe: HomeSealedPipe;
  readonly appIdentity: Identity;
  readonly expectedHomeBoxPeerId: PeerIdString;
  readonly code: string;
  readonly joiner: { readonly kind: 'phone' | 'browser'; readonly device: string };
  readonly link?: JoinLinkInput | null;
  readonly api?: HomeApiVersion;
  readonly handshakeTimeoutMs?: number;
  readonly crypto?: InitiatorOptions['crypto'];
}): Promise<
  | { readonly ok: true; readonly done: Extract<JoinFrame, { t: 'join_done' }> }
  | { readonly ok: false; readonly refused: JoinRefused | Extract<JoinFrame, { t: 'pair_refused' }> }
> {
  const api = params.api ?? HOME_API;
  const timeout = params.handshakeTimeoutMs ?? 10_000;

  // Pin the Home box's key from the invite before sending the invite code.
  const channel = await openInitiator({
    stream: pipeByteStream(params.pipe),
    identity: params.appIdentity,
    expectedAppliancePeerId: params.expectedHomeBoxPeerId,
    prologue: HOME_LETTERS_PROLOGUE,
    limits: { handshakeTimeoutMs: timeout, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES },
    ...(params.crypto ? { crypto: params.crypto } : {}),
  });

  let state: JoinState = JOIN_START;
  const step = (from: 'home_box' | 'joiner', frame: JoinFrame) => {
    const next = joinStep(state, from, frame);
    if (!next) throw new Error(`Join protocol order violation: ${from} sent ${frame.t} in ${state.at}`);
    state = next;
  };

  try {
    const ready = await recvJoinFrame(channel, timeout);
    step('home_box', ready);
    if (ready.t === 'join_refused' || ready.t === 'pair_refused') {
      return { ok: false, refused: ready };
    }
    if (ready.t !== 'pair_ready') throw new Error(`Expected pair_ready, got ${ready.t}`);

    const inviteFrame: JoinFrame = {
      t: 'join_invite',
      api,
      code: params.code,
      joiner: params.joiner,
      link: params.link ?? null,
    };
    step('joiner', inviteFrame);
    await sendJoinFrame(channel, inviteFrame);

    const reply = await recvJoinFrame(channel, timeout);
    step('home_box', reply);
    if (reply.t === 'join_refused' || reply.t === 'pair_refused') {
      return { ok: false, refused: reply };
    }
    if (reply.t !== 'join_done') throw new Error(`Expected join_done, got ${reply.t}`);
    return { ok: true, done: reply };
  } finally {
    await channel.close().catch(() => channel.abort(new Error('Join finished')));
    await params.pipe.close().catch(() => {});
  }
}
