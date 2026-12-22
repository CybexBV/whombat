/**
 * The Home section as both apps draw it (docs/decisions/home.md; Whombat Home's design reference, decisions 2–14 and
 * 25–27): what each tile, room card, device row, chart and Compare day says, from the Home box's answers. Pure, so
 * the web and the phone show the same words and figures and the rules are tested once. Nothing here keeps anything:
 * the answers live only in the query cache, in memory.
 */
import { formatLocaleList, formatLocaleOf } from '@whombat/core/i18n';
import {
  type BrandSlug,
  type Compare,
  type CompareDay,
  type CompareState,
  type DevicePage,
  type DeviceRow,
  type DevicesList,
  type Difference,
  defaultBrandForMaker,
  type Energy,
  type History,
  type HomeBoxSettings,
  MAKERS,
  type Maker,
  type Overview,
  type PairedBox,
  type Reading,
  type RoomFact,
  type RoomGroup,
  type RoomId,
  type RoomPage,
  type SameWhen,
  type Source,
  type Value,
  type ValueGroup,
} from '@whombat/home-api';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_RULES_WORDS } from '../i18n/messages/homeBoxRules';
import {
  type HomeControlContext,
  type HomeRowControlsView,
  type HomeValueControlRowView,
  homeBlindText,
  homeOnTheirWay,
  homeRowControls,
  homeSetItHereSub,
  homeValueControlRows,
  homeValveText,
} from './control';
import {
  formatHomeBytes,
  formatHomeKind,
  formatHomeKwh,
  formatHomeMaker,
  formatHomeNumber,
  formatHomeReading,
  formatHomeWatts,
  formatRoomGroup,
  formatValueGroup,
} from './format';
import { type HomeHealthMark, homeHealthMark } from './health';
import { type HomeRoomCardView, homeRoomCards, homeRoomRow } from './roomCards';
import { dashRoomIcon } from './roomIcon';
import { formatHomePercent, type HomeViewOptions, homeClock, homeDayKey, homeSince } from './when';

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

export { formatHomePercent, type HomeViewOptions, homeSince } from './when';

const words = (o: HomeViewOptions) => clientTree(o.locale, HOME_BOX_WORDS);
const loc = (o: HomeViewOptions) => formatLocaleOf(o.locale);
const tz = (o: HomeViewOptions) => (o.timeZone ? { timeZone: o.timeZone } : {});

/** Power in kW with one decimal (`0.6 kW`), as the design writes the home's energy flows. */
export function formatHomeKw(watts: number, locale?: string | null): string {
  return `${formatHomeNumber(watts / 1000, 1, locale)} kW`;
}

/** A count with the language's thousands mark (`1,616`, `1.616`). */
export function formatHomeCount(value: number, locale?: string | null): string {
  return new Intl.NumberFormat(formatLocaleOf(locale), { maximumFractionDigits: 0 }).format(value);
}

/** “a, b and c” in the language read; the phone's engine has no list format of its own, so the core's falls back. */
export function homeList(items: readonly string[], locale?: string | null): string {
  return formatLocaleList(items, locale);
}

/** `Wednesday 9 December, 00:00`. */
export function homeMoment(iso: string, o: HomeViewOptions = {}): string {
  const at = new Date(iso);
  const date = new Intl.DateTimeFormat(loc(o), {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    ...tz(o),
  }).format(at);
  return `${date}, ${homeClock(at, o)}`;
}

/** The home's own day (`2026-12-12`), for `history`. */
export function homeDay(o: HomeViewOptions = {}): string {
  return homeDayKey(o.now ?? new Date(), o);
}

const lowerFirst = (s: string) => (s ? s[0]?.toLocaleLowerCase() + s.slice(1) : s);

/* Header and tabs ---------------------------------------------------------------------------------------------- */

export interface HomeHeaderView {
  /** `wait` while the session is still being set up: nothing is known to be wrong yet. */
  tone: 'ok' | 'wait' | 'warn';
  /** “Home box connected”, “Connecting to the Home box…”, or “Can’t reach the Home box”. */
  state: string;
  /** “Live”, or “as of 14:20” while what shows was read earlier. */
  live: string;
  /** “145 devices · 312 values”; null until the overview is read. */
  counts: string | null;
}

/** `connecting`: the session is being set up (an app start, a page refresh), so not reaching it isn't news yet. */
export function homeHeaderView(
  box: PairedBox,
  overview: Pick<Overview, 'devices' | 'values'> | null | undefined,
  o: HomeViewOptions = {},
  connecting = false,
): HomeHeaderView {
  const w = words(o).section;
  const reachable = box.link.state === 'connected';
  return {
    tone: reachable ? 'ok' : connecting ? 'wait' : 'warn',
    state: reachable ? w.connected : connecting ? w.connectingState : w.unreachableState,
    live: reachable ? w.live : fill(w.asOf, { when: homeSince(box.link.since, o) }),
    counts: overview ? fill(w.counts, { devices: overview.devices, values: overview.values }) : null,
  };
}

import { HOME_TABS, type HomeTab } from './tabs';

export { HOME_TABS, type HomeTab };

export interface HomeTabView {
  id: HomeTab;
  label: string;
  /** Compare's count of today's differences still to explain, in amber; null at none. */
  count: number | null;
  /** The count in words, for screen readers. */
  countLabel: string | null;
}

/**
 * Rooms · Devices · Energy · Automations · Compare; Automations only from a Home box that runs them (Home API 2.1,
 * `rules`), Compare only while the check runs (its count once the overview is read).
 */
export function homeTabsView(
  overview: Pick<Overview, 'compare'> | null | undefined,
  o: HomeViewOptions & { rules?: boolean } = {},
) {
  const w = words(o).tabs;
  const tabs: HomeTabView[] = [];
  for (const id of HOME_TABS) {
    if (id === 'compare' && overview && overview.compare === null) continue;
    if (id === 'automations' && !o.rules) continue;
    const count = id === 'compare' ? (overview?.compare?.toExplain ?? 0) : 0;
    tabs.push({
      id,
      label: id === 'automations' ? clientTree(o.locale, HOME_RULES_WORDS).tab.label : w[id],
      count: count > 0 ? count : null,
      countLabel: count > 0 ? w.toExplain(count) : null,
    });
  }
  return tabs;
}

/* Figures in tiles --------------------------------------------------------------------------------------------- */

/** A figure split as the tiles draw it: the number large in mono, its unit small. A word (`Comfort`) has no unit. */
export interface HomeFigure {
  value: string;
  unit: string | null;
  /** A state word rather than a figure: drawn in the sans face. */
  word: boolean;
}

