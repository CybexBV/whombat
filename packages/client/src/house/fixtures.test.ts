import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { createHouseFixtureWorld } from './fixtures';

const BASE = 'http://fixtures.local/api/v1/burrows/thuis';

async function call(
  world: ReturnType<typeof createHouseFixtureWorld>,
  path: string,
  init?: RequestInit,
): Promise<{ status: number; body: unknown }> {
  const res = await world.handle(new Request(`${BASE}${path}`, init));
  expect(res, `${init?.method ?? 'GET'} ${path}`).not.toBeNull();
  if (!res) throw new Error(`missing response for ${path}`);
  return { status: res.status, body: await res.json() };
}

describe('createHouseFixtureWorld', () => {
  it('answers every House read with contract-valid payloads matching the visual reference', async () => {
    const world = createHouseFixtureWorld({ kind: 'seeded' });

    const status = api.house.status.response.parse((await call(world, '/house/status')).body);
    expect(status.exists).toBe(true);

    const overview = api.house.overview.response.parse((await call(world, '/house/overview')).body);
    expect(overview.summary.lightsOn).toBe(11);
    expect(overview.summary.insideTemp?.value).toBe(21.4);
    expect(overview.summary.outsideWeather?.windBft).toBe(3);
    expect(overview.summary.gridPower?.watts).toBe(1200);
    expect(overview.groups.map((g) => g.name)).toEqual(['Ruimtes', 'Kids', 'Kantoren', 'Buiten & overig']);
    expect(overview.groups.flatMap((g) => g.rooms)).toHaveLength(18);
    expect(overview.forYou).toHaveLength(5);
    expect(overview.doors).toHaveLength(4);
    expect(overview.technical).toHaveLength(5);

    const keuken = api.house.room.response.parse((await call(world, '/house/rooms/hrm_keuken')).body);
    expect(keuken.room.name).toBe('Keuken');
    expect(keuken.devices.length).toBeGreaterThanOrEqual(3);

    const heatPump = api.house.device.response.parse(
      (await call(world, '/house/devices/hdv_tech_heatpump')).body,
    );
    expect(heatPump.device.name).toBe('Warmtepomp');
    expect(heatPump.allReadings.length).toBeGreaterThan(2);

    const settings = api.house.settings.response.parse((await call(world, '/house/settings')).body);
    expect(settings.counts).toEqual({ toPlace: 3, toMark: 0, gone: 1, total: 412, doors: 4, technical: 5 });
    expect(settings.peopleMapping).toHaveLength(4);

    const toMark = api.house.devices.response.parse(
      (await call(world, '/house/devices?filter=to_mark')).body,
    );
    // The switches, buttons and covers to fine-tune: unmarked ones are everyday, and nothing waits.
    expect(toMark.devices.filter((d) => d.name === 'Pomp vijver' || d.name === 'Kerstverlichting')).toEqual([
      expect.objectContaining({ deviceClass: 'everyday', needsClass: false }),
      expect.objectContaining({ deviceClass: 'everyday', needsClass: false }),
    ]);
    expect(toMark.devices.every((d) => !d.needsClass && !d.gone)).toBe(true);
    const doors = api.house.devices.response.parse((await call(world, '/house/devices?filter=doors')).body);
    expect(doors.devices.map((d) => [d.name, d.doorChoice])).toEqual([
      ['Poort', true],
      ['Garagedeur', false],
      ['Achterdeur', false],
      ['Voordeur', false],
    ]);
    const technical = api.house.devices.response.parse(
      (await call(world, '/house/devices?filter=technical')).body,
    );
    const page = api.house.overview.response.parse((await call(world, '/house/overview')).body);
    expect(technical.devices.map((d) => d.id)).toEqual((page.technical ?? []).map((d) => d.deviceId));
  });

  it('handles light toggles, door actions, For you edits, down state, setup preview and removal', async () => {
    const world = createHouseFixtureWorld({ kind: 'seeded' });

    const act = api.house.act.response.parse(
      (
        await call(world, '/house/act', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'hdv_keuken_l2',
            capabilityId: 'hcp_keuken_l2',
            action: { kind: 'turn_on' },
          }),
        })
      ).body,
    );
    expect(act.outcome).toBe('done');
    const afterAct = api.house.overview.response.parse((await call(world, '/house/overview')).body);
    expect(afterAct.summary.lightsOn).toBe(12);

    const door = api.house.door.response.parse(
      (
        await call(world, '/house/door', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            deviceId: 'hdv_door_poort',
            capabilityId: 'hcp_door_poort',
            action: { kind: 'door', command: 'open' },
          }),
        })
      ).body,
    );
    expect(door.outcome).toBe('done');

    const badRemove = await call(world, '/house/remove', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Wrong' }),
    });
    expect(badRemove.status).toBe(400);

    const removed = api.house.remove.response.parse(
      (
        await call(world, '/house/remove', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'House' }),
        })
      ).body,
    );
    expect(removed.removed).toBe(true);
    expect(api.house.status.response.parse((await call(world, '/house/status')).body).exists).toBe(false);

    const preview = api.house.preview.response.parse((await call(world, '/house/preview')).body);
    expect(preview.sources).toHaveLength(3);
    expect(preview.rooms).toHaveLength(18);
    expect(preview.needsWord).toEqual([]);

    const setup = api.house.setup.response.parse(
      (
        await call(world, '/house/setup', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: 'House', connectionIds: ['con_ha_thuis'] }),
        })
      ).body,
    );
    expect(setup.name).toBe('House');
    expect(api.house.status.response.parse((await call(world, '/house/status')).body).exists).toBe(true);
  });

  it('marks HA devices stale in down mode while keeping Victron live', async () => {
    const world = createHouseFixtureWorld({ kind: 'down' });
    const overview = api.house.overview.response.parse((await call(world, '/house/overview')).body);
    expect(overview.sourcesNotAnswering).toHaveLength(1);
    expect(overview.sourcesNotAnswering[0]?.name).toBe('Home Assistant');
    expect(overview.doors?.every((d) => d.stale && d.actions.length === 0)).toBe(true);
    expect(overview.technical?.find((d) => d.engine === 'victron')?.stale).toBe(false);
    expect(overview.technical?.find((d) => d.engine === 'homeassistant')?.stale).toBe(true);
  });
});
