import { KNX_MAPPING_SECONDS, type KnxLightDraft, type KnxMappingOutput } from '@whombat/home-api/v2';
import { generateIdentity } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { joinHomeBoxOverPipe } from '../homeBox/v2/join';
import type { HomeAppSession } from '../homeBox/v2/session';
import { createFakeHomeApp } from './fake';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { letters, session, start } from './fakeWorldTestSession';

const mapping = 'knx.mapping';
const status = { action: 'status' } as const;
const manual = { maker: 'knx', address: '10.100.20.56' } as const;
const point = { name: 'Attic light', room: 'study', feedback: '7/1/10', command: '7/1/11', dpt: '1.001' };
const add = (revision: string, lights: KnxLightDraft[] = [point]) =>
  ({ action: 'preview', revision, change: { kind: 'add', source: 'manual', lights } }) as const;
function apply(result: KnxMappingOutput) {
  if (result.status !== 'preview' || !result.confirm) throw new Error(result.status);
  return { action: 'apply', revision: result.revision, confirm: result.confirm } as const;
}
async function configure(api: HomeAppSession) {
  const first = await api.call(mapping, status);
  expect(first).toMatchObject({ tunnel: 'not_set', interface: null, mapped: 0 });
  expect(await api.call(mapping, add(first.revision))).toMatchObject({ why: 'not_connected' });
  const [gateway] = (await api.call('discovery.scan', {})).items.filter((d) => d.maker === 'knx');
  if (!gateway) throw new Error('Missing KNX interface');
  expect(await api.call(mapping, status)).toEqual(first);
  await api.call('discovery.add', { items: [{ id: gateway.id }] });
  const connected = await api.call(mapping, status);
  expect(connected).toMatchObject({ tunnel: 'connected', interface: gateway.address, mapped: 0, lights: [] });
  expect((await api.call('connectors.directory', {})).connections).toMatchObject([
    { family: 'c-knx', address: gateway.address, readiness: 'needs_mapping', devices: 0 },
  ]);
  return connected.revision;
}

