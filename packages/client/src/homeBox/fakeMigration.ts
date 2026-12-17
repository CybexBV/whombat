/**
 * The made-up Home box's move from Home Assistant (Home API 2.4, docs/decisions/home.md), shared by fixture mode's
 * Home box (`../homeBoxApp/fake`) and the managed fake world's (`../homeBoxApp/fakeWorldBox`). It answers `migration`,
 * `migration.set`, `migration.clearImport`, `import.review`, `import.review.check` and `devices.place`, owns the Home box's own Home Assistant
 * connection (`homeAssistant`, `homeAssistant.set`), and adds 2.4's words to the made-up home's older answers: the
 * overview's card, the pause's reason, a shadow day's score, Bring in's automations, and the tries Shadow's pause
 * refused. Shadow really pauses the made-up home's control, and Take over really switches the made-up rules (whose
 * Home Assistant counterparts go off), so the pages and the Automations tab agree with the move. Like a real Home box,
 * which stops reading Home Assistant after Bring in, Shadow keeps no score and is ready as soon as it starts; with
 * `scored` it answers as an older Home box, with a daily score and seven good days to wait for.
 */
import { HOME_API as HOME_API_1 } from '@whombat/home-api';
import {
  DevicePlaceInput,
  HA_TOKEN_NAME_PREFIX,
  type HaCandidate,
  type HaHandOver,
  type HomeError,
  type HomeLiveMessage,
  type HomeRole,
  type HomeRoute,
  ImportReviewCheckInput,
  ImportReviewInput,
  type ImportReviewItem,
  MIGRATION_GOOD_DAYS,
  MIGRATION_STEPS,
  type Migration,
  type MigrationCard,
  MigrationEntitiesInput,
  MigrationEntitiesOutput,
  MigrationLedgerInput,
  MigrationLedgerOutput,
  MigrationSetInput,
  migrationEntitiesNeed,
  migrationLedgerNeed,
  type ReviewWhy,
  type RuleRow,
  SetBy,
  type TakeOverGroup,
  WHOLE_HOME_GROUP,
} from '@whombat/home-api/v2';
import { HA_CONNECTIONS, MIGRATION_SHADOW } from '@whombat/home-api/v2/examples';
import { z } from 'zod';
import type { FakeHomeBox } from './fake';
import { createDemoEntities } from './fakeEntities';
import type { FakeHomeState } from './fakeHome';
import { createDemoLedger } from './fakeLedger';
import type { FakeHomeRules } from './fakeRules';
import { decodeBase64 } from './v2/tunnel-pipe';
import { HomeHaFolderError } from './v2/whombat';

/** Where a made-up move starts from; `not_started` by default. */
export const FAKE_MIGRATION_SCENARIOS = [
  'not_started',
  'bring_in',
  'rooms',
  'choose',
  'shadow',
  'ready',
  'taking_over',
  'done',
] as const;
export type FakeMigrationScenario = (typeof FAKE_MIGRATION_SCENARIOS)[number];

export function isFakeMigrationScenario(value: unknown): value is FakeMigrationScenario {
  return (FAKE_MIGRATION_SCENARIOS as readonly unknown[]).includes(value);
}

/** The made-up Home Assistant every made-up Whombat reaches: the design's, at its address and with its own id. */
export const FAKE_HOME_ASSISTANT = {
  connection: HA_CONNECTIONS.burrowHq,
  name: 'Linden Lane',
  url: MIGRATION_SHADOW.homeAssistant.url,
  ha: MIGRATION_SHADOW.homeAssistant.ha,
  version: '2026.12.1',
} as const;

/** A Home Assistant a made-up Whombat reaches that it can't use: its token isn't an administrator's. */
export const FAKE_HOME_ASSISTANT_NOT_ADMIN = {
  connection: 'con_riversideha01',
  name: 'Riverside office',
  url: 'https://ha.riverside.example.com',
} as const;

/** Home Assistant's automations and scenes Home doesn't do, which stay there. */
const STAY = [
  { entity: 'automation.kitchen_message_phones', name: 'Kitchen: message the phones' },
  { entity: 'automation.bedroom_radio_alarm', name: 'Bedroom: radio alarm' },
  { entity: 'automation.garden_weather_warning', name: 'Garden: weather warning' },
  { entity: 'scene.living_room_hue_movie', name: 'Living room: Hue movie' },
] as const;

const MIN = 60_000;
const DAY = 86_400_000;
/** Compared readings on a whole day, and on today so far. */
const READINGS_DAY = 41_230;
const READINGS_TODAY = 24_880;

const Stamp = z.object({ by: z.string(), at: z.string() });
const StageMark = z.object({
  state: z.enum(['ready', 'taken', 'needs_look']),
  since: z.string().nullable(),
  by: z.string().nullable(),
  problem: z
    .object({
      rule: z.string(),
      entity: z.string(),
      why: z.enum(['not_connected', 'unreachable', 'refused', 'not_found']),
    })
    .nullable(),
});
type StageMark = z.infer<typeof StageMark>;

/** The move as the fake keeps it: plain JSON, so the managed world keeps it across a reload. */
export const FakeMigrationSnapshot = z.object({
  v: z.literal(1),
  phase: z.enum(['not_started', 'setting_up', 'shadow', 'control']),
  step: z.enum(MIGRATION_STEPS).nullable(),
  started: Stamp.nullable(),
  homeAssistant: z
    .object({ url: z.string(), ha: z.string().nullable(), through: z.string().nullable(), since: z.string() })
    .nullable(),
  /** The Home box's own Home Assistant connection (`homeAssistant.set`), never its token. */
  connection: z.object({ url: z.string(), checked: z.string() }).nullable(),
  /** When Bring in first brought the home in. */
  broughtIn: z.string().nullable(),
  shadow: z
    .object({
      since: z.string(),
      by: z.string(),
      goodDays: z.number().int().min(0),
      ready: z.string().nullable(),
      keepListening: z.string().nullable(),
      refused: z.object({
        count: z.number().int().min(0),
        latest: z.array(z.object({ at: z.string(), by: SetBy, device: z.string() })).max(10),
      }),
    })
    .nullable(),
  control: Stamp.nullable(),
  groups: z.record(z.string(), StageMark),
  energy: StageMark,
  done: z.string().nullable(),
  /** Review items someone checked, by id. */
  checked: z.record(
    z.string(),
    z.object({ by: z.string(), at: z.string(), answer: z.enum(['right', 'changed', 'keep_apart']) }),
  ),
  /** Devices someone placed, by id: their room now. */
  placed: z.record(z.string(), z.string().nullable()),
  /** Today's differences a scenario said Home is right about. */
  explained: z.array(z.object({ difference: z.string(), by: z.string(), at: z.string() })),
});
export type FakeMigrationSnapshot = z.infer<typeof FakeMigrationSnapshot>;
type Kept = FakeMigrationSnapshot;

