/**
 * A made-up shared Home box for fixture mode, the phone's demo and tests (docs/decisions/home.md): Linden Lane from
 * Home API 2's examples, with Mara (the owner), Teo (a member, with two Whombats) and Ines (an admin), one join waiting
 * and one open invite. The person's session with it answers the home's calls from the made-up home of 1.2
 * (`../homeBox/fake`) and People's calls from a list kept here, and says what changed as the Home box would. The
 * made-up Whombat answers its own calls: the Home box it links, the one showing letters, and joining by them.
 */
import { sha256Hex } from '@whombat/core/audit';
import { type DevicePage, HOME_API as HOME_API_1 } from '@whombat/home-api';
import {
  AppSensorsInput,
  answerForMinor,
  type CameraLiveInput,
  HOME_ACCESS_MINOR,
  HOME_API,
  HOME_APP_SENSORS_MINOR,
  HOME_ASSISTANT_HOST_MINOR,
  HOME_CALLS,
  HOME_DASHBOARD_PLANNER_MINOR,
  HOME_ENERGY_PRICES_MINOR,
  HOME_MOVE_IN_MINOR,
  HOME_NATIVE_CONTROL_MINOR,
  type HomeCallInput,
  type HomeCallName,
  type HomeCallOutput,
  type HomeError,
  type HomeLiveMessage,
  type HomeRole,
  homeAnswerOutput,
  type InviteRow,
  type JoinRow,
  type LinkedBox,
  type LinkJob,
  type OwnWayIn,
  type PersonRow,
  readCall,
  type TargetClock,
  TargetsPage,
  waterFlowSpoken,
  type You,
} from '@whombat/home-api/v2';
import {
  APP_SENSOR_EXAMPLES,
  CALL_EXAMPLES,
  HOME_BOX,
  KEYS,
  PEOPLE,
  WAYS,
} from '@whombat/home-api/v2/examples';
import { createFakeHomeBox, type FakeHomeBox } from '../homeBox/fake';
import { createFakeAccess, type FakeAccess, type FakeAccessSetup, isAccessCall } from '../homeBox/fakeAccess';
import { createFakeButtons, type FakeButtons } from '../homeBox/fakeButtons';
import { createFakeCharger, type FakeChargerSetup } from '../homeBox/fakeCharger';
import { createFakeDashboardHousehold } from '../homeBox/fakeDashboardHousehold';
import { createFakeHomeDashboards, FAKE_EXTRA_LIGHTS } from '../homeBox/fakeDashboards';
import { createFakeHomeEnergy } from '../homeBox/fakeEnergy';
import type { FakePricePreset } from '../homeBox/fakeEnergyPrices';
import {
  createFakeEnergySetup,
  type FakeEnergySetupSetup,
  fakeEnergySteersCharger,
} from '../homeBox/fakeEnergySetup';
import { createFakeHomeHealth } from '../homeBox/fakeHealth';
import { createFakeInsights, isInsightsCall } from '../homeBox/fakeInsights';
import {
  createFakeMigration,
  type FakeMigration,
  type FakeMigrationScenario,
  fakeHaCandidates,
  fakeHaHandOver,
} from '../homeBox/fakeMigration';
import { createFakeHomeModes } from '../homeBox/fakeModes';
import { createFakeHomeQuickAccess } from '../homeBox/fakeQuickAccess';
import { createFakeHomeRules, type FakeHomeRules } from '../homeBox/fakeRules';
import type { HomeBoxEntry } from '../homeBox/v2/boxes';
import type { HomeAppSession, HomeLiveEvent, HomeSessionState } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { createFakeAssistantChoices, fakeAssistantDevice } from './agentChoiceFake';
import { createFakeAssistantHost, fakeAssistantHostStatus } from './assistantHostFake';
import type { HomeConnection, HomeConnectionState } from './connection';
import { createDemoAlarm, isAlarmCall } from './fakeAlarm';
import { isAlarmLiveCall } from './fakeAlarmLive';
import { createDemoAppSensors } from './fakeAppSensors';
import { fakeHomeBackups, fakeMaintenance, fakeRecoveryCheck } from './fakeBackups';
import { createDemoCameras, isCameraCall, isCameraLiveCall } from './fakeCameras';
import { createFakeConnectorBox, type FakeConnectorOptions, isConnectorCall } from './fakeConnectorBox';
import { createDemoEquipment, isEquipmentCall } from './fakeEquipmentReview';
import { createFakeHeldControl, type FakeHeldAnswer, type FakeHeldScenario } from './fakeHeldControl';
import { createFakeHousehold, type FakeHousehold, type FakeHouseholdScenario } from './fakeHousehold';
import { createDemoMedia, isMediaCall } from './fakeMedia';
import { createFakeMoveAi } from './fakeMoveAi';
import { createFakeMoveIn } from './fakeMoveIn';
import { createFakeHomeNotify } from './fakeNotify';
import { createFakeHomeRemoteHelp, type FakeHomeRemoteHelp } from './fakeRemoteHelp';
import {
  createFakeRoomPilot,
  FAKE_PILOT_ROOM,
  type FakeRoomPilot,
  type FakeRoomScenario,
} from './fakeRoomPilot';
import { createDemoSafety, isSafetyCall } from './fakeSafety';
import { createDemoSetup, type FakeSourcesOptions, isDemoSetupCall } from './fakeSetupCalls';
import { createDemoWorkflows, isWorkflowCall } from './fakeWorkflows';
import { seedRoomPilotMemory } from './roomPilotMemory';
import { createFakeWorkshop } from './workshopFake';

export {
  FAKE_ACCESS_STORIES,
  FAKE_GARAGE,
  FAKE_GATE,
  FAKE_LOCK,
  type FakeAccessSetup,
  type FakeAccessStory,
  fakeAccessSetup,
} from '../homeBox/fakeAccess';
/** The made-up dashboards' ids, for tests that open one. */
export {
  FAKE_CHARGER_STORIES,
  type FakeChargerSetup,
  fakeChargerSetup,
} from '../homeBox/fakeCharger';
export { FAKE_DASHBOARD_IDS, FAKE_MANY_LIGHTS } from '../homeBox/fakeDashboards';
export {
  FAKE_ENERGY_RULE,
  FAKE_ENERGY_SETUP_STORIES,
  FAKE_ENERGY_UNITS,
  type FakeEnergySetupSetup,
  fakeEnergySetupSetup,
} from '../homeBox/fakeEnergySetup';
export { fakeHaFolderZip } from '../homeBox/fakeMigration';
/** The Home box's side of each person's assistant choice (2.47), and their devices' sessions with it, for tests. */
export { createFakeAssistantChoiceBox, createFakeAssistantChoices } from './agentChoiceFake';
export type { FakeAssistantHost, FakeAssistantHostOptions } from './assistantHostFake';
export {
  createFakeAssistantHost,
  FAKE_ASSISTANT_HOST_CODE,
  fakeAssistantHostStatus,
} from './assistantHostFake';
export { FAKE_ADDRESSES } from './fakeConnectorAddress';
export { FAKE_TWO_CHANNEL_DASHBOARD, FAKE_TWO_CHANNEL_DASHBOARD_2_15 } from './fakeDashboardChannels';
export { FAKE_CALENDARS } from './fakeEventsSetup';
export { FAKE_MOVE_AI_SAFETY_NOW } from './fakeMoveAi';

/** Who the made-up Home box sees: its owner Mara, its admin Ines, or its member Teo. */
export const FAKE_HOME_PEOPLE = ['owner', 'admin', 'member'] as const;
export type FakeHomePerson = (typeof FAKE_HOME_PEOPLE)[number];

/** Named health scenarios for fixture mode and box health tests. */
export const FAKE_HOME_HEALTH_PRESETS = ['fine', 'attention', 'paused', 'legacy', 'backup'] as const;
export type FakeHomeHealthPreset = (typeof FAKE_HOME_HEALTH_PRESETS)[number];

export function isFakeHomeHealthPreset(value: unknown): value is FakeHomeHealthPreset {
  return typeof value === 'string' && (FAKE_HOME_HEALTH_PRESETS as readonly string[]).includes(value);
}

/**
 * Overrides what the fake Home box reports for health reads (`overview.health`, `overview.pause`, `joins`):
 * - `fine`: all devices fine, control on, no joins waiting;
 * - `attention`: 2 devices not responding and 1 person waiting to join;
 * - `paused`: all devices fine, control paused by the owner, no joins waiting;
 * - `legacy`: simulates Home API 2.7 (no `overview.health`), control on, no joins waiting;
 * - `backup`: all devices fine, but its `settings` say the nightly backup is late and the last update went back.
 */
export type FakeHomeHealthOption =
  | FakeHomeHealthPreset
  | {
      /** Override `overview.health` counts; `null` simulates a Home box below Home API 2.8 (no `health` field). */
      devices?: { notResponding: number; batteryLow: number } | null;
      /** Start with control paused, or specify exact `since`/`by` values. */
      paused?: boolean | { since: string | null; by: string | null };
      /** Number of people waiting to join (0–4). */
      joinsWaiting?: number;
      /** The newest nightly backup is from two and a half days ago. */
      backupLate?: boolean;
      /** The last update didn't start well and the home went back. */
      updateWentBack?: boolean;
    };

/** The letters the made-up Home box shows, for joining it in the demo. */
export const FAKE_HOME_LETTERS = 'KXQMTR';
/** The made-up Home box's own address while its own Link is on. */
export const FAKE_HOME_OWN_HOST = 'linden.whombat.app';