export function homeFigure(reading: Reading | null, o: HomeViewOptions = {}): HomeFigure {
  if (reading === null) return { value: '—', unit: null, word: false };
  if (reading.kind !== 'number')
    return { value: formatHomeReading(reading, o.locale), unit: null, word: true };
  const { value, unit } = reading;
  switch (unit) {
    case '°C':
    case 'V':
    case 'A':
    case 'm/s':
    case 'mm/h':
      return { value: formatHomeNumber(value, 1, o.locale), unit, word: false };
    case 'kWh':
      return { value: formatHomeNumber(value, 1, o.locale), unit, word: false };
    case 'W':
      return Math.abs(value) >= 1000
        ? { value: formatHomeNumber(value / 1000, 1, o.locale), unit: 'kW', word: false }
        : { value: formatHomeNumber(Math.round(value), 0, o.locale), unit: 'W', word: false };
    default:
      return { value: formatHomeNumber(Math.round(value), 0, o.locale), unit, word: false };
  }
}

const kwFigure = (watts: number, o: HomeViewOptions): HomeFigure => ({
  value: formatHomeNumber(watts / 1000, 1, o.locale),
  unit: 'kW',
  word: false,
});

/** Where a tile leads. */
export type HomeTarget =
  | { kind: 'tab'; tab: HomeTab }
  | { kind: 'room'; room: RoomId }
  | { kind: 'device'; device: string };

export interface HomeTileView {
  id: string;
  label: string;
  figure: HomeFigure;
  /** A second figure small after the first (“of 6 on”). */
  after?: string;
  sub: string | null;
  /** Where it opens; null for a tile that only shows. */
  to: HomeTarget | null;
}

/** Rooms' five tiles, each opening what explains it; a tile the home has nothing for is left out. */
export function overviewTiles(overview: Overview, o: HomeViewOptions = {}): HomeTileView[] {
  const w = words(o).tiles;
  const t = overview.tiles;
  const tiles: HomeTileView[] = [
    {
      id: 'lights',
      label: w.lightsOn,
      figure: { value: formatHomeNumber(t.lights.on, 0, o.locale), unit: null, word: false },
      sub:
        t.lights.on > 0
          ? w.lightsSub(t.lights.rooms, { of: t.lights.of })
          : fill(w.lightsNone, { of: t.lights.of }),
      to: { kind: 'tab', tab: 'devices' },
    },
    {
      id: 'open',
      label: w.open,
      figure: { value: formatHomeNumber(t.open.count, 0, o.locale), unit: null, word: false },
      sub:
        t.open.count === 0 || !t.open.first
          ? w.openNone
          : ((first: string) =>
              t.open.count > 1 ? fill(w.openMore, { first, more: t.open.count - 1 }) : first)(
              t.open.first.room
                ? fill(w.openFirstInRoom, { name: t.open.first.name, room: t.open.first.room })
                : t.open.first.name,
            ),
      to:
        t.open.count === 1 && t.open.first
          ? { kind: 'device', device: t.open.first.device }
          : { kind: 'tab', tab: 'devices' },
    },
  ];
  if (t.using)
    tiles.push({
      id: 'using',
      label: w.usingNow,
      figure: kwFigure(t.using.watts, o),
      sub: fill(w.usingFromSun, { sun: formatHomeKw(t.using.fromSun, o.locale) }),
      to: { kind: 'tab', tab: 'energy' },
    });
  if (t.battery)
    tiles.push({
      id: 'battery',
      label: w.battery,
      figure: { value: formatHomeNumber(Math.round(t.battery.percent), 0, o.locale), unit: '%', word: false },
      sub: batteryWords(t.battery.watts, o),
      to: { kind: 'tab', tab: 'energy' },
    });
  if (t.outside)
    tiles.push({
      id: 'outside',
      label: w.outside,
      figure: { value: formatHomeNumber(t.outside.temperature, 1, o.locale), unit: '°C', word: false },
      sub:
        t.outside.humidity === null
          ? t.outside.roomName
          : fill(w.outsideHumidity, {
              room: t.outside.roomName,
              percent: formatHomePercent(t.outside.humidity, o.locale),
            }),
      to: { kind: 'room', room: t.outside.room },
    });
  return tiles;
}

/** “Charging · 0.4 kW”, “Giving · 0.3 kW” or “Idle”. */
function batteryWords(watts: number, o: HomeViewOptions): string {
  const w = words(o).tiles;
  if (Math.abs(watts) < 50) return w.batteryIdle;
  const kw = formatHomeKw(Math.abs(watts), o.locale);
  return watts > 0 ? fill(w.batteryCharging, { watts: kw }) : fill(w.batteryGiving, { watts: kw });
}

/* Rooms -------------------------------------------------------------------------------------------------------- */

export type HomeFactIcon = 'lights' | 'blinds' | 'humidity' | 'someone' | 'power' | 'contact' | 'value';

export interface HomeFactView {
  key: string;
  icon: HomeFactIcon;
  text: string;
  /** `on`: a light that is on (the lit colour on its bulb); `em`: what stands out; `warn`: it differs. */
  tone: 'on' | 'em' | 'warn' | null;
}

function blindsText(closed: number, o: HomeViewOptions): string {
  const w = words(o).room;
  if (closed <= 0) return w.blindsOpen;
  if (closed >= 100) return w.blindsAllClosed;
  return fill(w.blindsClosed, { percent: formatHomePercent(closed, o.locale) });
}

/** A reading as words run on after a name (“Front door closed”): numbers as they are, words in lower case. */
function readingAfterName(reading: Reading, o: HomeViewOptions): string {
  const text = formatHomeReading(reading, o.locale);
  return reading.kind === 'number' ? text : lowerFirst(text);
}

export function roomFactView(fact: RoomFact, o: HomeViewOptions = {}): HomeFactView {
  const w = words(o).room;
  switch (fact.fact) {
    case 'lights':
      return fact.on > 0
        ? { key: 'lights', icon: 'lights', text: fill(w.lightsOn, { on: fact.on, of: fact.of }), tone: 'on' }
        : { key: 'lights', icon: 'lights', text: w.lightsOff, tone: null };
    case 'blinds':
      return { key: 'blinds', icon: 'blinds', text: blindsText(fact.closed, o), tone: null };
    case 'humidity':
      return {
        key: 'humidity',
        icon: 'humidity',
        text: formatHomePercent(fact.percent, o.locale),
        tone: null,
      };
    case 'someone_here':
      return { key: 'someone', icon: 'someone', text: w.someoneHere, tone: null };
    case 'power':
      return { key: 'power', icon: 'power', text: formatHomeWatts(fact.watts, o.locale), tone: null };
    case 'stands_out': {
      const text = `${fact.name} ${readingAfterName(fact.reading, o)}`;
      const icon: HomeFactIcon =
        fact.reading.kind === 'open'
          ? 'contact'
          : fact.reading.kind === 'presence'
            ? 'someone'
            : fact.reading.kind === 'number' && fact.reading.unit === 'W'
              ? 'power'
              : 'value';
      return fact.compare === 'differs'
        ? { key: `out-${fact.value}`, icon, text: fill(w.differs, { text }), tone: 'warn' }
        : {
            key: `out-${fact.value}`,
            icon,
            text,
            tone: fact.reading.kind === 'open' && fact.reading.open ? 'em' : null,
          };
    }
  }
}

