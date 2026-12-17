/**
 * Home's dashboards (Home API 2.14; docs/decisions/home.md HOM-252, docs/design-handoff/home-dashboards/): what each
 * page and section of a dashboard shows, from the Home box's `dashboard` answer kept current by live readings. Pure and
 * shared, so the web and the phone draw one dashboard the same way; the apps only lay it out. A reference that is gone
 * (`missing`, or a value the answer doesn't carry) is skipped, never drawn half, and so is a placeholder light an earlier
 * copy from Home Assistant left (`move-<hex>`). From 2.15 an answer resolves one page (HOM-267): `dashResolves` says
 * whether the one at hand is the page's. A dashboard is drawn in Whombat Home's own look (HOM-287): the date line under
 * the title, tabs, bands of tiles, sentence-case headings, Rooms' room cards and the room page's cards of rows.
 */
import { formatLocaleOf } from '@whombat/core/i18n';
import type { Overview, Reading, RoomFact } from '@whombat/home-api';
import {
  DASHBOARD_PAGE_LIGHTS_MAX,
  DASHBOARD_PAGE_LIGHTS_MAX_2_15,
  DASHBOARD_PAGES_MAX,
  DASHBOARD_WHOLE_PAGES_MAX,
  type DashboardChip,
  type DashboardLight,
  type DashboardPage,
  type DashboardSection,
  type DashboardSummary,
  type DashboardsList,
  type DashboardValue,
  type DashboardView,
  dashboardLightsOffWhere,
  dashboardRefs,
  deviceOfValue,
  HOME_DASHBOARD_LIGHTS_MINOR,
  HOME_DASHBOARD_PAGES_MINOR,
  HOME_DASHBOARDS_MAX,
  HOME_DASHBOARDS_MINOR,
  HOME_PERSONAL_DASHBOARDS_MAX,
  type HomeApiVersion,
  type HomeRole,
  isMoveDashboardValue,
  type LightsOffOutput,
  type LightsWhere,
} from '@whombat/home-api/v2';
import { homeControlChannel as dashChannel } from '../homeBox/control';
import { formatHomeNumber, formatHomeReading, formatHomeStateWord } from '../homeBox/format';
import { type HomeRoomDial, homeRoomDial } from '../homeBox/roomCards';
import { type HomeSceneOutcome, homeSceneLine } from '../homeBox/rules';
import { type HomeFactView, roomFactView } from '../homeBox/views';
import type { HomeViewOptions } from '../homeBox/when';
import { formatHomePercent } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_BOX_WORDS } from '../i18n/messages/homeBox';
import { HOME_DASHBOARDS_WORDS } from '../i18n/messages/homeDashboards';
import { DASH_LAYOUT_KINDS, type DashWidgetSection } from './dashboardWidgets';

/** Whether a Home box keeps dashboards: Home API 2.14 on. */
export function homeDashboardsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DASHBOARDS_MINOR;
}

/** Whether a Home box answers a dashboard one page at a time (Home API 2.15 on); below it every page comes at once. */
export function homeDashboardPagesSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DASHBOARD_PAGES_MINOR;
}

/**
 * Whether a Home box speaks Home API 2.16's dashboards: every dashboard in the list, a page of up to 96 lights each
 * answered with its level on its row, and the “All off” chip (HOM-269).
 */
export function homeDashboardLightsSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_DASHBOARD_LIGHTS_MINOR;
}

/** The most lights one `lights` section may name on this Home box: 96 from 2.16, 48 before. */
export function dashLightsMax(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): number {
  return homeDashboardLightsSpoken(api) ? DASHBOARD_PAGE_LIGHTS_MAX : DASHBOARD_PAGE_LIGHTS_MAX_2_15;
}

/** The most pages a dashboard may have on this Home box: 2.14 keeps a whole dashboard to fewer. */
export function dashPagesMax(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): number {
  return homeDashboardPagesSpoken(api) ? DASHBOARD_PAGES_MAX : DASHBOARD_WHOLE_PAGES_MAX;
}

export function homeDashboardWords(locale?: string | null) {
  return clientTree(locale, HOME_DASHBOARDS_WORDS);
}
export type HomeDashboardWords = ReturnType<typeof homeDashboardWords>;

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/* Figures -------------------------------------------------------------------------------------------------------- */

/** A reading as a big figure with a small unit beside it (`21.8` `°C`), or a word (`Open`) with no unit. */
export interface DashFigure {
  figure: string;
  unit: string | null;
  /** The whole, as one line: `21.8 °C`, `Open`. */
  text: string;
}

/** A reading as the dashboard draws it: one decimal for °C and kW, whole percents, words for everything else. */
export function dashFigure(reading: Reading | null, locale?: string | null): DashFigure {
  const w = homeDashboardWords(locale);
  if (reading === null) return { figure: '–', unit: null, text: w.values.unknown };
  if (reading.kind === 'number') {
    const v = reading.value;
    switch (reading.unit) {
      case '°C':
        return split(formatHomeNumber(v, 1, locale), '°C');
      case '%':
        return split(formatHomeNumber(Math.round(v), 0, locale), '%');
      case 'W':
        return Math.abs(v) >= 1000
          ? split(formatHomeNumber(v / 1000, 1, locale), 'kW')
          : split(formatHomeNumber(Math.round(v), 0, locale), 'W');
      case 'kWh':
        return split(formatHomeNumber(v, 1, locale), 'kWh');
      case 'm/s':
        return split(formatHomeNumber(Math.round(v), 0, locale), 'm/s');
      default: {
        const text = formatHomeReading(reading, locale);
        const at = text.lastIndexOf(' ');
        return at > 0 ? { figure: text.slice(0, at), unit: text.slice(at + 1), text } : split(text, null);
      }
    }
  }
  const text = formatHomeReading(reading, locale);
  return { figure: text, unit: null, text };
}

function split(figure: string, unit: string | null): DashFigure {
  return { figure, unit, text: unit ? `${figure} ${unit}` : figure };
}

/* The date line -------------------------------------------------------------------------------------------------- */

/** The date the line under a dashboard's title starts with: “Saturday 12 December”, Dutch “zaterdag 12 december”. */
export function dashDate(o: HomeViewOptions): string {
  const at = o.now ?? new Date();
  const tz = o.timeZone ? { timeZone: o.timeZone } : {};
  const loc = formatLocaleOf(o.locale);
  const weekday = new Intl.DateTimeFormat(loc, { weekday: 'long', ...tz }).format(at);
  const day = new Intl.DateTimeFormat(loc, { day: 'numeric', month: 'long', ...tz }).format(at);
  return `${weekday} ${day}`;
}

/* Lights --------------------------------------------------------------------------------------------------------- */

/** A value a control sets: its device and the value's own word there. */
export interface DashTarget {
  device: string;
  control: string;
  value: string;
}

function targetOf(v: DashboardValue): DashTarget | null {
  if (!v.control) return null;
  return { device: deviceOfValue(v.value), control: v.control.word, value: v.value };
}

export { dashChannel };

/** Whether two values are one channel of one device. */
export function dashSameChannel(a: string, b: string): boolean {
  return deviceOfValue(a) === deviceOfValue(b) && dashChannel(a) === dashChannel(b);
}

/** What `dashLightPart` reads of a value beside its id: its device's kind and the control that sets it, if any. */
export interface DashLightPartOf {
  deviceKind: string;
  control: { range: { kind: string; unit?: string } } | null;
}

