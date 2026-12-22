/**
 * Quick everyday access on a Home box (Home API 2.8; docs/decisions/home.md): what a favourite tile shows and what one
 * tap on it does, keeping the person's own list in order (add, remove, move), the choices to add from, and the words
 * after “All lights off”. Pure, so the web, the phone and the wall screen act the same.
 */
import type { DeviceKind, DeviceRow, Reading } from '@whombat/home-api';
import {
  type ControlValue,
  type FavouriteRef,
  type FavouriteRow,
  favouriteRefKey,
  HOME_FAVOURITES_MAX,
  HOME_FAVOURITES_MINOR,
  type HomeApiVersion,
  type HomeError,
  type LightsOffOutput,
  type SceneRow,
} from '@whombat/home-api/v2';
import { homeBlindText } from '../homeBox/control';
import { formatHomeReading } from '../homeBox/format';
import { clientTree } from '../i18n/catalog';
import { HOME_QUICK_WORDS } from '../i18n/messages/homeQuickAccess';

/** Whether a Home box speaks favourites, “All lights off” and so the wall screen: Home API 2.8 on. */
export function homeQuickAccessSpoken(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_FAVOURITES_MINOR;
}

export function homeQuickWords(locale?: string | null) {
  return clientTree(locale, HOME_QUICK_WORDS);
}
export type HomeQuickWords = ReturnType<typeof homeQuickWords>;

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

/* A tile ---------------------------------------------------------------------------------------------------------- */

/** What one tap on a favourite does. */
export type FavouriteAction =
  /** Sets the value: a light or switch on or off, a blind open or closed. */
  | { kind: 'control'; device: string; control: string; value: ControlValue }
  /** Applies the scene. */
  | { kind: 'scene'; scene: string }
  /** Opens the device's page: a value that one tap can't sensibly set (a thermostat, a level, a read-only sensor). */
  | { kind: 'open'; device: string };

export type FavouriteIcon = 'light' | 'blind' | 'climate' | 'power' | 'scene' | 'sensor';

export interface FavouriteTileView {
  /** `value:<id>` or `scene:<id>`, as `favouriteRefKey`. */
  key: string;
  ref: FavouriteRef;
  title: string;
  /** Its room, or “Whole home”. */
  place: string;
  /** What it reads now: “On”, “Open”, “21.0 °C”; a scene says “Tap to apply”. */
  state: string;
  /** On, or open: the tile is lit. */
  on: boolean;
  icon: FavouriteIcon;
  action: FavouriteAction;
  /** What the tap does, for a screen reader: “Switch off Ceiling”. */
  label: string;
}

function iconOf(kind: DeviceKind): FavouriteIcon {
  switch (kind) {
    case 'light':
      return 'light';
    case 'blind':
    case 'valve':
      return 'blind';
    // Their state only: a favourite never opens one.
    case 'gate':
    case 'garage':
    case 'lock':
      return 'sensor';
    case 'climate':
    case 'ventilation':
      return 'climate';
    case 'power':
    case 'charger':
    case 'energy':
      return 'power';
    default:
      return 'sensor';
  }
}

/** A tile's whole view: what it shows and what one tap does. */
export function favouriteTile(row: FavouriteRow, locale?: string | null): FavouriteTileView {
  const w = homeQuickWords(locale).favourites;
  const key = favouriteRefKey(row.kind === 'value' ? { kind: 'value', value: row.value } : row);
  const place = row.roomName ?? w.wholeHome;
  if (row.kind === 'scene')
    return {
      key,
      ref: { kind: 'scene', scene: row.scene },
      title: row.name,
      place,
      state: w.applyScene,
      on: false,
      icon: 'scene',
      action: { kind: 'scene', scene: row.scene },
      label: fill(w.apply, { name: row.name }),
    };
  const action = favouriteAction(row);
  const name = row.deviceName;
  const reading = row.reading;
  const blind = row.control?.range.kind === 'number' && row.deviceKind === 'blind';
  const state =
    blind && reading?.kind === 'number'
      ? homeBlindText(reading.value, { locale })
      : formatHomeReading(reading, locale);
  const label =
    action.kind !== 'control'
      ? fill(w.show, { name })
      : action.value === true
        ? fill(row.control?.range.kind === 'on' ? w.switchOn : w.openIt, { name })
        : action.value === false
          ? fill(row.control?.range.kind === 'on' ? w.switchOff : w.closeIt, { name })
          : // A blind by its position: open when it is closed at all, else close it.
            fill(action.value === favouriteOpenValue(row) ? w.openIt : w.closeIt, { name });
  return {
    key,
    ref: { kind: 'value', value: row.value },
    title: name,
    place,
    state,
    on: isOn(reading),
    icon: iconOf(row.deviceKind),
    action,
    label,
  };
}

function isOn(reading: Reading | null): boolean {
  if (!reading) return false;
  if (reading.kind === 'on') return reading.on;
  if (reading.kind === 'open') return reading.open;
  return false;
}

/** The position that opens a blind: its range's least closed. */
function favouriteOpenValue(row: Extract<FavouriteRow, { kind: 'value' }>): number | null {
  const range = row.control?.range;
  return range?.kind === 'number' ? range.min : null;
}

/** What one tap on a value does. */
export function favouriteAction(row: Extract<FavouriteRow, { kind: 'value' }>): FavouriteAction {
  const control = row.control;
  const open: FavouriteAction = { kind: 'open', device: row.device };
  if (!control) return open;
  const reading = row.reading;
  const set = (value: ControlValue): FavouriteAction => ({
    kind: 'control',
    device: row.device,
    control: control.word,
    value,
  });
  switch (control.range.kind) {
    case 'on':
      return set(!(reading?.kind === 'on' && reading.on));
    case 'open':
      return set(!(reading?.kind === 'open' && reading.open));
    case 'number': {
      // Only a blind's position flips in one tap (its range runs from open to closed); a thermostat or a level opens.
      if (row.deviceKind !== 'blind') return open;
      const { min, max } = control.range;
      const now = reading?.kind === 'number' ? reading.value : min;
      return set(now > min ? min : max);
    }
    default:
      return open;
  }
}