export interface HomeRoomTileView {
  id: RoomId;
  name: string;
  /** `21.4 °C`; null in a room without one. */
  temperature: string | null;
  facts: HomeFactView[];
}

export interface HomeFloorView {
  id: string;
  name: string;
  /** “5 rooms”. */
  count: string;
  rooms: HomeRoomTileView[];
}

export function homeFloorsView(overview: Pick<Overview, 'floors'>, o: HomeViewOptions = {}): HomeFloorView[] {
  const w = words(o).tiles;
  return overview.floors
    .filter((f) => f.rooms.length > 0)
    .map((f) => ({
      id: f.id,
      name: f.name,
      count: w.floorRooms(f.rooms.length),
      rooms: f.rooms.map((r) => ({
        id: r.id,
        name: r.name,
        temperature: r.temperature === null ? null : `${formatHomeNumber(r.temperature, 1, o.locale)} °C`,
        facts: r.facts.map((fact) => roomFactView(fact, o)),
      })),
    }));
}

export interface HomeNoRoomView {
  title: string;
  /** “6 devices”. */
  count: string;
  /** “6 devices without a room”. */
  row: string;
  /** “1 KNX interface, 2 KNX buttons and 3 Shelly meters. Find them on Devices.” */
  line: string;
}

/** Devices that hang in no room, as one row at the end of Rooms; null when every device has a room. */
export function homeNoRoomView(
  overview: Pick<Overview, 'noRoom'>,
  o: HomeViewOptions = {},
): HomeNoRoomView | null {
  const n = overview.noRoom.devices;
  if (n === 0) return null;
  const all = words(o);
  const items = overview.noRoom.kinds.map((k) => {
    const noun = all.kindNouns[k.kind](k.count);
    // A maker that names a kind of its own (the car charger) isn't said twice.
    const maker = k.maker === 'charger' ? '' : `${formatHomeMaker(k.maker, o.locale)} `;
    return `${formatHomeNumber(k.count, 0, o.locale)} ${maker}${noun}`;
  });
  return {
    title: all.tiles.noRoomTitle,
    count: all.tiles.noRoomCount(n),
    row: all.tiles.noRoomRow(n),
    line: items.length ? fill(all.tiles.noRoomLine, { list: homeList(items, o.locale) }) : '',
  };
}

/* Devices as rows ---------------------------------------------------------------------------------------------- */

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/**
 * Where a device comes from, small in mono: `KNX 1/1/4` for a group address, the model for a Shelly (`Shelly Plug S`),
 * and the maker for what Home reads over Modbus (`Victron`), whose address is on its own page.
 */
export function homeWhereFrom(row: Pick<DeviceRow, 'maker' | 'where'>, locale?: string | null): string {
  const maker = formatHomeMaker(row.maker, locale);
  if (row.maker === 'knx') return `${maker} ${row.where}`;
  if (IPV4.test(row.where)) return maker;
  return row.where.toLowerCase().startsWith(maker.toLowerCase()) ? row.where : `${maker} ${row.where}`;
}

export interface HomeDeviceRowView {
  id: string;
  name: string;
  maker: Maker;
  brand: BrandSlug;
  where: string;
  /** Its value now (`On · 80 %`, `30 % closed`, `21.8 °C`). */
  value: string;
  /** Small under the value: `set to 21.5 °C · heating 12 %`, `since 14:21`, `today 0.9 kWh`. */
  sub: string | null;
  /** A light that is off: drawn quiet. */
  off: boolean;
  /** One of its values differs from Home Assistant's now. */
  differs: boolean;
  /** From Home API 1.2, while the Home box switches: what can be set on the row, and how that goes. */
  controls: HomeRowControlsView | null;
  /** From Home API 2.8: not responding or a low battery, as a small mark; null while it is fine or unknown. */
  health: HomeHealthMark | null;
}

/** A blind's position (0 open, 100 closed) as words: `Open`, `Closed`, `30 % closed`. */
const positionText = homeBlindText;

/** What a device's row shows now: its main value large, the rest small. */
export function homeDeviceValue(
  row: Pick<DeviceRow, 'kind' | 'main' | 'more'>,
  o: HomeViewOptions = {},
  /** Values a control draws, which the small line leaves out. */
  drawn: readonly string[] = [],
): { value: string; sub: string | null; off: boolean } {
  const w = words(o);
  const main = row.main;
  const reading = main?.reading ?? null;
  const moreText = (all: readonly Value[]) => {
    const values = all.filter((v) => !drawn.includes(v.id));
    return values.length
      ? values
          .map(
            (v) =>
              `${lowerFirst(v.name)} ${v.reading ? readingAfterName(v.reading, o) : w.device.notReadYet}`,
          )
          .join(' · ')
      : null;
  };
  if (row.kind === 'light') {
    const on = reading?.kind === 'on' ? reading.on : null;
    const level = row.more.find((v) => v.reading?.kind === 'number' && v.reading.unit === '%')?.reading;
    if (on === false) return { value: w.readings.off, sub: null, off: true };
    if (on === true && level?.kind === 'number' && level.value < 100)
      return {
        value: `${w.readings.on} · ${formatHomePercent(level.value, o.locale)}`,
        sub: null,
        off: false,
      };
    return { value: formatHomeReading(reading, o.locale), sub: null, off: false };
  }
  if (row.kind === 'blind' && reading?.kind === 'number')
    return { value: positionText(reading.value, o), sub: moreText(row.more), off: false };
  if (row.kind === 'valve' && reading?.kind === 'number')
    return { value: homeValveText(reading.value, o), sub: moreText(row.more), off: false };
  if ((row.kind === 'contact' || row.kind === 'sensor' || row.kind === 'button') && main?.since)
    return {
      value: formatHomeReading(reading, o.locale),
      sub: fill(w.room.since, { when: homeSince(main.since, o) }),
      off: false,
    };
  return { value: formatHomeReading(reading, o.locale), sub: moreText(row.more), off: false };
}

export function homeDeviceRowView(
  row: DeviceRow,
  o: HomeViewOptions = {},
  ctx?: HomeControlContext,
): HomeDeviceRowView {
  const controls = ctx ? homeRowControls(row, ctx, o) : null;
  return {
    id: row.id,
    name: row.name,
    maker: row.maker,
    brand: row.brand ?? defaultBrandForMaker(row.maker),
    where: homeWhereFrom(row, o.locale),
    ...homeDeviceValue(row, o, controls?.drawn),
    differs: row.compare === 'differs',
    controls,
    health: homeHealthMark(row.health, o),
  };
}