export interface FakeHomeAppOptions {
  connectors?: FakeConnectorOptions;
  /** Cameras, players, brokers, weather and triggers the owner set up in the app (2.60). */
  sources?: FakeSourcesOptions;
  /** Start with Linden Lane's rooms and no devices, like the managed new-home fixture. */
  empty?: boolean;
  readonly assistantHost?: import('@whombat/home-api/v2').AssistantHostStatus;
  /** Language of the invented garden names when the demo starts. */
  lang?: 'en' | 'nl';
  /** More discoveries than will fit in each family's budget. */
  manyPushCandidates?: boolean;
  /** Whose app this is. */
  as?: FakeHomePerson;
  route?: 'home_network' | 'own_link';
  now?: () => Date;
  /** The person's Whombat the move from Home Assistant names (its device in the pool, and its name). */
  via?: { device: string; name: string };
  /**
   * Where the move from Home Assistant starts (Home API 2.4). Without it the move hasn't started and the Home box keeps
   * the examples' Home Assistant connection; `not_started` has none.
   */
  migration?: FakeMigrationScenario;
  /** How long the AI move's run reads before it is ready (tests); 1.5 s by default. */
  moveAiMs?: number;
  /** `none`: a home with no energy meter, for the Energy tab's calm page (Home API 2.8). */
  energy?: 'some' | 'none';
  /** Linden Lane has a contract. A new home starts with downloads and price control off. */
  prices?: FakePricePreset;
  /** The car charger's story (Home API 2.52, `../homeBox/fakeCharger`): a car waiting for tonight's cheap hours. */
  charger?: FakeChargerSetup;
  /** A gate, a garage door and a lock (Home API 2.55, `../homeBox/fakeAccess`), from a story; none by default. */
  access?: FakeAccessSetup;
  /** What Home may do with the energy (Home API 2.56, `../homeBox/fakeEnergySetup`): set up and on by default. */
  energySetup?: FakeEnergySetupSetup;
  /** A keypad, a remote and two plugs in the study (Home API 2.54, `../homeBox/fakeButtons`); none by default. */
  buttons?: boolean;
  /** How long until the study's remote is heard while someone looks for a button; null: it is never pushed. */
  buttonHeardMs?: number | null;
  /** Health scenario override; omitted keeps the default Linden Lane fixture unchanged. */
  health?: FakeHomeHealthOption;
  /**
   * A story for the living room's pilot page (Home API 2.13, `./fakeRoomPilot`). Without it the made-up home has no
   * targets and every room keeps its existing page.
   */
  room?: FakeRoomScenario;
  /**
   * A story for the household views (Home API 2.13, `./fakeHousehold`): goals, plans, decisions, the owner's impact and
   * diagnostics and the wall's shared projection. It brings the living room's pilot with it (its `room` story, or
   * `wall`).
   */
  household?: FakeHouseholdScenario;
  /**
   * A story of Home's one engine holding a control (Home API 2.46, `./fakeHeldControl`): `another`, another resident
   * chose the kitchen's ceiling light and garden blind and the living room's front blind, so a control on them sends
   * nothing and opens Home's review; `ask`, the kitchen thermostat's set point is set to Ask me, so a press sends nothing
   * and Home asks the person to confirm that exact value. Without it every control goes through as before.
   */
  held?: FakeHeldScenario;
  /**
   * `untrusted`: Home's calendar clock isn't set (Home API 2.46). The living room's pages and a held control say so,
   * and the apps show ends as the time left. Without it the made-up home leaves its clock out.
   */
  clock?: TargetClock;
  /**
   * `family`: everyone starts on a dashboard as the design has it (Home API 2.14). Without it the dashboards are there
   * but nobody has a start one, so Home opens as before.
   */
  /**
   * `many` is `family` with as many dashboards as a Home box keeps (Home API 2.16): 16 shared and 8 of the owner's
   * own, one of them a page of every light in a home of 96, with “All off” for the home and each floor.
   */
  dashboards?: 'none' | 'family' | 'many';
  /** A Home box at 2.14: it says it speaks 2.14 and answers a dashboard whole, every page at once. */
  wholeDashboards?: boolean;
  /** Add the two player scenes for editor and press rehearsals. */
  seedMediaScenes?: boolean;
  /** The Home API minor of major 2 the Home box says it speaks and answers as; the newest by default. */
  minor?: number;
  /**
   * Suggestions of the AI move (by id) the Home box counts as safety items now, though they weren't when made: from
   * 2.16 an accept of one that this call may not accept answers it in `safety` and leaves it proposed.
   */
  safetyNow?: readonly string[];
}

export interface FakeHomeApp {
  readonly box: string;
  /** The person's connection to it, open from the start. */
  readonly connection: HomeConnection;
  readonly session: HomeAppSession;
  /** The Home box as the name menu lists it. */
  entry(): HomeBoxEntry;
  /** What the made-up Whombat answers to `boxes` for its owner. */
  linked(): LinkedBox;
  /** The made-up home itself, to change a value or drop the link in a test. */
  readonly home: FakeHomeBox;
  /** Its automations and scenes (Home API 2.1), to make Home Assistant stop answering in a test. */
  readonly rules: FakeHomeRules;
  /** Its buttons (Home API 2.54), to push one in a test. */
  readonly buttons: FakeButtons;
  /** The move from Home Assistant (Home API 2.4). */
  readonly migration: FakeMigration;
  /** The living room's pilot story, when one was asked for. */
  readonly roomPilot: FakeRoomPilot | null;
  /** The household views' story, when one was asked for. */
  readonly household: FakeHousehold | null;
  /** Takes the Home box out of reach (`false`) or back. */
  setReachable(on: boolean): void;
  /**
   * The code its own Link waits with until the owner adds it to their Whombat account (Home API 2.3), reported while the
   * Link is on; null: none (added already, or a Home box a Whombat linked).
   */
  setOwnLinkPending(pending: { code: string; url: string; expiresAt: string } | null): void;
  /** A Home box message, as the Home box sends it in the session. */
  emit(message: HomeLiveMessage): void;
  /** The car charger does something else from now on (Home API 2.52), and the apps are told. */
  tellCharger(setup: FakeChargerSetup): void;
  /** Its gate, garage door and lock (Home API 2.55), for something that happens at the door itself. */
  readonly access: FakeAccess;
  /** Another story for what Home does with the energy (Home API 2.56), and the apps are told. */
  tellEnergySetup(setup: FakeEnergySetupSetup): void;
  /** Its safety sensors (Home API 2.59), to set one off. */
  readonly safety: ReturnType<typeof createDemoSafety>;
  /** What became of a connection the owner made (Home API 2.60): its login stopped working, say. */
  readonly connectionBecame: ReturnType<typeof createDemoSetup>['became'];
  /** Remote help (Home API 2.7): support connects, works and leaves. */
  readonly remoteHelp: FakeHomeRemoteHelp['support'];
}

const iso = (d: Date) => d.toISOString();

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

interface ResolvedHomeHealthOverride {
  devices?: { notResponding: number; batteryLow: number } | null;
  paused?: boolean | { since: string | null; by: string | null };
  joinsWaiting?: number;
  legacyApi?: boolean;
  backupLate?: boolean;
  updateWentBack?: boolean;
}

function resolveHealthOption(option: FakeHomeHealthOption | undefined): ResolvedHomeHealthOverride | null {
  if (!option) return null;
  if (typeof option === 'object') {
    return {
      ...(option.devices !== undefined && { devices: option.devices }),
      ...(option.paused !== undefined && { paused: option.paused }),
      ...(option.joinsWaiting !== undefined && { joinsWaiting: option.joinsWaiting }),
      ...(option.devices === null && { legacyApi: true }),
      ...(option.backupLate !== undefined && { backupLate: option.backupLate }),
      ...(option.updateWentBack !== undefined && { updateWentBack: option.updateWentBack }),
    };
  }
  switch (option) {
    case 'fine':
      return { devices: { notResponding: 0, batteryLow: 0 }, paused: false, joinsWaiting: 0 };
    case 'attention':
      return { devices: { notResponding: 2, batteryLow: 0 }, paused: false, joinsWaiting: 1 };
    case 'paused':
      return { devices: { notResponding: 0, batteryLow: 0 }, paused: true, joinsWaiting: 0 };
    case 'legacy':
      return { devices: null, paused: false, joinsWaiting: 0, legacyApi: true };
    case 'backup':
      return {
        devices: { notResponding: 0, batteryLow: 0 },
        paused: false,
        joinsWaiting: 0,
        backupLate: true,
        updateWentBack: true,
      };
  }
}

function initialJoins(base: readonly JoinRow[], count: number | undefined): JoinRow[] {
  if (count === undefined) return clone(base as JoinRow[]);
  const target = Math.max(0, Math.min(4, Math.floor(count)));
  if (target === 0) return [];
  const first = base[0];
  if (!first) return [];
  const rows: JoinRow[] = [clone(first)];
  for (let i = 1; i < target; i++) {
    rows.push({
      ...clone(first),
      join: `hj_fakejoin${String(i).padStart(8, 'a')}` as JoinRow['join'],
      name: `Guest ${i + 1}`,
    });
  }
  return rows;
}

/** This fake is one app session, so a draft of the setup calls has one owner. */
const FAKE_SESSION = Symbol('fake session');