/* The list ------------------------------------------------------------------------------------------------------- */

/** The saved references of resolved rows, in their order. */
export function favouriteRefsOf(rows: readonly FavouriteRow[]): FavouriteRef[] {
  return rows.map((r) =>
    r.kind === 'value' ? { kind: 'value', value: r.value } : { kind: 'scene', scene: r.scene },
  );
}

/** The list with `ref` added at the end; unchanged when it is there already or the list is full. */
export function withFavourite(list: readonly FavouriteRef[], ref: FavouriteRef): FavouriteRef[] {
  const key = favouriteRefKey(ref);
  if (list.length >= HOME_FAVOURITES_MAX || list.some((r) => favouriteRefKey(r) === key)) return [...list];
  return [...list, ref];
}

/** The list without the favourite of `key`. */
export function withoutFavourite(list: readonly FavouriteRef[], key: string): FavouriteRef[] {
  return list.filter((r) => favouriteRefKey(r) !== key);
}

/** The list with the favourite of `key` moved one place earlier (-1) or later (1); unchanged at either end. */
export function movedFavourite(list: readonly FavouriteRef[], key: string, by: -1 | 1): FavouriteRef[] {
  const out = [...list];
  const from = out.findIndex((r) => favouriteRefKey(r) === key);
  const to = from + by;
  if (from < 0 || to < 0 || to >= out.length) return out;
  const [item] = out.splice(from, 1);
  if (item) out.splice(to, 0, item);
  return out;
}

/* Adding --------------------------------------------------------------------------------------------------------- */

export interface FavouriteChoice {
  ref: FavouriteRef;
  key: string;
  title: string;
  /** The room, or “Whole home”; for a value that isn't the device's main one, its name too. */
  sub: string;
  icon: FavouriteIcon;
  /** It is a favourite already. */
  added: boolean;
}

/**
 * What can be added: the scenes, then each device's main value and its other settable values, by room as the Home box
 * lists them, filtered by `find` (a name, a room). Values nothing can read or set are left out.
 */
export function favouriteChoices(
  devices: readonly DeviceRow[],
  scenes: readonly Pick<SceneRow, 'scene' | 'name' | 'room'>[],
  roomNames: ReadonlyMap<string, string>,
  chosen: readonly FavouriteRef[],
  find: string,
  locale?: string | null,
): { scenes: FavouriteChoice[]; devices: FavouriteChoice[] } {
  const w = homeQuickWords(locale).favourites;
  const keys = new Set(chosen.map(favouriteRefKey));
  const needle = find.trim().toLocaleLowerCase();
  const matches = (...texts: (string | null | undefined)[]) =>
    !needle || texts.some((t) => t?.toLocaleLowerCase().includes(needle));
  const sceneChoices = scenes
    .map((s): FavouriteChoice => {
      const ref: FavouriteRef = { kind: 'scene', scene: s.scene };
      const key = favouriteRefKey(ref);
      return {
        ref,
        key,
        title: s.name,
        sub: s.room ? (roomNames.get(s.room) ?? w.wholeHome) : w.wholeHome,
        icon: 'scene',
        added: keys.has(key),
      };
    })
    .filter((c) => matches(c.title, c.sub));
  const deviceChoices: FavouriteChoice[] = [];
  for (const row of devices) {
    const place = row.roomName ?? w.wholeHome;
    if (!matches(row.name, row.roomName)) continue;
    const values = [row.main, ...row.more.filter((v) => v.writable)].filter(
      (v): v is NonNullable<typeof v> => v !== null,
    );
    values.forEach((v, i) => {
      const ref: FavouriteRef = { kind: 'value', value: v.id };
      const key = favouriteRefKey(ref);
      if (deviceChoices.some((c) => c.key === key)) return;
      deviceChoices.push({
        ref,
        key,
        title: row.name,
        sub: i === 0 ? place : `${place} · ${v.name}`,
        icon: iconOf(row.kind),
        added: keys.has(key),
      });
    });
  }
  return { scenes: sceneChoices, devices: deviceChoices };
}

/* All lights off -------------------------------------------------------------------------------------------------- */

/** The line after “All lights off”: “Switched off 7 lights; 1 didn’t answer”, or that all were off already. */
export function lightsOffText(out: LightsOffOutput, locale?: string | null): string {
  const w = homeQuickWords(locale).lightsOff;
  const failed = out.failed.length;
  if (out.switched === 0 && failed === 0) return w.allOff;
  const parts = [];
  if (out.switched > 0 || failed === 0) parts.push(w.switched(out.switched, { count: out.switched }));
  if (failed > 0) parts.push(w.noAnswer(failed, { count: failed }));
  return parts.join('; ');
}

/** Why “All lights off” did nothing, in plain words; null for a refusal the shared words already say. */
export function lightsOffErrorText(error: HomeError | null, locale?: string | null): string {
  const w = homeQuickWords(locale).lightsOff;
  if (error?.code === 'paused') return error.by ? fill(w.pausedBy, { by: error.by }) : w.paused;
  if (error?.code === 'not_found') return w.notFound;
  return w.failed;
}

/** Fills a quick-access line's `{holes}`. */
export function fillQuick(text: string, vars: Record<string, string | number>): string {
  return fill(text, vars);
}
