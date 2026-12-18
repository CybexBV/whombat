/**
 * Adding a Whombat Home box directly from the apps (docs/decisions/home.md): every Home box works independently,
 * claimed or joined directly over its own Link (`wss://<host>/letters?claim=<secret>` or `/letters`) or on the home
 * Wi-Fi (`ws://<ip>:4792/letters`). Zero Whombat Appliances sit in the middle or link to it.
 */
import {
  type HomeError,
  type HomeInvite,
  type HomeRole,
  JOIN_WAIT_SECONDS,
  type JoinRefused,
  type LinkedBox,
  type PairLetters,
  type PeerIdString,
  shortFingerprint,
} from '@whombat/home-api/v2';
import {
  fingerprint,
  type Identity,
  type InitiatorOptions,
  type WebSocketLike,
} from '@whombat/secure-channel';
import { joinHomeBoxByInviteOverPipe, joinHomeBoxOverPipe } from '../homeBox/v2/join';
import type { HomeSealedPipe } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { RelaySocketFactory } from '../session/connector';
import type { OpenRelayMemory } from '../session/open';
import {
  type HomeOwnLinkTarget,
  type OpenHomeNetworkLettersOptions,
  openHomeNetworkLettersPipe,
  openHomeOwnLinkPipe,
} from './routes';

/** What the joiner reads out to the owner: the short fingerprint of the app's own key for Home. */
export function joinCodeOf(identity: Pick<Identity, 'peerId'>): string {
  return shortFingerprint(fingerprint(identity.peerId) as never);
}

/** A refusal on the letters channel as Home API 2's error, for one way of saying it. */
export function joinRefusalError(refused: JoinRefused | { reason: string; [k: string]: unknown }): HomeError {
  const r = refused as {
    reason: string;
    until?: string;
    problem?: string;
    what?: string;
    whoMustUpdate?: string;
  };
  switch (r.reason) {
    case 'wrong_letters':
      return { code: 'wrong_letters' };
    case 'too_many_tries':
      return { code: 'too_many_tries', until: r.until as string };
    case 'already_joined':
      return { code: 'already_joined' };
    case 'not_approved':
      return { code: 'not_approved' };
    case 'invite':
      return { code: 'invite', problem: r.problem as 'unknown' };
    case 'full':
      return { code: 'full', what: r.what as 'people' };
    case 'wrong_recovery_code':
      return { code: 'wrong_recovery_code' };
    case 'unsupported_version':
      return {
        code: 'unsupported_version',
        homeBox: { major: 1, minor: 0 },
        whoMustUpdate: r.whoMustUpdate as 'whombat',
      };
    default:
      return { code: 'wrong_letters' };
  }
}

export type JoinThroughOutcome =
  /** On the Home box: its key and name, and who the person is there. */
  | {
      ok: true;
      box: PeerIdString;
      fingerprint: string;
      home: string;
      person: string;
      you: string;
      role: HomeRole;
      linked: LinkedBox | null;
    }
  /** The owner hasn't said yes yet: it stays waiting. */
  | { ok: 'waiting'; box: PeerIdString; fingerprint: string; home: string; until: string }
  | { ok: false; error: HomeError };

export type InviteThroughOutcome =
  | { ok: true; box: PeerIdString; person: string; you: string; role: HomeRole; linked: LinkedBox | null }
  | { ok: false; error: HomeError };

/** A refusal as the Home box said it, else out of reach (a connection that went away). */
function unreachableError(error: unknown): HomeError {
  return error instanceof HomeBoxV2Error
    ? error.error
    : { code: 'unreachable', since: new Date().toISOString() };
}

function watchAbort(pipe: HomeSealedPipe, signal: AbortSignal | undefined): () => void {
  if (!signal) return () => {};
  const stop = () => void pipe.close().catch(() => {});
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop);
  return () => signal.removeEventListener('abort', stop);
}

export interface DirectLettersTransport {
  /** The Home box on the home network: its letters at `ws://<address>:4792/letters` (the phone only). */
  homeNetwork?: OpenHomeNetworkLettersOptions;
  /** Direct own-address host (with optional `?claim=<secret>`) and/or relay ticket to reach `letters`. */
  ownLink?: HomeOwnLinkTarget;
  /** Custom pipe opener (for LAN sockets or tests). Takes precedence over `ownLink` when provided. */
  openPipe?: () => Promise<HomeSealedPipe>;
  ownAddressSocket?: (url: string) => WebSocketLike;
  relaySocket?: RelaySocketFactory;
  openRelays?: OpenRelayMemory;
  timeoutMs?: number;
}

async function openDirectLettersPipe(transport: DirectLettersTransport): Promise<HomeSealedPipe> {
  if (transport.openPipe) return await transport.openPipe();
  if (transport.homeNetwork) return await openHomeNetworkLettersPipe(transport.homeNetwork);
  if (transport.ownLink) {
    return await openHomeOwnLinkPipe(transport.ownLink, {
      channel: 'letters',
      ownAddressSocket: transport.ownAddressSocket,
      relaySocket: transport.relaySocket,
      openRelays: transport.openRelays,
      timeoutMs: transport.timeoutMs,
    });
  }
  throw new Error('No direct transport configured for Home box letters');
}