/** A Home box shared by three people, from Home API 2's examples, seen by one of them. */
export function createFakeHomeApp(options: FakeHomeAppOptions = {}): FakeHomeApp {
  const now = options.now ?? (() => new Date());
  const as = options.as ?? 'owner';
  const via = options.via ?? { device: 'fixture-whombat', name: 'Home Whombat' };
  const healthOverride = resolveHealthOption(options.health);
  const startPaused = healthOverride?.paused === true || typeof healthOverride?.paused === 'object';
  const many = options.dashboards === 'many';
  const home = createFakeHomeBox({
    world: startPaused ? 'paused' : 'paired',
    now,
    owner: PEOPLE.mara.name,
    empty: options.empty,
    ...(options.buttons && { buttons: true }),
    ...(options.access && { access: options.access }),
    ...(many && { extraLights: FAKE_EXTRA_LIGHTS }),
  });
  const boxMinor = options.minor ?? (options.wholeDashboards ? 14 : HOME_API.minor);
  const reportedApi = healthOverride?.legacyApi
    ? { major: 2, minor: 7 }
    : boxMinor < HOME_API.minor
      ? { major: 2, minor: boxMinor }
      : HOME_API;
  const energy = createFakeHomeEnergy({
    now,
    meters: options.energy ?? 'some',
    prices:
      reportedApi.minor < HOME_ENERGY_PRICES_MINOR
        ? 'off'
        : (options.prices ?? (options.empty ? 'off' : 'contract')),
  });
  // A charger Home only gives advice about has no choice on its own card either.
  let energyStory = options.energySetup;
  let chargerStory = options.charger;
  const makeCharger = () =>
    createFakeCharger({
      now,
      setup:
        fakeEnergySteersCharger(energyStory) || chargerStory?.blocked
          ? chargerStory
          : { ...chargerStory, blocked: 'not_linked' },
      here: options.energy !== 'none' && !options.empty,
      prices: energy.quarters,
    });
  let charger = makeCharger();
  const makeEnergySetup = (setup?: FakeEnergySetupSetup) =>
    createFakeEnergySetup({
      now,
      setup,
      here: options.energy !== 'none' && !options.empty,
      priced: () => energy.quarters().length > 0,
    });
  let energySetup = makeEnergySetup(options.energySetup);

  // People, from the examples: Mara's own view, then everyone as the owner sees them.
  const examplePeople = CALL_EXAMPLES.people.output.people as unknown as PersonRow[];
  let people: PersonRow[] = clone(examplePeople);
  const maraYou = clone(CALL_EXAMPLES.me.output) as unknown as You;
  let invites: InviteRow[] = clone(CALL_EXAMPLES.invites.output.invites) as unknown as InviteRow[];
  let joins: JoinRow[] = initialJoins(
    CALL_EXAMPLES.joins.output.joins as unknown as JoinRow[],
    healthOverride?.joinsWaiting,
  );
  let ownLink = {
    on: false,
    state: 'off' as 'off' | 'connecting' | 'connected' | 'unreachable',
    since: null as string | null,
    host: null as string | null,
  };
  let ownLinkPending: { code: string; url: string; expiresAt: string } | null = null;
  const ownLinkNow = () => (ownLink.on && ownLinkPending ? { ...ownLink, pending: ownLinkPending } : ownLink);
  /** The owner's update channel (2.2, `updates.channel.set`): a Home box starts on Production. */
  let internetUpdates = false;
  let channel: 'stable' | 'beta' = 'stable';
  const exampleConnection = CALL_EXAMPLES.homeAssistant.output.connection;
  let seq = 0;
  let ids = 0;
  const nextId = (prefix: string) =>
    `${prefix}_fake${String(++ids)
      .padStart(12, 'a')
      .replace(/[^a-z2-7]/g, 'a')}`;

  const youPerson =
    as === 'owner' ? PEOPLE.mara.person : as === 'admin' ? PEOPLE.ines.person : PEOPLE.teo.person;
  const youWays = (): OwnWayIn[] => {
    if (as === 'owner') return maraYou.ways;
    const row = people.find((p) => p.person === youPerson);
    const thisWay = as === 'admin' ? WAYS.inesPhone : WAYS.teoBrowser;
    return (row?.ways ?? []).map((w) => {
      const name =
        w.kind === 'whombat'
          ? w.way === WAYS.teoHomeWhombat
            ? 'Home Whombat'
            : 'Office Whombat'
          : w.kind === 'phone'
            ? 'Phone'
            : w.kind === 'browser'
              ? 'Browser'
              : 'Passkey';
      const key =
        w.way === WAYS.teoHomeWhombat
          ? KEYS.teoHomeWhombat
          : w.way === WAYS.teoOfficeWhombat
            ? KEYS.teoOfficeWhombat
            : w.way === WAYS.inesPhone
              ? KEYS.inesPhone
              : KEYS.teoBrowser;
      return w.kind === 'passkey'
        ? {
            way: w.way,
            kind: 'passkey',
            name,
            since: w.since,
            lastSeen: w.lastSeen,
            jobs: [],
            thisOne: false,
          }
        : {
            way: w.way,
            kind: w.kind,
            name,
            key,
            since: w.since,
            lastSeen: w.lastSeen,
            jobs: w.jobs,
            thisOne: w.way === thisWay,
          };
    }) as OwnWayIn[];
  };
  const you = (): You => {
    const row = people.find((p) => p.person === youPerson);
    return {
      person: youPerson,
      name: row?.name ?? maraYou.name,
      role: row?.role ?? 'owner',
      since: row?.since ?? maraYou.since,
      ways: youWays(),
    } as You;
  };
  const role = (): HomeRole => you().role;

  let reachable = true;
  const stateListeners = new Set<(state: HomeSessionState) => void>();
  const liveListeners = new Set<(event: HomeLiveEvent) => void>();
  const route = options.route ?? 'own_link';
  const reach =
    route === 'home_network'
      ? { route, address: '10.100.20.40', handle: HOME_BOX.handle }
      : { route, host: FAKE_HOME_OWN_HOST };
  const workflows = createDemoWorkflows(
    () => now().getTime(),
    (id) => people.find((p) => p.person === id),
    { flowZones: waterFlowSpoken(reportedApi.minor), minor: reportedApi.minor },
  );
  const alarm = createDemoAlarm(
    () => now().getTime(),
    (id) => people.some((p) => p.person === id),
    {
      owner: PEOPLE.mara.person,
      admin: PEOPLE.ines.person,
      member: PEOPLE.teo.person,
    },
  );
  const alarmAsker = () => ({ person: youPerson, role: role(), way: youWays().find((w) => w.thisOne)?.way });
  const safety = createDemoSafety({
    now: () => now().getTime(),
    people: () => people,
    changed: () => emit({ kind: 'changed', what: ['safety'] }),
  });
  const cameras = createDemoCameras(
    () => now().getTime(),
    (id) => people.find((p) => p.person === id),
  );
  const equipment = createDemoEquipment({
    now: () => now().getTime(),
    changed: () => emit({ kind: 'changed', what: ['devices'] }),
  });
  const sessionState = (): HomeSessionState =>
    reachable
      ? {
          state: 'open',
          you: { person: youPerson, name: you().name, role: role() },
          way: youWays().find((w) => w.thisOne)?.way ?? 'hw_fakeway',
          route,
          api: reportedApi,
        }
      : { state: 'closed', why: 'unreachable' };
  const emit = (message: HomeLiveMessage) => {
    const event: HomeLiveEvent = { type: 'message', seq: seq++, message };
    for (const l of [...liveListeners]) l(event);
  };
  // The move is made after the made-up home, which already speaks while the move sets itself up.
  let moving: FakeMigration | null = null;
  let controlPaused = startPaused;
  const insights = createFakeInsights({
    now,
    empty: !!options.empty,
    issue: () => !options.empty && (healthOverride?.devices?.notResponding ?? 1) > 0,
    energy: () => {
      if (
        options.empty ||
        options.energy === 'none' ||
        controlPaused ||
        moving?.migration().state === 'shadow' ||
        energyStory?.off ||
        energyStory?.paused ||
        !fakeEnergySteersCharger(energyStory)
      )
        return 'unavailable';
      return energy.quarters().length ? 'ready' : 'limited';
    },
  });
  const access = createFakeAccess({
    now,
    setup: options.access,
    here: options.access !== undefined && !options.empty,
    people: () => people,
    paused: () => controlPaused,
    home,
    changed: () => emit({ kind: 'changed', what: ['access'] }),
  });
  const setup = createDemoSetup(
    () => iso(now()),
    home,
    () => controlPaused || moving?.migration().state === 'shadow',
    emit,
    {
      many: options.manyPushCandidates,
      seeded: !options.empty,
      sources: options.sources,
      personName: (id) => people.find((p) => p.person === id)?.name ?? null,
    },
  );
  home.subscribeLive?.((message) => {
    if (message.kind === 'control') {
      controlPaused = message.paused;
      const live = message as unknown as HomeLiveMessage;
      emit(moving ? moving.live(live) : live);
    } else if (message.kind === 'values' || message.kind === 'compare' || message.kind === 'box')
      emit(message as unknown as HomeLiveMessage);
    else if (message.kind === 'changed') emit({ kind: 'changed', what: message.what });
  });
  const changed = (
    ...what: ('people' | 'invites' | 'joins' | 'you' | 'remote_help' | 'notify' | 'settings')[]
  ) => emit({ kind: 'changed', what });
  // Each owner's and admin's assistant choice (2.47), as the Home box keeps it.
  const assistantChoices = createFakeAssistantChoices({ now });
  const assistantHost = createFakeAssistantHost({
    status: options.assistantHost ?? fakeAssistantHostStatus('available'),
    now: () => now().getTime(),
    route,
  });
  const sensors = createDemoAppSensors(
    () => now().getTime(),
    (id) => {
      const row = people.find((p) => p.person === id);
      if (!row) return undefined;
      const ways = id === PEOPLE.mara.person ? maraYou.ways : id === youPerson ? youWays() : [];
      return { ...row, ways };
    },
    (id, household) => {
      if (id === youPerson) changed('you');
      if (household) changed('people');
    },
  );
  // In the migration story Mara already shared her phone. The browser can inspect and revoke that grant.
  if (
    reportedApi.minor >= HOME_APP_SENSORS_MINOR &&
    (options.migration === 'ready' || options.migration === 'choose')
  ) {
    const { way, device } = APP_SENSOR_EXAMPLES.bind.output.binding;
    const at = iso(now());
    const phone = {
      way,
      kind: 'phone' as const,
      name: device,
      key: '12D3KooWJqpziL3DmZLDa5te3WP229NhZTznWuZQE8boTJUmnVCS',
      thisOne: false,
      since: at,
      lastSeen: at,
      jobs: [],
    };
    maraYou.ways.push(phone);
    people
      .find((p) => p.person === PEOPLE.mara.person)
      ?.ways?.push({ way, kind: 'phone', since: at, lastSeen: at, jobs: [] });
    const bound = sensors.answer(
      AppSensorsInput.parse({ ...APP_SENSOR_EXAMPLES.bind.input, request: 'rq_fixture_phone' }),
      PEOPLE.mara.person,
      phone,
    );
    if (bound.status === 'bound')
      sensors.answer(
        {
          action: 'report',
          binding: bound.binding.binding,
          readings: APP_SENSOR_EXAMPLES.report.input.readings.map((r) => ({ ...r, at: bound.binding.since })),
        },
        PEOPLE.mara.person,
        phone,
      );
  }
  // Phone messages (2.8): this person's phones and browsers, waiting while its own Link is off.
  const notify = createFakeHomeNotify({
    link: () => ownLink.on,
    doors: options.access !== undefined && reportedApi.minor >= HOME_ACCESS_MINOR,
    now: () => now().getTime(),
    onChange: () => changed('notify'),
    onAnswer: (run) => rules.windowAnswered(run),
    active: () => rules.windowActive(),
    people: () => people,
  });
  const primary = maraYou.ways.find((w) => w.thisOne);
  if (primary) notify.seed({ ...primary, person: PEOPLE.mara.person });
  // Mara's passkey on the made-up Home box has no credential here, so turning it on asks in a dialog.
  const remoteHelp = createFakeHomeRemoteHelp({
    box: HOME_BOX.key,
    link: () => ownLink.on,
    now: () => now().getTime(),
    // The Home box tells only its owners.
    onChange: () => {
      if (role() === 'owner') changed('remote_help');
    },
  });
  const modes = createFakeHomeModes({
    samplePin: options.dashboards === 'family',
    samplePlaces: options.dashboards === 'family',
    minor: reportedApi.minor,
    now,
    emit,
    people: [
      { ...PEOPLE.mara, shares: 'home' },
      { ...PEOPLE.teo, shares: 'away' },
      { ...PEOPLE.ines, shares: null },
    ],
  });
  const health = createFakeHomeHealth({
    now,
    read: async (call, input) =>
      ((await home.call({ api: HOME_API_1, lang: 'en', call, input })).body as { output?: unknown }).output,
  });
  const decorateHealth = (call: string, output: unknown): unknown => {
    const decorated = health.decorate(call, output);
    if (call !== 'overview' || !healthOverride || !decorated || typeof decorated !== 'object') {
      return decorated;
    }
    const overview = { ...(decorated as Record<string, unknown>) };
    if (healthOverride.devices === null) {
      delete overview.health;
    } else if (healthOverride.devices) {
      const total = typeof overview.devices === 'number' ? overview.devices : 0;
      const { notResponding, batteryLow } = healthOverride.devices;
      overview.health = {
        ok: Math.max(0, total - notResponding - batteryLow),
        notResponding,
        batteryLow,
        unknown: 0,
      };
    }
    if (typeof healthOverride.paused === 'object') {
      overview.pause = {
        paused: true,
        since: healthOverride.paused.since,
        by: healthOverride.paused.by,
      };
    }
    return overview;
  };
  let setupSession = Symbol();
  const deviceSetup = createFakeConnectorBox(home, {
    initialName: HOME_BOX.name,
    emit,
    link: () => ownLink.on,
    endpoints: setup.endpoints,
    connections: setup.connections,
    onvif: options.sources?.onvif,
    references: () => ({ rules, quick }),
    connectors: options.connectors,
    empty: options.empty,
  });
  // The AI move's suggestions (Home API 2.14), from the contract's examples.
  const moveAi = createFakeMoveAi({
    now,
    emit,
    ...(options.moveAiMs !== undefined && { runMs: options.moveAiMs }),
    minor: boxMinor,
    ...(options.safetyNow && { safetyNow: options.safetyNow }),
    saveDashboard: async (dashboard) =>
      (await dashboards.saveFromAi(dashboard, { person: youPerson, role: role() }))?.id ?? null,
  });
  const rules: FakeHomeRules = createFakeHomeRules({
    seeded: !options.empty,
    sceneMedia: () => media.scenes,
    seedMediaScenes: options.seedMediaScenes ?? false,
    mediaRoom: (player) => media.room(player),
    resetMaintenance: () => media.resetImport(),
    now,
    home: home.homeState,
    buttons: () => buttons,
    mayOpen: (device, rule) => access.mayOpen(device, rule),
    doorProblem: (step) => access.stepProblem(step),
    owner: PEOPLE.mara.name,
    emit,
    minor: reportedApi.minor,
    person: (id) => people.find((p) => p.person === id)?.name ?? null,
    device: async (device) => {
      const { body } = await home.call({ api: HOME_API_1, lang: 'en', call: 'device', input: { device } });
      const res = body as { ok: boolean; output?: unknown };
      return res.ok ? (res.output as DevicePage) : null;
    },
    control: async (input) => {
      const { body } = await home.call({ api: HOME_API_1, lang: 'en', call: 'control', input });
      const answer = body as { ok: boolean; output?: unknown; error?: HomeError };
      if (!answer.ok) throw { error: answer.error };
      return answer.output as never;
    },
  });
  const buttons: FakeButtons = createFakeButtons({
    now,
    home: home.homeState,
    minor: reportedApi.minor,
    emit,
    rules,
    ...(options.buttonHeardMs !== undefined && { heardMs: options.buttonHeardMs }),
  });
  const media = createDemoMedia({
    seedMediaScenes: options.seedMediaScenes ?? false,
    now: () => now().toISOString(),
    role: (id) => people.find((p) => p.person === id)?.role,
    rule: (id) => rules.workshop.get(id)?.body,
    scene: (id) => rules.hasScene(id),
    imported: () => !!moving?.snapshot().broughtIn,
    backupsOn: () => true, // This fixture schedules a nightly backup, even when it is late.
    pause: () => (controlPaused ? 'paused' : null),
    changed: (what) => emit({ kind: 'changed', what: [what] }),
  });
  const workshop = createFakeWorkshop({
    seeded: !options.empty,
    hasImport: () => !!moving?.snapshot().broughtIn,
    emit,
    now,
    rules: rules.workshop,
    windowRun: rules.windowRun,
    preview: (step) => notify.preview(step),
    owner: () => people.find((p) => p.role === 'owner'),
    by: PEOPLE.mara.name,
    // A dry run names each device as the made-up home does.
    name: (value) => home.homeState?.devices.find((d) => d.id === value.split('.')[0])?.name ?? null,
  });
  // Favourites and lights off (2.8), on the made-up home's own calls.
  const roomStory = options.room ?? (options.household ? 'wall' : undefined);
  const roomPilot = roomStory
    ? createFakeRoomPilot({ scenario: roomStory, now, ...(options.clock && { clock: options.clock }) })
    : null;
  // Home's one engine holds a control on someone else's choice from 2.46; an older box has nothing that holds it.
  const held =
    options.held && reportedApi.minor >= HOME_NATIVE_CONTROL_MINOR
      ? createFakeHeldControl({
          scenario: options.held,
          now,
          clock: options.clock ?? 'trusted',
          name: (device) => home.homeState?.devices.find((d) => d.id === device)?.name ?? null,
          setting: (value) => {
            const v = home.homeState?.devices.flatMap((d) => d.values).find((found) => found.id === value);
            return v?.writable && v.range ? { name: v.name, range: v.range } : null;
          },
          // While control is paused, or the move shadows Home Assistant, the made-up home refuses it itself.
          paused: () => controlPaused || moving?.migration().state === 'shadow',
          send: async (input) =>
            (await home.call({ api: HOME_API_1, lang: 'en', call: 'control', input })).body as FakeHeldAnswer,
        })
      : null;
  const household =
    options.household && roomPilot ? createFakeHousehold({ scenario: options.household, roomPilot }) : null;
  const quick = createFakeHomeQuickAccess({
    now,
    home: async (call, input) => {
      const { body } = await home.call({ api: HOME_API_1, lang: 'en', call, input });
      return body as { ok: true; output: unknown } | { ok: false; error: HomeError };
    },
    scenes: async () => {
      const out = await rules.answer('scenes', {}, { role: 'owner', name: PEOPLE.mara.name });
      const answered = out ? await out : null;
      return answered?.ok ? (answered.output as HomeCallOutput<'scenes'>).scenes : [];
    },
    changed: (person) => {
      if (person === youPerson) emit({ kind: 'changed', what: ['favourites'] });
    },
  });
  const dashboards = createFakeHomeDashboards({
    now,
    home: async (call, input) => {
      const { body } = await home.call({ api: HOME_API_1, lang: 'en', call, input });
      return body as { ok: true; output: unknown } | { ok: false; error: HomeError };
    },
    scenes: async () => {
      const out = await rules.answer('scenes', {}, { role: 'owner', name: PEOPLE.mara.name });
      const answered = out ? await out : null;
      return answered?.ok ? (answered.output as HomeCallOutput<'scenes'>).scenes : [];
    },
    owner: PEOPLE.mara.person,
    admin: PEOPLE.ines.person,
    starts: options.dashboards === 'many' ? 'family' : (options.dashboards ?? 'none'),
    minor: boxMinor,
    many,
    changed: (what, person) => {
      if (person === null || person === youPerson) emit({ kind: 'changed', what: [what] });
    },
  });
  const householdBoards = createFakeDashboardHousehold({
    now,
    people: () => people.map((p) => ({ id: p.person, name: p.name })),
    dashboard: async (id, who) => {
      const out = await dashboards.answer('dashboard', { id }, who);
      return out?.ok ? (out.output as HomeCallOutput<'dashboard'>).dashboard : null;
    },
    changed: () => emit({ kind: 'changed', what: ['dashboards'] }),
  });
  const migration = createFakeMigration({
    now,
    home,
    rules,
    owner: PEOPLE.mara.name,
    admin: PEOPLE.ines.name,
    through: via.name,
    emit,
    // A Home box before the move-in still read Home Assistant in Shadow and needed its seven good days.
    scored: reportedApi.minor < HOME_MOVE_IN_MINOR,
    ...(options.migration
      ? { scenario: options.migration }
      : {
          connection: exampleConnection
            ? { url: exampleConnection.url, checked: exampleConnection.checked }
            : null,
        }),
  });
  moving = migration;
  const previewSources = new Map<string, { live: boolean; files: boolean }>();
  let committedSources: { live: boolean; files: boolean } | undefined;
  const moveIn = createFakeMoveIn({
    now,
    emit,
    move: () => {
      const m = migration.migration();
      return {
        broughtIn: migration.snapshot().broughtIn,
        live: committedSources?.live ?? m.homeAssistant !== null,
        files: committedSources?.files ?? false,
        connected: m.homeAssistant !== null,
        paused: controlPaused || m.state === 'shadow',
        done: m.state === 'done',
      };
    },
  });

  const refuse = (error: HomeError): never => {
    throw new HomeBoxV2Error(error);
  };
  const need = (least: HomeRole) => {
    const rank: Record<HomeRole, number> = { member: 0, admin: 1, owner: 2 };
    if (rank[role()] < rank[least]) refuse({ code: 'not_allowed', need: least });
  };
  const ownerOnly = () => need('owner');

  const peopleAnswer = () => ({
    you: youPerson,
    people: people.map((p) => (as === 'owner' ? p : { ...p, ways: null })),
  });

  let portrait: string | null = null;
  const answerPeople = async (call: HomeCallName, input: Record<string, unknown>): Promise<unknown> => {
    switch (call) {
      case 'presence.photo': {
        const photo = input as HomeCallInput<'presence.photo'>;
        if (photo.action === 'read' && photo.person !== youPerson)
          return refuse({ code: 'not_allowed', need: 'member' });
        if (photo.action === 'set') {
          portrait = photo.jpeg;
          emit({ kind: 'changed', what: ['presence'] });
        }
        return { jpeg: portrait };
      }
      case 'me':
        return you();
      case 'me.rename': {
        const name = String(input.name);
        people = people.map((p) => (p.person === youPerson ? { ...p, name } : p));
        if (as === 'owner') maraYou.name = name;
        changed('you', 'people');
        return you();
      }
      case 'me.ways.rename':
        return you();
      case 'me.ways.remove': {
        const way = String(input.way);
        if (youWays().find((w) => w.way === way)?.thisOne) refuse({ code: 'invalid_input', paths: ['way'] });
        sensors.forget(youPerson, way);
        if (youWays().some((w) => w.way === way)) notify.forget({ way });
        if (as === 'owner') maraYou.ways = maraYou.ways.filter((w) => w.way !== way);
        people = people.map((p) =>
          p.person === youPerson ? { ...p, ways: (p.ways ?? []).filter((w) => w.way !== way) } : p,
        );
        changed('you', 'people');
        return you();
      }
      case 'me.leave':
        if (role() === 'owner') refuse({ code: 'only_owner' });
        sensors.forget(youPerson);
        notify.forget({ person: youPerson });
        modes.forget(youPerson);
        people = people.filter((p) => p.person !== youPerson);
        cameras.refresh();
        workflows.refresh();
        media.refresh();
        insights.end(setupSession);
        reachable = false;
        for (const l of [...stateListeners]) l({ state: 'closed', why: 'removed' });
        return { left: true };
      case 'people':
        return peopleAnswer();
      case 'people.role': {
        ownerOnly();
        const person = String(input.person);
        const target = people.find((p) => p.person === person);
        if (!target) return refuse({ code: 'not_found', what: 'person' } as HomeError);
        if (target.role === 'owner') refuse({ code: 'only_owner' });
        const next = { ...target, role: input.role as HomeRole };
        people = people.map((p) => (p.person === person ? next : p));
        cameras.refresh();
        workflows.refresh();
        media.refresh();
        changed('people');
        return next;
      }
      case 'people.remove': {
        ownerOnly();
        const person = String(input.person);
        if (people.find((p) => p.person === person)?.role === 'owner') refuse({ code: 'only_owner' });
        sensors.forget(person);
        notify.forget({ person });
        modes.forget(person);
        people = people.filter((p) => p.person !== person);
        cameras.refresh();
        workflows.refresh();
        media.refresh();
        invites = invites.filter((i) => i.person !== person);
        changed('people', 'invites');
        return { removed: true };
      }
      case 'people.ways.remove': {
        ownerOnly();
        const person = String(input.person);
        const way = String(input.way);
        if (person === youPerson && youWays().some((w) => w.way === way && w.thisOne))
          refuse({ code: 'invalid_input', paths: ['way'] });
        sensors.forget(person, way);
        if (people.find((p) => p.person === person)?.ways?.some((w) => w.way === way)) notify.forget({ way });
        if (person === PEOPLE.mara.person) maraYou.ways = maraYou.ways.filter((w) => w.way !== way);
        people = people.flatMap((p) => {
          if (p.person !== person) return [p];
          const ways = (p.ways ?? []).filter((w) => w.way !== way);
          // The last way in going takes the person with it.
          if (!ways.length && p.role !== 'owner') {
            modes.forget(person);
            notify.forget({ person });
            return [];
          }
          return [{ ...p, ways }];
        });
        cameras.refresh();
        workflows.refresh();
        media.refresh();
        changed('people');
        return { removed: true };
      }
      case 'people.jobs': {
        ownerOnly();
        const way = String(input.way);
        const jobs = input.jobs as LinkJob[];
        people = people.map((p) => ({
          ...p,
          ways: p.ways ? p.ways.map((w) => (w.way === way ? { ...w, jobs } : w)) : p.ways,
        }));
        if (as === 'owner')
          maraYou.ways = maraYou.ways.map((w) => (w.way === way ? { ...w, jobs } : w)) as never;
        changed('people', 'you');
        return { way, jobs };
      }
      case 'invites':
        ownerOnly();
        return { invites };
      case 'invites.make': {
        ownerOnly();
        const person = people.find((p) => p.person === input.person);
        if (!person) return refuse({ code: 'not_found', what: 'person' } as HomeError);
        const days = typeof input.days === 'number' ? input.days : 7;
        const made = now();
        const row: InviteRow = {
          invite: nextId('hi'),
          person: person.person,
          personName: person.name,
          kind: input.kind === 'whombat' ? 'whombat' : 'app',
          made: iso(made),
          until: iso(new Date(made.getTime() + days * 86_400_000)),
        };
        invites = [...invites, row];
        changed('invites');
        // While its own Link has an address, the Home box puts it in the invite: it works from anywhere.
        return {
          invite: row,
          link: {
            box: HOME_BOX.key,
            code: 'qrstuvwxyzABCDEFGHIJKL',
            ...(ownLink.on && ownLink.host ? { host: ownLink.host } : {}),
          },
        };
      }
      case 'invites.cancel':
        ownerOnly();
        invites = invites.filter((i) => i.invite !== input.invite);
        changed('invites');
        return { cancelled: true };
      case 'joins':
        ownerOnly();
        return { joins };
      case 'joins.approve': {
        ownerOnly();
        const join = joins.find((j) => j.join === input.join);
        if (!join) return refuse({ code: 'not_found', what: 'join' } as HomeError);
        joins = joins.filter((j) => j.join !== join.join);
        const at = iso(now());
        const row: PersonRow = {
          person: nextId('hp'),
          name: join.name,
          role: input.role as HomeRole,
          since: at,
          ways: [
            { way: nextId('hw'), kind: join.kind, since: at, lastSeen: null, jobs: [] },
            ...(join.link
              ? [{ way: nextId('hw'), kind: 'whombat' as const, since: at, lastSeen: null, jobs: [] }]
              : []),
          ],
        };
        people = [...people, row];
        changed('people', 'joins');
        return row;
      }
      case 'joins.refuse':
        ownerOnly();
        joins = joins.filter((j) => j.join !== input.join);
        changed('joins');
        return { refused: true };
      case 'ownLink':
        ownerOnly();
        return ownLinkNow();
      case 'ownLink.set': {
        ownerOnly();
        const on = Boolean(input.on);
        ownLink = on
          ? { on, state: 'connected', since: iso(now()), host: FAKE_HOME_OWN_HOST }
          : { on, state: 'off', since: null, host: null };
        // Remote help says whether support can reach the box, and phone messages whether they can go out.
        changed('remote_help', 'notify');
        return ownLinkNow();
      }
      case 'updates.internet':
      case 'updates.internet.set':
        ownerOnly();
        if (call === 'updates.internet.set') {
          internetUpdates = input.on === true;
          changed('settings');
        }
        return { on: internetUpdates, available: true };
      case 'updates.channel.set': {
        ownerOnly();
        channel = input.channel === 'beta' ? 'beta' : 'stable';
        const { body } = await home.call({ api: HOME_API_1, lang: 'en', call: 'settings', input: {} });
        const answer = body as { ok: boolean; output?: HomeCallOutput<'settings'>; error?: HomeError };
        if (!answer.ok || !answer.output) refuse(answer.error as HomeError);
        return { ...(answer.output as HomeCallOutput<'settings'>).updates, channel };
      }
      case 'backup.list':
        return fakeHomeBackups(home);
      case 'backup.recovery.check':
        return fakeRecoveryCheck(input);
      case 'me.passkey.begin':
      case 'me.passkey.add':
        return refuse({ code: 'unknown_call', call });
      // Your passkey of Whombat's (2.5): kept as one of the person's ways in. The fake checks no signature.
      case 'personalPasskey.begin':
        return {
          nonce: `0000019b2a6f3c80${String(++ids).padStart(48, '0')}`,
          rpId: input.rpId === 'whombat.app' ? 'whombat.app' : 'app.whombat.com',
          appliance: HOME_BOX.key,
          host: ownLink.on ? ownLink.host : null,
          user: { name: you().name },
          excludeCredentialIds: youWays().some((way) => way.way === WAYS.maraPasskey)
            ? [CALL_EXAMPLES['personalPasskey.record'].output.record.credentialId]
            : [],
          timeoutMs: 120_000,
        };
      case 'personalPasskey.record':
        return { record: null, places: [] };
      case 'personalPasskey.link':
      case 'personalPasskey.register': {
        const way = {
          way: nextId('hw'),
          kind: 'passkey',
          name: String(input.name),
          since: iso(now()),
          lastSeen: null,
          jobs: [],
          thisOne: false,
          rpId: 'app.whombat.com',
        } as OwnWayIn;
        if (as === 'owner') maraYou.ways = [...maraYou.ways, way] as never;
        else
          people = people.map((p) =>
            p.person === youPerson
              ? {
                  ...p,
                  ways: [
                    ...(p.ways ?? []),
                    { way: way.way, kind: 'passkey', since: way.since, lastSeen: null, jobs: [] },
                  ],
                }
              : p,
          );
        changed('you', 'people');
        return { way };
      }
      default:
        return undefined;
    }
  };

  const session: HomeAppSession = {
    box: HOME_BOX.key,
    state: sessionState,
    onState(listener) {
      stateListeners.add(listener);
      return () => {
        stateListeners.delete(listener);
      };
    },
    /** Bring in's zip: the stand-in checks its length and hash, then answers as from the Home box's own connection. */
    async callWithBytes<N extends HomeCallName>(
      call: N,
      input: HomeCallInput<N>,
      bytes: Uint8Array,
      onSent?: (sent: number, total: number) => void,
    ): Promise<HomeCallOutput<N>> {
      if (!reachable) refuse({ code: 'unreachable', since: iso(now()) });
      const from = (input as { from?: { kind?: unknown; bytes?: unknown; sha256?: unknown } }).from;
      if (call !== 'import.preview' || from?.kind !== 'zip')
        refuse({ code: 'invalid_input', paths: ['from'] });
      onSent?.(bytes.byteLength, bytes.byteLength);
      if (from?.bytes !== bytes.byteLength || from.sha256 !== sha256Hex(bytes))
        refuse({ code: 'import_source', source: 'zip', problem: 'unreadable' });
      return session.call(call, input);
    },
    async call<N extends HomeCallName>(call: N, input: HomeCallInput<N>): Promise<HomeCallOutput<N>> {
      if (!reachable) refuse({ code: 'unreachable', since: iso(now()) });
      const spec = HOME_CALLS[call];
      if (
        isInsightsCall(call) ||
        isMediaCall(call) ||
        isWorkflowCall(call) ||
        isAlarmCall(call) ||
        isAlarmLiveCall(call) ||
        isSafetyCall(call) ||
        isAccessCall(call) ||
        isCameraCall(call) ||
        isCameraLiveCall(call) ||
        isEquipmentCall(call) ||
        call === 'energy.prices' ||
        call === 'energy.contract' ||
        call === 'energy.contract.set' ||
        call === 'energy.advisor' ||
        call === 'energy.providers' ||
        call === 'energy.provider.set' ||
        call === 'charger' ||
        call.startsWith('charger.') ||
        call === 'energy.now' ||
        call.startsWith('energy.setup') ||
        call.startsWith('notify.') ||
        call.startsWith('presence') ||
        call === 'rules.flows' ||
        call === 'rules.lighting' ||
        call === 'rules.save' ||
        call === 'rules.operations' ||
        isDemoSetupCall(call) ||
        isConnectorCall(call)
      ) {
        const read = readCall('home_box', call, input, reportedApi.minor, reportedApi.minor);
        if (!read.ok) return refuse(read.error);
        if (!people.some((p) => p.person === youPerson)) return refuse({ code: 'removed' });
      }
      if (
        ['migration.entities', 'app.sensors', 'assistant.choice', 'migration.ledger'].includes(call) &&
        spec.since > reportedApi.minor
      )
        refuse({ code: 'unknown_call', call });
      if (spec?.answeredBy !== 'home_box') refuse({ code: 'unknown_call', call });
      if (spec.need) need(spec.need);
      const parsed = spec.input.safeParse(input ?? {});
      if (!parsed.success) refuse({ code: 'invalid_input', paths: [] });
      // Taking control over is the owner's, though the rest of the move is an admin's.
      const needFor: ((input: unknown) => HomeRole) | undefined = (
        spec as { needFor?: (i: unknown) => HomeRole }
      ).needFor;
      if (needFor) need(needFor(parsed.data));
      if (isInsightsCall(call)) {
        if (!youWays().some((way) => way.thisOne)) return refuse({ code: 'removed' });
        const output = insights.answer(call, parsed.data, setupSession, route, role() === 'owner');
        if (!output) return refuse({ code: 'expired' });
        return homeAnswerOutput(call, output) as HomeCallOutput<N>;
      }
      if (call === 'assistant.host') {
        if (reportedApi.minor < HOME_ASSISTANT_HOST_MINOR) return refuse({ code: 'unknown_call', call });
        return homeAnswerOutput(
          call,
          assistantHost.answer(parsed.data as HomeCallInput<'assistant.host'>, route),
        ) as HomeCallOutput<N>;
      }
      if (call === 'assistant.choice') {
        if (!people.some((p) => p.person === youPerson)) return refuse({ code: 'removed' });
        const told = assistantChoices.answer(
          { person: youPerson, role: role() },
          parsed.data,
          reportedApi.minor,
        );
        if (!told.ok) return refuse(told.error);
        if (told.changed) emit({ kind: 'changed', what: ['you'] });
        return answerForMinor(
          call,
          homeAnswerOutput(call, told.output),
          reportedApi.minor,
        ) as HomeCallOutput<N>;
      }
      if (call === 'app.sensors' || call === 'migration.entities') {
        const way = youWays().find((w) => w.thisOne);
        if (!way || !people.some((p) => p.person === youPerson)) return refuse({ code: 'removed' });
        if (call === 'app.sensors') {
          const output = sensors.answer(AppSensorsInput.parse(parsed.data), youPerson, way);
          return homeAnswerOutput(call, output) as HomeCallOutput<N>;
        }
      }
      if (isMediaCall(call))
        return homeAnswerOutput(
          call,
          media.answer(call, parsed.data, youPerson, role(), route),
        ) as HomeCallOutput<N>;
      if (isWorkflowCall(call)) {
        const refused = workflows.refusal(
          call,
          parsed.data,
          youPerson,
          reportedApi.minor,
          options.lang,
          reportedApi,
        );
        if (refused) refuse(refused);
        return homeAnswerOutput(
          call,
          workflows.answer(call, parsed.data, youPerson, role(), route, options.lang, reportedApi.minor),
        ) as HomeCallOutput<N>;
      }
      if (isAlarmCall(call))
        return answerForMinor(
          call,
          homeAnswerOutput(call, alarm.answer(call, parsed.data, alarmAsker(), route)),
          reportedApi.minor,
        ) as HomeCallOutput<N>;
      if (isAlarmLiveCall(call)) {
        const told = homeAnswerOutput(call, alarm.answerLive(call, parsed.data, alarmAsker(), route));
        if (spec.changes !== 'nothing') emit({ kind: 'changed', what: ['alarm'] });
        return told as HomeCallOutput<N>;
      }
      if (isSafetyCall(call))
        return homeAnswerOutput(
          call,
          safety.answer(call, parsed.data, { person: youPerson, role: role() }),
        ) as HomeCallOutput<N>;
      if (isCameraLiveCall(call))
        return homeAnswerOutput(
          call,
          await cameras.live(parsed.data as CameraLiveInput, session, youPerson, route),
        ) as HomeCallOutput<N>;
      if (isCameraCall(call))
        return answerForMinor(
          call,
          homeAnswerOutput(call, cameras.answer(call, parsed.data, session, youPerson, route)),
          reportedApi.minor,
        ) as HomeCallOutput<N>;
      if (isEquipmentCall(call))
        return homeAnswerOutput(
          call,
          equipment.answer(parsed.data, { person: youPerson, role: role(), route }),
        ) as HomeCallOutput<N>;
      if (isDemoSetupCall(call)) {
        const person = people.find((p) => p.person === youPerson);
        if (!person) return refuse({ code: 'removed' });
        const result = await setup(
          call,
          parsed.data,
          person,
          route,
          workshop,
          reportedApi.minor,
          FAKE_SESSION,
        );
        if (!result.ok) return refuse(result.error);
        return homeAnswerOutput(call, result.output) as HomeCallOutput<N>;
      }
      const own = await answerPeople(call, (parsed.data ?? {}) as Record<string, unknown>);
      if (own !== undefined) return own as HomeCallOutput<N>;
      const helped = remoteHelp.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        name: you().name,
        passkeys: [],
      });
      if (helped) return helped.ok ? (helped.output as HomeCallOutput<N>) : refuse(helped.error);
      const moded = modes.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        name: you().name,
      });
      if (moded) return moded.ok ? (moded.output as HomeCallOutput<N>) : refuse(moded.error);
      if (call.startsWith('notify.')) {
        const way = youWays().find((w) => w.thisOne);
        if (!way) return refuse({ code: 'removed' });
        const told = notify.answer(call, parsed.data as Record<string, unknown>, {
          person: youPerson,
          way: way.way,
          wayName: way.name,
          role: role(),
        });
        if (!told) return refuse({ code: 'unknown_call', call });
        if (!told.ok) return refuse(told.error);
        return answerForMinor(call, homeAnswerOutput(call, told.output), reportedApi.minor);
      }
      const setUp = await deviceSetup.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        name: you().name,
        role: role(),
        route,
        session: setupSession,
        lang: options.lang,
      });
      if (setUp) {
        if (!setUp.ok) return refuse(setUp.error);
        return answerForMinor(call, homeAnswerOutput(call, setUp.output), reportedApi.minor);
      }
      // A control Home's engine holds, and Home's review and choice of that same change (2.46), ahead of the move's
      // own `control`, which only counts what a pause refused.
      const holding = held?.answer(call, (parsed.data ?? {}) as Record<string, unknown>);
      if (holding) {
        const out = await holding;
        return out.ok ? (out.output as HomeCallOutput<N>) : refuse(out.error);
      }
      if (reportedApi.minor >= HOME_MOVE_IN_MINOR) {
        const status = await moveIn.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
          role: role(),
          name: you().name,
        });
        if (status) return status.ok ? (status.output as HomeCallOutput<N>) : refuse(status.error);
      }
      const moved = migration.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        route,
        role: role(),
        name: you().name,
      });
      if (moved) {
        const out = await moved;
        if (!out.ok) return refuse(out.error);
        if (reportedApi.minor >= HOME_MOVE_IN_MINOR && call === 'import.preview') {
          const from = (parsed.data as { from?: { kind: string; combineLive?: boolean } })?.from;
          const files = from?.kind === 'zip';
          const live = !files || !!from?.combineLive;
          previewSources.set((out.output as { preview: string }).preview, { live, files });
          return {
            ...(out.output as object),
            sources: {
              live,
              files,
              fromFiles: files ? { yamlEntities: 3, starts: true } : null,
            },
          } as HomeCallOutput<N>;
        }
        if (call === 'import.commit') {
          const id = (parsed.data as { preview: string }).preview;
          committedSources = previewSources.get(id);
          previewSources.clear();
        }
        // Its overview carries the devices' health too (2.8).
        return decorateHealth(call, (out as { output: unknown }).output) as HomeCallOutput<N>;
      }
      // Kitchen has the shipping read-only projection. Keep the whole-house and pilot fixtures independent.
      if (call === 'targets' && !roomPilot && (parsed.data as { room?: string }).room === 'kitchen') {
        const page = await session.call('room', { room: 'kitchen' });
        const at = iso(now());
        const expires = iso(new Date(Date.parse(at) + 15000));
        const configure = role() === 'owner' || role() === 'admin';
        const targets = page.groups
          .flatMap((g) => g.devices)
          .filter((d) => d.kind === 'light')
          .map((d, i) => ({
            target: `ht_kitchenlampaaaa${String.fromCharCode(97 + i)}`,
            revision: 1,
            room: 'kitchen',
            name: d.name,
            device: d.id,
            kind: 'light',
            channels: { power: d.main?.id },
            state: {
              basis: 'measured',
              source: d.main?.id,
              reading: d.main?.reading,
              freshness: { state: 'fresh', at, validUntil: expires },
            },
            capabilities: [{ action: 'power', value: d.main?.id, range: { kind: 'on' }, permission: 'off' }],
            handover: { state: 'unknown', writer: null },
            unavailable: 'unsupported',
            dependencies: [],
            hold: null,
            decision: null,
          }));
        return TargetsPage.parse({
          privacy: 'personal',
          at,
          expires,
          permissions: {
            configure,
            diagnose: configure,
            manageAccess: role() === 'owner',
            pauseHome: role() === 'owner',
            shareSelf: true,
            policy: 'existing',
          },
          targets,
          next: null,
        }) as HomeCallOutput<N>;
      }
      const housed = household?.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        role: role(),
      });
      if (housed) {
        const out = await housed;
        return out.ok ? (out.output as HomeCallOutput<N>) : refuse(out.error);
      }
      const roomed = roomPilot?.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        role: role(),
      });
      if (roomed) {
        const out = await roomed;
        return out.ok ? (out.output as HomeCallOutput<N>) : refuse(out.error);
      }
      if (call === 'dashboard.planner') {
        if (reportedApi.minor < HOME_DASHBOARD_PLANNER_MINOR) refuse({ code: 'unknown_call', call });
        const out = await householdBoards.answer(parsed.data, { person: youPerson, role: role() });
        return out.ok ? (out.output as HomeCallOutput<N>) : refuse(out.error);
      }
      const dashed = dashboards.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        role: role(),
      });
      if (dashed) {
        const out = await dashed;
        return out.ok ? (out.output as HomeCallOutput<N>) : refuse(out.error);
      }
      const quickly = quick.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        role: role(),
      });
      if (quickly) {
        const out = await quickly;
        return out.ok ? (out.output as HomeCallOutput<N>) : refuse(out.error);
      }
      const sorting = moveAi.answer(call, (parsed.data ?? {}) as Record<string, unknown>, { role: role() });
      if (sorting) {
        const sorted = await sorting;
        return sorted.ok ? (sorted.output as HomeCallOutput<N>) : refuse(sorted.error);
      }
      const ruled = rules.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        role: role(),
        name: you().name,
      });
      if (ruled) {
        const out = await ruled;
        if (!out.ok) refuse(out.error);
        return (out as { output: unknown }).output as HomeCallOutput<N>;
      }
      const pushed = buttons.answer(call, (parsed.data ?? {}) as Record<string, unknown>, {
        person: youPerson,
        role: role(),
      });
      if (pushed) return pushed.ok ? (pushed.output as HomeCallOutput<N>) : refuse(pushed.error);
      const healthy = health.answer(call, (parsed.data ?? {}) as Record<string, unknown>);
      if (healthy) return (await healthy) as HomeCallOutput<N>;
      const doored = access.answer(call, parsed.data ?? {}, {
        person: youPerson,
        name: you().name,
        role: role(),
        // At home unless the story says otherwise: that is where a door is opened.
        route: options.route ?? 'home_network',
      });
      if (doored) return doored.ok ? (doored.output as HomeCallOutput<N>) : refuse(doored.error);
      const charged = charger.answer(call, (parsed.data ?? {}) as Record<string, unknown>);
      if (charged?.ok && call === 'charger.set') emit({ kind: 'changed', what: ['devices'] });
      const steered = energySetup.answer(call, (parsed.data ?? {}) as Record<string, unknown>, route);
      if (steered?.ok && steered.changed) emit({ kind: 'changed', what: ['settings', 'devices', 'rules'] });
      if (steered) return steered.ok ? (steered.output as HomeCallOutput<N>) : refuse(steered.error);
      if (charged) return charged.ok ? (charged.output as HomeCallOutput<N>) : refuse(charged.error);
      const energized = energy.answer(
        call,
        (parsed.data ?? {}) as Record<string, unknown>,
        reportedApi.minor,
      );
      if (energized?.ok && (call === 'energy.contract.set' || call === 'energy.provider.set'))
        emit({ kind: 'changed', what: ['settings'] });
      if (energized) return energized.ok ? (energized.output as HomeCallOutput<N>) : refuse(energized.error);
      const { body } = await home.call({ api: HOME_API_1, lang: 'en', call, input: parsed.data ?? {} });
      const answer = body as { ok: boolean; output?: unknown; error?: HomeError };
      if (!answer.ok) refuse(answer.error as HomeError);
      // From 2.8 each device says how it is.
      answer.output = deviceSetup.decorate(call, decorateHealth(call, answer.output));
      if (call === 'device') answer.output = fakeAssistantDevice(answer.output, reportedApi.minor);
      // From 2.8 energy has periods and sources, and history reaches a week, a month or a year.
      const asked = (parsed.data ?? {}) as Record<string, unknown>;
      if (call === 'energy') return energy.energy(answer.output, asked) as HomeCallOutput<N>;
      if (call === 'history' && energy.isRange(asked))
        return energy.history(answer.output, asked) as HomeCallOutput<N>;
      // From 2.1 a room's page carries its scene buttons.
      if (call === 'room') {
        const room = (parsed.data as { room: string }).room;
        return { ...(answer.output as object), scenes: rules.roomScenes(room) } as HomeCallOutput<N>;
      }
      // From 2.2 the owner chooses the channel.
      if (call === 'settings') {
        const settings = answer.output as HomeCallOutput<'settings'>;
        // The Home Assistant it reads is the one the move connected, or none yet.
        const connection = migration.snapshot().connection;
        return {
          ...fakeMaintenance(
            { ...settings, updates: { ...settings.updates, channel } },
            now(),
            healthOverride ?? undefined,
          ),
          homeAssistant: connection ? { url: connection.url, reachable: true } : null,
        } as HomeCallOutput<N>;
      }
      return answer.output as HomeCallOutput<N>;
    },
    onLive(listener) {
      liveListeners.add(listener);
      return () => {
        liveListeners.delete(listener);
      };
    },
    passkeyContext: () =>
      reachable
        ? { homeBoxPeerId: HOME_BOX.key, appPeerId: KEYS.maraBrowser, nonce: 'AAAAAAAAAAAAAAAAAAAAAA' }
        : null,
    async close() {
      insights.end(setupSession);
      setupSession = Symbol();
      cameras.end(session);
    },
  };

  const connListeners = new Set<() => void>();
  const readConnState = (): HomeConnectionState => {
    const st = sessionState();
    if (st.state === 'open')
      return {
        phase: 'open',
        you: st.you,
        route,
        api: st.api,
        reach,
      };
    if (st.state === 'closed') {
      const removed = !people.some((p) => p.person === youPerson);
      return { phase: 'closed', why: removed ? 'removed' : 'unreachable', since: iso(now()), retryAt: null };
    }
    return { phase: 'connecting' };
  };
  // The same object until it changes, as React's external stores need.
  let connSnapshot = readConnState();
  const connectionChanged = () => {
    connSnapshot = readConnState();
    for (const l of [...connListeners]) l();
  };
  stateListeners.add(connectionChanged);

  const connection: HomeConnection = {
    box: HOME_BOX.key,
    state: () => connSnapshot,
    subscribe(listener) {
      connListeners.add(listener);
      return () => {
        connListeners.delete(listener);
      };
    },
    session: () => (reachable ? session : null),
    onLive: (listener) => session.onLive(listener),
    retry() {
      if (!reachable && people.some((p) => p.person === youPerson)) {
        reachable = true;
        connectionChanged();
        for (const l of [...liveListeners]) l({ type: 'read_again', why: 'reopened' });
      }
    },
    async signInWithPasskey(make) {
      await make({
        homeBoxPeerId: HOME_BOX.key,
        appPeerId: KEYS.maraBrowser,
        nonce: 'AAAAAAAAAAAAAAAAAAAAAA',
      });
      connection.retry();
      return reachable ? 'open' : 'unreachable';
    },
    close() {
      insights.end(setupSession);
    },
  };

  const linked = (): LinkedBox => {
    const me = you();
    const whombatWay = me.ways.find((w) => w.kind === 'whombat');
    return {
      state: 'linked',
      box: HOME_BOX.key,
      fingerprint: HOME_BOX.fingerprint,
      name: HOME_BOX.name,
      version: HOME_BOX.version,
      api: reportedApi,
      link: {
        state: reachable ? 'connected' : 'unreachable',
        since: iso(new Date(now().getTime() - 3_600_000)),
      },
      you: { person: me.person, name: me.name, role: me.role },
      jobs: whombatWay?.jobs ?? [],
      since: me.since,
    } as LinkedBox;
  };

  // The app remembers a Good night press for this visit only: the stories start as if it was pressed a minute ago.
  const roomSeed = roomPilot?.seed();
  if (roomSeed) seedRoomPilotMemory(connection, FAKE_PILOT_ROOM, roomSeed);

  return {
    box: HOME_BOX.key,
    connection,
    session,
    entry: () => ({
      kind: 'homebox',
      box: HOME_BOX.key,
      fingerprint: HOME_BOX.fingerprint,
      name: HOME_BOX.name,
      state: 'ready',
      until: null,
      reach: reachable ? [reach] : [],
    }),
    linked,
    home,
    rules,
    buttons,
    access,
    migration,
    safety,
    roomPilot,
    household,
    setReachable(on) {
      if (reachable === on) return;
      if (!on) {
        insights.end(setupSession);
        setupSession = Symbol();
        cameras.end(session);
      }
      reachable = on;
      for (const l of [...stateListeners]) l(sessionState());
      if (on) for (const l of [...liveListeners]) l({ type: 'read_again', why: 'reopened' });
    },
    setOwnLinkPending(pending) {
      ownLinkPending = pending;
    },
    emit,
    tellCharger(setup) {
      chargerStory = setup;
      charger = makeCharger();
      emit({ kind: 'changed', what: ['devices', 'settings'] });
    },
    tellEnergySetup(setup) {
      energyStory = setup;
      energySetup = makeEnergySetup(setup);
      charger = makeCharger();
      emit({ kind: 'changed', what: ['devices', 'settings'] });
    },
    connectionBecame: setup.became,
    remoteHelp: remoteHelp.support,
  };
}

