/**
 * The app's data services: client, realtime and query cache over one appliance session (AP-10): every call, event,
 * resource and upload goes through it. A box's session comes from `ManagedRoot` (through the relay or straight to the
 * box); `VITE_FIXTURES=1` (and Storybook, tests) opens one on an in-memory box serving the mock world from
 * `@whombat/fixtures` (hermes-engine-app.md AP-5303), with no realtime.
 */
import { QueryClient } from '@tanstack/react-query';
import {
  type BatteryApi,
  type BluetoothApi,
  batteryApi,
  bluetoothApi,
  createClient,
  type HardwareLoader,
  type HostMetricsLoader,
  hardwareLoader,
  hostMetricsLoader,
  type NetworkApi,
  networkApi,
  type Realtime,
  type WhombatClient,
} from '@whombat/client';
import { DESK_QUERY_KEY, DESK_SCREENS_CHANGED, type DeskApi, deskApi } from '@whombat/client/desk';
import type { HomeBoxApi } from '@whombat/client/home-box/api';
import type { ControlApi, ManagedWhombats, PasskeyPlatform } from '@whombat/client/managed';
import {
  applyHomeBoxMessage,
  applyLiveQueryDefaults,
  createQueries,
  type WhombatQueries,
} from '@whombat/client/query';
import {
  type ApplianceSession,
  type CommandTracker,
  createCommandTracker,
  createSessionRealtime,
  withMemberBootstrap,
} from '@whombat/client/session';
import { VOICE_QUERY_KEY, type VoiceApi, voiceApi } from '@whombat/client/voice';
import { createObjectUrlCache, type ObjectUrlCache, type ResourceBlobStore } from '@whombat/client/web';
import type { Edition } from '@whombat/protocol/session';
import type { HomeBoxHub } from '../features/homeBoxApp/hub';
import type { UnifiedSwitch } from '../features/unified/unifiedSwitch';
import { currentLocale } from '../i18n/provider';
import type { ManagedAgents } from '../managed/knownAgents';
import type { ManagedWebPush } from '../managed/webPush';
import type { WebFixtureOptions } from './fixtureFetch';
import { type FixtureMode, fixtureMode } from './fixtureMode';
import type { OpenTiming } from './openTiming';
import { type BurrowMemory, createBurrowMemory } from './routing/currentBurrow';

/**
 * The burrows this browser's viewer is a member of (members-channels.md), so a member's first ask for the bootstrap is
 * made here at once; a browser that can't keep it asks the box first.
 */
const MEMBER_KEY = 'whombat:member-of';
const memberMemory = {
  has(burrow: string): boolean {
    try {
      return (globalThis.localStorage?.getItem(MEMBER_KEY) ?? '').split(' ').includes(burrow);
    } catch {
      return false;
    }
  },
  set(burrow: string, member: boolean): void {
    try {
      const known = new Set((globalThis.localStorage?.getItem(MEMBER_KEY) ?? '').split(' ').filter(Boolean));
      if (member) known.add(burrow);
      else known.delete(burrow);
      globalThis.localStorage?.setItem(MEMBER_KEY, [...known].join(' '));
    } catch {
      // Nothing kept: the next load asks the box first.
    }
  },
};

/** Whether this browser knows its viewer is a member of this burrow (their first reads are theirs only). */
export function isRememberedMember(burrow: string): boolean {
  return memberMemory.has(burrow);
}

