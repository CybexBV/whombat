/**
 * A shared Home box in fixture mode (docs/decisions/home.md): Linden Lane, the made-up Home box of
 * `@whombat/client/home-box-app/fake`, opened standalone, so the name's menu lists it, its pages open, and People works.
 * Off unless asked for, so the rest of fixture mode keeps its one Whombat: `VITE_FIXTURE_HOMEBOXES` or
 * `localStorage['whombat:fixture-homeboxes']` names whose app it is (`owner`, `admin` or `member`).
 */

import {
  addFakeManyRoutines,
  type FakeRoutineStory,
  isFakeRoutineStory,
} from '@whombat/client/home-box/fake';
import { HomeBoxV2Error, homeV2Lang, type WhombatHomeApi } from '@whombat/client/home-box/v2';
import { type HomeSeen, joinCodeOf } from '@whombat/client/home-box-app';
import {
  createFakeAssistance,
  createFakeBringDemo,
  createFakeHandover,
  createFakeHomeApp,
  FAKE_MOVE_AI_SAFETY_NOW,
  type FakeAccessSetup,
  type FakeAssistance,
  type FakeAssistanceScenario,
  type FakeBringDemo,
  type FakeBringStory,
  type FakeChargerSetup,
  type FakeEnergySetupSetup,
  type FakeHandover,
  type FakeHandoverScenario,
  type FakeHeldScenario,
  type FakeHomeApp,
  type FakeHomeHealthOption,
  type FakeHomeHealthPreset,
  type FakeHomePerson,
  type FakeHouseholdScenario,
  type FakeMigrationScenario,
  type FakeRoomScenario,
  fakeAccessSetup,
  fakeChargerSetup,
  fakeEnergySetupSetup,
  fakeHaFolderZip,
  fakeWhombatHomeCall,
  isFakeAssistanceScenario,
  isFakeBringStory,
  isFakeHandoverScenario,
  isFakeHeldScenario,
  isFakeHomeHealthPreset,
  isFakeHouseholdScenario,
  isFakeMigrationScenario,
  isFakeRoomScenario,
  FAKE_HOME_KEYS as KEYS,
} from '@whombat/client/home-box-app/fake';
import type { HomeMigrateWhombat } from '@whombat/client/home-box-app/react';
import type { HomeBoxHub } from '../features/homeBoxApp/hub';
import { currentLocale } from '../i18n/provider';

/** Where the visual checks and a reviewer pick the shared Home box before the page loads. */
export const HOME_BOXES_FIXTURE_KEY = 'whombat:fixture-homeboxes';

/**
 * Where the visual checks and a reviewer pick where the shared Home box's move from Home Assistant stands
 * (`FAKE_MIGRATION_SCENARIOS`); `not_started` when it names none.
 */
export const HOME_MIGRATION_FIXTURE_KEY = 'whombat:fixture-home-migration';

/** Where a reviewer picks a home without any energy meter (`none`) for the Energy tab's calm page. */
export const HOME_ENERGY_FIXTURE_KEY = 'whombat:fixture-home-energy';

/**
 * Unified opt-in health scenario for fixture mode (`fine` or `attention`): `attention` gives the fixture Whombat a
 * failing away copy and a waiting update, and the fixture Home box 2 devices not responding and 1 person waiting.
 */
export const BOX_HEALTH_FIXTURE_KEY = 'whombat:fixture-box-health';

/**
 * Home-only health scenario override for fixture mode (`fine`, `attention`, `paused`, `legacy`); falls back to
 * `BOX_HEALTH_FIXTURE_KEY` when unset, or keeps the default fixture Home box unchanged when neither is set.
 */
export const HOME_HEALTH_FIXTURE_KEY = 'whombat:fixture-home-health';

/**
 * Where the visual checks and a reviewer pick a story for the living room's room-first page (`FAKE_ROOM_SCENARIOS`:
 * `wall`, `pending`, `offline`, …); without it every room keeps its existing page.
 */
export const HOME_ROOM_FIXTURE_KEY = 'whombat:fixture-home-room';

/**
 * Where the visual checks and a reviewer pick a story of Home's engine holding a control (Home API 2.46,
 * `FAKE_HELD_SCENARIOS`): `another`, another resident chose the kitchen's Ceiling and Garden blind and the living
 * room's Front blind until 22:15, so a switch, slider or Stop on them opens Home's review and only Confirm sends it.
 * With `ask`, the kitchen thermostat asks for confirmation of the exact set point.
 * With `unconfirmed`, the kitchen ceiling light gives no feedback after a switch press.
 * Without it every control goes through as before.
 */
