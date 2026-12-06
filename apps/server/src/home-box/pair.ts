/**
 * Whombat (initiator) side of Home box pairing (docs/decisions/home.md): opens Whombat's secure
 * channel (Noise XX, Ed25519) with prologue `whombat-home-pair/1`, checks that the peer's key
 * matches the chosen box handle, runs `CPACE-RISTR255-SHA512` with key confirmation, and returns
 * the Home box's verified identity only after the Home box proves the letters back.
 */
import {
  type BoxHandle,
  type Fingerprint,
  HOME_API,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_PAIR_PROLOGUE,
  type HomeApiVersion,
  homeApiAgreement,
  PAIR_CPACE_SUITE,
  PairFrame,
  type PairLetters,
  PeerIdString,
  type Version,
  type WhoMustUpdate,
} from '@whombat/home-api';
import {
  fingerprint,
  type Identity,
  openPairingInitiator,
  type SecureConnection,
  VersionMismatchError,
} from '@whombat/secure-channel';
import { nodeNoiseCrypto } from '@whombat/secure-channel/node';
import { homePairConfirmEqual, startHomePairInitiator } from './cpace';
import { connectTcpSocket, socketByteStream } from './socket-stream';
import { boxHandleFromFingerprint } from './store';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export type PairWithHomeBoxOutcome =
  | {
      readonly ok: true;
      readonly homeBoxKey: PeerIdString;
      readonly homeBoxFingerprint: Fingerprint;
      readonly homeBoxVersion: Version;
      readonly homeBoxApi: HomeApiVersion;
    }
  | {
      readonly ok: false;
      readonly reason:
        | 'no_box_waiting'
        | 'wrong_letters'
        | 'too_many_tries'
        | 'already_paired'
        | 'unsupported_version';
      readonly until?: string;
      readonly homeBoxApi?: HomeApiVersion;
      readonly whoMustUpdate?: WhoMustUpdate;
    };

export interface PairWithHomeBoxParams {
  readonly address: string;
  readonly port: number;
  readonly expectedBoxHandle: BoxHandle;
  readonly letters: PairLetters;
  readonly whombatIdentity: Identity;
  readonly ownApi?: HomeApiVersion;
  readonly connectTimeoutMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly frameTimeoutMs?: number;
  readonly randomBytes?: (n: number) => Uint8Array;
}

async function sendJson(channel: SecureConnection, payload: unknown): Promise<void> {
  const bytes = encoder.encode(JSON.stringify(payload));
  if (bytes.byteLength > HOME_LINK_FRAME_MAX_BYTES) {
    throw new Error(`Pairing frame exceeds ${HOME_LINK_FRAME_MAX_BYTES} bytes`);
  }
  await channel.send(bytes);
}