/**
 * Which half of a light a value is: its switch (`on`, `on-2`) or its level (`level`, `brightness-2`), by the Home box's
 * word for it, or else by its control where the answer lists it. Anything else on the device (a battery's percentage,
 * a colour temperature set in percent) is neither.
 */
export function dashLightPart(value: string, listed?: DashLightPartOf | null): 'switch' | 'level' | null {
  const word = /^[a-z]+/.exec(value.slice(value.indexOf('.') + 1))?.[0];
  if (word === 'on') return 'switch';
  if (word === 'level' || word === 'brightness') return 'level';
  // The Home box's word for a light's colour and colour temperature: never a half, whatever its range.
  if (word === 'color' || word === 'colour') return null;
  if (listed?.deviceKind !== 'light' || !listed.control) return null;
  const range = listed.control.range;
  return range.kind === 'on' ? 'switch' : range.kind === 'number' && range.unit === '%' ? 'level' : null;
}

/** One light: one channel of its device, with its switch and, where it dims, its level. */
export interface DashLightView {
  /** The light's own id: its row's value, else its switch's, else the value that names it. */
  key: string;
  name: string;
  /** Its room's name, where the light lists the room (All lights). */
  room: string | null;
  on: boolean;
  /** Its brightness 0–100 while it dims; null for a light that only switches. */
  level: number | null;
  dimmable: boolean;
  switch: DashTarget | null;
  dim: DashTarget | null;
  /** “On · 80 %”, “On”, “Off”. */
  state: string;
}

const isSwitch = (v: DashboardValue) =>
  v.control?.range.kind === 'on' || (!v.control && v.reading?.kind === 'on');
const isLevel = (v: DashboardValue) =>
  v.control?.range.kind === 'number' && v.control.range.unit === '%' && v.deviceKind === 'light';

/** Whether the answer lists `value` as gone: a light named by it is skipped, never drawn by another value beside it. */
function goneValue(view: DashboardView, value: string): boolean {
  return view.missing.some((m) => m.kind === 'value' && m.value === value);
}

const outsideLightsOf = new WeakMap<DashboardView, ReadonlySet<string>>();

/**
 * The values the dashboard names outside its `lights` sections. The answer carries them for those sections, so one of
 * them beside a light says nothing about which light's it is.
 */
function valuesOutsideLights(view: DashboardView): ReadonlySet<string> {
  let out = outsideLightsOf.get(view);
  if (!out) {
    out = new Set(dashboardRefs(view.dashboard.pages).others);
    outsideLightsOf.set(view, out);
  }
  return out;
}

/**
 * The one light of `device` in an answer that doesn't say which switch and which level are one light's (below Home
 * API 2.16 each light a section names comes as two values): its switch, its level and its row, but only where nothing
 * else can be meant. The device shows the answer one light, at most one switch and one level, all of one
 * channel. A device with several channels gets null, and each of its values goes by itself: the names of a bridge's
 * endpoints don't say which level is which switch's (`on`, `on-ep2` and the second one's `brightness`). A light named
 * by its level has no switch, so a switch beside it is another's.
 */
function soleLight(
  view: DashboardView,
  device: string,
): { switch: string | null; level: string | null; row: DashboardLight | null } | null {
  const parts = new Map<string, 'switch' | 'level'>();
  for (const v of view.values) {
    if (deviceOfValue(v.value) !== device) continue;
    const part = dashLightPart(v.value, v);
    if (part) parts.set(v.value, part);
  }
  const rows = view.lights.filter((l) => deviceOfValue(l.value) === device);
  for (const row of rows) {
    if (!parts.has(row.value)) parts.set(row.value, dashLightPart(row.value) ?? 'switch');
    if (row.level) parts.set(row.level.value, 'level');
  }
  const ids = [...parts.keys()];
  const switches = ids.filter((id) => parts.get(id) === 'switch');
  const levels = ids.filter((id) => parts.get(id) === 'level');
  if (rows.length > 1 || switches.length > 1 || levels.length > 1) return null;
  if (new Set(ids.map(dashChannel)).size > 1) return null;
  const row = rows[0] ?? null;
  if (row && parts.get(row.value) === 'level' && switches.length > 0) return null;
  return { switch: switches[0] ?? null, level: levels[0] ?? null, row };
}

/**
 * A light named by its switch or its level. From Home API 2.16 a light a `lights` section names is its own row, which
 * names its switch and level exactly: it is found by either id and by nothing else. Below 2.16 the answer carries the
 * light's other half beside it, which is taken only where the device leaves no doubt (`soleLight`). Null when the
 * answer lists it as gone, or has nothing of it.
 */
export function dashLight(
  view: DashboardView,
  valueId: string,
  o: HomeViewOptions,
  withRoom = false,
): DashLightView | null {
  // A placeholder light an earlier copy from Home Assistant left (`move-<hex>`) counts as missing (decision 32).
  if (goneValue(view, valueId) || isMoveDashboardValue(valueId)) return null;
  const row =
    view.lights.find((l) => dashLightRowCarries(l) && l.value === valueId) ??
    view.lights.find((l) => dashLightRowCarries(l) && l.level?.value === valueId);
  if (row) return rowLight(view, row, o, withRoom);
  return answerLight(
    view,
    valueId,
    view.lights.find((l) => l.value === valueId),
    o,
    withRoom,
  );
}

/**
 * A light the answer gives no row with its level: below 2.16 any, from 2.16 a light of a room or of All lights. It is
 * drawn by its own value and its row, with its other half only where that is sure: from 2.16 the answer carries no
 * light's halves, only what the page names for itself, so it never pairs one.
 */
