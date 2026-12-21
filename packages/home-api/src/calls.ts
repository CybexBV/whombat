/**
 * Every call of the Home API: its input, its output, who answers it, whether only owners may make it and what it
 * changes. The apps make each one through Whombat's one session request for Home (`HOME_IN_WHOMBAT.op`). Whombat's box
 * answers the four about pairing itself and passes the rest over the link to the Home box, saying who asks.
 *
 * A call changes nothing, the Home box's own records (Compare's answers, what was brought in, what it reads, whether
 * control is paused), the Home box's backups Whombat keeps, the pairing, or, from 1.2, a device (`control`). No call
 * changes Home Assistant. Whombat answers pairing, unpairing and the backups it keeps; it also passes `unpair` on to the
 * Home box.
 */
import { z } from 'zod';
import {
  Bytes,
  Count,
  Day,
  DeviceId,
  DeviceKind,
  DifferenceId,
  HomeBackupName,
  KilowattHours,
  Label,
  Maker,
  Name,
  Percent,
  PreviewId,
  Reading,
  ROOM_SCENES_MAX,
  RoomId,
  SceneButton,
  Seconds,
  StateWord,
  Timestamp,
  Unit,
  ValueId,
  Version,
  Watts,
} from './common.js';
import { ControlInput, ControlOutput, HomeMode, PauseSetInput, PauseState } from './control.js';
import {
  Comparison,
  DeviceHealth,
  DeviceRow,
  Floor,
  KnxGroupAddress,
  RoomCard,
  RoomGroup,
  SameWhen,
  Source,
  Value,
  ValueGroup,
  WifiReport,
} from './model.js';
import { BoxHandle, Fingerprint, PairLetters, PeerIdString } from './pairing.js';
import {
  HomeBackups,
  HomeSources,
  ImportPreviewInput,
  MapInput,
  Mapping,
  MappingInput,
  RecoveryState,
  RestoreInput,
  ShadowCheck,
  ShadowWeek,
  SourceSettings,
} from './setup.js';
import { HomeApiVersion } from './version.js';
import { HomeWidgetRef, HomeWidgetView } from './widgets.js';

const Nothing = z.object({});

/* Pairing, answered by Whombat ---------------------------------------------------------------------------------- */

export const PairedBox = z.object({
  paired: z.literal(true),
  homeBox: z.object({
    key: PeerIdString,
    fingerprint: Fingerprint,
    /** Null until Whombat has reached it once after pairing. */
    version: Version.nullable(),
    api: HomeApiVersion.nullable(),
  }),
  pairedAt: Timestamp,
  /** The owner who paired it, by the name they have on this Whombat. */
  pairedBy: Name,
  link: z.object({ state: z.enum(['connected', 'unreachable']), since: Timestamp }),
  mode: HomeMode,
});
export type PairedBox = z.infer<typeof PairedBox>;

/** Whether a Home box is paired. The apps show the Home place only when it is. */
export const BoxStatus = z.discriminatedUnion('paired', [z.object({ paired: z.literal(false) }), PairedBox]);
export type BoxStatus = z.infer<typeof BoxStatus>;

export const PairBeginOutput = z.object({
  /** Home boxes showing letters on the home network now; usually one. */
  waiting: z.array(z.object({ box: BoxHandle, address: z.ipv4(), since: Timestamp })).max(8),
});

export const PairProveInput = z.object({ box: BoxHandle, letters: PairLetters });

/* Rooms ---------------------------------------------------------------------------------------------------------- */

export const Overview = z.object({
  mode: HomeMode,
  devices: Count,
  values: Count,
  tiles: z.object({
    lights: z.object({ on: Count, of: Count, rooms: Count }),
    /** Windows, doors and gates open now, and the first of them. */
    open: z.object({
      count: Count,
      first: z.object({ device: DeviceId, name: Name, room: Name.nullable() }).nullable(),
    }),
    using: z.object({ watts: Watts, fromSun: Watts }).nullable(),
    /** Plus while it charges, minus while it gives. */
    battery: z.object({ percent: Percent, watts: Watts }).nullable(),
    outside: z
      .object({ temperature: z.number(), humidity: Percent.nullable(), room: RoomId, roomName: Name })
      .nullable(),
  }),
  floors: z.array(Floor).max(16),
  /** Devices without a room, by maker and kind (the KNX/IP interface, scene buttons, meters). */
  noRoom: z.object({
    devices: Count,
    kinds: z.array(z.object({ maker: Maker, kind: DeviceKind, count: Count })).max(32),
  }),
  /** Compare's count of today's differences still to explain; null once the check has ended. */
  compare: z.object({ toExplain: Count }).nullable(),
  /** From 1.2: whether control is paused, for everyone, so the apps show the controls greyed and say why. */
  pause: PauseState.optional(),
});
export type Overview = z.infer<typeof Overview>;