async function receiveJson(channel: SecureConnection, timeoutMs: number): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const raw = await Promise.race([
      channel.receive(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('Pairing frame timed out')), timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (raw === null) throw new Error('Pairing channel closed before reply');
    if (raw.byteLength > HOME_LINK_FRAME_MAX_BYTES) {
      throw new Error(`Pairing frame exceeds ${HOME_LINK_FRAME_MAX_BYTES} bytes`);
    }
    return JSON.parse(decoder.decode(raw));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function mapRefused(frame: Extract<PairFrame, { t: 'pair_refused' }>): PairWithHomeBoxOutcome {
  switch (frame.reason) {
    case 'wrong_letters':
      return { ok: false, reason: 'wrong_letters' };
    case 'already_paired':
      return { ok: false, reason: 'already_paired' };
    case 'too_many_tries':
      return { ok: false, reason: 'too_many_tries', until: frame.until };
    case 'unsupported_version':
      return {
        ok: false,
        reason: 'unsupported_version',
        homeBoxApi: frame.api,
        whoMustUpdate: frame.whoMustUpdate,
      };
  }
}

/** Runs one complete pairing attempt against a waiting Home box over LAN TCP. */
export async function pairWithHomeBox(params: PairWithHomeBoxParams): Promise<PairWithHomeBoxOutcome> {
  const ownApi = params.ownApi ?? HOME_API;
  const connectTimeoutMs = params.connectTimeoutMs ?? 5_000;
  const handshakeTimeoutMs = params.handshakeTimeoutMs ?? 10_000;
  const frameTimeoutMs = params.frameTimeoutMs ?? 15_000;

  let channel: SecureConnection;
  try {
    const socket = await connectTcpSocket(params.address, params.port, connectTimeoutMs);
    channel = await openPairingInitiator({
      stream: socketByteStream(socket),
      identity: params.whombatIdentity,
      prologue: HOME_PAIR_PROLOGUE,
      expectedFingerprintPrefix: params.expectedBoxHandle,
      limits: {
        handshakeTimeoutMs,
        maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES,
      },
      crypto: nodeNoiseCrypto,
    });
  } catch (err) {
    if (err instanceof VersionMismatchError) {
      // A paired Home box switches its listener to `whombat-home-link/1`, which fails the pairing prologue.
      return { ok: false, reason: 'already_paired' };
    }
    return { ok: false, reason: 'no_box_waiting' };
  }

  try {
    const remotePeerIdParsed = PeerIdString.safeParse(channel.remotePeerId);
    if (!remotePeerIdParsed.success) {
      channel.abort(new Error('Remote peer id is not a valid Ed25519 peer id'));
      return { ok: false, reason: 'no_box_waiting' };
    }
    const homeBoxKey = remotePeerIdParsed.data;
    const homeBoxFingerprint = fingerprint(homeBoxKey);
    const actualHandle = boxHandleFromFingerprint(homeBoxFingerprint);
    if (actualHandle !== params.expectedBoxHandle) {
      channel.abort(new Error('Home box key does not match the chosen box handle'));
      return { ok: false, reason: 'no_box_waiting' };
    }

    const first = PairFrame.parse(await receiveJson(channel, frameTimeoutMs));
    if (first.t === 'pair_refused') {
      await channel.close().catch(() => {});
      return mapRefused(first);
    }
    if (first.t !== 'pair_ready') {
      channel.abort(new Error(`Expected pair_ready, got ${first.t}`));
      return { ok: false, reason: 'no_box_waiting' };
    }

    const agreement = homeApiAgreement(ownApi, first.api);
    if (!agreement.ok) {
      await channel.close().catch(() => {});
      return {
        ok: false,
        reason: 'unsupported_version',
        homeBoxApi: first.api,
        whoMustUpdate: agreement.whoMustUpdate,
      };
    }

    const initiator = startHomePairInitiator(
      {
        letters: params.letters,
        homeBoxPeerId: homeBoxKey,
        whombatPeerId: PeerIdString.parse(params.whombatIdentity.peerId),
        pairId: first.pairId,
      },
      params.randomBytes,
    );

    await sendJson(
      channel,
      PairFrame.parse({
        t: 'pair_start',
        api: ownApi,
        suite: PAIR_CPACE_SUITE,
        share: initiator.share,
      }),
    );

    const shareFrame = PairFrame.parse(await receiveJson(channel, frameTimeoutMs));
    if (shareFrame.t === 'pair_refused') {
      await channel.close().catch(() => {});
      return mapRefused(shareFrame);
    }
    if (shareFrame.t !== 'pair_share') {
      channel.abort(new Error(`Expected pair_share, got ${shareFrame.t}`));
      return { ok: false, reason: 'wrong_letters' };
    }

    const tags = initiator.finish(shareFrame.share);
    await sendJson(channel, PairFrame.parse({ t: 'pair_confirm', confirm: tags.whombat }));

    const doneFrame = PairFrame.parse(await receiveJson(channel, frameTimeoutMs));
    if (doneFrame.t === 'pair_refused') {
      await channel.close().catch(() => {});
      return mapRefused(doneFrame);
    }
    if (doneFrame.t !== 'pair_done') {
      channel.abort(new Error(`Expected pair_done, got ${doneFrame.t}`));
      return { ok: false, reason: 'wrong_letters' };
    }

    if (!homePairConfirmEqual(tags.homeBox, doneFrame.confirm)) {
      channel.abort(new Error('Home box key confirmation tag did not match'));
      return { ok: false, reason: 'wrong_letters' };
    }

    await channel.close().catch(() => {});
    return {
      ok: true,
      homeBoxKey,
      homeBoxFingerprint,
      homeBoxVersion: doneFrame.homeBox.version,
      homeBoxApi: doneFrame.homeBox.api,
    };
  } catch {
    channel.abort(new Error('Pairing exchange failed'));
    return { ok: false, reason: 'no_box_waiting' };
  }
}