function answerLight(
  view: DashboardView,
  valueId: string,
  row: DashboardLight | undefined,
  o: HomeViewOptions,
  withRoom: boolean,
): DashLightView | null {
  const device = deviceOfValue(valueId);
  const channel = dashChannel(valueId);
  const named = view.values.find((v) => v.value === valueId);
  const sole = soleLight(view, device);
  const outside = valuesOutsideLights(view);
  // Another value is this light's only on a device with one light, of its channel, and not named for itself elsewhere.
  const ofIt = (id: string | null | undefined): string | null =>
    id && id !== valueId && sole && dashChannel(id) === channel && !outside.has(id) ? id : null;
  const answerValue = (id: string | null) => (id ? (view.values.find((v) => v.value === id) ?? null) : null);
  const listed = row ?? (sole?.row && ofIt(sole.row.value) ? sole.row : undefined);
  if (!named && !listed) return null;
  // Only a light is one: a value the Home box doesn't list as a light, of a device it no longer counts one (it became a
  // socket's power, say), is left out as a value that is gone is, never drawn or switched as a light.
  if (!listed && named?.deviceKind !== 'light') return null;
  const half = (is: (v: DashboardValue) => boolean, other: string | null | undefined) => {
    if (named && is(named)) return named;
    const v = answerValue(ofIt(other));
    return v && is(v) ? v : null;
  };
  const sw = half(isSwitch, sole?.switch);
  const lvl = half(isLevel, sole?.level);
  // The Home box lists a light by its level only when it has no switch. One named by a level it doesn't list that way
  // has a switch the answer doesn't tie to it: never drawn by its level alone, which may remember a brightness while off.
  if (!listed && !sw && named && dashLightPart(named.value, named) === 'level') return null;
  // A light the Home box lists by its level has no switch: it is switched by that level, to 100 and 0.
  const listedLevel =
    listed !== undefined &&
    (listed.value === lvl?.value ||
      dashLightPart(
        listed.value,
        view.values.find((v) => v.value === listed.value),
      ) === 'level');
  const listedTarget = listed
    ? { device, control: listed.value.slice(device.length + 1), value: listed.value }
    : null;
  const level = lvl?.reading?.kind === 'number' ? Math.round(lvl.reading.value) : null;
  // The Home box names a light by its switch where it has one, and then only the switch says it is on: a level it
  // remembers while off never does. Only a light named by its level follows it.
  const on =
    sw?.reading?.kind === 'on'
      ? sw.reading.on
      : listed && dashLightPart(listed.value) !== 'level'
        ? listed.on
        : level !== null
          ? level > 0
          : (listed?.on ?? false);
  const w = homeDashboardWords(o.locale).values;
  const dimmable = lvl !== null && lvl.control !== null;
  const state = on
    ? dimmable && level !== null && level > 0
      ? fill(w.onPct, { p: formatHomePercent(level, o.locale) })
      : w.on
    : w.off;
  const roomId = named?.room ?? listed?.room ?? null;
  const own = named ?? sw ?? lvl;
  // The Home box names each light of a device with several; without its row, the device's name and the value's.
  const several =
    view.lights.some((l) => deviceOfValue(l.value) === device && dashChannel(l.value) !== channel) ||
    view.values.some(
      (v) => deviceOfValue(v.value) === device && dashChannel(v.value) !== channel && dashLightPart(v.value),
    );
  return {
    // One light, however the section names it: by its row, else by its switch, else by the value itself.
    key: listed?.value ?? sw?.value ?? valueId,
    name: listed?.name ?? (own ? (several ? `${own.deviceName} · ${own.name}` : own.deviceName) : device),
    room: withRoom && roomId ? (view.rooms.find((r) => r.room === roomId)?.name ?? null) : null,
    on,
    level: dimmable ? (on ? (level ?? 100) : 0) : null,
    dimmable,
    // A light the answer lists only by its switch (every light on, for All lights) still switches by that value, and
    // one it lists only by its level by that level.
    switch: sw ? targetOf(sw) : listedLevel ? null : listedTarget,
    dim: lvl ? targetOf(lvl) : listedLevel ? listedTarget : null,
    state,
  };
}

/** Whether a light's row carries what draws and controls it (Home API 2.16: a light a `lights` section names). */
export function dashLightRowCarries(l: DashboardLight): boolean {
  return l.control !== undefined || l.level !== undefined;
}

const targetOfValue = (value: string): DashTarget => {
  const device = deviceOfValue(value);
  return { device, control: value.slice(device.length + 1), value };
};

/**
 * A light from its 2.16 row: named by its switch, or by its level when it has none (then switched by that level, to
 * 100 and 0); its level drawn as a dimmer only where it is set here, and nothing set where the row says it is only read.
 */
function rowLight(
  view: DashboardView,
  row: DashboardLight,
  o: HomeViewOptions,
  withRoom: boolean,
): DashLightView {
  const level = row.level ?? null;
  const byLevel = level !== null && level.value === row.value;
  const dimmable = level?.control === true;
  const percent = level?.percent != null ? Math.round(level.percent) : null;
  const w = homeDashboardWords(o.locale).values;
  const state = row.on
    ? dimmable && percent !== null && percent > 0
      ? fill(w.onPct, { p: formatHomePercent(percent, o.locale) })
      : w.on
    : w.off;
  return {
    key: row.value,
    name: row.name,
    room: withRoom && row.room ? (view.rooms.find((r) => r.room === row.room)?.name ?? null) : null,
    on: row.on,
    level: dimmable ? (row.on ? (percent ?? 100) : 0) : null,
    dimmable,
    switch: row.control !== false && !byLevel ? targetOfValue(row.value) : null,
    dim: dimmable && level ? targetOfValue(level.value) : null,
    state,
  };
}

/**
 * What switching a light on or off sends: true or false to its switch, or 100 and 0 to the level of a light that has
 * only a level, which the Home box refuses a true or false for. Null when it has neither.
 */
export function dashLightToggle(
  light: Pick<DashLightView, 'switch' | 'dim'>,
  on: boolean,
): { target: DashTarget; value: boolean | number } | null {
  if (light.switch) return { target: light.switch, value: on };
  if (light.dim) return { target: light.dim, value: on ? 100 : 0 };
  return null;
}

/** “All lights” for a section's lights: how many are on, and the average brightness of those on. */
export interface DashAllLightsView {
  on: number;
  all: number;
  /** The average level of the lights on that dim; null when none dims or none is on. */
  level: number | null;
  /** The row's value: the average level (“90 %”), else On or Off. */
  value: string;
  /** “2 of 6 on”, small under the value. */
  sub: string;
  lights: DashLightView[];
}

export function dashAllLights(lights: readonly DashLightView[], o: HomeViewOptions): DashAllLightsView {
  const w = homeDashboardWords(o.locale);
  const on = lights.filter((l) => l.on);
  const dimmed = on.filter((l) => l.dimmable && l.level !== null);
  const level =
    dimmed.length > 0 ? Math.round(dimmed.reduce((n, l) => n + (l.level ?? 0), 0) / dimmed.length) : null;
  return {
    on: on.length,
    all: lights.length,
    level,
    value: level !== null ? formatHomePercent(level, o.locale) : on.length > 0 ? w.values.on : w.values.off,
    sub: fill(w.room.allSub, { on: on.length, all: lights.length }),
    lights: [...lights],
  };
}

/* Sections ------------------------------------------------------------------------------------------------------- */

/**
 * An “All off” button (Home API 2.16): where it switches the lights off, how many are on there now, and what it asks
 * before it does. It shows only while one is on.
 */
export interface DashLightsOffView {
  where: LightsWhere;
  /** How many are on in the whole place; null while the home's count isn't known, and then it asks without a number. */
  on: number | null;
  /** The press's key, one per place: every All off of the place is busy while its lights go off. */
  press: string;
  ask: { title: string; text: string; yes: string; no: string };
}

/**
 * One figure of a band of tiles (decision 8), as Home's Rooms has them: the label in mono capitals, the figure with a
 * small unit, and one quiet line (“of 52 · 5 rooms”, a value's device and room). A tile with a `page` opens it.
 */
export interface DashTileView {
  /** The home's light count, distinct from a reading with a similar label. */
  lights?: true;
  key: string;
  label: string;
  figure: string;
  unit: string | null;
  sub: string | null;
  /** Spoken: the label and the figure. */
  spoken: string;
  page: string | null;
}

/** All off at the end of a figures band's heading (decision 9): “All off”, or “All off · {place}” for a floor or room. */
export interface DashAllOffView {
  key: string;
  label: string;
  spoken: string;
  off: DashLightsOffView;
}

/**
 * A room as Home's room card (decision 12): its name, its temperature, and up to five of Rooms' own facts (its lights
 * from the answer, kept current live; blinds, humidity, someone here, power and what stands out from the overview).
 */
