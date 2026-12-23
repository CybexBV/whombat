/**
 * Whombat Home 2 in the demo world (docs/decisions/home.md): the made-up shared Home box, Linden Lane
 * (`@whombat/client/home-box-app/fake`), which the demo's own Whombat links for Mara, its owner. It shows in the
 * switcher, opens with today's Home screens and People, and Settings → Whombat Home lists it. The demo's Whombat
 * answers its own Home calls with the made-up ones (`fakeWhombatHomeCall`), so joining shows the letters the made-up
 * Home box shows. Its move from Home Assistant hasn't started, and the demo's Whombat reaches the made-up Home
 * Assistant, so the move runs from its first step to Take over and Hand back. Its owner's Settings also offer the
 * made-up handover rehearsal (Control handover), its living room the room's line beside it, and Routines the made-up
 * optional help for the reading lamp: Home API 2.13 has no call for any of them, so only this world shows them. Nothing reaches a network; the phone's own list lives in memory.
 *
 * With `EXPO_PUBLIC_WHOMBAT_HOME=new` the demo phone also has a Home box nobody has set up yet (`demoFreshHome`), for
 * a household's first use on a simulator: its rooms and nothing else, claimed by this phone, reached as a real one is.
 */

import {
  homeV2Lang,
  joinHomeBoxOverPipe,
  OwnHomeBox,
  parseHomeV2Output,
  type WhombatHomeApi,
} from '@whombat/client/home-box/v2';
import { memoryOwnHomeBoxStore } from '@whombat/client/home-box-app';
import {
  createFakeAssistance,
  createFakeBringDemo,
  createFakeHandover,
  createFakeHomeApp,
  type FakeBringDemo,
  type FakeHomeApp,
  fakeHaFolderZip,
  fakeWhombatHomeCall,
  isFakeBringStory,
} from '@whombat/client/home-box-app/fake';
import {
  FAKE_WORLD_HOME_LETTERS,
  FakeWorldHome,
  fakeWorldHomeScenario,
} from '@whombat/client/home-box-app/fake-world';
import { createFakeWorldHomeBox, fakeWorldStreamPipe } from '@whombat/client/home-box-app/fake-world-box';
import { deriveSeedKeypair, hexToBytes } from '@whombat/core/audit';
import {
  type ByteStream,
  fingerprint,
  memoryByteStreamPair,
  peerIdFromEd25519PublicKey,
  type WebSocketLike,
} from '@whombat/secure-channel';
import type { HomeDevice } from '../homeBoxApp/device';
import { memoryHomeIdentityStore } from '../homeBoxApp/stores';
import { deviceLocale } from '../i18n/locale';

/** The demo's own Whombat, as the made-up Home box knows it. */
export const DEMO_WHOMBAT = 'demo-whombat';

let app: FakeHomeApp | null = null;
let device: HomeDevice | null = null;

/** Connectors the made-up box fetches itself, so a device of theirs is added by its address. */
const DEMO_FETCHED = {
  'c-solaredge': 'download',
  'c-motion-blinds': 'download',
  'c-nibe-s-series': 'download',
  'c-orcon': 'download',
} as const;

/**
 * Other networks for Linden Lane, to see connecting devices: `full` is a home with many makers around it, on a box that
 * fetches ready-made connectors; `older` the same on a box from before 2.62; `empty` a box with nothing connected yet.
 */
const DEMO_NETWORKS: Readonly<Record<string, Partial<Parameters<typeof createFakeHomeApp>[0]>>> = {
  full: { connectors: { busyNetwork: true, address: { lookMs: 1500, states: DEMO_FETCHED } } },
  older: { minor: 61, connectors: { busyNetwork: true } },
  empty: { empty: true },
};

/**
 * The made-up box shares the phone's clock. The chat demo freezes time, which would make each new alarm read
 * stale on arrival and make review tokens expire before the person could use them.
 */
export function demoHomeApp(
  whombatName = 'Home Whombat',
  home = process.env.EXPO_PUBLIC_WHOMBAT_HOME,
): FakeHomeApp {
  app ??= createFakeHomeApp({
    ...DEMO_NETWORKS[home ?? ''],
    lang: homeV2Lang(deviceLocale()),
    as: 'owner',
    via: { device: DEMO_WHOMBAT, name: whombatName },
    migration: 'not_started',
    household: 'ready',
    // A gate, a garage door and a lock to open, close and set up; the demo is at home.
    access: {},
  });
  return app;
}

