/**
 * How House's sheets and pickers are put together, shared by web and mobile so both show the same rows in the
 * same order: which section a room's capability goes in, how a reading reads, the For you picker's options, and
 * the Technical row's names. Pure: no React, no I/O.
 */
import type {
  HouseCapabilityKind,
  HouseOverview,
  HouseSettingsDeviceItem,
  HouseTile,
  HouseTileRef,
  ProjectedHouseCapability,
  ProjectedHouseDevice,
} from '@whombat/core';
import { clientTree } from '../i18n/catalog';
import { HOUSE_WORDS } from '../i18n/messages/house';
import {
  formatHouseEnergy,
  formatHouseNumber,
  formatHousePower,
  formatHouseStatus,
  formatHouseTemp,
  formatHouseTime,
} from './format';

function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

export interface HouseSheetEntry {
  device: ProjectedHouseDevice;
  cap: ProjectedHouseCapability;
}

/** A device whose room sheet rows are only readings (a freezer, a charger, the watering): one section each. */
export interface HouseSheetReadingSection {
  device: ProjectedHouseDevice;
  caps: ProjectedHouseCapability[];
}

export interface HouseRoomSheetSections {
  lights: HouseSheetEntry[];
  covers: HouseSheetEntry[];
  climates: HouseSheetEntry[];
  controls: HouseSheetEntry[];
  readings: HouseSheetReadingSection[];
}

const CONTROL_KINDS: ReadonlySet<HouseCapabilityKind> = new Set(['switch', 'fan', 'button']);
const READING_KINDS: ReadonlySet<HouseCapabilityKind> = new Set(['sensor', 'energy', 'valve', 'binary']);

/**
 * Sorts a room's devices into the sheet's sections, in the reference's order: lights, blinds and windows,
 * temperature, controls, then each remaining device under its own name (“Freezer”, “Charging”, “Watering”), so a
 * reading is headed by what it measures rather than a catch-all “Readings”. Door covers stay on the doors row.
 */
export function houseRoomSheetSections(devices: readonly ProjectedHouseDevice[]): HouseRoomSheetSections {
  const out: HouseRoomSheetSections = { lights: [], covers: [], climates: [], controls: [], readings: [] };
  for (const device of devices) {
    const readingCaps: ProjectedHouseCapability[] = [];
    for (const cap of device.capabilities) {
      if (cap.kind === 'light') out.lights.push({ device, cap });
      else if (cap.kind === 'cover') {
        if (!cap.meta.doorKind) out.covers.push({ device, cap });
      } else if (cap.kind === 'climate') out.climates.push({ device, cap });
      else if (CONTROL_KINDS.has(cap.kind)) out.controls.push({ device, cap });
      else if (READING_KINDS.has(cap.kind)) readingCaps.push(cap);
    }
    if (readingCaps.length > 0) out.readings.push({ device, caps: readingCaps });
  }
  return out;
}

/** Whether a room sheet has nothing to show at all. */
export function houseRoomSheetEmpty(sections: HouseRoomSheetSections): boolean {
  return (
    sections.lights.length === 0 &&
    sections.covers.length === 0 &&
    sections.climates.length === 0 &&
    sections.controls.length === 0 &&
    sections.readings.length === 0
  );
}

/**
 * One reading in a room sheet: the value on top (“−8°”, “7.4 kW”, “Off”) and what goes with it underneath
 * (“Started 17:30 · 9.6 kWh so far”, “Since 06:35 · 4 zones”), as the reference shows them.
 */
export function formatHouseReadingRow(
  cap: Pick<ProjectedHouseCapability, 'kind' | 'available' | 'meta' | 'state'>,
  locale?: string | null,
): { value: string; line: string | null } {
  const w = clientTree(locale, HOUSE_WORDS);
  const s = cap.state;
  if (!cap.available || !s.available) return { value: w.status.unavailable, line: null };
  const since = s.lastChanged
    ? fmt(w.reading.since, { when: formatHouseTime(s.lastChanged, { locale }) })
    : null;
  const lineOf = (parts: (string | null)[]) => {
    const kept = parts.filter((p): p is string => Boolean(p));
    return kept.length > 0 ? kept.join(' · ') : null;
  };

  if (typeof s.powerW === 'number') {
    const drawing = s.powerW !== 0;
    const started =
      drawing && s.lastChanged
        ? fmt(w.reading.startedAt, { when: formatHouseTime(s.lastChanged, { locale }) })
        : since;
    const soFar =
      typeof s.energyKwh === 'number'
        ? fmt(w.reading.kwhSoFar, { kwh: formatHouseNumber(s.energyKwh, 1, locale) })
        : null;
    return { value: formatHousePower(s.powerW, { locale }), line: lineOf([started, soFar]) };
  }
  const temp =
    typeof s.temperature === 'number'
      ? s.temperature
      : cap.meta.deviceClass === 'temperature' && typeof s.value === 'number'
        ? s.value
        : null;
  if (temp !== null) {
    return { value: formatHouseTemp(temp, cap.meta.unit === '°F' ? 'F' : 'C', { locale }), line: null };
  }
  if (typeof s.on === 'boolean' || cap.kind === 'valve') {
    const detail = typeof s.value === 'string' && s.value.trim() ? s.value.trim() : null;
    return { value: s.on ? w.status.on : w.status.off, line: lineOf([since, detail]) };
  }
  if (typeof s.value === 'boolean') return { value: s.value ? w.status.on : w.status.off, line: since };
  if (typeof s.value === 'number') {
    return {
      value: formatHouseStatus(
        { kind: 'reading', value: s.value, ...(s.unit ? { unit: s.unit } : {}) },
        locale,
      ),
      line: null,
    };
  }
  if (typeof s.value === 'string' && s.value.trim()) return { value: s.value.trim(), line: since };
  if (typeof s.energyKwh === 'number') return { value: formatHouseEnergy(s.energyKwh, locale), line: null };
  return { value: w.status.unknown, line: null };
}

