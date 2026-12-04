/**
 * Room screens in the fixture worlds (`@whombat/client/house-room-screens/fake`): the owner's `house.roomScreens.*`
 * on the made-up house (a Keuken screen with the driveway still, as the House reference shows it, and the doors,
 * whole-house scenes and calendars an owner may put on one), and a room screen's own `screen.house.*` on the made-up
 * kitchen. In-memory and made-up only.
 */
import type {
  HouseRoomScreen,
  HouseRoomScreenCalendarAccount,
  HouseRoomScreenCameraOption,
  HouseRoomScreenDoorOption,
  HouseRoomScreenSceneOption,
  HouseRoomScreenState,
  ProjectedHouseCapability,
} from '@whombat/core';
import { dayKey } from '@whombat/core/text';
import { FIXTURE_ROOM_SCREEN_STATE } from '@whombat/screen';

type Answer = { status: number; body: unknown };

const ok = (body: unknown): Answer => ({ status: 200, body });
const refuse = (
  status: number,
  code: string,
  message: string,
  details: Record<string, unknown> = {},
): Answer => ({
  status,
  body: {
    error: { code: status === 404 ? 'not_found' : 'bad_request', message, details: { code, ...details } },
  },
});

/** Letters the fake turns away, to see the letters' problem: any other six letters add the screen. */
export const FAKE_ROOM_SCREEN_WRONG_LETTERS = 'WRNGXX';

export interface HouseRoomScreensFakeOptions {
  /** A seeded house has the Keuken screen; otherwise none yet. */
  seeded: boolean;
  houseId: string;
  /** The house's rooms as they are now (a room screen follows a room's name, and loses a deleted room). */
  rooms: () => readonly { id: string; name: string }[];
  cameras: readonly HouseRoomScreenCameraOption[];
  /** The doors, gates and locks the owner may put on a screen. */
  doors?: readonly HouseRoomScreenDoorOption[];
  /** The whole-house scenes the owner may put on a screen. */
  scenes?: readonly HouseRoomScreenSceneOption[];
  /** The owner's accounts with a calendar. */
  calendars?: readonly HouseRoomScreenCalendarAccount[];
  now?: () => string;
}

/** A made-up account with a calendar, as an owner's Google account lists them. */
export const FAKE_ROOM_SCREEN_CALENDARS: HouseRoomScreenCalendarAccount[] = [
  {
    connectionId: 'con_fixture_google',
    provider: 'google',
    email: 'sam@example.com',
    calendars: [
      { id: 'primary', name: 'sam@example.com', primary: true },
      { id: 'family', name: 'Family', primary: false },
    ],
    problem: false,
  },
];