export interface DashRoomCardView {
  /** No bulb when the room has no lights. */
  lightsOn: number | null;
  blindPosition?: number | undefined;
  room: string;
  name: string;
  page: string | null;
  /** `21.4 °C`; null without one. */
  temperature: string | null;
  facts: HomeFactView[];
  spoken: string;
}

export interface DashPageRowView {
  page: string;
  title: string;
  status: string | null;
  /** The status counts lights on: a bulb in the chart orange goes before it. */
  lit: boolean;
}

export interface DashReadingView {
  value: string;
  label: string;
  figure: DashFigure;
  /** Today's line under the figure, in `chart1` (decision 17). */
  chart: boolean;
}

export interface DashBlindView {
  key: string;
  name: string;
  state: string;
  closed: number | null;
  position: { min: number; max: number; step: number; target: DashTarget } | null;
  /** All the way open, as “1 of 2 open” counts it. */
  open: boolean;
  target: DashTarget | null;
  /** How the blind's value moves it: a closed percentage (0 open, 100 closed), open as true, or `up` and `down`. */
  kind: 'closed' | 'open' | 'move' | null;
  /** The blind's own Stop, of its own channel, when the answer has one. */
  stop: DashTarget | null;
}

export interface DashClimateView {
  /** The thermostat row's name: the temperature's device. */
  name: string;
  temperature: DashFigure | null;
  dial: HomeRoomDial | null;
  meta: string | null;
  setpoint: {
    value: number;
    text: string;
    min: number;
    max: number;
    step: number;
    target: DashTarget;
    name: string;
  } | null;
  /** The thermostat's modes as choices; null without a `mode`. */
  modes: { word: string; label: string; on: boolean }[] | null;
  mode: DashTarget | null;
}

export interface DashSwitchView {
  key: string;
  name: string;
  /** Its room's name, under the name; null when the answer doesn't name it. */
  room: string | null;
  state: string;
  control: { target: DashTarget; on: boolean; range: 'on' | 'open' } | null;
}

interface SectionBase {
  /** Stable within the page: its place and kind. */
  key: string;
  title: string | null;
  /** From Home API 2.38: when the widget shows; absent: always. The page decides; the edit mode shows every widget. */
  showWhen?: DashboardSection['showWhen'];
  width?: DashboardSection['width'];
}

export {
  DASH_LAYOUT_KINDS,
  DASH_WIDGET_KINDS,
  type DashWidgetKind,
  type DashWidgetSection,
  homeDashboardLayoutSpoken,
  homeDashboardWidgetsSpoken,
} from './dashboardWidgets';

export type DashSectionView =
  /** The date line under the title (decision 6): the date, outside and wind, and the mode as a quiet button. */
  | (SectionBase & { kind: 'greeting'; parts: string[]; mode: boolean; outside?: boolean })
  | (SectionBase & { kind: 'chips'; tiles: DashTileView[]; offs: DashAllOffView[] })
  | (SectionBase & { kind: 'people' })
  | (SectionBase & { kind: 'rooms'; style: 'tiles' | 'rows'; count: string; rooms: DashRoomCardView[] })
  | (SectionBase & { kind: 'pages'; rows: DashPageRowView[] })
  | (SectionBase & { kind: 'readings'; items: DashReadingView[] })
  | (SectionBase & {
      kind: 'lights';
      all: DashAllLightsView | null;
      lights: DashLightView[];
      /** “2 of 6 on”. */
      count: string;
      lit: boolean;
    })
  | (SectionBase & { kind: 'all_lights'; lights: DashLightView[]; sub: string | null })
  | (SectionBase & { kind: 'scenes'; scenes: { scene: string; name: string }[] })
  | (SectionBase & { kind: 'blinds'; blinds: DashBlindView[]; sub: string })
  | (SectionBase & { kind: 'climate'; climate: DashClimateView })
  | (SectionBase & { kind: 'switches'; items: DashSwitchView[] })
  | (SectionBase & { kind: 'energy' })
  | (SectionBase & { kind: 'charger' })
  | (SectionBase & { kind: 'note'; text: string })
  /**
   * From Home API 2.38, a widget its own card draws: the section as it is kept, there even when everything it names is
   * gone, so the card can say so and the edit mode can show it.
   */
  | (SectionBase & { kind: 'widget'; widget: DashWidgetSection });

/** What a page draws besides the answer: the home's lights now and its rooms (the overview's), the clock, the language. */
export interface DashPageInput {
  view: DashboardView;
  page: DashboardPage;
  /**
   * How many lights are on in the home, how many there are and in how many rooms they are on; null while unknown.
   */
  homeLights: { on: number; of: number; rooms?: number } | null;
  /** The overview's rooms, for Rooms' own facts on a room card; without it a card has what the answer carries. */
  overview?: Pick<Overview, 'floors'> | null;
  o: HomeViewOptions;
}

function valueIn(view: DashboardView, id: string | undefined): DashboardValue | null {
  if (id === undefined) return null;
  return view.values.find((v) => v.value === id) ?? null;
}

const roomName = (view: DashboardView, room: string | null): string | null =>
  room === null ? null : (view.rooms.find((r) => r.room === room)?.name ?? null);

/** A blind's state in words: Open, Closed, “20 % closed”. */
function blindState(v: DashboardValue, o: HomeViewOptions): string {
  const w = homeDashboardWords(o.locale).values;
  const r = v.reading;
  if (r?.kind === 'number') {
    if (r.value <= 0) return w.open;
    if (r.value >= 100) return w.closed;
    return fill(w.closedPct, { p: formatHomePercent(r.value, o.locale) });
  }
  if (r?.kind === 'open') return r.open ? w.open : w.closed;
  return dashFigure(r, o.locale).text;
}

function blindOpen(v: DashboardValue): boolean {
  const r = v.reading;
  return (r?.kind === 'number' && r.value <= 0) || (r?.kind === 'open' && r.open);
}

function switchView(
  view: DashboardView,
  id: string,
  label: string | undefined,
  o: HomeViewOptions,
): DashSwitchView | null {
  const v = valueIn(view, id);
  if (!v) return null;
  const w = homeDashboardWords(o.locale).values;
  const r = v.reading;
  let state = dashFigure(r, o.locale).text;
  if (r?.kind === 'state' && (r.state === 'locked' || r.state === 'unlocked'))
    state = r.state === 'locked' ? w.locked : w.unlocked;
  const range = v.control?.range.kind;
  const target = targetOf(v);
  const control =
    target && (range === 'on' || range === 'open')
      ? {
          target,
          range,
          on: r?.kind === 'on' ? r.on : r?.kind === 'open' ? r.open : false,
        }
      : null;
  return {
    key: v.value,
    name:
      label ??
      (v.name === v.deviceName || /^(on|state|open)$/i.test(v.name)
        ? v.deviceName
        : `${v.deviceName} · ${v.name}`),
    room: roomName(view, v.room),
    state,
    control,
  };
}