/**
 * The line under Rooms and a room: what Home does with the devices. A Home box that runs automations says Home
 * Assistant still runs those it hasn't taken over (`rules.stillInHa`), and nothing once it runs none of them. While
 * Home only reads until Take over (Home API 2.23), `reads` is the move's line and stands for all of that.
 */
export function homeSectionNote(
  switching: boolean,
  o: HomeViewOptions & { rules?: { stillInHa: boolean } | null; reads?: string | null } = {},
): string | null {
  if (o.reads) return o.reads;
  const w = words(o);
  if (!switching) return w.section.shadowNote;
  if (!o.rules) return w.control.switchNote;
  return o.rules.stillInHa ? clientTree(o.locale, HOME_RULES_WORDS).control21.switchNote : null;
}

/* A room ------------------------------------------------------------------------------------------------------- */

export interface HomeGroupView {
  group: RoomGroup;
  title: string;
  /** Lights on: the bulb's tile lit. */
  lit: boolean;
  sub: string | null;
  rows: HomeDeviceRowView[];
}

export interface HomeRoomPageView {
  art: 'living' | 'bedroom' | 'hall';
  cards: HomeRoomCardView[];
  name: string;
  floor: string;
  devices: string;
  tiles: HomeTileView[];
  /** The groups in the design's two columns: Lights and Blinds, then Climate, Sensors and Power. */
  columns: [HomeGroupView[], HomeGroupView[]];
}

/** Only the chosen room's figures while its page loads. A saved overview can't tell us who's there or what's safe. */
export function homeRoomPreviewView(
  overview: Pick<Overview, 'floors'> | undefined,
  id: RoomId,
  o: HomeViewOptions = {},
) {
  for (const floor of overview?.floors ?? []) {
    const room = floor.rooms.find((r) => r.id === id);
    if (!room) continue;
    const tiles: RoomPage['tiles'] = {
      temperature: room.temperature === null ? null : { now: room.temperature, setTo: null },
      humidity: null,
      lights: null,
      power: null,
    };
    for (const f of room.facts) {
      if (f.fact === 'humidity') tiles.humidity = f.percent;
      if (f.fact === 'lights') tiles.lights = { on: f.on, of: f.of, since: null };
      if (f.fact === 'power') tiles.power = { watts: f.watts, from: [] };
    }
    return roomSummary({ room, floorName: floor.name, tiles }, o);
  }
  return null;
}

function roomSummary(page: Pick<RoomPage, 'room' | 'floorName' | 'tiles'>, o: HomeViewOptions) {
  const w = words(o);
  const t = page.tiles;
  const tiles: HomeTileView[] = [];
  if (t.temperature)
    tiles.push({
      id: 'temperature',
      label: w.room.temperature,
      figure: { value: formatHomeNumber(t.temperature.now, 1, o.locale), unit: '°C', word: false },
      sub:
        t.temperature.setTo === null
          ? null
          : fill(w.room.setTo, { value: `${formatHomeNumber(t.temperature.setTo, 1, o.locale)} °C` }),
      to: null,
    });
  if (t.humidity !== null)
    tiles.push({
      id: 'humidity',
      label: w.room.humidity,
      figure: { value: formatHomeNumber(Math.round(t.humidity), 0, o.locale), unit: '%', word: false },
      sub: null,
      to: null,
    });
  if (t.lights)
    tiles.push({
      id: 'lights',
      label: w.room.lights,
      figure: { value: formatHomeNumber(t.lights.on, 0, o.locale), unit: null, word: false },
      after: fill(w.room.lightsOf, { of: t.lights.of }),
      sub:
        t.lights.since && t.lights.on > 0
          ? fill(w.room.lightsSince, { when: homeSince(t.lights.since, o) })
          : null,
      to: null,
    });
  if (t.power)
    tiles.push({
      id: 'power',
      label: w.room.power,
      figure: homeFigure({ kind: 'number', value: t.power.watts, unit: 'W' }, o),
      sub: t.power.from.length ? homeList(t.power.from, o.locale) : null,
      to: null,
    });
  const icon = dashRoomIcon(page.room.name);
  const art: HomeRoomPageView['art'] =
    icon === 'bedroom' ? 'bedroom' : icon === 'living' || icon === 'cinema' ? 'living' : 'hall';
  const devices = w.room.devicesCount(page.room.devices);
  return { art, name: page.room.name, floor: page.floorName, devices, tiles };
}

export function homeRoomPageView(
  page: RoomPage,
  o: HomeViewOptions = {},
  ctx?: HomeControlContext,
): HomeRoomPageView {
  const groups = page.groups.map((g) => {
    const rows = g.devices.map((d) => {
      const row = homeRoomRow(d, homeDeviceRowView(d, o, ctx), o, ctx);
      // The dial already names the active heating output. Keep any other readings underneath.
      if (row.dial?.heating && d.main) {
        const heat = d.more.find((v) => v.id === d.main?.id.replace('.temperature', '.heating'));
        if (heat) row.sub = homeDeviceValue(d, o, [...(row.controls?.drawn ?? []), heat.id]).sub;
      }
      return row;
    });
    const moving = rows.filter((r) => r.controls?.stop?.moving).length;
    const sub = groupSub(g.group, g.devices, o);
    return {
      group: g.group,
      title: formatRoomGroup(g.group, o.locale),
      ...sub,
      sub: g.group === 'blinds' && moving > 0 ? homeOnTheirWay(moving, o) : sub.sub,
      rows,
    };
  });
  const left = groups.filter((g) => g.group === 'lights' || g.group === 'blinds');
  const right = groups.filter((g) => g.group !== 'lights' && g.group !== 'blinds');
  return {
    ...roomSummary(page, o),
    cards: homeRoomCards(page, groups, o, ctx),
    columns: left.length && right.length ? [left, right] : [groups, []],
  };
}

function groupSub(
  group: RoomGroup,
  devices: readonly DeviceRow[],
  o: HomeViewOptions,
): { lit: boolean; sub: string | null } {
  const w = words(o).room;
  if (group === 'lights') {
    const on = devices.filter((d) => d.main?.reading?.kind === 'on' && d.main.reading.on).length;
    return { lit: on > 0, sub: on > 0 ? fill(w.lightsOn, { on, of: devices.length }) : w.lightsOff };
  }
  if (group === 'blinds') {
    const positions = devices.flatMap((d) =>
      d.main?.reading?.kind === 'number' ? [d.main.reading.value] : [],
    );
    if (!positions.length) return { lit: false, sub: null };
    const open = positions.filter((p) => p <= 0).length;
    if (open === positions.length) return { lit: false, sub: w.allOpen };
    if (positions.every((p) => p >= 100)) return { lit: false, sub: w.allClosed };
    return { lit: false, sub: fill(w.someOpen, { open, of: positions.length }) };
  }
  if (group === 'power' && devices.every((d) => d.maker === 'shelly'))
    return { lit: false, sub: w.byShellys };
  return { lit: false, sub: null };
}

