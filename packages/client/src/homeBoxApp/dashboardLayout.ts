import type { DashboardInput, DashboardPage, DashboardSection } from '@whombat/home-api/v2';
import { type DashRoomIcon, dashRoomIcon } from '../homeBox/roomIcon';
import { dashLayoutWords } from '../i18n/messages/dashLayout';
import { type DashPickValue, dashAirSlot, dashPickFits, dashPickUnit, dashSectionOf } from './dashboardEdit';

export { dashLayoutWords };

const pick = (
  kind: 'open_now' | 'compare' | 'air' | 'colour_light' | 'climate',
  values: DashPickValue[],
  deviceValues?: readonly DashPickValue[],
): DashboardSection[] => {
  const made = dashSectionOf(kind, { values, ...(deviceValues && { deviceValues }) });
  return made ? [made.section] : [];
};

/** The page's icon for a room, by the kind of room its name says. */
const ROOM_PAGE_ICON: Record<DashRoomIcon, DashboardPage['icon']> = {
  laundry: 'laundry',
  kitchen: 'kitchen',
  living: 'sofa',
  entry: 'hall',
  pool: 'pool',
  cinema: 'cinema',
  gym: 'gym',
  bedroom: 'bed',
  bathroom: 'bath',
  play: 'game',
  office: 'office',
  outside: 'garden',
  other: 'sofa',
};

/** A room's own cards, from its own devices only: a card it has nothing for is left out. */
function roomCards(values: readonly DashPickValue[], plays: boolean): DashboardSection[] {
  const slot = (want: ReturnType<typeof dashAirSlot>) => values.filter((v) => dashAirSlot(v) === want);
  const humidity = slot('humidity');
  const fan = slot('fan').find((v) => v.writable);
  const pairs = slot('temperature').flatMap((t) => {
    const h = humidity.find((v) => v.device === t.device) ?? humidity[0];
    return h ? [{ t, h }] : [];
  });
  const air = pairs.find((p) => p.t.device === p.h.device) ?? pairs[0];
  const colours = new Set(
    values
      .filter((v) => v.writable && /\.(?:colour|color|hue|kelvin|warmth)/.test(v.value))
      .map((v) => v.device),
  );
  const lamps = values.filter((v) => v.writable && dashPickFits('colour_light', v));
  const lamp =
    lamps.find((v) => colours.has(v.device)) ?? lamps.find((v) => v.range?.kind === 'number') ?? lamps[0];
  // A thermostat says what it is and can be set; a sensor alone is in the air card already.
  const thermostat = slot('temperature').find(
    (t) =>
      t.deviceKind === 'climate' &&
      values.some((v) => v.device === t.device && v.writable && v.range?.unit === '°C'),
  );
  return [
    ...(plays ? [{ kind: 'media' } as const] : []),
    ...(air ? pick('air', [air.t, air.h, ...(fan ? [fan] : [])]) : []),
    ...(lamp ? pick('colour_light', [lamp]) : []),
    ...(thermostat ? pick('climate', [thermostat], values) : []),
  ];
}

/** The room a ready-made dashboard has a page about: the living room, else the one with the most to show. */
function roomPage(
  values: readonly DashPickValue[],
  players: readonly DashLayoutPlayer[],
): { room: string; name: string; sections: DashboardSection[] } | null {
  const rooms = new Map<string, { name: string; values: DashPickValue[] }>();
  for (const v of values) {
    if (!v.room || !v.roomName) continue;
    const at = rooms.get(v.room) ?? { name: v.roomName, values: [] };
    at.values.push(v);
    rooms.set(v.room, at);
  }
  const plays = new Set(players.filter((p) => p.kind !== 'projection_screen').map((p) => p.room));
  const found = [...rooms]
    .map(([room, r]) => ({
      room,
      name: r.name,
      sections: roomCards(r.values, plays.has(room)),
      of: r.values,
    }))
    .filter((r) => r.sections.length > 0)
    .sort((a, b) => b.sections.length - a.sections.length || b.of.length - a.of.length);
  return found.find((r) => dashRoomIcon(r.name) === 'living') ?? found[0] ?? null;
}

/** A player as far as the layout needs it: which room it is in. */
export interface DashLayoutPlayer {
  room: string;
  kind: string;
}

/**
 * Make a personal copy. Only pick devices the person can see, and leave out cards that would have invented targets.
 * One page is about one room and has only what is in that room; what the whole home keeps changed is on the first page.
 */
export function dashboardWidgetLayout(
  values: readonly DashPickValue[],
  locale?: string | null,
  players: readonly DashLayoutPlayer[] = [],
): DashboardInput {
  const w = dashLayoutWords(locale);
  const contacts = values.filter((v) => dashPickFits('open_now', v));
  const temperatures = values.filter((v) => dashAirSlot(v) === 'temperature');
  const room = roomPage(values, players);
  const page = (
    key: 'overview' | 'living' | 'outside' | 'insights',
    icon: DashboardPage['icon'],
    sections: DashboardSection[],
    about: { room: string; name: string } | null = null,
  ): DashboardPage => ({
    key,
    title: about?.name ?? w[key],
    icon,
    accent: 'neutral',
    room: about?.room ?? null,
    bar: true,
    sections: [{ kind: 'chips', chips: [{ kind: 'lights_on' }, { kind: 'lights_off' }] }, ...sections],
  });
  return {
    name: w.name,
    shared: false,
    pages: [
      page('overview', 'home', [
        { kind: 'favourites' },
        ...pick('open_now', contacts),
        ...pick('compare', temperatures.slice(0, 2)),
        { kind: 'health' },
        { kind: 'holds' },
      ]),
      ...(room ? [page('living', ROOM_PAGE_ICON[dashRoomIcon(room.name)], room.sections, room)] : []),
      page('outside', 'garden', [
        { kind: 'weather' },
        { kind: 'camera' },
        { kind: 'garden' },
        { kind: 'alarm' },
      ]),
      page('insights', 'bolt', [{ kind: 'activity' }, { kind: 'usage' }]),
    ],
  };
}

