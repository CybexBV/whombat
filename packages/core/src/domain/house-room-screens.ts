/**
 * Room screens: a wall tablet the owner put in a room, what the owner put on it besides the room (doors, whole-house
 * scenes, a calendar, a camera), and the state the screen draws.
 */
import { z } from 'zod';
import {
  BurrowId,
  ConnectionId,
  HouseActionId,
  HouseDeviceId,
  HouseId,
  HouseRoomId,
  HouseRoomScreenId,
  HouseSceneId,
} from '../ids.js';
import { Timestamp } from './common.js';
import { ConnectorProvider } from './connectors.js';
import { DeskScreenSize } from './desk-screens.js';
import { displayLine } from './display-text.js';
import {
  HouseActionErrorCode,
  HouseActionOutcome,
  HouseDoorSummary,
  HouseLiveVersion,
  HouseRoomSummary,
  HouseServerStartId,
  HouseSourceNotAnswering,
  HouseSummaryLine,
  ProjectedHouseDevice,
} from './house.js';

export const HOUSE_ROOM_SCREENS_MAX = 16;
/** Doors, gates and locks the owner may put on one room screen. */
export const HOUSE_ROOM_SCREEN_DOORS_MAX = 12;
/** Whole-house scenes the owner may put on one room screen. */
export const HOUSE_ROOM_SCREEN_SCENES_MAX = 8;
/** Calendar events a room screen shows at most: the next ones today and tomorrow. */
export const HOUSE_ROOM_SCREEN_EVENTS_MAX = 6;

/** What a room screen may do to a door the owner put on it: never arm or disarm an alarm, never with a code. */
export const HOUSE_ROOM_SCREEN_DOOR_COMMANDS = ['lock', 'unlock', 'open', 'close', 'stop'] as const;
export const HouseRoomScreenDoorCommand = z.enum(HOUSE_ROOM_SCREEN_DOOR_COMMANDS);
export type HouseRoomScreenDoorCommand = z.infer<typeof HouseRoomScreenDoorCommand>;

/** Door commands the screen asks about on screen first, and sends only with `confirmed: true`. */
export const HOUSE_ROOM_SCREEN_CONFIRMED_COMMANDS: ReadonlySet<HouseRoomScreenDoorCommand> = new Set([
  'unlock',
  'open',
]);

/** The one calendar of the owner's the owner put on a room screen. */
export const HouseRoomScreenCalendarPick = z.object({
  connectionId: ConnectionId,
  calendarId: z.string().min(1).max(1024),
  name: z.string().max(200),
});
export type HouseRoomScreenCalendarPick = z.infer<typeof HouseRoomScreenCalendarPick>;

/** What the owner put on a room screen beyond its room, as stored with the screen. */
export const HouseRoomScreenPicks = z.object({
  doors: z.array(HouseDeviceId).max(HOUSE_ROOM_SCREEN_DOORS_MAX),
  scenes: z.array(HouseSceneId).max(HOUSE_ROOM_SCREEN_SCENES_MAX),
  calendar: HouseRoomScreenCalendarPick.nullable(),
});
export type HouseRoomScreenPicks = z.infer<typeof HouseRoomScreenPicks>;
export const HOUSE_ROOM_SCREEN_NO_PICKS: HouseRoomScreenPicks = { doors: [], scenes: [], calendar: null };

const RoomScreenImageRef = z
  .string()
  .min(16)
  .max(600)
  .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

/** Owner-facing summary of an enrolled room screen. */
export const HouseRoomScreen = z.object({
  id: HouseRoomScreenId,
  houseId: HouseId,
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
  name: displayLine(40),
  device: displayLine(80).nullable(),
  cameraDeviceId: HouseDeviceId.nullable(),
  cameraName: z.string().max(120).nullable(),
  /** The doors, gates and locks the owner put on it, from any room (an older box: none). */
  doorDeviceIds: z
    .array(HouseDeviceId)
    .max(HOUSE_ROOM_SCREEN_DOORS_MAX)
    .default(() => []),
  /** The whole-house scenes the owner put on it (an older box: none). */
  sceneIds: z
    .array(HouseSceneId)
    .max(HOUSE_ROOM_SCREEN_SCENES_MAX)
    .default(() => []),
  /** The owner's calendar it shows, or none. */
  calendar: HouseRoomScreenCalendarPick.nullable().default(null),
  size: DeskScreenSize.nullable(),
  online: z.boolean(),
  lastSeenAt: Timestamp.nullable(),
  createdAt: Timestamp,
});
export type HouseRoomScreen = z.infer<typeof HouseRoomScreen>;

/** A door, gate or lock the owner may put on a room screen: one a member allowed doors could see. */
export const HouseRoomScreenDoorOption = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
});
export type HouseRoomScreenDoorOption = z.infer<typeof HouseRoomScreenDoorOption>;

/** A stored scene the owner may put on a room screen: every step a light or an everyday blind. */
export const HouseRoomScreenSceneOption = z.object({
  sceneId: HouseSceneId,
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
});
export type HouseRoomScreenSceneOption = z.infer<typeof HouseRoomScreenSceneOption>;

