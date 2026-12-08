/**
 * How the phone joins a Home box (docs/decisions/home.md): through one of the person's own Whombats, which finds the
 * Home boxes showing letters on its network and carries the sealed join; the letters and an invite's code stay between
 * the phone's own key for Home and the Home box. The phone names that Whombat as the person's link when they own it.
 * An invite that carries the Home box's own address also goes straight there, from anywhere, naming the chosen Whombat
 * (one elsewhere, at the office) as the new link over the Home box's own Link. In the demo world nothing is joined: the
 * made-up Home box is Mara's already, so the right letters say so.
 */

import { whombatHomeApi } from '@whombat/client/home-box/v2';
import type { HomeInvite } from '@whombat/client/home-box-app';
import {
  type InviteThroughOutcome,
  inviteDirectly,
  inviteThroughWhombat,
  type JoinThroughOutcome,
  joinThroughWhombat,
  ownLinkHostOf,
} from '@whombat/client/home-box-app';
import { FAKE_HOME_LETTERS } from '@whombat/client/home-box-app/fake';
import type { ApplianceSession } from '@whombat/client/session';
import { demoWhombatHomeApi } from '../fixtures/homeBoxApp';
import type { HomeDevice } from './device';
import type { HomeWhombat } from './entries';

/** A Home box showing letters on a Whombat's network (`join.find`). */
export interface FoundHomeBox {
  box: string;
  address: string;
  since: string;
  claimed: boolean;
}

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
  /** An invite used straight at the Home box's own address (`invite.host`); `whombat` becomes the new link. */
  inviteDirect(input: { whombat: HomeWhombat | null; invite: HomeInvite }): Promise<InviteThroughOutcome>;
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
    async inviteDirect({ whombat, invite }) {
      const host = ownLinkHostOf(invite.host);
      if (!host) return unreachable();
      const session = whombat ? sessionOf(whombat.device) : null;
      return inviteDirectly({
        transport: { ownLink: { host }, ...(device.webSocket && { ownAddressSocket: device.webSocket }) },
        whombat: whombat && session ? joinWhombat(whombat, session) : null,
        invite,
        identity: await device.identity.get(),
        joiner: { kind: 'phone', device: device.phoneName(locale()) },
        lang: locale,
        ...(device.crypto && { crypto: device.crypto }),
      });
    },
  };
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
