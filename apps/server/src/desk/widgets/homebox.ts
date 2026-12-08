/**
 * A paired Home box's widgets on screens (docs/decisions/home.md): the Home box says what a widget shows now (its
 * `widget` call, asked as the screen itself with its real id, lock state and shown widgets) and this says it in the
 * screen's words, after the Home design's kitchen wall screen: a room's temperature big with its humidity, its heating
 * in a line and its lights by name; the lights or blinds of a floor or the whole home a row per room; Energy now's four
 * figures and where the power comes from; the car charger, the ventilation and a door in a word and a line. Drawn light
 * and blind rows carry their device id and controls; rooms and climate carry their setpoint; doors carry their open
 * control (requiring an unlocked screen). A Room widget may also be drawn as the room's scene buttons (`part: scenes`,
 * from Home API 2.1), whose presses go to the Home box as the screen (`scenes.apply`). A Home widget names no person,
 * so a locked screen shows it as it is.
 */
import {
  DESK_HOMEBOX_ROWS_MAX,
  type DeskCatalogGroup,
  type DeskCatalogItem,
  type DeskHomeboxDoorControl,
  type DeskHomeboxFigure,
  type DeskHomeboxPart,
  type DeskHomeboxRow,
  type DeskHomeboxSetpoint,
  type DeskHomeboxShare,
  type DeskHomeboxShow,
  type DeskLayout,
  type DeskWidgetView,
  deskHomeboxPart,
  deskLayoutWidgets,
} from '@whombat/core';
import { formatLocaleOf } from '@whombat/core/i18n';
import {
  type ControlInput,
  type ControlOutput,
  DevicesList,
  HOME_API,
  HOME_WIDGET_VIEWS,
  type HomeCall,
  type HomeError as HomeErrorV1,
  type HomeWidgetView,
  type Lang,
  Overview,
  parseHomeWidgetRef,
} from '@whombat/home-api';
import { HOME_RULES_MINOR, type HomeCallOutput, type HomeError as HomeErrorV2 } from '@whombat/home-api/v2';
import type { ScreenControlInput, ScreenControlOutput } from '@whombat/protocol/session';

export type HomeboxError = HomeErrorV1 | HomeErrorV2;

import { type ServerMessageKey, tServer } from '../../i18n/catalog';
import { DESK } from '../../i18n/messages/desk';
import type { SessionPrincipal } from '../../managed/trust';
import { screenText } from '../glance';
import { clockIn } from './own';
import type { Resolved, ScreenRecord } from './types';

/** Real identity and state of the screen asking the Home box (never a shared placeholder). */
export interface ScreenHomeboxAsker {
  readonly screen: string;
  readonly locked: boolean;
  readonly name?: string;
  readonly shows?: readonly string[];
}

/**
 * What the Home box answered for one widget: its view now, with the Home API minor it answered at (a room's scenes come
 * only from 2.1), or why it has none.
 */
export type HomeboxAnswer =
  | { ok: true; view: HomeWidgetView; minor?: number }
  | { ok: false; error: HomeboxError };

/** How the Home box applied a scene: each value's outcome, and the whole press's. */
type SceneApplyOutput = HomeCallOutput<'scenes.apply'>;

/** What the Home box answered for a screen's scene press: how it went, or a Home error. */
export type HomeboxSceneAnswer = { ok: true; result: SceneApplyOutput } | { ok: false; error: HomeboxError };

/** What the Home box answered for one screen control: confirmed / on its way, or a Home error. */
export type HomeboxControlAnswer = { ok: true; result: ControlOutput } | { ok: false; error: HomeboxError };

