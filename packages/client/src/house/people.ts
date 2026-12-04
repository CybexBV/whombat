/**
 * Whombat House people and alerts, shared by web and mobile: who is home as the People row says it, the viewer's own
 * sharing line, the house's circle, the lines for what needs a look, and the freezer and fridge watches. Pure: no
 * React, no I/O. Presence and camera still hooks are in `@whombat/client/react` (`react/house.ts`).
 */
import type {
  HouseAlert,
  HouseColdWatch,
  HouseColdWatchKind,
  HouseMyPresence,
  HousePersonPresence,
  HouseSettingsDeviceItem,
  HouseSpot,
  HouseTempUnit,
} from '@whombat/core';
import {
  formatHouseAlert,
  HOUSE_COLD_WATCH_MAX_C,
  HOUSE_COLD_WATCH_MIN_C,
  HOUSE_SPOT_RADIUS_MAX_M,
  HOUSE_SPOT_RADIUS_MIN_M,
} from '@whombat/core';
import {
  HOUSE_PRESENCE_ALERTS_MINOR,
  type ProtocolVersion,
  protocolAtLeast,
} from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { HOUSE_PEOPLE_WORDS } from '../i18n/messages/housePeople';
import { formatHouseTime } from './format';

function fmt(template: string, vars: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k] ?? ''));
}

/** Localized House people and alert words in the given locale (English when omitted). */
export function housePeopleWords(locale?: string | null) {
  return clientTree(locale, HOUSE_PEOPLE_WORDS);
}

/** True when this box knows People, house alerts and camera stills (`house.presence`, `house.image`). */
export function housePeopleAvailable(protocol: ProtocolVersion | null | undefined): boolean {
  return protocolAtLeast(protocol, HOUSE_PRESENCE_ALERTS_MINOR);
}

/** What the People row says under a person's name: Home, Away, “Not sharing where they are”, or not known. */
export function housePersonLine(person: Pick<HousePersonPresence, 'status'>, locale?: string | null): string {
  const w = housePeopleWords(locale).status;
  switch (person.status) {
    case 'home':
      return w.home;
    case 'away':
      return w.away;
    case 'not_sharing':
      return w.notSharing;
    default:
      return w.unknown;
  }
}

/** A person's name as the People row shows it (their short name when they have one). */
export function housePersonName(person: Pick<HousePersonPresence, 'name' | 'shortName'>): string {
  return person.shortName?.trim() || person.name;
}

/** The People row: the viewer first, then everyone else as the box sends them. */
export function housePeopleInOrder<T extends Pick<HousePersonPresence, 'principalId'>>(
  people: readonly T[],
  meId: string | null | undefined,
): T[] {
  if (!meId) return [...people];
  const me = people.filter((p) => p.principalId === meId);
  return [...me, ...people.filter((p) => p.principalId !== meId)];
}

/** The viewer's own line in “Your sharing”: Home since 18:02, not sharing, or why it isn't known. */
export function houseMyPresenceLine(
  me: Pick<HouseMyPresence, 'sharing' | 'status' | 'since' | 'unknownReason'>,
  locale?: string | null,
  opts?: { timeZone?: string },
): string {
  const w = housePeopleWords(locale).me;
  if (!me.sharing || me.status === 'not_sharing') return w.notSharing;
  if (me.status === 'home' || me.status === 'away') {
    if (!me.since) return me.status === 'home' ? w.homeNow : w.awayNow;
    const when = formatHouseTime(me.since, {
      locale,
      ...(opts?.timeZone ? { timeZone: opts.timeZone } : {}),
    });
    return fmt(me.status === 'home' ? w.home : w.away, { when });
  }
  return w.unknown[me.unknownReason ?? 'no_report'];
}

/**
 * The status in “Your sharing” where there is no switch (the web): Home or Away as the box has it, why it isn't known,
 * or not sharing, with where it is turned on (the phone app reports it).
 */
export function houseMySharingStatus(
  me: Pick<HouseMyPresence, 'sharing' | 'status' | 'since' | 'unknownReason'>,
  locale?: string | null,
  opts?: { timeZone?: string },
): { status: string; why: string | null } {
  const w = housePeopleWords(locale).me;
  if (!me.sharing || me.status === 'not_sharing') return { status: w.notSharing, why: w.fromThePhone };
  if (me.status === 'home' || me.status === 'away')
    return { status: houseMyPresenceLine(me, locale, opts), why: null };
  return { status: w.notKnownYet, why: w.unknown[me.unknownReason ?? 'no_report'] };
}

/** The house circle's line in House settings. */
export function houseSpotLine(spot: HouseSpot | null | undefined, locale?: string | null): string {
  const w = housePeopleWords(locale).spot;
  if (!spot) return w.none;
  return spot.label
    ? fmt(w.line, { radius: spot.radiusM, label: spot.label })
    : fmt(w.lineNoLabel, { radius: spot.radiusM });
}

/** The radii the circle steps through, from a flat to a farm. */
export const HOUSE_SPOT_RADIUS_STEPS: readonly number[] = [
  50, 75, 100, 150, 200, 300, 500, 750, 1000, 1500, 2000,
];

/** The next radius up or down the steps, within what the box takes. */
export function houseSpotRadiusStep(radiusM: number, direction: 1 | -1): number {
  const steps = HOUSE_SPOT_RADIUS_STEPS;
  if (direction > 0) return steps.find((r) => r > radiusM) ?? HOUSE_SPOT_RADIUS_MAX_M;
  return [...steps].reverse().find((r) => r < radiusM) ?? HOUSE_SPOT_RADIUS_MIN_M;
}