/** The owner's room screens on the made-up house. */
export function createHouseRoomScreensFake(options: HouseRoomScreensFakeOptions) {
  const now = options.now ?? (() => new Date().toISOString());
  const keuken = options.rooms().find((r) => r.name === 'Keuken');
  const driveway = options.cameras[0] ?? null;
  let seq = 1;
  // Five wrong letters in a row lock adding for a while, as the box does.
  let wrongTries = 0;
  const screens: HouseRoomScreen[] =
    options.seeded && keuken
      ? [
          {
            id: 'hrs_fixture_keuken',
            houseId: options.houseId,
            roomId: keuken.id,
            roomName: keuken.name,
            name: 'Keuken',
            device: 'iPad · Safari',
            cameraDeviceId: driveway?.deviceId ?? null,
            cameraName: driveway?.name ?? null,
            doorDeviceIds: [],
            sceneIds: [],
            calendar: null,
            size: { width: 1180, height: 820 },
            online: true,
            lastSeenAt: now(),
            createdAt: now(),
          },
        ]
      : [];

  /** A screen with its room's and camera's names as they are now. */
  const current = (s: HouseRoomScreen): HouseRoomScreen => {
    const room = s.roomId ? options.rooms().find((r) => r.id === s.roomId) : undefined;
    const camera = s.cameraDeviceId
      ? options.cameras.find((c) => c.deviceId === s.cameraDeviceId)
      : undefined;
    return {
      ...s,
      roomId: room?.id ?? null,
      roomName: room?.name ?? null,
      cameraDeviceId: camera?.deviceId ?? null,
      cameraName: camera?.name ?? null,
    };
  };

  const roomOk = (roomId: unknown) =>
    typeof roomId === 'string' && options.rooms().some((r) => r.id === roomId);
  const cameraOk = (id: unknown) =>
    id === undefined ||
    id === null ||
    (typeof id === 'string' && options.cameras.some((c) => c.deviceId === id));
  const idsOk = (ids: unknown, known: readonly string[]) =>
    ids === undefined ||
    (Array.isArray(ids) && ids.every((id) => typeof id === 'string' && known.includes(id)));
  const doorIds = (options.doors ?? []).map((d) => d.deviceId);
  const sceneIds = (options.scenes ?? []).map((sc) => sc.sceneId);
  /** The calendar as the owner's account names it, or undefined when it isn't one of theirs. */
  const calendarPick = (pick: unknown): HouseRoomScreen['calendar'] | undefined => {
    if (pick === null) return null;
    const p = (pick ?? {}) as { connectionId?: unknown; calendarId?: unknown };
    const account = (options.calendars ?? []).find((a) => a.connectionId === p.connectionId);
    const cal = account?.calendars.find((c) => c.id === p.calendarId);
    return account && cal
      ? { connectionId: account.connectionId, calendarId: cal.id, name: cal.name }
      : undefined;
  };

  function call(op: string, input: unknown): Answer | null {
    const body = (input ?? {}) as Record<string, unknown>;
    switch (op) {
      case 'house.roomScreens.list':
        return ok({
          screens: screens.map(current),
          canAdd: screens.length < 16,
          cameras: options.cameras,
          doors: options.doors ?? [],
          scenes: options.scenes ?? [],
        });
      case 'house.roomScreens.calendars':
        return ok({ accounts: options.calendars ?? [] });
      case 'house.roomScreens.add': {
        if (wrongTries >= 5) {
          return refuse(429, 'wrong_code', 'Too many wrong letters. Try again in 10 min.', { triesLeft: 0 });
        }
        if (body.code === FAKE_ROOM_SCREEN_WRONG_LETTERS) {
          wrongTries += 1;
          return refuse(400, 'wrong_code', 'Those letters are wrong.', { triesLeft: 5 - wrongTries });
        }
        wrongTries = 0;
        if (!roomOk(body.roomId)) return refuse(400, 'invalid_target', 'Pick a room.');
        if (!cameraOk(body.cameraDeviceId)) return refuse(400, 'camera_invalid', 'Pick another camera.');
        if (screens.length >= 16) return refuse(409, 'room_screens_full', 'Room screens are full.');
        const screen: HouseRoomScreen = current({
          id: `hrs_fixture_${++seq}`,
          houseId: options.houseId,
          roomId: body.roomId as string,
          roomName: null,
          name: String(body.name ?? ''),
          device: 'Android tablet · Chrome',
          cameraDeviceId: (body.cameraDeviceId as string | null | undefined) ?? null,
          cameraName: null,
          doorDeviceIds: [],
          sceneIds: [],
          calendar: null,
          size: null,
          online: true,
          lastSeenAt: now(),
          createdAt: now(),
        });
        screens.push(screen);
        return ok(screen);
      }
      case 'house.roomScreens.update': {
        const at = screens.findIndex((s) => s.id === body.screenId);
        const found = screens[at];
        if (!found) return refuse(404, 'not_found', 'That screen is gone.');
        if (body.roomId !== undefined && !roomOk(body.roomId))
          return refuse(400, 'invalid_target', 'Pick a room.');
        if (!cameraOk(body.cameraDeviceId)) return refuse(400, 'camera_invalid', 'Pick another camera.');
        if (!idsOk(body.doorDeviceIds, doorIds)) return refuse(400, 'door_invalid', 'Pick another door.');
        if (!idsOk(body.sceneIds, sceneIds)) return refuse(400, 'scene_invalid', 'Pick another scene.');
        const calendar = body.calendar === undefined ? found.calendar : calendarPick(body.calendar);
        if (calendar === undefined) return refuse(400, 'calendar_invalid', 'Pick another calendar.');
        const next: HouseRoomScreen = {
          ...found,
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
          ...(typeof body.roomId === 'string' ? { roomId: body.roomId } : {}),
          ...(body.cameraDeviceId !== undefined
            ? { cameraDeviceId: body.cameraDeviceId as string | null }
            : {}),
          ...(Array.isArray(body.doorDeviceIds) ? { doorDeviceIds: body.doorDeviceIds as string[] } : {}),
          ...(Array.isArray(body.sceneIds) ? { sceneIds: body.sceneIds as string[] } : {}),
          calendar,
        };
        screens[at] = next;
        return ok(current(next));
      }
      case 'house.roomScreens.remove': {
        const at = screens.findIndex((s) => s.id === body.screenId);
        if (at < 0) return refuse(404, 'not_found', 'That screen is gone.');
        screens.splice(at, 1);
        return ok({ ok: true });
      }
      default:
        return null;
    }
  }

  return { call };
}

