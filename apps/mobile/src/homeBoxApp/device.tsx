/**
 * What this phone brings to Whombat Home (docs/decisions/home.md): its own key for Home and its own list of Home boxes,
 * what it calls itself when it joins, how it reaches a Home box on the home network, its passkeys, and in the demo world
 * the made-up Home box. The app's root provides it (`native.ts` on a phone, `fixtures/homeBoxApp.ts` in the demo); a test provides
 * its own. Without it there is no Home box on this phone.
 */
import type { WhombatHomeApi } from '@whombat/client/home-box/v2';
import type {
  HomeAssistanceSource,
  HomeHandoverRehearsal,
  HomeIdentityStore,
  OwnHomeBoxStore,
} from '@whombat/client/home-box-app';
import type { FakeHomeApp } from '@whombat/client/home-box-app/fake';
import type { PasskeyPlatform, PersonalPasskeyListStore } from '@whombat/client/managed';
import type { OpenRelayMemory, RelaySocketFactory } from '@whombat/client/session';
import type { InitiatorOptions, WebSocketLike } from '@whombat/secure-channel';
import { createContext, useContext } from 'react';
import { useHomeBoxScope } from './here';
import type { HomePhonePush } from './notify';

export interface HomeDevice {
  own: OwnHomeBoxStore;
  identity: HomeIdentityStore;
  /** This app's version, which the Home box hears when the session opens. */
  appVersion: string;
  /** What this phone calls itself to the people on a Home box (“Pixel 9 · Android app”), in the app's language. */
  phoneName: (locale?: string | null) => string;
  /** A WebSocket to the Home box on the home network; absent where the phone can't open one (a test). */
  webSocket?: (url: string) => WebSocketLike;
  /**
   * A WebSocket to Whombat's relay for the Home box's own Link, with no web origin as every socket of the app; absent
   * where the phone can't open one (a test).
   */
  relaySocket?: RelaySocketFactory;
  /** Per-box open-route relay URLs remembered from authenticated `app_welcome` frames. */
  openRelays?: OpenRelayMemory;
  /** The phone's own AEAD for the sealed session, when it checked out. */
  crypto?: InitiatorOptions['crypto'];
  /**
   * Your passkey on this phone (the one that opens your Whombats opens your Home boxes too): the phone's passkeys and
   * the list of boxes it opens, as the phone keeps it. Absent where the phone has no passkeys (the demo, a test).
   */
  passkeys?: { platform: PasskeyPlatform; list: PersonalPasskeyListStore } | null;
  /** This phone's notifications, for messages from a Home box (Home API 2.8); absent in the demo and in tests. */
  push?: HomePhonePush | null;
  /**
   * The demo world's made-up Home box, with the Whombat it goes through, its made-up handover rehearsal and its made-up
   * optional help for one light (Home API 2.13 has no call for either, so only this world has them); null on a real
   * phone.
   */
  demo: {
    app: FakeHomeApp;
    whombat: { device: string; name: string };
    handover?: HomeHandoverRehearsal | null;
    assistance?: HomeAssistanceSource | null;
    /** Made-up Whombat source for the Home Assistant move in demo/fixture builds; absent on a real phone. */
    moveWhombat?: { api: WhombatHomeApi; folder: (connection: string) => Promise<Uint8Array> } | null;
  } | null;
}

export const HomeDeviceContext = createContext<HomeDevice | null>(null);

/** This phone's part of Whombat Home, or null where there is none (a page drawn on its own). */
export function useHomeDevice(): HomeDevice | null {
  return useContext(HomeDeviceContext);
}

/**
 * The handover rehearsal of the Home box these pages are about: only the demo world's made-up one, for its made-up Home
 * box. A live Home box never has one, whatever its version, the person's role or its devices say.
 */
export function useHomeHandover(): HomeHandoverRehearsal | null {
  const demo = useHomeDevice()?.demo ?? null;
  const scope = useHomeBoxScope();
  if (!demo?.handover || !scope || demo.app.box !== scope.box) return null;
  return demo.handover;
}

/**
 * The optional help for one light of the Home box these pages are about: only the demo world's made-up one, for its
 * made-up Home box. A live Home box never has one, whatever its version, the person's role or its devices say, and
 * shared screens (the wall, widgets) never ask for it.
 */
export function useHomeAssistance(): HomeAssistanceSource | null {
  const demo = useHomeDevice()?.demo ?? null;
  const scope = useHomeBoxScope();
  if (!demo?.assistance || !scope || demo.app.box !== scope.box) return null;
  return demo.assistance;
}