export interface AppServices {
  /** The current opening's local measurements; absent for fixtures and isolated screens. */
  openTiming?: OpenTiming;
  client: WhombatClient;
  /** Null in fixture mode (the mock world sends no events). */
  realtime: Realtime | null;
  queryClient: QueryClient;
  queries: WhombatQueries;
  fixtures: boolean;
  /** The mock world fixture mode runs on (its canvases' local hub); null on a box's session. */
  fixtureWorld: FixtureMode | null;
  /**
   * The hosted app's demo (docs/app/decisions/look-around.md): every screen says so in the shell's notice slot, and
   * Leave goes back to the sign-in page. Null everywhere else.
   */
  demo: { leave: () => void } | null;
  /** The session the client talks through. */
  session: ApplianceSession;
  /** Decrypted resources as object URLs (attachments, pictures on thing pages). */
  resources: ObjectUrlCache;
  /**
   * Pictures on thing pages (contracts 0.121, CT-1000; service-dashboards.md AP-4562): the `thing-image` stream,
   * shown from `blob:` object URLs (the same cache as `resources`).
   */
  thingImages: ObjectUrlCache;
  /** Durable command states of the mutations started here (AP-14). */
  commands: CommandTracker;
  /** A box's session's extras (status panels, devices); null in fixture mode. */
  managed: ManagedContext | null;
  /** The burrow the burrow-less paths open, remembered per tab and browser (AP-361). */
  burrowMemory: BurrowMemory;
  /**
   * How the box is doing (`host.metrics`, box-status.md AP-1137): the session op, or fixture mode's box
   * (`VITE_FIXTURE_HOST=1`; null without it).
   */
  hostMetrics: HostMetricsLoader | null;
  /**
   * The box's own screen as a desk display (`desk.*`, desk-display-web.md AP-3001): the session's ops, or fixture
   * mode's screen (`VITE_FIXTURE_DESK`; null without it).
   */
  desk: DeskApi | null;
  /**
   * The machine itself (`host.network`, `host.wifi.*`, `host.hardware`; hardware-support-web.md AP-3222): the session's
   * ops, or fixture mode's machine (`VITE_FIXTURE_MACHINE`; null without it).
   */
  network: NetworkApi | null;
  hardware: HardwareLoader | null;
  /** The box's Bluetooth (`host.bluetooth*`; bluetooth-web.md AP-3711), as `network`. */
  bluetooth: BluetoothApi | null;
  /**
   * The battery's level while plugged in (`host.metrics`' power, `host.battery.set`; Whombat battery-care.md): the
   * session's, or fixture mode's box with a battery (null without one).
   */
  battery: BatteryApi | null;
  /**
   * Voice typing (`voice.*` and the `dictation` upload; docs/decisions/dictation.md): the session's, in fixture mode too
   * (its box answers with the fake speech service of `VITE_FIXTURE_VOICE`, or as a box without one).
   */
  voice: VoiceApi;
  /**
   * Whombat Home's one request (`homeBox.call`; docs/decisions/home.md): the session's, in fixture mode too (its box
   * answers with the made-up Home box of `VITE_FIXTURE_HOMEBOX`, `waiting` by default).
   */
  homeBox: HomeBoxApi;
  /**
   * The person's shared Home boxes (docs/decisions/home.md): those their Whombats link and those this browser joined,
   * and this browser's own session with each. Null where the app has none (fixture mode unless asked for).
   */
  homeBoxes: HomeBoxHub | null;
}

