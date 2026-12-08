/**
 * A paired Home box's widgets in the fake world (Whombat home.md): *Home* in Add a widget, each widget's view with
 * device ids and controls as the runtime words them, and stateful `screen.control` handling (using `screenMayControl`
 * so any room on the screen's dashboard can be controlled while doors and gates require unlocking). From Home API 2.1
 * its rooms have scenes: a Room widget drawn as its scene buttons (`part: scenes`) and `screen.scene`, which applies a
 * scene only on a screen that shows its room's Room widget (`screenMayApplyScene`).
 */
import {
  type ControlTarget,
  controlValueFits,
  HOME_WIDGET_VIEWS,
  type HomeWidgetViewName,
  parseHomeWidgetRef,
  screenMayApplyScene,
  screenMayControl,
  type ValueRange,
  wantedReading,
} from '@whombat/home-api';
import {
  type DeskCatalogGroup,
  type DeskCatalogItem,
  type DeskHomeboxRow,
  type DeskHomeboxSetpoint,
  type DeskWidgetView,
  deskHomeboxPart,
  type ScreenControlInput,
  type ScreenControlOutput,
  type ScreenSceneInput,
  type ScreenSceneOutput,
} from './contract';

const AT = '2026-12-12T13:32:00Z';

/** Each view's name and line in Add a widget. */
const VIEWS: Record<HomeWidgetViewName, { name: string; line: string }> = {
  room: { name: 'Room', line: 'Temperature, lights and blinds of one room' },
  lights: { name: 'Lights', line: 'Every light of a floor or a room' },
  blinds: { name: 'Blinds', line: 'Every blind of a floor or a room' },
  climate: { name: 'Climate', line: 'Temperatures and heating, room by room' },
  energy: { name: 'Energy now', line: 'Sun, battery, grid and use' },
  charger: { name: 'Car charger', line: 'Connected, charging, how much' },
  ventilation: { name: 'Ventilation', line: 'How it runs, filters and alarms' },
  door: { name: 'Doors and gates', line: 'What is open or locked' },
};

/** Where each view starts in Add a widget: the kitchen, the whole home, the garden gate (the made-up home's doors). */
const START: Record<HomeWidgetViewName, string> = {
  room: 'homebox:room:kitchen',
  lights: 'homebox:lights',
  blinds: 'homebox:blinds',
  climate: 'homebox:climate:kitchen',
  energy: 'homebox:energy',
  charger: 'homebox:charger',
  ventilation: 'homebox:ventilation',
  door: 'homebox:door:garden-gate',
};

const item = (view: HomeWidgetViewName, ref = START[view]): DeskCatalogItem => ({
  type: 'panel',
  ref,
  opts: {},
  name: VIEWS[view].name,
  line: VIEWS[view].line,
  view: 'homebox',
});

/** Scenes in Add a widget: the kitchen's Room widget drawn as its scene buttons. */
const SCENES_ITEM: DeskCatalogItem = {
  type: 'panel',
  ref: START.room,
  opts: { part: 'scenes' },
  name: 'Scenes',
  line: 'A room’s scenes as buttons',
  view: 'homebox',
};

/**
 * *Home*: one row in Add a widget, each of its views starting where the runtime starts it, and Scenes after Room while
 * the Home box speaks 2.1 (`scenes`).
 */
export function fakeHomeboxGroup(scenes = true): DeskCatalogGroup {
  return {
    key: 'homebox',
    label: 'Home',
    items: HOME_WIDGET_VIEWS.flatMap((view) =>
      view === 'room' && scenes ? [item(view), SCENES_ITEM] : [item(view)],
    ),
  };
}

const light = (
  device: string,
  title: string,
  on: boolean,
  level: number | null,
  dimmable = level !== null,
): DeskHomeboxRow => ({
  title,
  value: !on ? 'Off' : level !== null ? `On · ${Math.round(level)} %` : 'On',
  lit: on,
  device,
  ...(level !== null ? { level } : {}),
  controls: { on: 'on', ...(dimmable ? { level: 'brightness' } : {}) },
});

const blind = (device: string, title: string, closed: number): DeskHomeboxRow => ({
  title,
  value: closed <= 0 ? 'Open' : closed >= 100 ? 'Closed' : `${Math.round(closed)} % closed`,
  device,
  closed,
  controls: { closed: 'closed' },
});

