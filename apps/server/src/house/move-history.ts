/**
 * A device moved off Home Assistant brings its Home Assistant history along: once a move has switched, each moved
 * device's statistics are imported into the capabilities that carry its readings now.
 */
import type { HouseMoveRecord } from '@whombat/core';
import type { Services } from '../services';
import {
  type HouseDeviceMovedEvent,
  type HouseHistoryImportPair,
  onHouseDeviceMoved,
} from './history-import';

/** What each moved device of a switched move asks the history import for; none before the switch or after a move back. */
export function movedDevicesHistoryEvents(
  move: Pick<HouseMoveRecord, 'state' | 'switchedAt' | 'haSourceId' | 'devices'>,
): HouseDeviceMovedEvent[] {
  if (!move.switchedAt || move.state === 'prepared' || move.state === 'rolled_back') return [];
  const movedAt = new Date(move.switchedAt);
  return move.devices.map((device) => {
    // A matched capability keeps its id, so the old entity's readings go to it exactly.
    const pairs: HouseHistoryImportPair[] = [];
    for (const m of device.matchedCapabilities) {
      if (m.haEntityId) pairs.push({ haEntityId: m.haEntityId, capabilityId: m.haCapabilityId });
    }
    // One the native device has no match for comes along only when exactly one new capability fits it.
    const paired = new Set(pairs.map((p) => p.haEntityId));
    const haEntityIds = [
      ...new Set(
        device.unmatchedHaCapabilities
          .map((u) => u.entityId)
          .filter((e): e is string => typeof e === 'string' && e.length > 0 && !paired.has(e)),
      ),
    ];
    return { deviceId: device.deviceId, pairs, haEntityIds, movedAt, sourceId: move.haSourceId };
  });
}

/**
 * Starts (or finds) the history import of every device in a switched move. Asked again with the same move, it answers
 * with the job already waiting or reopens a failed one, so the switch starts it and the confirm makes sure of it.
 * Never throws: the move stands whatever the import does.
 */
export async function importMovedDevicesHistory(
  services: Services,
  move: Parameters<typeof movedDevicesHistoryEvents>[0],
): Promise<void> {
  for (const event of movedDevicesHistoryEvents(move)) await onHouseDeviceMoved(services, event);
}