/** What managed screens need beyond the burrow app (set by `ManagedRoot`). */
export interface ManagedContext {
  applianceId: string;
  applianceName: string | null;
  /** This browser's key fingerprint. */
  deviceFingerprint: string;
  appliancePeerId: string;
  applianceFingerprint: string;
  /** Always false since BX-01 (no kit at the claim); kept for the shape. */
  kitPending: boolean;
  /**
   * Open the recovery kit journey (“Make a kit”, a Whombat from before the passkey); absent where there is none (the box's
   * own page): its buttons are hidden.
   */
  onKit?(): void;
  /**
   * Open bringing a Whombat back (Whombat backup-options.md BKO-28, BKO-29, BKO-34): where a restore stands (finish it, try
   * again), or `later` on a Whombat that started fresh. Absent where the app can't (the box's own page).
   */
  onBringBack?(later: boolean): void;
  /** Open the guided single-passkey migration wizard (`/migrate`); absent on a box's own page. */
  onMigrate?(): void;
  /** Sign out of the cloud account (clears every local cache). */
  signOut(): void;
  /** Back to the appliance list. */
  switchAppliance(): void;
  /** The burrow name's menu (whombat-switcher.md AP-3080): the organization's Whombats, and opening another one. */
  whombats?: ManagedWhombats;
  /**
   * The app holds several Whombats (app.whombat.com, unified-app.md): the name's menu offers All Whombats and each
   * Whombat with what waits there.
   */
  unified?: UnifiedSwitch;
  /** Called when the user edits this Whombat's purpose or accent colour, so the name's menu shows it at once. */
  onPurposeChanged?: (update: { purpose: string | null; accent: string | null }) => void;
  /**
   * The person's Whombats' agents as this browser remembers them (agent-looks.md): the look picker, the name ideas and
   * the name clash notice compare with them. Absent where no other Whombat can be known (the box's own page, fixtures).
   */
  agents?: ManagedAgents;
  /** Browser notifications through control (MA-18). */
  push?: ManagedWebPush;
  /** Control (the cloud account's session) and this appliance's organization: organization invitations (G-01). */
  control?: ControlApi;
  /** Owner-signed personal passkey list upload to Control (works with or without a Control login). */
  personalPasskeys?: Pick<ControlApi, 'personalPasskeyPut'>;
  orgId?: string;
  /** The organization's name: a new burrow starts with it (AP-75). */
  orgName?: string | null;
  /** This browser's passkeys (PK-06, passkeys.md AP-793); null where it has no WebAuthn. */
  passkeys?: PasskeyPlatform | null;
  /** This browser's key (its PeerId): the nudge is remembered per key and Whombat (AP-794). */
  devicePeerId?: string;
  /**
   * The box's own page (HE-50; hermes-engine-app.md AP-5325): no control behind it, so no passkeys (they belong to the
   * hosted app's name) and no notifications; `secure` is false on the plain-HTTP local-network page. Absent: the hosted
   * app.
   */
  page?: {
    kind: 'box';
    secure: boolean;
    /** The page is the box's own address (its setup made the passkey there); absent: not known. */
    atAddress?: boolean;
    /**
     * The own-address host this page is at (its current one, or the old one for 30 days after a change); null or
     * absent elsewhere.
     */
    host?: string | null;
    /** Its setup came from the account site's link page (Link your Whombat was its first step). */
    fromLink?: boolean;
    /** Its setup had the person's email from the account site (Who are you? wasn't asked). */
    knowsAccount?: boolean;
  };
  /**
   * The box's edition as its page learnt it before connecting (CT-1300); absent on the hosted app, where the session's
   * `welcome.edition` says it (`useEdition`; AP-5429).
   */
  edition?: Edition;
}

export interface CreateServicesOptions {
  /** Serve fixtures (a session on the in-memory box) when no `session` is given. Defaults to `VITE_FIXTURES=1`. */
  fixtures?: boolean | WebFixtureOptions;
  /**
   * The mock world to serve them from: fixture mode's own by default; the hosted app's demo hands in the one it loaded
   * on demand (a production build has no fixture mode, WE-02).
   */
  world?: FixtureMode;
  /** The hosted app's demo: its way back to the sign-in page (docs/app/decisions/look-around.md). */
  demo?: { leave: () => void };
  /** Replace the realtime (`null` = none). */
  realtime?: Realtime | null;
  queryClient?: QueryClient;
  /** Talk through this appliance session (AP-10). */
  session?: ApplianceSession;
  managed?: ManagedContext;
  /** Where the open burrow is remembered (tests); the browser's storage by default. */
  burrowMemory?: BurrowMemory;
  /** The person's shared Home boxes (the hosted app's, over all their Whombats); fixture mode makes its own. */
  homeBoxes?: HomeBoxHub | null;
  /** Optional encrypted persistent backing store for immutable raster image attachments. */
  resourceStore?: ResourceBlobStore;
}

export function fixturesFromEnv(): boolean {
  return import.meta.env.VITE_FIXTURES === '1' || import.meta.env.VITE_FIXTURES === 'true';
}

export function createQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: false } },
  });
  applyLiveQueryDefaults(qc);
  return qc;
}

function lazyHomeBoxApi(session: ApplianceSession, locale: () => string | undefined): HomeBoxApi {
  let inner: Promise<HomeBoxApi> | null = null;
  const load = () => {
    inner ??= import('@whombat/client/home-box/api')
      .then((m) => m.homeBoxApi(session, locale))
      .catch((err) => {
        inner = null;
        throw err;
      });
    return inner;
  };
  return {
    call: (call, input) => load().then((api) => api.call(call, input)),
    uploadImport: (input, options) =>
      load().then((api) => {
        if (!api.uploadImport) throw new Error('Home import upload unavailable');
        return api.uploadImport(input, options);
      }),
  };
}