/** The linked Home box as screens use it (`HomeBoxService`). */
export interface HomeboxPort {
  isPaired(): boolean;
  /** A widget's view now, asked as this screen with its real id and lock state. */
  screenWidget(ref: string, lang: Lang, asker: ScreenHomeboxAsker): Promise<HomeboxAnswer>;
  /** A device control asked by a screen, carrying its real id, name, lock state and shown widgets. */
  screenControl?(input: ControlInput, lang: Lang, asker: ScreenHomeboxAsker): Promise<HomeboxControlAnswer>;
  /** A scene pressed on a screen (`scenes.apply`), carrying the screen's id, name, lock state and shown widgets. */
  screenScene?(
    input: { scene: string; request: string },
    lang: Lang,
    asker: ScreenHomeboxAsker,
  ): Promise<HomeboxSceneAnswer>;
  /** The Home API minor the linked Home box speaks with screens, null before it answered; Scenes needs 2.1. */
  screenMinor?(): number | null;
  /** Home API 2 assistant read over a link with the `agents` job, for Add a widget's rooms and doors. */
  agentAsk?(
    call: 'overview' | 'devices',
    input: unknown,
    lang: Lang,
    options?: { deadlineMs?: number },
  ): Promise<{ ok: true; output: unknown } | { ok: false; error: unknown }>;
  /** Legacy 1.x fallback for tests that mock `handleCall`. */
  handleCall?(
    principal: SessionPrincipal,
    call: HomeCall,
    options?: { deadlineMs?: number },
  ): Promise<{ ok: true; output: unknown } | { ok: false; error: unknown }>;
  /** Once the Home box is unpaired, by the owner who unpaired it; returns what stops listening. */
  onUnpaired?(listener: (by: SessionPrincipal) => Promise<void>): () => void;
  /** Home API 2: when Whombat loses its last link with the `screens` job (unlinked or job turned off). */
  onScreensLost?(listener: (principalId: string) => Promise<void>): () => void;
  /** Home API 2: when a screens-enabled link receives a live message from the Home box. */
  onScreenLive?(listener: (box: string, message: { kind: string }) => void): () => void;
}

/** Subscribes to Home box unpair, screens-job loss, and live state events; returns one unsubscribe function. */
export function subscribeHomeboxEvents(
  homeBox: HomeboxPort | null | undefined,
  handlers: {
    onUnpaired(by: SessionPrincipal): Promise<void>;
    onScreensLost(principalId: string): Promise<void>;
    onChanged(): void;
  },
): () => void {
  const offUnpaired = homeBox?.onUnpaired?.(handlers.onUnpaired) ?? (() => {});
  const offScreensLost = homeBox?.onScreensLost?.(handlers.onScreensLost) ?? (() => {});
  const offScreenLive =
    homeBox?.onScreenLive?.((_box, msg) => {
      if (msg.kind !== 'compare') handlers.onChanged();
    }) ?? (() => {});
  return () => {
    offUnpaired();
    offScreensLost();
    offScreenLive();
  };
}

/** Takes every Home widget off a burrow's screens and any draft being tried with one; true when any screen changed. */
export async function clearHomeboxFromScreens(
  screens: readonly Pick<ScreenRecord, 'id' | 'layout'>[],
  trying: Map<string, { layout: DeskLayout }>,
  save: (id: string, layout: DeskLayout) => Promise<void>,
): Promise<boolean> {
  let changed = false;
  for (const record of screens) {
    const layout = withoutHomeboxWidgets(record.layout);
    const draft = trying.get(record.id);
    if (draft && withoutHomeboxWidgets(draft.layout)) trying.delete(record.id);
    if (!layout) continue;
    await save(record.id, layout);
    changed = true;
  }
  return changed;
}

/** A layout without its Home widgets (unpairing takes them away); null when it has none. */
export function withoutHomeboxWidgets(layout: DeskLayout): DeskLayout | null {
  let found = false;
  const pages = layout.pages.map((page) => ({
    ...page,
    layouts: Object.fromEntries(
      Object.entries(page.layouts).map(([shape, widgets]) => {
        const kept = widgets.filter((w) => !isHomeboxRef(w.ref));
        if (kept.length !== widgets.length) found = true;
        return [shape, kept];
      }),
    ),
  }));
  return found ? { ...layout, pages } : null;
}

/**
 * A widget's last view and, when the last ask failed, why: a view kept from before shows with when it was read. `minor`
 * is the Home API minor the view was answered at, when known.
 */
export interface HomeboxKept {
  view: HomeWidgetView | null;
  error: HomeboxError | null;
  minor?: number | undefined;
}

/** The Home API minor from which a Home box has scenes, and a screen may press them. */
export const HOMEBOX_SCENES_MINOR = HOME_RULES_MINOR;

