/**
 * Room screens in the fixture worlds (`@whombat/client/house-room-screens/fake`): the owner's `house.roomScreens.*`
 * on the made-up house (a Keuken screen with the driveway still, as the House reference shows it), and a room
 * screen's own `screen.house.*` on the made-up kitchen. In-memory and made-up only.
 */
import type {
  HouseRoomScreen,
  HouseRoomScreenCameraOption,
  HouseRoomScreenState,
  ProjectedHouseCapability,
} from '@whombat/core';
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
  now?: () => string;
}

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

  function call(op: string, input: unknown): Answer | null {
    const body = (input ?? {}) as Record<string, unknown>;
    switch (op) {
      case 'house.roomScreens.list':
        return ok({
          screens: screens.map(current),
          canAdd: screens.length < 16,
          cameras: options.cameras,
        });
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
        const next: HouseRoomScreen = {
          ...found,
          ...(typeof body.name === 'string' ? { name: body.name } : {}),
          ...(typeof body.roomId === 'string' ? { roomId: body.roomId } : {}),
          ...(body.cameraDeviceId !== undefined
            ? { cameraDeviceId: body.cameraDeviceId as string | null }
            : {}),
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

/**
 * A room screen's own side on the made-up kitchen: `screen.house.state`, `screen.house.act` (lights and blinds
 * change, a scene runs) and `screen.house.image`. `unassigned` plays a screen whose room was deleted.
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
    if (op === 'screen.house.state') return ok({ ...state, now: new Date().toISOString() });
    if (op === 'screen.house.image') return ok(FAKE_ROOM_SCREEN_STILL);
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
