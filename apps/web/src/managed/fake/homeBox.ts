/**
 * The managed fake world's Whombat Home box (docs/decisions/home.md): absent unless a journey picks a scenario, then
 * kept in `localStorage` beside the world's own record, so a reload keeps who joined. The Home box runs in the page
 * (`@whombat/client/home-box-app/fake-world-box`) and answers at its own address while its own Link is on: the page's
 * WebSockets to that host reach it here, so the apps open it as they open a real one. The world's Whombats still
 * answer their own Home calls (`…/fake-world-whombat`), and `window.__WHOMBAT_FAKE__.homeBox` drives it
 * (`FakeWorldHomeControls`).
 */
import {
  FAKE_WORLD_HOME_HOST,
  FAKE_WORLD_HOME_STORAGE_KEY,
  FakeWorldHome,
  type FakeWorldHomeControls,
  fakeWorldHomeScenario,
} from '@whombat/client/home-box-app/fake-world';
import {
  createFakeWorldHomeBox,
  type FakeWorldHomeBox,
  fakeWorldHomeSummary,
} from '@whombat/client/home-box-app/fake-world-box';
import {
  createFakeWorldWhombats,
  type FakeWorldWhombatAsker,
} from '@whombat/client/home-box-app/fake-world-whombat';
import { deriveSeedKeypair, hexToBytes } from '@whombat/core/audit';
import {
  type ByteStream,
  fingerprint,
  memoryByteStreamPair,
  peerIdFromEd25519PublicKey,
} from '@whombat/secure-channel';

/** Its device id at Whombat's account service, which its Link code names (`linkCode(name, 'homebox')`). */
export const FAKE_WORLD_HOME_DEVICE = 'dev_4C1DE7A5';
/** The name its own address takes when the account service gives it one: `FAKE_WORLD_HOME_HOST`. */
export const FAKE_WORLD_HOME_LABEL = FAKE_WORLD_HOME_HOST.split('.')[0] as string;
/** The claim secret its screen shows while nobody claimed it (`https://<host>/c/<secret>`). */
const CLAIM_SECRET = 'kxqmtr';

/** Its key, the same on every load and in every journey, from a seed of the fake world's own. */
const KEYPAIR = deriveSeedKeypair('linden-lane', 'whombat-fake-world-home');
const KEY = peerIdFromEd25519PublicKey(hexToBytes(KEYPAIR.publicKey));

export interface FakeWorldHomeOptions {
  /** The fake world's Whombats (device ids): the Home box is on each one's home network. */
  devices: readonly string[];
  /** The device id of a fake Whombat's key. */
  deviceOf: (key: string) => string | null;
  publish: (device: string, topic: string, event: { type: string; [k: string]: unknown }) => void;
  /** The topic a Whombat tells its person on that its links changed (`me:<principal>`). */
  personTopic: string;
  now?: () => Date;
}

export interface FakeWorldHomeHost {
  controls: FakeWorldHomeControls;
  /** A fake Whombat's answer to `homeBox.call`; null while there is no Home box, so the world answers as before. */
  call(asker: FakeWorldWhombatAsker, input: unknown): unknown | null;
  /** Its own Link goes on, as when the account service adds its code; false while there is no Home box. */
  linkOn(): boolean;
  /** Its box on the account's Link as control lists it: with its claim link while nobody claimed it. */
  linked<T extends { host: string | null; claimUrl?: string }>(box: T): T;
  /** The world starts over: no Home box from the next load. */
  reset(): void;
}

function load(): FakeWorldHome | null {
  try {
    const raw = localStorage.getItem(FAKE_WORLD_HOME_STORAGE_KEY);
    if (!raw) return null;
    const parsed = FakeWorldHome.safeParse(JSON.parse(raw));
    return parsed.success && parsed.data.key === KEY ? parsed.data : null;
  } catch {
    return null;
  }
}