const roomLightSummary = (title: string, on: number, of: number): DeskHomeboxRow => ({
  title,
  value: on === 0 ? 'Off' : of === 1 ? 'On' : `${on} on`,
  lit: on > 0,
});

const SETPOINT_RANGE: ValueRange = { kind: 'number', min: 5, max: 30, step: 0.5, unit: '°C' };
const PERCENT_RANGE: ValueRange = { kind: 'number', min: 0, max: 100, step: 1, unit: '%' };

interface FakeLightDevice {
  device: string;
  room: string;
  floor: string;
  name: string;
  on: boolean;
  level: number | null;
  dimmable: boolean;
}

interface FakeBlindDevice {
  device: string;
  room: string;
  floor: string;
  name: string;
  closed: number;
}

interface FakeThermostatDevice {
  device: string;
  room: string;
  floor: string;
  temperature: number;
  humidity: number;
  setTo: number;
  heating: number;
}

/** One value a scene sets: a light's `on` or `brightness`, a blind's `closed`. */
interface FakeSceneSet {
  device: string;
  control: string;
  value: boolean | number;
}

interface FakeScene {
  scene: string;
  room: string;
  name: string;
  sets: FakeSceneSet[];
}

interface FakeDoorDevice {
  device: string;
  room: string;
  roomName: string;
  floor: string;
  name: string;
  open: boolean;
  since: string;
}

/** Mutable Home box state backing screen views and `screen.control` in fixture/simulator mode. */
export interface FakeHomeboxScreenState {
  paused: boolean;
  pausedBy: string | null;
  pausedSince: string | null;
  lights: FakeLightDevice[];
  blinds: FakeBlindDevice[];
  thermostats: FakeThermostatDevice[];
  doors: FakeDoorDevice[];
  /** The rooms' scenes, in the Home box's order (Home API 2.1). */
  scenes: FakeScene[];
  seen: Map<string, ScreenControlOutput>;
  sceneSeen: Map<string, ScreenSceneOutput>;
}

/** The design's kitchen scenes and two of the living room's, with ids as the Home box makes them. */
function fakeScenes(): FakeScene[] {
  const set = (device: string, control: string, value: boolean | number): FakeSceneSet => ({
    device,
    control,
    value,
  });
  return [
    {
      scene: 'hs_kitchendinneraaa',
      room: 'kitchen',
      name: 'Dinner',
      sets: [
        set('kitchen-ceiling', 'on', false),
        set('kitchen-dining-table', 'on', true),
        set('kitchen-cupboards', 'brightness', 30),
      ],
    },
    {
      scene: 'hs_kitchencookingaa',
      room: 'kitchen',
      name: 'Cooking',
      sets: [
        set('kitchen-ceiling', 'brightness', 100),
        set('kitchen-island', 'on', true),
        set('kitchen-cupboards', 'brightness', 80),
      ],
    },
    {
      scene: 'hs_kitchenbreakfast',
      room: 'kitchen',
      name: 'Breakfast',
      sets: [set('kitchen-ceiling', 'brightness', 60), set('kitchen-blind-garden', 'closed', 0)],
    },
    {
      scene: 'hs_kitcheneverythin',
      room: 'kitchen',
      name: 'Everything off',
      sets: [
        set('kitchen-ceiling', 'on', false),
        set('kitchen-island', 'on', false),
        set('kitchen-cupboards', 'on', false),
        set('kitchen-dining-table', 'on', false),
      ],
    },
    {
      scene: 'hs_livingmovieaaaaa',
      room: 'living-room',
      name: 'Movie',
      sets: [set('living-room-reading', 'on', false), set('living-room-blind-left', 'closed', 100)],
    },
    {
      scene: 'hs_livingreadingaaa',
      room: 'living-room',
      name: 'Reading',
      sets: [set('living-room-reading', 'brightness', 80)],
    },
  ];
}