/* Devices ------------------------------------------------------------------------------------------------------ */

export type HomeDevicesFilter = { kind: 'all' } | { kind: 'maker'; maker: Maker } | { kind: 'differs' };

export interface HomeChipView {
  id: string;
  label: string;
  count: string;
  filter: HomeDevicesFilter;
  pressed: boolean;
  /** Differs' count in amber. */
  warn: boolean;
}

export interface HomeCompareMark {
  tone: 'ok' | 'warn' | 'off';
  label: string;
}

export function homeCompareMark(state: CompareState, o: HomeViewOptions = {}): HomeCompareMark {
  const w = words(o).compareStates;
  return { tone: state === 'differs' ? 'warn' : state === 'not_compared' ? 'off' : 'ok', label: w[state] };
}

export interface HomeDevicesTableRow extends HomeDeviceRowView {
  room: string;
  kind: string;
  /** The row's value on one line (`On · 80 %`). */
  now: string;
  compare: HomeCompareMark;
  /** Where the row opens: the device's page, or Energy for the Victron GX and the car charger, whose values are there. */
  to: HomeTarget;
}

export interface HomeDevicesView {
  chips: HomeChipView[];
  /** A listed device is compared with Home Assistant; else the column, the row's word and Differs say nothing. */
  compared: boolean;
  rows: HomeDevicesTableRow[];
  /** “Showing 14 of 145, by room”. */
  showing: string;
  /** “312 values in all”; null until the overview is read. */
  values: string | null;
}

export function homeDevicesView(
  list: DevicesList,
  filter: HomeDevicesFilter,
  valuesInAll: number | null,
  o: HomeViewOptions = {},
): HomeDevicesView {
  const w = words(o).devices;
  const n = (v: number) => formatHomeNumber(v, 0, o.locale);
  const same = (f: HomeDevicesFilter) =>
    f.kind === filter.kind && (f.kind !== 'maker' || (filter.kind === 'maker' && filter.maker === f.maker));
  const makers = MAKERS.flatMap((maker) => {
    const c = list.counts.makers.find((m) => m.maker === maker)?.count ?? 0;
    return c > 0 ? [{ maker, count: c }] : [];
  });
  // While Differs is chosen it stays, so there is a way out of it.
  const compared =
    filter.kind === 'differs' ||
    list.counts.differs > 0 ||
    list.rows.some((r) => r.compare !== 'not_compared');
  const chips: HomeChipView[] = (
    [
      {
        id: 'all',
        label: w.all,
        count: n(list.counts.all),
        filter: { kind: 'all' } as HomeDevicesFilter,
        pressed: false,
        warn: false,
      },
      ...makers.map((m) => ({
        id: m.maker,
        label: formatHomeMaker(m.maker, o.locale),
        count: n(m.count),
        filter: { kind: 'maker', maker: m.maker } as HomeDevicesFilter,
        pressed: false,
        warn: false,
      })),
      {
        id: 'differs',
        label: w.differs,
        count: n(list.counts.differs),
        filter: { kind: 'differs' },
        pressed: false,
        warn: true,
      },
    ] as HomeChipView[]
  )
    .filter((c) => compared || c.filter.kind !== 'differs')
    .map((c) => ({ ...c, pressed: same(c.filter) }));
  return {
    chips,
    compared,
    rows: list.rows.map((row) => {
      const view = homeDeviceRowView(row, o);
      return {
        ...view,
        room: row.roomName ?? w.noRoom,
        kind: formatHomeKind(row.kind, o.locale),
        now: view.value,
        compare: homeCompareMark(row.compare, o),
        to:
          row.maker === 'victron' || row.maker === 'charger'
            ? { kind: 'tab', tab: 'energy' }
            : { kind: 'device', device: row.id },
      };
    }),
    showing:
      filter.kind === 'differs'
        ? w.showingDiffers(list.total)
        : fill(w.showing, { shown: n(list.rows.length), total: n(list.total) }),
    values: valuesInAll === null ? null : w.valuesInAll(valuesInAll),
  };
}

/* A device ----------------------------------------------------------------------------------------------------- */

export interface HomeValueRowView {
  id: string;
  name: string;
  value: string;
  /** “Differs from Home Assistant”, under its name, in amber. */
  differs: string | null;
}

export interface HomeValueGroupView {
  group: ValueGroup;
  title: string;
  count: string;
  rows: HomeValueRowView[];
}

export interface HomeSourceView {
  via: Source['via'];
  subtitle: string;
  /** KNX: a row per group address; `sends` where Home writes it. */
  groups: { value: string; address: string; type: string; now: string; sends: boolean }[];
  /** The word on a group address Home writes (`Sends`). */
  sendsWord: string;
  /** What Home does and doesn't do here, in a sentence. */
  note: string;
}

export interface HomeComparisonView {
  subtitle: string;
  /** Home Assistant's entities the subtitle names, which the design sets in mono (`climate.kitchen`). */
  entities: string;
  now: { text: string; ok: boolean };
  week: { text: string; since: string };
}

export interface HomeDevicePageView {
  name: string;
  /** “Kitchen · Climate”. */
  place: string;
  maker: string;
  makerKey: Maker;
  brand: BrandSlug;
  chip: HomeCompareMark | null;
  /** Its values as tiles (a device without groups). */
  tiles: HomeTileView[];
  /** Its values grouped (the ventilation's), in the design's three columns. */
  columns: HomeValueGroupView[][];
  source: HomeSourceView;
  comparison: HomeComparisonView | null;
  /** The values its page charts today, with their names. */
  chart: { id: string; name: string }[];
  /** From Home API 1.2: the card with what can be set here; null when nothing can. */
  setItHere: { title: string; sub: string; rows: HomeValueControlRowView[] } | null;
}

function valueTile(v: Value, o: HomeViewOptions): HomeTileView {
  return {
    id: v.id,
    label: v.name,
    figure: homeFigure(v.reading, o),
    sub: v.since ? fill(words(o).device.since, { when: homeSince(v.since, o) }) : null,
    to: null,
  };
}

