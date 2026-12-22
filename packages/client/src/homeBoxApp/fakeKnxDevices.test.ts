import type { KnxDeviceChange, KnxDeviceDraft, KnxDevicesOutput } from '@whombat/home-api/v2';
import { expect, it } from 'vitest';
import type { HomeAppSession } from '../homeBox/v2/session';
import { createFakeHomeApp } from './fake';
import { readKnxDevices } from './knxDevicesCalls';

const call = 'knx.devices';
const blind: KnxDeviceDraft = {
  kind: 'blind',
  name: 'Study blind',
  room: 'study',
  points: [
    { point: 'move', dpt: '1.008', feedback: null, command: '2/0/4' },
    { point: 'stop', dpt: '1.007', feedback: null, command: '2/5/4' },
    { point: 'position', dpt: '5.001', feedback: '2/4/4', command: '2/3/4' },
  ],
};
const shutter: KnxDeviceDraft = { ...blind, name: 'Shutter', points: blind.points.slice(0, 2) };

async function status(api: HomeAppSession) {
  const out = await api.call(call, { action: 'status' });
  if (out.status !== 'status') throw new Error(out.status);
  return out;
}
async function preview(api: HomeAppSession, change: KnxDeviceChange) {
  return api.call(call, { action: 'preview', revision: (await status(api)).revision, change });
}
function apply(api: HomeAppSession, out: KnxDevicesOutput) {
  if (out.status !== 'preview' || !out.confirm) throw new Error(JSON.stringify(out));
  return api.call(call, { action: 'apply', revision: out.revision, confirm: out.confirm });
}
async function save(api: HomeAppSession, change: KnxDeviceChange) {
  const out = await apply(api, await preview(api, change));
  if (out.status !== 'applied') throw new Error(JSON.stringify(out));
  return out.devices;
}
const controls = (device: { points?: { point: string; control: string }[] } | undefined) =>
  Object.fromEntries((device?.points ?? []).map((p) => [p.point, p.control]));

it('proves a blind by its position, gives and takes control, and changes it under the same id', async () => {
  let ms = Date.UTC(2031, 0, 1);
  const api = createFakeHomeApp({ now: () => new Date(ms) }).session;
  const [added] = await save(api, { kind: 'add', source: 'ets', devices: [blind] });
  if (!added) throw new Error('Missing blind');
  const { device } = added;
  expect(added).toMatchObject({ source: 'ets', editable: true });
  expect(controls(added as never)).toEqual({ move: 'waiting', stop: 'waiting', position: 'waiting' });
  const enable = { kind: 'enable', device, points: ['move', 'stop', 'position'] } as const;
  expect(await preview(api, { ...enable, points: [...enable.points] })).toMatchObject({ why: 'unverified' });
  ms += 1100;
  await status(api);
  const [enabled] = await save(api, { ...enable, points: [...enable.points] });
  expect(controls(enabled as never)).toEqual({ move: 'enabled', stop: 'enabled', position: 'enabled' });
  expect(await api.call('device', { device })).toMatchObject({
    device: { id: device, kind: 'blind', room: 'study' },
    source: { sends: { groups: expect.arrayContaining([expect.objectContaining({ address: '2/3/4' })]) } },
  });
  const moved = {
    ...blind,
    points: blind.points.map((p) => (p.point === 'stop' ? { ...p, command: '2/5/5' } : p)),
  };
  const [changed] = await save(api, { kind: 'change', device, to: moved });
  expect(changed?.device).toBe(device);
  expect(controls(changed as never)).toEqual({ move: 'enabled', stop: 'waiting', position: 'enabled' });
  const [off] = await save(api, { kind: 'disable', device, points: ['position'] });
  expect(controls(off as never)).toMatchObject({ position: 'waiting' });
  const gone = await preview(api, { kind: 'remove', device });
  expect(gone).toMatchObject({ now: { device }, used: { rules: [], scenes: [] } });
  expect(await apply(api, gone)).toMatchObject({ status: 'applied', devices: [] });
  await expect(api.call('device', { device })).rejects.toBeTruthy();
});

it('hears a silent shutter at its wall button and says how it was proven', async () => {
  let ms = Date.UTC(2031, 0, 1);
  const api = createFakeHomeApp({ now: () => new Date(ms) }).session;
  const [added] = await save(api, { kind: 'add', source: 'manual', devices: [shutter] });
  ms += 1100;
  const heard = (await readKnxDevices(api)).devices.find((d) => d.device === added?.device);
  expect(heard).toMatchObject({
    points: [
      { point: 'move', control: 'verified', proof: 'wall', reading: { kind: 'state', state: 'down' } },
      { point: 'stop', control: 'verified', proof: 'wall' },
    ],
  });
});

it('names other uses of an address, blocks those that do not fit and pages every device', async () => {
  const api = createFakeHomeApp({}).session;
  const first = await readKnxDevices(api);
  expect(first.devices).toHaveLength(first.mapped);
  expect(first.imported).toBe(first.mapped);
  const keypad = (address: string): KnxDeviceDraft => ({
    kind: 'button',
    name: 'Keypad',
    room: 'study',
    keys: [{ sends: 'switch', key: 1, name: 'Top', address }],
  });
  await save(api, { kind: 'add', source: 'manual', devices: [blind] });
  const shared = await preview(api, {
    kind: 'add',
    source: 'manual',
    devices: [{ ...keypad('2/0/4'), name: 'Wall' }],
  });
  expect(shared).toMatchObject({ issues: [], shared: [{ address: '2/0/4', effect: 'drives' }] });
  expect(await preview(api, { kind: 'add', source: 'manual', devices: [keypad('2/4/4')] })).toMatchObject({
    confirm: null,
    issues: [{ why: 'command_as_feedback', address: '2/4/4' }],
  });
});

it('lets one session listen, and stops when it is asked or the two minutes are over', async () => {
  let ms = Date.UTC(2031, 0, 1);
  const api = createFakeHomeApp({ now: () => new Date(ms) }).session;
  expect(await api.call(call, { action: 'listen' })).toMatchObject({ heard: [], until: expect.any(String) });
  await api.call(call, { action: 'heard' });
  expect(await api.call(call, { action: 'heard' })).toMatchObject({
    heard: [{ size: 'byte' }, { size: 'bits' }],
  });
  ms += 120_000;
  expect(await api.call(call, { action: 'heard' })).toMatchObject({ until: null });
  expect(await api.call(call, { action: 'listen_stop' })).toMatchObject({ until: null, heard: [] });
});
