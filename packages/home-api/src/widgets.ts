/**
 * Home's widgets on Whombat's Screens. Home is one row in Add a widget; what a widget shows is a view, and most views
 * show the whole home, a floor, a room or one device. A widget names all of it in one ref, `homebox:<view>` or
 * `homebox:<view>:<id>`, which fits the desk widget grammar once `homebox` is one of its ref kinds. Floors and rooms
 * share one set of ids on a Home box (it never gives a floor and a room the same id), so a ref needs no word for which
 * it names. A Home widget names no person, so it shows the same on a locked screen as on an unlocked one.
 */
import { z } from 'zod';
import {
  CompareState,
  Count,
  DeviceId,
  FloorId,
  KilowattHours,
  Name,
  Percent,
  RoomId,
  StateWord,
  Timestamp,
  Watts,
} from './common.js';
import { Value } from './model.js';

/** The ref kind Home's widgets use in the desk widget grammar. */
export const HOME_WIDGET_REF_KIND = 'homebox';

/** The views of this major. */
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

/** A light by name: on or off, and its brightness where it dims. */
export const WidgetLight = z.object({
  row: z.literal('light'),
  device: DeviceId,
  name: Name,
  on: z.boolean(),
  level: Percent.nullable(),
});

/** A room's lights in one row: how many are on. */
const WidgetLightsRoom = z.object({ row: z.literal('room'), room: RoomId, name: Name, on: Count, of: Count });

/** A blind by name: how far it is closed (0 open, 100 closed). */
const WidgetBlind = z.object({
  row: z.literal('blind'),
  device: DeviceId,
  name: Name,
  closed: Percent.nullable(),
});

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
    room: RoomId,
    roomName: Name,
    temperature: z.number().nullable(),
    humidity: Percent.nullable(),
    setTo: z.number().nullable(),
    heating: Percent.nullable(),
    someoneHere: z.boolean(),
    lights: z.object({ on: Count, of: Count, rows: z.array(WidgetLight).max(12) }),
  }),
  /** Lights: in a room by name, on a floor or in the whole home a row per room. */
  z.object({
    view: z.literal('lights'),
    at: Timestamp,
    place: WidgetPlace,
    on: Count,
    of: Count,
    rows: z.array(z.discriminatedUnion('row', [WidgetLight, WidgetLightsRoom])).max(24),
  }),
  /** Blinds: in a room by name, on a floor or in the whole home a row per room. */
  z.object({
    view: z.literal('blinds'),
    at: Timestamp,
    place: WidgetPlace,
    rows: z.array(z.discriminatedUnion('row', [WidgetBlind, WidgetBlindsRoom])).max(24),
  }),
  z.object({
    view: z.literal('climate'),
    at: Timestamp,
    room: RoomId,
    roomName: Name,
    temperature: z.number().nullable(),
    setTo: z.number().nullable(),
    heating: Percent.nullable(),
    humidity: Percent.nullable(),
  }),
  z.object({
    view: z.literal('energy'),
    at: Timestamp,
    sun: Watts,
    battery: z.object({ percent: Percent, watts: Watts }).nullable(),
    grid: Watts,
    using: Watts,
  }),
  z.object({
    view: z.literal('charger'),
    at: Timestamp,
    state: StateWord,
    watts: Watts,
    lastCharge: z.object({ kWh: KilowattHours, ended: Timestamp }).nullable(),
  }),
  /** The ventilation: its state, the room air, what needs a look (a filter, an alarm) and what differs now. */
  z.object({
    view: z.literal('ventilation'),
    at: Timestamp,
    state: StateWord,
    temperature: z.number().nullable(),
    attention: z.array(Value).max(4),
    differs: z.array(Name).max(16),
  }),
  /**
   * A door or gate, read only: open or closed, and since when. Opening one from a screen comes with the minor that
   * lets Home switch, and then only where an owner chose so for that screen.
   */
  z.object({
    view: z.literal('door'),
    at: Timestamp,
    device: DeviceId,
    name: Name,
    roomName: Name.nullable(),
    open: z.boolean().nullable(),
    since: Timestamp.nullable(),
    compare: CompareState,
  }),
]);
export type HomeWidgetView = z.infer<typeof HomeWidgetView>;