/** A Home widget's view is read again after this, or at once when the Home box says something changed. */
export const HOMEBOX_KEEP_MS = 5_000;
/** An ask that failed is tried again after this (a link coming back says so sooner). */
export const HOMEBOX_RETRY_MS = 15_000;
/** How long one ask for a screen waits for the Home box. */
export const HOMEBOX_ASK_MS = 4_000;

export const isHomeboxRef = (ref: string | undefined): ref is string => !!ref && ref.startsWith('homebox:');

/** The Home box's language for a screen's locale. */
export const homeboxLang = (locale?: string | null): Lang =>
  locale?.toLowerCase().startsWith('nl') ? 'nl' : 'en';

/** Every distinct valid Home widget ref shown across a screen's layout, capped to the link asker's limit. */
export function homeboxShownRefs(layout: DeskLayout): string[] {
  const seen = new Set<string>();
  for (const w of deskLayoutWidgets(layout)) {
    if (w.type !== 'panel' || !w.ref || parseHomeWidgetRef(w.ref) === null) continue;
    seen.add(w.ref);
    if (seen.size >= 64) break;
  }
  return [...seen];
}

/** Sends one `screen.control` request for `record` to the linked Home box, naming the screen and its shown widgets. */
export async function homeboxScreenControl(
  homeBox: HomeboxPort | null | undefined,
  record: Pick<ScreenRecord, 'id' | 'name'>,
  layout: DeskLayout,
  input: ScreenControlInput,
  locked: boolean,
  locale?: string | null,
): Promise<ScreenControlOutput> {
  if (!homeBox?.screenControl || !homeBox.isPaired()) {
    return { ok: false, error: { code: 'not_linked' } };
  }
  const shows = homeboxShownRefs(layout);
  if (shows.length === 0) {
    return {
      ok: false,
      error: {
        code: 'not_controllable',
        value: `${input.device}.${input.control}`,
        why: 'not_on_this_screen',
      },
    };
  }
  const answer = await homeBox.screenControl(input, homeboxLang(locale), {
    screen: record.id,
    name: record.name,
    locked,
    shows,
  });
  if (!answer.ok) return { ok: false, error: answer.error };
  return { ok: true, ...answer.result };
}

/** What `homeboxScreenScene` takes: the Home box's scene id and the press's request id. */
export interface ScreenSceneRequest {
  readonly scene: string;
  readonly request: string;
}

/** How a screen's scene press went, or why it didn't go (the Home box's own words for it). */
export type ScreenSceneResult = ({ ok: true } & SceneApplyOutput) | { ok: false; error: HomeboxError };

/**
 * Sends one scene pressed on `record` to the linked Home box (`scenes.apply`), naming the screen and the Home widgets it
 * shows: the Home box applies only the scenes of a room whose Room widget the screen shows. A screen showing none
 * sends nothing.
 */
export async function homeboxScreenScene(
  homeBox: HomeboxPort | null | undefined,
  record: Pick<ScreenRecord, 'id' | 'name'>,
  layout: DeskLayout,
  input: ScreenSceneRequest,
  locked: boolean,
  locale?: string | null,
): Promise<ScreenSceneResult> {
  if (!homeBox?.screenScene || !homeBox.isPaired()) return { ok: false, error: { code: 'not_linked' } };
  const shows = homeboxShownRefs(layout);
  if (!shows.some((ref) => parseHomeWidgetRef(ref)?.view === 'room')) {
    return { ok: false, error: { code: 'not_found', what: 'scene' } };
  }
  const answer = await homeBox.screenScene(
    { scene: input.scene, request: input.request },
    homeboxLang(locale),
    { screen: record.id, name: record.name, locked, shows },
  );
  if (!answer.ok) return { ok: false, error: answer.error };
  return { ok: true, ...answer.result };
}

/** What one Home widget is kept under: the burrow, screen, lock state, language and ref. */
export const homeboxKey = (burrowId: string, lang: Lang, ref: string, screen = 'box', locked = true) =>
  `homebox\n${burrowId}\n${screen}\n${locked ? 'locked' : 'unlocked'}\n${lang}\n${ref}`;

/* Words ------------------------------------------------------------------------------------------------------------ */

type Vars = Record<string, string | number>;
const say = (locale: string | null | undefined, key: string, vars?: Vars) =>
  tServer(locale, `desk.homebox.${key}` as ServerMessageKey, vars);

const MINUS = '−';

