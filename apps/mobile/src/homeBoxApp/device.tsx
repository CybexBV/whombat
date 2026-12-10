/**
 * What this phone brings to Whombat Home (docs/decisions/home.md): its own key for Home and its own list of Home boxes,
 * what it calls itself when it joins, how it reaches a Home box on the home network, its passkeys, and in the demo world
 * the made-up Home box. The app's root provides it (`native.ts` on a phone, `fixtures/homeBoxApp.ts` in the demo); a test provides
 * its own. Without it there is no Home box on this phone.
 */
import type { HomeIdentityStore, OwnHomeBoxStore } from '@whombat/client/home-box-app';
import type { FakeHomeApp } from '@whombat/client/home-box-app/fake';
import type { PasskeyPlatform, PersonalPasskeyListStore } from '@whombat/client/managed';
import type { InitiatorOptions, WebSocketLike } from '@whombat/secure-channel';
import { createContext, useContext } from 'react';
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
  /** The phone's own AEAD for the sealed session, when it checked out. */
  crypto?: InitiatorOptions['crypto'];
  /**
   * Your passkey on this phone (the one that opens your Whombats opens your Home boxes too): the phone's passkeys and
   * the list of boxes it opens, as the phone keeps it. Absent where the phone has no passkeys (the demo, a test).
   */
  passkeys?: { platform: PasskeyPlatform; list: PersonalPasskeyListStore } | null;
  /** This phone's notifications, for messages from a Home box (Home API 2.8); absent in the demo and in tests. */
  push?: HomePhonePush | null;
  /** The demo world's made-up Home box, with the Whombat it goes through; null on a real phone. */
  demo: { app: FakeHomeApp; whombat: { device: string; name: string } } | null;
}

export const HomeDeviceContext = createContext<HomeDevice | null>(null);

/** This phone's part of Whombat Home, or null where there is none (a page drawn on its own). */
export function useHomeDevice(): HomeDevice | null {
  return useContext(HomeDeviceContext);
}
