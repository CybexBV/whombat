/**
 * How the phone joins a Home box (docs/decisions/home.md): through one of the person's own Whombats, which finds the
 * Home boxes showing letters on its network and carries the sealed join; the letters and an invite's code stay between
 * the phone's own key for Home and the Home box. The phone names that Whombat as the person's link when they own it.
 * With no Whombat (or by choice), the phone looks on its own Wi-Fi and joins the Home box straight on the home network,
 * at its letters on the app port; that names no Whombat.
 * An invite that carries the Home box's own address also goes straight there, from anywhere, naming the chosen Whombat
 * (one elsewhere, at the office) as the new link over the Home box's own Link. In the demo world nothing is joined: the
 * made-up Home box is Mara's already, so the right letters say so.
 */

import { homeV2Lang, openHomeAppSession, whombatHomeApi } from '@whombat/client/home-box/v2';
import type { HomeInvite } from '@whombat/client/home-box-app';
import {
  homePasskeyMaker,
  homeRouteOpener,
  type InviteThroughOutcome,
  inviteDirectly,
  inviteThroughWhombat,
  type JoinThroughOutcome,
  joinDirectly,
  joinThroughWhombat,
  ownLinkHostOf,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_LETTERS } from '@whombat/client/home-box-app/fake';
import { PasskeyCancelled, personalPasskeyNoneHere } from '@whombat/client/managed';
import type { ApplianceSession } from '@whombat/client/session';
import { browseHomeBoxes } from '../../modules/whombat-lan';
import { demoWhombatHomeApi } from '../fixtures/homeBoxApp';
import type { HomeDevice } from './device';
import type { HomeWhombat } from './entries';

/** A Home box showing letters on a Whombat's network (`join.find`). */
export interface FoundHomeBox {
  box: string;
  address: string;
  since: string;
  claimed: boolean;
  /** An address the person typed (the Home box's screen shows it): nothing is known of it until it answers. */
  typed?: boolean;
}

/** What the phone found on its own Wi-Fi, or why it couldn't look. */
export type NearbyHomeBoxes =
  | { ok: true; boxes: FoundHomeBox[] }
  | { ok: false; reason: 'denied' | 'unavailable' | 'failed' };

/** How “Sign in with your passkey” went at a Home box on the home network. */
export type NearbyPasskeyOutcome =
  | { ok: true; name: string | null }
  | {
      ok: false;
      /** `cancelled`: the prompt was dismissed (nothing is said); `none`: no passkey of the person's opens it. */
      reason: 'cancelled' | 'none' | 'full' | 'removed' | 'unreachable' | 'failed';
      error?: unknown;
    };

export interface HomeJoinDeps {
  find(whombat: HomeWhombat): Promise<FoundHomeBox[]>;
  join(input: {
    whombat: HomeWhombat;
    handle: string;
    letters: string;
    name: string;
    onWaiting: (waiting: { until: string; code: string; home: string }) => void;
    signal: AbortSignal;
  }): Promise<JoinThroughOutcome>;
  invite(input: { whombat: HomeWhombat; handle: string; invite: HomeInvite }): Promise<InviteThroughOutcome>;
  /**
   * An invite used straight at the Home box: on the home network at `address` when given, else at its own address
   * (`invite.host`); `whombat` becomes the new link.
   */
  inviteDirect(input: {
    whombat: HomeWhombat | null;
    invite: HomeInvite;
    address?: string | null;
  }): Promise<InviteThroughOutcome>;
  /** The Home boxes showing letters on the Wi-Fi this phone is on; absent where the phone can't look (the demo). */
  findNearby?(): Promise<NearbyHomeBoxes>;
  /** Joins a Home box straight on the home network at its address, naming no Whombat. */
  joinDirect?(input: {
    address: string;
    letters: string;
    name: string;
    onWaiting: (waiting: { until: string; code: string; home: string }) => void;
    signal: AbortSignal;
  }): Promise<JoinThroughOutcome>;
  /**
   * Signs this phone in at a Home box on the home network with the person's passkey, over the Home box's own challenge
   * (no internet needed): a session pinned to `box`, a PeerId the phone already knows, at `address`. Absent where the
   * phone has no passkeys.
   */
  signInNearby?(input: { box: string; address: string; handle: string }): Promise<NearbyPasskeyOutcome>;
}

const unreachable = (): { ok: false; error: { code: 'unreachable'; since: string } } => ({
  ok: false,
  error: { code: 'unreachable', since: new Date().toISOString() },
});

