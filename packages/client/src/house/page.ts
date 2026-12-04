/**
 * How the House page words and draws its rows, shared by web and mobile: the Technical row's line, the Technical
 * tile's name and lines, what a pinned device tile looks like and does, and which door buttons show. Pure: no React,
 * no I/O.
 */
import type {
  HouseDoorAction,
  HouseDoorActionKind,
  HouseDoorKind,
  HouseEngineKind,
  HouseOverview,
  HouseSourceNotAnswering,
  HouseStatus,
  HouseTechnicalDevice,
  HouseTile,
} from '@whombat/core';
import { houseTechnicalName } from '@whombat/core';
import { clientTree } from '../i18n/catalog';
import { HOUSE_WORDS } from '../i18n/messages/house';
import {
  formatHouseName,
  formatHousePower,
  formatHouseStatus,
  formatHouseTemp,
  formatHouseTime,
} from './format';

function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/** A name in the middle of a sentence: only its first letter drops its capital, as the Technical row writes it. */
function midSentence(name: string): string {
  return name.charAt(0).toLocaleLowerCase() + name.slice(1);
}

/** The makers' own names for the sources a Technical device can come from; a device or Whombat itself has none. */
const SOURCE_NAMES: Partial<Record<HouseEngineKind, string>> = {
  homeassistant: 'Home Assistant',
  victron: 'Victron',
  protect: 'UniFi Protect',
};

type TechnicalLineDevice = Pick<
  HouseTechnicalDevice,
  'name' | 'nameKey' | 'nameNumber' | 'engine' | 'available' | 'stale' | 'status' | 'readings'
>;

function joinWithAnd(names: readonly string[], and: string): string {
  if (names.length <= 1) return names[0] ?? '';
  const head = names.slice(0, -1).join(', ');
  return fmt(and, { a: head, b: names[names.length - 1] ?? '' });
}

function reportsPower(device: TechnicalLineDevice): boolean {
  const s = device.status;
  if (s && 'powerW' in s && typeof s.powerW === 'number') return true;
  return device.readings.some((r) => r.deviceClass === 'power');
}

/** A device's state in a word or two (“34°”, “normal”, “on”), or null when it has nothing that short. */
function shortState(device: TechnicalLineDevice, locale?: string | null): string | null {
  const w = clientTree(locale, HOUSE_WORDS);
  const temp = device.readings.find(
    (r) => r.available && r.deviceClass === 'temperature' && typeof r.value === 'number',
  );
  if (temp && typeof temp.value === 'number') {
    return formatHouseTemp(temp.value, temp.unit === '°F' ? 'F' : 'C', { locale });
  }
  const s = device.status;
  if (!s) return null;
  if (s.kind === 'temperature') return formatHouseTemp(s.value, s.unit, { locale });
  if (s.kind === 'on') return midSentence(w.status.on);
  if (s.kind === 'off') return midSentence(w.status.off);
  if (s.kind === 'text') {
    const first = s.text.split(' · ')[0]?.trim() ?? '';
    if (first.length > 0 && first.length <= 16 && /^\p{L}[\p{L} -]*$/u.test(first)) return midSentence(first);
  }
  return null;
}

/**
 * The Technical row's line, from the house's own Technical devices. When everything answers: “All running
 * normally” and up to two short readings (“floor heating 34° · ventilation normal”). Devices that report power are
 * what “running” sums up; their figures are on the tile and in the sheet. When something doesn't answer: when it was
 * last heard and which devices are still live, and from where (“solar and battery live from Victron”).
 */
export function formatHouseTechnicalLine(
  technical: readonly TechnicalLineDevice[],
  sourcesNotAnswering: readonly Pick<HouseSourceNotAnswering, 'engine' | 'since'>[],
  locale?: string | null,
  opts?: { timeZone?: string },
): string {
  return houseTechnicalLineParts(technical, sourcesNotAnswering, locale, opts).join(' · ');
}

/**
 * The Technical row's line in its parts; the first says how everything is doing on its own (“All running
 * normally”, “Warmtepomp last heard 18:31”), short enough for the Technical sheet's subtitle.
 */
