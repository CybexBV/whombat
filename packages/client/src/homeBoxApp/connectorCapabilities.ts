/** What a connector can read or change, by the keys Home knows, in the few plain groups a person thinks in. */
import type { HOME_CONNECTOR_PAGE_WORDS } from '../i18n/messages/homeConnectorPage';

export type CapabilityGroup = keyof (typeof HOME_CONNECTOR_PAGE_WORDS.tree)['group'];

/** A capability key without its phase, as the words and groups know it. */
export function capabilityKey(key: string): string {
  return key
    .replace(/-([lt][1-3])$/, '')
    .replaceAll('_', '-')
    .replace(/^colour$/, 'color')
    .replace(/^color-temp-percent$/, 'color-temp-pct');
}

/** In the order a person cares about them. Every key with words is in exactly one of these (a test checks). */
export const CAPABILITY_GROUPS: Readonly<Record<CapabilityGroup, readonly string[]>> = {
  lights: ['brightness', 'color', 'color-temp', 'color-temp-pct', 'level'],
  switches: ['on', 'power-on', 'switch'],
  covers: ['position', 'tilt', 'move', 'stop', 'closed'],
  temperature: [
    'temperature',
    'outside',
    'room-air',
    'air-out',
    'air-in',
    'air-blown-out',
    'supply',
    'return',
  ],
  heating: [
    'set-to',
    'cool-set-to',
    'setpoint',
    'target',
    'heating',
    'heat-cool',
    'hvac-mode',
    'thermostat-mode',
    'controller-mode',
    'valve',
    'heating-offset',
    'cooling-offset',
    'compressor',
    'frost-protection',
  ],
  hotWater: ['hot-water-top', 'hot-water-bottom', 'hot-water-boost', 'legionella-program'],
  air: ['ventilation-level', 'fan-supply', 'fan-exhaust', 'bypass', 'damper-1', 'damper-2'],
  filter: ['filter', 'filter-left', 'supply-filter', 'exhaust-filter'],
  humidity: ['humidity', 'humidity-out'],
  weather: ['wind', 'rain'],
  power: [
    'power',
    'power-average',
    'power-peak',
    'grid',
    'grid-power',
    'using',
    'voltage',
    'current',
    'actual-current',
    'inverter',
    'inverter-mode',
    'inverter-power',
    'rated-power',
  ],
  energy: [
    'energy',
    'energy-import',
    'energy-export',
    'energy-exported',
    'grid-import',
    'grid-export',
    'total',
    'tariff',
  ],
  solar: ['sun', 'solar-power', 'solar-energy', 'production-limit', 'max-feed-in', 'grid-setpoint'],
  battery: [
    'battery',
    'battery-current',
    'battery-power',
    'battery-state',
    'battery-voltage',
    'battery-capacity',
    'min-soc',
    'max-discharge',
    'ess-mode',
  ],
  charging: ['charging', 'last-charge'],
  gas: ['gas'],
  movement: ['motion', 'presence', 'occupancy'],
  openings: ['open', 'contact'],
  safety: ['smoke', 'smoke-1', 'smoke-2', 'water-leak', 'wet'],
  lightLevel: ['illuminance', 'light', 'light-level', 'lux'],
  buttons: ['button', 'action'],
  cameras: ['person', 'vehicle', 'animal', 'package', 'doorbell'],
  sound: ['volume', 'mute', 'group'],
  playback: ['playback', 'source'],
  faults: ['fault', 'alarm-a', 'alarm-b'],
  signal: ['link-quality', 'signal'],
  state: ['state', 'mode', 'running', 'value'],
};
const GROUP_OF = new Map(
  Object.entries(CAPABILITY_GROUPS).flatMap(([group, keys]) =>
    keys.map((key) => [key, group as CapabilityGroup]),
  ),
);

export function capabilityGroups(keys: readonly string[] | null | undefined): CapabilityGroup[] {
  const found = new Set((keys ?? []).map((key) => GROUP_OF.get(capabilityKey(key))));
  return (Object.keys(CAPABILITY_GROUPS) as CapabilityGroup[]).filter((group) => found.has(group));
}