export function createAppServices(options: CreateServicesOptions = {}): AppServices {
  const fixtureOption = options.fixtures ?? fixturesFromEnv();
  const fixtureOptions = typeof fixtureOption === 'object' ? fixtureOption : {};
  // A production build has no fixture mode (WE-02): it always talks to its Whombat.
  const fixtures = !options.session && fixtureOption !== false ? (options.world ?? fixtureMode) : null;
  if (!options.session && !fixtures)
    throw new Error(
      'No session: a box’s session, or fixture mode (VITE_FIXTURES, for development, tests and Storybook).',
    );
  const queryClient = options.queryClient ?? createQueryClient();
  // Fixture mode sends no events: the settled cards' world puts its thinking agents in the cache (AP-734, AP-735).
  if (fixtures?.settleSeeded(fixtureOptions)) fixtures.seedSettleLive(queryClient);

  // Fixture mode's speech service answers on its session; its changes refetch `voice.get` as `voice.changed` does.
  const voiceHere = fixtures ? fixtures.voice(fixtureOptions) : null;
  voiceHere?.onChange(() => void queryClient.invalidateQueries({ queryKey: VOICE_QUERY_KEY }));
  const client = createClient({
    // A member's session has no bootstrap of its own: the client makes theirs (members-channels.md).
    session: withMemberBootstrap(
      options.session ??
        // Fixture mode sends no events: the made-up Home box's live messages patch the cache as `homeBox.message` does.
        (fixtures as NonNullable<typeof fixtures>).session(fixtureOptions, voiceHere, (message) =>
          applyHomeBoxMessage(queryClient, message),
        ),
      { remembered: memberMemory },
    ),
    validateResponses: import.meta.env.DEV,
  });
  const session = client.session;
  const realtime =
    options.realtime !== undefined ? options.realtime : fixtures ? null : createSessionRealtime(session);
  const resources = createObjectUrlCache(
    () => session,
    options.resourceStore ? { store: options.resourceStore } : {},
  );
  // Fixture mode sends no events: its screen’s changes refetch `desk.get` as `desk.changed` does (AP-3012).
  const deskHere = fixtures ? fixtures.desk(fixtureOptions) : null;
  const machine = fixtures ? fixtures.machine(fixtureOptions) : null;
  deskHere?.desk.onChange(() => {
    void queryClient.invalidateQueries({ queryKey: DESK_QUERY_KEY });
    // Settings → Screens (3.6) as `desk.changed` refetches it.
    for (const queryKey of DESK_SCREENS_CHANGED) void queryClient.invalidateQueries({ queryKey });
  });
  return {
    client,
    realtime,
    queryClient,
    queries: createQueries(client),
    fixtures: fixtures !== null,
    fixtureWorld: fixtures,
    demo: options.demo ?? null,
    session,
    resources,
    thingImages: resources,
    commands: createCommandTracker(() => session),
    managed: options.managed ?? null,
    burrowMemory: options.burrowMemory ?? createBurrowMemory(options.managed?.applianceId),
    hostMetrics: fixtures ? fixtures.hostMetrics(fixtureOptions) : hostMetricsLoader(session),
    desk: fixtures ? (deskHere?.api ?? null) : deskApi(session),
    network: fixtures ? (machine?.network ?? null) : networkApi(session),
    hardware: fixtures ? (machine?.hardware ?? null) : hardwareLoader(session),
    bluetooth: fixtures ? (machine?.bluetooth ?? null) : bluetoothApi(session),
    battery: fixtures ? fixtures.battery(fixtureOptions) : batteryApi(session),
    voice: voiceApi(session),
    // Fixture mode's Whombat takes Bring in's zip itself; a box's session sends it to the box.
    homeBox: fixtures
      ? { ...lazyHomeBoxApi(session, currentLocale), uploadImport: fixtures.homeImportUpload }
      : lazyHomeBoxApi(session, currentLocale),
    homeBoxes: options.homeBoxes ?? (fixtures ? fixtures.homeBoxes(fixtureOptions) : null),
  };
}