/** Who asks: their role and name on the Home box, and their app's language when the fake knows it. */
export interface FakeMigrationWho {
  person?: string;
  role: HomeRole;
  route?: HomeRoute;
  name: string;
  lang?: 'en' | 'nl';
  /** A screen asks, by its name. */
  screen?: boolean;
}

export type FakeMigrationAnswer = { ok: true; output: unknown } | { ok: false; error: HomeError };

export interface FakeMigrationOptions {
  now: () => Date;
  /** The made-up home (`./fake`): its 1.x answers, which the move decorates. */
  home: FakeHomeBox;
  /** Its rules (`./fakeRules`), which Take over switches. */
  rules: FakeHomeRules;
  /** The owner's name. */
  owner: string;
  /** Who started Shadow in a scenario; the owner by default. */
  admin?: string;
  /** The Whombat the scenarios picked Home Assistant through. */
  through?: string;
  /** Sends a live message to everyone's sessions. */
  emit: (message: HomeLiveMessage) => void;
  /** Only owners and admins hear ledger changes. */
  emitLedger?: (message: HomeLiveMessage) => void;
  scenario?: FakeMigrationScenario;
  /** A move kept before (`snapshot()`): wins over `scenario`. */
  snapshot?: FakeMigrationSnapshot;
  /** The Home box's own connection when no scenario sets it (fixture mode keeps the examples' one). */
  connection?: { url: string; checked: string } | null;
  /** Called after every change, to keep the snapshot. */
  onChange?: () => void;
  /**
   * Answer as an older Home box that still reads Home Assistant in Shadow: today's score, the good days and the seven it
   * needs, and Home Assistant's automations. Without it Shadow has nothing to wait for (`needs` 0, ready at once).
   */
  scored?: boolean;
}

export interface FakeMigration {
  /**
   * Answers a call the move owns or adds to (`migration…`, `import.review…`, `devices.place`, `homeAssistant…`,
   * `overview`, `pause`, `pause.set`, `shadow.week`, `import.preview`, `import.commit`, `control`); undefined for
   * any other.
   */
  answer(
    call: string,
    input: Record<string, unknown>,
    who: FakeMigrationWho,
  ): Promise<FakeMigrationAnswer> | undefined;
  /** A live message from the made-up home with 2.4's words (the pause's reason). */
  live(message: HomeLiveMessage): HomeLiveMessage;
  /** Where the move stands, as an owner or admin hears it. */
  migration(): Migration;
  /** The card on Home, as someone of that role hears it. */
  card(role: HomeRole): MigrationCard;
  /** What Bring in would find in the made-up Home Assistant (`ha.candidates`' `found`). */
  found(): { devices: number; rooms: number; automations: number; scenes: number };
  /** Shadow's good days go on by `n` days at once (a journey can't wait a week); nothing outside Shadow. */
  goodDays(n: number): void;
  snapshot(): FakeMigrationSnapshot;
}

type ReviewSeed = {
  item: string;
  kind: 'guess' | 'merge';
  why: ReviewWhy;
  target: { kind: 'device'; device: string } | { kind: 'room'; room: string };
  says: (name: string) => { en: string; nl: string };
};

/** Bring in's guesses on the made-up home: guesses first, then two Home Assistant rooms made one. */
const REVIEW: readonly ReviewSeed[] = [
  {
    item: 'guess:room-number:knx_light_bedroom_lamp',
    kind: 'guess',
    why: 'room_number',
    target: { kind: 'device', device: 'bedroom-lamp' },
    says: (name) => ({
      en: `“${name}” went to the Bedroom, because its name in the KNX setup starts with the bedroom’s number, 1.04.`,
      nl: `“${name}” staat in Bedroom, omdat de naam in de KNX-opzet begint met het nummer van die kamer, 1.04.`,
    }),
  },
  {
    item: 'guess:room-name:knx_light_study_desk',
    kind: 'guess',
    why: 'room_name',
    target: { kind: 'device', device: 'study-desk-lamp' },
    says: (name) => ({
      en: `“${name}” went to the Study, because its name in Home Assistant starts with “Study”.`,
      nl: `“${name}” staat in Study, omdat de naam in Home Assistant begint met “Study”.`,
    }),
  },
  {
    item: 'guess:knx-dpt:knx_sensor_kitchen_presence',
    kind: 'guess',
    why: 'sensor_kind',
    target: { kind: 'device', device: 'kitchen-presence' },
    says: (name) => ({
      en: `Home reads “${name}” as someone being there, because its KNX datapoint type is 1.018 (occupancy).`,
      nl: `Thuis leest “${name}” als iemand die er is, omdat het KNX-datapunttype 1.018 (bezetting) is.`,
    }),
  },
  {
    item: 'guess:floor:area_study',
    kind: 'guess',
    why: 'floor',
    target: { kind: 'room', room: 'study' },
    says: (name) => ({
      en: `Home put the ${name} in the Attic, because Home Assistant gives it no floor and its devices are on the attic’s KNX line.`,
      nl: `Thuis zette ${name} op Attic, omdat Home Assistant er geen verdieping bij geeft en de apparaten op de KNX-lijn van de zolder zitten.`,
    }),
  },
  {
    item: 'merge:area:boiler_room->utility-room',
    kind: 'merge',
    why: 'rooms_made_one',
    target: { kind: 'room', room: 'utility-room' },
    says: (name) => ({
      en: `Home Assistant has “${name}” and “Boiler room”; Home made them one room.`,
      nl: `Home Assistant heeft “${name}” en “Boiler room”; Thuis maakte er één kamer van.`,
    }),
  },
];
const MERGE_ITEM = 'merge:area:boiler_room->utility-room';

/** The day's score: never 100 while a reading differed unexplained. */
function scoreOf(toExplain: number): number {
  if (toExplain <= 0) return 100;
  return Math.min(99.9, Math.max(90, Math.round((100 - 0.6 * toExplain) * 10) / 10));
}

const READY_MARK: StageMark = { state: 'ready', since: null, by: null, problem: null };

function emptySnapshot(connection: Kept['connection']): Kept {
  return {
    v: 1,
    phase: 'not_started',
    step: null,
    started: null,
    homeAssistant: null,
    connection,
    broughtIn: null,
    shadow: null,
    control: null,
    groups: {},
    energy: { ...READY_MARK },
    done: null,
    checked: {},
    placed: {},
    explained: [],
  };
}