describe('KNX mapping on the two Home box fixtures', () => {
  it('requires a separate review after an independent wall report, with the same points in device and room reads', async () => {
    let ms = Date.UTC(2031, 0, 1);
    const api = createFakeHomeApp({ empty: true, now: () => new Date(ms) }).session;
    const revision = await configure(api);
    const draft = add(revision, [point, { ...point, name: 'Desk light', command: null, feedback: '7/1/12' }]);
    const preview = await api.call(mapping, draft);
    expect(preview).toMatchObject({
      change: draft.change,
      conflicts: [],
      expires: new Date(ms + KNX_MAPPING_SECONDS * 1000).toISOString(),
    });
    const result = await api.call(mapping, apply(preview));
    expect(result.revision).not.toBe(revision);
    if (result.status !== 'applied') throw new Error(result.status);
    const [light, listener] = result.lights;
    if (!light || !listener) throw new Error('Missing KNX lights');
    expect(light).toMatchObject({ ...point, control: 'waiting', source: 'manual' });
    expect(listener.control).toBe('read_only');
    expect(await api.call(mapping, apply(preview))).toMatchObject({ why: 'stale' });
    const device = light.device;
    const enable = {
      action: 'preview',
      revision: result.revision,
      change: { kind: 'enable', device },
    } as const;
    expect(await api.call(mapping, enable)).toMatchObject({ why: 'unverified' });
    const page = await api.call('device', { device });
    expect(page).toMatchObject({
      device: { id: device, name: point.name, room: point.room },
      source: {
        via: 'knx',
        interface: '10.100.20.2',
        groups: [{ address: point.feedback, value: `${device}.on`, type: point.dpt }],
        sends: 'nothing',
      },
      values: [{ id: `${device}.on`, reading: { kind: 'on', on: false }, writable: false }],
    });
    expect(
      (await api.call('room', { room: 'study' })).groups.flatMap((g) => g.devices.map((d) => d.id)),
    ).toContain(device);
    await expect(
      api.call('control', { device, control: 'on', request: 'verify-readonly', value: true }),
    ).rejects.toMatchObject({ error: { code: 'not_controllable' } });
    ms += 1100;
    const after = await api.call(mapping, status);
    if (after.status !== 'status') throw new Error(after.status);
    expect(after.lights.find((l) => l.device === device)).toMatchObject({ control: 'verified' });
    expect(after.lights.find((l) => l.device === listener.device)).toMatchObject({ control: 'read_only' });
    expect(await api.call('device', { device })).toMatchObject({
      source: { sends: 'nothing' },
      values: [{ reading: { on: true }, writable: false, since: new Date(ms).toISOString() }],
    });
    const check = await api.call(mapping, enable);
    expect(check).toMatchObject({ enable: { ...point, device, control: 'verified' } });
    expect(await api.call(mapping, apply(check))).toMatchObject({
      status: 'applied',
      lights: [{ device, control: 'enabled' }],
    });
    expect(await api.call('device', { device })).toMatchObject({
      source: { sends: { groups: [{ address: point.command, value: `${device}.on`, type: point.dpt }] } },
      values: [{ writable: true, range: { kind: 'on' } }],
    });
  });
  it('preserves imported mappings, rejects conflicts, expired or changed reviews and reports a full tunnel separately', async () => {
    let ms = Date.UTC(2031, 2, 1);
    const app = createFakeHomeApp({
      as: 'admin',
      now: () => new Date(ms),
      connectors: { knxTunnel: (address) => (address === manual.address ? 'full' : 'connected') },
    });
    const api = app.session;
    const current = await api.call(mapping, status);
    if (current.status !== 'status') throw new Error(current.status);
    expect(current.imported).toBeGreaterThan(0);
    expect(current.imported).toBe(current.mapped);
    expect(current.lights.every((l) => l.source === 'imported')).toBe(true);
    const { revision } = current;
    const bad = await api.call(mapping, add(revision, [{ ...point, feedback: '1/1/2' }, point]));
    expect(bad).toMatchObject({
      confirm: null,
      expires: null,
      conflicts: expect.arrayContaining([
        expect.objectContaining({ address: '1/1/2', why: 'in_use' }),
        expect.objectContaining({ why: 'duplicate' }),
      ]),
    });
    const expired = apply(await api.call(mapping, add(revision)));
    ms += KNX_MAPPING_SECONDS * 1000;
    expect(await api.call(mapping, expired)).toMatchObject({ why: 'expired' });
    const changed = apply(await api.call(mapping, add(revision)));
    app.setReachable(false);
    app.setReachable(true);
    expect(await api.call(mapping, changed)).toMatchObject({ why: 'stale' });
    const old = apply(await api.call(mapping, add(revision)));
    const probe = await api.call('discovery.addManual', { ...manual, testOnly: true });
    expect(probe).toMatchObject({ reachable: true, device: null });
    expect(await api.call(mapping, status)).toEqual(current);
    await api.call('discovery.addManual', { ...manual, testOnly: false });
    expect(await api.call(mapping, old)).toMatchObject({ why: 'stale' });
    expect(await api.call(mapping, status)).toMatchObject({
      interface: manual.address,
      tunnel: 'full',
      mapped: current.mapped,
      lights: current.lights,
    });
    expect((await api.call('sources', {})).settings.knx).toEqual({ on: true, interface: manual.address });
    expect((await api.call('discovery', {})).items.find((d) => d.maker === 'knx')?.state).toBe('needs_step');
  });

  it('binds a sealed ETS preview to one session of its reviewer and retains the dimmer’s feedback type', async () => {
    const { box } = await start('new');
    const app = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: app,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Lena Waters',
      joiner: { kind: 'browser', device: 'Browser' },
    });
    const browser = await session(box, app, 'home_network');
    const other = await session(box, app, 'home_network');
    try {
      const revision = await configure(browser);
      const change = { kind: 'add', source: 'ets', lights: [{ ...point, dpt: '5.001' }] } as const;
      const preview = await browser.call(mapping, {
        action: 'preview',
        revision,
        change: { ...change, lights: [...change.lights] },
      });
      expect(preview).toMatchObject({ change });
      expect(await other.call(mapping, apply(preview))).toMatchObject({ status: 'refused', why: 'stale' });
      const result = await browser.call(mapping, apply(preview));
      if (result.status !== 'applied' || !result.lights[0]) throw new Error(result.status);
      const { device } = result.lights[0];
      expect(result.lights[0]).toMatchObject({ control: 'waiting', source: 'ets', dpt: '5.001' });
      expect(await other.call('device', { device })).toMatchObject({
        source: {
          via: 'knx',
          sends: 'nothing',
          groups: [{ type: '5.001', address: point.feedback, value: `${device}.level` }],
        },
        values: [{ id: `${device}.level`, reading: { kind: 'number', unit: '%' }, writable: false }],
      });
    } finally {
      await Promise.all([browser.close(), other.close()]);
      box.stop();
    }
  });
});

it('drops approvals and requires a fresh wall change when a tunnel reopens', async () => {
  let ms = Date.UTC(2031, 0, 1);
  let online = true;
  const api = createFakeHomeApp({
    empty: true,
    now: () => new Date(ms),
    connectors: { knxTunnel: () => (online ? 'connected' : 'unreachable') },
  }).session;
  const revision = await configure(api);
  const added = await api.call(mapping, apply(await api.call(mapping, add(revision))));
  if (added.status !== 'applied' || !added.lights[0]) throw new Error(added.status);
  const { device } = added.lights[0];
  const preview = (revision: string) =>
    api.call(mapping, { action: 'preview', revision, change: { kind: 'enable', device } });
  ms += 1100;
  const seen = await api.call(mapping, status);
  const interrupted = apply(await preview(seen.revision));
  online = false;
  expect(await api.call(mapping, status)).toMatchObject({ tunnel: 'unreachable' });
  online = true;
  const fresh = await api.call(mapping, status);
  expect(await api.call(mapping, interrupted)).toMatchObject({ why: 'stale' });
  expect(await preview(fresh.revision)).toMatchObject({ why: 'unverified' });
  ms += 1100;
  const newReport = await api.call(mapping, status);
  expect(await api.call(mapping, apply(await preview(newReport.revision)))).toMatchObject({
    status: 'applied',
  });
  online = false;
  expect(await api.call('device', { device })).toMatchObject({ values: [{ writable: false }] });
  await expect(
    api.call('control', { device, control: 'on', value: true, request: 'dropped-tunnel' }),
  ).rejects.toMatchObject({ error: { code: 'not_controllable' } });
});
