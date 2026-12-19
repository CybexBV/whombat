/**
 * The managed fake world's Home box itself (docs/decisions/home.md): it runs in the page and speaks Home API 2 as a
 * real one does, over the record `fakeWorld.ts` defines. The letters channel (the claim, a join that waits for the
 * owner's yes, an owner's invite) and the person's sealed app session (`app_ready`, `app_hello`, calls with the role
 * checks, live messages, `bye`) run Whombat's secure channel with its default crypto, so the browser journeys drive
 * the apps' own code end to end. The Whombats that carry its bytes are `fakeWorldWhombat.ts`.
 *
 * What it answers about people comes out through `fakeWorld.ts`'s read functions, and every other answer through Home
 * API 2's own schemas, so it can't show anyone more than a real Home box would. The home's own pages (rooms, devices,
 * energy, settings) come from the made-up home of the fixture fake (`../homeBox/fake`).
 */

import { sha256Hex as sha256HexOf } from '@whombat/core/audit';
import { type DevicePage, HOME_API as HOME_API_1 } from '@whombat/home-api';
import {
  AppFrame,
  AppSensorsInput,
  answerForMinor,
  askerRefusal,
  type CameraLiveInput,
  CLAIM_JOBS,
  errorForMinor,
  type GivenRole,
  HOME_API,
  HOME_APP_PROLOGUE,
  HOME_INVITES_MAX,
  HOME_JOINS_WAITING_MAX,
  HOME_LETTERS_PROLOGUE,
  HOME_LINK_FRAME_MAX_BYTES,
  HOME_MOVE_IN_MINOR,
  HOME_PEOPLE_MAX,
  HOME_WAYS_MAX,
  type HomeCallName,
  type HomeError,
  type HomeLiveMessage,
  type HomeRole,
  type HomeRoute,
  homeAnswerOutput,
  homeApiAgreement,
  homeInviteLink,
  homeJoinCpaceInputs,
  JOIN_START,
  JOIN_WAIT_SECONDS,
  JoinFrame,
  type JoinState,
  joinStep,
  type LinkJob,
  PAIR_LETTERS_ALPHABET,
  PAIR_LETTERS_LENGTH,
  PAIR_TRIES_BEFORE_WAIT,
  type PeerIdString,
  pairWaitSeconds,
  readCall,
  rulesHelpersRouteAllowed,
  type SceneRow,
} from '@whombat/home-api/v2';
import { cpaceResponderRespond } from '@whombat/protocol/claim';
import {
  acceptResponder,
  type ByteStream,
  deserializeIdentity,
  generateIdentity,
  type Identity,
  type SecureConnection,
} from '@whombat/secure-channel';
import { createFakeHomeBox } from '../homeBox/fake';
import { createFakeHomeDashboards } from '../homeBox/fakeDashboards';
import { createFakeDeviceSetup, FAKE_NEW_HOME_JOINERS } from '../homeBox/fakeDeviceSetup';
import { createFakeHomeEnergy } from '../homeBox/fakeEnergy';
import { createFakeHomeHealth } from '../homeBox/fakeHealth';
import { createFakeMigration, type FakeMigration } from '../homeBox/fakeMigration';
import { createFakeHomeModes } from '../homeBox/fakeModes';
import { createFakeHomeQuickAccess } from '../homeBox/fakeQuickAccess';
import { createFakeHomeRules } from '../homeBox/fakeRules';
import { deriveHomeJoinConfirmTags } from '../homeBox/v2/join';
import { decodeBase64, encodeBase64 } from '../homeBox/v2/tunnel-pipe';
import { createFakeAssistantChoices } from './agentChoiceFake';
import { createFakeAssistantHost, fakeAssistantHostStatus } from './assistantHostFake';
import { createDemoAlarm, isAlarmCall } from './fakeAlarm';
import { createDemoAppSensors } from './fakeAppSensors';
import { fakeHomeBackups, fakeMaintenance, fakeRecoveryCheck } from './fakeBackups';
import { boxId, randomBytes } from './fakeBoxIds';
import { createDemoCameras, isCameraCall, isCameraLiveCall } from './fakeCameras';
import { createFakeHomeDiscovery } from './fakeDiscovery';
import { createDemoMedia, isMediaCall } from './fakeMedia';
import { createFakeMoveAi } from './fakeMoveAi';
import { createFakeMoveIn } from './fakeMoveIn';
import { createFakeHomeNotify } from './fakeNotify';
import { createFakeHomeRemoteHelp, type FakeHomeRemoteHelp } from './fakeRemoteHelp';
import { createDemoSetup, isDemoSetupCall } from './fakeSetupCalls';
import { createDemoWorkflows, isWorkflowCall } from './fakeWorkflows';
import {
  FAKE_WORLD_HOME_HOST,
  FAKE_WORLD_HOME_OTHERS,
  FakeWorldHome,
  type FakeWorldJoin,
  type FakeWorldPerson,
  type FakeWorldWay,
  fakeWorldHomeInvites,
  fakeWorldHomeJoins,
  fakeWorldHomeMe,
  fakeWorldHomePeople,
  fakeWorldHomeWayOf,
} from './fakeWorld';
import { fakeWorldInviteJoins, fakeWorldOtherJoins } from './fakeWorldJoiners';
import { newHomeHouseholdAnswer } from './fakeWorldNewHousehold';
import { fakeWorldStreamPipe } from './fakeWorldStreamPipe';
import { createFakeWorkshop } from './workshopFake';

export { fakeWorldStreamPipe };

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const LIMITS = { handshakeTimeoutMs: 10_000, maxMessageBytes: HOME_LINK_FRAME_MAX_BYTES };

type CallResult = { ok: true; output: unknown } | { ok: false; error: HomeError };
type JoinDone = Extract<JoinFrame, { t: 'join_done' }>;
type JoinOutcome = { done: JoinDone } | { refused: Extract<JoinFrame, { t: 'join_refused' }> };

/** Random letters from the Home box's alphabet, as its screen shows them. */
export function fakeWorldLetters(random: (n: number) => Uint8Array = randomBytes): string {
  return [...random(PAIR_LETTERS_LENGTH)]
    .map((b) => PAIR_LETTERS_ALPHABET[b % PAIR_LETTERS_ALPHABET.length])
    .join('');
}

function base64url(bytes: Uint8Array): string {
  return encodeBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(text: string): Uint8Array {
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  return decodeBase64(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(text)));
  return [...digest].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexBytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (h) => Number.parseInt(h, 16));
}

/**
 * The Home box's key from its record's seed, the way libp2p keeps an Ed25519 key: the seed and its public key,
 * checked against each other when it is read. `publicKey` is the seed's, in hex.
 */
export function fakeWorldHomeIdentity(seed: string, publicKey: string): Identity {
  return deserializeIdentity(
    Uint8Array.from([0x08, 0x01, 0x12, 0x40, ...hexBytes(seed), ...hexBytes(publicKey)]),
  );
}

export interface FakeWorldHomeBoxOptions {
  /** The record as the fake world keeps it. */
  home: FakeWorldHome;
  /** Its public key (hex), which its seed makes: the record names the key by its PeerId only. */
  publicKey: string;
  /** Keeps the record after each change (`localStorage` in the page). */
  save: (home: FakeWorldHome) => void;
  now?: () => Date;
  /** The fake world's device id of a Whombat key, or null for a made-up person's Whombat. */
  deviceOf?: (key: string) => string | null;
  /** What the Whombats of these keys answer to `boxes` changed: they tell their person to read it again. */
  onLinks?: (keys: readonly string[]) => void;
  /** The Whombat a move from Home Assistant that starts from a scenario was picked through. */
  through?: string;
}