export const HOME_HELD_FIXTURE_KEY = 'whombat:fixture-home-held';

/**
 * `untrusted`: the made-up Home box's calendar clock isn't set (Home API 2.46), so the living room's story and a held
 * control say so and ends read as the time left. `trusted` enables timed reviews. Otherwise the clock is left out.
 */
export const HOME_CLOCK_FIXTURE_KEY = 'whombat:fixture-home-clock';

/**
 * Where the visual checks and a reviewer pick a story for the household views (`FAKE_HOUSEHOLD_SCENARIOS`: `ready`,
 * `calm`, `stale`, `private`, …): Home, Routines, Energy, Activity, the owner's setup and the wall's shared view. It
 * brings the living room's pilot with it (`HOME_ROOM_FIXTURE_KEY`'s story, or `wall`).
 */
export const HOME_HOUSEHOLD_FIXTURE_KEY = 'whombat:fixture-home-household';

/**
 * Where the visual checks and a reviewer pick a story for the owner's handover rehearsal (`FAKE_HANDOVER_SCENARIOS`:
 * `ready`, `interrupted`, `active`, `outside`, …): Settings → Owner tools → Control handover, and the living room's line
 * about its light routines. Without it there is no rehearsal, as on every live Home box.
 */
export const HOME_HANDOVER_FIXTURE_KEY = 'whombat:fixture-home-handover';

/**
 * Where the visual checks and a reviewer pick a story for optional help in Routines (`FAKE_ASSISTANCE_SCENARIOS`:
 * `ready`, `proposal`, `saved`, `paused`, …): the Your choices card and Routines → Optional help. Without it there is
 * no help, as on every live Home box: Home API 2.13 has no call for it.
 */
export const HOME_ASSISTANCE_FIXTURE_KEY = 'whombat:fixture-home-assistance';

/**
 * Where the visual checks and a reviewer start Home on a dashboard (`family`: everyone has a start dashboard, as the
 * design has it; `many`: the same, with the list full, 16 shared and 8 of the owner's own, and an Every light page
 * of 96 lights). Without it the made-up Home box has its dashboards but nobody starts on one, so Home opens as before.
 */
export const HOME_DASHBOARDS_FIXTURE_KEY = 'whombat:fixture-home-dashboards';

/**
 * `on`: the made-up box counts the hall motion rule as a safety item now, so accepting it shows what Home tells an admin
 * (it needs the owner) and the owner (accept it on its own).
 */
export const HOME_SAFETY_NOW_FIXTURE_KEY = 'whombat:fixture-home-safety-now';

/**
 * `paused`: Home paused Good night's Take over (Home API 2.46): Home Assistant refused to switch its “Good night” off,
 * so the automation stays off and its note says why, until someone switches it on to try again or the owner takes it
 * over anyway. Without it no Take over waits for the owner, as before.
 */
export const HOME_TAKEOVER_FIXTURE_KEY = 'whombat:fixture-home-takeover';

/**
 * What the made-up home's car charger is doing, in the words of `fakeChargerSetup`: a story and what differs from it
 * (`charging`, `full home=market`, `waiting blocked=manager_off chargers=2`). Without it a car waits for cheap hours.
 */
export const HOME_CHARGER_FIXTURE_KEY = 'whombat:fixture-home-charger';

/**
 * A whole house's 156 routines instead of the made-up home's own few: `away` while Home Assistant can't be read, `still`
 * while it runs its own version of most.
 */
export const HOME_ROUTINES_FIXTURE_KEY = 'whombat:fixture-home-routines';

/**
 * The made-up home's gate, garage door and lock (Home API 2.55), in the words of `fakeAccessSetup`: a story and what
 * differs from it (`closed`, `openLong hold`, `noRight away`). Without it the home has none, and its counts stay.
 */
export const HOME_ACCESS_FIXTURE_KEY = 'whombat:fixture-home-access';

/**
 * `on`: the fixture home has a keypad in the kitchen, a remote in the study and two plugs there (Home API 2.54). Without
 * it no button is in the home, and its counts stay as they are.
 */
export const HOME_BUTTONS_FIXTURE_KEY = 'whombat:fixture-home-buttons';

/**
 * What the made-up home lets Home do with its energy, in the words of `fakeEnergySetupSetup`: a story and what differs
 * from it (`fresh`, `on refuse=expired`, `rehearsal`). Without it the home is set up and steered.
 */