/** A spot typed by hand, rounded to about a metre, or null when the numbers don't make a place. */
export function houseSpotFromInput(input: {
  lat: string;
  lon: string;
  radiusM: number;
  label?: string;
}): HouseSpot | null {
  const lat = Number(input.lat.trim().replace(',', '.'));
  const lon = Number(input.lon.trim().replace(',', '.'));
  if (!input.lat.trim() || !input.lon.trim() || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;
  if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
  const radiusM = Math.min(
    HOUSE_SPOT_RADIUS_MAX_M,
    Math.max(HOUSE_SPOT_RADIUS_MIN_M, Math.round(input.radiusM)),
  );
  const label = input.label?.trim();
  return {
    lat: Math.round(lat * 1e5) / 1e5,
    lon: Math.round(lon * 1e5) / 1e5,
    radiusM,
    ...(label ? { label: label.slice(0, 120) } : {}),
  };
}

/** “1 thing needs a look” for the summary line, or null when nothing does (or the viewer doesn't get alerts). */
export function houseNeedsLookLine(count: number | null | undefined, locale?: string | null): string | null {
  if (!count || count < 1) return null;
  return housePeopleWords(locale).alerts.needsLook(count);
}

export interface HouseAlertLine {
  id: string;
  /** The control it is about, so a room's reading can carry its own line. */
  capabilityId: string | null;
  title: string;
  detail: string;
  /** The short note a room or tile line carries (“−8° · warm”). */
  note: string;
  tone: HouseAlert['tone'];
  urgent: boolean;
  roomId: string | null;
  deviceId: string | null;
}

/** The House page's alert lines, phrased by the shared alert words (the box sends them most urgent first). */
export function houseAlertLines(
  alerts: readonly HouseAlert[] | null | undefined,
  locale?: string | null,
  opts?: { timeZone?: string },
): HouseAlertLine[] {
  return (alerts ?? []).map((alert) => {
    const words = formatHouseAlert(alert, locale, opts);
    return {
      id: alert.id,
      capabilityId: alert.capabilityId ?? null,
      title: words.title,
      detail: words.detail,
      note: words.note,
      tone: alert.tone,
      urgent: alert.urgent,
      roomId: alert.roomId,
      deviceId: alert.deviceId,
    };
  });
}

/** What a room's tile or row says for its most urgent alert (“Freezer is warm”), or null when all is well there. */
export function houseRoomAlertNote(
  alerts: readonly HouseAlert[] | null | undefined,
  locale?: string | null,
  opts?: { timeZone?: string },
): string | null {
  const first = alerts?.[0];
  return first ? formatHouseAlert(first, locale, opts).title : null;
}

/**
 * A room's line with its alert, as the reference writes “18.9° · Freezer is warm”: the alert takes the place of
 * “Lights off”, and follows the lights when some are on.
 */
export function houseRoomLineWithAlert(
  parts: { temperature: string | null; roomLine: string | null; lightsOn: number },
  alertNote: string | null,
): string {
  const roomLine = alertNote && parts.lightsOn === 0 ? null : parts.roomLine;
  return [parts.temperature, roomLine, alertNote].filter(Boolean).join(' · ');
}

/** A temperature sensor that can watch a freezer or a fridge, with its device and room for the list. */
export interface HouseColdWatchRow {
  deviceId: string;
  capabilityId: string;
  deviceName: string;
  name: string;
  roomId: string | null;
  watch: HouseColdWatch | null;
}

/** Every temperature sensor the owner can mark as a freezer or a fridge, watched ones first. */
export function houseColdWatchRows(
  devices: readonly Pick<
    HouseSettingsDeviceItem,
    'id' | 'name' | 'roomId' | 'gone' | 'temperatureCapabilities'
  >[],
): HouseColdWatchRow[] {
  const rows: HouseColdWatchRow[] = [];
  for (const device of devices) {
    if (device.gone) continue;
    for (const cap of device.temperatureCapabilities ?? []) {
      rows.push({
        deviceId: device.id,
        capabilityId: cap.capabilityId,
        deviceName: device.name,
        name: cap.name,
        roomId: device.roomId,
        watch: cap.coldWatch,
      });
    }
  }
  return rows.sort((a, b) => Number(Boolean(b.watch)) - Number(Boolean(a.watch)));
}

function toC(value: number, unit: HouseTempUnit): number {
  return unit === 'F' ? ((value - 32) * 5) / 9 : value;
}

function fromC(value: number, unit: HouseTempUnit): number {
  return unit === 'F' ? (value * 9) / 5 + 32 : value;
}

/** A sensible first limit: a freezer warns above −12 °C, a fridge above 8 °C (in the house's unit). */
export function houseColdWatchDefault(kind: HouseColdWatchKind, unit: HouseTempUnit): HouseColdWatch {
  const c = kind === 'freezer' ? -12 : 8;
  return { kind, maxTemp: Math.round(fromC(c, unit)), unit };
}

/** The limit one degree up or down, kept between −40 °C and 40 °C. */
export function houseColdWatchStep(watch: HouseColdWatch, delta: number): HouseColdWatch {
  const next = Math.round(watch.maxTemp + delta);
  const c = toC(next, watch.unit);
  if (c < HOUSE_COLD_WATCH_MIN_C || c > HOUSE_COLD_WATCH_MAX_C) return watch;
  return { ...watch, maxTemp: next };
}
