/**
 * The `unique_id`s Home Assistant's KNX integration gives its YAML entities, built from the same group addresses the
 * ETS project gives Whombat. Most KNX entities in Home Assistant have no device, so this id is the only proof that a
 * Home Assistant entity and a Whombat capability drive the same thing on the bus. Shapes from Home Assistant Core
 * 2026.12.0 (`homeassistant/components/knx/entity.py` `build_yaml_unique_id` and each platform's YAML entity):
 * the parts joined by `_`, a group address always as `main/middle/sub`, a missing address as `None`.
 *
 * Only exact shapes: when Home Assistant writes to another address than Whombat would, the two disagree about the
 * device and nothing pairs. UI-made entities (`knx_es_<ULID>`) and a `unique_id` set in YAML can't be built here.
 */
import type { KnxCapabilityAddresses, KnxCapabilityConfig, KnxDeviceConfig } from './mapping.js';

/** Home Assistant's `None` for an address the entity doesn't have. */
const NONE = 'None';

const join = (...parts: (string | number | undefined)[]): string =>
  parts.map((p) => (p === undefined ? NONE : String(p))).join('_');

/**
 * Home Assistant's `unique_id`s for one capability's YAML entity, or none when Home Assistant's KNX integration couldn't
 * describe it with these addresses.
 */
export function knxHaUniqueIds(cap: Pick<KnxCapabilityConfig, 'kind' | 'addresses'>): string[] {
  const a: KnxCapabilityAddresses = cap.addresses;
  switch (cap.kind) {
    // `light`: its switching `address`; a light without one (individual colours) Whombat doesn't build.
    // `switch`: its `address`.
    case 'light':
    case 'switch':
      return a.switchGa ? [a.switchGa.ga] : [];
    // `cover`: `move_long_address` and `position_address`.
    case 'cover':
      return a.moveGa || a.positionGa ? [join(a.moveGa?.ga, a.positionGa?.ga)] : [];
    // `climate`: `temperature_address`, `target_temperature_state_address`, `target_temperature_address` and
    // `setpoint_shift_address`. Home Assistant needs the state address; with one setpoint address it reads there.
    // Both direct-setpoint and setpoint-shift thermostats are supported natively so their exact YAML unique ids pair.
    case 'climate': {
      const temp = a.temperatureGa?.ga;
      if (!temp) return [];
      const write = a.setpointGa?.ga;
      const state = a.setpointStatusGa?.ga ?? write;
      const shift = a.setpointShiftGa?.ga;
      if (!state) return [];
      const ids: string[] = [];
      const push = (id: string) => {
        if (!ids.includes(id)) ids.push(id);
      };
      if (shift) {
        push(join(temp, state, undefined, shift));
        if (write) {
          push(join(temp, state, write, shift));
          push(join(temp, state, write, undefined));
        }
      } else {
        push(join(temp, state, write, undefined));
      }
      return ids;
    }
    // `binary_sensor` and `sensor`: their `state_address`.
    case 'binary':
    case 'sensor':
    case 'energy':
      return a.valueGa ? [a.valueGa.ga] : [];
    // `scene`: its `address` and `scene_number`, counted from 1 (Whombat keeps the number the bus carries, from 0).
    case 'scene':
      return a.valueGa && a.sceneNumber !== undefined ? [join(a.valueGa.ga, a.sceneNumber + 1)] : [];
    // `button`: its `address` and `payload`; Whombat's button sends 1, Home Assistant's default.
    case 'button':
      return a.valueGa ? [join(a.valueGa.ga, 1)] : [];
    default:
      return [];
  }
}

/** Every group address a device's capabilities use, in order: the device's identifiers for a move off Home Assistant. */
export function knxGroupAddressesOf(device: Pick<KnxDeviceConfig, 'capabilities'>): string[] {
  const out = new Set<string>();
  for (const cap of device.capabilities)
    for (const ref of Object.values(cap.addresses))
      if (ref && typeof ref === 'object' && 'ga' in ref) out.add(ref.ga);
  return [...out];
}