export const HOME_ENERGY_SETUP_FIXTURE_KEY = 'whombat:fixture-home-energy-setup';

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

/** Whether the fixture home's people start on a dashboard, and whether its list is full. */
function homeDashboardsFixture(): 'none' | 'family' | 'many' {
  try {
    const stored =
      typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_DASHBOARDS_FIXTURE_KEY);
    return stored === 'family' || stored === 'many' ? stored : 'none';
  } catch {
    return 'none';
  }
}

/** Whether the fixture box counts a suggestion as a safety item now. */
function homeSafetyNowFixture(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HOME_SAFETY_NOW_FIXTURE_KEY) === 'on';
  } catch {
    return false;
  }
}

/** Whether the fixture home starts with Good night's Take over paused for the owner (`paused`). */
export function homeTakeOverFixture(): 'paused' | undefined {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HOME_TAKEOVER_FIXTURE_KEY) === 'paused'
      ? 'paused'
      : undefined;
  } catch {
    return undefined;
  }
}

/** What the fixture home's car charger is doing. */
function homeChargerFixture(): FakeChargerSetup | undefined {
  try {
    const stored =
      typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_CHARGER_FIXTURE_KEY);
    return stored ? fakeChargerSetup(stored) : undefined;
  } catch {
    return undefined;
  }
}

/** The fixture home's many routines, or undefined for its own few. */
function homeRoutinesFixture(): FakeRoutineStory | undefined {
  try {
    const stored =
      typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_ROUTINES_FIXTURE_KEY);
    return isFakeRoutineStory(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

/** The fixture home's gate, garage door and lock. */
function homeAccessFixture(): FakeAccessSetup | undefined {
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_ACCESS_FIXTURE_KEY);
    return stored ? fakeAccessSetup(stored) : undefined;
  } catch {
    return undefined;
  }
}

/** What the fixture home lets Home do with its energy. */
function homeEnergySetupFixture(): FakeEnergySetupSetup | undefined {
  try {
    const stored =
      typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_ENERGY_SETUP_FIXTURE_KEY);
    return stored ? fakeEnergySetupSetup(stored) : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the fixture home has buttons to push. */
function homeButtonsFixture(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HOME_BUTTONS_FIXTURE_KEY) === 'on';
  } catch {
    return false;
  }
}

/**
 * What the owner set up in the fixture home (Home API 2.60): `seeded` has cameras, a broker, speakers, weather and
 * triggers; `held` is just restored; `refused` has an older file that didn't read; `onvif` is a box that takes those
 * cameras too; `noPlace` isn't on the map yet. Without it there is nothing, and the home's counts stay.
 */
export const HOME_SOURCES_FIXTURE_KEY = 'whombat:fixture-home-sources';
function homeSourcesFixture(): NonNullable<Parameters<typeof createFakeHomeApp>[0]>['sources'] {
  let story: string | null = null;
  try {
    story = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_SOURCES_FIXTURE_KEY);
  } catch {}
  if (story === 'seeded')
    return { connections: 'seeded', weather: { start: 'on', older: true }, events: 'seeded' };
  if (story === 'held') return { connections: 'held', events: 'held' };
  if (story === 'refused') return { connections: 'older-refused' };
  if (story === 'onvif') return { onvif: true };
  return story === 'noPlace' ? { weather: { noPlace: true } } : undefined;
}

/**
 * What the person's own Whombat is connected to, coming along to Home, and its assistant answering on a connector's page
 * (Home API 2.62, `FAKE_BRING_STORIES`): `choose`, `nopasskey`, `newpasskey`, `later`, `renew` or `older`. Without it the fixture Whombat
 * brings nothing and answers nothing here, as before. `later` opens on a home that has nothing yet, so something comes.
 */
export const HOME_BRING_FIXTURE_KEY = 'whombat:fixture-home-bring';
export function homeBringFixture(): FakeBringStory | undefined {
  try {
    const stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_BRING_FIXTURE_KEY);
    return isFakeBringStory(stored) ? stored : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the fixture home has energy meters (`some`) or none at all. */
function homeEnergyFixture(): 'some' | 'none' {
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(HOME_ENERGY_FIXTURE_KEY) === 'none'
      ? 'none'
      : 'some';
  } catch {
    return 'some';
  }
}

