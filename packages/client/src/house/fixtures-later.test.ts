import { api } from '@whombat/core/contracts';
import { describe, expect, it } from 'vitest';
import { createHouseFixtureWorld } from './fixtures';

const BASE = 'http://fixtures.local/api/v1/burrows/thuis';
const NOW = '2026-05-04T18:44:00.000Z';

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

function send(method: string, body: unknown): RequestInit {
  return { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
}

describe('the later House fixture', () => {
  it('answers every later read with contract-valid payloads', async () => {
    const world = createHouseFixtureWorld({ kind: 'later' });

    const overview = api.house.overview.response.parse((await call(world, '/house/overview')).body);
    expect(overview.summary.needsLookCount).toBe(1);
    expect(overview.people?.map((p) => p.status)).toEqual(['home', 'home', 'home', 'not_sharing', 'away']);
    expect(overview.alerts?.[0]?.check).toBe('house.cold_warm');
    expect(overview.doors?.[0]?.isWhombatAlarm).toBe(true);
    expect(overview.forYou.some((t) => t.kind === 'scene' && t.sceneId === 'hsc_goedenavond')).toBe(true);

    const scenes = api.house.scenes.response.parse((await call(world, '/house/scenes')).body);
    expect(scenes.scenes.slice(0, 2).map((s) => s.id)).toEqual(['hsc_goedemorgen', 'hsc_goedenavond']);
    expect(scenes.scenes.some((s) => s.builtIn === 'all_off')).toBe(true);

    const keuken = api.house.room.response.parse((await call(world, '/house/rooms/hrm_keuken')).body);
    expect(keuken.scenes?.map((s) => s.name)).toEqual(['Goedemorgen', 'All off']);

    const buiten = api.house.room.response.parse((await call(world, '/house/rooms/hrm_buiten')).body);
    const camera = buiten.devices.flatMap((d) => d.capabilities).find((c) => c.kind === 'camera');
    expect(camera?.id).toBe('hcp_cam_oprit');

    const image = api.house.image.response.parse(
      (await call(world, '/house/cameras/hcp_cam_oprit/image')).body,
    );
    expect(image.contentType).toBe('image/png');

    const presence = api.house.presence.response.parse((await call(world, '/house/presence')).body);
    expect(presence.me.sharing).toBe(true);
    expect(presence.spot?.radiusM).toBe(150);

    const alarm = api.house['alarm.get'].response.parse((await call(world, '/house/alarm')).body);
    expect(alarm.runtime.state).toBe('disarmed');

    const settings = api.house.settings.response.parse((await call(world, '/house/settings')).body);
    expect(settings.houseThingId).toBe('house:hse_fixture_thuis');

    const devices = api.house.devices.response.parse((await call(world, '/house/devices')).body);
    expect(devices.devices[0]?.temperatureCapabilities?.[0]?.coldWatch?.kind).toBe('freezer');

    const watch = api.things.watch.response.parse(
      (await call(world, '/things/house%3Ahse_fixture_thuis/watch')).body,
    );
    expect(watch.checks.filter((c) => c.on)).toHaveLength(6);
  });

  it('runs, saves and removes scenes, arms the alarm and changes sharing', async () => {
    const world = createHouseFixtureWorld({ kind: 'later' });

    const run = api.house['scene.run'].response.parse(
      (await call(world, '/house/scenes/run', send('POST', { sceneId: 'hsc_goedenavond' }))).body,
    );
    expect(run.outcome).toBe('done');

    const saved = api.house['scene.set'].response.parse(
      (
        await call(
          world,
          '/house/scenes/set',
          send('POST', {
            name: 'Lezen',
            roomId: 'hrm_woonkamer',
            actions: [
              { deviceId: 'hdv_woonkamer_l1', capabilityId: 'hcp_woonkamer_l1', action: { kind: 'turn_on' } },
            ],
          }),
        )
      ).body,
    );
    expect(saved.scene.name).toBe('Lezen');
    await call(world, '/house/scenes/remove', send('POST', { sceneId: saved.scene.id }));
    const after = api.house.scenes.response.parse(
      (await call(world, '/house/scenes?includeBuiltIn=false')).body,
    );
    expect(after.scenes.map((s) => s.id)).toEqual(['hsc_goedemorgen', 'hsc_goedenavond']);

    const armed = api.house.door.response.parse(
      (
        await call(
          world,
          '/house/door',
          send('POST', {
            deviceId: 'hdv_whombat_alarm',
            capabilityId: 'hcp_whombat_alarm',
            action: { kind: 'door', command: 'arm_away' },
          }),
        )
      ).body,
    );
    expect(armed.bypassedSensors?.map((s) => s.reason)).toEqual(['open', 'offline']);
    const overview = api.house.overview.response.parse((await call(world, '/house/overview')).body);
    expect(overview.doors?.[0]?.alarmState).toBe('arming');

    const shared = api.house['presence.set'].response.parse(
      (await call(world, '/house/presence', send('POST', { sharing: false }))).body,
    );
    expect(shared.me.status).toBe('not_sharing');

    // Like the box: no Home or Away while sharing is off; on waits for the phone's first report, then takes it.
    expect((await call(world, '/house/presence', send('POST', { state: 'away', seenAt: NOW }))).status).toBe(
      400,
    );
    const on = api.house['presence.set'].response.parse(
      (await call(world, '/house/presence', send('POST', { sharing: true, backgroundAllowed: false }))).body,
    );
    expect(on.me).toMatchObject({ status: 'unknown', unknownReason: 'no_report', backgroundAllowed: false });
    const away = api.house['presence.set'].response.parse(
      (await call(world, '/house/presence', send('POST', { state: 'away', seenAt: NOW }))).body,
    );
    expect(away.me).toMatchObject({ status: 'away', seenAt: NOW, since: NOW });
  });
});