/** A made-up driveway still (a small PNG), for the camera on a room screen. */
export const FAKE_ROOM_SCREEN_STILL = {
  type: 'image/png' as const,
  data: 'iVBORw0KGgoAAAANSUhEUgAAAGAAAAA2CAIAAAC3LQuFAAABw0lEQVR42u3Q6UobcRjF4XM5dYvZV412sUWRVpsYk0xmMsmYxSyIooilKC4VW7EVreJC6636QciHQF7GzMx/kpkXngs454eP+SNGwCfpmBEwL58wAhaUH4yARfWUEfC5fMYI+KL9ZAQsV34xAlK1c0ZAun7BCMg0fjMCsq0/jIBc+5IRIG1cMQLkzWtGgLL1lxGgbt8wAko7t4wAbfeOEVDZu2cEVL89MALq3x8ZAY39f4yA5sF/RkD78IkRkJiZs51Wa/di+zbEkx9sVK629LBxIQa/jr2NEJt+L16p0uyP+KmITr0TTF1rGCF4LYarjvhGiCTeilHU1s0lZjbC8VkBlHLdCgKWY0jTCMuEUGzGOnKpJoZ1FxCMJi1SUKsiWfQCDkhjaSYEItPmkooVe5l7B/7wlFnyytrgMOsUHFnHxEbwhRLG5WRtMBm/Bm8wbkS2UB58Rg7C8XUMNsJkINaHVak0jPp4Co8/+lqZvDq8XnsWrqrTRyNM+CI6reSKTqLzNca9YT3SWcV59ByHO9Poz4SxyRAhtSq7AVEAo55gL18zBffoFQGchs6EkYlAl+UVyc26auDNuL9jKZ1nLzpNngEVaxVjNXc/8QAAAABJRU5ErkJggg==',
};

const DAY_MS = 86_400_000;

/**
 * The made-up calendar moved to the days around `now`, keeping each event's time of day, so the screen shows it under
 * Today and Tomorrow whatever day the fixture runs on. Days are counted in the house's time zone, as the screen counts
 * them: by the UTC date, the hour after midnight there would put tomorrow's events under Today.
 */
function calendarAround(
  calendar: HouseRoomScreenState['calendar'],
  madeAt: string,
  now: Date,
  timeZone: string,
): HouseRoomScreenState['calendar'] {
  if (!calendar) return null;
  const houseDay = (at: Date | string) => Date.parse(`${dayKey(at, timeZone)}T00:00:00.000Z`);
  const shift = Math.round((houseDay(now) - houseDay(madeAt)) / DAY_MS) * DAY_MS;
  const move = (at: string) =>
    at.length === 10
      ? new Date(Date.parse(`${at}T00:00:00.000Z`) + shift).toISOString().slice(0, 10)
      : new Date(Date.parse(at) + shift).toISOString();
  return {
    ...calendar,
    events: calendar.events.map((e) => ({ ...e, start: move(e.start), end: move(e.end) })),
  };
}