/** One of the owner's accounts with a calendar, and its calendars, for the room screen's calendar pick. */
export const HouseRoomScreenCalendarAccount = z.object({
  connectionId: ConnectionId,
  provider: ConnectorProvider,
  email: z.string().max(320),
  calendars: z
    .array(z.object({ id: z.string().min(1).max(1024), name: z.string().max(200), primary: z.boolean() }))
    .max(100),
  /** Its calendars couldn't be read just now (signed out, or the provider didn't answer). */
  problem: z.boolean(),
});
export type HouseRoomScreenCalendarAccount = z.infer<typeof HouseRoomScreenCalendarAccount>;

/** Camera option the owner may attach as an optional still on a room screen. */
export const HouseRoomScreenCameraOption = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  roomId: HouseRoomId.nullable(),
  roomName: z.string().max(80).nullable(),
});
export type HouseRoomScreenCameraOption = z.infer<typeof HouseRoomScreenCameraOption>;

/** Optional camera still explicitly assigned to a room screen by the owner. */
export const HouseRoomScreenCamera = z.object({
  deviceId: HouseDeviceId,
  name: z.string().min(1).max(120),
  imageRef: RoomScreenImageRef.nullable(),
  available: z.boolean(),
});
export type HouseRoomScreenCamera = z.infer<typeof HouseRoomScreenCamera>;

/** A safe scene shown on a room screen: every action in the scene is allowed on that room screen. */
export const HouseRoomScreenScene = z.object({
  id: HouseSceneId,
  name: z.string().min(1).max(120),
  roomId: HouseRoomId,
  actionCount: z.number().int().min(1),
});
export type HouseRoomScreenScene = z.infer<typeof HouseRoomScreenScene>;

/** A whole-house scene the owner put on a room screen. */
export const HouseRoomScreenPickedScene = z.object({
  id: HouseSceneId,
  name: z.string().min(1).max(120),
  roomName: z.string().max(80).nullable(),
  actionCount: z.number().int().min(1),
});
export type HouseRoomScreenPickedScene = z.infer<typeof HouseRoomScreenPickedScene>;

/** One event on a room screen's calendar: its time and title only. */
export const HouseRoomScreenCalendarEvent = z.object({
  /** ISO date-time with offset, or a date for an all-day event. */
  start: z.string().min(10).max(40),
  end: z.string().min(10).max(40),
  allDay: z.boolean(),
  title: z.string().max(200),
});
export type HouseRoomScreenCalendarEvent = z.infer<typeof HouseRoomScreenCalendarEvent>;

/** The owner's picked calendar on a room screen: the next events today and tomorrow, or why there are none. */
export const HouseRoomScreenCalendar = z.object({
  name: z.string().max(200),
  events: z.array(HouseRoomScreenCalendarEvent).max(HOUSE_ROOM_SCREEN_EVENTS_MAX),
  /** `unavailable`: the calendar couldn't be read now (signed out, or no answer); the events are empty. */
  problem: z.enum(['unavailable']).nullable(),
});
export type HouseRoomScreenCalendar = z.infer<typeof HouseRoomScreenCalendar>;

/** Room-scoped read-only state returned to a room screen (`screen.house.state`). */
export const HouseRoomScreenState = z.object({
  screen: z.object({
    id: HouseRoomScreenId,
    name: displayLine(40),
    roomId: HouseRoomId.nullable(),
    roomName: z.string().max(80).nullable(),
  }),
  burrowId: BurrowId,
  houseId: HouseId,
  houseName: z.string().min(1).max(80),
  serverStartId: HouseServerStartId,
  revision: z.number().int().min(1),
  liveVersion: HouseLiveVersion,
  now: Timestamp,
  timeZone: z.string().min(1).max(64),
  room: HouseRoomSummary.nullable(),
  devices: z.array(ProjectedHouseDevice),
  scenes: z.array(HouseRoomScreenScene),
  weather: HouseSummaryLine.shape.outsideWeather,
  camera: HouseRoomScreenCamera.nullable(),
  sourcesNotAnswering: z.array(HouseSourceNotAnswering),
  /** The doors, gates and locks the owner put on it, from any room, as they are now (an older box: none). */
  doors: z
    .array(HouseDoorSummary)
    .max(HOUSE_ROOM_SCREEN_DOORS_MAX * 2)
    .default(() => []),
  /** The whole-house scenes the owner put on it that it can run now. */
  pickedScenes: z
    .array(HouseRoomScreenPickedScene)
    .max(HOUSE_ROOM_SCREEN_SCENES_MAX)
    .default(() => []),
  /** The owner's calendar it shows, or none. */
  calendar: HouseRoomScreenCalendar.nullable().default(null),
});
export type HouseRoomScreenState = z.infer<typeof HouseRoomScreenState>;

/** Outcome of `screen.house.act` for either a single room capability or a safe room scene. */
export const HouseRoomScreenActResult = z.object({
  outcome: HouseActionOutcome,
  actionIds: z.array(HouseActionId).min(1),
  errorCode: HouseActionErrorCode.nullable().optional(),
  detail: z.string().max(300).nullable().optional(),
});
export type HouseRoomScreenActResult = z.infer<typeof HouseRoomScreenActResult>;