function climateView(
  view: DashboardView,
  s: Extract<DashboardSection, { kind: 'climate' }>,
  o: HomeViewOptions,
): DashClimateView {
  const w = homeDashboardWords(o.locale).room;
  const temp = valueIn(view, s.temperature);
  const floor = valueIn(view, s.floor);
  const hum = valueIn(view, s.humidity);
  const sp = valueIn(view, s.setpoint);
  const mode = valueIn(view, s.mode);
  const meta = [
    floor?.reading ? fill(w.floor, { floor: dashFigure(floor.reading, o.locale).text }) : null,
    hum?.reading ? fill(w.humidity, { hum: dashFigure(hum.reading, o.locale).text }) : null,
  ].filter((x): x is string => x !== null);
  const spTarget = sp ? targetOf(sp) : null;
  const spRange = sp?.control?.range.kind === 'number' ? sp.control.range : null;
  const spNow = sp?.reading?.kind === 'number' ? sp.reading.value : null;
  const modeRange = mode?.control?.range.kind === 'state' ? mode.control.range : null;
  const modeNow = mode?.reading?.kind === 'state' ? mode.reading.state : null;
  const word = (state: string) =>
    state === 'heat' || state === 'heating'
      ? w.heating
      : state === 'cool' || state === 'cooling'
        ? w.cooling
        : state === 'off'
          ? w.climOff
          : formatHomeStateWord(state, o.locale);
  return {
    name: temp?.deviceName ?? '',
    dial:
      temp?.reading?.kind === 'number' &&
      temp.reading.unit === '°C' &&
      spRange?.unit === '°C' &&
      spRange.max > spRange.min
        ? homeRoomDial(
            temp.reading.value,
            sp?.reading?.kind === 'number' && sp.reading.unit === '°C' ? spNow : null,
            spRange,
            null,
            o,
            spTarget && !sp?.reading ? { ...spTarget, range: spRange } : null,
          )
        : null,
    temperature: temp ? dashFigure(temp.reading, o.locale) : null,
    meta: meta.length > 0 ? meta.join(' · ').replace(/^./, (c) => c.toLocaleUpperCase()) : null,
    setpoint:
      spTarget && spRange && spNow !== null
        ? {
            value: spNow,
            text: dashFigure({ kind: 'number', value: spNow, unit: spRange.unit }, o.locale).text,
            min: spRange.min,
            max: spRange.max,
            step: spRange.step,
            target: spTarget,
            name: sp?.deviceName ?? '',
          }
        : null,
    modes: modeRange
      ? modeRange.states.map((state) => ({ word: state, label: word(state), on: state === modeNow }))
      : null,
    mode: mode ? targetOf(mode) : null,
  };
}

/** A reading run on after a name (“Front door closed”): numbers as they are, words in lower case. */
function afterName(v: DashboardValue, o: HomeViewOptions): string {
  const text = dashFigure(v.reading, o.locale).text;
  return v.reading?.kind === 'number' ? text : text.replace(/^./, (c) => c.toLocaleLowerCase());
}

/** A tile's own status value as one of the card's facts, by what it reads. */
function statusFact(v: DashboardValue, o: HomeViewOptions): HomeFactView {
  const r = v.reading;
  if (r?.kind === 'presence' && r.present) return roomFactView({ fact: 'someone_here', since: '' }, o);
  const icon: HomeFactView['icon'] =
    r?.kind === 'open'
      ? 'contact'
      : r?.kind === 'presence'
        ? 'someone'
        : r?.kind === 'number' && r.unit === 'W'
          ? 'power'
          : v.deviceKind === 'blind'
            ? 'blinds'
            : 'value';
  return {
    key: `out-${v.value}`,
    icon,
    text: `${v.deviceName} ${afterName(v, o)}`,
    tone: r?.kind === 'open' && r.open ? 'em' : null,
  };
}

/** The most facts a room card shows, as Rooms has them. */
const ROOM_FACTS_MAX = 5;

function roomCard(
  input: DashPageInput,
  t: Extract<DashboardSection, { kind: 'rooms' }>['rooms'][number],
  room: DashboardView['rooms'][number],
  page: string | null,
  overviewRoom: { temperature: number | null; facts: readonly RoomFact[] } | undefined,
): DashRoomCardView {
  const { view, o } = input;
  const temperature = valueIn(view, t.temperature);
  const humidity = valueIn(view, t.humidity);
  const status = valueIn(view, t.status);
  // The room's lights come from the answer, kept current live; Rooms' other facts from the overview.
  const facts: HomeFactView[] = [];
  if (room.lightsTotal > 0)
    facts.push(roomFactView({ fact: 'lights', on: room.lightsOn, of: room.lightsTotal }, o));
  for (const f of overviewRoom?.facts ?? []) if (f.fact !== 'lights') facts.push(roomFactView(f, o));
  if (humidity?.reading?.kind === 'number' && !facts.some((f) => f.icon === 'humidity'))
    facts.push(roomFactView({ fact: 'humidity', percent: humidity.reading.value }, o));
  if (status?.reading && !facts.some((f) => f.key === `out-${status.value}`)) {
    const fact = statusFact(status, o);
    if (!facts.some((f) => f.key === fact.key || (fact.icon === 'someone' && f.icon === 'someone')))
      facts.push(fact);
  }
  const temp = temperature
    ? dashFigure(temperature.reading, o.locale).text
    : overviewRoom?.temperature != null
      ? dashFigure({ kind: 'number', value: overviewRoom.temperature, unit: '°C' }, o.locale).text
      : null;
  const shown = facts.slice(0, ROOM_FACTS_MAX);
  return {
    room: t.room,
    name: room.name,
    page,
    temperature: temp,
    lightsOn: room.lightsTotal > 0 ? room.lightsOn : null,
    blindPosition: overviewRoom?.facts.find((f) => f.fact === 'blinds')?.closed,
    facts: shown,
    spoken: [room.name, temp, ...shown.map((f) => f.text)].filter(Boolean).join(', '),
  };
}

