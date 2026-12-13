/**
 * The mock world (hermes-engine-app.md AP-5303) as fixture mode uses it: a session on an in-memory box serving it, the
 * settled cards' live seed and the canvases' local hub. Fixture mode (`VITE_FIXTURES=1`, Storybook, tests, the visual
 * suite) reaches it through `fixtureMode.ts`, which a production build replaces with null (vite.config `noFixtureMode`,
 * docs/decisions/web-efficiency.md WE-02). The hosted app's “Look around without a Whombat” imports this module itself,
 * on demand (docs/app/decisions/look-around.md): its own chunks, never loaded with the page. Import fixture code through
 * `fixtureMode.ts` or the demo, never directly from code a production build ships.
 */
import type { QueryClient } from '@tanstack/react-query';
import type { BatteryApi, HostMetricsLoader } from '@whombat/client';
import { createFakeBackupPlaces } from '@whombat/client/backup-places/fake';
import type { DeskApi } from '@whombat/client/desk';
import type { FakeDesk } from '@whombat/client/desk/fake';
import {
  createFakeApplianceStatus,
  createFakeBackupLook,
  createFakeSession,
  type FakeHandler,
  type FakeWhombatHealthScenario,
  isFakeWhombatHealthScenario,
  restHandler,
  restResources,
} from '@whombat/client/fake';
import type { HomeBoxApi, HomeLiveMessage } from '@whombat/client/home-box';
import { fakeHomeImportUpload } from '@whombat/client/home-box/fake';
import type { ApplianceSession } from '@whombat/client/session';
import { type FakeVoice, withFakeVoice } from '@whombat/client/voice/fake';
import { createFixtureSession } from '../features/canvas/collab/fixture';
import type { CanvasCollabFactory } from '../features/canvas/collab/types';
import type { HomeBoxHub } from '../features/homeBoxApp/hub';
import { createFakeBackupOptions } from './backupOptionsFixtures';
import { channelsSeeded } from './channelsFixtures';
import { deskFixture } from './deskFixtures';
import { fixtureOriginalPath } from './financeFixtures';
import {
  channelsFixturesFor,
  createWebFixtureFetch,
  FIXTURE_BASE_URL,
  hostSeeded,
  powerSeeded,
  settleSeeded,
  type WebFixtureOptions,
} from './fixtureFetch';
import { BOX_HEALTH_FIXTURE_KEY, fixtureHomeBoxHub, homeBoxesFixturePerson } from './homeBoxAppFixtures';

export { BOX_HEALTH_FIXTURE_KEY };

/** Whombat health scenario in fixture mode (`fine` by default; `attention` for failing away copy + update waiting). */
function boxHealthFixtureScenario(): FakeWhombatHealthScenario {
  const env = (import.meta.env as Record<string, string | undefined>).VITE_FIXTURE_BOX_HEALTH;
  if (isFakeWhombatHealthScenario(env)) return env;
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(BOX_HEALTH_FIXTURE_KEY);
    if (isFakeWhombatHealthScenario(stored)) return stored;
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return 'fine';
}

import { homeBoxFixture } from './homeBoxFixtures';
import { hostMetricsFixture, hostPowerFixture } from './hostFixtures';
import { type MachineFixture, machineFixture } from './machineFixtures';
import { seedSettleLive } from './settleFixtures';
import { voiceFixture } from './voiceFixtures';

