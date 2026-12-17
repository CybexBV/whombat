/**
 * Whombat Home 2 in the demo world (docs/decisions/home.md): the made-up shared Home box, Linden Lane
 * (`@whombat/client/home-box-app/fake`), which the demo's own Whombat links for Mara, its owner. It shows in the
 * switcher, opens with today's Home screens and People, and Settings → Whombat Home lists it. The demo's Whombat
 * answers its own Home calls with the made-up ones (`fakeWhombatHomeCall`), so joining shows the letters the made-up
 * Home box shows. Its move from Home Assistant hasn't started, and the demo's Whombat reaches the made-up Home
 * Assistant, so the move runs from its first step to Take over and Hand back. Its owner's Settings also offer the
 * made-up handover rehearsal (Control handover), its living room the room's line beside it, and Routines the made-up
 * optional help for the reading lamp: Home API 2.13 has no call for any of them, so only this world shows them. Nothing reaches a network; the phone's own list lives in memory.
 */

import { parseHomeV2Output, type WhombatHomeApi } from '@whombat/client/home-box/v2';
import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import {
  createFakeAssistance,
  createFakeHandover,
  createFakeHomeApp,
  type FakeHomeApp,
  fakeHaFolderZip,
  fakeWhombatHomeCall,
} from '@whombat/client/home-box-app/fake';
import type { HomeDevice } from '../homeBoxApp/device';
import { memoryHomeIdentityStore } from '../homeBoxApp/stores';

/** The demo's own Whombat, as the made-up Home box knows it. */
export const DEMO_WHOMBAT = 'demo-whombat';

let app: FakeHomeApp | null = null;
let device: HomeDevice | null = null;

/**
 * The made-up box shares the phone's clock. The chat demo freezes time, which would make each new alarm read
 * stale on arrival and make review tokens expire before the person could use them.
 */
export function demoHomeApp(whombatName = 'Home Whombat'): FakeHomeApp {
  app ??= createFakeHomeApp({
    as: 'owner',
    via: { device: DEMO_WHOMBAT, name: whombatName },
    migration: 'not_started',
    household: 'ready',
  });
  return app;
}

/** The demo phone's part of Whombat Home. */
export function demoHomeDevice(whombatName = 'Home Whombat'): HomeDevice {
  device ??= {
    own: memoryOwnHomeBoxStore(),
    identity: memoryHomeIdentityStore(),
    appVersion: 'demo',
    phoneName: () => 'Phone',
    demo: {
      app: demoHomeApp(whombatName),
      whombat: { device: DEMO_WHOMBAT, name: whombatName },
      // The rehearsal's proposal, one for the app's life, slow enough to show that it is being read.
      handover: createFakeHandover({ scenario: 'ready', delayMs: 150 }),
      // Optional help for the reading lamp, off at first, for Mara as the owner; as slow as the rehearsal.
      assistance: createFakeAssistance({ scenario: 'ready', role: 'owner', delayMs: 150 }),
    },
  };
  return device;
}

/** The demo Whombat's own Home calls: the made-up Home box it links, and the one showing letters. */
export function demoWhombatHomeApi(home: FakeHomeApp | null = demoHomeApp()): WhombatHomeApi {
  return {
    async call(call, input) {
      return parseHomeV2Output(
        call,
        fakeWhombatHomeCall(home, call, (input ?? {}) as Record<string, unknown>),
      );
    },
  };
}

/** The demo Whombat's read of Home Assistant's folder for Bring in: an empty zip the made-up Home box doesn't open. */
export const demoHaFolder = fakeHaFolderZip;