/**
 * A room screen's own side on the made-up kitchen: `screen.house.state`, `screen.house.act` (lights and blinds
 * change, a scene runs), `screen.house.door` (a gate opens, a lock unlocks, asked first as the box asks) and
 * `screen.house.image`. `unassigned` plays a screen whose room was deleted.
 */
export function createRoomScreenDeviceFake(
  options: { unassigned?: boolean; state?: HouseRoomScreenState } = {},
) {
  let state: HouseRoomScreenState = structuredClone(options.state ?? FIXTURE_ROOM_SCREEN_STATE);
  if (options.unassigned) {
    state = {
      ...state,
      screen: { ...state.screen, roomId: null, roomName: null },
      room: null,
      devices: [],
      scenes: [],
      camera: null,
    };
  }
  let actions = 0;

  const doorCommand = (body: Record<string, unknown>): Answer => {
    const door = state.doors.find(
      (d) => d.deviceId === body.deviceId && d.capabilityId === body.capabilityId,
    );
    const command = String(body.command ?? '');
    if (!door?.actions.some((a) => a.kind === command)) {
      return refuse(403, 'not_allowed', 'That door isn’t on this screen.');
    }
    if ((command === 'open' || command === 'unlock') && body.confirmed !== true) {
      return refuse(400, 'confirm_first', 'Ask on the screen first.');
    }
    actions += 1;
    const open = command === 'open' ? true : command === 'close' ? false : door.open;
    const locked = command === 'lock' ? true : command === 'unlock' ? false : door.locked;
    const doorActions =
      door.doorKind === 'lock'
        ? [
            locked
              ? { kind: 'unlock' as const, asksFirst: true }
              : { kind: 'lock' as const, asksFirst: false },
          ]
        : door.actions;
    state = {
      ...state,
      liveVersion: state.liveVersion + 1,
      doors: state.doors.map((d) => (d === door ? { ...d, open, locked, actions: doorActions } : d)),
    };
    return ok({ outcome: 'done', actionIds: [`hac_fixture_screen_${actions}`] });
  };

  const changeCap = (capId: string, change: (cap: ProjectedHouseCapability) => ProjectedHouseCapability) => {
    state = {
      ...state,
      liveVersion: state.liveVersion + 1,
      devices: state.devices.map((d) => ({
        ...d,
        capabilities: d.capabilities.map((c) => (c.id === capId ? change(c) : c)),
      })),
    };
  };

  function call(op: string, input: unknown): Answer | null {
    const body = (input ?? {}) as Record<string, unknown>;
    if (op === 'screen.house.state') {
      const now = new Date();
      return ok({
        ...state,
        now: now.toISOString(),
        calendar: calendarAround(state.calendar, state.now, now, state.timeZone),
      });
    }
    if (op === 'screen.house.image') return ok(FAKE_ROOM_SCREEN_STILL);
    if (op === 'screen.house.door') return doorCommand(body);
    if (op !== 'screen.house.act') return null;
    if (!state.room) return refuse(409, 'room_not_assigned', 'This room screen has no room.');
    actions += 1;
    const done = ok({ outcome: 'done', actionIds: [`hac_fixture_screen_${actions}`] });
    if (body.kind === 'scene') return done;
    const action = (body.action ?? {}) as { kind?: string; command?: string };
    const capId = String(body.capabilityId ?? '');
    if (action.kind === 'toggle' || action.kind === 'turn_on' || action.kind === 'turn_off') {
      changeCap(capId, (c) => {
        const on = action.kind === 'toggle' ? !(c.state.on === true) : action.kind === 'turn_on';
        return { ...c, state: { ...c.state, on, lastChanged: new Date().toISOString() } };
      });
    } else if (action.kind === 'set_cover') {
      const coverState =
        action.command === 'close' ? 'closed' : action.command === 'stop' ? 'stopped' : 'open';
      changeCap(capId, (c) => ({
        ...c,
        state: {
          ...c.state,
          coverState,
          position: coverState === 'closed' ? 0 : coverState === 'open' ? 100 : (c.state.position ?? null),
        },
      }));
    }
    return done;
  }

  return { call };
}
