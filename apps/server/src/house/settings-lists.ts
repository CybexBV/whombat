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
 * owner's mark decides that: marked a door it is one, marked everyday it isn't. Marking it “only you” keeps a switch
 * named like a door a door, so taking one out of Doors and gates marks it everyday.
 */
export function deviceDoorFacts(
  dev: DeviceRow,
  caps: readonly CapabilityRow[],
  roomName: string | null,
  sourceReadOnly: boolean,
): { door: boolean; doorChoice: boolean } {
  const isDoor = (asClass?: HouseDeviceClass) =>
    caps.some((c) => classify(dev, c, roomName, sourceReadOnly, asClass).doorKind !== null);
  return { door: isDoor(), doorChoice: isDoor('door') && !isDoor('everyday') };
}

type ListItem = Pick<
  HouseSettingsDeviceItem,
  'placement' | 'ambiguous' | 'needsClass' | 'gone' | 'hidden' | 'door' | 'doorChoice'
>;

/** Whether a device belongs in the list `filter` names (before the search and the source). */
export function inDevicesList(item: ListItem, filter: HouseDevicesFilter): boolean {
  // Hidden and gone devices show nowhere on the House page, so they are in none of its lists.
  const shown = !item.gone && !item.hidden;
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
    case 'technical_choices':
      return shown && item.placement !== 'technical';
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