/** The made-up Whombat's answers to its own Home API 2 calls, for its owner, with this made-up Home box. */
export function fakeWhombatHomeCall(
  app: FakeHomeApp | null,
  call: string,
  input: Record<string, unknown>,
  options: { now?: () => Date; letters?: boolean } = {},
): { ok: true; output: unknown } | { ok: false; error: HomeError } {
  const now = options.now ?? (() => new Date());
  switch (call) {
    case 'boxes':
      return { ok: true, output: { boxes: app ? [app.linked()] : [] } };
    case 'join.find':
      return {
        ok: true,
        output: {
          waiting:
            options.letters === false
              ? []
              : [
                  {
                    box: HOME_BOX.handle,
                    address: '10.100.20.40',
                    since: now().toISOString(),
                    claimed: app !== null,
                  },
                ],
        },
      };
    case 'boxes.add':
      return app
        ? { ok: true, output: app.linked() }
        : { ok: false, error: { code: 'unreachable', since: now().toISOString() } };
    case 'unlink':
      return { ok: true, output: { unlinked: true } };
    case 'backups':
      return { ok: true, output: CALL_EXAMPLES.backups.output };
    case 'backups.delete':
      return { ok: true, output: { deleted: true } };
    // The move from Home Assistant: this Whombat reaches the made-up Home Assistant, and one it can't use. It links no
    // Home box: the token is named after the home the app names.
    case 'ha.candidates':
      return {
        ok: true,
        output: app ? fakeHaCandidates(app.migration.found(), now(), { notAdmin: true }) : { candidates: [] },
      };
    case 'ha.handOver': {
      const home = typeof input.home === 'string' && input.home.trim() ? input.home.trim() : HOME_BOX.name;
      const out = fakeHaHandOver(String(input.connection), home);
      return 'code' in out ? { ok: false, error: out } : { ok: true, output: out };
    }
    default:
      return { ok: false, error: { code: 'unknown_call', call } };
  }
}