/** A number in the screen's language (`21.8`, `21,8`) with a true minus. */
function num(value: number, decimals: number, locale?: string | null): string {
  const abs = Math.abs(value);
  const text = new Intl.NumberFormat(formatLocaleOf(locale), {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: false,
  }).format(abs);
  return value < 0 && Math.round(abs * 10 ** decimals) !== 0 ? `${MINUS}${text}` : text;
}

const pct = (value: number) => `${Math.round(value)} %`;
const temp = (value: number, locale?: string | null) => `${num(value, 1, locale)} °C`;
/** Power as the wall screen shows it: in kW with one decimal, so the four figures read alike. */
const kw = (watts: number, locale?: string | null) => `${num(watts / 1000, 1, locale)} kW`;
const kwh = (value: number, locale?: string | null) => `${num(value, 1, locale)} kWh`;

/** A state word of the Home box in plain words (`change_soon` → “Change soon”); one it doesn't know, spaced. */
export function homeboxStateWord(state: string, locale?: string | null): string {
  const key = `desk.homebox.states.${state}`;
  if (Object.hasOwn(DESK.en, key)) return tServer(locale, key as ServerMessageKey);
  const spaced = state.replaceAll('_', ' ');
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A word in the middle of a line starts small, unless it is a name in capitals (“KNX”). */
function inLine(text: string): string {
  const second = text.charAt(1);
  return second && second === second.toLowerCase() ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** The day in the screen's zone, to tell today from another day. */
function dayIn(at: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** “13:05” today, “5 Dec 13:05” before. */
function whenIn(iso: string, now: Date, timeZone: string, locale?: string | null): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  const time = clockIn(at, timeZone);
  if (dayIn(at, timeZone) === dayIn(now, timeZone)) return time;
  try {
    const day = new Intl.DateTimeFormat(formatLocaleOf(locale), {
      day: 'numeric',
      month: 'short',
      timeZone,
    }).format(at);
    return `${day} ${time}`;
  } catch {
    return time;
  }
}

/* Views ------------------------------------------------------------------------------------------------------------- */

const t60 = (text: string) => screenText(text, 60);
const t40 = (text: string) => screenText(text, 40);

/** A light as a row: lit while it is on, its brightness after it where it dims, with its device id and controls. */
function lightRow(
  l: {
    device: string;
    name: string;
    on: boolean;
    level: number | null;
    controls?: { on: string | null; level: string | null };
  },
  locale?: string | null,
): DeskHomeboxRow {
  const value = !l.on
    ? say(locale, 'off')
    : l.level !== null
      ? say(locale, 'onLevel', { pct: pct(l.level) })
      : say(locale, 'on');
  const controls =
    l.controls && (l.controls.on || l.controls.level)
      ? {
          ...(l.controls.on ? { on: l.controls.on } : {}),
          ...(l.controls.level ? { level: l.controls.level } : {}),
        }
      : undefined;
  return {
    title: t60(l.name),
    value: t40(value),
    lit: l.on,
    device: l.device,
    ...(l.level !== null ? { level: l.level } : {}),
    ...(controls ? { controls } : {}),
  };
}

/** A blind as a row: how far it is closed, with its device id, numeric position and control word. */
function blindRow(
  b: {
    device: string;
    name: string;
    closed: number | null;
    controls?: { closed: string | null };
  },
  locale?: string | null,
): DeskHomeboxRow {
  const controls = b.controls?.closed ? { closed: b.controls.closed } : undefined;
  return {
    title: t60(b.name),
    value: t40(blindValue(b.closed, locale)),
    device: b.device,
    ...(b.closed !== null ? { closed: b.closed } : {}),
    ...(controls ? { controls } : {}),
  };
}

/** A room or climate setpoint control as the screen draws it; undefined when read-only. */
function setpointOf(
  setpoint:
    | { device: string; control: string; range: { min: number; max: number; step: number; unit: string } }
    | null
    | undefined,
  setTo: number | null,
): DeskHomeboxSetpoint | undefined {
  if (!setpoint) return undefined;
  return {
    device: setpoint.device,
    control: setpoint.control,
    ...(setTo !== null ? { value: setTo } : {}),
    min: setpoint.range.min,
    max: setpoint.range.max,
    step: setpoint.range.step,
    unit: setpoint.range.unit,
  };
}

/** A door widget's open control; undefined when read-only. */
function doorControlOf(
  device: string,
  open: boolean | null,
  controls?: { open: string | null },
): DeskHomeboxDoorControl | undefined {
  if (!controls?.open) return undefined;
  return {
    device,
    open: controls.open,
    ...(open !== null ? { isOpen: open } : {}),
  };
}

/** How far a blind is closed: “Open”, “30 % closed”, “Closed”. */
function blindValue(closed: number | null, locale?: string | null): string {
  if (closed === null) return say(locale, 'notRead');
  if (closed <= 0) return say(locale, 'open');
  if (closed >= 100) return say(locale, 'closed');
  return say(locale, 'closedPct', { pct: pct(closed) });
}

/** “Set to 21.5 °C · heating 12 %”: what the room is set to and how hard it heats, where it says. */
function heatingLine(
  setTo: number | null,
  heating: number | null,
  locale?: string | null,
): string | undefined {
  const parts = [
    ...(setTo !== null ? [say(locale, 'setTo', { temp: temp(setTo, locale) })] : []),
    ...(heating !== null && heating > 0 ? [say(locale, 'heating', { pct: pct(heating) })] : []),
  ];
  return parts.length > 0 ? screenText(parts.join(' · '), 120) : undefined;
}

/** A room's temperature big with its humidity after it; none without a temperature. */
function roomBig(temperature: number | null, humidity: number | null, locale?: string | null) {
  if (temperature === null) return undefined;
  return {
    value: num(temperature, 1, locale),
    unit: '°C',
    ...(humidity !== null ? { rest: pct(humidity) } : {}),
  };
}

/** Where the power comes from now: the sun, the battery while it gives, the grid while it takes; parts add up to 100. */
export function energyShare(
  view: Extract<HomeWidgetView, { view: 'energy' }>,
  locale?: string | null,
): DeskHomeboxShare | undefined {
  const from = [
    { sign: 'sun' as const, watts: Math.max(0, view.sun) },
    { sign: 'battery' as const, watts: Math.max(0, -(view.battery?.watts ?? 0)) },
    { sign: 'grid' as const, watts: Math.max(0, view.grid) },
  ].filter((p) => p.watts > 0);
  const total = from.reduce((sum, p) => sum + p.watts, 0);
  if (total <= 0) return undefined;
  let left = 100;
  const parts = from.map((p, i) => {
    const share = i === from.length - 1 ? left : Math.round((p.watts / total) * 100);
    left -= share;
    return {
      sign: p.sign,
      label: t40(`${say(locale, p.sign)} ${pct(share)}`),
      pct: Math.max(0, Math.min(100, share)),
    };
  });
  return { label: say(locale, 'nowFrom'), parts };
}

/** The view's name as Add a widget says it (“Room”, “Energy now”). */
export const homeboxViewName = (show: DeskHomeboxShow, locale?: string | null) =>
  say(locale, `views.${show}`);

export interface HomeboxWords {
  locale?: string | null;
  timeZone: string;
  now: Date;
}

/**
 * A room's scenes as buttons: its Room widget's view drawn as them, titled “Kitchen scenes” with the room beside it. A
 * Home box below 2.1 has no scenes, so the widget says it needs an update.
 */
function scenesView(
  base: { kind: 'homebox'; id: string; at: string; paused?: true },
  v: Extract<HomeWidgetView, { view: 'room' }>,
  w: HomeboxWords,
  minor: number | undefined,
): DeskWidgetView {
  const { locale } = w;
  const title = t60(say(locale, 'scenesTitle', { room: v.roomName }));
  if (minor !== undefined && minor < HOMEBOX_SCENES_MINOR)
    return {
      ...base,
      show: 'room',
      part: 'scenes',
      title,
      tone: 'off',
      problem: { text: say(locale, 'update') },
    };
  const scenes = (v.scenes ?? []).map((sc) => ({ scene: sc.scene, name: t60(sc.name) }));
  return {
    ...base,
    show: 'room',
    part: 'scenes',
    title,
    side: t40(v.roomName),
    scenes,
    ...(scenes.length === 0 ? { empty: say(locale, 'noScenes') } : {}),
  };
}

/**
 * What the Home box said a widget shows, in the screen's words; `part` the part of it the widget draws (a Room
 * widget's scenes), `minor` the Home API minor the Home box answered at, when known.
 */
export function homeboxView(
  id: string,
  v: HomeWidgetView,
  w: HomeboxWords,
  part: DeskHomeboxPart | null = null,
  minor?: number,
): DeskWidgetView {
  const { locale } = w;
  const base = { kind: 'homebox' as const, id, at: v.at, ...(v.paused ? { paused: true as const } : {}) };
  if (part === 'scenes' && v.view === 'room') return scenesView(base, v, w, minor);
  switch (v.view) {
    case 'room': {
      const big = roomBig(v.temperature, v.humidity, locale);
      const line = heatingLine(v.setTo, v.heating, locale);
      const rows = v.lights.rows.slice(0, DESK_HOMEBOX_ROWS_MAX).map((l) => lightRow(l, locale));
      const setpoint = setpointOf(v.setpoint, v.setTo);
      return {
        ...base,
        show: 'room',
        title: t60(v.roomName),
        ...(v.someoneHere ? { side: say(locale, 'someoneHere') } : {}),
        ...(big ? { big } : {}),
        ...(line ? { line } : {}),
        rows,
        ...(setpoint ? { setpoint } : {}),
      };
    }
    case 'climate': {
      const big = roomBig(v.temperature, v.humidity, locale);
      const line = heatingLine(v.setTo, v.heating, locale);
      const setpoint = setpointOf(v.setpoint, v.setTo);
      return {
        ...base,
        show: 'climate',
        title: t60(v.roomName),
        side: say(locale, 'views.climate'),
        ...(big ? { big } : { empty: say(locale, 'notRead') }),
        ...(line ? { line } : {}),
        ...(setpoint ? { setpoint } : {}),
      };
    }
    case 'lights': {
      const count = say(locale, 'nOn', { n: v.on });
      const side = v.place.kind === 'home' ? count : `${v.place.name} · ${count}`;
      const rows = v.rows.slice(0, DESK_HOMEBOX_ROWS_MAX).map((r) => {
        if (r.row === 'light') return lightRow(r, locale);
        const value =
          r.on === 0 ? say(locale, 'off') : r.of === 1 ? say(locale, 'on') : say(locale, 'nOn', { n: r.on });
        return { title: t60(r.name), value: t40(value), lit: r.on > 0 };
      });
      return {
        ...base,
        show: 'lights',
        title: say(locale, 'views.lights'),
        side: t40(side),
        rows,
        empty: say(locale, 'noRows'),
      };
    }
    case 'blinds': {
      const rows = v.rows.slice(0, DESK_HOMEBOX_ROWS_MAX).map((r) => {
        if (r.row === 'blind') return blindRow(r, locale);
        return {
          title: t60(r.name),
          value: t40(blindValue(r.closed, locale)),
        };
      });
      return {
        ...base,
        show: 'blinds',
        title: say(locale, 'views.blinds'),
        ...(v.place.kind !== 'home' ? { side: t40(v.place.name) } : {}),
        rows,
        empty: say(locale, 'noRows'),
      };
    }
    case 'energy': {
      const figures: DeskHomeboxFigure[] = [
        { sign: 'sun', label: say(locale, 'sun'), value: kw(v.sun, locale) },
        ...(v.battery
          ? [{ sign: 'battery' as const, label: say(locale, 'battery'), value: pct(v.battery.percent) }]
          : []),
        { sign: 'grid', label: say(locale, 'grid'), value: kw(v.grid, locale) },
        { sign: 'using', label: say(locale, 'using'), value: kw(v.using, locale) },
      ];
      const share = energyShare(v, locale);
      return {
        ...base,
        show: 'energy',
        title: say(locale, 'views.energy'),
        figures,
        ...(share ? { share } : {}),
      };
    }
    case 'charger': {
      const parts =
        v.watts > 0
          ? [say(locale, 'powerNow', { power: kw(v.watts, locale) })]
          : [
              say(locale, 'notCharging'),
              ...(v.lastCharge ? [say(locale, 'lastCharge', { kwh: kwh(v.lastCharge.kWh, locale) })] : []),
            ];
      return {
        ...base,
        show: 'charger',
        title: say(locale, 'views.charger'),
        big: { value: screenText(homeboxStateWord(v.state, locale), 24) },
        line: screenText(parts.join(' · '), 120),
      };
    }
    case 'ventilation': {
      const attention = v.attention.slice(0, 2).flatMap((a) => {
        if (a.reading === null) return [];
        const word =
          a.reading.kind === 'state'
            ? homeboxStateWord(a.reading.state, locale)
            : a.reading.kind === 'on'
              ? say(locale, a.reading.on ? 'on' : 'off')
              : '';
        return word ? [`${inLine(a.name)}: ${inLine(word)}`] : [];
      });
      const parts = [...(v.temperature !== null ? [temp(v.temperature, locale)] : []), ...attention];
      return {
        ...base,
        show: 'ventilation',
        title: say(locale, 'views.ventilation'),
        big: { value: screenText(homeboxStateWord(v.state, locale), 24) },
        ...(parts.length > 0 ? { line: screenText(parts.join(' · '), 120) } : {}),
      };
    }
    case 'door': {
      const state = v.open === null ? say(locale, 'notRead') : say(locale, v.open ? 'open' : 'closed');
      const since = v.since ? whenIn(v.since, w.now, w.timeZone, locale) : '';
      const door = doorControlOf(v.device, v.open, v.controls);
      return {
        ...base,
        show: 'door',
        title: t60(v.name),
        ...(v.roomName ? { side: t40(v.roomName) } : {}),
        big: { value: screenText(state, 24) },
        ...(since ? { line: say(locale, 'since', { when: since }) } : {}),
        ...(door ? { door } : {}),
      };
    }
  }
}

/** Why a widget has nothing to show, in the screen's words. */
function homeboxProblem(error: HomeboxError, locale?: string | null): string {
  switch (error.code) {
    case 'not_paired':
    case 'not_linked':
    case 'job_off':
      return say(locale, 'notPaired');
    case 'not_found':
      return say(locale, 'gone');
    case 'unsupported_version':
      return say(locale, 'update');
    default:
      return say(locale, 'unreachable');
  }
}

/**
 * A Home widget as the screen draws it: the Home box's view now; one kept from before while the Home box doesn't
 * answer, with when it was read; else why there is none.
 */
export function homeboxResolved(
  id: string,
  ref: string,
  kept: HomeboxKept,
  w: HomeboxWords,
  opts?: Readonly<Record<string, string>>,
): Resolved {
  const refreshS = HOMEBOX_KEEP_MS / 1000;
  const part = parseHomeWidgetRef(ref)?.view === 'room' ? deskHomeboxPart(opts) : null;
  if (kept.view) {
    const view = homeboxView(id, kept.view, w, part, kept.minor);
    const stale = kept.error !== null && view.kind === 'homebox';
    if (stale) {
      // Stale views keep their last reading with "As of …" and strip all controls while the Home box is unreachable.
      const { setpoint: _sp, door: _door, rows, ...rest } = view;
      return {
        view: {
          ...rest,
          ...(rows
            ? {
                rows: rows.map(({ controls: _controls, ...r }) => r),
              }
            : {}),
          asOf: t40(say(w.locale, 'asOf', { when: whenIn(kept.view.at, w.now, w.timeZone, w.locale) })),
        },
        private: false,
        refreshS,
      };
    }
    return {
      view,
      private: false,
      refreshS,
    };
  }
  const show = parseHomeWidgetRef(ref)?.view ?? 'room';
  const text = homeboxProblem(kept.error ?? { code: 'not_paired' }, w.locale);
  return {
    view: {
      kind: 'homebox',
      id,
      show,
      ...(part ? { part } : {}),
      title: part ? say(w.locale, 'views.scenes') : homeboxViewName(show, w.locale),
      tone: 'off',
      problem: { text },
    },
    private: false,
    refreshS,
  };
}

/* Add a widget -------------------------------------------------------------------------------------------------------- */

/** The first room of the home that isn't outside, then any room: what a new Room or Climate widget shows. */
export function homeboxFirstRoom(overview: Overview | null): string | null {
  const rooms = (overview?.floors ?? []).flatMap((f) => f.rooms);
  return (rooms.find((r) => !r.outside) ?? rooms[0])?.id ?? null;
}

/** The ref each view starts with: a room for Room and Climate, a door for Door, the whole home or nothing otherwise. */
export function homeboxStartRefs(targets: { room: string | null; door: string | null }): string[] {
  return HOME_WIDGET_VIEWS.flatMap((view) => {
    switch (view) {
      case 'room':
      case 'climate':
        return targets.room ? [`homebox:${view}:${targets.room}`] : [];
      case 'door':
        return targets.door ? [`homebox:door:${targets.door}`] : [];
      default:
        return [`homebox:${view}`];
    }
  });
}

/**
 * Add a widget's item for a Home widget's ref (with `part`, the part of a Room widget it draws: its scenes); null for a
 * ref that isn't one.
 */
export function homeboxItem(
  ref: string,
  locale?: string | null,
  part: DeskHomeboxPart | null = null,
): DeskCatalogItem | null {
  const target = parseHomeWidgetRef(ref);
  if (!target) return null;
  if (part === 'scenes' && target.view === 'room')
    return {
      type: 'panel',
      ref,
      opts: { part },
      name: say(locale, 'views.scenes'),
      line: say(locale, 'lines.scenes'),
      view: 'homebox',
    };
  return {
    type: 'panel',
    ref,
    opts: {},
    name: homeboxViewName(target.view, locale),
    line: say(locale, `lines.${target.view}`),
    view: 'homebox',
  };
}

/**
 * *Home* in Add a widget (one row, as every service is): a widget for each of its views, Room and Climate in the home's
 * first room, Lights and Blinds for the whole home, Door for its first door when one is known; and once the Home box
 * speaks 2.1 (`scenes`), Scenes after Room, the first room's Room widget drawn as its scene buttons. The editor picks
 * another room, floor or door for it.
 */
export function homeboxGroup(
  targets: { room: string | null; door: string | null },
  locale?: string | null,
  has: { scenes?: boolean } = {},
): DeskCatalogGroup {
  return {
    key: 'homebox',
    label: say(locale, 'group'),
    items: homeboxStartRefs(targets).flatMap((ref) => {
      const item = homeboxItem(ref, locale);
      if (!item) return [];
      const scenes =
        has.scenes && parseHomeWidgetRef(ref)?.view === 'room' ? homeboxItem(ref, locale, 'scenes') : null;
      return scenes ? [item, scenes] : [item];
    }),
  };
}

/** Whether the linked Home box has scenes for screens (Home API 2.1); unknown until it answered, then no. */
export const homeboxHasScenes = (port: HomeboxPort | null | undefined): boolean =>
  (port?.screenMinor?.() ?? -1) >= HOMEBOX_SCENES_MINOR;

/** The group for refs asked by name (the assistant's new page): each Home widget asked, as it is. */
export function homeboxGroupFor(refs: readonly string[], locale?: string | null): DeskCatalogGroup | null {
  const items = refs.flatMap((ref) => {
    const item = homeboxItem(ref, locale);
    return item ? [item] : [];
  });
  return items.length > 0 ? { key: 'homebox', label: say(locale, 'group'), items } : null;
}

/**
 * The room and the door a new Room, Climate and Door widget start with, asked over an assistant-enabled link when
 * available (`agentAsk`): the home's rooms and its devices, a door being the first contact. Either may be unknown.
 */
export async function homeboxTargets(
  port: HomeboxPort,
  principal: SessionPrincipal,
  lang: Lang,
): Promise<{ room: string | null; door: string | null }> {
  const ask = (call: 'overview' | 'devices', input: unknown) => {
    if (port.agentAsk) {
      return port.agentAsk(call, input, lang, { deadlineMs: HOMEBOX_ASK_MS }).catch(() => null);
    }
    if (port.handleCall) {
      return port
        .handleCall(principal, { api: HOME_API, lang, call, input }, { deadlineMs: HOMEBOX_ASK_MS })
        .catch(() => null);
    }
    return Promise.resolve(null);
  };
  const [overview, devices] = await Promise.all([ask('overview', {}), ask('devices', { limit: 200 })]);
  const rooms = overview?.ok ? Overview.safeParse(overview.output) : null;
  const list = devices?.ok ? DevicesList.safeParse(devices.output) : null;
  return {
    room: homeboxFirstRoom(rooms?.success ? rooms.data : null),
    door: list?.success ? (list.data.rows.find((r) => r.kind === 'contact')?.id ?? null) : null,
  };
}