export const RoomPage = z.object({
  room: RoomCard,
  floorName: Name,
  tiles: z.object({
    temperature: z.object({ now: z.number(), setTo: z.number().nullable() }).nullable(),
    humidity: Percent.nullable(),
    lights: z.object({ on: Count, of: Count, since: Timestamp.nullable() }).nullable(),
    power: z.object({ watts: Watts, from: z.array(Name).max(4) }).nullable(),
  }),
  groups: z.array(z.object({ group: RoomGroup, devices: z.array(DeviceRow).min(1).max(64) })).max(5),
  /** From Home API 2.1: the room's scenes, as buttons. Left out for an older asker. */
  scenes: z.array(SceneButton).max(ROOM_SCENES_MAX).optional(),
});
export type RoomPage = z.infer<typeof RoomPage>;

/* Devices -------------------------------------------------------------------------------------------------------- */

export const Cursor = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const DevicesInput = z.object({
  maker: Maker.optional(),
  /** Only devices with a value that differs from Home Assistant's now. */
  differs: z.boolean().optional(),
  /** Find a device by its name or its room's. */
  find: z.string().trim().min(1).max(80).optional(),
  after: Cursor.optional(),
  limit: z.number().int().min(1).max(200).default(50),
});

export const DevicesList = z.object({
  /**
   * By floor, room and name; devices without a room last. Fewer than `limit` when more would make the answer bigger
   * than `HOME_MESSAGE_MAX_BYTES`; `next` goes on from there.
   */
  rows: z.array(DeviceRow).max(200),
  /** How many match the filters. */
  total: Count,
  /** The filter chips' counts, whatever is chosen now. */
  counts: z.object({
    all: Count,
    differs: Count,
    makers: z.array(z.object({ maker: Maker, count: Count })).max(16),
  }),
  next: Cursor.nullable(),
});
export type DevicesList = z.infer<typeof DevicesList>;

export const DevicePage = z.object({
  /** Optional on 2.47, for owners and admins. Last report and hourly samples retained in memory. */
  wifi: WifiReport.extend({
    at: Timestamp,
    history: z.array(z.strictObject({ at: Timestamp, rssi: z.int().min(-127).max(-1) })).max(24),
  }).optional(),
  /** From 2.47. Home checked the device for assistant automation drafts. Without this, omit it.
   * Even a light or switch can share a gate's address. Valves still only allow closing. */
  assistantRule: z.literal(true).optional(),
  device: DeviceRow,
  values: z.array(Value).min(1).max(64),
  /** How its page groups its values (the ventilation's); empty when it shows them as one list. */
  groups: z.array(z.object({ group: ValueGroup, values: z.array(ValueId).min(1).max(16) })).max(8),
  source: Source,
  comparison: Comparison.nullable(),
  /** The values its page charts for today. */
  chart: z.array(ValueId).max(4),
  /** From Home API 2.8: device reachability and battery health. Absent for askers below 2.8. */
  health: DeviceHealth.optional(),
});
export type DevicePage = z.infer<typeof DevicePage>;

export const HistoryInput = z.object({
  /** Values that read numbers. */
  values: z.array(ValueId).min(1).max(4),
  day: Day,
});

/** Points in a day's series: five-minute steps over 25 hours, the day the clocks go back. */
export const HISTORY_POINTS_MAX = 300;

/** A day of values, one point per `step` from `start`; null where nothing was read. */
export const History = z.object({
  day: Day,
  start: Timestamp,
  step: Seconds,
  series: z
    .array(
      z.object({
        value: ValueId,
        unit: Unit,
        home: z.array(z.number().nullable()).max(HISTORY_POINTS_MAX),
        /** Home Assistant's readings of the same, while Compare runs. */
        homeAssistant: z.array(z.number().nullable()).max(HISTORY_POINTS_MAX).nullable(),
      }),
    )
    .min(1)
    .max(4),
});
export type History = z.infer<typeof History>;

/* Energy --------------------------------------------------------------------------------------------------------- */