export function houseTechnicalLineParts(
  technical: readonly TechnicalLineDevice[],
  sourcesNotAnswering: readonly Pick<HouseSourceNotAnswering, 'engine' | 'since'>[],
  locale?: string | null,
  opts?: { timeZone?: string },
): string[] {
  if (technical.length === 0) return [];
  const w = clientTree(locale, HOUSE_WORDS);
  const nameOf = (d: TechnicalLineDevice) => formatHouseName(d.name, d.nameKey, d.nameNumber, null, locale);

  const down = technical.filter((d) => d.stale || !d.available);
  const first = down[0];
  if (first) {
    const source = sourcesNotAnswering.find((s) => s.engine === first.engine);
    const parts = [
      source
        ? fmt(w.technicalLine.lastHeard, {
            name: nameOf(first),
            when: formatHouseTime(source.since, { locale, timeZone: opts?.timeZone }),
          })
        : fmt(w.technicalLine.notAnswering, { name: nameOf(first) }),
    ];
    const live = technical.filter((d) => !d.stale && d.available);
    const engine = live[0]?.engine;
    if (engine) {
      const names = joinWithAnd(
        live.filter((d) => d.engine === engine).map((d) => midSentence(nameOf(d))),
        w.technicalLine.and,
      );
      const sourceName = SOURCE_NAMES[engine];
      parts.push(
        sourceName
          ? fmt(w.technicalLine.liveFrom, { names, source: sourceName })
          : fmt(w.technicalLine.live, { names }),
      );
    }
    return parts;
  }

  const parts = [w.technicalLine.allNormal];
  for (const device of technical) {
    if (parts.length >= 3) break;
    if (reportsPower(device)) continue;
    const state = shortState(device, locale);
    if (state) parts.push(`${midSentence(nameOf(device))} ${state}`);
  }
  return parts;
}

/**
 * The house's own name for its Technical part (its heating group, its one heat pump), which the Technical tile, the
 * sheet's subtitle and the picker show; null when there is no single one, and the apps say “Technical”.
 */
export function formatHouseTechnicalName(
  overview: Pick<HouseOverview, 'technicalGroupName' | 'technical'>,
  locale?: string | null,
): string | null {
  const own = houseTechnicalName(overview.technicalGroupName, overview.technical ?? []);
  return own ? formatHouseName(own.name, own.nameKey, own.nameNumber, null, locale) : null;
}

/** About as many characters as a Technical tile's line holds at its narrowest before it cuts. */
const TILE_LINE_CHARS = 26;

/**
 * The Technical tile's lines: each Technical status and the grid's power, one to a line, or two to a line when there
 * are more than fit and they are short, never more than `maxLines` (two unless the tile says), so a line never runs
 * past the tile. `lineChars`: how many characters a line holds, when the tile measured it (a phone's narrow tile).
 * What doesn't fit is in the Technical sheet.
 */
export function formatHouseTechnicalTileLines(
  tile: Pick<Extract<HouseTile, { kind: 'technical' }>, 'statuses' | 'gridPowerW'>,
  locale?: string | null,
  opts?: { gridAnswering?: boolean; lineChars?: number; maxLines?: number },
): string[] {
  const lineChars = opts?.lineChars ?? TILE_LINE_CHARS;
  const maxLines = Math.max(1, opts?.maxLines ?? 2);
  const parts: string[] = [];
  for (const s of tile.statuses ?? []) {
    const label = formatHouseName(s.name, s.nameKey, s.nameNumber, null, locale);
    const value =
      s.status.kind === 'power'
        ? formatHousePower(s.status.powerW, { kwOnly: true, locale })
        : formatHouseStatus(s.status, locale);
    parts.push(`${label} ${value}`);
  }
  if ((opts?.gridAnswering ?? true) && tile.gridPowerW != null) {
    const grid = formatHouseName('Grid', 'grid', null, null, locale);
    parts.push(`${grid} ${formatHousePower(tile.gridPowerW, { kwOnly: true, locale })}`);
  }
  if (parts.length <= maxLines) return parts;
  const lines: string[] = [];
  let i = 0;
  while (lines.length < maxLines && i < parts.length) {
    const a = parts[i] ?? '';
    const b = parts[i + 1];
    if (b !== undefined && a.length + 3 + b.length <= lineChars) {
      lines.push(`${a} · ${b}`);
      i += 2;
    } else {
      lines.push(a);
      i += 1;
    }
  }
  return lines;
}

type DeviceTile = Extract<HouseTile, { kind: 'device' }>;

/** What a pinned device tile's own button does: switch a light or a switch, open or close a blind; else nothing. */
export type HouseDeviceTileQuick =
  | { kind: 'toggle'; on: boolean }
  | { kind: 'cover'; command: 'open' | 'close' };

const TOGGLE_KINDS = new Set(['light', 'switch']);

function coverCommand(status: HouseStatus | null): 'open' | 'close' {
  if (status?.kind !== 'cover') return 'open';
  if (status.state === 'open' || status.state === 'opening') return 'close';
  if (status.state === 'stopped') return (status.position ?? 0) > 0 ? 'close' : 'open';
  return 'open';
}

/** Whether a pinned device tile shows lit: a light or a switch that is on. A blind or a thermostat never does. */
export function houseDeviceTileLit(tile: Pick<DeviceTile, 'capabilityKind' | 'on'>, on?: boolean): boolean {
  return TOGGLE_KINDS.has(tile.capabilityKind) && (on ?? tile.on === true);
}