export function createFakeHomeboxScreenState(): FakeHomeboxScreenState {
  return {
    paused: false,
    pausedBy: null,
    pausedSince: null,
    lights: [
      {
        device: 'kitchen-ceiling',
        room: 'kitchen',
        floor: 'ground-floor',
        name: 'Ceiling',
        on: true,
        level: 80,
        dimmable: true,
      },
      {
        device: 'kitchen-island',
        room: 'kitchen',
        floor: 'ground-floor',
        name: 'Kitchen island',
        on: true,
        level: null,
        dimmable: false,
      },
      {
        device: 'kitchen-cupboards',
        room: 'kitchen',
        floor: 'ground-floor',
        name: 'Under the cupboards',
        on: true,
        level: 60,
        dimmable: true,
      },
      {
        device: 'kitchen-dining-table',
        room: 'kitchen',
        floor: 'ground-floor',
        name: 'Dining table',
        on: false,
        level: null,
        dimmable: false,
      },
      {
        device: 'living-room-ceiling',
        room: 'living-room',
        floor: 'ground-floor',
        name: 'Ceiling',
        on: false,
        level: 0,
        dimmable: true,
      },
      {
        device: 'living-room-floor-lamp',
        room: 'living-room',
        floor: 'ground-floor',
        name: 'Floor lamp',
        on: true,
        level: 40,
        dimmable: true,
      },
      {
        device: 'living-room-reading',
        room: 'living-room',
        floor: 'ground-floor',
        name: 'Reading lamp',
        on: false,
        level: 0,
        dimmable: true,
      },
      {
        device: 'living-room-cabinet',
        room: 'living-room',
        floor: 'ground-floor',
        name: 'Cabinet',
        on: true,
        level: null,
        dimmable: false,
      },
      {
        device: 'hall-ceiling',
        room: 'hall',
        floor: 'ground-floor',
        name: 'Hall',
        on: true,
        level: null,
        dimmable: false,
      },
      {
        device: 'office-desk',
        room: 'office',
        floor: 'first-floor',
        name: 'Desk lamp',
        on: true,
        level: null,
        dimmable: false,
      },
    ],
    blinds: [
      {
        device: 'living-room-blind-left',
        room: 'living-room',
        floor: 'ground-floor',
        name: 'Left blind',
        closed: 30,
      },
      {
        device: 'living-room-blind-right',
        room: 'living-room',
        floor: 'ground-floor',
        name: 'Right blind',
        closed: 30,
      },
      {
        device: 'kitchen-blind-garden',
        room: 'kitchen',
        floor: 'ground-floor',
        name: 'Garden window',
        closed: 0,
      },
      {
        device: 'office-blind-main',
        room: 'office',
        floor: 'first-floor',
        name: 'Office window',
        closed: 60,
      },
    ],
    thermostats: [
      {
        device: 'kitchen-thermostat',
        room: 'kitchen',
        floor: 'ground-floor',
        temperature: 21.8,
        humidity: 49,
        setTo: 21.5,
        heating: 12,
      },
      {
        device: 'living-room-thermostat',
        room: 'living-room',
        floor: 'ground-floor',
        temperature: 20.4,
        humidity: 52,
        setTo: 20.0,
        heating: 0,
      },
    ],
    doors: [
      {
        device: 'garden-gate',
        room: 'garden',
        roomName: 'Garden',
        floor: 'outside',
        name: 'Gate',
        open: false,
        since: '09:14',
      },
      {
        device: 'front-door',
        room: 'hall',
        roomName: 'Hall',
        floor: 'ground-floor',
        name: 'Front door',
        open: false,
        since: '13:05',
      },
    ],
    scenes: fakeScenes(),
    seen: new Map(),
    sceneSeen: new Map(),
  };
}

/**
 * Handles `screen.scene` against the fake Home box: only a scene of a room whose Room widget the screen shows, nothing
 * while paused, each value set as a control sets it; the same request id again answers as before.
 */
