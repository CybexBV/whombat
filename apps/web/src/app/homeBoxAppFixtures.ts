/**
 * A shared Home box in fixture mode (docs/decisions/home.md): Linden Lane, the made-up Home box of
 * `@whombat/client/home-box-app/fake`, reached through the fixture world's Whombat, so the name's menu lists it, its
 * pages open, People works and Add a box finds a Home box showing letters. Off unless asked for, so the rest of fixture
 * mode keeps its one Whombat: `VITE_FIXTURE_HOMEBOXES` or `localStorage['whombat:fixture-homeboxes']` names whose app
 * it is (`owner`, `admin` or `member`).
 */

import { HomeBoxV2Error, type WhombatHomeApi } from '@whombat/client/home-box/v2';
import { joinCodeOf } from '@whombat/client/home-box-app';
import {
  createFakeHomeApp,
  FAKE_HOME_LETTERS,
  type FakeHomeApp,
  type FakeHomePerson,
  type FakeMigrationScenario,
  fakeWhombatHomeCall,
  FAKE_HOME_BOX as HOME_BOX,
  isFakeMigrationScenario,
  FAKE_HOME_KEYS as KEYS,
} from '@whombat/client/home-box-app/fake';
import type { FoundHomeBox, HomeBoxHub, HomeBoxWhombat } from '../features/homeBoxApp/hub';

/** Where the visual checks and a reviewer pick the shared Home box before the page loads. */
export const HOME_BOXES_FIXTURE_KEY = 'whombat:fixture-homeboxes';

/**
 * Where the visual checks and a reviewer pick where the shared Home box's move from Home Assistant stands
 * (`FAKE_MIGRATION_SCENARIOS`); `not_started` when it names none.
 */
export const HOME_MIGRATION_FIXTURE_KEY = 'whombat:fixture-home-migration';

/** The fixture Whombat's device, as the name's menu knows it. */
export const FIXTURE_WHOMBAT_DEVICE = 'fixture-whombat';

const PEOPLE: readonly FakeHomePerson[] = ['owner', 'admin', 'member'];

/** Whose app the shared Home box is in, or null when fixture mode has none. */
export function homeBoxesFixturePerson(option?: FakeHomePerson | false): FakeHomePerson | null {
  if (option === false) return null;
  if (option) return option;
  const env = import.meta.env.VITE_FIXTURE_HOMEBOXES;
  if (env && (PEOPLE as readonly string[]).includes(env)) return env as FakeHomePerson;
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_BOXES_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return stored && (PEOPLE as readonly string[]).includes(stored) ? (stored as FakeHomePerson) : null;
}

/** Where the shared Home box's move from Home Assistant stands in fixture mode. */
export function homeMigrationFixtureScenario(): FakeMigrationScenario {
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_MIGRATION_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return isFakeMigrationScenario(stored) ? stored : 'not_started';
}

export interface FixtureHomeBoxHubOptions {
  as: FakeHomePerson;
  /** The fixture Whombat's name. */
  whombatName: string;
  open: (box: string, path?: string) => void;
  openWhombat: (device: string, path?: string) => void;
  now?: () => Date;
  /** How long the made-up join takes before it waits for the owner (tests make it short). */
  joinMs?: number;
  /** Where the move from Home Assistant stands; `HOME_MIGRATION_FIXTURE_KEY` by default. */
  migration?: FakeMigrationScenario;
}

/** The shared Home box's hub in fixture mode, with the made-up Home box and the fixture Whombat. */
export function fixtureHomeBoxHub(options: FixtureHomeBoxHubOptions): HomeBoxHub & { app: FakeHomeApp } {
  const now = options.now ?? (() => new Date());
  const app = createFakeHomeApp({
    as: options.as,
    now,
    via: { device: FIXTURE_WHOMBAT_DEVICE, name: options.whombatName },
    migration: options.migration ?? homeMigrationFixtureScenario(),
  });
  const listeners = new Set<() => void>();
  let linked = true;
  let cache: { entries: ReturnType<HomeBoxHub['entries']> } | null = null;
  const changed = () => {
    cache = null;
    for (const l of [...listeners]) l();
  };
  app.connection.subscribe(changed);
  const whombat: HomeBoxWhombat = {
    device: FIXTURE_WHOMBAT_DEVICE,
    name: options.whombatName,
    online: true,
    owner: options.as === 'owner',
    speaksHome: true,
    key: KEYS.maraWhombat,
  };
  const whombatApi: WhombatHomeApi = {
    async call(call, input) {
      const answer = fakeWhombatHomeCall(linked ? app : null, call, input as Record<string, unknown>, {
        now,
      });
      if (!answer.ok) throw new HomeBoxV2Error(answer.error);
      if (call === 'unlink') {
        linked = false;
        changed();
      }
      if (call === 'boxes.add') {
        linked = true;
        changed();
      }
      return answer.output as never;
    },
  };
  const identity = { peerId: KEYS.maraBrowser };
  const wait = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        resolve();
      });
    });

  return {
    app,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    entries() {
      if (!cache) cache = { entries: linked ? [app.entry()] : [] };
      return cache.entries;
    },
    whombats: () => [whombat],
    whombatName: (device) => (device === FIXTURE_WHOMBAT_DEVICE ? options.whombatName : null),
    connection: (box) => (linked && box === app.box ? app.connection : null),
    whombatApi: (device) => (device === FIXTURE_WHOMBAT_DEVICE && whombat.owner ? whombatApi : null),
    haApi: (device) => (device === FIXTURE_WHOMBAT_DEVICE && whombat.owner ? whombatApi : null),
    async find(): Promise<FoundHomeBox[]> {
      const out = fakeWhombatHomeCall(app, 'join.find', {}, { now });
      return out.ok ? (out.output as { waiting: FoundHomeBox[] }).waiting : [];
    },
    async join(input) {
      await wait(options.joinMs ?? 600, input.signal);
      if (input.letters.replace(/\s/g, '').toUpperCase() !== FAKE_HOME_LETTERS)
        return { ok: false, error: { code: 'wrong_letters' } };
      const until = new Date(now().getTime() + 10 * 60_000).toISOString();
      const code = joinCodeOf(identity as never);
      input.onWaiting?.({ until, code, home: HOME_BOX.name });
      return {
        ok: 'waiting',
        box: HOME_BOX.key as never,
        fingerprint: HOME_BOX.fingerprint,
        home: HOME_BOX.name,
        until,
      };
    },
    async invite() {
      await wait(options.joinMs ?? 600);
      return { ok: false, error: { code: 'invite', problem: 'used' } };
    },
    async inviteDirect() {
      await wait(options.joinMs ?? 600);
      return { ok: false, error: { code: 'invite', problem: 'used' } };
    },
    // The made-up Home box's own Link lives in the fake app; the browser has no list of its own to keep it in.
    heardOwnLink: () => {},
    joinCode: async () => joinCodeOf(identity as never),
    remember: () => {},
    forget: () => {
      linked = false;
      changed();
    },
    refresh: changed,
    open: options.open,
    openWhombat: options.openWhombat,
    lend: () => () => {},
  };
}
