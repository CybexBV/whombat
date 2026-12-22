/** The built-in dashboard is a view of the overview the app already has. It creates no saved dashboard or start. */
import type { Overview, RoomPage } from '@whombat/home-api';
import { deviceOfValue } from '@whombat/home-api/v2';
import { homeFloorsView } from '../homeBox/views';
import { formatHomePercent, type HomeViewOptions } from '../homeBox/when';
import {
  type DashLightView,
  type DashRoomCardView,
  type DashSectionView,
  type DashTarget,
  dashLightPart,
  dashLightToggle,
  homeDashboardWords,
} from './dashboards';

export type DashRoomGroup = Extract<DashSectionView, { kind: 'rooms' }>;

export function dashHomeGroups(overview: Pick<Overview, 'floors'>, o: HomeViewOptions): DashRoomGroup[] {
  const details = new Map(
    overview.floors.flatMap((f) =>
      f.rooms.map((room) => {
        const fact = room.facts.find((f) => f.fact === 'lights');
        return [
          room.id,
          {
            lightsOn: fact?.of ? fact.on : null,
            lightsOf: fact?.of ?? 0,
            blindPosition: room.facts.find((f) => f.fact === 'blinds')?.closed,
          },
        ] as const;
      }),
    ),
  );
  return homeFloorsView(overview, o).map((floor) => ({
    kind: 'rooms',
    key: floor.id,
    title: floor.name,
    count: floor.count,
    style: 'tiles',
    rooms: floor.rooms.map((r) => ({
      room: r.id,
      name: r.name,
      page: null,
      temperature: r.temperature,
      facts: r.facts,
      lightsOn: null,
      ...details.get(r.id),
      spoken: [r.name, r.temperature, ...r.facts.map((f) => f.text)].filter(Boolean).join(', '),
    })),
  }));
}

export interface DashLightSummary {
  on: number;
  of: number;
  title: string;
  rooms: { room: string; name: string }[];
  suffix: string;
}

/** Never total up a dashboard page. It may show only some rooms or only the first few lights in a room. */
export function dashLightSummary(
  overview: Pick<Overview, 'tiles' | 'floors'>,
  o: HomeViewOptions,
): DashLightSummary | null {
  const { on, of, rooms: count } = overview.tiles.lights;
  if (!of) return null;
  const w = homeDashboardWords(o.locale);
  const lit =
    on > 0
      ? overview.floors.flatMap((f) =>
          f.rooms.filter((r) => r.facts.some((f) => f.fact === 'lights' && f.on > 0)),
        )
      : [];
  // A light without a room still counts. Don't suggest that an incomplete list accounts for the whole home.
  const assigned = lit.reduce((n, r) => n + (r.facts.find((f) => f.fact === 'lights')?.on ?? 0), 0);
  const rooms =
    lit.length === count && assigned === on
      ? lit.slice(0, count > 2 ? 1 : 2).map((r) => ({ room: r.id, name: r.name }))
      : [];
  const more = count - rooms.length;
  return {
    on,
    of,
    title: on ? w.rooms.lightsOn(on, { count: on }) : w.allLights.allOff,
    rooms,
    suffix: !rooms.length
      ? w.overview.total(of, { count: of })
      : more
        ? w.overview.more.replace('{n}', String(more))
        : '',
  };
}

export { type DashRoomIcon, dashRoomIcon } from '../homeBox/roomIcon';

/** The icon names the blinds. Keep the full label in the spoken reading and on the room page. */
export function dashRoomReadings(r: DashRoomCardView, o: HomeViewOptions) {
  const words = homeDashboardWords(o.locale).values;
  const position = r.blindPosition;
  const blind = r.facts.find((f) => f.key === 'blinds');
  const blinds =
    blind && position !== undefined
      ? {
          ...blind,
          text:
            position <= 0
              ? words.open
              : position >= 100
                ? words.closed
                : words.closedPct.replace('{p}', formatHomePercent(position, o.locale)),
        }
      : null;
  const humidity = r.facts.find((f) => f.key === 'humidity') ?? null;
  const other =
    r.facts.find((f) => f.tone === 'warn') ??
    r.facts.find((f) => f.tone === 'em') ??
    r.facts.find((f) => f.key.startsWith('out-')) ??
    (!r.temperature
      ? (r.facts.find((f) => !['lights', 'blinds', 'humidity'].includes(f.key)) ?? null)
      : null);
  return { blinds, humidity, other };
}

/** A room card's bulb as the switch of the room's one lamp. */
export interface DashRoomLampView {
  /** The lamp's own key: a tap on its row and one on its bulb are the same press. */
  key: string;
  on: boolean;
  /** Spoken: the lamp and its room, as the lamp's row on a dashboard says it. */
  label: string;
  /** What a tap sends. */
  set: NonNullable<ReturnType<typeof dashLightToggle>>;
}