/** The quick action a pinned device tile offers, or null (a thermostat, a sensor, a door, or nothing to act on). */
export function houseDeviceTileQuick(
  tile: Pick<DeviceTile, 'capabilityKind' | 'canAct' | 'available' | 'stale' | 'doorKind' | 'on' | 'status'>,
  on?: boolean,
): HouseDeviceTileQuick | null {
  if (!tile.canAct || !tile.available || tile.stale || tile.doorKind) return null;
  if (TOGGLE_KINDS.has(tile.capabilityKind)) return { kind: 'toggle', on: on ?? tile.on === true };
  if (tile.capabilityKind === 'cover') return { kind: 'cover', command: coverCommand(tile.status) };
  return null;
}

/** A pinned device tile's status word: its own status, else On or Off for a light or a switch, else nothing. */
export function formatHouseDeviceTileStatus(
  tile: Pick<DeviceTile, 'capabilityKind' | 'on' | 'status'>,
  locale?: string | null,
  on?: boolean,
): string {
  if (tile.status) return formatHouseStatus(tile.status, locale);
  if (TOGGLE_KINDS.has(tile.capabilityKind)) {
    return formatHouseStatus({ kind: (on ?? tile.on === true) ? 'on' : 'off' }, locale);
  }
  return '';
}

interface DoorLike {
  doorKind: HouseDoorKind;
  open: boolean | null;
  locked: boolean | null;
  needsCode?: boolean;
  available: boolean;
  stale: boolean;
  canAct: boolean;
  actions: readonly HouseDoorAction[];
}

/** The action a door would offer if its source answered, from its last known state. */
function lastKnownAction(door: DoorLike): HouseDoorActionKind | null {
  if (door.needsCode) return null;
  if (door.doorKind === 'pulse') return 'open';
  if (door.doorKind === 'cover') return door.open ? 'close' : 'open';
  if (door.doorKind === 'lock') return door.locked === false ? 'lock' : 'unlock';
  return null;
}

/**
 * A door's buttons. While its source doesn't answer, the buttons stay where they were, switched off, so the row
 * doesn't change shape and nobody can send a command that can't arrive.
 */
export function houseDoorButtons(door: DoorLike): { actions: HouseDoorAction[]; disabled: boolean } {
  if (door.canAct && !door.stale && door.actions.length > 0)
    return { actions: [...door.actions], disabled: false };
  if (!door.stale || !door.available) return { actions: [], disabled: true };
  if (door.actions.length > 0) return { actions: [...door.actions], disabled: true };
  const kind = lastKnownAction(door);
  return kind
    ? { actions: [{ kind, asksFirst: kind === 'open' || kind === 'unlock' }], disabled: true }
    : { actions: [], disabled: true };
}

/**
 * The positions to save when the owner moves one device a step up or down a list kept in position order (Technical's
 * devices): every device numbered by its new place, and only those whose number changes. Devices that never had an
 * order of their own (all at 0) get one with the first move. Nothing to save when the move would leave the list.
 */
export function houseMoveInList(
  devices: readonly { id: string; position?: number | undefined }[],
  id: string,
  step: -1 | 1,
): { deviceId: string; position: number }[] {
  const from = devices.findIndex((d) => d.id === id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= devices.length) return [];
  const order = [...devices];
  const [moved] = order.splice(from, 1);
  if (moved) order.splice(to, 0, moved);
  return order.flatMap((d, i) => (d.position === i ? [] : [{ deviceId: d.id, position: i }]));
}

/**
 * What a row in House settings' Doors and gates offers: a switch the owner may turn (a door found by its name, or one
 * they marked), or why it has none: a door known by what it is always shows, and one the owner keeps to themselves
 * stays theirs.
 */
export type HouseDoorRowMark = 'switch' | 'always' | 'only_you';

export function houseDoorRowMark(dev: {
  doorChoice?: boolean | undefined;
  deviceClass: string;
  ownerSetClass: boolean;
}): HouseDoorRowMark {
  if (dev.doorChoice) return 'switch';
  return dev.ownerSetClass && dev.deviceClass === 'owner' ? 'only_you' : 'always';
}

/**
 * The second line of a device's row in House settings' lists: where it is (its room, Technical, or not in a room yet;
 * nothing for Whombat's own alarm, which belongs to no room), then why a door has no switch when `mark` says so.
 */
export function houseSettingsRowLine(
  dev: { placement: string; roomId: string | null },
  input: {
    rooms: readonly { id: string; name: string }[];
    words: { technical: string; notInRoom: string; always: string; onlyYou: string };
    mark?: HouseDoorRowMark;
  },
): string {
  const where =
    dev.placement === 'technical'
      ? input.words.technical
      : dev.placement === 'unplaced'
        ? input.words.notInRoom
        : (input.rooms.find((r) => r.id === dev.roomId)?.name ?? null);
  const why =
    input.mark === 'always' ? input.words.always : input.mark === 'only_you' ? input.words.onlyYou : null;
  return [where, why].filter((part): part is string => Boolean(part)).join(' · ');
}
