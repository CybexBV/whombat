/**
 * The owner's device lists in House settings (`house.devices`): which device needs a word, which shows under Doors and
 * gates and whether the owner's mark decides that, and which list a device belongs in. Pure over the stored rows, so
 * the lists say exactly what the House page will show.
 */
import {
  classifyCapability,
  compareHouseRoomDevices,
  type HouseDeviceClass,
  type HouseDevicesFilter,
  type HouseSettingsDeviceItem,
  reportsADoor,
} from '@whombat/core';
import type { houseCapabilities, houseDevices } from '../db/schema/index';

type DeviceRow = typeof houseDevices.$inferSelect;
type CapabilityRow = typeof houseCapabilities.$inferSelect;

/** How one capability classifies, as the House page will: with the device's own class, or with the one given. */
function classify(
  dev: DeviceRow,
  cap: CapabilityRow,
  roomName: string | null,
  sourceReadOnly: boolean,
  asClass?: HouseDeviceClass,
) {
  return classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: asClass ?? dev.deviceClass,
    ownerSetClass: asClass !== undefined || dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    doorKind: cap.meta.doorKind,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || sourceReadOnly,
    needsCode: cap.meta.needsCode,
    needsClass: cap.meta.needsClass,
    entityCategory: cap.meta.entityCategory,
  });
}

/** Whether a switch, button or cover on it still waits for the owner's word (everyday, a door, or only them). */
export function deviceNeedsClass(
  dev: DeviceRow,
  caps: readonly CapabilityRow[],
  roomName: string | null,
  sourceReadOnly: boolean,
): boolean {
  if (dev.ownerSetClass || dev.goneAt !== null || dev.hidden) return false;
  return caps.some((c) => classify(dev, c, roomName, sourceReadOnly).needsClass);
}

/**
 * Whether it works as a door now (a lock, the alarm, a switch, button or cover that opens something), and whether the
 * owner may switch that in Doors and gates. Taking a door out (marking it everyday) lets everyone who uses lights open
 * it without a question, so only a door found by its name, or one the owner marked, may be taken out; a door known by
 * what it is (`reportsADoor`) stays. Putting a device in only ever narrows who may use it, but never offers a device
 * the owner keeps to themselves (marking it a door would let people with door access in) nor one that still waits for
 * the owner's word, which has its own place.
 */
export function deviceDoorFacts(
  dev: DeviceRow,
  caps: readonly CapabilityRow[],
  roomName: string | null,
  sourceReadOnly: boolean,
): { door: boolean; doorChoice: boolean } {
  const isDoor = (asClass?: HouseDeviceClass) =>
    caps.some((c) => classify(dev, c, roomName, sourceReadOnly, asClass).doorKind !== null);
  const door = isDoor();
  const markDecides = isDoor('door') && !isDoor('everyday');
  const keptToOwner = dev.ownerSetClass && dev.deviceClass === 'owner';
  if (!markDecides || keptToOwner) return { door, doorChoice: false };
  if (door) {
    const knownByWhatItIs = caps.some((c) =>
      reportsADoor({ kind: c.kind, entityDeviceClass: c.meta.deviceClass, doorKind: c.meta.doorKind }),
    );
    return { door, doorChoice: !knownByWhatItIs };
  }
  return { door, doorChoice: !deviceNeedsClass(dev, caps, roomName, sourceReadOnly) };
}

type ListItem = Pick<
  HouseSettingsDeviceItem,
  'placement' | 'ambiguous' | 'needsClass' | 'gone' | 'hidden' | 'door' | 'doorChoice'
>;

/**
 * Whether a device belongs in the list `filter` names (before the search and the source). `sourceOn` is false when its
 * source is switched off: the House page leaves its devices out, so the lists of what it shows do too.
 */
export function inDevicesList(item: ListItem, filter: HouseDevicesFilter, sourceOn = true): boolean {
  // Hidden and gone devices show nowhere on the House page, so they are in none of its lists.
  const shown = !item.gone && !item.hidden && sourceOn;
  switch (filter) {
    case 'all':
      return true;
    case 'to_place':
      return item.placement === 'unplaced' || item.ambiguous;
    case 'to_mark':
      return item.needsClass;
    case 'gone':
      return item.gone;
    // Doors and gates leave out a device not in a room yet, as the House page does.
    case 'doors':
      return shown && item.placement !== 'unplaced' && item.door === true;
    case 'door_choices':
      return shown && item.placement !== 'unplaced' && item.door !== true && item.doorChoice === true;
    case 'technical':
      return shown && item.placement === 'technical';
    // A door or gate has its own part, Doors and gates, so Technical doesn't offer it.
    case 'technical_choices':
      return shown && item.placement !== 'technical' && item.door !== true;
  }
}

/**
 * A list's order: Technical as the House page shows it (as a room's devices: their position, then the name), every
 * other list by name.
 */
export function compareInDevicesList(
  filter: HouseDevicesFilter,
  a: { item: Pick<HouseSettingsDeviceItem, 'id' | 'name'>; position: number },
  b: { item: Pick<HouseSettingsDeviceItem, 'id' | 'name'>; position: number },
): number {
  if (filter === 'technical')
    return compareHouseRoomDevices(
      { position: a.position, name: a.item.name, id: a.item.id },
      { position: b.position, name: b.item.name, id: b.item.id },
    );
  return a.item.name.localeCompare(b.item.name) || a.item.id.localeCompare(b.item.id);
}

/**
 * Whombat's own alarm as Doors and gates lists it: the House page shows it there while it is on, always (it has no
 * device row to mark), so the list and the count do too.
 */
export function alarmDoorItem(alarm: {
  deviceId: string;
  sourceId: string;
  config: { name: string; enabled: boolean };
}): HouseSettingsDeviceItem | null {
  if (!alarm.config.enabled) return null;
  return {
    id: alarm.deviceId,
    name: alarm.config.name,
    nameKey: null,
    nameNumber: null,
    placement: 'room',
    roomId: null,
    deviceClass: 'door',
    ownerSetClass: true,
    needsClass: false,
    hidden: false,
    available: true,
    ambiguous: false,
    unregistered: false,
    gone: false,
    missingSince: null,
    climateLimits: null,
    engine: 'native',
    sourceId: alarm.sourceId,
    capabilityCount: 1,
    primaryKinds: ['alarm'],
    pairedContactId: null,
    door: true,
    doorChoice: false,
    position: 0,
  };
}
