import { assert, expect, it } from 'vitest';
import { connectorDirectoryView, readConnectorDirectory } from './connectorDirectory';
import { connectorDeviceInfo, connectorGroups, filterConnectorDevices } from './connectorInventory';
import { createFakeHomeApp } from './fake';

async function fixture() {
  const { session } = createFakeHomeApp({ as: 'owner' });
  const { families } = connectorDirectoryView(await readConnectorDirectory(session));
  const { rows } = await session.call('devices', { limit: 200 });
  const page = await session.call('device', { device: 'kitchen-dishwasher' });
  return { families, rows, page };
}

it('groups installed families and distinguishes an exact connection from a truncated one', async () => {
  const { families, rows, page } = await fixture();
  const groups = connectorGroups(families, rows);
  const shelly = groups.find((g) => g.key === 'shelly');
  assert(shelly);
  expect(shelly.devices).toHaveLength(4);
  expect(shelly.count).toBe(4);
  const family = shelly.families[0];
  assert(family);
  const connection = family.connections[0];
  assert(connection);
  const exact = { ...connection, devices: 1, deviceIds: [page.device.id] };
  const first = { ...family, connections: [exact] };
  expect(connectorGroups([first], rows)[0]?.devices.map((d) => d.id)).toEqual([page.device.id]);
  const truncated = { ...family, connections: [{ ...exact, devices: 4 }] };
  expect(connectorGroups([truncated], rows)[0]?.devices).toHaveLength(4);
  const second = {
    ...family,
    id: 'second',
    connections: [{ ...connection, devices: 1, deviceIds: ['other'] }],
  };
  expect(connectorGroups([first, second], rows)).toMatchObject([{ count: 2, families: [first, second] }]);
});

it('combines search with room, battery, control and attention filters', async () => {
  const {
    page: { device },
  } = await fixture();
  assert(device.health);
  const low = { ...device, health: { ...device.health, state: 'battery_low' as const, battery: 9 } };
  expect(filterConnectorDevices([low], ' KITchen ', 'attention')).toEqual([['', [low]]]);
  expect(filterConnectorDevices([low], '', 'onBattery')).toEqual([['', [low]]]);
  expect(filterConnectorDevices([device], 'Fridge', 'room')).toEqual([]);
  expect(filterConnectorDevices([device], '', 'room')[0]?.[0]).toBe('Kitchen');
  expect(filterConnectorDevices([device], '', 'model')[0]?.[0]).toBe(device.where);
  expect(filterConnectorDevices([{ ...device, main: null, more: [] }], '', 'controllable')).toEqual([]);
});

it('reserves the overview for fresh Wi-Fi reports, keeps last readings for troubleshooting and localises battery health', async () => {
  const { page } = await fixture();
  const now = new Date('2026-09-10T12:15:00Z');
  const at = now.toISOString();
  const wifi = { at, connected: true, rssi: -55, history: [{ at, rssi: -55 }] };
  const health = { state: 'ok' as const, since: at, lastSeen: at, battery: 90, reason: null };
  const info = connectorDeviceInfo({ ...page, health, wifi }, { now, timeZone: 'UTC' });
  expect(info.summary).toContain('Strong Wi-Fi');
  expect(info.subtitle('Shelly')).toBe('Kitchen · Shelly Plus 1PM');
  expect(info.history).toEqual([['12:15', '-55 dBm']]);
  expect(
    connectorDeviceInfo({ ...page, health, wifi }, { now: new Date(+now + 301000) }).summary,
  ).not.toContain('Wi-Fi');
  const offline = connectorDeviceInfo(
    { ...page, wifi, health: { ...health, state: 'not_responding' } },
    { now },
  );
  expect(offline.unavailable).toBe(true);
  expect(offline.summary).not.toContain('Wi-Fi');
  expect(offline.facts.flat().join(' ')).toContain('-55 dBm');
  expect(
    connectorDeviceInfo(
      { ...page, health: { ...health, state: 'battery_low', battery: 8 } },
      { now, locale: 'nl' },
    ).summary,
  ).toContain('Batterij 8%');
});