/** A page's sections, each with everything it draws; a section whose things are all gone is left out. */
export function dashSections(input: DashPageInput): DashSectionView[] {
  const { view, page, o } = input;
  const w = homeDashboardWords(o.locale);
  const pages = new Map(view.dashboard.pages.map((p) => [p.key, p]));
  const roomOf = new Map(view.rooms.map((r) => [r.room, r]));
  const overviewRooms = new Map(
    (input.overview?.floors ?? []).flatMap((f) => f.rooms.map((r) => [r.id, r] as const)),
  );
  const out: DashSectionView[] = [];
  page.sections.forEach((s, i) => {
    const base = {
      key: `${i}-${s.kind}`,
      title: s.title ?? null,
      ...(s.width ? { width: s.width } : {}),
      ...(s.showWhen ? { showWhen: s.showWhen } : {}),
    };
    switch (s.kind) {
      case 'greeting': {
        const temp = valueIn(view, s.temperature);
        const wind = valueIn(view, s.wind);
        const parts = [
          dashDate(o),
          temp?.reading ? fill(w.greeting.outside, { temp: dashFigure(temp.reading, o.locale).text }) : null,
          wind?.reading ? fill(w.greeting.wind, { wind: dashFigure(wind.reading, o.locale).text }) : null,
        ].filter((x): x is string => x !== null);
        out.push({
          ...base,
          kind: 'greeting',
          parts,
          mode: s.mode,
          ...(temp?.reading ? { outside: true } : {}),
        });
        return;
      }
      case 'chips': {
        const tiles: DashTileView[] = [];
        const offs: DashAllOffView[] = [];
        s.chips.forEach((c, j) => {
          if (c.kind === 'lights_off') {
            const off = allOff(input, c, j);
            if (off) offs.push(off);
            return;
          }
          const link = c.page && pages.has(c.page) ? c.page : null;
          if (c.kind === 'lights_on') {
            const n =
              input.homeLights?.on ??
              view.lights.filter((l) => l.on && !isMoveDashboardValue(l.value)).length;
            const of = input.homeLights?.of ?? null;
            const rooms = input.homeLights?.rooms;
            const figure = formatHomeNumber(n, 0, o.locale);
            tiles.push({
              key: `${j}-lights`,
              lights: true,
              label: w.chips.lightsOn,
              figure,
              unit: null,
              sub:
                of === null
                  ? null
                  : n > 0 && rooms !== undefined
                    ? w.chips.lightsSub(rooms, { count: rooms, of })
                    : fill(w.chips.lightsOf, { of }),
              spoken: `${w.chips.lightsOn}: ${figure}`,
              page: link,
            });
            return;
          }
          const v = valueIn(view, c.value);
          if (!v) return;
          const f = dashFigure(v.reading, o.locale);
          const label = c.label ?? v.name;
          tiles.push({
            key: `${j}-${c.value}`,
            label,
            figure: f.figure,
            unit: f.unit,
            sub: [v.deviceName, roomName(view, v.room)].filter(Boolean).join(' · ') || null,
            spoken: `${label}: ${f.text}`,
            page: link,
          });
        });
        if (tiles.length > 0 || offs.length > 0) out.push({ ...base, kind: 'chips', tiles, offs });
        return;
      }
      case 'people':
        out.push({ ...base, kind: 'people' });
        return;
      case 'rooms': {
        const rooms: DashRoomCardView[] = [];
        for (const t of s.rooms) {
          const room = roomOf.get(t.room);
          if (!room) continue;
          const linked = t.page ? pages.get(t.page) : undefined;
          rooms.push(roomCard(input, t, room, linked ? linked.key : null, overviewRooms.get(t.room)));
        }
        if (rooms.length > 0)
          out.push({
            ...base,
            kind: 'rooms',
            style: s.style,
            count: clientTree(o.locale, HOME_BOX_WORDS).tiles.floorRooms(rooms.length),
            rooms,
          });
        return;
      }
      case 'pages': {
        // A group of room links on the start page can use the same cards. Keep every other link list intact.
        if (page.key === view.dashboard.pages[0]?.key && input.overview) {
          const linked: DashRoomCardView[] = [];
          for (const row of s.pages) {
            const target = pages.get(row.page);
            const room = target?.room ? roomOf.get(target.room) : null;
            const status = valueIn(view, row.status)?.reading;
            if (
              !target ||
              !room ||
              linked.some((r) => r.room === room.room) ||
              (row.status && !(status?.kind === 'number' && status.unit === '°C'))
            )
              break;
            const tile = { room: room.room, ...(row.status ? { temperature: row.status } : {}) };
            linked.push(
              roomCard(
                input,
                tile,
                { ...room, name: target.title },
                target.key,
                overviewRooms.get(room.room),
              ),
            );
          }
          if (linked.length && linked.length === s.pages.length) {
            out.push({
              ...base,
              kind: 'rooms',
              style: 'tiles',
              rooms: linked,
              count: clientTree(o.locale, HOME_BOX_WORDS).tiles.floorRooms(linked.length),
            });
            return;
          }
        }
        const rows: DashPageRowView[] = [];
        for (const r of s.pages) {
          const p = pages.get(r.page);
          if (!p) continue;
          const status = valueIn(view, r.status);
          const room = p.room ? roomOf.get(p.room) : undefined;
          const lit = !status && room !== undefined && room.lightsOn > 0;
          rows.push({
            page: p.key,
            title: p.title,
            status: status
              ? dashFigure(status.reading, o.locale).text
              : lit && room
                ? w.rooms.lightsOn(room.lightsOn)
                : null,
            lit,
          });
        }
        if (rows.length > 0) out.push({ ...base, kind: 'pages', rows });
        return;
      }
      case 'readings': {
        const items: DashReadingView[] = [];
        for (const it of s.items) {
          const v = valueIn(view, it.value);
          if (!v) continue;
          items.push({
            value: v.value,
            label: it.label ?? v.name,
            figure: dashFigure(v.reading, o.locale),
            chart: it.chart && v.reading?.kind === 'number',
          });
        }
        if (items.length > 0) out.push({ ...base, kind: 'readings', items });
        return;
      }
      case 'lights': {
        const seen = new Set<string>();
        const lights: DashLightView[] = [];
        for (const id of s.lights) {
          const l = dashLight(view, id, o);
          if (!l || seen.has(l.key)) continue;
          seen.add(l.key);
          lights.push(l);
        }
        if (lights.length === 0) return;
        const all = s.all ? dashAllLights(lights, o) : null;
        const on = lights.filter((l) => l.on).length;
        out.push({
          ...base,
          kind: 'lights',
          all,
          lights,
          count: fill(w.room.lightsSub, { on, all: lights.length }),
          lit: on > 0,
        });
        return;
      }
      case 'all_lights': {
        const lights = view.lights
          .filter((l) => l.on)
          .map((l) => dashLight(view, l.value, o, true))
          .filter((l): l is DashLightView => l !== null);
        const home = input.homeLights;
        out.push({
          ...base,
          kind: 'all_lights',
          lights,
          sub: home ? fill(w.allLights.sub, { on: home.on, all: home.of }) : null,
        });
        return;
      }
      case 'scenes': {
        const scenes = s.scenes
          .map((id) => view.scenes.find((x) => x.scene === id))
          .filter((x): x is NonNullable<typeof x> => x !== undefined)
          .map((x) => ({ scene: x.scene, name: x.name }));
        if (scenes.length > 0) out.push({ ...base, kind: 'scenes', scenes });
        return;
      }
      case 'blinds': {
        const blinds: DashBlindView[] = [];
        for (const id of s.blinds) {
          const v = valueIn(view, id);
          if (!v) continue;
          // A blind's Stop is its own channel's: `move-2` stops `position-2`, as the Home box answers it.
          const stopValue = view.values.find(
            (x) =>
              dashSameChannel(x.value, v.value) &&
              x.control?.range.kind === 'state' &&
              x.control.range.states.includes('stop'),
          );
          const range = v.control?.range;
          // Two blinds of one device in one section go by their own names.
          const several = s.blinds.some(
            (other) => other !== id && deviceOfValue(other) === deviceOfValue(id) && valueIn(view, other),
          );
          const target = targetOf(v);
          const position =
            target && range?.kind === 'number' && range.unit === '%' && range.max > range.min
              ? { min: range.min, max: range.max, step: range.step, target }
              : null;
          blinds.push({
            key: v.value,
            name: several ? `${v.deviceName} · ${v.name}` : v.deviceName,
            state: blindState(v, o),
            open: blindOpen(v),
            closed: v.reading?.kind === 'number' && v.reading.unit === '%' ? v.reading.value : null,
            target,
            position,
            kind:
              position && position.min === 0 && position.max === 100
                ? 'closed'
                : range?.kind === 'open'
                  ? 'open'
                  : range?.kind === 'state' && range.states.includes('up') && range.states.includes('down')
                    ? 'move'
                    : null,
            stop: stopValue ? targetOf(stopValue) : null,
          });
        }
        if (blinds.length > 0)
          out.push({
            ...base,
            kind: 'blinds',
            blinds,
            sub: fill(w.room.someOpen, { open: blinds.filter((b) => b.open).length, all: blinds.length }),
          });
        return;
      }
      case 'climate': {
        if (!valueIn(view, s.temperature)) return;
        out.push({ ...base, kind: 'climate', climate: climateView(view, s, o) });
        return;
      }
      case 'switches': {
        const items = s.items
          .map((it) => switchView(view, it.value, it.label, o))
          .filter((x): x is DashSwitchView => x !== null);
        if (items.length > 0) out.push({ ...base, kind: 'switches', items });
        return;
      }
      case 'energy':
      case 'charger':
        out.push({ ...base, kind: s.kind });
        return;
      case 'note':
        out.push({ ...base, kind: 'note', text: s.text });
        return;
      default:
        out.push({ ...base, kind: 'widget', widget: s });
        return;
    }
  });
  return out;
}

