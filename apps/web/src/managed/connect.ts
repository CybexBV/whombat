/**
 * Where a box's sessions come from (AP-20): the real environment (control over HTTPS, relay WebSockets,
 * `@whombat/secure-channel` pinned to the appliance — the box's own ways first: its Tailscale name, the relay by its
 * PeerId (the open route) and its own address, HE-50, open-route.md) or the fake world (development, e2e). Both hand out
 * `SessionConnector`s; everything above is the same `createSecureSession`.
 */

import {
  boxRoutes,
  type ControlApi,
  clientBuildNumber,
  controlTickets,
  createHttpControl,
  rememberedBoxRelay,
  storageTokenStore,
} from '@whombat/client/managed/boot';
import { secureChannelPort } from '@whombat/client/secure-channel';
import {
  createDirectConnector,
  createManagedConnector,
  createRoutedConnector,
  rememberingOpenRelay,
  type SessionConnector,
} from '@whombat/client/session/boot';
import type { DirectAddresses } from '@whombat/protocol/session';
import type { EndpointKey } from './keys';
import { webOpenRelays } from './openRelays';

/**
 * What this page says about itself in every session's `hello` (enrollment and app channels alike): the appliance
 * compares `buildNumber` with its client security floor (CT-53).
 */
export const WEB_CLIENT = {
  build: import.meta.env.VITE_WHOMBAT_BUILD ?? 'dev',
  platform: 'web' as const,
  ...(clientBuildNumber(import.meta.env.VITE_WHOMBAT_BUILD_NUMBER) !== undefined && {
    buildNumber: clientBuildNumber(import.meta.env.VITE_WHOMBAT_BUILD_NUMBER) as number,
  }),
};

export interface ConnectTarget {
  orgId: string;
  device: string;
  /** The appliance identity to pin (full PeerId). */
  peerId: string;
  channel: 'app' | 'enroll';
  key: EndpointKey;
  /**
   * The box's direct ways as its last welcome said (`welcome.direct`), read on every connection: a session tries them
   * first, then the open route and the door, and the ticketed relay after its head start.
   */
  direct?: () => DirectAddresses | null | undefined;
  /**
   * The box's own address (`https://<name>.whombat.app/`): the box's door (`wss://<name>.whombat.app/v1/direct`),
   * tried after the open route, without needing a relay organization.
   */
  ownAddress?: () => string | null | undefined;
}

export interface ManagedEnvironment {
  control: ControlApi;
  connector(target: ConnectTarget): SessionConnector;
  /** Development/e2e only: the fake world's controls. */
  fake?: unknown;
  /** Development/e2e only: draw the open box as its own page would (the fake world's `boxPage`, AP-5325). */
  fakePage?: () => { kind: 'box'; secure: boolean } | undefined;
  /**
   * Origins besides Stripe's that Checkout and the portal may send the browser to (AP-160): only the fake world sets
   * one (its own page, where its fake Checkout comes back); the real environment has none.
   */
  billingRedirectOrigins?: readonly string[];
}

/**
 * Environment for account-free / direct-door sessions where no Control API session is active.
 * `ManagedEnvironment` is directly assignable to `DirectEnvironment`.
 */
export type DirectEnvironment = Omit<ManagedEnvironment, 'control'> & {
  control?: ControlApi;
  /** Public VAPID application-server key lookup (`GET /v1/push/vapid`) for box-proxied Web Push without a Control login. */
  pushVapidKey?: () => Promise<string | null>;
  /** Unauthenticated owner-signed personal-passkey list upload (`POST /v1/personal-passkeys`). */
  personalPasskeyPut?: ControlApi['personalPasskeyPut'];
};

export function realEnvironment(controlUrl: string): ManagedEnvironment {
  // Local storage is reached when a token is read or written: reaching it may throw (storage turned off, a sandboxed
  // frame), and the page must still start; the control client keeps a token it can't store for this page (AP-594).
  const control = createHttpControl(controlUrl, { tokens: storageTokenStore(() => window.localStorage) });
  const secure = secureChannelPort({ receiveWindowBytes: 4 * 1024 * 1024 });
  // Each box's open relay as its last welcome named it, kept in this browser (reaching storage may throw).
  const openRelays = webOpenRelays();
  return {
    control,
    connector: (t) => {
      // The box's own ways, read on every dial: Tailscale, the open route by its PeerId, then its door.
      const own = createDirectConnector({
        routes: () => {
          const address = t.ownAddress?.();
          return boxRoutes({
            direct: t.direct?.(),
            own: address,
            openRelay: rememberedBoxRelay(openRelays, t.peerId, address),
            secureOnly: window.isSecureContext,
          });
        },
        secure,
        identity: async () => t.key.identity,
        appliance: { peerId: t.peerId },
      });
      const chosen = (): SessionConnector => {
        // Whombat Link and member-invited boxes without a relay organization: only their own ways.
        if (!t.orgId) return own;
        const relay = createManagedConnector({
          // Control's refusals by name: signed out, or a Whombat that's retired or not this organization's.
          tickets: controlTickets(control, t),
          secure,
          identity: async () => t.key.identity,
          appliance: { peerId: t.peerId },
          channel: t.channel,
        });
        // An organization's box: its own ways with a head start, the ticketed relay beside them after it. Its claim,
        // pairing and recovery keep to the ticketed relay unless the box's own ways are known.
        if (t.channel === 'enroll' && !t.direct && !t.ownAddress) return relay;
        return createRoutedConnector({ direct: own, relay });
      };
      return rememberingOpenRelay(chosen(), openRelays, t.peerId);
    },
  };
}

/** The environment this build runs against: `VITE_WHOMBAT_FAKE=1` loads the fake world (never in production). */
export async function loadEnvironment(): Promise<ManagedEnvironment> {
  if (import.meta.env.VITE_WHOMBAT_FAKE === '1') {
    const { createFakeWorld } = await import('./fake/world');
    const world = await createFakeWorld();
    return {
      control: world.control,
      connector: world.connector,
      fake: world,
      fakePage: () => world.page(),
      billingRedirectOrigins: [window.location.origin],
    };
  }
  return realEnvironment(import.meta.env.VITE_WHOMBAT_CONTROL_URL ?? 'https://api.whombat.com');
}