export interface FakeWorldHomeBox {
  readonly key: string;
  /** The record now. */
  home(): FakeWorldHome;
  /**
   * A channel reached it: the letters (through a Whombat on its network, at its own address, or a made-up person's
   * phone), or a person's sealed app session. `from` says whose app: the app under test or a control's; `route` how it
   * came (on the home network, through a Whombat, or at its own address), which the session's welcome says.
   */
  accept(channel: 'letters' | 'app', stream: ByteStream, from?: 'app' | 'other', route?: HomeRoute): void;
  /** Whether it answers at its own address now: its own Link is on and it is in reach. */
  answers(): boolean;
  /** Its own Link goes on (Whombat's account service added its code): it answers at `FAKE_WORLD_HOME_HOST`. */
  linkOn(): void;
  /** See `FakeWorldHomeControls.invite`. */
  invite(input: { name: string; role: GivenRole }): Promise<string>;
  /** A Whombat that linked it leaves (`unlink`): its way in goes. */
  unlink(whombatKey: string): HomeError | null;
  /** A made-up person proves the letters from their own key and waits; returns the code their screen shows. */
  otherJoins(input: { name: string; kind: 'phone' | 'browser' }): Promise<string>;
  /** The owner answers the join of the app under test, from their own phone. */
  ownerAnswers(answer: GivenRole | 'no'): void;
  /** See `FakeWorldHomeControls.inviteJoins`. */
  inviteJoins(input: { link: string; kind: 'phone' | 'browser'; device: string }): Promise<boolean>;
  setReachable(on: boolean): void;
  /** The move from Home Assistant (Home API 2.4), kept in the record after each step. */
  readonly migration: FakeMigration;
  /** Remote help (Home API 2.7), while this page lives: support connects, works and leaves. */
  readonly remoteHelp: FakeHomeRemoteHelp['support'];
  /** Stops keeping the record (a journey picked another scenario for the next load). */
  stop(): void;
}

interface AppSessionConn {
  route: HomeRoute;
  person: string;
  way: string;
  key: string;
  channel: SecureConnection;
  sendChain: Promise<void>;
  liveSeq: number;
  /** The app's language, from its hello. */
  lang: 'en' | 'nl';
}

