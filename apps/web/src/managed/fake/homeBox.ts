/**
 * The managed fake world's Whombat Home box (docs/decisions/home.md): absent unless a journey picks a scenario, then
 * kept in `localStorage` beside the world's own record, so a reload keeps who joined. The Home box runs in the page
 * (`@whombat/client/home-box-app/fake-world-box`), the world's Whombats answer their own Home calls and carry its
 * tunnels (`…/fake-world-whombat`), and `window.__WHOMBAT_FAKE__.homeBox` drives it (`FakeWorldHomeControls`).
 */
import {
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
import { fingerprint, peerIdFromEd25519PublicKey } from '@whombat/secure-channel';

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

  const controls: FakeWorldHomeControls = {
    scenario(name, scenarioOptions) {
      // This page's Home box stops keeping its record: the next load starts from the scenario.
      box?.stop();
      store(
        fakeWorldHomeScenario(name, {
          now: now(),
          key: { seed: KEYPAIR.secretKey, key: KEY, fingerprint: fingerprint(KEY) },
          networks: options.devices,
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
    reachable(on) {
      const home = need();
      // Out of reach: every tunnel ends as the Whombats lose it, then the Whombats say their links are down.
      if (!on) whombats.closeAll('unreachable');
      home.setReachable(on);
    },
    goodDays: (n) => need().migration.goodDays(n),
    migration: () => box?.migration.migration() ?? null,
  };

  return {
    controls,
    call: (asker, input) => (box ? whombats.call(asker, input) : null),
    reset() {
      box?.stop();
      store(null);
    },
  };
}