let bring: FakeBringDemo | null = null;
/**
 * What the demo's own Whombat is connected to, coming along to Linden Lane, and its assistant answering on a connector's
 * page: what `useBringAlong` and `useConnectorHelp` take. Only with `EXPO_PUBLIC_WHOMBAT_HOME_BRING` set to one of the stories
 * the website's `whombat:fixture-home-bring` knows; null otherwise, as in a Home app, which holds no session with a Whombat.
 */
export function demoHomeBring(
  whombatName = 'Home Whombat',
  story = process.env.EXPO_PUBLIC_WHOMBAT_HOME_BRING,
): FakeBringDemo | null {
  if (!isFakeBringStory(story)) return null;
  bring ??= createFakeBringDemo(demoHomeApp(whombatName), story, {
    device: DEMO_WHOMBAT,
    name: whombatName,
    lang: () => homeV2Lang(deviceLocale()),
  });
  return bring;
}

/**
 * Whether this demo build also has the Home box nobody has set up yet. Only a demo build reads it: a signed-in phone
 * never gets a demo device, so its Home boxes never answer with made-up ones.
 */
export function demoFreshHomeWanted(value = process.env.EXPO_PUBLIC_WHOMBAT_HOME): boolean {
  return value === 'new';
}

/** The demo phone's part of Whombat Home. */
export function demoHomeDevice(whombatName = 'Home Whombat'): HomeDevice {
  if (device) return device;
  const own = memoryOwnHomeBoxStore();
  const identity = memoryHomeIdentityStore();
  const phoneName = () => 'Phone';
  const fresh = demoFreshHomeWanted() ? demoFreshHome({ own, identity, phoneName }) : null;
  device = {
    own,
    identity,
    appVersion: 'demo',
    phoneName,
    // The fresh home's made-up home network; the demo has no other.
    ...(fresh && { webSocket: fresh.webSocket }),
    demo: {
      app: demoHomeApp(whombatName),
      whombat: { device: DEMO_WHOMBAT, name: whombatName },
      // The rehearsal's proposal, one for the app's life, slow enough to show that it is being read.
      handover: createFakeHandover({ scenario: 'ready', delayMs: 150 }),
      // Optional help for the reading lamp, off at first, for Mara as the owner; as slow as the rehearsal.
      assistance: createFakeAssistance({ scenario: 'ready', role: 'owner', delayMs: 150 }),
      moveWhombat: { api: demoWhombatHomeApi(demoHomeApp(whombatName)), folder: demoHaFolder },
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

/* A home nobody has set up yet ----------------------------------------------------------------------------------- */

/** The fresh home's name: another than Linden Lane's, so the switcher tells the two apart. */
export const DEMO_FRESH_HOME_NAME = 'Birch Row';
/** Who claims it on this phone: the demo's owner. */
const DEMO_FRESH_OWNER = 'Mara Okafor';
/** Its key, the same at every start, from a seed of the demo's own. */
const FRESH_KEYPAIR = deriveSeedKeypair('birch-row', 'whombat-demo-fresh-home');

export interface DemoFreshHome {
  /** Its key. */
  readonly box: string;
  /**
   * This phone's WebSocket on the made-up home network: the Home box answers its letters and the person's sealed
   * session at its address, as a real one does on the home's Wi-Fi; any other address doesn't answer.
   */
  webSocket(url: string): WebSocketLike;
  /** Settles once this phone claimed it and keeps it in its own list; rejects when the claim failed. */
  readonly claimed: Promise<void>;
}

/**
 * The fake world's new home (`fakeWorldHomeScenario('new')`: Linden Lane's rooms, no device, routine or scene; Zigbee
 * finds a colour bulb, a door sensor, a plug and later a bedside lamp, which say they switched a moment after asked),
 * running in the app. This phone claims it with its letters at the start, as its first owner, and keeps it in its own
 * list like a Home box it joined; its pages then open over the phone's own connection code, on the made-up home
 * network. It lives as long as the app does.
 */
export function demoFreshHome(
  phone: Pick<HomeDevice, 'own' | 'identity' | 'phoneName'>,
  options: { now?: () => Date } = {},
): DemoFreshHome {
  const now = options.now ?? (() => new Date());
  const key = peerIdFromEd25519PublicKey(hexToBytes(FRESH_KEYPAIR.publicKey));
  const scenario = fakeWorldHomeScenario('new', {
    now: now(),
    key: { seed: FRESH_KEYPAIR.secretKey, key, fingerprint: fingerprint(key) },
    networks: [],
  });
  if (!scenario) throw new Error('The fake world has no new home');
  const record = FakeWorldHome.parse({ ...scenario, name: DEMO_FRESH_HOME_NAME });
  const box = createFakeWorldHomeBox({
    home: record,
    publicKey: FRESH_KEYPAIR.publicKey,
    // Kept in memory for the app's life, like the demo's other Home box.
    save: () => {},
    now,
  });
  const channel = (which: 'letters' | 'app'): ByteStream => {
    const [mine, theirs] = memoryByteStreamPair();
    box.accept(which, theirs, 'app', 'home_network');
    return mine;
  };

  const claimed = (async () => {
    const outcome = await joinHomeBoxOverPipe({
      pipe: fakeWorldStreamPipe(channel('letters')),
      appIdentity: await phone.identity.get(),
      letters: FAKE_WORLD_HOME_LETTERS,
      name: DEMO_FRESH_OWNER,
      joiner: { kind: 'phone', device: phone.phoneName() },
    });
    if (outcome.ok !== true) throw new Error('The fresh home didn’t let this phone claim it');
    const home = box.home();
    phone.own.put(
      OwnHomeBox.parse({
        box: home.key,
        fingerprint: home.fingerprint,
        name: outcome.homeBoxName,
        handle: home.handle,
        address: home.address,
        ownLink: false,
        joined: now().toISOString(),
      }),
    );
  })();
  // A claim that failed leaves the home out of the list; the dial below says it doesn't answer.
  claimed.catch(() => {});

  return {
    box: key,
    claimed,
    webSocket(url) {
      const at = HOME_NETWORK_URL.exec(url);
      const which = at && at[1] === record.address ? (at[2] as 'app' | 'letters') : null;
      // The session waits for the claim, so the first try never meets a Home box that doesn't know this phone yet.
      return new FreshHomeSocket(which === 'app' ? claimed : Promise.resolve(), () =>
        which ? channel(which) : null,
      );
    },
  };
}

/** `ws://<address>:<port>/<channel>` on the home network. */
const HOME_NETWORK_URL = /^wss?:\/\/([^/:]+)(?::\d+)?\/(app|letters)$/;

const CONNECTING = 0;
const OPEN = 1;
const CLOSED = 3;

type SocketEvent = { data?: ArrayBuffer; code?: number };
type SocketListener = (event: SocketEvent) => void;

/**
 * A WebSocket the made-up Home box answers inside the app: each message one chunk of the stream its channel reads.
 * It opens once `ready` settles, unless the dial gave up first, and fails as a real one does where nothing answers.
 */
class FreshHomeSocket implements WebSocketLike {
  binaryType = 'arraybuffer';
  readyState = CONNECTING;
  private end: ByteStream | null = null;
  private readonly listeners = new Map<string, Set<SocketListener>>();

  constructor(ready: Promise<void>, connect: () => ByteStream | null) {
    void ready.then(
      () => this.open(connect),
      () => this.open(() => null),
    );
  }

  addEventListener(type: string, listener: SocketListener): void {
    const set = this.listeners.get(type) ?? new Set<SocketListener>();
    this.listeners.set(type, set);
    set.add(listener);
  }

  removeEventListener(type: string, listener: SocketListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  send(data: Uint8Array<ArrayBuffer>): void {
    if (this.readyState !== OPEN || !this.end) throw new Error('WebSocket is not open');
    this.end.write(new Uint8Array(data));
  }

  close(code = 1000): void {
    if (this.readyState === CLOSED) return;
    void this.end?.close().catch(() => {});
    this.drop(code);
  }

  private emit(type: string, event: SocketEvent): void {
    for (const listener of [...(this.listeners.get(type) ?? [])]) listener(event);
  }

  private open(connect: () => ByteStream | null): void {
    // The dial gave up meanwhile: the Home box never hears of it.
    if (this.readyState !== CONNECTING) return;
    const end = connect();
    if (!end) {
      this.readyState = CLOSED;
      this.emit('error', {});
      this.emit('close', { code: 1006 });
      return;
    }
    this.end = end;
    this.readyState = OPEN;
    this.emit('open', {});
    void this.pump(end);
  }

  private async pump(end: ByteStream): Promise<void> {
    try {
      for (;;) {
        const chunk = await end.read();
        if (chunk === null) return this.drop(1000);
        this.emit('message', { data: chunk.slice().buffer });
      }
    } catch {
      this.drop(1006);
    }
  }

  /** Ends it from either side, once. */
  private drop(code: number): void {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    if (code !== 1000) this.end?.abort(new Error('Out of reach'));
    this.emit('close', { code });
  }
}