export const Energy = z.object({
  now: z.object({
    sun: Watts,
    battery: z.object({ percent: Percent, watts: Watts }).nullable(),
    /** Plus from the grid, minus to it. */
    grid: Watts,
    using: Watts,
  }),
  today: z.object({ sun: KilowattHours, grid: KilowattHours, using: KilowattHours }),
  batteryLowest: z.object({ percent: Percent, at: Timestamp }).nullable(),
  victron: z.object({ device: DeviceId, values: z.array(Value).max(32) }).nullable(),
  charger: z
    .object({
      device: DeviceId,
      state: StateWord,
      watts: Watts,
      lastCharge: z.object({ kWh: KilowattHours, ended: Timestamp }).nullable(),
    })
    .nullable(),
  shellys: z.array(z.object({ device: DeviceId, name: Name, room: Name.nullable(), watts: Watts })).max(64),
  /** How often Home reads each polled source. */
  readEvery: z.array(z.object({ maker: Maker, seconds: Seconds })).max(16),
  /** What the page's charts read, through `history`. */
  chart: z.object({ using: ValueId.nullable(), sun: ValueId.nullable(), battery: ValueId.nullable() }),
});
export type Energy = z.infer<typeof Energy>;

/* Compare -------------------------------------------------------------------------------------------------------- */

export const CompareDay = z.object({
  day: Day,
  /** Clean: every value matched, or each difference was Home being right. */
  state: z.enum(['clean', 'not_clean', 'today', 'later']),
  homeWasRight: Count,
  toExplain: Count,
});
export type CompareDay = z.infer<typeof CompareDay>;

/** One of today's differences between Home and Home Assistant. */
export const Difference = z.object({
  id: DifferenceId,
  device: DeviceId,
  value: ValueId,
  /** What differs (`Gate`, `Exhaust filter`) and where (`Garden`, `Ventilation`). */
  name: Name,
  place: Name.nullable(),
  maker: Maker,
  where: Label,
  home: Reading.nullable(),
  homeAssistant: Reading.nullable(),
  since: Timestamp,
  /** When they matched again; null while it still differs. */
  until: Timestamp.nullable(),
  /** An owner said Home was right. */
  homeWasRight: z.object({ by: Name, at: Timestamp }).nullable(),
});
export type Difference = z.infer<typeof Difference>;

export const COMPARE_DAYS = 7;

/**
 * Compare's page; `after` reads the differences that didn't fit on the one before. `day` (from 1.1) reads an earlier
 * day of the week, its daily report; today when left out.
 */
export const CompareInput = z.object({ after: Cursor.optional(), day: Day.optional() });

export const Compare = z.object({
  check: z.object({
    /** Day 1 to 7 of the week drawn. */
    day: z.number().int().min(1).max(COMPARE_DAYS),
    cleanInARow: Count,
    /** When seven clean days in a row ended the check; null while it runs. */
    ended: Timestamp.nullable(),
  }),
  week: z.array(CompareDay).length(COMPARE_DAYS),
  values: z.object({ total: Count, match: Count, differ: Count }),
  /**
   * Today's differences, newest first: at most 100, and fewer when more would make the answer bigger than
   * `HOME_MESSAGE_MAX_BYTES`. `next` reads the rest.
   */
  differences: z.array(Difference).max(100),
  next: Cursor.nullable(),
  sameWhen: SameWhen,
});
export type Compare = z.infer<typeof Compare>;

/* Bring in from Home Assistant ------------------------------------------------------------------------------------ */

/**
 * From Home API 2.28, what Bring in counts of operations: the calls Home has no exact operation for (`gaps`; the list
 * is `rules.operations`' `gaps` view), the calls it couldn't look at past its bounds (`skipped`), and the scenes it made
 * only in part (`partialScenes`), which no rule may run until a person changes their steps. Counts only.
 */
export const ImportOperationCounts = z.strictObject({ gaps: Count, skipped: Count, partialScenes: Count });
export type ImportOperationCounts = z.infer<typeof ImportOperationCounts>;