// Exercise both a new home and an older box that shares the current API version.
function connectorFixture() {
  try {
    const scenario =
      typeof localStorage !== 'undefined' && localStorage.getItem('whombat:fixture-home-connectors');
    if (scenario === 'empty') return { empty: true };
    if (scenario === 'legacy') return { connectors: { setup: false as const } };
    // A home full of equipment, with several of one maker.
    if (scenario === 'busy') return { connectors: { busyNetwork: true } };
    // The box may fetch connectors, and a look takes a moment, so its waiting page can be seen.
    if (scenario === 'address') {
      const families = ['nibe-s-series', 'nibe-modbus-40', 'solaredge', 'orcon', 'motion-blinds'];
      const states = Object.fromEntries(families.map((f) => [`c-${f}`, 'download' as const]));
      return { connectors: { address: { lookMs: 400, states } } };
    }
  } catch {
    // A browser can refuse access to local storage.
  }
  return {};
}

// Only the opt-in microphone journey has a simulated local connection.
function speechFixtureOnLan(): boolean {
  try {
    return (
      typeof localStorage !== 'undefined' && localStorage.getItem('whombat:fixture-home-speech') === 'local'
    );
  } catch {
    return false;
  }
}

// An older Home API for a visual journey (`whombat:fixture-home-api` = `2.22`): Migrate from Home Assistant then says the
// Home box updates itself first. All other fixture journeys use the current Home API.
function fixtureHomeApiMinor(): number | null {
  try {
    const said =
      typeof localStorage !== 'undefined' ? localStorage.getItem('whombat:fixture-home-api') : null;
    const m = said ? /^2\.(\d+)$/.exec(said) : null;
    return m?.[1] ? Number(m[1]) : null;
  } catch {
    return null;
  }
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

/** The living room's story in fixture mode, or undefined for the existing room pages. */
export function homeRoomFixtureScenario(): FakeRoomScenario | undefined {
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_ROOM_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return isFakeRoomScenario(stored) ? stored : undefined;
}

/** Home's engine's held control story in fixture mode, or undefined for controls that always go through. */
export function homeHeldFixtureScenario(): FakeHeldScenario | undefined {
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_HELD_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return isFakeHeldScenario(stored) ? stored : undefined;
}

/** Pick a calendar clock for the fixture box, or leave its clock out. */
export function homeClockFixture(): 'trusted' | 'untrusted' | undefined {
  try {
    const clock = typeof localStorage !== 'undefined' && localStorage.getItem(HOME_CLOCK_FIXTURE_KEY);
    return clock === 'trusted' || clock === 'untrusted' ? clock : undefined;
  } catch {
    return undefined;
  }
}

/** The household views' story in fixture mode, or undefined for a home without household goals and plans. */
export function homeHouseholdFixtureScenario(): FakeHouseholdScenario | undefined {
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_HOUSEHOLD_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return isFakeHouseholdScenario(stored) ? stored : undefined;
}

/** The handover rehearsal's story in fixture mode, or undefined for none. */
export function homeHandoverFixtureScenario(): FakeHandoverScenario | undefined {
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_HANDOVER_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return isFakeHandoverScenario(stored) ? stored : undefined;
}

/** Optional help's story in fixture mode, or undefined for none. */
export function homeAssistanceFixtureScenario(): FakeAssistanceScenario | undefined {
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_ASSISTANCE_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  return isFakeAssistanceScenario(stored) ? stored : undefined;
}

/** Health scenario override for the shared Home box in fixture mode, or undefined to keep the default fixture. */
export function homeHealthFixture(): FakeHomeHealthPreset | undefined {
  const env = import.meta.env as Record<string, string | undefined>;
  if (isFakeHomeHealthPreset(env.VITE_FIXTURE_HOME_HEALTH)) return env.VITE_FIXTURE_HOME_HEALTH;
  let stored: string | null = null;
  try {
    stored = typeof localStorage === 'undefined' ? null : localStorage.getItem(HOME_HEALTH_FIXTURE_KEY);
  } catch {
    stored = null;
  }
  if (isFakeHomeHealthPreset(stored)) return stored;
  const shared = env.VITE_FIXTURE_BOX_HEALTH;
  if (shared === 'fine' || shared === 'attention') return shared;
  let sharedStored: string | null = null;
  try {
    sharedStored = typeof localStorage === 'undefined' ? null : localStorage.getItem(BOX_HEALTH_FIXTURE_KEY);
  } catch {
    sharedStored = null;
  }
  return sharedStored === 'fine' || sharedStored === 'attention' ? sharedStored : undefined;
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
  /** Health scenario override; `HOME_HEALTH_FIXTURE_KEY` / `BOX_HEALTH_FIXTURE_KEY` by default. */
  health?: FakeHomeHealthOption;
  /** The living room's story; `HOME_ROOM_FIXTURE_KEY` by default. */
  room?: FakeRoomScenario;
  /** The household views' story; `HOME_HOUSEHOLD_FIXTURE_KEY` by default. */
  household?: FakeHouseholdScenario;
  /** Home's engine's held control story; `HOME_HELD_FIXTURE_KEY` by default, none when neither names one. */
  held?: FakeHeldScenario | false;
  /** `untrusted`: Home's calendar clock isn't set; `HOME_CLOCK_FIXTURE_KEY` by default. */
  clock?: 'trusted' | 'untrusted';
  /** Whether people start on a dashboard; `HOME_DASHBOARDS_FIXTURE_KEY` by default. */
  dashboards?: 'none' | 'family' | 'many';
  /**
   * `paused`: Good night's Take over waits for the owner; `HOME_TAKEOVER_FIXTURE_KEY` by default, none when neither
   * names it.
   */
  takeOver?: 'paused' | false;
  /** The handover rehearsal's story; `HOME_HANDOVER_FIXTURE_KEY` by default, none when neither names one. */
  handover?: FakeHandoverScenario | false;
  /** How long the made-up rehearsal takes to answer (tests make it 0). */
  handoverDelayMs?: number;
  /** Optional help's story; `HOME_ASSISTANCE_FIXTURE_KEY` by default, none when neither names one. */
  assistance?: FakeAssistanceScenario | false;
  /** How long the made-up help takes to answer (tests make it 0). */
  assistanceDelayMs?: number;
  /** What comes along from the fixture Whombat; `HOME_BRING_FIXTURE_KEY` by default, none when neither names a story. */
  bring?: FakeBringStory | false;
}

/** The shared Home box's hub in fixture mode, with the made-up standalone Home box. */
export function fixtureHomeBoxHub(options: FixtureHomeBoxHubOptions): HomeBoxHub & {
  app: FakeHomeApp;
  rehearsal: FakeHandover | null;
  help: FakeAssistance | null;
  /** What `useBringAlong` and `useConnectorHelp` take from the fixture Whombat; null without a story. */
  bring: FakeBringDemo | null;
} {
  const now = options.now ?? (() => new Date());
  const health = options.health ?? homeHealthFixture();
  const room = options.room ?? homeRoomFixtureScenario();
  const household = options.household ?? homeHouseholdFixtureScenario();
  const held = options.held === false ? undefined : (options.held ?? homeHeldFixtureScenario());
  const clock = options.clock ?? homeClockFixture();
  const minor = fixtureHomeApiMinor();
  const charger = homeChargerFixture();
  const access = homeAccessFixture();
  const energySetup = homeEnergySetupFixture();
  const story = options.bring === false ? undefined : (options.bring ?? homeBringFixture());
  const sources =
    homeSourcesFixture() ?? (story === 'renew' ? { connections: 'seeded' as const } : undefined);
  const app = createFakeHomeApp({
    ...connectorFixture(),
    ...(speechFixtureOnLan() && { route: 'home_network' as const }),
    ...(story === 'later' && { empty: true }),
    ...(sources && { sources }),
    get lang() {
      return homeV2Lang(currentLocale());
    },
    ...(minor !== null && { minor }),
    as: options.as,
    now,
    migration: options.migration ?? homeMigrationFixtureScenario(),
    energy: homeEnergyFixture(),
    dashboards: options.dashboards ?? homeDashboardsFixture(),
    ...(homeSafetyNowFixture() && { safetyNow: FAKE_MOVE_AI_SAFETY_NOW }),
    ...(health !== undefined && { health }),
    ...(room !== undefined && { room }),
    ...(household !== undefined && { household }),
    ...(held !== undefined && { held }),
    ...(clock !== undefined && { clock }),
    ...(charger !== undefined && { charger }),
    ...(access !== undefined && { access }),
    ...(homeButtonsFixture() && { buttons: true }),
    ...(energySetup !== undefined && { energySetup }),
  });
  const routines = homeRoutinesFixture();
  if (routines) addFakeManyRoutines(app.rules, routines);
  const takeOver = options.takeOver === false ? undefined : (options.takeOver ?? homeTakeOverFixture());
  if (takeOver === 'paused') {
    const night = app.rules.rows().find((row) => row.name === 'Good night');
    if (night) app.rules.pauseTakeOver(night.rule, 'refused');
  }
  // One rehearsal for the page's life: a reload starts its story again.
  const handoverStory =
    options.handover === false ? undefined : (options.handover ?? homeHandoverFixtureScenario());
  const rehearsal = handoverStory
    ? createFakeHandover({
        scenario: handoverStory,
        owner: options.as === 'owner',
        delayMs: options.handoverDelayMs ?? 250,
      })
    : null;
  // One made-up help for the page's life, for the fixture person's role: a reload starts its story again.
  const helpStory =
    options.assistance === false ? undefined : (options.assistance ?? homeAssistanceFixtureScenario());
  const help = helpStory
    ? createFakeAssistance({
        scenario: helpStory,
        role: options.as,
        delayMs: options.assistanceDelayMs ?? 250,
      })
    : null;
  // Only the owner's own Whombat brings something along, as only the owner connects things to the home.
  const bring =
    story && options.as === 'owner'
      ? createFakeBringDemo(app, story, {
          device: FIXTURE_WHOMBAT_DEVICE,
          name: options.whombatName,
          now,
          lang: () => homeV2Lang(currentLocale()),
        })
      : null;
  const listeners = new Set<() => void>();
  let kept = true;
  // A name given in its Settings or on Manage, as the browser's own list would keep it.
  let named: string | null = null;
  let cache: { entries: ReturnType<HomeBoxHub['entries']> } | null = null;
  const changed = () => {
    cache = null;
    for (const l of [...listeners]) l();
  };
  // What the name menu's home row says: the made-up home's session, as the browser's own sessions say it.
  const seenListeners = new Set<() => void>();
  let seen: HomeSeen | null = null;
  let lastSeen: string | null = null;
  app.connection.subscribe(() => {
    seen = null;
    changed();
    for (const l of [...seenListeners]) l();
  });
  const identity = { peerId: KEYS.maraBrowser };
  // The fixture Whombat, the person's own when they own the Home box: it reaches the made-up Home Assistant.
  const whombatApi: WhombatHomeApi = {
    async call(call, input) {
      const answer = fakeWhombatHomeCall(app, call, input as Record<string, unknown>, { now });
      if (!answer.ok) throw new HomeBoxV2Error(answer.error);
      return answer.output as never;
    },
  };
  const haWhombats: readonly HomeMigrateWhombat[] =
    options.as === 'owner'
      ? [
          {
            device: FIXTURE_WHOMBAT_DEVICE,
            name: options.whombatName,
            api: whombatApi,
            folder: fakeHaFolderZip,
          },
        ]
      : [];
  const wait = (ms: number) =>
    new Promise<void>((resolve) => {
      setTimeout(resolve, ms);
    });

  return {
    app,
    rehearsal,
    handover: (box) => (kept && box === app.box ? rehearsal : null),
    help,
    assistance: (box) => (kept && box === app.box ? help : null),
    bring,
    ...(bring && { assistantSources: () => bring.sources }),
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    entries() {
      if (!cache) cache = { entries: kept ? [named ? { ...app.entry(), name: named } : app.entry()] : [] };
      return cache.entries;
    },
    seen(box) {
      if (!kept || box !== app.box) return null;
      if (seen) return seen;
      const st = app.connection.state();
      if (st.phase === 'open') lastSeen = now().toISOString();
      seen = { phase: st.phase, route: st.phase === 'open' ? (st.reach?.route ?? null) : null, lastSeen };
      return seen;
    },
    subscribeSeen(listener) {
      seenListeners.add(listener);
      return () => {
        seenListeners.delete(listener);
      };
    },
    // The made-up home's session is open from the start: nothing to open for the menu.
    look: () => {},
    connection: (box) => (kept && box === app.box ? app.connection : null),
    async inviteDirect() {
      await wait(options.joinMs ?? 600);
      return { ok: false, error: { code: 'invite', problem: 'used' } };
    },
    heardOwnLink: () => {},
    joinCode: async () => joinCodeOf(identity as never),
    remember: () => {
      kept = true;
      changed();
    },
    rename: (box, name) => {
      const next = name.trim();
      if (box !== app.box || !next || next === (named ?? app.entry().name)) return;
      named = next;
      changed();
    },
    forget: () => {
      kept = false;
      changed();
    },
    refresh: changed,
    open: options.open,
    openWhombat: options.openWhombat,
    haWhombats: () => haWhombats,
    haLooking: () => false,
    holdWhombats: () => {},
  };
}