export interface FixtureMode {
  /**
   * A session on the in-memory box serving the mock world (signed in as Mara, an owner), with `voice` as its speech
   * service when there is one, and the made-up Home box's live messages handed to `homeLive` (there is no socket).
   */
  session(
    options: WebFixtureOptions,
    voice?: FakeVoice | null,
    homeLive?: (message: HomeLiveMessage) => void,
  ): ApplianceSession;
  /** The mock world as a REST handler (the fake managed world and tests read it too). */
  createFetch(options: WebFixtureOptions): typeof fetch;
  /** The settled cards' world is on (AP-734). */
  settleSeeded(options: WebFixtureOptions): boolean;
  /** Its thinking agents, put in the cache (fixture mode has no socket; AP-735). */
  seedSettleLive(queryClient: QueryClient): void;
  /** Canvases open on a local hub (no `/collab`). */
  canvasSession: CanvasCollabFactory;
  /** The box's `host.metrics` (option `host`, AP-1147); null: no box, as on a self-hosted server. */
  hostMetrics(options: WebFixtureOptions): HostMetricsLoader | null;
  /** The box's battery level while plugged in (Whombat battery-care.md), with its `host.metrics`; null: no battery. */
  battery(options: WebFixtureOptions): BatteryApi | null;
  /** The box's own screen (option `desk`, desk-display-web.md AP-3012) and Mara's ops on it; null: none. */
  desk(options: WebFixtureOptions): { desk: FakeDesk; api: DeskApi } | null;
  /** The machine's network and hardware report (option `machine`, hardware-support-web.md AP-3221); null: none. */
  machine(options: WebFixtureOptions): MachineFixture | null;
  /** The box's speech service for voice typing (option `voice`, docs/decisions/dictation.md); null: none. */
  voice(options: WebFixtureOptions): FakeVoice | null;
  /** The screen page playing a device on the fake box (`/use-as-screen`, desk-display-web.md). */
  screenMode(): Promise<typeof import('../features/screens/screenMode/FixtureScreenMode')>;
  /** Bring in's zip upload, which the made-up Whombat takes (docs/decisions/home.md). */
  homeImportUpload: NonNullable<HomeBoxApi['uploadImport']>;
  /** The shared Home box (option `homeBoxes`, docs/decisions/home.md); null: none, the default. */
  homeBoxes(options: WebFixtureOptions): HomeBoxHub | null;
}

/**
 * The mock world on the session fake: its operations, its downloads, Mara as the box's account, and voice typing's ops
 * and recordings answered by `voice` where there is one.
 */
function fixtureSession(
  options: WebFixtureOptions,
  voice: FakeVoice | null = null,
  homeLive?: (message: HomeLiveMessage) => void,
): ApplianceSession {
  const fetch = createWebFixtureFetch(options) as (url: string, init: RequestInit) => Promise<Response>;
  const rest = restHandler(fetch, { origin: FIXTURE_BASE_URL });
  // Backup places (backup-places.md AP-6716): blackbox keeps the backups; setting one up takes a moment, moving longer.
  const places = createFakeBackupPlaces(options.backupPlacesMs ?? { setupMs: 1500, moveMs: 4000 });
  // Backup options and the list of backups (backup-options.md AP-6800): blackbox's, like the mocks.
  const backups = createFakeBackupOptions({ available: options.backupOptions !== false });
  if (options.backupFake) backups.set(options.backupFake);
  // The copy somewhere else for review shots (`ok`, `failing`, at Whombat Link `link` or `linkReadOnly`, read-only
  // after Link itself ended `linkEnded`, or none with Whombat Link offered `linkChoice`); none by default, so Backups
  // offers it.
  const offsite = import.meta.env.VITE_FIXTURE_OFFSITE;
  if (options.backupFake?.offsite === undefined) {
    if (offsite === 'ok' || offsite === 'failing' || offsite === 'link' || offsite === 'linkReadOnly')
      backups.set({ offsite, linkChoice: offsite.startsWith('link') });
    if (offsite === 'linkEnded') backups.set({ offsite: 'linkReadOnly', linkChoice: false });
    if (offsite === 'linkChoice') backups.set({ linkChoice: true });
  }
  // Getting one thing back from a backup (backup-look.md AP-6940).
  const look = createFakeBackupLook({
    available: options.backupOptions !== false,
    ...(options.backupLookOpenMs !== undefined ? { openMs: options.backupLookOpenMs } : {}),
  });
  // People and channels (members-channels.md): Settings → People's ops, and a member's session confined to theirs.
  const channelsKind = channelsSeeded(options.channels);
  const people = channelsKind ? channelsFixturesFor(options, channelsKind) : null;
  const account =
    channelsKind === 'member'
      ? { id: 'acc_sam-rivera', name: 'Sam Rivera' }
      : channelsKind === 'admin'
        ? { id: 'acc_ines-laurent', name: 'Inès Laurent' }
        : { id: 'acc_mara', name: 'Mara Okafor' };
  // Whombat Home (home.md): a made-up Home box on the made-up home network, `waiting` with its letters by default.
  const homeBox = homeBoxFixture(options.homeBox, account.name);
  // Box health (`appliance.status`): all-fine by default so existing screens stay unchanged; `attention` opts into
  // a failing away copy and a waiting update.
  const applianceStatus = createFakeApplianceStatus({ scenario: boxHealthFixtureScenario() });
  const handle: FakeHandler = (op, input, context) => {
    const member = people?.call(op, input);
    if (member) return Promise.resolve(member);
    if (op === 'homeBox.call') return homeBox.call(input);
    return (
      places.call(op, input) ??
      backups.call(op, input) ??
      look.call(op, input) ??
      applianceStatus.call(op, input) ??
      rest(op, input, context)
    );
  };
  const downloads = restResources(fetch, FIXTURE_BASE_URL);
  // Fixture mode has no realtime: the made-up Home box's live messages go straight to `homeLive`, which puts them in
  // the cache as `homeBox.message` does.
  if (homeLive) homeBox.subscribeLive?.(homeLive);
  return createFakeSession({
    ...(voice ? withFakeVoice({ handle }, voice) : { handle }),
    // A Finance original is read from the Finance fixture (`financeFixtures.ts`); everything else as the box serves it.
    resources: async (ref) =>
      ref.kind === 'finance-document' ? financeOriginal(fetch, ref) : downloads(ref),
    account,
  }).session;
}