/**
 * The switch a room's bulb is: only for a room with one light that can be set from here. Null for any other room, whose
 * bulb opens its lights. It says on or off as the card itself does, so the bulb and the card never disagree, and it goes
 * by the card's own count: a lamp read a moment ago may not be the only one any more.
 */
export function dashRoomLamp(
  room: Pick<DashRoomCardView, 'name' | 'lightsOn' | 'lightsOf' | 'lamp'>,
): DashRoomLampView | null {
  const { lamp } = room;
  if (!lamp || room.lightsOn === null || room.lightsOf !== 1) return null;
  const on = room.lightsOn > 0;
  const set = dashLightToggle(lamp, !on);
  return set ? { key: lamp.key, on, label: `${lamp.name}, ${room.name}`, set } : null;
}

/** A room's own page as its bulb reads it, in the query cache's words. */
export interface DashRoomRead {
  data: RoomPage | undefined;
  isStale: boolean;
  isFetching: boolean;
  isError: boolean;
}

const isCurrent = (read: DashRoomRead) => !read.isStale && !read.isFetching && !read.isError;

/**
 * The lamp a room's bulb names on Home's built-in start. While the room is read again it stays the one it was, so the
 * bulb doesn't change under a finger. A page that is out of date, with nothing reading it, names none.
 */
export function dashRoomReadLamp(read: DashRoomRead, o: HomeViewOptions): DashLightView | null {
  return read.isFetching || isCurrent(read) ? dashRoomPageLamp(read.data, o) : null;
}

/** How long a tap on a bulb waits for its room, ms: after that the person has gone on, and a lamp mustn't come on by itself. */
const LAMP_WAIT_MS = 3_000;

/**
 * Whether a tap on that lamp may go: at once while the room's page is current. While the room is read again the tap
 * waits for the answer, and goes only when the room's one lamp is still this one: it may have moved to another room.
 */
export async function dashRoomLampStill(
  read: DashRoomRead & { refetch: (options: { cancelRefetch: boolean }) => Promise<DashRoomRead> },
  lamp: string,
  o: HomeViewOptions,
  waitMs = LAMP_WAIT_MS,
): Promise<boolean> {
  if (isCurrent(read)) return true;
  let late: ReturnType<typeof setTimeout> | undefined;
  const tooLate = new Promise<null>((resolve) => {
    late = setTimeout(() => resolve(null), waitMs);
  });
  try {
    for (;;) {
      const again = await Promise.race([tooLate, read.refetch({ cancelRefetch: false })]);
      if (!again) return false;
      if (!again.isFetching) return isCurrent(again) && dashRoomPageLamp(again.data, o)?.key === lamp;
      // Something else in the room changed meanwhile, which has it read once more: on to that read, while it is under way.
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  } finally {
    clearTimeout(late);
  }
}

/**
 * The one lamp of a room, from the room's own page: Home's built-in start has no rows of lights, so its bulb is a switch
 * only where the app already read the room. Null for a room with more lights, a lamp whose switch isn't clear, or one
 * that hasn't said whether it is on.
 */
export function dashRoomPageLamp(page: RoomPage | undefined, o: HomeViewOptions): DashLightView | null {
  const rows = page?.groups.find((g) => g.group === 'lights')?.devices ?? [];
  const row = rows[0];
  if (!row || rows.length !== 1 || page?.tiles.lights?.of !== 1) return null;
  const parts = [row.main, ...row.more].flatMap((v) => {
    const control = v?.range ? { range: v.range } : null;
    const part = v && dashLightPart(v.id, { deviceKind: row.kind, control });
    return v && part ? [{ v, part }] : [];
  });
  const switches = parts.filter((p) => p.part === 'switch');
  const levels = parts.filter((p) => p.part === 'level');
  if (switches.length > 1 || levels.length > 1) return null;
  const sw = switches[0]?.v;
  const level = levels[0]?.v;
  const target = (v: typeof sw): DashTarget | null => {
    if (!v?.writable) return null;
    const device = deviceOfValue(v.id);
    return { device, control: v.id.slice(device.length + 1), value: v.id };
  };
  const main = sw ?? level;
  if (!main || main.reading?.kind !== (sw ? 'on' : 'number')) return null;
  const percent = level?.reading?.kind === 'number' ? Math.round(level.reading.value) : null;
  const on = sw ? sw.reading?.kind === 'on' && sw.reading.on : (percent ?? 0) > 0;
  const words = homeDashboardWords(o.locale).values;
  // Its level never stands in for a switch that is only read here.
  const dim = sw && !sw.writable ? null : target(level);
  return {
    key: main.id,
    name: row.name,
    room: null,
    on,
    level: dim ? (on ? (percent ?? 100) : 0) : null,
    dimmable: dim !== null,
    switch: target(sw),
    dim,
    state: on ? words.on : words.off,
  };
}