/** The date line of a page: its first `greeting` section, drawn under the title rather than among the sections. */
export function dashGreeting(
  sections: readonly DashSectionView[],
): Extract<DashSectionView, { kind: 'greeting' }> | null {
  for (const s of sections) if (s.kind === 'greeting') return s;
  return null;
}

/** Sections drawn as a card of their own; when two or more follow each other they flow in two columns (decision 15). */
const CARD_KINDS: ReadonlySet<DashSectionView['kind']> = new Set([
  'people',
  'pages',
  'lights',
  'all_lights',
  'blinds',
  'climate',
  'switches',
  'note',
  'widget',
]);

/**
 * How a page lays its sections out at desktop width: bands, rooms and scenes across the whole width, and cards that
 * follow each other in two balanced columns, as Home's room page has its cards. A card alone spans the width. The date
 * line isn't among them: it is drawn under the title.
 */
export type DashBlock =
  | { kind: 'one'; key: string; section: DashSectionView }
  | { kind: 'cards'; key: string; sections: DashSectionView[] };

export function dashBlocks(sections: readonly DashSectionView[]): DashBlock[] {
  const out: DashBlock[] = [];
  let run: DashSectionView[] = [];
  const flush = () => {
    const first = run[0];
    if (first && run.length === 1) out.push({ kind: 'one', key: first.key, section: first });
    else if (first) out.push({ kind: 'cards', key: first.key, sections: run });
    run = [];
  };
  for (const s of sections) {
    if (s.kind === 'greeting') continue;
    if (CARD_KINDS.has(s.kind)) {
      run.push(s);
      continue;
    }
    flush();
    out.push({ kind: 'one', key: s.key, section: s });
  }
  flush();
  return out;
}

/** Where an “All off” button switches lights off, as a key: `home`, `floor:<id>`, `room:<id>`. */
export function dashLightsOffKey(where: LightsWhere): string {
  return 'home' in where ? 'home' : 'floor' in where ? `floor:${where.floor}` : `room:${where.room}`;
}

/**
 * An “All off” as the page draws it, or null while nothing is on in its place or the place is gone. `lights.off`
 * switches the whole place, so its count is the whole place's: the home's lights on from the overview (`homeLights`), a
 * floor's from the answer's `floors`, a room's from its `rooms`. The page's own lights are only some of the home's:
 * without the overview it shows while one of them is on, and asks without a number.
 */
function allOff(
  input: DashPageInput,
  c: Extract<DashboardChip, { kind: 'lights_off' }>,
  j: number,
): DashAllOffView | null {
  const { view, o } = input;
  const w = homeDashboardWords(o.locale);
  const where = dashboardLightsOffWhere(c);
  let on: number | null;
  let place: string | null = null;
  if ('home' in where) on = input.homeLights?.on ?? null;
  else if ('floor' in where) {
    const floor = view.floors?.find((f) => f.floor === where.floor);
    if (!floor) return null;
    on = floor.lightsOn;
    place = floor.name;
  } else {
    const room = view.rooms.find((r) => r.room === where.room);
    if (!room) return null;
    on = room.lightsOn;
    place = room.name;
  }
  if (on === null ? !view.lights.some((l) => l.on && !isMoveDashboardValue(l.value)) : on <= 0) return null;
  return dashOffAction(where, on, place, w, j);
}

export function dashOffAction(
  where: LightsWhere,
  on: number | null,
  place: string | null,
  w: HomeDashboardWords,
  j = 0,
): DashAllOffView {
  const label = place ? fill(w.chips.allOffPlace, { place }) : w.chips.allOff;
  return {
    key: `${j}-off`,
    label,
    spoken: [label, ...(on === null ? [] : [w.rooms.lightsOn(on)])].join('. '),
    off: {
      where,
      on,
      press: `off:${dashLightsOffKey(where)}`,
      ask: {
        title: on === null ? w.lightsOff.titleAny : w.lightsOff.title(on, { count: on }),
        text: place ? fill(w.lightsOff.place, { place }) : w.lightsOff.home,
        yes: w.lightsOff.yes,
        no: w.lightsOff.no,
      },
    },
  };
}
/**
 * What an “All off” press says when lights stayed on: how many didn't switch off, with the first names. Null when all
 * went off, or were off already.
 */
export function dashLightsOffNote(out: Pick<LightsOffOutput, 'failed'>, o: HomeViewOptions): string | null {
  const n = out.failed.length;
  if (n === 0) return null;
  const shown = out.failed.slice(0, 3).map((f) => f.name);
  const names = n > shown.length ? `${shown.join(', ')}, …` : shown.join(', ');
  return homeDashboardWords(o.locale).lightsOff.failed(n, { count: n, names });
}

/** How many of what a scene didn't set (and of what didn't report back) its note names before it counts the rest. */
export const DASH_SCENE_NOTE_NAMES = 3;

/** What a scene's press didn't get done, kept for its note: the Home box's answer and the names to say it with. */
export interface DashSceneMissed {
  /** The scene's name, as its button says it. */
  name: string;
  output: HomeSceneOutcome;
  /** A name for each value that wasn't set or didn't report back, where one is known. */
  names: Readonly<Record<string, string>>;
}

/**
 * The names a dashboard gives the values it names: a light by its own name (its switch and its level), any other value
 * by its device's. Null for a value it doesn't name.
 */
export function dashValueNames(
  view: Pick<DashboardView, 'lights' | 'values'>,
): (value: string) => string | null {
  const names = new Map<string, string>();
  for (const v of view.values) names.set(v.value, v.deviceName);
  for (const l of view.lights) {
    names.set(l.value, l.name);
    if (l.level) names.set(l.level.value, l.name);
  }
  return (value) => names.get(value) ?? null;
}

/**
 * What a scene's press says when it didn't all go: what the Home box didn't set (it refused or left those out) and what
 * didn't report back, by name, as the room's scene line says it. Null when everything went.
 */
export function dashSceneNote(missed: DashSceneMissed, o: HomeViewOptions): string | null {
  if (missed.output.outcome !== 'partly') return null;
  return homeSceneLine(missed.name, missed.output, {
    ...o,
    nameOf: (value) => missed.names[value] ?? null,
    most: DASH_SCENE_NOTE_NAMES,
  }).text;
}

/**
 * Why a dashboard couldn't be made (`full`), by the limit it reached: from 2.16 the shared dashboards and each person's
 * own count apart; below it the Home box kept 16 in all.
 */