function store(home: FakeWorldHome | null): void {
  try {
    if (home) localStorage.setItem(FAKE_WORLD_HOME_STORAGE_KEY, JSON.stringify(home));
    else localStorage.removeItem(FAKE_WORLD_HOME_STORAGE_KEY);
  } catch {
    // Storage off: the Home box lasts this page only.
  }
}

export function createFakeWorldHome(options: FakeWorldHomeOptions): FakeWorldHomeHost {
  const now = options.now ?? (() => new Date());
  const record = load();
  let box: FakeWorldHomeBox | null = null;
  const whombats = createFakeWorldWhombats({ box: () => box, publish: options.publish, now });
  if (record)
    box = createFakeWorldHomeBox({
      home: record,
      publicKey: KEYPAIR.publicKey,
      save: store,
      now,
      deviceOf: options.deviceOf,
      onLinks: (keys) => {
        for (const key of keys) {
          const device = options.deviceOf(key);
          if (device) whombats.linksChanged(device, options.personTopic);
        }
      },
    });
  const need = (): FakeWorldHomeBox => {
    if (!box) throw new Error('No Home box in the fake world: pick a scenario and reload first');
    return box;
  };
  const current = () => box?.home() ?? load();

  installOwnAddress(() => box);

  const controls: FakeWorldHomeControls = {
    scenario(name, scenarioOptions) {
      // This page's Home box stops keeping its record: the next load starts from the scenario.
      box?.stop();
      store(
        fakeWorldHomeScenario(name, {
          now: now(),
          key: { seed: KEYPAIR.secretKey, key: KEY, fingerprint: fingerprint(KEY) },
          networks: options.devices,
          ...(scenarioOptions?.backupLate && { backupLate: true }),
          ...(scenarioOptions?.migration && { migration: scenarioOptions.migration }),
        }),
      );
    },
    state() {
      const home = current();
      return home ? fakeWorldHomeSummary(home, now()) : null;
    },
    letters: () => current()?.letters ?? null,
    otherJoins: (input) => need().otherJoins(input),
    ownerAnswers: (answer) => need().ownerAnswers(answer),
    inviteJoins: (input) => need().inviteJoins(input),
    reachable(on) {
      const home = need();
      // Out of reach: every tunnel ends as the Whombats lose it, then the Whombats say their links are down.
      if (!on) whombats.closeAll('unreachable');
      home.setReachable(on);
      if (!on) ownAddressSockets.closeAll();
    },
    invite: (input) => need().invite(input),
    goodDays: (n) => need().migration.goodDays(n),
    migration: () => box?.migration.migration() ?? null,
  };

  return {
    controls,
    call: (asker, input) => (box ? whombats.call(asker, input) : null),
    linkOn() {
      box?.linkOn();
      return box !== null;
    },
    linked(linked) {
      const unclaimed = box !== null && box.home().people.length === 0;
      return unclaimed && linked.host
        ? { ...linked, claimUrl: `https://${linked.host}/c/${CLAIM_SECRET}` }
        : linked;
    },
    reset() {
      box?.stop();
      store(null);
    },
  };
}

/* Its own address ------------------------------------------------------------------------------------------------- */

const OPEN = 1;
const CLOSED = 3;

/** The page's sockets to the Home box's own address that are open now, so taking it out of reach ends them. */
const ownAddressSockets = {
  open: new Set<FakeOwnAddressSocket>(),
  closeAll() {
    for (const socket of [...this.open]) socket.drop(1006);
  },
};

/**
 * A WebSocket to `wss://<FAKE_WORLD_HOME_HOST>/<channel>` that the Home box in the page answers: each message one chunk
 * of the stream its channel reads, as a real Home box's own address carries them. It fails as a real one does when the
 * Home box doesn't answer there (its own Link off, or out of reach).
 */
class FakeOwnAddressSocket extends EventTarget {
  binaryType = 'arraybuffer';
  readyState = 0;
  readonly bufferedAmount = 0;
  private end: ByteStream | null = null;