export interface JoinDirectInput {
  transport: DirectLettersTransport;
  /** Unused (every Home box works independently). */
  whombat?: null;
  letters: PairLetters;
  name: string;
  identity: Identity;
  joiner: { kind: 'phone' | 'browser'; device: string };
  as?: 'join' | 'recover';
  recoveryCode?: string;
  /** Claim secret sent inside Noise on Home API 2.45+ (defaults to `transport.ownLink.claim`). */
  claim?: string;
  /** Pins the Home box's PeerId in Noise XX (defaults to `transport.ownLink.peerId` on the open route). */
  expectedHomeBoxPeerId?: PeerIdString;
  onWaiting?: (waiting: { until: string; code: string; home: string }) => void;
  lang?: () => string | null | undefined;
  signal?: AbortSignal;
  crypto?: InitiatorOptions['crypto'];
}

/**
 * Joins or claims a Home box directly over its own Link (`wss://<host>/letters?claim=<secret>`) or on the home Wi-Fi
 * (`ws://<ip>:4792/letters`).
 */
export async function joinDirectly(input: JoinDirectInput): Promise<JoinThroughOutcome> {
  let pipe: HomeSealedPipe;
  try {
    pipe = await openDirectLettersPipe(input.transport);
  } catch (error) {
    return { ok: false, error: unreachableError(error) };
  }
  const stopWatching = watchAbort(pipe, input.signal);
  let waiting: { box: PeerIdString; home: string; until: string } | null = null;
  try {
    const expectedHomeBoxPeerId =
      input.expectedHomeBoxPeerId ?? (input.transport.ownLink?.peerId as PeerIdString | undefined);
    const claim = input.claim ?? input.transport.ownLink?.claim ?? undefined;
    const outcome = await joinHomeBoxOverPipe({
      pipe,
      appIdentity: input.identity,
      letters: input.letters,
      name: input.name,
      joiner: input.joiner,
      link: null,
      ...(input.as && { as: input.as }),
      ...(input.recoveryCode && { recoveryCode: input.recoveryCode }),
      ...(claim && { claim }),
      ...(expectedHomeBoxPeerId && { expectedHomeBoxPeerId }),
      waitTimeoutMs: (JOIN_WAIT_SECONDS + 15) * 1000,
      onWaiting: (frame, box) => {
        waiting = { box: box.homeBoxPeerId, home: box.homeBoxName, until: frame.until };
        input.onWaiting?.({ until: frame.until, code: joinCodeOf(input.identity), home: box.homeBoxName });
      },
      ...(input.crypto && { crypto: input.crypto }),
    });
    if (outcome.ok === true) {
      return {
        ok: true,
        box: outcome.homeBoxPeerId,
        fingerprint: fingerprint(outcome.homeBoxPeerId),
        home: outcome.homeBoxName,
        person: outcome.done.person,
        you: outcome.done.name,
        role: outcome.done.role,
        linked: null,
      };
    }
    if (outcome.ok === 'waiting') {
      return {
        ok: 'waiting',
        box: outcome.homeBoxPeerId,
        fingerprint: fingerprint(outcome.homeBoxPeerId),
        home: outcome.homeBoxName,
        until: outcome.waiting.until,
      };
    }
    return { ok: false, error: joinRefusalError(outcome.refused) };
  } catch (error) {
    const w = waiting as { box: PeerIdString; home: string; until: string } | null;
    if (w)
      return { ok: 'waiting', box: w.box, fingerprint: fingerprint(w.box), home: w.home, until: w.until };
    return { ok: false, error: unreachableError(error) };
  } finally {
    stopWatching();
  }
}

export interface InviteDirectInput {
  transport: DirectLettersTransport;
  /** Unused (every Home box works independently). */
  whombat?: null;
  invite: HomeInvite;
  identity: Identity;
  joiner: { kind: 'phone' | 'browser'; device: string };
  lang?: () => string | null | undefined;
  crypto?: InitiatorOptions['crypto'];
}

/** Redeems an owner's invite directly over the Home box's own Link or on the home Wi-Fi. */
export async function inviteDirectly(input: InviteDirectInput): Promise<InviteThroughOutcome> {
  let pipe: HomeSealedPipe;
  try {
    pipe = await openDirectLettersPipe(input.transport);
  } catch (error) {
    return { ok: false, error: unreachableError(error) };
  }
  try {
    const outcome = await joinHomeBoxByInviteOverPipe({
      pipe,
      appIdentity: input.identity,
      expectedHomeBoxPeerId: input.invite.box as PeerIdString,
      code: input.invite.code,
      joiner: input.joiner,
      link: null,
      ...(input.crypto && { crypto: input.crypto }),
    });
    if (!outcome.ok) return { ok: false, error: joinRefusalError(outcome.refused) };
    const box = input.invite.box as PeerIdString;
    return {
      ok: true,
      box,
      person: outcome.done.person,
      you: outcome.done.name,
      role: outcome.done.role,
      linked: null,
    };
  } catch (error) {
    if ((error as { code?: unknown } | null)?.code === 'PEER_MISMATCH')
      return { ok: false, error: { code: 'invite', problem: 'other_box' } };
    return { ok: false, error: unreachableError(error) };
  }
}