export const ImportPreview = z.object({
  preview: PreviewId,
  readAt: Timestamp,
  /** Bring in this preview before then. */
  until: Timestamp,
  floors: Count,
  rooms: Count,
  devices: Count,
  values: Count,
  makers: z
    .array(
      z.object({
        maker: Maker,
        devices: Count,
        values: Count,
        kinds: z.array(z.object({ kind: DeviceKind, count: Count })).max(16),
      }),
    )
    .max(16),
  /** The KNX/IP interface Home will listen through, on a tunnel of its own. */
  knxInterface: z.ipv4().nullable(),
  needsLook: z
    .array(
      z.discriminatedUnion('look', [
        z.object({ look: z.literal('no_room'), devices: Count }),
        z.object({
          look: z.literal('address_twice'),
          addresses: z.array(KnxGroupAddress).min(1).max(16),
          names: z.array(Name).min(1).max(16),
        }),
      ]),
    )
    .max(32),
  /** What Home leaves out for now; Home Assistant keeps it. */
  leftOut: z
    .array(z.object({ what: z.enum(['zigbee', 'cloud', 'automations', 'scenes', 'other']), count: Count }))
    .max(8),
  /** The devices this brings in: all of them the first time, only new ones later. */
  adds: Count,
  /**
   * From Home API 2.4, Home Assistant's automations and scenes: how many it has, how many Home writes its own version of
   * (saved off, each naming the automations it takes over), how many scenes become Home's buttons, and how many stay in
   * Home Assistant because Home doesn't do what they do. Absent for an asker below 2.4.
   */
  automations: z
    .object({
      inHomeAssistant: z.object({ automations: Count, scenes: Count }),
      ownVersions: Count,
      sceneButtons: Count,
      stay: z.object({ automations: Count, scenes: Count }),
    })
    .optional(),
  /**
   * From Home API 2.22, what this preview read: the Home box's own Home Assistant connection (`live`), Home Assistant's
   * folder from the person's Whombat (`files`), or both. With the folder, what it added that the connection doesn't
   * show: entities set up in YAML, and whether it found the dashboards people open first. Absent below 2.22.
   */
  sources: z
    .object({
      live: z.boolean(),
      files: z.boolean(),
      fromFiles: z.object({ yamlEntities: Count, starts: z.boolean() }).nullable(),
    })
    .optional(),
  /** From Home API 2.28, the operations Bring in would leave in Home Assistant and its partial scenes. Absent below 2.28. */
  operations: ImportOperationCounts.optional(),
});
export type ImportPreview = z.infer<typeof ImportPreview>;

/* Settings ------------------------------------------------------------------------------------------------------- */

export const HomeBoxSettings = z.object({
  homeBox: z.object({
    version: Version,
    api: HomeApiVersion,
    startedAt: Timestamp,
    storage: z.object({ used: Bytes, total: Bytes }),
  }),
  reads: z
    .array(
      z.object({
        maker: Maker,
        devices: Count,
        /** How often it reads them; null where it listens (KNX). */
        every: Seconds.nullable(),
      }),
    )
    .max(16),
  updates: z.object({
    channel: z.enum(['stable', 'beta']),
    state: z.enum(['up_to_date', 'available', 'installing', 'went_back']),
    available: Version.nullable(),
    checkedAt: Timestamp.nullable(),
  }),
  backups: z.object({
    last: z.object({ at: Timestamp, bytes: Bytes }).nullable(),
    next: Timestamp,
    /** From 1.1: whether the recovery code still shows on the Home box's screen. */
    recovery: RecoveryState.optional(),
  }),
  /**
   * The Home Assistant Compare reads; null before Bring in. From 1.1 the Home box holds no Home Assistant connection
   * and sends null: Whombat fills this in from its own connection as it passes the answer on.
   */
  homeAssistant: z.object({ url: z.url({ protocol: /^https?$/ }), reachable: z.boolean() }).nullable(),
});
export type HomeBoxSettings = z.infer<typeof HomeBoxSettings>;

/* The table ------------------------------------------------------------------------------------------------------ */

export interface HomeCallSpec {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  /** Whombat's box itself, or the Home box through the link. */
  readonly answeredBy: 'whombat' | 'home_box';
  /** Only owners may make it: Whombat refuses others, and the Home box checks the asker again. */
  readonly owners: boolean;
  /**
   * One of Whombat's screens may ask it: for a widget, or (from 1.2) to control what the screen shows. A screen's other
   * calls are `owners_only`.
   */
  readonly screens: boolean;
  /**
   * Nothing (it may be asked again after a lost answer), the Home box's own records, the Home box's backups Whombat
   * keeps, the pairing, or a device (from 1.2; asked again only with the same request id, which sends nothing twice).
   */
  readonly changes: 'nothing' | 'home_records' | 'home_backups' | 'pairing' | 'devices';
  /** Whombat reads Home Assistant for this call and attaches what it read (Bring in). */
  readonly homeAssistant: boolean;
  /** The minor that brought it. */
  readonly since: number;
}

/** A call anyone on the Whombat may make, answered by the Home box, that changes nothing. */
function read<I extends z.ZodType, O extends z.ZodType>(input: I, output: O) {
  return {
    input,
    output,
    answeredBy: 'home_box' as 'whombat' | 'home_box',
    owners: false,
    screens: false,
    changes: 'nothing' as HomeCallSpec['changes'],
    homeAssistant: false,
    since: 0,
  };
}