  constructor(
    readonly url: string,
    reach: (channel: 'letters' | 'app', stream: ByteStream) => boolean,
  ) {
    super();
    const channel = new URL(url).pathname.replace(/^\//, '');
    setTimeout(() => {
      const [mine, theirs] = memoryByteStreamPair();
      if ((channel !== 'app' && channel !== 'letters') || !reach(channel, theirs)) {
        this.readyState = CLOSED;
        this.dispatchEvent(new Event('error'));
        this.dispatchEvent(new CloseEvent('close', { code: 1006 }));
        return;
      }
      this.end = mine;
      this.readyState = OPEN;
      ownAddressSockets.open.add(this);
      this.dispatchEvent(new Event('open'));
      void this.pump(mine);
    }, 0);
  }

  private async pump(end: ByteStream) {
    try {
      for (;;) {
        const chunk = await end.read();
        if (chunk === null) return this.drop(1000);
        const data = chunk.slice().buffer;
        this.dispatchEvent(new MessageEvent('message', { data }));
      }
    } catch {
      this.drop(1006);
    }
  }

  send(data: Uint8Array<ArrayBuffer>) {
    if (this.readyState !== OPEN || !this.end) throw new Error('WebSocket is not open');
    this.end.write(new Uint8Array(data));
  }

  close(code = 1000) {
    if (this.readyState === CLOSED) return;
    void this.end?.close().catch(() => {});
    this.drop(code);
  }

  /** Ends it from either side, once, as the browser says it. */
  drop(code: number) {
    if (this.readyState === CLOSED) return;
    this.readyState = CLOSED;
    ownAddressSockets.open.delete(this);
    if (code !== 1000) this.end?.abort(new Error('Out of reach'));
    this.dispatchEvent(new CloseEvent('close', { code }));
  }
}

/**
 * Whombat's relay for the fake world: it answers an open-route dial with 4404, as the real relay does for a Home box
 * that doesn't take open streams yet, so the apps go on to the own address without leaving the page.
 */
class FakeOpenRelaySocket extends EventTarget {
  binaryType = 'arraybuffer';
  readyState = 0;
  readonly bufferedAmount = 0;
  constructor(readonly url: string) {
    super();
    setTimeout(() => {
      this.readyState = CLOSED;
      this.dispatchEvent(new CloseEvent('close', { code: 4404 }));
    }, 0);
  }
  send() {
    throw new Error('WebSocket is not open');
  }
  close() {
    this.readyState = CLOSED;
  }
}

/** Whombat's relay hosts the open route goes to (`DEFAULT_OPEN_RELAY_URL` and its workers). */
function isOpenRelayHost(host: string): boolean {
  return host === 'relay.whombat.com' || host.endsWith('.relay.whombat.com');
}

let installed = false;

/**
 * Makes the page's WebSockets to the Home box's own address reach the Home box in the page, and to Whombat's relay
 * a refusal (any other address still gets the browser's own), so every part of the apps that opens a Home box works
 * unchanged and nothing leaves the page for it.
 */
function installOwnAddress(box: () => FakeWorldHomeBox | null): void {
  if (installed || typeof globalThis.WebSocket !== 'function') return;
  installed = true;
  const Browser = globalThis.WebSocket;
  const reach = (channel: 'letters' | 'app', stream: ByteStream) => {
    const home = box();
    if (!home?.answers()) return false;
    home.accept(channel, stream, 'app', 'own_link');
    return true;
  };
  const Fake = function (this: unknown, url: string | URL, protocols?: string | string[]) {
    const href = String(url);
    try {
      const host = new URL(href).host;
      if (host === FAKE_WORLD_HOME_HOST) return new FakeOwnAddressSocket(href, reach);
      if (isOpenRelayHost(host)) return new FakeOpenRelaySocket(href);
    } catch {
      // Not a URL the fake knows: the browser's own says so.
    }
    return new Browser(href, protocols);
  } as unknown as typeof WebSocket;
  Object.assign(Fake, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });
  Fake.prototype = Browser.prototype;
  globalThis.WebSocket = Fake;
}