export function fakeHomeboxScene(
  state: FakeHomeboxScreenState,
  shows: readonly string[],
  input: ScreenSceneInput,
  nowIso: string,
): ScreenSceneOutput {
  const prev = state.sceneSeen.get(input.request);
  if (prev) return prev.ok ? { ...prev, again: true } : prev;
  const scene = state.scenes.find((sc) => sc.scene === input.scene);
  if (!scene || !screenMayApplyScene(shows, scene.room))
    return { ok: false, error: { code: 'not_found', what: 'scene' } };
  if (state.paused)
    return { ok: false, error: { code: 'paused', since: state.pausedSince ?? nowIso, by: state.pausedBy } };
  let blinds = false;
  const values = scene.sets.map((x) => {
    const light = state.lights.find((l) => l.device === x.device);
    const blind = state.blinds.find((b) => b.device === x.device);
    if (light && x.control === 'on') {
      light.on = x.value as boolean;
      if (light.dimmable) light.level = light.on ? Math.max(10, light.level || 80) : 0;
    } else if (light && x.control === 'brightness') {
      light.level = x.value as number;
      light.on = light.level > 0;
    } else if (blind && x.control === 'closed') {
      blind.closed = x.value as number;
      blinds = true;
    }
    const reading =
      typeof x.value === 'boolean'
        ? { kind: 'on' as const, on: x.value }
        : { kind: 'number' as const, value: x.value, unit: '%' as const };
    return {
      value: `${x.device}.${x.control}`,
      outcome: blind ? ('on_its_way' as const) : ('confirmed' as const),
      reading: blind ? null : reading,
    };
  });
  const out: ScreenSceneOutput = {
    ok: true,
    scene: scene.scene,
    request: input.request,
    outcome: blinds ? 'on_its_way' : 'confirmed',
    values,
    at: nowIso,
    again: false,
  };
  state.sceneSeen.set(input.request, out);
  return out;
}

/** Handles `screen.control` against the mutable fake Home box state, enforcing `screenMayControl` and ranges. */
export function fakeHomeboxControl(
  state: FakeHomeboxScreenState,
  shows: readonly string[],
  locked: boolean,
  input: ScreenControlInput,
  nowIso: string,
): ScreenControlOutput {
  const prev = state.seen.get(input.request);
  if (prev) return prev.ok ? { ...prev, again: true } : prev;
  const valueId = `${input.device}.${input.control}`;
  if (state.paused) {
    return {
      ok: false,
      error: { code: 'paused', since: state.pausedSince ?? nowIso, by: state.pausedBy },
    };
  }
  const lightDev = state.lights.find((l) => l.device === input.device);
  const blindDev = state.blinds.find((b) => b.device === input.device);
  const climateDev = state.thermostats.find((t) => t.device === input.device);
  const doorDev = state.doors.find((d) => d.device === input.device);
  let target: ControlTarget | null = null;
  let range: ValueRange | null = null;
  if (lightDev) {
    target = { device: lightDev.device, kind: 'light', room: lightDev.room, floor: lightDev.floor };
    if (input.control === 'on') range = { kind: 'on' };
    else if (input.control === 'brightness' && lightDev.dimmable) range = PERCENT_RANGE;
  } else if (blindDev) {
    target = { device: blindDev.device, kind: 'blind', room: blindDev.room, floor: blindDev.floor };
    if (input.control === 'closed') range = PERCENT_RANGE;
  } else if (climateDev) {
    target = { device: climateDev.device, kind: 'climate', room: climateDev.room, floor: climateDev.floor };
    if (input.control === 'set-to') range = SETPOINT_RANGE;
  } else if (doorDev) {
    target = { device: doorDev.device, kind: 'contact', room: doorDev.room, floor: doorDev.floor };
    if (input.control === 'open') range = { kind: 'open' };
  }
  if (!target) return { ok: false, error: { code: 'not_found', what: 'device' } };
  const perm = screenMayControl(shows, target, locked);
  if (perm === 'unlock_first') {
    return { ok: false, error: { code: 'not_controllable', value: valueId, why: 'unlock_first' } };
  }
  if (perm === 'no') {
    return { ok: false, error: { code: 'not_controllable', value: valueId, why: 'not_on_this_screen' } };
  }
  if (!range) {
    return { ok: false, error: { code: 'not_controllable', value: valueId, why: 'read_only' } };
  }
  if (!controlValueFits(range, input.value)) {
    return { ok: false, error: { code: 'out_of_range', value: valueId, range } };
  }
  const reading = wantedReading(range, input.value);
  let outcome: 'confirmed' | 'on_its_way' = 'confirmed';
  if (lightDev) {
    if (input.control === 'on') {
      lightDev.on = input.value as boolean;
      if (lightDev.dimmable) lightDev.level = lightDev.on ? Math.max(10, lightDev.level || 80) : 0;
    } else if (input.control === 'brightness') {
      const level = input.value as number;
      lightDev.level = level;
      lightDev.on = level > 0;
    }
  } else if (blindDev) {
    blindDev.closed = input.value as number;
    outcome = 'on_its_way';
  } else if (climateDev) {
    climateDev.setTo = input.value as number;
  } else if (doorDev) {
    doorDev.open = input.value as boolean;
  }
  const out: ScreenControlOutput = {
    ok: true,
    request: input.request,
    value: valueId,
    outcome,
    reading,
    at: nowIso,
    again: false,
  };
  state.seen.set(input.request, out);
  return out;
}

