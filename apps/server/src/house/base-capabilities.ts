/**
 * Which Home Assistant capabilities House keeps a live subscription on from the start, before anyone opens a room.
 */
import { classifyCapability } from '@whombat/core';
import type { houseCapabilities, houseDevices } from '../db/schema/index';

const READING_CAPABILITY_KINDS = new Set(['sensor', 'binary', 'energy', 'camera']);

/**
 * Decides whether a Home Assistant capability joins House's always-on base subscription set.
 * Classifies each capability the same way `snapshot.ts` does so contact sensors only subscribe
 * their contact entities (not battery, voltage, or link quality) while doors, contacts, and
 * controls on owner-marked door devices stay subscribed from startup.
 */
export function isBaseHouseCapability(params: {
  cap: Pick<
    typeof houseCapabilities.$inferSelect,
    'id' | 'kind' | 'name' | 'entityId' | 'readOnly' | 'meta'
  > &
    Partial<Pick<typeof houseCapabilities.$inferSelect, 'coldWatch'>>;
  dev: Pick<
    typeof houseDevices.$inferSelect,
    'id' | 'engine' | 'placement' | 'deviceClass' | 'ownerSetClass'
  >;
  sourceReadOnly: boolean;
  roomName: string | null;
  insideSensorSet: ReadonlySet<string>;
  forYouDeviceIds: ReadonlySet<string>;
  sceneCapIds: ReadonlySet<string>;
  /** Contacts paired with a pulse door, which show whether that door is open. */
  pairedContactIds?: ReadonlySet<string>;
  /** The person turned on the low-battery and device-warning alerts, so those sensors need live state too. */
  watchBattery?: boolean;
  watchWarning?: boolean;
}): boolean {
  const { cap, dev, sourceReadOnly, roomName, insideSensorSet, forYouDeviceIds, sceneCapIds } = params;
  const classification = classifyCapability({
    kind: cap.kind,
    engine: dev.engine,
    placement: dev.placement,
    deviceClass: dev.deviceClass,
    ownerSetClass: dev.ownerSetClass,
    entityDeviceClass: cap.meta.deviceClass,
    doorKind: cap.meta.doorKind,
    haDomain: cap.meta.haDomain,
    name: cap.name,
    entityId: cap.entityId,
    roomName,
    readOnly: cap.readOnly || sourceReadOnly,
    needsCode: cap.meta.needsCode,
  });
  const isOwnerMarkedDoorControl =
    dev.ownerSetClass && dev.deviceClass === 'door' && !READING_CAPABILITY_KINDS.has(cap.kind);
  // House alerts read these from the start: leaks, smoke, carbon monoxide, gas, heat, a watched cold sensor, an open
  // door or window, and the battery and warning sensors once the person turned those alerts on.
  const dc = cap.meta.deviceClass?.toLowerCase() ?? null;
  const isSafetySensor =
    (cap.kind === 'binary' &&
      (dc === 'moisture' ||
        dc === 'water' ||
        dc === 'leak' ||
        dc === 'smoke' ||
        dc === 'carbon_monoxide' ||
        dc === 'co' ||
        dc === 'gas' ||
        dc === 'heat')) ||
    (cap.kind === 'sensor' && (dc === 'carbon_monoxide' || dc === 'co')) ||
    cap.coldWatch != null;
  const isOpeningContact =
    cap.kind === 'binary' && (dc === 'door' || dc === 'garage_door' || dc === 'opening');
  const isOptionalAlertSensor =
    (params.watchBattery === true && (cap.kind === 'sensor' || cap.kind === 'binary') && dc === 'battery') ||
    (params.watchWarning === true &&
      cap.kind === 'binary' &&
      (dc === 'problem' || dc === 'safety' || dc === 'tamper'));

  return (
    cap.kind === 'light' ||
    cap.kind === 'lock' ||
    cap.kind === 'alarm' ||
    classification.doorKind !== null ||
    classification.isContact ||
    isOwnerMarkedDoorControl ||
    params.pairedContactIds?.has(cap.id) === true ||
    isOpeningContact ||
    isSafetySensor ||
    isOptionalAlertSensor ||
    dev.placement === 'technical' ||
    insideSensorSet.has(cap.id) ||
    forYouDeviceIds.has(dev.id) ||
    sceneCapIds.has(cap.id) ||
    cap.kind === 'climate' ||
    (cap.kind === 'sensor' && (cap.meta.deviceClass === 'temperature' || cap.meta.deviceClass === 'humidity'))
  );
}
