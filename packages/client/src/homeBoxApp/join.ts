/**
 * Adding a Home box from the apps (docs/decisions/home.md): the person's app joins, through one of their Whombats, by
 * the six letters on the Home box's screen or by an owner's invite, and names that Whombat as its link; then the
 * Whombat opens the link (`boxes.add`). The letters and the invite's code stay between the app and the Home box: the
 * Whombat only carries sealed bytes.
 */
import {
  type BoxHandle,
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
import { fingerprint, type Identity, type InitiatorOptions } from '@whombat/secure-channel';
import { joinHomeBoxByInviteOverPipe, joinHomeBoxOverPipe } from '../homeBox/v2/join';
import type { HomeSealedPipe } from '../homeBox/v2/session';
import { openWhombatTunnelPipe } from '../homeBox/v2/tunnel-pipe';
import { HomeBoxV2Error, whombatHomeApi } from '../homeBox/v2/whombat';
import type { ApplianceSession } from '../session/types';

/** The Home boxes showing letters on a Whombat's home network now (`join.find`). */
export async function findHomeBoxes(
  session: ApplianceSession,
  lang?: () => string | null | undefined,
): Promise<{ box: BoxHandle; address: string; since: string; claimed: boolean }[]> {
  const found = await whombatHomeApi(session, lang).call('join.find', {});
  return found.waiting;
}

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

export interface JoinWhombat {
  /** The Whombat's session, which carries the letters. */
  session: ApplianceSession;
  /**
   * The Whombat to name as the person's link: its key, as this app's session with it shows it, and its name. Null when
   * the person isn't its owner: they join, and no link is made.
   */
  link: { key: PeerIdString; name: string } | null;
}

export type JoinThroughOutcome =
  /** On the Home box: its key and name, who the person is there, and the Whombat's link when it opened. */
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
  /** The owner hasn't said yes yet (the dialog closed, or the wait outlasted the tunnel): it stays waiting. */
  | { ok: 'waiting'; box: PeerIdString; fingerprint: string; home: string; until: string }
  | { ok: false; error: HomeError };

export interface JoinThroughInput {
  whombat: JoinWhombat;
  /** The Home box by its handle from `join.find`. */
  handle: BoxHandle;
  letters: PairLetters;
  /** The person's name, as the others on the Home box see it. */
  name: string;
  /** The app's own key for Home. */
  identity: Identity;
  /** This app: a phone or a browser, and what it calls itself (“Firefox on a Mac”). */
  joiner: { kind: 'phone' | 'browser'; device: string };
  as?: 'join' | 'recover';
  recoveryCode?: string;
  /** The join waits for the owner's yes until `until`; read `code` out so the owner knows it's you. */
  onWaiting?: (waiting: { until: string; code: string; home: string }) => void;
  lang?: () => string | null | undefined;
  /** Stop waiting (the dialog closed); the join stays waiting on the Home box. */
  signal?: AbortSignal;
  crypto?: InitiatorOptions['crypto'];
}

/** A refusal as the Whombat or Home box said it, else out of reach (a tunnel or connection that went away). */
function unreachableError(error: unknown): HomeError {
  return error instanceof HomeBoxV2Error
    ? error.error
    : { code: 'unreachable', since: new Date().toISOString() };
}

async function addLink(
  whombat: JoinWhombat,
  box: PeerIdString,
  handle: BoxHandle,
  lang?: () => string | null | undefined,
): Promise<LinkedBox | null> {
  if (!whombat.link) return null;
  try {
    return await whombatHomeApi(whombat.session, lang).call('boxes.add', {
      box,
      via: { route: 'home_network', handle },
    });
  } catch {
    // The Whombat tries again by itself once the Home box lets it in; the app's own way in stands either way.
    return null;
  }
}

function watchAbort(pipe: HomeSealedPipe, signal: AbortSignal | undefined): () => void {
  if (!signal) return () => {};
  const stop = () => void pipe.close().catch(() => {});
  if (signal.aborted) stop();
  signal.addEventListener('abort', stop);
  return () => signal.removeEventListener('abort', stop);
}

/** Joins a Home box that shows letters on a Whombat's home network, through that Whombat. */
export async function joinThroughWhombat(input: JoinThroughInput): Promise<JoinThroughOutcome> {
  let pipe: HomeSealedPipe;
  try {
    pipe = await openWhombatTunnelPipe({
      session: input.whombat.session,
      to: { to: 'letters', box: input.handle },
      ...(input.lang && { lang: input.lang }),
    });
  } catch (error) {
    return { ok: false, error: unreachableError(error) };
  }
  const stopWatching = watchAbort(pipe, input.signal);
  let waiting: { box: PeerIdString; home: string; until: string } | null = null;
  try {
    const outcome = await joinHomeBoxOverPipe({
      pipe,
      appIdentity: input.identity,
      letters: input.letters,
      name: input.name,
      joiner: input.joiner,
      link: input.whombat.link ? { key: input.whombat.link.key, device: input.whombat.link.name } : null,
      ...(input.as && { as: input.as }),
      ...(input.recoveryCode && { recoveryCode: input.recoveryCode }),
      // A little past the join's own ten minutes, so the Home box's answer comes before ours.
      waitTimeoutMs: (JOIN_WAIT_SECONDS + 15) * 1000,
      onWaiting: (frame, box) => {
        waiting = { box: box.homeBoxPeerId, home: box.homeBoxName, until: frame.until };
        input.onWaiting?.({ until: frame.until, code: joinCodeOf(input.identity), home: box.homeBoxName });
        // The Whombat keeps the link waiting and opens it once the owner says yes, also if this dialog closes.
        void addLink(input.whombat, box.homeBoxPeerId, input.handle, input.lang);
      },
      ...(input.crypto && { crypto: input.crypto }),
    });
    if (outcome.ok === true) {
      const linked = await addLink(input.whombat, outcome.homeBoxPeerId, input.handle, input.lang);
      return {
        ok: true,
        box: outcome.homeBoxPeerId,
        fingerprint: fingerprint(outcome.homeBoxPeerId),
        home: outcome.homeBoxName,
        person: outcome.done.person,
        you: outcome.done.name,
        role: outcome.done.role,
        linked,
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
    // The wait ended without an answer (closed, or the tunnel idled out): it still waits on the Home box.
    const w = waiting as { box: PeerIdString; home: string; until: string } | null;
    if (w)
      return { ok: 'waiting', box: w.box, fingerprint: fingerprint(w.box), home: w.home, until: w.until };
    return { ok: false, error: unreachableError(error) };
  } finally {
    stopWatching();
  }
}

export interface InviteThroughInput {
  whombat: JoinWhombat;
  /** The Home box by its handle from `join.find`; the invite's key is checked in the handshake before the code goes. */
  handle: BoxHandle;
  invite: HomeInvite;
  identity: Identity;
  joiner: { kind: 'phone' | 'browser'; device: string };
  lang?: () => string | null | undefined;
  crypto?: InitiatorOptions['crypto'];
}

export type InviteThroughOutcome =
  | { ok: true; box: PeerIdString; person: string; you: string; role: HomeRole; linked: LinkedBox | null }
  | { ok: false; error: HomeError };

/** Uses an owner's invite through a Whombat that sees the Home box on its network. */
export async function inviteThroughWhombat(input: InviteThroughInput): Promise<InviteThroughOutcome> {
  let pipe: HomeSealedPipe;
  try {
    pipe = await openWhombatTunnelPipe({
      session: input.whombat.session,
      to: { to: 'letters', box: input.handle },
      ...(input.lang && { lang: input.lang }),
    });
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
      link: input.whombat.link ? { key: input.whombat.link.key, device: input.whombat.link.name } : null,
      ...(input.crypto && { crypto: input.crypto }),
    });
    if (!outcome.ok) return { ok: false, error: joinRefusalError(outcome.refused) };
    const box = input.invite.box as PeerIdString;
    const linked = await addLink(input.whombat, box, input.handle, input.lang);
    return {
      ok: true,
      box,
      person: outcome.done.person,
      you: outcome.done.name,
      role: outcome.done.role,
      linked,
    };
  } catch (error) {
    // Only a key that isn't the invite's means another Home box; a connection that drops is out of reach. The
    // channel's stable code, not the class: an error's class doesn't always survive the phone's JavaScript.
    if ((error as { code?: unknown } | null)?.code === 'PEER_MISMATCH')
      return { ok: false, error: { code: 'invite', problem: 'other_box' } };
    return { ok: false, error: unreachableError(error) };
  }
}
