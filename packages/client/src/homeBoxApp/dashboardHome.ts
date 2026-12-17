/** The built-in dashboard is a view of the overview the app already has. It creates no saved dashboard or start. */
import type { Overview } from '@whombat/home-api';
import { homeFloorsView } from '../homeBox/views';
import { formatHomePercent, type HomeViewOptions } from '../homeBox/when';
import { type DashRoomCardView, type DashSectionView, homeDashboardWords } from './dashboards';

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

// Decorative only. A room's name never determines what it can control or where a tap goes.
const glyphs = [
  ['laundry', /\b(bijkeuken|washok|wasruimte|laundry|utility)\b/],
  ['kitchen', /\b(keuken|kitchen|eetkamer|dining)\b/],
  ['living', /\b(woonkamer|huiskamer|zitkamer|salon|living|lounge|mancave|den)\b/],
  ['entry', /\b(entreehal|entree|hal|gang|overloop|hall|hallway|entry|entrance|landing|foyer)\b/],
  ['pool', /\b(zwembad|pool)\b/],
  ['cinema', /\b(bioscoop|cinema|theatre|theater|movie)\b/],
  ['gym', /\b(fitness|sportkamer|gym)\b/],
  ['bedroom', /\b(slaapkamer|logeerkamer|kinderkamer|babykamer|bedroom|nursery|guest)\b/],
  ['bathroom', /\b(badkamer|toilet|wc|bath|bathroom|shower)\b/],
  ['play', /\b(chillruimte|speelkamer|games?|gaming|playroom)\b/],
  ['office', /\b(kantoor|werkkamer|bureau|studeerkamer|office|study)\b/],
  [
    'outside',
    /\b(schuilstal|stal|tuin|terras|schuur|buiten|garage|shed|garden|outdoors?|outside|terrace|patio)\b/,
  ],
] as const;
export type DashRoomIcon = (typeof glyphs)[number][0] | 'other';

export function dashRoomIcon(name: string): DashRoomIcon {
  const words = name.toLowerCase().replace(/[_\d]+/g, ' ');
  return glyphs.find(([, match]) => match.test(words))?.[0] ?? 'other';
}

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
