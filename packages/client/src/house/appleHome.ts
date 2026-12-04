/**
 * House settings → Apple Home, shared by web and phone (docs/decisions/house-homekit-bridge.md): whether the box
 * offers it, the owner's picks as a draft (everyday devices, doors, the bridge-wide door default and a door's own
 * “may also open”), starting from what Home Assistant showed, the 149-device limit, and the status in words. Pure; the
 * words are `HOUSE_APPLE_HOME_WORDS`.
 */
import {
  APPLE_HOME_MAX_BRIDGED,
  appleHomePickedIds,
  type HouseAppleHomeBridgeStatus,
  type HouseAppleHomeDefaultDoorPolicy,
  type HouseAppleHomePicks,
  normalizeAppleHomePicks,
} from '@whombat/core';
import type {
  HouseAppleHomeDeviceItem,
  HouseAppleHomeDevicesFilter,
  HouseAppleHomeFromHaResponse,
  HouseAppleHomeResponse,
} from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { HOUSE_APPLE_HOME_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { clientTree } from '../i18n/catalog';
import { HOUSE_APPLE_HOME_WORDS } from '../i18n/messages/houseAppleHome';

/** The Apple Home words in `locale` (English when none is given). */
export function houseAppleHomeWords(locale?: string | null) {
  return clientTree(locale, HOUSE_APPLE_HOME_WORDS);
}

/** The picker's filters: every device it can show, or only those picked. */
export const APPLE_HOME_FILTERS: readonly HouseAppleHomeDevicesFilter[] = ['all', 'picked'];

/** Whether House settings offers Apple Home: the owner's, on a box at the Apple Home minor. */
export function houseAppleHomeAvailable(input: {
  protocol: ProtocolVersion | null | undefined;
  owner: boolean;
}): boolean {
  return input.owner && protocolAtLeast(input.protocol, HOUSE_APPLE_HOME_MINOR);
}

/** How many devices the picks show, each once (everyday and door picks together). */
export function appleHomePickCount(picks: HouseAppleHomePicks): number {
  return appleHomePickedIds(picks).length;
}

/** How many picks over the limit, or 0: Apple Home shows at most 149 devices from one bridge. */
export function appleHomeOverLimit(picks: HouseAppleHomePicks, max = APPLE_HOME_MAX_BRIDGED): number {
  return Math.max(0, appleHomePickCount(picks) - max);
}

function withIds(ids: readonly string[], id: string, on: boolean): string[] {
  const rest = ids.filter((x) => x !== id);
  return on ? [...rest, id] : rest;
}

/** Shows a device's everyday controls and readings in Apple Home, or stops. */
export function setAppleHomeEveryday(
  picks: HouseAppleHomePicks,
  deviceId: string,
  on: boolean,
): HouseAppleHomePicks {
  return { ...picks, exposedDeviceIds: withIds(picks.exposedDeviceIds, deviceId, on) };
}

/** Shows a device's door, lock, gate or alarm in Apple Home, or stops (its own “may also open” goes with it). */
export function setAppleHomeDoor(
  picks: HouseAppleHomePicks,
  deviceId: string,
  on: boolean,
): HouseAppleHomePicks {
  const devicePolicies = { ...picks.doors.devicePolicies };
  if (!on) delete devicePolicies[deviceId];
  return {
    ...picks,
    doors: {
      ...picks.doors,
      exposedDeviceIds: withIds(picks.doors.exposedDeviceIds, deviceId, on),
      devicePolicies,
    },
  };
}

/**
 * Lets Apple Home open, unlock or disarm one picked door, or takes that back: only ever one device's own choice, never
 * for every door at once.
 */
export function setAppleHomeDoorAllow(
  picks: HouseAppleHomePicks,
  deviceId: string,
  allow: boolean,
): HouseAppleHomePicks {
  const devicePolicies = { ...picks.doors.devicePolicies };
  if (allow && picks.doors.exposedDeviceIds.includes(deviceId)) devicePolicies[deviceId] = 'allow_act';
  else delete devicePolicies[deviceId];
  return { ...picks, doors: { ...picks.doors, devicePolicies } };
}

/** What Apple Home may do with every picked door that has no choice of its own: only show it, or lock and arm. */
export function setAppleHomeDoorDefault(
  picks: HouseAppleHomePicks,
  policy: HouseAppleHomeDefaultDoorPolicy,
): HouseAppleHomePicks {
  return { ...picks, doors: { ...picks.doors, actionPolicy: policy } };
}

/** Whether the owner let Apple Home open, unlock or disarm this door. */
export function appleHomeDoorAllowed(picks: HouseAppleHomePicks, deviceId: string): boolean {
  return picks.doors.devicePolicies[deviceId] === 'allow_act';
}

/** Whether a door could ever be moved from Apple Home (a pulse door or a lock with a code only shows). */
export function appleHomeDoorCanAct(device: Pick<HouseAppleHomeDeviceItem, 'door'>): boolean {
  return Boolean(device.door && device.door.kind !== 'contact' && device.door.commands.length > 0);
}

/** The devices Home Assistant's own bridge showed, each once (one device can be both everyday and a door). */
export function appleHomeFromHaIds(
  fromHa: Pick<HouseAppleHomeFromHaResponse, 'exposedDeviceIds' | 'doorDeviceIds'>,
): string[] {
  return [...new Set([...fromHa.exposedDeviceIds, ...fromHa.doorDeviceIds])];
}

/** Adds what Home Assistant's own bridge showed to the picks; nothing is saved until the owner saves. */
export function appleHomeWithFromHa(
  picks: HouseAppleHomePicks,
  fromHa: Pick<HouseAppleHomeFromHaResponse, 'exposedDeviceIds' | 'doorDeviceIds'>,
): HouseAppleHomePicks {
  return {
    ...picks,
    exposedDeviceIds: [...new Set([...picks.exposedDeviceIds, ...fromHa.exposedDeviceIds])],
    doors: {
      ...picks.doors,
      exposedDeviceIds: [...new Set([...picks.doors.exposedDeviceIds, ...fromHa.doorDeviceIds])],
    },
  };
}

/** Whether two sets of picks say the same, order aside. */
export function sameAppleHomePicks(a: HouseAppleHomePicks, b: HouseAppleHomePicks): boolean {
  const key = (p: HouseAppleHomePicks) => {
    const n = normalizeAppleHomePicks(p);
    return JSON.stringify({
      e: [...n.exposedDeviceIds].sort(),
      d: [...n.doors.exposedDeviceIds].sort(),
      a: n.doors.actionPolicy,
      p: n.doors.devicePolicies,
    });
  };
  return key(a) === key(b);
}

/** How often the open Apple Home page reads the bridge again while it starts, or after it failed. */
export const APPLE_HOME_POLL_SOON_MS = 2_500;
/** How often the open Apple Home page reads a running (or paused) bridge again. */
export const APPLE_HOME_POLL_RUNNING_MS = 30_000;

/**
 * How long the open Apple Home page waits before it reads the bridge's status again, or false while it is off. No
 * event carries the status, so the page asks: soon while it starts or tries again, now and then while it runs.
 */
export function appleHomePollMs(
  page: Pick<HouseAppleHomeResponse, 'available' | 'enabled' | 'bridge'> | undefined,
): number | false {
  if (!page?.available || !page.enabled) return false;
  return page.bridge.state === 'running' || page.bridge.state === 'paused'
    ? APPLE_HOME_POLL_RUNNING_MS
    : APPLE_HOME_POLL_SOON_MS;
}

/** House settings' Apple Home row: off, or on with how many devices it shows. */
export function formatAppleHomeRow(
  enabled: boolean,
  picks: HouseAppleHomePicks,
  locale?: string | null,
): string {
  const w = houseAppleHomeWords(locale).row;
  return enabled ? w.on(appleHomePickCount(picks)) : w.off;
}

/** The bridge's state in a title and a line: running with what it shows and who paired, or why it isn't. */
export function formatAppleHomeStatus(
  bridge: Pick<HouseAppleHomeBridgeStatus, 'state' | 'problem' | 'paired' | 'bridgedCount'> & {
    controllers: readonly unknown[];
  },
  locale?: string | null,
): { title: string; line: string } {
  const w = houseAppleHomeWords(locale);
  const title = w.state[bridge.state];
  if (bridge.problem) return { title, line: w.problem[bridge.problem] };
  if (bridge.state === 'paused') return { title, line: w.pausedLine };
  if (bridge.state !== 'running') return { title, line: '' };
  const paired = bridge.paired ? w.paired(Math.max(1, bridge.controllers.length)) : w.notPaired;
  return { title, line: `${w.shown(bridge.bridgedCount)} · ${paired}` };
}

/** What a device is, for its row in the picker: its door's kind, or everyday. */
export function formatAppleHomeDeviceKind(
  device: Pick<HouseAppleHomeDeviceItem, 'door' | 'everyday'>,
  locale?: string | null,
): string {
  const w = houseAppleHomeWords(locale).kinds;
  const parts = [device.everyday ? w.everyday : null, device.door ? w[device.door.kind] : null];
  return parts.filter(Boolean).join(' · ');
}

/** A refusal of an Apple Home op in the owner's words; null when it isn't one of Apple Home's own. */
export function formatAppleHomeError(code: string | null | undefined, locale?: string | null): string | null {
  const w = houseAppleHomeWords(locale).error;
  if (code === 'already_exists') return w.already_exists;
  if (code === 'too_many_devices') return interpolate(w.too_many_devices, { max: APPLE_HOME_MAX_BRIDGED });
  return null;
}