export function dashFullText(
  shared: boolean,
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  o: HomeViewOptions,
): string {
  const m = homeDashboardWords(o.locale).manage;
  if (!homeDashboardLightsSpoken(api)) return fill(m.full, { n: HOME_DASHBOARDS_MAX });
  return shared
    ? fill(m.fullShared, { n: HOME_DASHBOARDS_MAX })
    : fill(m.fullPersonal, { n: HOME_PERSONAL_DASHBOARDS_MAX });
}

/* A page --------------------------------------------------------------------------------------------------------- */

/** The page with `key`, or the first page (where the dashboard opens) without one; null when the key isn't there. */
export function dashPage(view: DashboardView, key: string | null | undefined): DashboardPage | null {
  const pages = view.dashboard.pages;
  if (!key) return pages[0] ?? null;
  return pages.find((p) => p.key === key) ?? null;
}

/**
 * Whether this answer resolves the page `key` (the first without one). A whole answer (below 2.15) resolves every page;
 * from 2.15 an answer resolves the page it names, and the Home box answers a key it doesn't have with the first page.
 * While another page's answer stands in, the apps draw the page's frame and wait with its sections.
 */
export function dashResolves(view: DashboardView, key: string | null | undefined): boolean {
  if (view.page === undefined) return true;
  return view.page === (dashPage(view, key) ?? view.dashboard.pages[0])?.key;
}

/**
 * A page's head. The first page and the tabs (the pages with `bar`) stand under the dashboard's own name with its tabs;
 * every other page is pushed: Back to the first page (named after it), its title and its line. Its line is a room's
 * floor and its lights on, or how many lights are on for a page of every light. A page's `icon`, `accent` and
 * `subtitle` stay stored but aren't drawn (HOM-287).
 */
export interface DashHeadView {
  title: string;
  /** The quiet line under a pushed page's title, in parts; empty without one. */
  line: string[];
  /** Drawn under the dashboard's name with the tabs: the first page, and a tab when there are tabs. */
  tab: boolean;
  /** The first page: every other page goes back to it, named after it. */
  first: boolean;
  back: string;
}

export function dashHead(
  view: DashboardView,
  page: DashboardPage,
  homeLights: DashPageInput['homeLights'],
  o: HomeViewOptions,
): DashHeadView {
  const w = homeDashboardWords(o.locale);
  const first = view.dashboard.pages[0];
  const isFirst = first?.key === page.key;
  const tabs = view.dashboard.pages.filter((p) => p.bar).length > 1;
  const room = page.room ? view.rooms.find((r) => r.room === page.room) : undefined;
  const allLights = page.sections.some((s) => s.kind === 'all_lights');
  const line: string[] = room
    ? [room.floor, fill(w.rooms.ofLights, { on: room.lightsOn, all: room.lightsTotal })].filter(
        (x): x is string => x !== null,
      )
    : allLights && homeLights
      ? [fill(w.allLights.sub, { on: homeLights.on, all: homeLights.of })]
      : [];
  return {
    title: page.title,
    line,
    tab: isFirst || (tabs && page.bar),
    first: isFirst,
    back: first?.title ?? '',
  };
}

/** One of the dashboard's tabs: Home's underlined tabs at desktop width, its segmented row on a phone. */
export interface DashBarItem {
  key: string;
  title: string;
  current: boolean;
  /** Lights on, for a page about lights (decision 3): drawn in mono in the chart orange. */
  count: number | null;
}

/** The pages with `bar`, the current one marked; a page of lights carries how many are on. */
export function dashBar(
  view: DashboardView,
  current: string,
  homeLights: DashPageInput['homeLights'],
): DashBarItem[] {
  return view.dashboard.pages
    .filter((p) => p.bar)
    .map((p) => {
      const lights = p.sections.some((s) => s.kind === 'all_lights');
      const n = homeLights?.on ?? view.lights.filter((l) => l.on && !isMoveDashboardValue(l.value)).length;
      return {
        key: p.key,
        title: p.title,
        current: p.key === current,
        count: lights && n > 0 ? n : null,
      };
    });
}

/** Who may change a dashboard (decision 31): a shared one the owner and admins, a personal one its maker. */
export function dashMayChange(
  d: Pick<DashboardSummary, 'shared' | 'mine'>,
  role: HomeRole | null | undefined,
): boolean {
  if (d.shared) return role === 'owner' || role === 'admin';
  return d.mine;
}

/* Managing dashboards -------------------------------------------------------------------------------------------- */

export interface DashManageRow {
  id: string;
  name: string;
  start: boolean;
  /** “Shared · by Mara Okafor · 6 pages”. */
  meta: string;
  mayChange: boolean;
  shared: boolean;
}

/**
 * The list's rows (decision 27), in the Home box's order: shared ones first, then by name. Who made it is the person
 * who keeps it; `madeBy` stays stored but isn't drawn.
 */
export function dashManageRows(
  list: DashboardsList,
  people: ReadonlyMap<string, string>,
  role: HomeRole | null | undefined,
  o: HomeViewOptions,
): DashManageRow[] {
  const w = homeDashboardWords(o.locale).manage;
  return list.dashboards.map((d) => {
    const who = people.get(d.maker) ?? '';
    return {
      id: d.id,
      name: d.name,
      start: list.start === d.id,
      meta: [d.shared ? w.shared : w.personal, who ? fill(w.byPerson, { who }) : null, w.pages(d.pages)]
        .filter(Boolean)
        .join(' · '),
      mayChange: dashMayChange(d, role),
      shared: d.shared,
    };
  });
}

/* Today's line --------------------------------------------------------------------------------------------------- */

/** Today's line in a box of 0–1 each way: the points read so far, and where the day has got to. */
export interface DashSpark {
  points: readonly (readonly [number, number])[];
  /** How far the day is (0–1): the rest is drawn dotted. */
  now: number;
}

/** A day's series as a sparkline: nulls skipped, scaled to its own low and high. Null with fewer than two points. */
export function dashSpark(series: readonly (number | null)[], length: number): DashSpark | null {
  const read: [number, number][] = [];
  series.forEach((v, i) => {
    if (v !== null && Number.isFinite(v)) read.push([i, v]);
  });
  if (read.length < 2) return null;
  const span = Math.max(1, length - 1);
  const values = read.map(([, v]) => v);
  const lo = Math.min(...values);
  const hi = Math.max(...values);
  const range = hi - lo || 1;
  const last = read[read.length - 1]?.[0] ?? 0;
  return {
    points: read.map(([i, v]) => [i / span, (v - lo) / range] as const),
    now: Math.min(1, last / span),
  };
}

/** Old dashboards keep their normal columns until the first width, divider or layout widget is added. */
export function dashboardUsesGrid(sections: readonly DashSectionView[]) {
  return sections.some(
    (s) =>
      s.width !== undefined || (s.kind === 'widget' && DASH_LAYOUT_KINDS.some((k) => k === s.widget.kind)),
  );
}

export function dashboardSectionWidth(s: DashSectionView) {
  if (s.kind === 'widget' && s.widget.kind === 'heading') return 'full';
  if (s.width) return s.width;
  if (s.kind === 'widget' && s.widget.kind === 'tile') return 'small';
  if (s.kind === 'widget' && s.widget.kind === 'clock') return 'full';
  return CARD_KINDS.has(s.kind) ? 'half' : 'full';
}
