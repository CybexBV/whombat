/**
 * Home's widgets on Whombat's Screens. Home is one row in Add a widget; what a widget shows is a view, and most views
 * show the whole home, a floor, a room or one device. A widget names all of it in one ref, `homebox:<view>` or
 * `homebox:<view>:<id>`, which fits the desk widget grammar once `homebox` is one of its ref kinds. Floors and rooms
 * share one set of ids on a Home box (it never gives a floor and a room the same id), so a ref needs no word for which
 * it names. A Home widget names no person, so it shows the same on a locked screen as on an unlocked one.
 */
import { z } from 'zod';
import { WidgetAccess } from './access-words.js';
import {
  CompareState,
  Count,
  DeviceId,
  type DeviceKind,
  FloorId,
  KilowattHours,
  Name,
  Percent,
  ROOM_SCENES_MAX,
  RoomId,
  SceneButton,
  StateWord,
  Timestamp,
  Watts,
} from './common.js';
import { NumberRange, ValueWord } from './control.js';
import { Value } from './model.js';

/** The ref kind Home's widgets use in the desk widget grammar. */
export const HOME_WIDGET_REF_KIND = 'homebox';

/** The views of this major. From 1.2 they carry their controls, for screens that control what they show. */
export const HOME_WIDGET_VIEWS = [
  'room',
  'lights',
  'blinds',
  'climate',
  'energy',
  'charger',
  'ventilation',
  'door',
] as const;
export const HomeWidgetViewName = z.enum(HOME_WIDGET_VIEWS);
export type HomeWidgetViewName = z.infer<typeof HomeWidgetViewName>;

/**
 * What a view's ref names after the view: a room (always), a floor or a room or nothing for the whole home (`place`),
 * nothing, or one device (a door's or gate's contact).
 */
export const HOME_WIDGET_SCOPE: Record<HomeWidgetViewName, 'room' | 'place' | 'none' | 'device'> = {
  room: 'room',
  lights: 'place',
  blinds: 'place',
  climate: 'room',
  energy: 'none',
  charger: 'none',
  ventilation: 'none',
  door: 'device',
};

const ID = '[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?';
export const HOME_WIDGET_REF_RE = new RegExp(`^homebox:(${HOME_WIDGET_VIEWS.join('|')})(?::(${ID}))?$`);

export interface HomeWidgetTarget {
  view: HomeWidgetViewName;
  /** The room, floor or device it names; null for the whole home or a view that names nothing. */
  id: string | null;
}

/** A Home widget's ref read back, or null when it isn't one, or names something where its view takes nothing. */
export function parseHomeWidgetRef(ref: string): HomeWidgetTarget | null {
  const m = HOME_WIDGET_REF_RE.exec(ref);
  if (!m) return null;
  const view = m[1] as HomeWidgetViewName;
  const id = m[2] ?? null;
  const scope = HOME_WIDGET_SCOPE[view];
  if ((scope === 'room' || scope === 'device') && id === null) return null;
  if (scope === 'none' && id !== null) return null;
  return { view, id };
}

export function homeWidgetRef(target: HomeWidgetTarget): string {
  const ref = target.id === null ? `homebox:${target.view}` : `homebox:${target.view}:${target.id}`;
  if (parseHomeWidgetRef(ref) === null) throw new Error(`not a Home widget: ${ref}`);
  return ref;
}

export const HomeWidgetRef = z
  .string()
  .max(120)
  .refine((ref) => parseHomeWidgetRef(ref) !== null, 'not a Home widget ref');

/* What a widget shows ------------------------------------------------------------------------------------------- */

/** What a Lights or Blinds widget covers. */
export const WidgetPlace = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('home') }),
  z.object({ kind: z.literal('floor'), id: FloorId, name: Name }),
  z.object({ kind: z.literal('room'), id: RoomId, name: Name }),
]);
export type WidgetPlace = z.infer<typeof WidgetPlace>;

/**
 * From 1.2: the words of the values a row's controls set on its device (`control`'s `control`); null where this one
 * can't be set. Left out for an asker below 1.2.
 */