/** Personal initially, like creating from the original layout. Sharing requires a separate save.
 * Prefer one switch per device. Never combine a main meter with the subloads on its circuit. */
export function dashboardEverydayLayout(
  values: readonly DashPickValue[],
  locale?: string | null,
): DashboardInput {
  const w = dashLayoutWords(locale);
  const heading = (title: string): DashboardSection => ({ kind: 'heading', title });
  const page = (
    key: 'overview' | 'household' | 'insights',
    icon: DashboardPage['icon'],
    sections: DashboardSection[],
  ): DashboardPage => ({
    key,
    title: w[key],
    icon,
    accent: 'neutral',
    room: null,
    bar: true,
    sections: [{ kind: 'clock' }, ...sections],
  });
  const contacts = values
    .filter((v) => dashPickFits('open_now', v))
    .slice(0, 12)
    .map((v) => v.value);
  const humidity = values.find((v) => dashAirSlot(v) === 'humidity')?.value;
  const temperature = values.find((v) => dashAirSlot(v) === 'temperature')?.value;
  const power = values.filter((v) => dashPickUnit(v) === 'W' && !v.writable && v.deviceKind !== 'energy');
  const distinct = (rows: DashPickValue[]) =>
    rows.filter((v, j) => rows.findIndex((x) => x.device === v.device) === j);
  const watts = distinct(power)
    .slice(0, 16)
    .map((v) => v.value);
  // Start with different jobs and rooms before filling spare places with more of the same kind.
  const switches = values.filter(
    (v) => v.writable && v.range?.kind === 'on' && ['light', 'ventilation', 'power'].includes(v.deviceKind),
  );
  const blinds = values.filter(
    (v) =>
      v.deviceKind === 'blind' &&
      (v.range?.kind === 'number' || (!v.writable && v.reading?.kind === 'number')) &&
      dashPickUnit(v) === '%',
  );
  const media = values.filter(
    (v) => v.range?.states?.includes('playing') && v.range.states.includes('paused'),
  );
  const fans = values.filter((v) => v.deviceKind === 'ventilation' && v.reading?.kind === 'state');
  const pool = distinct([
    ...switches,
    ...blinds,
    ...media,
    ...fans,
    ...power,
    ...values.filter(
      (v) => !v.writable && v.reading !== null && ['sensor', 'contact'].includes(v.deviceKind),
    ),
  ]);
  const tiles: DashPickValue[] = [];
  for (const kind of ['light', 'blind', 'ventilation', 'media', 'power']) {
    const match =
      pool.find((v) => v.deviceKind === kind && !tiles.some((t) => t.room === v.room)) ??
      pool.find((v) => v.deviceKind === kind);
    if (match && tiles.length < 4) tiles.push(match);
  }
  for (const candidate of pool) {
    if (tiles.length < 4 && !tiles.some((t) => t.room === candidate.room)) tiles.push(candidate);
  }
  for (const candidate of pool) {
    if (tiles.length < 4 && !tiles.includes(candidate)) tiles.push(candidate);
  }
  const overview: DashboardSection[] = [];
  if (tiles.length) {
    overview.push(heading(w.controls));
    const tones = ['amber', 'blue', 'teal', 'violet'] as const;
    for (const [j, v] of tiles.entries()) {
      overview.push({
        kind: 'tile',
        value: v.value,
        width: 'small',
        tone: tones[j] ?? 'amber',
        ...(v.deviceKind === 'ventilation' ? { title: v.deviceName.slice(0, 40) } : {}),
        tap: v.writable ? 'control' : 'details',
        icon:
          v.deviceKind === 'blind'
            ? 'blinds'
            : v.deviceKind === 'light'
              ? 'lamp'
              : v.deviceKind === 'ventilation'
                ? 'fan'
                : v.deviceKind === 'media'
                  ? 'speaker'
                  : 'switch',
      });
    }
  }
  const alerts = !!(contacts.length || humidity);
  if (alerts || watts.length) overview.push(heading(w.around));
  if (alerts)
    overview.push({
      kind: 'alerts',
      ...(contacts.length ? { contacts, minutes: 5 } : {}),
      ...(humidity ? { humidity, limit: 65 } : {}),
      width: watts.length ? 'half' : 'full',
    });
  if (watts.length)
    overview.push({ kind: 'power_filter', values: watts, watts: 100, width: alerts ? 'half' : 'full' });
  if (!overview.length) overview.push({ kind: 'health' });
  const charts: DashboardSection[] = [];
  if (temperature || watts.length) charts.push(heading(w.glance));
  if (temperature)
    charts.push({ kind: 'statistics', value: temperature, width: watts.length ? 'wide' : 'full' });
  if (watts.length)
    charts.push({ kind: 'distribution', values: watts, width: temperature ? 'third' : 'full' });
  return {
    name: w.everyday,
    shared: false,
    pages: [
      page('overview', 'home', overview),
      page('household', 'kitchen', [
        heading(w.planner),
        { kind: 'calendar', width: 'half' },
        { kind: 'list', width: 'half' },
        heading(w.progress),
        { kind: 'timers', width: 'full' },
      ]),
      page('insights', 'bolt', [...charts, heading(w.today), { kind: 'timeline', width: 'full' }]),
    ],
  };
}