export const HOME_CALLS = {
  'box.status': { ...read(Nothing, BoxStatus), answeredBy: 'whombat' },
  'pair.begin': { ...read(Nothing, PairBeginOutput), answeredBy: 'whombat', owners: true },
  'pair.prove': {
    ...read(PairProveInput, PairedBox),
    answeredBy: 'whombat',
    owners: true,
    changes: 'pairing',
  },
  unpair: {
    ...read(Nothing, z.object({ unpaired: z.literal(true) })),
    answeredBy: 'whombat',
    owners: true,
    changes: 'pairing',
  },
  overview: read(Nothing, Overview),
  room: read(z.object({ room: RoomId }), RoomPage),
  devices: read(DevicesInput, DevicesList),
  device: read(z.object({ device: DeviceId }), DevicePage),
  history: read(HistoryInput, History),
  energy: read(Nothing, Energy),
  compare: read(CompareInput, Compare),
  'compare.homeIsRight': {
    ...read(z.object({ difference: DifferenceId }), z.object({ difference: Difference, day: CompareDay })),
    owners: true,
    changes: 'home_records',
  },
  'import.preview': { ...read(ImportPreviewInput, ImportPreview), owners: true, homeAssistant: true },
  'import.commit': {
    ...read(z.object({ preview: PreviewId }), z.object({ added: Count, rooms: Count })),
    owners: true,
    changes: 'home_records',
  },
  settings: { ...read(Nothing, HomeBoxSettings), owners: true },
  widget: { ...read(z.object({ ref: HomeWidgetRef }), HomeWidgetView), screens: true },

  /* From 1.1: setting a Home box up from Whombat, its backups and the shadow week. */
  sources: { ...read(Nothing, HomeSources), owners: true, since: 1 },
  'sources.set': {
    ...read(SourceSettings, HomeSources),
    owners: true,
    changes: 'home_records',
    since: 1,
  },
  'compare.mapping': { ...read(MappingInput, Mapping), owners: true, since: 1 },
  'compare.map': {
    ...read(MapInput, z.object({ mapped: Count, unmapped: Count })),
    owners: true,
    changes: 'home_records',
    since: 1,
  },
  'shadow.check': { ...read(Nothing, ShadowCheck), owners: true, since: 1 },
  'shadow.week': { ...read(Nothing, ShadowWeek), since: 1 },
  'recovery.written': {
    ...read(Nothing, z.object({ recovery: z.literal('written') })),
    owners: true,
    changes: 'home_records',
    since: 1,
  },
  'backup.restore': {
    ...read(RestoreInput, z.object({ restored: z.literal(true), from: Timestamp })),
    owners: true,
    changes: 'home_records',
    since: 1,
  },
  /** The Home box's backups Whombat keeps; answered by Whombat, paired or not. */
  backups: { ...read(Nothing, HomeBackups), answeredBy: 'whombat', owners: true, since: 1 },
  'backups.delete': {
    ...read(z.object({ name: HomeBackupName }), z.object({ deleted: z.literal(true) })),
    answeredBy: 'whombat',
    owners: true,
    changes: 'home_backups',
    since: 1,
  },

  /*
   * From 1.2: control. Everyone on the Whombat may control, and a screen what it shows; only owners see and flip the
   * pause, which everyone sees in the overview and the live message.
   */
  control: { ...read(ControlInput, ControlOutput), screens: true, changes: 'devices', since: 2 },
  pause: { ...read(Nothing, PauseState), owners: true, since: 2 },
  'pause.set': {
    ...read(PauseSetInput, PauseState),
    owners: true,
    changes: 'home_records',
    since: 2,
  },
} as const satisfies Record<string, HomeCallSpec>;

/** Calls Whombat answers that it passes on to the Home box too, so both sides do them. */
export const ALSO_TOLD_TO_HOME_BOX: readonly HomeCallName[] = ['unpair'];

export type HomeCallName = keyof typeof HOME_CALLS;
export const HOME_CALL_NAMES = Object.keys(HOME_CALLS) as HomeCallName[];
export type HomeCallInput<N extends HomeCallName> = z.input<(typeof HOME_CALLS)[N]['input']>;
export type HomeCallOutput<N extends HomeCallName> = z.output<(typeof HOME_CALLS)[N]['output']>;

export function isHomeCallName(name: string): name is HomeCallName {
  return Object.hasOwn(HOME_CALLS, name);
}