const LightControls = z.object({ on: ValueWord.nullable(), level: ValueWord.nullable() });
const BlindControls = z.object({ closed: ValueWord.nullable() });

/** A light by name: on or off, and its brightness where it dims. */
export const WidgetLight = z.object({
  row: z.literal('light'),
  device: DeviceId,
  name: Name,
  on: z.boolean(),
  level: Percent.nullable(),
  controls: LightControls.optional(),
});

/** A room's lights in one row: how many are on. */
const WidgetLightsRoom = z.object({ row: z.literal('room'), room: RoomId, name: Name, on: Count, of: Count });

/** A blind by name: how far it is closed (0 open, 100 closed). */
const WidgetBlind = z.object({
  row: z.literal('blind'),
  device: DeviceId,
  name: Name,
  closed: Percent.nullable(),
  controls: BlindControls.optional(),
});

/** From 1.2: a room's heating set point, with plus and minus: its thermostat, the value's word and its range. */
export const WidgetSetpoint = z.object({ device: DeviceId, control: ValueWord, range: NumberRange });

/** From 1.2, on every view: control is paused, so the screen greys its controls. Left out below 1.2. */
const paused = z.boolean().optional();

/** A room's blinds in one row: how far they are closed on average. */
const WidgetBlindsRoom = z.object({
  row: z.literal('room'),
  room: RoomId,
  name: Name,
  closed: Percent,
  blinds: Count,
});

/** What a Home widget shows now. The screen draws it; touching it opens Home there, full screen. */
export const HomeWidgetView = z.discriminatedUnion('view', [
  /** A room: its temperature and humidity, its heating, whether someone is there, and its lights by name. */
  z.object({
    view: z.literal('room'),
    at: Timestamp,
    paused,
    room: RoomId,
    roomName: Name,
    temperature: z.number().nullable(),
    humidity: Percent.nullable(),
    setTo: z.number().nullable(),
    heating: Percent.nullable(),
    someoneHere: z.boolean(),
    lights: z.object({ on: Count, of: Count, rows: z.array(WidgetLight).max(12) }),
    setpoint: WidgetSetpoint.nullable().optional(),
    /** From Home API 2.1: the room's scenes, as buttons the screen may press (`screenMayApplyScene`). */
    scenes: z.array(SceneButton).max(ROOM_SCENES_MAX).optional(),
  }),
  /** Lights: in a room by name, on a floor or in the whole home a row per room. */
  z.object({
    view: z.literal('lights'),
    at: Timestamp,
    paused,
    place: WidgetPlace,
    on: Count,
    of: Count,
    rows: z.array(z.discriminatedUnion('row', [WidgetLight, WidgetLightsRoom])).max(24),
  }),
  /** Blinds: in a room by name, on a floor or in the whole home a row per room. */
  z.object({
    view: z.literal('blinds'),
    at: Timestamp,
    paused,
    place: WidgetPlace,
    rows: z.array(z.discriminatedUnion('row', [WidgetBlind, WidgetBlindsRoom])).max(24),
  }),
  z.object({
    view: z.literal('climate'),
    at: Timestamp,
    paused,
    room: RoomId,
    roomName: Name,
    temperature: z.number().nullable(),
    setTo: z.number().nullable(),
    heating: Percent.nullable(),
    humidity: Percent.nullable(),
    setpoint: WidgetSetpoint.nullable().optional(),
  }),
  z.object({
    view: z.literal('energy'),
    at: Timestamp,
    paused,
    sun: Watts,
    battery: z.object({ percent: Percent, watts: Watts }).nullable(),
    grid: Watts,
    using: Watts,
  }),
  z.object({
    view: z.literal('charger'),
    at: Timestamp,
    paused,
    state: StateWord,
    watts: Watts,
    lastCharge: z.object({ kWh: KilowattHours, ended: Timestamp }).nullable(),
  }),
  /** The ventilation: its state, the room air, what needs a look (a filter, an alarm) and what differs now. */
  z.object({
    view: z.literal('ventilation'),
    at: Timestamp,
    paused,
    state: StateWord,
    temperature: z.number().nullable(),
    attention: z.array(Value).max(4),
    differs: z.array(Name).max(16),
  }),
  /**
   * A door or gate: open or closed, and since when. From 1.2 `controls.open` names the value that opens it, where it can
   * be opened; a locked screen must be unlocked first.
   */
  z.object({
    view: z.literal('door'),
    at: Timestamp,
    paused,
    device: DeviceId,
    name: Name,
    roomName: Name.nullable(),
    open: z.boolean().nullable(),
    since: Timestamp.nullable(),
    compare: CompareState,
    controls: z.object({ open: ValueWord.nullable() }).optional(),
    /** From Home API 2.55: for a gate, garage door or lock, what it is and what this screen may ask (`control` below). */
    access: WidgetAccess.optional(),
  }),
]);
export type HomeWidgetView = z.infer<typeof HomeWidgetView>;