export function createFakeMigration(options: FakeMigrationOptions): FakeMigration {
  const { now, home, rules } = options;
  const homeState = home.homeState as FakeHomeState;
  if (!homeState) throw new Error('the made-up home keeps no state to move');
  const iso = (ms = 0) => new Date(now().getTime() + ms).toISOString();
  const admin = options.admin ?? options.owner;
  const through = options.through ?? 'Home Whombat';
  const scored = options.scored === true;
  let s: Kept = emptySnapshot(options.connection ?? null);

  /* The made-up home and its rules ------------------------------------------------------------------------------- */

  const call1 = async (call: string, input: unknown): Promise<FakeMigrationAnswer> => {
    const { body } = await home.call({ api: HOME_API_1, lang: 'en', call, input });
    const res = body as { ok: boolean; output?: unknown; error?: HomeError };
    return res.ok ? { ok: true, output: res.output } : { ok: false, error: res.error as HomeError };
  };
  const rows = () => rules.rows();
  const energyRule = (): RuleRow | null =>
    rows().find((r) => r.kind === 'program' && r.sets.includes('car-charger.charging')) ?? null;
  const takeOverRows = () => {
    const energy = energyRule()?.rule;
    return rows().filter((r) => r.takesOver.length > 0 && r.rule !== energy);
  };
  const roomRef = (room: string) => ({
    room,
    name: homeState.rooms.find((r) => r.id === room)?.name ?? room,
  });

  /** The groups Take over moves: the whole home first, then rooms in the home's order, rooms one rule shares together. */
  const plan = () => {
    const order = homeState.rooms.map((r) => r.id);
    const parent = new Map<string, string>();
    const find = (x: string): string => {
      let at = x;
      while (parent.get(at) !== at) at = parent.get(at) as string;
      return at;
    };
    const list = takeOverRows();
    for (const r of list) {
      for (const room of r.rooms) if (!parent.has(room)) parent.set(room, room);
      const [first, ...others] = r.rooms;
      for (const other of others) if (first) parent.set(find(other), find(first));
    }
    const whole = list.filter((r) => r.rooms.length === 0);
    const roots = [...new Set(order.filter((r) => parent.has(r)).map(find))];
    const groups = roots.map((root) => {
      const rooms = order.filter((r) => parent.has(r) && find(r) === root);
      return {
        group: rooms[0] as string,
        rooms,
        rules: list.filter((r) => r.rooms[0] !== undefined && find(r.rooms[0]) === root),
      };
    });
    return [{ group: WHOLE_HOME_GROUP, rooms: [] as string[], rules: whole }, ...groups].filter(
      (g) => g.rules.length > 0,
    );
  };
  const scenesIn = (rooms: readonly string[]) =>
    rooms.length === 0
      ? rules.roomScenes(null as unknown as string).length
      : rooms.reduce((n, room) => n + rules.roomScenes(room).length, 0);
  const automationsOf = (list: readonly RuleRow[]) =>
    new Set(list.flatMap((r) => r.takesOver.map((c) => c.entity)).filter((e) => e.startsWith('automation.')))
      .size;
  const haTotals = () => {
    const all = rows();
    const counterparts = all.flatMap((r) => r.takesOver).filter((c) => c.entity.startsWith('automation.'));
    const stayAutomations = STAY.filter((x) => x.entity.startsWith('automation.')).length;
    const sceneCount = scenesIn([]) + homeState.rooms.reduce((n, r) => n + scenesIn([r.id]), 0);
    return {
      automations: counterparts.length + stayAutomations,
      on: counterparts.filter((c) => c.state === 'on').length + stayAutomations,
      scenes: sceneCount + STAY.filter((x) => x.entity.startsWith('scene.')).length,
      sceneButtons: sceneCount,
      stayAutomations,
    };
  };

  /** Switches a rule as `rules.switch` does; the mutation happens at once, so setting up needs no wait. */
  const switchRule = (rule: string, on: boolean, name: string) =>
    rules.answer('rules.switch', { rule, on }, { role: 'owner', name }) as Promise<
      { ok: true; output: RuleRow } | { ok: false; error: HomeError }
    >;
  /** Bring in writes Home's own versions switched off: Home Assistant runs everything until Take over. */
  const allRulesOff = (name: string) => {
    const energy = energyRule();
    for (const r of [...takeOverRows(), ...(energy ? [energy] : [])])
      if (r.on || r.takesOver.some((c) => c.state !== 'on')) void switchRule(r.rule, false, name);
  };
  const groupRules = (group: string) => plan().find((g) => g.group === group)?.rules ?? [];

  /* Where the move stands ---------------------------------------------------------------------------------------- */

  const controlTaken = () => s.phase === 'control';
  const allGroupsTaken = () => plan().every((g) => s.groups[g.group]?.state === 'taken');
  const settleDone = () => {
    if (controlTaken() && allGroupsTaken() && s.energy.state === 'taken') s.done ??= iso();
    else s.done = null;
  };
  const todayToExplain = () => homeState.week.find((d) => d.state === 'today')?.toExplain ?? 0;

  const takeOver = (): Migration['takeOver'] => {
    if (!s.broughtIn) return null;
    const taken = controlTaken();
    const groups: TakeOverGroup[] = plan().map((g) => {
      const mark = s.groups[g.group] ?? READY_MARK;
      return {
        group: g.group,
        rooms: g.rooms.map(roomRef),
        rules: g.rules.map((r) => r.rule),
        automations: automationsOf(g.rules),
        scenes: scenesIn(g.rooms),
        state: taken ? mark.state : 'waiting',
        since: mark.since,
        by: mark.by,
        problem: taken && mark.state === 'needs_look' ? mark.problem : null,
      };
    });
    const grouped = new Set(groups.flatMap((g) => g.rooms.map((r) => r.room)));
    const allTaken = allGroupsTaken();
    const energy = energyRule();
    return {
      control: {
        state: taken ? 'taken' : 'ready',
        since: s.control?.at ?? null,
        by: s.control?.by ?? null,
      },
      rooms: {
        state: !taken ? 'waiting' : allTaken ? 'taken' : 'ready',
        groups,
        quiet: homeState.rooms.filter((r) => !grouped.has(r.id)).map((r) => roomRef(r.id)),
        stay: STAY.map((x) => ({ ...x })),
      },
      energy: {
        state:
          s.energy.state === 'taken'
            ? 'taken'
            : !taken || !allTaken
              ? 'waiting'
              : s.energy.state === 'needs_look'
                ? 'needs_look'
                : 'ready',
        since: s.energy.since,
        by: s.energy.by,
        rule: energy?.rule ?? null,
        problem: s.energy.state === 'needs_look' ? s.energy.problem : null,
      },
    };
  };

  const migration = (): Migration => {
    const totals = haTotals();
    const toExplain = todayToExplain();
    return {
      state: s.phase === 'control' ? (s.done ? 'done' : 'taking_over') : s.phase,
      step: s.phase === 'setting_up' ? s.step : null,
      started: s.started ? { ...s.started } : null,
      homeAssistant: s.homeAssistant ? { ...s.homeAssistant } : null,
      shadow:
        s.phase === 'shadow' && s.shadow
          ? scored
            ? {
                since: s.shadow.since,
                by: s.shadow.by,
                today: { matched: scoreOf(toExplain), toExplain },
                goodDays: s.shadow.goodDays,
                needs: MIGRATION_GOOD_DAYS,
                ready: s.shadow.ready,
                keepListening: s.shadow.keepListening,
                sent: 0,
                refused: structuredClone(s.shadow.refused),
                homeAssistant: { automations: totals.automations, on: totals.on },
              }
            : {
                // Nothing compared, nothing to wait for: ready the moment Shadow began.
                since: s.shadow.since,
                by: s.shadow.by,
                today: null,
                goodDays: 0,
                needs: 0,
                ready: s.shadow.since,
                keepListening: s.shadow.keepListening,
                sent: 0,
                refused: structuredClone(s.shadow.refused),
                homeAssistant: null,
              }
          : null,
      takeOver: takeOver(),
      done: s.done,
    } as Migration;
  };

  const openItems = () => (s.broughtIn ? REVIEW.filter((r) => !s.checked[r.item]).length : 0);
  const card = (role: HomeRole): MigrationCard => {
    const m = migration();
    const member = role === 'member';
    const groups = m.takeOver?.rooms.groups ?? [];
    return {
      state: m.state,
      step: member ? null : m.step,
      guessesOpen: member ? null : openItems(),
      shadow:
        m.shadow && s.shadow
          ? { goodDays: m.shadow.goodDays, needs: m.shadow.needs, ready: m.shadow.ready !== null }
          : null,
      takeOver:
        m.takeOver && controlTaken()
          ? {
              rooms: {
                taken: groups.filter((g) => g.state === 'taken').reduce((n, g) => n + g.rooms.length, 0),
                of: groups.reduce((n, g) => n + g.rooms.length, 0),
              },
              energy: m.takeOver.energy.state === 'taken',
            }
          : null,
    };
  };

  /** Bumped by every change, so a confirmation from before it no longer clears the import. */
  let revision = 0;
  const touched = (what: ('migration' | 'rules' | 'devices' | 'rooms' | 'settings')[] = ['migration']) => {
    revision += 1;
    options.emit({ kind: 'changed', what } as HomeLiveMessage);
    options.onChange?.();
  };

  /* Clearing the import (2.23) ----------------------------------------------------------------------------------- */

  /**
   * `migration.clearImport`: a preview with a confirmation, then the clearing. Home's control must be handed back first;
   * a confirmation from before any change previews again. The move starts over with the Home box's connection and the
   * Home Assistant it moves from kept, as the Home box keeps them, and the pause as it is; the made-up home's devices
   * stay, as Home's own.
   */
  const clearImport = (input: Record<string, unknown>): FakeMigrationAnswer => {
    const token = (revision + 1).toString(16).padStart(64, '0');
    const energy = energyRule();
    const counts = {
      devices: homeState.devices.length,
      rooms: homeState.rooms.length,
      floors: homeState.floors.length,
      dashboards: 2,
      rules: takeOverRows().length + (energy ? 1 : 0),
      scenes: haTotals().sceneButtons,
    };
    const answer = (state: string, confirm: string | null = null, c = counts) => ({
      ok: true as const,
      output: { state, confirm, ...c },
    });
    if (!s.broughtIn)
      return answer('empty', null, { devices: 0, rooms: 0, floors: 0, dashboards: 0, rules: 0, scenes: 0 });
    if (s.phase === 'control') return answer('hand_back');
    if (input.confirm !== token) return answer('preview', token);
    ledger.clear();
    rules.importOperations('clear');
    entities.clear();
    s = { ...emptySnapshot(s.connection), homeAssistant: s.homeAssistant };
    touched(['migration', 'rules', 'devices', 'rooms', 'settings']);
    return answer('cleared');
  };

  /* Review items ------------------------------------------------------------------------------------------------- */

  const reviewItem = (seed: ReviewSeed, lang: 'en' | 'nl'): ImportReviewItem => {
    let target: ImportReviewItem['target'];
    let name: string;
    if (seed.target.kind === 'device') {
      const id = seed.target.device;
      const dev = homeState.devices.find((d) => d.id === id);
      name = dev?.name ?? id;
      target = { kind: 'device', device: id, name, room: dev?.room ? roomRef(dev.room) : null };
    } else {
      const room = homeState.rooms.find((r) => r.id === (seed.target as { room: string }).room);
      name = room?.name ?? seed.target.room;
      const floor = homeState.floors.find((f) => f.id === room?.floor);
      target = {
        kind: 'room',
        room: seed.target.room,
        name,
        floor: floor ? { floor: floor.id, name: floor.name } : null,
      };
    }
    const checked = s.checked[seed.item];
    return {
      item: seed.item,
      kind: seed.kind,
      why: seed.why,
      says: seed.says(name)[lang],
      target,
      checked: checked ? { ...checked } : null,
      seen: s.broughtIn as string,
    };
  };

  const placeDevice = (device: string, room: string | null) => {
    const at = homeState.devices.findIndex((d) => d.id === device);
    const dev = homeState.devices[at];
    if (dev) homeState.devices[at] = { ...dev, room };
  };

  /* Steps -------------------------------------------------------------------------------------------------------- */

  const refuse = (error: HomeError): FakeMigrationAnswer => ({ ok: false, error });
  const order = (problem: Extract<HomeError, { code: 'migration' }>['problem']) =>
    refuse({ code: 'migration', problem });
  const begin = (who: FakeMigrationWho) => {
    s.started ??= { by: who.name, at: iso() };
    if (s.phase === 'not_started') {
      s.phase = 'setting_up';
      s.step ??= 'home_assistant';
    }
  };
  const freshShadow = (by: string, since = iso()): NonNullable<Kept['shadow']> => ({
    since,
    by,
    goodDays: 0,
    ready: null,
    keepListening: null,
    refused: { count: 0, latest: [] },
  });
  const startShadow = async (by: string) => {
    s.phase = 'shadow';
    s.step = null;
    s.control = null;
    s.shadow = freshShadow(by);
    // The phase first, so the made-up home's live `control` message carries the reason Shadow.
    await call1('pause.set', { paused: true });
  };
  const takeControl = async (who: FakeMigrationWho) => {
    s.phase = 'control';
    s.step = null;
    s.shadow = null;
    s.control = { by: who.name, at: iso() };
    s.started ??= { by: who.name, at: iso() };
    await call1('pause.set', { paused: false });
  };
  const counterpartProblem = (
    rule: RuleRow | undefined,
    error: HomeError | null,
  ): NonNullable<StageMark['problem']> => {
    const why =
      error?.code === 'home_assistant' &&
      (['not_connected', 'unreachable', 'refused', 'not_found'] as const).includes(error.problem as never)
        ? (error.problem as 'not_connected' | 'unreachable' | 'refused' | 'not_found')
        : 'unreachable';
    return {
      rule: rule?.rule ?? '',
      entity: rule?.takesOver[0]?.entity ?? 'automation.unknown',
      why,
    };
  };

  /** Switches a group's (or the energy manager's) rules; stops at the first Home Assistant refuses, undoing the rest. */
  const switchAll = async (
    list: readonly RuleRow[],
    on: boolean,
    name: string,
  ): Promise<StageMark['problem']> => {
    const done: RuleRow[] = [];
    for (const r of list) {
      const out = await switchRule(r.rule, on, name);
      if (!out.ok) {
        for (const back of done) await switchRule(back.rule, !on, name);
        return counterpartProblem(r, out.error);
      }
      if (!on && out.output.problem?.problem === 'counterpart') return counterpartProblem(r, null);
      done.push(r);
    }
    return null;
  };

  const set = async (input: MigrationSetInput, who: FakeMigrationWho): Promise<FakeMigrationAnswer> => {
    const ok = (what?: Parameters<typeof touched>[0]): FakeMigrationAnswer => {
      settleDone();
      touched(what);
      return { ok: true, output: migration() };
    };
    const asIs = (): FakeMigrationAnswer => ({ ok: true, output: migration() });
    switch (input.do) {
      case 'step':
        if (s.phase !== 'not_started' && s.phase !== 'setting_up') return asIs();
        if (s.phase === 'setting_up' && s.step === input.step) return asIs();
        begin(who);
        s.step = input.step;
        return ok();
      case 'home_assistant': {
        if (!s.connection) return refuse({ code: 'home_assistant', problem: 'not_connected' });
        const same =
          s.homeAssistant?.url === s.connection.url &&
          s.homeAssistant.through === input.through &&
          s.homeAssistant.ha === input.ha;
        if (same) return asIs();
        begin(who);
        s.homeAssistant = { url: s.connection.url, ha: input.ha, through: input.through, since: iso() };
        return ok();
      }
      case 'shadow':
        if (!s.broughtIn) return order('not_brought_in');
        if (s.phase === 'control') return order('hand_back_first');
        if (s.phase === 'shadow') return asIs();
        begin(who);
        await startShadow(who.name);
        return ok(['migration', 'settings']);
      case 'keep_listening':
        if (s.phase !== 'shadow' || !s.shadow) return order('not_in_shadow');
        if (s.shadow.keepListening && (!s.shadow.ready || s.shadow.keepListening >= s.shadow.ready))
          return asIs();
        s.shadow.keepListening = iso();
        return ok();
      case 'take_over': {
        if (!s.broughtIn) return order('not_brought_in');
        const what = input.what;
        if (what.stage === 'control') {
          if (who.role !== 'owner') return refuse({ code: 'not_allowed', need: 'owner' });
          if (controlTaken()) return asIs();
          await takeControl(who);
          return ok(['migration', 'settings']);
        }
        if (what.stage === 'room') {
          const group = plan().find((g) => g.group === what.group);
          if (!group) return refuse({ code: 'not_found', what: 'room_group' });
          if (!controlTaken()) return order('control_first');
          if (s.groups[group.group]?.state === 'taken') return asIs();
          const problem = await switchAll(group.rules, true, who.name);
          s.groups[group.group] = problem
            ? { state: 'needs_look', since: iso(), by: who.name, problem }
            : { state: 'taken', since: iso(), by: who.name, problem: null };
          return ok(['migration', 'rules']);
        }
        if (!controlTaken()) return order('control_first');
        if (!allGroupsTaken()) return order('rooms_first');
        if (s.energy.state === 'taken') return asIs();
        {
          const energy = energyRule();
          const problem = energy ? await switchAll([energy], true, who.name) : null;
          s.energy = problem
            ? { state: 'needs_look', since: iso(), by: who.name, problem }
            : { state: 'taken', since: iso(), by: who.name, problem: null };
        }
        return ok(['migration', 'rules']);
      }
      case 'hand_back': {
        const what = input.what;
        if (what.stage === 'room') {
          const group = plan().find((g) => g.group === what.group);
          if (!group) return refuse({ code: 'not_found', what: 'room_group' });
          const mark = s.groups[group.group];
          if (!mark || mark.state === 'ready') return asIs();
          const problem = mark.state === 'taken' ? await switchAll(group.rules, false, who.name) : null;
          s.groups[group.group] = problem
            ? { state: 'needs_look', since: iso(), by: who.name, problem }
            : { state: 'ready', since: iso(), by: who.name, problem: null };
          return ok(['migration', 'rules']);
        }
        if (what.stage === 'energy') {
          if (s.energy.state === 'ready') return asIs();
          const energy = energyRule();
          if (s.energy.state === 'taken' && energy) await switchAll([energy], false, who.name);
          s.energy = { state: 'ready', since: iso(), by: who.name, problem: null };
          return ok(['migration', 'rules']);
        }
        // Everything: the rooms, then the energy manager, then control goes back to Shadow.
        if (!controlTaken()) return asIs();
        for (const g of plan()) {
          const mark = s.groups[g.group];
          if (mark?.state === 'taken') await switchAll(g.rules, false, who.name);
          if (mark) s.groups[g.group] = { state: 'ready', since: iso(), by: who.name, problem: null };
        }
        const energy = energyRule();
        if (s.energy.state === 'taken' && energy) await switchAll([energy], false, who.name);
        if (s.energy.state !== 'ready')
          s.energy = { state: 'ready', since: iso(), by: who.name, problem: null };
        s.done = null;
        await startShadow(who.name);
        return ok(['migration', 'rules', 'settings']);
      }
    }
  };

  /* 1.x answers with 2.4's words --------------------------------------------------------------------------------- */

  type Pause = { paused: boolean; since: string | null; by: string | null };
  const pauseOut = (p: Pause) => {
    if (!p.paused) return { paused: false, since: p.since, by: p.by };
    if (s.phase === 'shadow' && s.shadow)
      return { paused: true, since: s.shadow.since, by: s.shadow.by, reason: 'shadow' as const };
    return { ...p, reason: 'owner' as const };
  };

  const shadowWeek = (base: {
    needs: { makers: string[] };
    days: { day: string; state: string; toExplain: number }[];
  }) => {
    if (s.phase === 'shadow' && s.shadow) {
      const makers = base.needs.makers;
      const dayStr = (offset: number) => iso(offset * DAY).slice(0, 10);
      const shown = Math.min(s.shadow.goodDays, 30);
      const toExplain = todayToExplain();
      const days = [
        ...Array.from({ length: shown }, (_, n) => {
          const i = shown - n;
          return {
            day: dayStr(-i),
            state: 'clean' as const,
            coverage: [99.8, 99.6, 99.9][i % 3] as number,
            longestGap: [70, 95, 40][i % 3] as number,
            toExplain: 0,
            makers,
            matched: 100,
            readings: READINGS_DAY,
          };
        }),
        {
          day: dayStr(0),
          state: 'today' as const,
          coverage: 60.4,
          longestGap: 35,
          toExplain,
          makers,
          matched: scoreOf(toExplain),
          readings: READINGS_TODAY,
        },
      ];
      const good = s.shadow.goodDays;
      return {
        ...base,
        verdict: good >= MIGRATION_GOOD_DAYS ? 'passed' : 'running',
        passed:
          good >= MIGRATION_GOOD_DAYS
            ? { from: dayStr(-good), to: dayStr(-good + MIGRATION_GOOD_DAYS - 1) }
            : null,
        cleanInARow: good,
        days,
      };
    }
    return {
      ...base,
      days: base.days.map((d) =>
        d.state === 'clean'
          ? { ...d, matched: 100, readings: READINGS_DAY }
          : d.state === 'not_clean'
            ? { ...d, matched: scoreOf(Math.max(1, d.toExplain)), readings: READINGS_DAY }
            : d.state === 'today'
              ? { ...d, matched: scoreOf(d.toExplain), readings: READINGS_TODAY }
              : d.state === 'short'
                ? { ...d, matched: 100, readings: 17_100 }
                : d,
      ),
    };
  };

  const decorated = async (
    call: string,
    input: Record<string, unknown>,
    who: FakeMigrationWho,
  ): Promise<FakeMigrationAnswer> => {
    switch (call) {
      case 'overview': {
        const res = await call1(call, input);
        if (!res.ok) return res;
        const out = res.output as { pause?: Pause };
        return {
          ok: true,
          output: { ...out, ...(out.pause && { pause: pauseOut(out.pause) }), migration: card(who.role) },
        };
      }
      case 'pause': {
        const res = await call1(call, input);
        return res.ok ? { ok: true, output: pauseOut(res.output as Pause) } : res;
      }
      case 'pause.set': {
        // Turning control on while Home listens is Take over's first step: it ends Shadow.
        if (input.paused === false && s.phase === 'shadow') {
          await takeControl(who);
          settleDone();
          touched(['migration', 'settings']);
          const res = await call1('pause', {});
          return res.ok ? { ok: true, output: pauseOut(res.output as Pause) } : res;
        }
        const res = await call1(call, input);
        return res.ok ? { ok: true, output: pauseOut(res.output as Pause) } : res;
      }
      case 'shadow.week': {
        const res = await call1(call, input);
        return res.ok ? { ok: true, output: shadowWeek(res.output as never) } : res;
      }
      case 'import.preview': {
        // The session has checked the zip. In a combined read the same live home supplies the inventory.
        const from = input.from as { kind?: string; combineLive?: boolean } | undefined;
        const live = from?.kind === 'zip' && from.combineLive;
        const res = await call1(call, live ? { from: { kind: 'home_assistant' } } : input);
        if (!res.ok) return res;
        const totals = haTotals();
        const energy = energyRule();
        return {
          ok: true,
          output: {
            ...(res.output as object),
            ...rules.importOperations('preview'),
            automations: {
              inHomeAssistant: { automations: totals.automations, scenes: totals.scenes },
              ownVersions: takeOverRows().length + (energy ? 1 : 0),
              sceneButtons: totals.sceneButtons,
              stay: {
                automations: totals.stayAutomations,
                scenes: STAY.filter((x) => x.entity.startsWith('scene.')).length,
              },
            },
          },
        };
      }
      case 'import.commit': {
        const res = await call1(call, input);
        if (!res.ok) return res;
        if (!s.broughtIn) {
          const at = iso();
          ledger.bringIn(at);
          entities.bringIn();
          s.broughtIn = at;
          begin(who);
          allRulesOff(who.name);
          touched(['migration', 'rules']);
        }
        return { ok: true, output: { ...(res.output as object), ...rules.importOperations('commit') } };
      }
      case 'control': {
        const res = await call1(call, input);
        if (res.ok || res.error.code !== 'paused' || s.phase !== 'shadow' || !s.shadow) return res;
        const at = iso();
        s.shadow.refused.count += 1;
        s.shadow.refused.latest = [
          {
            at,
            by: (who.screen ? { who: 'screen', name: who.name } : { who: 'person', name: who.name }) as SetBy,
            device: String(input.device),
          },
          ...s.shadow.refused.latest,
        ].slice(0, 10);
        touched();
        return refuse({ code: 'paused', since: s.shadow.since, by: s.shadow.by });
      }
      default:
        return refuse({ code: 'unknown_call', call });
    }
  };

  const own = async (
    call: string,
    input: Record<string, unknown>,
    who: FakeMigrationWho,
  ): Promise<FakeMigrationAnswer> => {
    const lang = who.lang ?? 'en';
    switch (call) {
      case 'homeAssistant':
        return {
          ok: true,
          output: {
            connection: s.connection
              ? { url: s.connection.url, state: 'ok', checked: s.connection.checked }
              : null,
          },
        };
      case 'homeAssistant.set': {
        const conn = input.connection as { url: string } | null;
        s.connection = conn ? { url: conn.url, checked: iso() } : null;
        touched(['settings']);
        return own('homeAssistant', {}, who);
      }
      case 'migration':
        return { ok: true, output: migration() };
      case 'migration.entities': {
        const parsed = MigrationEntitiesInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: [] });
        const need = migrationEntitiesNeed(parsed.data);
        if (!who.person || who.screen || who.role === 'member' || (need === 'owner' && who.role !== 'owner'))
          return refuse({ code: 'not_allowed', need });
        const output = MigrationEntitiesOutput.parse(
          entities.answer(parsed.data, who.route ?? 'whombat', who.person),
        );
        if (output.status === 'saved' && !output.again) {
          revision++;
          (options.emitLedger ?? options.emit)({ kind: 'changed', what: ['migration'] });
        }
        return { ok: true, output };
      }
      case 'migration.ledger': {
        const parsed = MigrationLedgerInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: [] });
        const need = migrationLedgerNeed(parsed.data);
        if (who.screen || who.role === 'member' || (need === 'owner' && who.role !== 'owner'))
          return refuse({ code: 'not_allowed', need });
        const output = MigrationLedgerOutput.parse(
          ledger.answer(parsed.data, who.route ?? 'whombat', who.name),
        );
        if (output.status === 'saved' && !output.again) {
          revision++;
          (options.emitLedger ?? options.emit)({ kind: 'changed', what: ['migration'] });
        }
        return { ok: true, output };
      }
      case 'migration.clearImport':
        return clearImport(input);
      case 'migration.set': {
        const parsed = MigrationSetInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: ['do'] });
        return set(parsed.data, who);
      }
      case 'import.review': {
        const parsed = ImportReviewInput.parse(input);
        const all = s.broughtIn ? REVIEW.map((r) => reviewItem(r, lang)) : [];
        const startAt = parsed.after ? Number(parsed.after.replace(/^i/, '')) + 1 : 0;
        const fits = (item: ImportReviewItem) =>
          (!parsed.kind || item.kind === parsed.kind) && (!parsed.open || item.checked === null);
        const page: ImportReviewItem[] = [];
        let last = -1;
        for (let i = Number.isFinite(startAt) ? startAt : 0; i < all.length; i++) {
          const item = all[i] as ImportReviewItem;
          if (!fits(item)) continue;
          if (page.length === parsed.limit) break;
          page.push(item);
          last = i;
        }
        const more = last >= 0 && all.slice(last + 1).some(fits);
        return {
          ok: true,
          output: {
            items: page,
            next: more ? `i${last}` : null,
            counts: {
              guesses: all.filter((i) => i.kind === 'guess').length,
              merges: all.filter((i) => i.kind === 'merge').length,
              notes: all.filter((i) => i.kind === 'note').length,
              open: all.filter((i) => i.checked === null).length,
            },
          },
        };
      }
      case 'import.review.check': {
        const parsed = ImportReviewCheckInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: ['answer'] });
        const seed = s.broughtIn ? REVIEW.find((r) => r.item === parsed.data.item) : undefined;
        if (!seed) return refuse({ code: 'not_found', what: 'review_item' });
        if (parsed.data.answer === 'keep_apart' && seed.why !== 'rooms_made_one')
          return refuse({ code: 'invalid_input', paths: ['answer'] });
        s.checked[seed.item] = { by: who.name, at: iso(), answer: parsed.data.answer };
        touched(['migration']);
        return { ok: true, output: reviewItem(seed, lang) };
      }
      case 'devices.place': {
        const parsed = DevicePlaceInput.safeParse(input);
        if (!parsed.success) return refuse({ code: 'invalid_input', paths: ['device'] });
        const { device, room, item } = parsed.data;
        if (!homeState.devices.some((d) => d.id === device))
          return refuse({ code: 'not_found', what: 'device' });
        if (room !== null && !homeState.rooms.some((r) => r.id === room))
          return refuse({ code: 'not_found', what: 'room' });
        const seed = item ? (s.broughtIn ? REVIEW.find((r) => r.item === item) : undefined) : null;
        if (seed === undefined) return refuse({ code: 'not_found', what: 'review_item' });
        if (seed && (seed.target.kind !== 'device' || seed.target.device !== device))
          return refuse({ code: 'invalid_input', paths: ['item'] });
        placeDevice(device, room);
        s.placed[device] = room;
        if (seed) s.checked[seed.item] = { by: who.name, at: iso(), answer: 'changed' };
        touched(['devices', 'rooms', 'migration']);
        return { ok: true, output: { device, room, item: seed ? reviewItem(seed, lang) : null } };
      }
      default:
        return decorated(call, input, who);
    }
  };

  /* Scenarios and restoring ---------------------------------------------------------------------------------------- */

  const OWN = new Set([
    'homeAssistant',
    'homeAssistant.set',
    'migration',
    'migration.set',
    'migration.clearImport',
    'migration.entities',
    'migration.ledger',
    'import.review',
    'import.review.check',
    'devices.place',
    'overview',
    'pause',
    'pause.set',
    'shadow.week',
    'import.preview',
    'import.commit',
    'control',
  ]);

  /** Today's date at a local time, `daysAgo` days back. */
  const at = (daysAgo: number, hours: number, minutes: number) => {
    const d = new Date(now().getTime() - daysAgo * DAY);
    d.setHours(hours, minutes, 0, 0);
    return d.toISOString();
  };

  /** The made-up home as a scenario has it: rules, pause, placed devices, an explained difference. */
  const applyHome = () => {
    for (const [device, room] of Object.entries(s.placed)) placeDevice(device, room);
    for (const e of s.explained) explain(e);
    if (!s.broughtIn) return;
    allRulesOff(options.owner);
    for (const g of plan())
      if (s.groups[g.group]?.state === 'taken')
        for (const r of g.rules) void switchRule(r.rule, true, options.owner);
    const energy = energyRule();
    if (s.energy.state === 'taken' && energy) void switchRule(energy.rule, true, options.owner);
    if (s.phase === 'shadow') void call1('pause.set', { paused: true });
  };

  /** A difference of today someone said Home is right about, as `compare.homeIsRight` keeps it. */
  const explain = (e: Kept['explained'][number]) => {
    const diff = homeState.differences.find((d) => d.homeWasRight === null && d.id === e.difference);
    const day = homeState.week.findIndex((d) => d.state === 'today');
    const today = homeState.week[day];
    if (!diff || !today) return;
    diff.homeWasRight = { by: e.by, at: e.at };
    homeState.week[day] = {
      ...today,
      homeWasRight: today.homeWasRight + 1,
      toExplain: Math.max(0, today.toExplain - 1),
    };
  };

  const scenario = (name: FakeMigrationScenario) => {
    s = emptySnapshot(null);
    if (name === 'not_started') return;
    const shadowDays = name === 'shadow' ? 6 : 7;
    const shadowSince = at(shadowDays, 10, 31);
    const started =
      name === 'bring_in' || name === 'rooms' || name === 'choose'
        ? iso(-20 * MIN)
        : new Date(Date.parse(shadowSince) - 19 * MIN).toISOString();
    const plus = (minutes: number) => new Date(Date.parse(started) + minutes * MIN).toISOString();
    s.started = { by: admin, at: started };
    s.connection = { url: FAKE_HOME_ASSISTANT.url, checked: plus(1) };
    s.homeAssistant = { url: FAKE_HOME_ASSISTANT.url, ha: FAKE_HOME_ASSISTANT.ha, through, since: plus(1) };
    if (name === 'bring_in') {
      s.phase = 'setting_up';
      s.step = 'bring_in';
      return;
    }
    s.broughtIn = plus(2);
    s.checked[MERGE_ITEM] = { by: admin, at: plus(8), answer: 'right' };
    if (name === 'rooms' || name === 'choose') {
      s.phase = 'setting_up';
      s.step = name;
      return;
    }
    if (name === 'shadow' || name === 'ready') {
      s.phase = 'shadow';
      s.shadow = {
        ...freshShadow(admin, shadowSince),
        goodDays: shadowDays,
        ready: name === 'ready' ? at(0, 0, 5) : null,
        refused: {
          count: 3,
          latest: [
            { at: at(1, 8, 3), by: { who: 'person', name: 'Teo Lindqvist' }, device: 'kitchen-ceiling' },
            { at: at(2, 19, 40), by: { who: 'screen', name: 'Kitchen screen' }, device: 'kitchen-island' },
            { at: at(4, 7, 15), by: { who: 'person', name: 'Teo Lindqvist' }, device: 'living-reading-lamp' },
          ],
        },
      };
      // One of today's two differences explained, so one is left.
      s.explained = [{ difference: 'menerga-filter-today', by: admin, at: iso(-40 * MIN) }];
      return;
    }
    // Taken over: control two days ago by the owner, then rooms.
    s.phase = 'control';
    s.control = { by: options.owner, at: at(2, 9, 12) };
    const groups = plan().map((g) => g.group);
    const taken = (since: string) => ({ state: 'taken' as const, since, by: options.owner, problem: null });
    if (name === 'done') {
      for (const g of groups) s.groups[g] = taken(at(1, 10, 0));
      s.energy = taken(at(1, 17, 45));
      s.done = s.energy.since;
      return;
    }
    const firstThree = groups.filter((g) => g !== 'garage').slice(0, 3);
    for (const g of firstThree) s.groups[g] = taken(at(1, 10, 0));
    const look = groups.find((g) => g === 'garage') ?? groups.find((g) => !firstThree.includes(g));
    const lookRule = look ? groupRules(look)[0] : undefined;
    if (look)
      s.groups[look] = {
        state: 'needs_look',
        since: at(1, 10, 5),
        by: options.owner,
        problem: counterpartProblem(lookRule, { code: 'home_assistant', problem: 'unreachable' }),
      };
  };

  if (options.snapshot) s = FakeMigrationSnapshot.parse(structuredClone(options.snapshot));
  else if (options.scenario && options.scenario !== 'not_started') scenario(options.scenario);
  else if (options.scenario === 'not_started') s = emptySnapshot(null);
  applyHome();
  const entities = createDemoEntities(() => now().getTime(), !!s.broughtIn);
  const ledger = createDemoLedger(iso, s.broughtIn, options.owner);
  if (s.broughtIn) rules.importOperations('commit');

  return {
    answer(call, input, who) {
      if (!OWN.has(call)) return undefined;
      return own(call, input, who);
    },
    live(message) {
      if (message.kind !== 'control') return message;
      const m = message as Extract<HomeLiveMessage, { kind: 'control' }>;
      return { ...m, ...pauseOut(m) } as HomeLiveMessage;
    },
    migration,
    card,
    found() {
      const totals = haTotals();
      return {
        devices: homeState.devices.length,
        rooms: homeState.rooms.length,
        automations: totals.automations,
        scenes: totals.scenes,
      };
    },
    goodDays(n) {
      if (s.phase !== 'shadow' || !s.shadow || n <= 0) return;
      s.shadow.goodDays += n;
      s.shadow.since = new Date(Date.parse(s.shadow.since) - n * DAY).toISOString();
      if (s.shadow.goodDays >= MIGRATION_GOOD_DAYS) s.shadow.ready ??= iso();
      touched();
    },
    snapshot: () => structuredClone(s),
  };
}