/** The made-up home's rooms by id (their names). */
const ROOMS: Record<string, string> = {
  kitchen: 'Kitchen',
  'living-room': 'Living room',
  hall: 'Hall',
  office: 'Office',
  'utility-room': 'Utility room',
  garden: 'Garden',
  'ground-floor': 'Ground floor',
};

const nameOf = (id: string | null) =>
  id ? (ROOMS[id] ?? id.charAt(0).toUpperCase() + id.slice(1).replaceAll('-', ' ')) : null;

const setpointView = (t: FakeThermostatDevice): DeskHomeboxSetpoint => ({
  device: t.device,
  control: 'set-to',
  value: t.setTo,
  min: 5,
  max: 30,
  step: 0.5,
  unit: '°C',
});

/**
 * A Home widget's view in the fake world (`opts.part: scenes`: a Room widget drawn as its room's scene buttons); one it
 * doesn't know, or none paired, says why.
 */
export function fakeHomeboxView(
  id: string,
  ref: string,
  paired: boolean,
  state: FakeHomeboxScreenState = createFakeHomeboxScreenState(),
  opts?: Readonly<Record<string, string>>,
): DeskWidgetView {
  const target = parseHomeWidgetRef(ref);
  const show = target?.view ?? 'room';
  const base = {
    kind: 'homebox' as const,
    id,
    show,
    at: AT,
    ...(state.paused ? { paused: true } : {}),
  };
  if (!paired || !target)
    return {
      ...base,
      title: VIEWS[show].name,
      tone: 'off',
      problem: { text: paired ? 'This isn’t on the Home box any more.' : 'No Home box is paired.' },
    };
  const place = nameOf(target.id);
  if (target.view === 'room' && deskHomeboxPart(opts) === 'scenes') {
    const room = place ?? 'Room';
    const scenes = state.scenes
      .filter((sc) => sc.room === (target.id ?? 'kitchen'))
      .map((sc) => ({ scene: sc.scene, name: sc.name }));
    return {
      ...base,
      part: 'scenes',
      title: `${room} scenes`,
      side: room,
      scenes,
      ...(scenes.length === 0 ? { empty: 'No scenes here yet.' } : {}),
    };
  }
  switch (target.view) {
    case 'room': {
      const roomId = target.id ?? 'kitchen';
      const thermo = state.thermostats.find((t) => t.room === roomId);
      const roomLights = state.lights.filter((l) => l.room === roomId);
      const rows =
        roomLights.length > 0
          ? roomLights.map((l) => light(l.device, l.name, l.on, l.level, l.dimmable))
          : [light(`${roomId}-ceiling`, 'Ceiling', false, null, false)];
      const t = thermo ?? {
        device: `${roomId}-thermostat`,
        room: roomId,
        floor: 'ground-floor',
        temperature: 20.4,
        humidity: 52,
        setTo: 20.0,
        heating: 0,
      };
      const line =
        t.heating > 0
          ? `Set to ${t.setTo.toFixed(1)} °C · heating ${t.heating} %`
          : `Set to ${t.setTo.toFixed(1)} °C`;
      return {
        ...base,
        title: place ?? 'Room',
        ...(roomId === 'kitchen' ? { side: 'Someone here' } : {}),
        big: { value: t.temperature.toFixed(1), unit: '°C', rest: `${t.humidity} %` },
        line,
        rows,
        setpoint: setpointView(t),
      };
    }
    case 'climate': {
      const roomId = target.id ?? 'kitchen';
      const t = state.thermostats.find((x) => x.room === roomId) ??
        state.thermostats[0] ?? {
          device: 'kitchen-thermostat',
          room: 'kitchen',
          floor: 'ground-floor',
          temperature: 21.8,
          humidity: 49,
          setTo: 21.5,
          heating: 12,
        };
      const line =
        t.heating > 0
          ? `Set to ${t.setTo.toFixed(1)} °C · heating ${t.heating} %`
          : `Set to ${t.setTo.toFixed(1)} °C`;
      return {
        ...base,
        title: place ?? 'Climate',
        side: 'Climate',
        big: { value: t.temperature.toFixed(1), unit: '°C', rest: `${t.humidity} %` },
        line,
        setpoint: setpointView(t),
      };
    }
    case 'lights': {
      if (target.id && state.lights.some((l) => l.room === target.id)) {
        const roomLights = state.lights.filter((l) => l.room === target.id);
        const onCount = roomLights.filter((l) => l.on).length;
        return {
          ...base,
          title: 'Lights',
          side: `${place} · ${onCount} on`,
          rows: roomLights.map((l) => light(l.device, l.name, l.on, l.level, l.dimmable)),
        };
      }
      const inScope = target.id ? state.lights.filter((l) => l.floor === target.id) : state.lights;
      const byRoom = new Map<string, FakeLightDevice[]>();
      for (const l of inScope) {
        const list = byRoom.get(l.room) ?? [];
        list.push(l);
        byRoom.set(l.room, list);
      }
      const rows = [...byRoom.entries()].map(([rid, list]) =>
        roomLightSummary(nameOf(rid) ?? rid, list.filter((l) => l.on).length, list.length),
      );
      const onCount = inScope.filter((l) => l.on).length;
      return {
        ...base,
        title: 'Lights',
        side: place ? `${place} · ${onCount} on` : `${onCount} on`,
        rows,
      };
    }
    case 'blinds': {
      if (target.id && state.blinds.some((b) => b.room === target.id)) {
        const roomBlinds = state.blinds.filter((b) => b.room === target.id);
        return {
          ...base,
          title: 'Blinds',
          ...(place ? { side: place } : {}),
          rows: roomBlinds.map((b) => blind(b.device, b.name, b.closed)),
        };
      }
      const inScope = target.id ? state.blinds.filter((b) => b.floor === target.id) : state.blinds;
      const byRoom = new Map<string, FakeBlindDevice[]>();
      for (const b of inScope) {
        const list = byRoom.get(b.room) ?? [];
        list.push(b);
        byRoom.set(b.room, list);
      }
      const rows: DeskHomeboxRow[] = [...byRoom.entries()].map(([rid, list]) => {
        const avg = Math.round(list.reduce((sum, b) => sum + b.closed, 0) / list.length);
        return {
          title: nameOf(rid) ?? rid,
          value: avg <= 0 ? 'Open' : avg >= 100 ? 'Closed' : `${avg} % closed`,
        };
      });
      return {
        ...base,
        title: 'Blinds',
        ...(place ? { side: place } : {}),
        rows,
      };
    }
    case 'energy':
      return {
        ...base,
        title: 'Energy now',
        figures: [
          { sign: 'sun', label: 'Sun', value: '0.6 kW' },
          { sign: 'battery', label: 'Battery', value: '64 %' },
          { sign: 'grid', label: 'Grid', value: '1.7 kW' },
          { sign: 'using', label: 'Using', value: '1.9 kW' },
        ],
        share: {
          label: 'Now from',
          parts: [
            { sign: 'sun', label: 'Sun 26 %', pct: 26 },
            { sign: 'grid', label: 'Grid 74 %', pct: 74 },
          ],
        },
      };
    case 'charger':
      return {
        ...base,
        title: 'Car charger',
        big: { value: 'Connected' },
        line: 'Not charging · last 18.2 kWh',
      };
    case 'ventilation':
      return {
        ...base,
        title: 'Ventilation',
        big: { value: 'Normal' },
        line: '21.2 °C · exhaust filter: change soon',
      };
    case 'door': {
      const door = state.doors.find((d) => d.device === target.id) ??
        state.doors[0] ?? {
          device: 'garden-gate',
          room: 'garden',
          roomName: 'Garden',
          floor: 'outside',
          name: 'Gate',
          open: false,
          since: '09:14',
        };
      return {
        ...base,
        title: door.name,
        side: door.roomName,
        big: { value: door.open ? 'Open' : 'Closed' },
        line: `Since ${door.since}`,
        door: { device: door.device, open: 'open', isOpen: door.open },
      };
    }
  }
}