/** The ref a For you tile stands for. */
export function houseTileRefOf(tile: HouseTile): HouseTileRef {
  switch (tile.kind) {
    case 'room':
      return { kind: 'room', roomId: tile.roomId };
    case 'device':
      return { kind: 'device', deviceId: tile.deviceId };
    case 'scene':
      return { kind: 'scene', sceneId: tile.sceneId };
    case 'door':
      return { kind: 'door', deviceId: tile.deviceId, capabilityId: tile.capabilityId };
    case 'technical':
      return { kind: 'technical' };
  }
}

/** A stable key for a For you ref, the same for a tile and the ref that pins it. */
export function houseTileRefKey(ref: HouseTileRef): string {
  switch (ref.kind) {
    case 'room':
      return `room:${ref.roomId}`;
    case 'device':
      return `device:${ref.deviceId}`;
    case 'scene':
      return `scene:${ref.sceneId}`;
    case 'door':
      return `door:${ref.deviceId}:${ref.capabilityId}`;
    case 'technical':
      return 'technical';
  }
}

/** What an option in “Add to For you” is; each app words it from its own catalog. */
export type HouseForYouOptionKind = 'room' | 'light' | 'switch' | 'cover' | 'climate' | 'door' | 'technical';

export interface HouseForYouOption {
  key: string;
  ref: HouseTileRef;
  kind: HouseForYouOptionKind;
  /** The room, device or door's own name; null for Technical, which the app names. */
  name: string | null;
  /** Where it is: a room's group, a device's room. Shown after the kind (“Room · Ruimtes”, “Light · Woonkamer”). */
  where: string | null;
}

const DEVICE_OPTION_KINDS: readonly HouseForYouOptionKind[] = ['light', 'switch', 'cover', 'climate'];

/**
 * The options “Add to For you” offers, in the reference's order: rooms, devices, doors, then Technical, leaving out
 * what is pinned already. With a search, rooms, doors and Technical are matched here by their names (Technical by
 * the house's own name for it and the app's own word); devices come already searched by the box, which pages through
 * all of them.
 */
export function houseForYouOptions(
  overview: Pick<HouseOverview, 'forYou' | 'groups' | 'doors' | 'technical'>,
  devices: readonly Pick<
    HouseSettingsDeviceItem,
    'id' | 'name' | 'placement' | 'roomId' | 'hidden' | 'gone' | 'primaryKinds'
  >[],
  search?: { query?: string; technicalNames?: readonly string[] },
): HouseForYouOption[] {
  const pinned = new Set(overview.forYou.map((tile) => houseTileRefKey(houseTileRefOf(tile))));
  const needle = search?.query?.trim().toLocaleLowerCase() ?? '';
  const matches = (...words: (string | null | undefined)[]) =>
    !needle || words.some((word) => word?.toLocaleLowerCase().includes(needle));
  const roomNames = new Map<string, string>();
  const out: HouseForYouOption[] = [];
  const add = (option: Omit<HouseForYouOption, 'key'>) => {
    const key = houseTileRefKey(option.ref);
    if (!pinned.has(key)) out.push({ key, ...option });
  };

  for (const group of overview.groups) {
    for (const room of group.rooms) {
      roomNames.set(room.id, room.name);
      if (!matches(room.name, group.name)) continue;
      add({ ref: { kind: 'room', roomId: room.id }, kind: 'room', name: room.name, where: group.name });
    }
  }
  for (const dev of devices) {
    if (dev.hidden || dev.gone || dev.placement !== 'room') continue;
    const kind = DEVICE_OPTION_KINDS.find((k) => dev.primaryKinds.includes(k as HouseCapabilityKind));
    if (!kind) continue;
    add({
      ref: { kind: 'device', deviceId: dev.id },
      kind,
      name: dev.name,
      where: dev.roomId ? (roomNames.get(dev.roomId) ?? null) : null,
    });
  }
  for (const door of overview.doors ?? []) {
    if (!matches(door.name)) continue;
    add({
      ref: { kind: 'door', deviceId: door.deviceId, capabilityId: door.capabilityId },
      kind: 'door',
      name: door.name,
      where: null,
    });
  }
  if ((overview.technical?.length ?? 0) > 0 && matches(...(search?.technicalNames ?? []))) {
    add({ ref: { kind: 'technical' }, kind: 'technical', name: null, where: null });
  }
  return out;
}

/**
 * The Technical row's title: the devices' names in one sentence, as the reference writes it (“Warmtepomp,
 * vloerverwarming, ventilatie”), so only the first name keeps its capital.
 */
export function formatHouseTechnicalNames(names: readonly string[]): string {
  return names
    .filter((name) => name.length > 0)
    .map((name, idx) => (idx === 0 ? name : name.charAt(0).toLocaleLowerCase() + name.slice(1)))
    .join(', ');
}