/** The joins of a real phone: over each Whombat's session, with this phone's own key for Home. */
export function phoneJoinDeps(input: {
  device: HomeDevice;
  sessionOf: (device: string) => ApplianceSession | null;
  locale: () => string;
}): HomeJoinDeps {
  const { device, sessionOf, locale } = input;
  const joinWhombat = (w: HomeWhombat, session: ApplianceSession) => ({
    session,
    // The person's link only where they own the Whombat; otherwise they join and no link is made.
    link: w.owner && w.peerId ? { key: w.peerId as never, name: w.name } : null,
  });
  return {
    async find(w) {
      const session = sessionOf(w.device);
      if (!session) return [];
      return (await whombatHomeApi(session, locale).call('join.find', {})).waiting;
    },
    async join({ whombat, handle, letters, name, onWaiting, signal }) {
      const session = sessionOf(whombat.device);
      if (!session) return unreachable();
      return joinThroughWhombat({
        whombat: joinWhombat(whombat, session),
        handle: handle as never,
        letters: letters as never,
        name,
        identity: await device.identity.get(),
        joiner: { kind: 'phone', device: device.phoneName(locale()) },
        onWaiting,
        lang: locale,
        signal,
        ...(device.crypto && { crypto: device.crypto }),
      });
    },
    async invite({ whombat, handle, invite }) {
      const session = sessionOf(whombat.device);
      if (!session) return unreachable();
      return inviteThroughWhombat({
        whombat: joinWhombat(whombat, session),
        handle: handle as never,
        invite,
        identity: await device.identity.get(),
        joiner: { kind: 'phone', device: device.phoneName(locale()) },
        lang: locale,
        ...(device.crypto && { crypto: device.crypto }),
      });
    },
    async inviteDirect({ whombat, invite, address }) {
      const host = ownLinkHostOf(invite.host);
      if (!address && !host) return unreachable();
      const session = whombat ? sessionOf(whombat.device) : null;
      return inviteDirectly({
        transport: address
          ? { homeNetwork: { address, ...(device.webSocket && { webSocket: device.webSocket }) } }
          : { ownLink: { host }, ...(device.webSocket && { ownAddressSocket: device.webSocket }) },
        whombat: whombat && session ? joinWhombat(whombat, session) : null,
        invite,
        identity: await device.identity.get(),
        joiner: { kind: 'phone', device: device.phoneName(locale()) },
        lang: locale,
        ...(device.crypto && { crypto: device.crypto }),
      });
    },
    async findNearby() {
      const found = await browseHomeBoxes();
      if (!found.ok) return found;
      // The ones showing letters: a Home box always does, and its handle names it as a Whombat's search would.
      return {
        ok: true,
        boxes: found.boxes
          .filter((b) => b.state !== 'paired')
          .map((b) => ({ box: b.box, address: b.address, since: '', claimed: b.claimed })),
      };
    },
    ...(device.passkeys && {
      signInNearby: (input) => signInNearby(device, input, locale),
    }),
    async joinDirect({ address, letters, name, onWaiting, signal }) {
      return joinDirectly({
        transport: { homeNetwork: { address, ...(device.webSocket && { webSocket: device.webSocket }) } },
        letters: letters as never,
        name,
        identity: await device.identity.get(),
        joiner: { kind: 'phone', device: device.phoneName(locale()) },
        onWaiting,
        lang: locale,
        signal,
        ...(device.crypto && { crypto: device.crypto }),
      });
    },
  };
}

/**
 * One touch at a Home box on the home network: a session pinned to the PeerId this phone knows, whose hello carries an
 * assertion over the Home box's own challenge. Closed again once it says; the Home box's pages open their own.
 */
async function signInNearby(
  device: HomeDevice,
  input: { box: string; address: string; handle: string },
  locale: () => string,
): Promise<NearbyPasskeyOutcome> {
  if (!device.passkeys) return { ok: false, reason: 'failed' };
  const maker = homePasskeyMaker(device.passkeys.platform);
  let identity: Awaited<ReturnType<HomeDevice['identity']['get']>>;
  try {
    identity = await device.identity.get();
  } catch (error) {
    return { ok: false, reason: 'failed', error };
  }
  const session = await openHomeAppSession({
    box: input.box as never,
    reach: [{ route: 'home_network', address: input.address, handle: input.handle as never }],
    openRoute: homeRouteOpener({
      whombat: () => null,
      ...(device.webSocket && { webSocket: device.webSocket }),
      lang: locale,
    }),
    identity,
    appKind: 'phone',
    appVersion: device.appVersion,
    lang: homeV2Lang(locale()),
    device: device.phoneName(locale()),
    makePasskey: maker.make,
    ...(device.crypto && { crypto: device.crypto }),
  }).catch(() => null);
  if (!session) return { ok: false, reason: 'unreachable' };
  try {
    const st = session.state();
    if (st.state === 'open') return { ok: true, name: st.home?.name ?? null };
    if (st.state !== 'refused') return { ok: false, reason: 'unreachable' };
    switch (st.refusal.reason) {
      case 'unknown_key': {
        // No passkey came: dismissed, none on this phone, or the platform couldn't ask.
        const why = maker.problem();
        if (!why || why instanceof PasskeyCancelled) return { ok: false, reason: 'cancelled' };
        return personalPasskeyNoneHere(why)
          ? { ok: false, reason: 'none' }
          : { ok: false, reason: 'failed', error: why };
      }
      case 'passkey':
        return { ok: false, reason: 'none' };
      case 'full':
        return { ok: false, reason: 'full' };
      case 'removed':
        return { ok: false, reason: 'removed' };
      default:
        return { ok: false, reason: 'failed' };
    }
  } finally {
    await session.close().catch(() => {});
  }
}

/** The demo's: the made-up Home box shows letters, and joining it says the person is on it already. */
export function demoJoinDeps(): HomeJoinDeps {
  return {
    async find() {
      return (await demoWhombatHomeApi().call('join.find', {})).waiting;
    },
    async join({ letters }) {
      return letters === FAKE_HOME_LETTERS
        ? { ok: false, error: { code: 'already_joined' } }
        : { ok: false, error: { code: 'wrong_letters' } };
    },
    async invite() {
      return { ok: false, error: { code: 'already_joined' } };
    },
    async inviteDirect() {
      return { ok: false, error: { code: 'already_joined' } };
    },
  };
}