export function homeSourceView(
  source: Source,
  values: readonly Value[],
  o: HomeViewOptions = {},
  /** The Home box switches (1.2): the notes say what it sends. */
  switching = false,
): HomeSourceView {
  const w = words(o).device;
  switch (source.via) {
    case 'knx': {
      const sends = new Set(
        switching && typeof source.sends === 'object' ? source.sends.groups.map((g) => g.address) : [],
      );
      return {
        via: 'knx',
        subtitle: w.knxSubtitle,
        groups: source.groups.map((g) => {
          const v = values.find((x) => x.id === g.value);
          return {
            value: v?.name ?? g.value,
            address: g.address,
            type: g.type,
            now: v ? formatHomeReading(v.reading, o.locale) : '—',
            sends: sends.has(g.address) || (switching && !!v?.writable),
          };
        }),
        sendsWord: w.sends,
        note: switching ? w.knxNoteSwitching : w.knxNote,
      };
    }
    case 'modbus':
      return {
        via: 'modbus',
        subtitle: fill(w.modbusSubtitle, { address: source.address }),
        groups: [],
        sendsWord: w.sends,
        note: fill(switching ? w.modbusTextSwitching : w.modbusText, {
          seconds: source.every,
          values: source.values,
        }),
      };
    case 'shelly':
      return {
        via: 'shelly',
        subtitle: fill(w.shellySubtitle, { model: source.model, address: source.address }),
        groups: [],
        sendsWord: w.sends,
        note: fill(switching ? w.shellyTextSwitching : w.shellyText, { seconds: source.every }),
      };
    case 'zigbee':
      return {
        via: 'zigbee',
        subtitle: `${source.model} · ${source.ieee}`,
        groups: [],
        sendsWord: w.sends,
        note: switching ? w.knxNoteSwitching : w.knxNote,
      };
    case 'hue':
      return {
        via: 'hue',
        subtitle: `${source.model} · ${source.address}`,
        groups: [],
        sendsWord: w.sends,
        note: switching ? w.knxNoteSwitching : w.knxNote,
      };
    case 'matter':
      return {
        via: 'matter',
        subtitle: `${source.model} · ${source.nodeId}`,
        groups: [],
        sendsWord: w.sends,
        note: switching ? w.knxNoteSwitching : w.knxNote,
      };
    case 'homewizard':
      return {
        via: 'homewizard',
        subtitle: fill(w.shellySubtitle, { model: source.model, address: source.address }),
        groups: [],
        sendsWord: w.sends,
        note: fill(switching ? w.shellyTextSwitching : w.shellyText, { seconds: source.every }),
      };
    case 'p1':
      return {
        via: 'p1',
        subtitle: `${source.model} · ${source.portPath}`,
        groups: [],
        sendsWord: w.sends,
        note: w.knxNote,
      };
    case 'connector':
      return {
        via: 'connector',
        subtitle: source.address ?? source.key,
        groups: [],
        sendsWord: w.sends,
        note: switching ? w.knxNoteSwitching : w.knxNote,
      };
  }
}

export function homeDevicePageView(
  page: DevicePage,
  o: HomeViewOptions = {},
  ctx?: HomeControlContext,
): HomeDevicePageView {
  const w = words(o);
  const d = page.device;
  const differing = page.values.filter((v) => v.compare === 'differs').length;
  const chip: HomeCompareMark | null =
    d.compare === 'differs'
      ? { tone: 'warn', label: w.device.differsChip(Math.max(1, differing)) }
      : d.compare === 'matches'
        ? { tone: 'ok', label: w.device.matchesChip }
        : d.compare === 'matches_again'
          ? { tone: 'ok', label: w.device.matchesAgainChip }
          : null;
  const byId = new Map(page.values.map((v) => [v.id, v]));
  const groups = page.groups.map(
    (g): HomeValueGroupView => ({
      group: g.group,
      title: formatValueGroup(g.group, o.locale),
      count: w.device.valuesCount(g.values.length),
      rows: g.values.flatMap((id) => {
        const v = byId.get(id);
        return v
          ? [
              {
                id: v.id,
                name: v.name,
                value: formatHomeReading(v.reading, o.locale),
                differs: v.compare === 'differs' ? w.device.differsFromHa : null,
              },
            ]
          : [];
      }),
    }),
  );
  const columns: HomeValueGroupView[][] = groups.length
    ? [groups.slice(0, 1), groups.slice(1, 3), groups.slice(3)].filter((c) => c.length > 0)
    : [];
  const c = page.comparison;
  return {
    name: d.name,
    place: [d.roomName, formatHomeKind(d.kind, o.locale)].filter(Boolean).join(' · '),
    maker: formatHomeMaker(d.maker, o.locale),
    makerKey: d.maker,
    brand: d.brand ?? defaultBrandForMaker(d.maker),
    chip,
    tiles: groups.length ? [] : page.values.map((v) => valueTile(v, o)),
    columns,
    source: homeSourceView(page.source, page.values, o, ctx?.switching ?? false),
    comparison: c
      ? {
          subtitle: fill(w.device.comparedSubtitle, { entities: homeList(c.entities, o.locale) }),
          entities: homeList(c.entities, o.locale),
          now: {
            text:
              c.matchNow >= c.of
                ? w.device.allMatch(c.of)
                : fill(w.device.someMatch, { match: c.matchNow, of: c.of }),
            ok: c.matchNow >= c.of,
          },
          week: {
            text:
              c.week.differed === 0
                ? fill(w.device.weekNone, { readings: formatHomeCount(c.week.readings, o.locale) })
                : fill(w.device.weekSome, {
                    readings: formatHomeCount(c.week.readings, o.locale),
                    differed: c.week.differed,
                  }),
            since: fill(w.device.weekSince, { when: homeMoment(c.week.since, o) }),
          },
        }
      : null,
    chart: page.chart.flatMap((id) => {
      const v = byId.get(id);
      return v && v.reading?.kind === 'number' ? [{ id, name: v.name }] : [];
    }),
    setItHere: setItHere(page, o, ctx),
  };
}

function setItHere(
  page: DevicePage,
  o: HomeViewOptions,
  ctx: HomeControlContext | undefined,
): HomeDevicePageView['setItHere'] {
  if (!ctx) return null;
  const d = page.device;
  const rows = homeValueControlRows(page.values, d, ctx, { ...o, withRange: true, withLastSet: true });
  if (!rows.length) return null;
  return { title: words(o).control.setItHere, sub: homeSetItHereSub(d.kind, o), rows };
}

/** The car charger's controls on Energy, from its own page: Charging, and the current with its range. */
export function homeChargerControls(
  page: DevicePage,
  ctx: HomeControlContext,
  o: HomeViewOptions = {},
): HomeValueControlRowView[] {
  return homeValueControlRows(page.values, page.device, ctx, { ...o, withRange: true });
}

/* Energy ------------------------------------------------------------------------------------------------------- */

export interface HomeEnergyView {
  tiles: HomeTileView[];
  chartNote: string;
  batteryLowest: string | null;
  victron: { sub: string; rows: HomeValueRowView[]; controls: HomeValueControlRowView[] } | null;
  charger: { sub: string; chip: string; line: string; last: string | null; watts: string } | null;
  shellys: {
    sub: string;
    rows: { id: string; name: string; room: string | null; watts: string; off: boolean }[];
  };
  readGently: string;
}