/* What a screen may control (from 1.2) --------------------------------------------------------------------------- */

/** The device kinds each view lets a screen control, in the place it shows. */
export const SCREEN_CONTROLS: Record<HomeWidgetViewName, readonly DeviceKind[]> = {
  room: ['light', 'blind', 'climate', 'valve'],
  lights: ['light'],
  blinds: ['blind'],
  climate: ['climate', 'valve'],
  energy: ['energy'],
  charger: ['charger'],
  ventilation: ['ventilation'],
  door: ['contact', 'gate', 'garage', 'lock'],
};

/** A device as the screen rule sees it: its kind, and the room and floor it is in (none for what hangs in no room). */
export interface ControlTarget {
  device: string;
  kind: DeviceKind;
  room: string | null;
  floor: string | null;
}

/**
 * Whether a widget's ref takes in a device, by what its view names (`HOME_WIDGET_SCOPE`): a Room or Climate widget its
 * room only, a Lights or Blinds widget its room, its floor or the whole home, a view of the whole home everything, a Door
 * widget its own door.
 */
function widgetTakesIn(
  scope: (typeof HOME_WIDGET_SCOPE)[HomeWidgetViewName],
  id: string | null,
  target: ControlTarget,
): boolean {
  switch (scope) {
    case 'room':
      return id !== null && id === target.room;
    case 'place':
      return (
        id === null ||
        (id === target.room && target.room !== null) ||
        (id === target.floor && target.floor !== null)
      );
    case 'none':
      return id === null;
    case 'device':
      return id !== null && id === target.device;
  }
}

/**
 * Whether a screen showing these Home widgets may control a device: `yes`; `unlock_first` for a door or gate on a locked
 * screen; `no` when none of its widgets shows that kind in the device's room, its floor or the whole home. A screen
 * controls what it shows, in any room it shows, not only its own.
 */
export function screenMayControl(
  shows: readonly string[],
  target: ControlTarget,
  locked: boolean,
): 'yes' | 'unlock_first' | 'no' {
  let answer: 'unlock_first' | 'no' = 'no';
  for (const ref of shows) {
    const shown = parseHomeWidgetRef(ref);
    if (!shown || !SCREEN_CONTROLS[shown.view].includes(target.kind)) continue;
    const { view, id } = shown;
    if (!widgetTakesIn(HOME_WIDGET_SCOPE[view], id, target)) continue;
    if (view !== 'door' || !locked) return 'yes';
    answer = 'unlock_first';
  }
  return answer;
}

/**
 * From Home API 2.1: whether a screen may apply a scene. A scene belongs to a room (or to the whole home), and a screen
 * applies a room's scenes when it shows that room's Room widget, where they are its buttons; a whole home's scenes
 * aren't a screen's.
 */
export function screenMayApplyScene(shows: readonly string[], sceneRoom: string | null): boolean {
  if (sceneRoom === null) return false;
  return shows.some((ref) => {
    const shown = parseHomeWidgetRef(ref);
    return shown?.view === 'room' && shown.id === sceneRoom;
  });
}