export { HOME_BOX as FAKE_HOME_BOX, KEYS as FAKE_HOME_KEYS } from '@whombat/home-api/v2/examples';
export {
  FAKE_MIGRATION_SCENARIOS,
  type FakeMigration,
  type FakeMigrationScenario,
  isFakeMigrationScenario,
} from '../homeBox/fakeMigration';
export {
  createFakeAssistance,
  FAKE_ASSISTANCE_LIGHT,
  FAKE_ASSISTANCE_PLAN,
  FAKE_ASSISTANCE_SCENARIOS,
  type FakeAssistance,
  type FakeAssistanceOptions,
  type FakeAssistanceScenario,
  isFakeAssistanceScenario,
} from './fakeAssistance';
export {
  createDemoCameraLive,
  DEMO_CAMERA_LIVE_FAULTS,
  type DemoCameraLive,
  type DemoCameraLiveFault,
} from './fakeCameraLive';
export {
  createDemoEquipment,
  FAKE_EQUIPMENT_PROFILES,
  FAKE_EQUIPMENT_START,
  type FakeEquipment,
  type FakeEquipmentState,
} from './fakeEquipmentReview';
export {
  createFakeHandover,
  FAKE_HANDOVER_ROOM,
  FAKE_HANDOVER_SCENARIOS,
  type FakeHandover,
  type FakeHandoverOptions,
  type FakeHandoverScenario,
  fakeHandoverReport,
  isFakeHandoverScenario,
} from './fakeHandover';
export {
  FAKE_ASK_SETTINGS,
  FAKE_HELD_SCENARIOS,
  FAKE_HELD_TARGETS,
  type FakeHeldScenario,
  isFakeHeldScenario,
} from './fakeHeldControl';
export {
  createFakeBringDemo,
  FAKE_BRING_STORIES,
  type FakeBringDemo,
  type FakeBringStory,
  isFakeBringStory,
} from './fakeHomeWhombat';
export {
  FAKE_HOUSEHOLD_SCENARIOS,
  FAKE_IMPACT_DEVICE,
  type FakeHousehold,
  type FakeHouseholdScenario,
  isFakeHouseholdScenario,
} from './fakeHousehold';
export { createFakeOnlineHome, FAKE_ONLINE_SIGN_IN_SETTING, type FakeOnlineHome } from './fakeOnlineHome';
export {
  createFakeOnlineProvider,
  FAKE_HOME_CONNECT_PAGE,
  type FakeOnlineProvider,
  type FakeOnlineProviderFault,
} from './fakeOnlineProvider';
export {
  createFakeOnlineSignIn,
  type FakeOnlineSignIn,
  type FakeOnlineSignInAccounts,
  fakeOnlineSignInAccountsOf,
} from './fakeOnlineSignIn';
export {
  FAKE_PILOT_ROOM,
  FAKE_ROOM_SCENARIOS,
  type FakeRoomPilot,
  type FakeRoomScenario,
  isFakeRoomScenario,
} from './fakeRoomPilot';
export { createFakeFlows, FAKE_FLOW_REFS, type FakeFlows, type FakeFlowsOptions } from './flowsFake';
export { createFakeWorkshop, type FakeWorkshop, type FakeWorkshopRules } from './workshopFake';
export { HOME_API as FAKE_HOME_API };