export function homeEnergyView(
  energy: Energy,
  places: { victron?: string | null; charger?: string | null } = {},
  o: HomeViewOptions = {},
  ctx?: HomeControlContext,
): HomeEnergyView {
  const w = words(o).energy;
  const every = (maker: Maker) => energy.readEvery.find((r) => r.maker === maker)?.seconds ?? null;
  const n = energy.now;
  const tiles: HomeTileView[] = [
    {
      id: 'sun',
      label: w.sun,
      figure: kwFigure(n.sun, o),
      sub: fill(w.today, { kwh: formatHomeKwh(energy.today.sun, o.locale) }),
      to: null,
    },
  ];
  if (n.battery)
    tiles.push({
      id: 'battery',
      label: w.battery,
      figure: { value: formatHomeNumber(Math.round(n.battery.percent), 0, o.locale), unit: '%', word: false },
      sub: batteryWords(n.battery.watts, o),
      to: null,
    });
  tiles.push(
    {
      id: 'grid',
      label: w.grid,
      figure: kwFigure(Math.abs(n.grid), o),
      sub: fill(n.grid >= 0 ? w.gridFrom : w.gridTo, { kwh: formatHomeKwh(energy.today.grid, o.locale) }),
      to: null,
    },
    {
      id: 'using',
      label: w.using,
      figure: kwFigure(n.using, o),
      sub: fill(w.today, { kwh: formatHomeKwh(energy.today.using, o.locale) }),
      to: null,
    },
  );
  const victronEvery = every('victron');
  const readEvery = (s: number | null) => (s === null ? null : fill(w.readEvery, { seconds: s }));
  const chargerEvery = every('charger');
  const watts = energy.charger?.watts ?? 0;
  return {
    tiles,
    chartNote:
      victronEvery === null ? w.chartNoteShort : fill(w.chartNote, { minutes: 15, seconds: victronEvery }),
    batteryLowest: energy.batteryLowest
      ? fill(w.batteryLowest, {
          percent: formatHomePercent(energy.batteryLowest.percent, o.locale),
          when: homeSince(energy.batteryLowest.at, o),
        })
      : null,
    victron: energy.victron
      ? {
          sub: [
            places.victron,
            words(o).device.valuesCount(energy.victron.values.length),
            readEvery(victronEvery),
          ]
            .filter(Boolean)
            .join(' · '),
          rows: energy.victron.values
            .filter((v) => !(ctx?.switching && v.writable))
            .map((v) => ({
              id: v.id,
              name: v.name,
              value: formatHomeReading(v.reading, o.locale),
              differs: v.compare === 'differs' ? words(o).device.differsFromHa : null,
            })),
          controls: ctx
            ? homeValueControlRows(
                energy.victron.values,
                {
                  id: energy.victron.device,
                  name: formatHomeMaker('victron', o.locale),
                  kind: 'energy',
                  maker: 'victron',
                },
                ctx,
                o,
              )
            : [],
        }
      : null,
    charger: energy.charger
      ? {
          sub: [places.charger, readEvery(chargerEvery)].filter(Boolean).join(' · ') || w.chargerTitle,
          chip: formatHomeReading({ kind: 'state', state: energy.charger.state }, o.locale),
          line: watts > 0 ? w.charging : w.notCharging,
          last: energy.charger.lastCharge
            ? fill(w.lastCharge, {
                when: homeSince(energy.charger.lastCharge.ended, o),
                kwh: formatHomeKwh(energy.charger.lastCharge.kWh, o.locale),
              })
            : null,
          watts: formatHomeWatts(watts, o.locale),
        }
      : null,
    shellys: {
      sub: w.shellysSub(energy.shellys.length),
      rows: energy.shellys.map((s) => ({
        id: s.device,
        name: s.name,
        room: s.room,
        watts: formatHomeWatts(s.watts, o.locale),
        off: Math.round(s.watts) === 0,
      })),
    },
    readGently: fill(ctx?.switching ? w.readGentlySwitching : w.readGently, {
      list: homeList(
        energy.readEvery.map((r) =>
          fill(w.readGentlyItem, { what: w.readGentlyWhat[r.maker], seconds: r.seconds }),
        ),
        o.locale,
      ),
    }),
  };
}

/* Compare ------------------------------------------------------------------------------------------------------ */

export interface HomeCompareDayView {
  day: string;
  label: string;
  state: CompareDay['state'];
  /** “All matched”, “1 was Home”, “3 to explain”; empty for a day still to come. */
  text: string;
}

export interface HomeDifferenceView {
  id: string;
  device: string;
  name: string;
  /** “Garden · KNX 4/3/1 · Since 09:14”. */
  sub: string;
  home: string;
  homeAssistant: string;
  /** An owner already said Home was right. */
  settled: boolean;
  settledBy: string | null;
}

export interface HomeCompareView {
  title: string;
  note: string;
  days: HomeCompareDayView[];
  match: string;
  matchOf: string;
  differ: string | null;
  toExplain: string | null;
  differences: HomeDifferenceView[];
  rules: { what: string; within: string }[];
}

export function homeCompareDayView(day: CompareDay, o: HomeViewOptions = {}): HomeCompareDayView {
  const w = words(o).compare;
  // Noon of the day, so the weekday is the day's in any zone.
  const label = new Intl.DateTimeFormat(loc(o), { weekday: 'short', day: 'numeric', timeZone: 'UTC' }).format(
    new Date(`${day.day}T12:00:00Z`),
  );
  const text =
    day.state === 'clean'
      ? day.homeWasRight > 0
        ? w.dayHomeWasRight(day.homeWasRight)
        : w.dayAllMatched
      : day.state === 'today'
        ? day.toExplain > 0
          ? w.dayToExplain(day.toExplain)
          : w.dayNothingYet
        : day.state === 'not_clean'
          ? w.dayNotClean
          : '';
  return { day: day.day, label, state: day.state, text };
}

export function homeDifferenceView(d: Difference, o: HomeViewOptions = {}): HomeDifferenceView {
  const w = words(o).compare;
  const when = d.until
    ? fill(w.span, { from: homeClock(d.since, o), to: homeClock(d.until, o) })
    : fill(w.since, { when: homeSince(d.since, o) });
  return {
    id: d.id,
    device: d.device,
    name: d.name,
    sub: [d.place, homeWhereFrom(d, o.locale), when].filter(Boolean).join(' · '),
    home: formatHomeReading(d.home, o.locale),
    homeAssistant: formatHomeReading(d.homeAssistant, o.locale),
    settled: d.homeWasRight !== null,
    settledBy: d.homeWasRight?.by ?? null,
  };
}

export function homeSameWhenRows(
  same: SameWhen,
  o: HomeViewOptions = {},
): { what: string; within: string }[] {
  const w = words(o).compare;
  return [
    {
      what: w.sameTemperature,
      within: fill(w.within, { value: `${formatHomeNumber(same.temperature.within, 1, o.locale)} °C` }),
    },
    {
      what: w.sameHumidity,
      within: fill(w.within, { value: formatHomePercent(same.humidity.within, o.locale) }),
    },
    {
      what: w.samePower,
      within: fill(w.withinPower, {
        percent: formatHomePercent(same.power.withinPercent, o.locale),
        watts: formatHomeWatts(same.power.orWatts, o.locale),
      }),
    },
    {
      what: w.samePositions,
      within: fill(w.within, { value: formatHomePercent(same.positions.within, o.locale) }),
    },
    { what: w.sameStates, within: fill(w.withinStates, { seconds: same.states.within }) },
  ];
}