/** What a made-up Whombat answers to `ha.candidates`: the made-up Home Assistant, and optionally one it can't use. */
export function fakeHaCandidates(
  found: ReturnType<FakeMigration['found']>,
  now: Date,
  options: { notAdmin?: boolean } = {},
): { candidates: HaCandidate[] } {
  const checked = now.toISOString();
  return {
    candidates: [
      {
        connection: FAKE_HOME_ASSISTANT.connection,
        name: FAKE_HOME_ASSISTANT.name,
        url: FAKE_HOME_ASSISTANT.url,
        ha: FAKE_HOME_ASSISTANT.ha,
        version: FAKE_HOME_ASSISTANT.version,
        test: { state: 'works', checked, found: { ...found, knx: true } },
        files: { state: 'ready', server: 'home-assistant', checked },
      },
      ...(options.notAdmin
        ? [
            {
              connection: FAKE_HOME_ASSISTANT_NOT_ADMIN.connection,
              name: FAKE_HOME_ASSISTANT_NOT_ADMIN.name,
              url: FAKE_HOME_ASSISTANT_NOT_ADMIN.url,
              ha: null,
              version: null,
              test: { state: 'cant_use' as const, checked, problem: 'not_admin' as const },
              files: null,
            },
          ]
        : []),
    ],
  };
}

