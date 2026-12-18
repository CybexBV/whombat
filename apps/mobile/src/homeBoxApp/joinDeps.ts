/**
 * How the phone joins a Home box (docs/decisions/home.md): directly on its own Wi-Fi (looking for Home boxes showing
 * letters and joining straight on the home network) or via an owner's invite link (on the home network or straight at
 * the Home box's own Whombat Link address). Never through a Whombat appliance.
 */

import { homeV2Lang, openHomeAppSession } from '@whombat/client/home-box/v2';
import type { HomeInvite } from '@whombat/client/home-box-app';
import {
  homePasskeyMaker,
  homeRouteOpener,
  type InviteThroughOutcome,
  inviteDirectly,
  type JoinThroughOutcome,
  joinDirectly,
  ownLinkHostOf,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_LETTERS } from '@whombat/client/home-box-app/fake';
import { PasskeyCancelled, personalPasskeyNoneHere } from '@whombat/client/managed';
import { browseHomeBoxes } from '../../modules/whombat-lan';
import type { HomeDevice } from './device';
import { type OwnerRecoveryOutcome, recoverOwnerDirectly } from './ownerRecovery';

/** A Home box showing letters on the home network. */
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
  /**
   * An invite used straight at the Home box: on the home network at `address` when given, else at its own address
   * (`invite.host`).
   */
  inviteDirect(input: { invite: HomeInvite; address?: string | null }): Promise<InviteThroughOutcome>;
  /** The Home boxes showing letters on the Wi-Fi this phone is on; absent where the phone can't look (the demo). */
  findNearby?(): Promise<NearbyHomeBoxes>;
  /** Joins a Home box straight on the home network at its address. */
  joinDirect?(input: {
    address: string;
    letters: string;
    name: string;
    onWaiting: (waiting: { until: string; code: string; home: string }) => void;
    signal: AbortSignal;
  }): Promise<JoinThroughOutcome>;
  /**
   * The owner gets the Home box back straight on the home network at its address: the letters, then the recovery code,
   * add this phone to the same owner. Never an ordinary join.
   */
  recoverDirect?(input: {
    address: string;
    letters: string;
    recoveryCode: string;
    signal: AbortSignal;
  }): Promise<OwnerRecoveryOutcome>;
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

/** The joins of a real phone: straight on the home network or at the Home box's own address. */
export function phoneJoinDeps(input: { device: HomeDevice; locale: () => string }): HomeJoinDeps {
  const { device, locale } = input;
  return {
    async inviteDirect({ invite, address }) {
      const host = ownLinkHostOf(invite.host);
      if (!address && !host) return unreachable();
      return inviteDirectly({
        transport: address
          ? { homeNetwork: { address, ...(device.webSocket && { webSocket: device.webSocket }) } }
          : {
              ownLink: { peerId: invite.box, host },
              ...(device.webSocket && { ownAddressSocket: device.webSocket }),
              ...(device.relaySocket && { relaySocket: device.relaySocket }),
              ...(device.openRelays && { openRelays: device.openRelays }),
            },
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
    async recoverDirect({ address, letters, recoveryCode, signal }) {
      return recoverOwnerDirectly({
        transport: { homeNetwork: { address, ...(device.webSocket && { webSocket: device.webSocket }) } },
        letters: letters as never,
        recoveryCode,
        identity: await device.identity.get(),
        joiner: { kind: 'phone', device: device.phoneName(locale()) },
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
      ...(device.webSocket && { webSocket: device.webSocket }),
    }),
    identity,
    appKind: 'phone',
    appVersion: device.appVersion,
    lang: homeV2Lang(locale()),
    device: device.phoneName(locale()),
    makePasskey: maker.make,
    ...(device.openRelays && {
      onWelcome: ({ openRelay }) => device.openRelays?.set(input.box, openRelay),
    }),
    ...(device.crypto && { crypto: device.crypto }),
  }).catch(() => null);
  if (!session) return { ok: false, reason: 'unreachable' };
  try {
    const st = session.state();
    if (st.state === 'open') return { ok: true, name: st.home?.name ?? null };
    if (st.state !== 'refused') return { ok: false, reason: 'unreachable' };
    switch (st.refusal.reason) {
      case 'unknown_key': {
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

/**
 * The demo's: the made-up Home box shows letters, and joining it (or getting it back as its owner) says the person is on
 * it already.
 */
export function demoJoinDeps(): HomeJoinDeps {
  return {
    async findNearby() {
      return {
        ok: true,
        boxes: [{ box: 'linden01', address: '10.100.20.14', since: '', claimed: true }],
      };
    },
    async joinDirect({ letters }) {
      return letters === FAKE_HOME_LETTERS
        ? { ok: false, error: { code: 'already_joined' } }
        : { ok: false, error: { code: 'wrong_letters' } };
    },
    async inviteDirect() {
      return { ok: false, error: { code: 'already_joined' } };
    },
    async recoverDirect({ letters }) {
      return letters === FAKE_HOME_LETTERS
        ? { ok: false, error: { code: 'already_joined' } }
        : { ok: false, error: { code: 'wrong_letters' } };
    },
  };
}