/** Starts the Home box over its record. */
export function createFakeWorldHomeBox(options: FakeWorldHomeBoxOptions): FakeWorldHomeBox {
  const now = options.now ?? (() => new Date());
  const iso = () => now().toISOString();
  let home: FakeWorldHome = FakeWorldHome.parse(options.home);
  let stopped = false;
  const identity = fakeWorldHomeIdentity(home.seed, options.publicKey);
  if (identity.peerId !== home.key) throw new Error('the seed is not this Home box’s key');
  const sessions = new Set<AppSessionConn>();
  const workflows = createDemoWorkflows(
    () => now().getTime(),
    (id) => home.people.find((p) => p.person === id),
  );
  const { ines, teo } = FAKE_WORLD_HOME_OTHERS;
  const present = (id: string) => home.people.some((p) => p.person === id);
  const alarm = createDemoAlarm(
    () => now().getTime(),
    present,
    present(ines.person) ? { owner: ines.person, member: teo.person } : undefined,
  );
  const cameras = createDemoCameras(
    () => now().getTime(),
    (id) => home.people.find((p) => p.person === id),
  );
  /** The letters channels still open on a join, told the owner's answer. */
  const waiting = new Map<string, (outcome: JoinOutcome) => void>();
  /** What the joiner's app and Whombat called themselves, while this page lives (the record keeps neither). */
  const joinNames = new Map<string, { device: string; link: string | null }>();
  /** Until when the letters wait after five wrong tries, while this page lives. */
  let lockedUntil = home.tries >= PAIR_TRIES_BEFORE_WAIT ? now().getTime() + pairWaitSeconds(1) * 1000 : 0;
  let waitRounds = home.tries >= PAIR_TRIES_BEFORE_WAIT ? 1 : 0;
  /** Its own Link as the record keeps it: on, it answers at its own address. */
  const ownLink = () =>
    home.ownLink
      ? { on: true, state: 'connected' as const, since: home.since, host: FAKE_WORLD_HOME_HOST }
      : { on: false, state: 'off' as const, since: null };
  /** The owner's update channel (2.2, `updates.channel.set`), while this page lives: a Home box starts on Production. */
  let internetUpdates = false;
  let channel: 'stable' | 'beta' = 'stable';
  const made = createFakeHomeBox({
    world: 'paired',
    now,
    owner: home.people.find((p) => p.role === 'owner')?.name ?? 'Owner',
    // A new home starts empty, and its lamps take a moment to say they switched, as a Zigbee bulb does.
    ...(home.newHome && { empty: true, controlTiming: { reportMs: 1500, stepMs: 700 } }),
  });
  const energy = createFakeHomeEnergy({ now });
  const discovery = createFakeHomeDiscovery({
    initialName: home.name,
    onNameChange: (name) => {
      change((h) => {
        h.name = name;
      });
    },
  });

  const commit = (next: FakeWorldHome) => {
    home = FakeWorldHome.parse(next);
    cameras.refresh();
    workflows.refresh();
    media.refresh();
    if (!stopped) options.save(home);
  };
  const change = (fn: (draft: FakeWorldHome) => void) => {
    const draft = structuredClone(home);
    fn(draft);
    commit(draft);
  };
  const whombatKeys = (person: FakeWorldPerson | undefined) =>
    (person?.ways ?? []).flatMap((w) => (w.kind === 'whombat' ? [w.key] : []));
  const links = (keys: readonly (string | null | undefined)[]) => {
    const list = keys.filter((k): k is string => typeof k === 'string');
    if (list.length > 0) options.onLinks?.(list);
  };
  const ownerOf = () => home.people.find((p) => p.role === 'owner');
  const liveJoins = () => home.joins.filter((j) => Date.parse(j.until) > now().getTime());

  /* The person's sessions -------------------------------------------------------------------------------------- */

  const sendApp = (conn: AppSessionConn, frame: AppFrame): Promise<void> => {
    const next = conn.sendChain.then(() =>
      conn.channel.send(encoder.encode(JSON.stringify(AppFrame.parse(frame)))),
    );
    conn.sendChain = next.catch(() => {});
    return next;
  };
  const live = (to: (conn: AppSessionConn) => boolean, message: HomeLiveMessage) => {
    for (const conn of [...sessions])
      if (to(conn)) void sendApp(conn, { t: 'live', seq: conn.liveSeq++, message }).catch(() => {});
  };
  const roleOf = (person: string) => home.people.find((p) => p.person === person)?.role ?? null;
  /** Tells the open pages what to read again: everyone the people, the owner joins and invites, a person themselves. */
  const changed = (what: {
    people?: boolean;
    joins?: boolean;
    invites?: boolean;
    you?: readonly string[];
  }) => {
    for (const conn of [...sessions]) {
      const list: ('people' | 'joins' | 'invites' | 'you')[] = [];
      if (what.people) list.push('people');
      if (roleOf(conn.person) === 'owner') {
        if (what.joins) list.push('joins');
        if (what.invites) list.push('invites');
      }
      if (what.you?.includes(conn.person)) list.push('you');
      if (list.length > 0)
        void sendApp(conn, {
          t: 'live',
          seq: conn.liveSeq++,
          message: { kind: 'changed', what: list },
        }).catch(() => {});
    }
  };
  /** Ends the sessions of a person (or of one way in): `bye`, then the channel closes. */
  const bye = (match: (conn: AppSessionConn) => boolean, reason: 'removed' | 'role_changed') => {
    for (const conn of [...sessions]) {
      if (!match(conn)) continue;
      sessions.delete(conn);
      void sendApp(conn, { t: 'bye', reason })
        .then(() => conn.channel.close())
        .catch(() => conn.channel.abort(new Error('Session ended')));
    }
  };
  // The move is made after the made-up home, which already speaks while the move sets itself up.
  let moving: FakeMigration | null = null;
  let controlPaused = false;
  const setup = createDemoSetup(
    iso,
    made,
    () => controlPaused || moving?.migration().state === 'shadow',
    (message, allowed) => live((conn) => roleOf(conn.person) === 'owner' && allowed(conn.route), message),
    { seeded: !home.newHome },
  );
  made.subscribeLive?.((message) => {
    if (message.kind === 'changed') live(() => true, { kind: 'changed', what: message.what });
    else if (message.kind === 'control') {
      controlPaused = message.paused;
      const said = message as unknown as HomeLiveMessage;
      live(() => true, moving ? moving.live(said) : said);
    } else if (message.kind === 'values' || message.kind === 'compare' || message.kind === 'box')
      live(() => true, message as unknown as HomeLiveMessage);
  });

  // How its devices are (Home API 2.8).
  const health = createFakeHomeHealth({
    now,
    read: async (call, input) =>
      ((await made.call({ api: HOME_API_1, lang: 'en', call, input })).body as { output?: unknown }).output,
  });
  // The AI move's suggestions (Home API 2.14), from the contract's examples, for owners and admins.
  const moveAi = createFakeMoveAi({
    now,
    emit: (message) => live((conn) => roleOf(conn.person) !== 'member', message),
  });
  // Its automations and scenes (Home API 2.1), on the made-up home's devices.
  const rules = createFakeHomeRules({
    sceneMedia: () => media.scenes,
    seeded: !home.newHome,
    mediaRoom: (player) => media.room(player),
    resetMaintenance: () => media.resetImport(),
    now,
    home: made.homeState,
    owner: home.people.find((p) => p.role === 'owner')?.name ?? 'Owner',
    emit: (message) => live(() => true, message),
    person: (id) => home.people.find((p) => p.person === id)?.name ?? null,
    device: async (device) => {
      const { body } = await made.call({ api: HOME_API_1, lang: 'en', call: 'device', input: { device } });
      const res = body as { ok: boolean; output?: unknown };
      return res.ok ? (res.output as DevicePage) : null;
    },
    control: async (input) => {
      const { body } = await made.call({ api: HOME_API_1, lang: 'en', call: 'control', input });
      const res = body as { ok: boolean; output?: unknown; error?: HomeError };
      if (!res.ok) throw { error: res.error };
      return res.output as never;
    },
  });

  const media = createDemoMedia({
    now: () => now().toISOString(),
    role: (id) => home.people.find((p) => p.person === id)?.role,
    rule: (id) => rules.workshop.get(id)?.body,
    scene: (id) => rules.hasScene(id),
    imported: () => !!moving?.snapshot().broughtIn,
    backupsOn: () => true, // This fixture schedules a nightly backup, even when it is late.
    pause: () => (controlPaused ? 'paused' : null),
    changed: (what) => live(() => true, { kind: 'changed', what: [what] }),
  });
  const workshop = createFakeWorkshop({
    seeded: !home.newHome,
    by: home.people.find((p) => p.role === 'owner')?.name,
    hasImport: () => !!moving?.snapshot().broughtIn,
    now,
    rules: rules.workshop,
    windowRun: rules.windowRun,
    preview: (step) => notify.preview(step),
    owner: ownerOf,
    emit: (message) =>
      live((conn) => roleOf(conn.person) !== 'member' && rulesHelpersRouteAllowed(conn.route), message),
  });
  // Home modes and who's home (2.8), while this page lives: everyone starts not sharing, as on a real Home box.
  const modes = createFakeHomeModes({
    now,
    emit: (message) => live(() => true, message),
    people: home.people.map((p) => ({ person: p.person, name: p.name, shares: null })),
  });
  // Favourites and lights off (2.8), on the made-up home's own calls.
  const quick = createFakeHomeQuickAccess({
    now,
    home: async (call, input) => {
      const { body } = await made.call({ api: HOME_API_1, lang: 'en', call, input });
      return body as { ok: true; output: unknown } | { ok: false; error: HomeError };
    },
    scenes: async () => {
      const out = await rules.answer('scenes', {}, { role: 'owner', name: 'Owner' });
      const answered = out ? await out : null;
      return answered?.ok ? (answered.output as { scenes: SceneRow[] }).scenes : [];
    },
    changed: (person) => live((conn) => conn.person === person, { kind: 'changed', what: ['favourites'] }),
  });
  // Dashboards (2.14), over the made-up home's own values.
  const dashboards = createFakeHomeDashboards({
    now,
    home: async (call, input) => {
      const { body } = await made.call({ api: HOME_API_1, lang: 'en', call, input });
      return body as { ok: true; output: unknown } | { ok: false; error: HomeError };
    },
    scenes: async () => {
      const out = await rules.answer('scenes', {}, { role: 'owner', name: 'Owner' });
      const answered = out ? await out : null;
      return answered?.ok ? (answered.output as { scenes: SceneRow[] }).scenes : [];
    },
    owner: home.people.find((p) => p.role === 'owner')?.person ?? 'owner',
    admin: home.people.find((p) => p.role === 'admin')?.person ?? 'admin',
    changed: (what, person) =>
      live((conn) => person === null || conn.person === person, { kind: 'changed', what: [what] }),
  });
  // Adding Zigbee, Hue and Matter devices and the voice assistants (2.8), into the made-up home.
  const deviceSetup = made.homeState
    ? createFakeDeviceSetup({
        home: made.homeState,
        now,
        emit: (message) => live(() => true, message),
        ...(home.newHome && { joiners: FAKE_NEW_HOME_JOINERS }),
      })
    : null;

  // The move from Home Assistant, from the record's snapshot (or the scenario a journey picked), kept after each step.
  const ownerName = home.people.find((p) => p.role === 'owner')?.name ?? 'Owner';
  const kept = home.migration;
  /** Remote help, while this page lives: owners hear when it changes. Support reaches the box only over its own Link. */
  const remoteHelp = createFakeHomeRemoteHelp({
    box: home.key,
    link: () => home.ownLink === true,
    now: () => now().getTime(),
    onChange: () =>
      live((conn) => roleOf(conn.person) === 'owner', { kind: 'changed', what: ['remote_help'] }),
  });
  /** Phone messages (2.8): each person's phones and browsers, waiting while its own Link is off. */
  const notify = createFakeHomeNotify({
    link: () => home.ownLink === true,
    now: () => now().getTime(),
    onChange: (person) => live((conn) => conn.person === person, { kind: 'changed', what: ['notify'] }),
    onAnswer: rules.windowAnswered,
    active: rules.windowActive,
    people: () => home.people,
  });
  const owner = ownerOf();
  const primary = owner?.ways.find((w) => w.kind === 'browser' || w.kind === 'phone');
  if (owner && primary) notify.seed({ ...primary, person: owner.person });
  const sensors = createDemoAppSensors(
    () => now().getTime(),
    (id) => home.people.find((p) => p.person === id),
    (person, people) => changed({ you: [person], people }),
  );
  // Each owner's and admin's assistant choice (2.47): theirs alone, gone when they leave or stop being one.
  const assistantChoices = createFakeAssistantChoices({ now });
  const assistantHost = createFakeAssistantHost({
    status: fakeAssistantHostStatus('available'),
    now: () => now().getTime(),
  });
  const migration = createFakeMigration({
    now,
    home: made,
    rules,
    owner: ownerName,
    through: options.through ?? 'Burrow HQ',
    emit: (message) => live(() => true, message),
    emitLedger: (message) =>
      live((conn) => {
        const role = roleOf(conn.person);
        return role === 'owner' || role === 'admin';
      }, message),
    ...(kept && 'scenario' in kept ? { scenario: kept.scenario } : kept ? { snapshot: kept } : {}),
    onChange: () =>
      change((h) => {
        h.migration = migration.snapshot();
      }),
  });
  moving = migration;
  /**
   * The familiar move-in (2.22): where each thing stands, and the owner's compatibility and its control, over the move
   * as it stands. A confirmed control sets the made-up home's value, as Home Assistant would have.
   */
  const moveIn = createFakeMoveIn({
    now,
    move: () => {
      const m = migration.migration();
      return {
        broughtIn: m.takeOver ? (m.started?.at ?? now().toISOString()) : null,
        live: m.homeAssistant !== null,
        files: false,
        connected: m.homeAssistant !== null,
        paused: m.state === 'shadow',
        done: m.state === 'done',
      };
    },
    set: async (value, reading) => {
      const device = value.slice(0, value.indexOf('.'));
      const set = reading.kind === 'on' ? reading.on : reading.kind === 'number' ? reading.value : null;
      if (set === null) return;
      await made.call({
        api: HOME_API_1,
        lang: 'en',
        call: 'control',
        input: { device, control: value.slice(device.length + 1), value: set, request: boxId('hj') },
      });
    },
    emit: (message) => live((conn) => roleOf(conn.person) !== 'member', message),
  });
  if (kept && 'scenario' in kept)
    change((h) => {
      h.migration = migration.snapshot();
    });

  /* Joins ------------------------------------------------------------------------------------------------------ */

  const wayOf = (input: {
    kind: FakeWorldWay['kind'];
    key: string;
    name: string;
    jobs?: readonly LinkJob[];
  }): FakeWorldWay => {
    const at = iso();
    if (input.kind === 'whombat')
      return {
        way: boxId('hw'),
        kind: 'whombat',
        name: input.name,
        key: input.key,
        device: options.deviceOf?.(input.key) ?? null,
        jobs: [...(input.jobs ?? [])],
        since: at,
        lastSeen: at,
      };
    return {
      way: boxId('hw'),
      kind: input.kind as 'phone' | 'browser',
      name: input.name,
      key: input.key,
      since: at,
      lastSeen: at,
    };
  };

  /**
   * A new invite for someone on it, of `kind`, for `days`: the record keeps the code's SHA-256 only, and the link names
   * its own address while its own Link is on. Null when it keeps as many invites as it may.
   */
  const makeInvite = async (person: string, kind: 'whombat' | 'app', days: number) => {
    const open = home.invites.filter((i) => Date.parse(i.until) > now().getTime());
    if (open.length >= HOME_INVITES_MAX) return null;
    const code = base64url(randomBytes(16));
    const made = now();
    const invite = {
      invite: boxId('hi'),
      person,
      kind,
      codeHash: await sha256Hex(code),
      made: made.toISOString(),
      until: new Date(made.getTime() + days * 86_400_000).toISOString(),
    };
    change((h) => {
      h.invites = [...open, invite];
    });
    changed({ invites: true });
    return {
      invite: invite.invite,
      link: { box: home.key, code, ...(home.ownLink && { host: FAKE_WORLD_HOME_HOST }) },
    };
  };

  /** The owner's yes or no to a join. */
  const answerJoin = (joinId: string, answer: GivenRole | 'no', name?: string): CallResult => {
    const join = liveJoins().find((j) => j.join === joinId);
    if (!join) return { ok: false, error: { code: 'not_found', what: 'join' } };
    if (answer !== 'no' && home.people.length >= HOME_PEOPLE_MAX)
      return { ok: false, error: { code: 'full', what: 'people' } };
    const names = joinNames.get(join.join);
    const tell = waiting.get(join.join);
    waiting.delete(join.join);
    joinNames.delete(join.join);
    if (answer === 'no') {
      change((h) => {
        h.joins = h.joins.filter((j) => j.join !== join.join);
      });
      tell?.({ refused: { t: 'join_refused', reason: 'not_approved' } });
      changed({ joins: true });
      links([join.link]);
      return { ok: true, output: { refused: true } };
    }
    const app = wayOf({ kind: join.kind, key: join.key, name: names?.device ?? defaultDevice(join.kind) });
    const link = join.link
      ? (wayOf({ kind: 'whombat', key: join.link, name: names?.link ?? 'Whombat' }) as Extract<
          FakeWorldWay,
          { kind: 'whombat' }
        >)
      : null;
    const person: FakeWorldPerson = {
      person: boxId('hp'),
      name: name ?? join.name,
      role: answer,
      since: iso(),
      ways: link ? [app, link] : [app],
      from: join.from,
    };
    change((h) => {
      h.joins = h.joins.filter((j) => j.join !== join.join);
      h.people.push(person);
    });
    tell?.({
      done: {
        t: 'join_done',
        person: person.person,
        name: person.name,
        role: person.role,
        way: app.way,
        link: link ? { way: link.way, key: link.key, jobs: link.jobs } : null,
      },
    });
    changed({ people: true, joins: true });
    links([join.link]);
    const row = fakeWorldHomePeople(home, ownerOf()?.person ?? person.person).people.find(
      (p) => p.person === person.person,
    );
    return { ok: true, output: row };
  };

  const defaultDevice = (kind: 'phone' | 'browser') => (kind === 'phone' ? 'Phone' : 'Browser');

  const lettersChannel = async (stream: ByteStream, from: 'app' | 'other') => {
    let ch: SecureConnection | null = null;
    try {
      ch = await acceptResponder({ stream, identity, prologue: HOME_LETTERS_PROLOGUE, limits: LIMITS });
      const channel = ch;
      let state: JoinState = JOIN_START;
      const send = async (frame: JoinFrame) => {
        const parsed = JoinFrame.parse(frame);
        const next = joinStep(state, 'home_box', parsed);
        if (!next) throw new Error(`the Home box may not send ${parsed.t} now`);
        state = next;
        await channel.send(encoder.encode(JSON.stringify(parsed)));
      };
      const receive = async (): Promise<JoinFrame | null> => {
        const raw = await channel.receive();
        if (raw === null) return null;
        const frame = JoinFrame.parse(JSON.parse(decoder.decode(raw)));
        const next = joinStep(state, 'joiner', frame);
        if (!next) throw new Error(`the joiner may not send ${frame.t} now`);
        state = next;
        return frame;
      };
      const refuse = async (frame: Extract<JoinFrame, { t: 'join_refused' }>) => {
        await send(frame);
        await channel.close().catch(() => {});
      };

      const claimed = home.people.length > 0;
      const pairId = base64url(randomBytes(16));
      await send({ t: 'pair_ready', api: HOME_API, pairId, claimed });
      const first = await receive();
      if (!first) return;
      const appKey = channel.remotePeerId as PeerIdString;

      if (first.t === 'join_invite') {
        const hash = await sha256Hex(first.code);
        const invite = home.invites.find((i) => i.codeHash === hash);
        const person = invite && home.people.find((p) => p.person === invite.person);
        if (!invite || !person) return refuse({ t: 'join_refused', reason: 'invite', problem: 'unknown' });
        if (Date.parse(invite.until) <= now().getTime())
          return refuse({ t: 'join_refused', reason: 'invite', problem: 'expired' });
        const other = fakeWorldHomeWayOf(home, appKey);
        if (other && other.person.person !== person.person)
          return refuse({ t: 'join_refused', reason: 'already_joined' });
        const linkTaken = first.link ? fakeWorldHomeWayOf(home, first.link.key) : null;
        if (linkTaken && linkTaken.person.person !== person.person)
          return refuse({ t: 'join_refused', reason: 'already_joined' });
        const app = other?.way ?? wayOf({ kind: first.joiner.kind, key: appKey, name: first.joiner.device });
        const link =
          invite.kind === 'whombat' && first.link && !linkTaken
            ? (wayOf({ kind: 'whombat', key: first.link.key, name: first.link.device }) as Extract<
                FakeWorldWay,
                { kind: 'whombat' }
              >)
            : null;
        const added = [...(other ? [] : [app]), ...(link ? [link] : [])];
        if (person.ways.length + added.length > HOME_WAYS_MAX)
          return refuse({ t: 'join_refused', reason: 'full', what: 'ways' });
        change((h) => {
          h.invites = h.invites.filter((i) => i.invite !== invite.invite);
          h.people.find((p) => p.person === person.person)?.ways.push(...added);
        });
        await send({
          t: 'join_done',
          person: person.person,
          name: person.name,
          role: person.role,
          way: app.way,
          link: link ? { way: link.way, key: link.key, jobs: link.jobs } : null,
        });
        changed({ people: true, invites: true, you: [person.person] });
        links([link?.key]);
        await channel.close().catch(() => {});
        return;
      }
      if (first.t !== 'join_start') return;

      if (lockedUntil > now().getTime())
        return refuse({
          t: 'join_refused',
          reason: 'too_many_tries',
          until: new Date(lockedUntil).toISOString(),
        });
      if (first.as === 'recover') return refuse({ t: 'join_refused', reason: 'wrong_recovery_code' });
      if (fakeWorldHomeWayOf(home, appKey)) return refuse({ t: 'join_refused', reason: 'already_joined' });

      const respond = cpaceResponderRespond(
        homeJoinCpaceInputs({
          letters: home.letters,
          homeBoxPeerId: home.key as PeerIdString,
          joinerPeerId: appKey,
          pairId,
        }),
        fromBase64url(first.share),
        randomBytes,
      );
      const tags = deriveHomeJoinConfirmTags(respond.isk, respond.transcript);
      await send({ t: 'join_share', share: base64url(respond.share) });
      const confirm = await receive();
      if (confirm?.t !== 'join_confirm') return;
      if (confirm.confirm !== tags.joiner) {
        // A wrong try: new letters; five in a row and the letters wait, longer each round.
        const tries = home.tries + 1;
        if (tries >= PAIR_TRIES_BEFORE_WAIT) {
          waitRounds += 1;
          lockedUntil = now().getTime() + pairWaitSeconds(waitRounds) * 1000;
          change((h) => {
            h.tries = 0;
            h.letters = fakeWorldLetters();
          });
          return refuse({
            t: 'join_refused',
            reason: 'too_many_tries',
            until: new Date(lockedUntil).toISOString(),
          });
        }
        change((h) => {
          h.tries = tries;
          h.letters = fakeWorldLetters();
        });
        return refuse({ t: 'join_refused', reason: 'wrong_letters' });
      }
      if (home.tries > 0)
        change((h) => {
          h.tries = 0;
        });
      await send({
        t: 'join_proved',
        confirm: tags.homeBox,
        homeBox: { version: '0.2.0', api: HOME_API, name: home.name },
      });

      if (!claimed) {
        // The first to prove the letters owns it; the Whombat they named does every job.
        const app = wayOf({ kind: first.joiner.kind, key: appKey, name: first.joiner.device });
        const link = first.link
          ? (wayOf({
              kind: 'whombat',
              key: first.link.key,
              name: first.link.device,
              jobs: CLAIM_JOBS,
            }) as Extract<FakeWorldWay, { kind: 'whombat' }>)
          : null;
        const person: FakeWorldPerson = {
          person: boxId('hp'),
          name: first.name,
          role: 'owner',
          since: iso(),
          ways: link ? [app, link] : [app],
          from,
        };
        change((h) => {
          h.people = [person];
        });
        notify.seed({ ...app, person: person.person });
        await send({
          t: 'join_done',
          person: person.person,
          name: person.name,
          role: 'owner',
          way: app.way,
          link: link ? { way: link.way, key: link.key, jobs: link.jobs } : null,
        });
        links([link?.key]);
        await channel.close().catch(() => {});
        return;
      }

      // Claimed: the join waits for the owner's yes, ten minutes at most; a new try from the same key replaces it.
      const others = liveJoins().filter((j) => j.key !== appKey);
      if (others.length >= HOME_JOINS_WAITING_MAX)
        return refuse({ t: 'join_refused', reason: 'full', what: 'joins' });
      const join: FakeWorldJoin = {
        join: boxId('hj'),
        name: first.name,
        kind: first.joiner.kind,
        key: appKey,
        link: first.link && !fakeWorldHomeWayOf(home, first.link.key) ? first.link.key : null,
        at: iso(),
        until: new Date(now().getTime() + JOIN_WAIT_SECONDS * 1000).toISOString(),
        from,
      };
      joinNames.set(join.join, { device: first.joiner.device, link: first.link?.device ?? null });
      change((h) => {
        h.joins = [...others, join];
      });
      const answered = new Promise<JoinOutcome>((resolve) => waiting.set(join.join, resolve));
      await send({ t: 'join_waiting', join: join.join, until: join.until });
      live((conn) => roleOf(conn.person) === 'owner', {
        kind: 'join_waiting',
        join: join.join,
        name: join.name,
      });
      changed({ joins: true });
      links([join.link]);
      // The channel stays open until the owner answers; when the joiner goes, the join still waits.
      const outcome = await Promise.race([answered, channel.receive().then(() => null)]);
      if (waiting.get(join.join) && outcome === null) waiting.delete(join.join);
      if (outcome === null) {
        await channel.close().catch(() => {});
        return;
      }
      await send('done' in outcome ? outcome.done : outcome.refused);
      await channel.close().catch(() => {});
    } catch {
      ch?.abort(new Error('Letters ended'));
    } finally {
      if (!ch) stream.abort(new Error('Letters ended'));
    }
  };

  /* Calls ------------------------------------------------------------------------------------------------------ */

  const me = (way: string) => fakeWorldHomeMe(home, way);
  const notFound = (what: 'person' | 'way' | 'invite' | 'join'): CallResult => ({
    ok: false,
    error: { code: 'not_found', what },
  });

  /** One call in a person's session, after the role check. */
  const answer = async (
    call: HomeCallName,
    input: Record<string, unknown>,
    who: { person: string; way: string; route: HomeRoute; lang?: 'en' | 'nl' },
    minor: number,
  ): Promise<CallResult> => {
    const person = home.people.find((p) => p.person === who.person);
    if (!person?.ways.some((w) => w.way === who.way)) return { ok: false, error: { code: 'removed' } };
    if (isMediaCall(call))
      return { ok: true, output: media.answer(call, input, person.person, person.role, who.route) };
    if (isWorkflowCall(call)) {
      const refused = workflows.refusal(call, input, person.person, minor, who.lang);
      if (refused) return { ok: false, error: refused };
      return {
        ok: true,
        output: workflows.answer(call, input, person.person, person.role, who.route, who.lang),
      };
    }
    if (isAlarmCall(call)) return { ok: true, output: alarm.answer(call, input, person, who.route) };
    if (isCameraLiveCall(call))
      return {
        ok: true,
        output: await cameras.live(input as CameraLiveInput, who, person.person, who.route),
      };
    if (isCameraCall(call))
      return { ok: true, output: cameras.answer(call, input, who, person.person, who.route) };
    if (isDemoSetupCall(call)) return setup(call, input, person, who.route, workshop, minor);
    switch (call) {
      case 'assistant.host':
        return {
          ok: true,
          output: assistantHost.answer(input as import('@whombat/home-api/v2').AssistantHostInput, who.route),
        };
      case 'assistant.choice': {
        const told = assistantChoices.answer({ person: person.person, role: person.role }, input, minor);
        if (!told.ok) return told;
        if (told.changed) changed({ you: [person.person] });
        return { ok: true, output: told.output };
      }
      case 'app.sensors': {
        const way = person.ways.find((w) => w.way === who.way);
        if (!way) return { ok: false, error: { code: 'removed' } };
        return { ok: true, output: sensors.answer(AppSensorsInput.parse(input), person.person, way) };
      }
      case 'me':
        return { ok: true, output: me(who.way) };
      case 'me.rename':
        change((h) => {
          const p = h.people.find((x) => x.person === who.person);
          if (p) p.name = String(input.name);
        });
        changed({ people: true, you: [who.person] });
        links(whombatKeys(person));
        return { ok: true, output: me(who.way) };
      case 'me.ways.rename': {
        if (!person.ways.some((w) => w.way === input.way)) return notFound('way');
        change((h) => {
          const w = h.people.find((x) => x.person === who.person)?.ways.find((x) => x.way === input.way);
          if (w) w.name = String(input.name);
        });
        changed({ you: [who.person] });
        return { ok: true, output: me(who.way) };
      }
      case 'me.ways.remove': {
        const gone = person.ways.find((w) => w.way === input.way);
        if (!gone) return notFound('way');
        if (gone.way === who.way || person.ways.length === 1)
          return { ok: false, error: { code: 'invalid_input', paths: ['way'] } };
        removeWay(person.person, gone.way);
        return { ok: true, output: me(who.way) };
      }
      case 'me.leave': {
        if (person.role === 'owner') return { ok: false, error: { code: 'only_owner' } };
        removePerson(person.person, false);
        return { ok: true, output: { left: true } };
      }
      case 'people':
        return { ok: true, output: fakeWorldHomePeople(home, who.person) };
      case 'people.role': {
        const target = home.people.find((p) => p.person === input.person);
        if (!target) return notFound('person');
        if (target.role === 'owner') return { ok: false, error: { code: 'only_owner' } };
        change((h) => {
          const p = h.people.find((x) => x.person === target.person);
          if (p) p.role = input.role as GivenRole;
        });
        if (input.role === 'member') assistantChoices.drop(target.person);
        changed({ people: true });
        links(whombatKeys(target));
        // A new role is a new session for them.
        bye((c) => c.person === target.person, 'role_changed');
        return {
          ok: true,
          output: fakeWorldHomePeople(home, who.person).people.find((p) => p.person === target.person),
        };
      }
      case 'people.remove': {
        const target = home.people.find((p) => p.person === input.person);
        if (!target) return notFound('person');
        if (target.role === 'owner') return { ok: false, error: { code: 'only_owner' } };
        removePerson(target.person, true);
        return { ok: true, output: { removed: true } };
      }
      case 'people.ways.remove': {
        const target = home.people.find((p) => p.person === input.person);
        const gone = target?.ways.find((w) => w.way === input.way);
        if (!target || !gone) return notFound(target ? 'way' : 'person');
        if (gone.way === who.way) return { ok: false, error: { code: 'invalid_input', paths: ['way'] } };
        if (target.ways.length === 1) {
          if (target.role === 'owner') return { ok: false, error: { code: 'only_owner' } };
          // The last way in going takes the person with it.
          removePerson(target.person, true);
        } else removeWay(target.person, gone.way);
        return { ok: true, output: { removed: true } };
      }
      case 'people.jobs': {
        const found = home.people
          .flatMap((p) => p.ways.map((w) => ({ p, w })))
          .find((x) => x.w.way === input.way);
        if (!found) return notFound('way');
        if (found.w.kind !== 'whombat')
          return { ok: false, error: { code: 'invalid_input', paths: ['way'] } };
        const jobs = input.jobs as LinkJob[];
        change((h) => {
          const w = h.people.flatMap((p) => p.ways).find((x) => x.way === input.way);
          if (w?.kind === 'whombat') w.jobs = [...jobs];
        });
        changed({ people: true, you: [found.p.person] });
        links([found.w.key]);
        return { ok: true, output: { way: found.w.way, jobs } };
      }
      case 'invites':
        return { ok: true, output: { invites: fakeWorldHomeInvites(home, now()) } };
      case 'invites.make': {
        const target = home.people.find((p) => p.person === input.person);
        if (!target) return notFound('person');
        const made = await makeInvite(
          target.person,
          input.kind === 'whombat' ? 'whombat' : 'app',
          Number(input.days ?? 7),
        );
        if (!made) return { ok: false, error: { code: 'full', what: 'invites' } };
        return {
          ok: true,
          output: {
            invite: fakeWorldHomeInvites(home, now()).find((i) => i.invite === made.invite),
            link: made.link,
          },
        };
      }
      case 'invites.cancel': {
        if (!home.invites.some((i) => i.invite === input.invite)) return notFound('invite');
        change((h) => {
          h.invites = h.invites.filter((i) => i.invite !== input.invite);
        });
        changed({ invites: true });
        return { ok: true, output: { cancelled: true } };
      }
      case 'joins':
        return { ok: true, output: { joins: fakeWorldHomeJoins(home, now()) } };
      case 'joins.approve':
        return answerJoin(
          String(input.join),
          input.role as GivenRole,
          typeof input.name === 'string' ? input.name : undefined,
        );
      case 'joins.refuse':
        return answerJoin(String(input.join), 'no');
      case 'ownLink':
        return { ok: true, output: ownLink() };
      case 'ownLink.set':
        change((h) => {
          h.ownLink = input.on === true;
        });
        // Remote help says whether support can reach the box.
        live((conn) => roleOf(conn.person) === 'owner', { kind: 'changed', what: ['remote_help'] });
        // Everyone's phone messages say whether they can go out.
        live(() => true, { kind: 'changed', what: ['notify'] });
        return { ok: true, output: ownLink() };
      case 'updates.internet':
      case 'updates.internet.set':
        if (call === 'updates.internet.set') {
          internetUpdates = input.on === true;
          live((conn) => roleOf(conn.person) === 'owner', { kind: 'changed', what: ['settings'] });
        }
        return { ok: true, output: { on: internetUpdates, available: true } };
      case 'updates.channel.set': {
        channel = input.channel === 'beta' ? 'beta' : 'stable';
        const { body } = await made.call({ api: HOME_API_1, lang: 'en', call: 'settings', input: {} });
        const res = body as { ok: boolean; output?: { updates: object }; error?: HomeError };
        if (!res.ok || !res.output) return { ok: false, error: res.error as HomeError };
        return { ok: true, output: { ...res.output.updates, channel } };
      }
      case 'backup.list':
        return { ok: true, output: await fakeHomeBackups(made) };
      case 'backup.recovery.check':
        return { ok: true, output: fakeRecoveryCheck(input) };
      case 'me.passkey.begin':
      case 'me.passkey.add':
        return { ok: false, error: { code: 'unknown_call', call } };
      // Your passkey of Whombat's (2.5). The fake checks no signature: the fake world's passkeys sign nothing.
      case 'personalPasskey.begin':
        return {
          ok: true,
          output: {
            nonce: [...randomBytes(32)].map((b) => b.toString(16).padStart(2, '0')).join(''),
            rpId: input.rpId === 'whombat.app' ? 'whombat.app' : 'app.whombat.com',
            appliance: home.key,
            host: null,
            user: { name: person.name },
            excludeCredentialIds: person.ways.flatMap((w) => (w.kind === 'passkey' ? [w.credential] : [])),
            timeoutMs: 120_000,
          },
        };
      case 'personalPasskey.record':
        return { ok: true, output: { record: null, places: [] } };
      case 'personalPasskey.link':
      case 'personalPasskey.register': {
        const credential = String((input.response as { id?: unknown } | undefined)?.id ?? '');
        const holder = home.people.find((p) =>
          p.ways.some((w) => w.kind === 'passkey' && w.credential === credential),
        );
        if (holder && holder.person !== person.person)
          return { ok: false, error: { code: 'already_joined' } };
        let way = person.ways.find((w) => w.kind === 'passkey' && w.credential === credential)?.way;
        if (!way) {
          const counted = person.ways.filter((w) => !('via' in w && w.via)).length;
          if (counted >= HOME_WAYS_MAX) return { ok: false, error: { code: 'full', what: 'ways' } };
          const made = boxId('hw');
          way = made;
          change((h) => {
            h.people
              .find((x) => x.person === person.person)
              ?.ways.push({
                way: made,
                kind: 'passkey',
                name: String(input.name),
                credential,
                rpId: 'app.whombat.com',
                since: iso(),
                lastSeen: null,
              });
          });
          changed({ people: true, you: [person.person] });
        }
        return { ok: true, output: { way: me(who.way).ways.find((w) => w.way === way) } };
      }
      default: {
        // A home nobody has set up yet answers the household reads from its own empty state.
        const household = home.newHome ? newHomeHouseholdAnswer(call, input, person, now()) : null;
        if (household) return household;
        const helped = remoteHelp.answer(call, input, {
          person: person.person,
          name: person.name,
          passkeys: person.ways.flatMap((w) =>
            w.kind === 'passkey' ? [{ credential: w.credential, rpId: w.rpId }] : [],
          ),
        });
        if (helped) return helped;
        const moded = modes.answer(call, input, { person: person.person, name: person.name });
        if (moded) return moded;
        const told = notify.answer(call, input, {
          person: person.person,
          way: who.way,
          role: person.role,
          wayName: person.ways.find((w) => w.way === who.way)?.name ?? person.name,
        });
        if (told) return told;
        const setUp = await deviceSetup?.answer(call, input);
        if (setUp) return setUp;
        const discovered = discovery.answer(call, input, iso());
        if (discovered) return discovered;
        const movedIn = moveIn.answer(call, input, { role: person.role, name: person.name });
        if (movedIn) return movedIn;
        const moved = migration.answer(call, input, {
          person: person.person,
          route: who.route,
          role: person.role,
          name: person.name,
          ...(who.lang && { lang: who.lang }),
        });
        if (moved) {
          // Its overview carries the devices' health too (2.8).
          const out = await moved;
          return out.ok ? { ...out, output: health.decorate(call, out.output) } : out;
        }
        const dashed = dashboards.answer(call, input, { person: person.person, role: person.role });
        if (dashed) return dashed;
        const quickly = quick.answer(call, input, { person: person.person, role: person.role });
        if (quickly) return quickly;
        const sorted = moveAi.answer(call, input, { role: person.role });
        if (sorted) return sorted;
        const ruled = rules.answer(call, input, { ...person, minor });
        if (ruled) return ruled;
        const energized = energy.answer(call, input);
        if (energized) return energized;
        const healthy = health.answer(call, input);
        if (healthy) return { ok: true, output: await healthy };
        // The home itself: the made-up home of 1.2, whose shapes 2 keeps.
        const { body } = await made.call({ api: HOME_API_1, lang: 'en', call, input });
        const res = body as { ok: boolean; output?: unknown; error?: HomeError };
        if (!res.ok) return { ok: false, error: res.error as HomeError };
        // From 2.8 each device says how it is.
        res.output = health.decorate(call, res.output);
        // From 2.8 energy has periods and sources, and history reaches a week, a month or a year.
        if (call === 'energy') return { ok: true, output: energy.energy(res.output, input) };
        if (call === 'history' && energy.isRange(input))
          return { ok: true, output: energy.history(res.output, input) };
        // From 2.1 a room's page carries its scene buttons.
        if (call === 'room')
          return {
            ok: true,
            output: { ...(res.output as object), scenes: rules.roomScenes(String(input.room)) },
          };
        // From 2.2 the owner chooses the channel.
        if (call === 'settings') {
          const settings = fakeMaintenance(
            res.output as Parameters<typeof fakeMaintenance>[0],
            now(),
            home.backupLate ? { backupLate: true, updateWentBack: true } : undefined,
          );
          return { ok: true, output: { ...settings, updates: { ...settings.updates, channel } } };
        }
        return { ok: true, output: deviceSetup ? deviceSetup.withVoice(call, res.output) : res.output };
      }
    }
  };

  const removeWay = (person: string, way: string) => {
    const target = home.people.find((p) => p.person === person);
    const gone = target?.ways.find((w) => w.way === way);
    if (!target || !gone) return;
    sensors.forget(person, way);
    notify.forget({ way });
    change((h) => {
      const p = h.people.find((x) => x.person === person);
      if (p) p.ways = p.ways.filter((w) => w.way !== way);
    });
    changed({ people: true, you: [person] });
    if (gone.kind === 'whombat') links([gone.key]);
    bye((c) => c.way === way, 'removed');
  };

  const removePerson = (person: string, removed: boolean) => {
    const target = home.people.find((p) => p.person === person);
    if (!target) return;
    sensors.forget(person);
    assistantChoices.drop(person);
    notify.forget({ person });
    modes.forget(person);
    change((h) => {
      h.people = h.people.filter((p) => p.person !== person);
      h.invites = h.invites.filter((i) => i.person !== person);
    });
    changed({ people: true, invites: true });
    links(whombatKeys(target));
    // Leaving answers first and then says goodbye; a removal says it at once.
    if (removed) bye((c) => c.person === person, 'removed');
    else setTimeout(() => bye((c) => c.person === person, 'removed'), 0);
  };

  const appChannel = async (stream: ByteStream, route: HomeRoute) => {
    let ch: SecureConnection | null = null;
    let conn: AppSessionConn | null = null;
    const sendRaw = (frame: unknown) =>
      (ch as SecureConnection).send(encoder.encode(JSON.stringify(AppFrame.parse(frame))));
    try {
      ch = await acceptResponder({ stream, identity, prologue: HOME_APP_PROLOGUE, limits: LIMITS });
      const appKey = ch.remotePeerId;
      await sendRaw({
        t: 'app_ready',
        api: HOME_API,
        nonce: base64url(randomBytes(16)),
        homeBox: { kind: 'homebox', name: home.name, version: '0.2.0' },
      });
      const helloRaw = await ch.receive();
      if (!helloRaw) return;
      const hello = AppFrame.parse(JSON.parse(decoder.decode(helloRaw)));
      if (hello.t !== 'app_hello') return;
      const agreement = homeApiAgreement(hello.api, HOME_API);
      if (!agreement.ok) {
        await sendRaw({
          t: 'app_refused',
          reason: 'unsupported_version',
          api: HOME_API,
          whoMustUpdate: agreement.whoMustUpdate,
        });
        await ch.close().catch(() => {});
        return;
      }
      let found = fakeWorldHomeWayOf(home, appKey);
      // A new phone or browser signs in with a passkey of the person's (2.5): it becomes a way in under that passkey.
      // The fake trusts the touch: the fake world's passkeys sign nothing.
      if (!found && hello.passkey) {
        const credential = hello.passkey.id;
        const holder = home.people.find((p) =>
          p.ways.some((w) => w.kind === 'passkey' && w.credential === credential),
        );
        const passkeyWay = holder?.ways.find((w) => w.kind === 'passkey' && w.credential === credential);
        if (!holder || !passkeyWay) {
          await sendRaw({ t: 'app_refused', reason: 'passkey' });
          await ch.close().catch(() => {});
          return;
        }
        const kind = hello.app.kind;
        change((h) => {
          h.people
            .find((x) => x.person === holder.person)
            ?.ways.push({
              way: boxId('hw'),
              kind,
              name: hello.device ?? (kind === 'phone' ? 'Phone' : 'Browser'),
              key: appKey as PeerIdString,
              since: iso(),
              lastSeen: null,
              via: passkeyWay.way,
            });
        });
        changed({ people: true, you: [holder.person] });
        found = fakeWorldHomeWayOf(home, appKey);
      }
      if (!found || found.way.kind === 'whombat' || found.way.kind === 'passkey') {
        const join = liveJoins().find((j) => j.key === appKey);
        await sendRaw(
          join
            ? { t: 'app_refused', reason: 'waiting_approval', until: join.until }
            : { t: 'app_refused', reason: 'unknown_key' },
        );
        await ch.close().catch(() => {});
        return;
      }
      change((h) => {
        const w = h.people.flatMap((p) => p.ways).find((x) => x.way === found.way.way);
        if (w) w.lastSeen = iso();
      });
      conn = {
        route,
        person: found.person.person,
        way: found.way.way,
        key: appKey,
        channel: ch,
        sendChain: Promise.resolve(),
        liveSeq: 0,
        lang: hello.lang,
      };
      sessions.add(conn);
      await sendApp(conn, {
        t: 'app_welcome',
        api: { major: HOME_API.major, minor: agreement.minor },
        you: { person: found.person.person, name: found.person.name, role: found.person.role },
        way: found.way.way,
        route,
      });
      const uploads = new Map<
        string,
        { input: unknown; bytes: number; sha256: string; parts: Uint8Array[]; size: number }
      >();
      for (;;) {
        const raw = await ch.receive();
        if (raw === null || !sessions.has(conn)) break;
        const frame = AppFrame.parse(JSON.parse(decoder.decode(raw)));
        if (frame.t === 'ping') {
          await sendApp(conn, { t: 'pong', n: frame.n });
          continue;
        }
        if (frame.t === 'chunk') {
          // Bring in's zip after its `import.preview`: answered once the last chunk is in and its bytes add up.
          const upload = uploads.get(frame.id);
          if (!upload) continue;
          // An empty last chunk: the app stopped sending, and the upload ends here.
          const part = frame.data === '' ? new Uint8Array(0) : decodeBase64(frame.data);
          upload.size += part.byteLength;
          const fits = frame.seq === upload.parts.length && upload.size <= upload.bytes;
          upload.parts.push(part);
          if (!fits || frame.last) uploads.delete(frame.id);
          if (fits && !frame.last) continue;
          const whole = new Uint8Array(upload.size);
          let at = 0;
          for (const p of upload.parts) {
            whole.set(p, at);
            at += p.byteLength;
          }
          const result: CallResult =
            fits && upload.size === upload.bytes && sha256HexOf(whole) === upload.sha256
              ? await answerCall('import.preview', upload.input, conn, agreement.minor)
              : { ok: false, error: { code: 'import_source', source: 'zip', problem: 'unreadable' } };
          if (sessions.has(conn)) await sendApp(conn, { t: 'result', id: frame.id, result });
          continue;
        }
        if (frame.t !== 'call') continue;
        const from = (frame.input as { from?: { kind?: unknown; bytes?: unknown; sha256?: unknown } } | null)
          ?.from;
        if (frame.call === 'import.preview' && from?.kind === 'zip') {
          uploads.set(frame.id, {
            input: frame.input,
            bytes: Number(from.bytes),
            sha256: String(from.sha256),
            parts: [],
            size: 0,
          });
          continue;
        }
        const result = await answerCall(frame.call, frame.input, conn, agreement.minor);
        if (sessions.has(conn)) await sendApp(conn, { t: 'result', id: frame.id, result });
      }
    } catch {
      ch?.abort(new Error('Session ended'));
    } finally {
      if (conn) {
        cameras.end(conn);
        sessions.delete(conn);
      }
      if (!ch) stream.abort(new Error('Session ended'));
    }
  };

  const answerCall = async (
    call: string,
    input: unknown,
    conn: AppSessionConn,
    minor: number,
  ): Promise<CallResult> => {
    const parsed = readCall('home_box', call, input, minor, HOME_API.minor);
    if (!parsed.ok) return { ok: false, error: parsed.error };
    const role: HomeRole | null = roleOf(conn.person);
    if (!role) return { ok: false, error: { code: 'removed' } };
    const refused = askerRefusal(parsed.call, { who: 'person', role }, parsed.input);
    if (refused) return { ok: false, error: refused };
    const from = (parsed.input as { from?: { kind?: string; combineLive?: boolean } } | undefined)?.from;
    // From 2.22 Bring in reads the zip and the Home box's own connection in one preview: not without a connection.
    if (parsed.call === 'import.preview' && from?.combineLive && migration.migration().homeAssistant === null)
      return { ok: false, error: { code: 'home_assistant', problem: 'not_connected' } };
    const result = await answer(parsed.call, (parsed.input ?? {}) as Record<string, unknown>, conn, minor);
    if (!result.ok) return { ok: false, error: errorForMinor(result.error, minor, HOME_API) };
    // From 2.22 the preview says what it read, and what the folder added that the connection doesn't show.
    if (parsed.call === 'import.preview' && minor >= HOME_MOVE_IN_MINOR) {
      const files = from?.kind === 'zip';
      const live = !files || from?.combineLive === true;
      result.output = {
        ...(result.output as object),
        sources: { live, files, fromFiles: files ? { yamlEntities: 3, starts: true } : null },
      };
    }
    // Every answer in Home API 2's own shape, as the app reads it.
    try {
      return {
        ok: true,
        output: answerForMinor(parsed.call, homeAnswerOutput(parsed.call, result.output), minor),
      };
    } catch (error) {
      console.error(`The fake Home box's answer to ${parsed.call} doesn't fit Home API 2`, error);
      return { ok: false, error: { code: 'unknown_call', call: parsed.call } };
    }
  };

  /* Controls --------------------------------------------------------------------------------------------------- */

  /** Someone else's app on the letters channel. */
  const joiner = { key: home.key, letters: (stream: ByteStream) => box.accept('letters', stream, 'other') };

  const box: FakeWorldHomeBox = {
    key: home.key,
    home: () => home,
    accept(channel, stream, from = 'app', route = 'whombat') {
      if (channel === 'letters') void lettersChannel(stream, from);
      else void appChannel(stream, route);
    },
    answers: () => home.ownLink === true && home.reachable,
    linkOn() {
      if (home.ownLink) return;
      change((h) => {
        h.ownLink = true;
      });
    },
    async invite(input) {
      let person = home.people.find((p) => p.name === input.name);
      if (!person) {
        // They joined at home from their phone first, as a new person does.
        const phone = await generateIdentity();
        person = {
          person: boxId('hp'),
          name: input.name,
          role: input.role,
          since: iso(),
          ways: [wayOf({ kind: 'phone', key: phone.peerId, name: `${input.name}’s phone` })],
          from: 'other',
        };
        const added = person;
        change((h) => {
          h.people.push(added);
        });
        changed({ people: true });
      }
      const made = await makeInvite(person.person, 'app', 7);
      if (!made) throw new Error('the Home box has as many invites as it keeps');
      return homeInviteLink(made.link);
    },
    unlink(whombatKey) {
      const found = fakeWorldHomeWayOf(home, whombatKey);
      if (found?.way.kind !== 'whombat') return { code: 'not_linked' };
      if (found.person.ways.length === 1) {
        if (found.person.role === 'owner') return { code: 'only_owner' };
        removePerson(found.person.person, true);
      } else removeWay(found.person.person, found.way.way);
      return null;
    },
    otherJoins: (input) => fakeWorldOtherJoins(joiner, home.letters, input),
    inviteJoins: (input) => fakeWorldInviteJoins(joiner, input),
    ownerAnswers(answerTo) {
      const join = [...liveJoins()].reverse().find((j) => j.from === 'app');
      if (!join) throw new Error('no join of the app’s waits');
      const result = answerJoin(join.join, answerTo);
      if (!result.ok) throw new Error(`the owner couldn’t answer: ${result.error.code}`);
    },
    setReachable(on) {
      if (home.reachable === on) return;
      change((h) => {
        h.reachable = on;
      });
      if (!on) for (const conn of [...sessions]) conn.channel.abort(new Error('Out of reach'));
      links(home.people.flatMap((p) => whombatKeys(p)));
    },
    migration,
    remoteHelp: remoteHelp.support,
    stop() {
      stopped = true;
      deviceSetup?.stop();
    },
  };
  return box;
}

export { fakeWorldHomeSummary } from './fakeWorld';