export function homeCompareView(compare: Compare, o: HomeViewOptions = {}): HomeCompareView {
  const w = words(o).compare;
  const today = compare.week.find((d) => d.state === 'today');
  const toExplain = today?.toExplain ?? 0;
  return {
    title: compare.check.ended
      ? w.ended
      : fill(w.dayOfWeek, { day: compare.check.day, total: compare.week.length }),
    note: fill(w.weekNote, { total: formatHomeNumber(compare.values.total, 0, o.locale) }),
    days: compare.week.map((d) => homeCompareDayView(d, o)),
    match: formatHomeNumber(compare.values.match, 0, o.locale),
    matchOf: w.matchNow(compare.values.total),
    differ: compare.values.differ > 0 ? w.differNow(compare.values.differ) : null,
    toExplain: toExplain > 0 ? w.toExplain(toExplain) : null,
    differences: compare.differences.map((d) => homeDifferenceView(d, o)),
    rules: homeSameWhenRows(compare.sameWhen, o),
  };
}

/* Charts ------------------------------------------------------------------------------------------------------- */

export interface HomeChartScale {
  min: number;
  max: number;
  ticks: number[];
}

/** A tidy axis over values: whole steps of 1, 2, 2.5 or 5 times a power of ten, four or five of them. */
export function homeChartScale(values: readonly (number | null)[], floor?: number): HomeChartScale {
  const xs = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
  let lo = xs.length ? Math.min(...xs) : 0;
  let hi = xs.length ? Math.max(...xs) : 1;
  if (floor !== undefined) lo = Math.min(lo, floor);
  if (hi - lo < 1e-9) {
    hi += 1;
    lo -= floor !== undefined && lo - 1 < floor ? 0 : 1;
  }
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = ([1, 2, 2.5, 5, 10].find((m) => m * mag >= raw) ?? 10) * mag;
  const min = Math.floor(lo / step) * step;
  const max = Math.ceil(hi / step) * step;
  const ticks: number[] = [];
  for (let v = min; v <= max + step / 2; v += step) ticks.push(Number(v.toFixed(6)));
  return { min, max, ticks };
}

export interface HomeChartDay {
  /** Points a whole day has at the answer's step. */
  points: number;
  /** The time axis's words: 00:00, 06:00, 12:00, 18:00, 24:00. */
  timeTicks: { index: number; label: string }[];
  /** A point's time (`14:30`). */
  pointLabel: (index: number) => string;
  /** The newest point read, where the “now” mark stands; -1 before any. */
  now: number;
}

/** The day a `history` answer covers, for a chart's time axis. */
export function homeChartDay(history: History): HomeChartDay {
  const points = Math.max(1, Math.round(86_400 / history.step));
  const perHour = 3_600 / history.step;
  const hhmm = (minutes: number) =>
    `${String(Math.floor(minutes / 60) % 25).padStart(2, '0')}:${String(Math.round(minutes % 60)).padStart(2, '0')}`;
  let now = -1;
  for (const s of history.series)
    for (let i = s.home.length - 1; i > now; i--)
      if (s.home[i] != null) {
        now = i;
        break;
      }
  return {
    points,
    timeTicks: [0, 6, 12, 18, 24].map((h) => ({ index: Math.round(h * perHour), label: hhmm(h * 60) })),
    pointLabel: (index) => hhmm((index * history.step) / 60),
    now,
  };
}

/* Settings → This Whombat → Whombat Home: the Home box's own rows ---------------------------------------------- */

export interface HomeBoxSettingsRowsView {
  reads: string;
  readsNote: string;
  /** Which channel and how its updates stand: “Production updates. Up to date. …” (HOM-109). */
  updates: string;
  /** How its updates stand, without the channel: beside the owner's choice of channel. */
  updatesState: string;
  /** The channel the Home box takes its updates from: Production (`stable`) or Beta (`beta`). */
  channel: 'stable' | 'beta';
  backups: string;
  backupLast: string;
  wallScreens: string;
  wallScreensNote: string;
}

export function homeBoxSettingsRows(
  settings: HomeBoxSettings,
  o: HomeViewOptions = {},
  /** The Home box switches (1.2): the rows say so. */
  switching = false,
): HomeBoxSettingsRowsView {
  const w = words(o).box;
  const reads = settings.reads.flatMap((r) => {
    switch (r.maker) {
      case 'knx':
        return [w.readsKnx];
      case 'shelly':
        return [w.readsShelly(r.devices)];
      case 'victron':
        return [w.readsVictron(r.devices)];
      case 'menerga':
        return [w.readsMenerga(r.devices)];
      case 'charger':
        return [w.readsCharger(r.devices)];
      default:
        return [];
    }
  });
  const u = settings.updates;
  const last = settings.backups.last;
  const updatesState =
    u.state === 'available' && u.available
      ? fill(w.updateAvailable, { version: u.available })
      : u.state === 'installing'
        ? w.updateInstalling
        : u.state === 'went_back'
          ? w.updateWentBack
          : w.upToDate;
  return {
    reads: reads.length ? `${homeList(reads, o.locale)}.` : '',
    readsNote: switching ? w.readsNoteSwitching : w.readsNote,
    updates: `${u.channel === 'beta' ? w.updatesFromBeta : w.updatesFromStable} ${updatesState}`,
    updatesState,
    channel: u.channel,
    backups: w.backupsText,
    backupLast: last
      ? fill(w.backupLast, { when: homeSince(last.at, o), size: formatHomeBytes(last.bytes, o.locale) })
      : w.backupNone,
    wallScreens: w.wallScreensText,
    wallScreensNote: switching ? w.wallScreensNoteSwitching : w.wallScreensNote,
  };
}

/** The owner's choice of update channel in the Updates row (HOM-109): Production (`stable`) or Beta (`beta`). */
export interface HomeBoxChannelChoiceView {
  label: string;
  options: readonly { value: 'stable' | 'beta'; label: string }[];
  /** Moving to Production never installs an older version. */
  note: string;
  switched: (channel: 'stable' | 'beta') => string;
  failed: string;
}

export function homeBoxChannelChoice(o: HomeViewOptions = {}): HomeBoxChannelChoiceView {
  const w = words(o).box;
  return {
    label: w.channelLabel,
    options: [
      { value: 'stable', label: w.channelStable },
      { value: 'beta', label: w.channelBeta },
    ],
    note: w.channelNote,
    switched: (channel) => (channel === 'beta' ? w.channelSwitchedBeta : w.channelSwitchedStable),
    failed: w.channelFailed,
  };
}