/** A Finance original's bytes from the Finance fixture, as the session's `finance-document` download gives them. */
async function financeOriginal(
  fetch: (url: string, init: RequestInit) => Promise<Response>,
  ref: { burrow: string; documentId: string },
) {
  const res = await fetch(`${FIXTURE_BASE_URL}${fixtureOriginalPath(ref.burrow, ref.documentId)}`, {
    method: 'GET',
  });
  if (!res.ok) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  const contentType = res.headers.get('content-type') ?? 'application/octet-stream';
  return { meta: { contentType, size: bytes.byteLength, name: null, sha256: null }, bytes };
}

/** The level each fixture world's box keeps its battery at: 80 until one is picked there. */
const batteries = new WeakMap<WebFixtureOptions, { choice: number }>();
function batteryOf(options: WebFixtureOptions): { choice: number } {
  let battery = batteries.get(options);
  if (!battery) {
    battery = { choice: 80 };
    batteries.set(options, battery);
  }
  return battery;
}

export const fixtureWorld: FixtureMode = {
  session: fixtureSession,
  createFetch: createWebFixtureFetch,
  settleSeeded,
  seedSettleLive: (queryClient) => seedSettleLive(queryClient),
  canvasSession: createFixtureSession,
  hostMetrics: (options) => {
    if (!hostSeeded(options)) return null;
    const power = powerSeeded(options);
    const battery = batteryOf(options);
    return async (input) => {
      const now = Date.now();
      return hostMetricsFixture(input, now, power && hostPowerFixture(power, now, battery.choice));
    };
  },
  battery: (options) => {
    const power = powerSeeded(options);
    if (!hostSeeded(options) || !power) return null;
    const battery = batteryOf(options);
    return {
      power: async () => hostPowerFixture(power, Date.now(), battery.choice),
      set: async (chargeLimit) => {
        battery.choice = chargeLimit;
        return chargeLimit;
      },
    };
  },
  desk: (options) => deskFixture(options.desk),
  machine: (options) => machineFixture(options.machine),
  voice: (options) => voiceFixture(options.voice),
  screenMode: () => import('../features/screens/screenMode/FixtureScreenMode'),
  homeImportUpload: fakeHomeImportUpload,
  homeBoxes: (options) => {
    const as = homeBoxesFixturePerson(options.homeBoxes);
    if (!as) return null;
    return fixtureHomeBoxHub({
      as,
      whombatName: options.memberships?.[0]?.burrowName ?? 'Burrow HQ',
      // One Whombat: its Home box opens in its own pages, never in another Whombat's.
      open: () => {},
      openWhombat: () => {},
      ...(options.homeJoinMs !== undefined && { joinMs: options.homeJoinMs }),
      ...(options.homeHandoverMs !== undefined && { handoverDelayMs: options.homeHandoverMs }),
      ...(options.homeAssistanceMs !== undefined && { assistanceDelayMs: options.homeAssistanceMs }),
    });
  },
};