/** The empty zip a made-up Whombat hands over as Home Assistant's folder; the made-up Home box doesn't open it. */
const FAKE_HA_FOLDER_ZIP = 'UEsFBgAAAAAAAAAAAAAAAAAAAAAAAA==';

/**
 * What a made-up Whombat hands over as the folder of one of its Home Assistants (`homeBox.haFiles`): a zip for the one
 * it reads over SSH, and no SSH server for the others.
 */
export async function fakeHaFolderZip(connection: string): Promise<Uint8Array> {
  if (connection !== FAKE_HOME_ASSISTANT.connection) throw new HomeHaFolderError('no_server');
  return decodeBase64(FAKE_HA_FOLDER_ZIP);
}

let tokens = 0;

/**
 * What a made-up Whombat answers to `ha.handOver` for one of its connections: a new made-up token for the Home box,
 * named after the home; the Home Assistant it can't use refuses, and a connection it doesn't have isn't connected.
 */
export function fakeHaHandOver(connection: string, homeName: string): HaHandOver | HomeError {
  if (connection === FAKE_HOME_ASSISTANT_NOT_ADMIN.connection)
    return { code: 'home_assistant', problem: 'not_admin' };
  if (connection !== FAKE_HOME_ASSISTANT.connection)
    return { code: 'home_assistant', problem: 'not_connected' };
  tokens += 1;
  return {
    connection: { url: FAKE_HOME_ASSISTANT.url, token: `fake-home-token-${String(tokens).padStart(8, '0')}` },
    tokenName: `${HA_TOKEN_NAME_PREFIX}${homeName}`,
    ha: FAKE_HOME_ASSISTANT.ha,
  };
}
