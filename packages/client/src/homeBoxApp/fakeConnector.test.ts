import {
  CONNECTOR_GUIDE_SECONDS,
  type ConnectorsGuideInput,
  type ConnectorsGuideOutput,
  HUE_BUTTON_SECONDS,
  HUE_FAMILY,
  type PeerIdString,
  PushSetupInput,
} from '@whombat/home-api/v2';
import { PUSH_EXAMPLES } from '@whombat/home-api/v2/examples';
import { generateIdentity } from '@whombat/secure-channel';
import { describe, expect, it } from 'vitest';
import { joinHomeBoxByInviteOverPipe, joinHomeBoxOverPipe } from '../homeBox/v2/join';
import type { HomeAppSession } from '../homeBox/v2/session';
import { createFakeHomeApp } from './fake';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { letters, session, start } from './fakeWorldTestSession';

const guide = 'connectors.guide';
const directory = 'connectors.directory';
const flags = {
  directory: true,
  hue: true,
  knx: true,
  connections: true,
  weather: true,
  events: true,
  address: true,
  bring: true,
};
const downstairs = '10.100.20.81';
const begin = (target: Extract<ConnectorsGuideInput, { action: 'start' }>['target']) =>
  ({ action: 'start', family: HUE_FAMILY, target }) as const;
function current(result: ConnectorsGuideOutput) {
  if (result.state === 'refused') throw new Error(result.problem);
  return { setup: result.setup, revision: result.revision };
}
async function pair(api: HomeAppSession, review: ConnectorsGuideOutput) {
  const button = await api.call(guide, { action: 'approve', understood: true, ...current(review) });
  expect(button).toMatchObject({ state: 'step', step: { kind: 'press_button' } });
  const result = await api.call(guide, { action: 'check', ...current(button) });
  if (result.state !== 'connected') throw new Error(result.state);
  return result;
}

describe('the Home app fixtures speak the connector contract', () => {
  it('browses every family without Link or devices, and lists only a direct owner’s push endpoints', async () => {
    const { session: api } = createFakeHomeApp({ empty: true });
    expect(await api.call('ownLink', {})).toMatchObject({ on: false });
    const list = await api.call('connectors', {});
    expect(list.setup).toEqual(flags);
    expect(list.connectors).toHaveLength(10);
    const page = await api.call(directory, {});
    expect(page).toMatchObject({ connections: [], pending: [], next: null });
    expect(
      page.families
        .filter((f) => f.origin === 'built_in' && f.maker !== 'connector')
        .map((f) => f.maker)
        .sort(),
    ).toEqual([
      'charger',
      'esphome',
      'homewizard',
      'hue',
      'knx',
      'matter',
      'menerga',
      'mqtt',
      'p1',
      'shelly',
      'victron',
      'zigbee',
    ]);
    expect(page.families.find((f) => f.id === HUE_FAMILY)).toMatchObject({
      aliases: expect.arrayContaining(['Phillips Hue']),
      setup: [guide],
      models: expect.arrayContaining([{ model: 'BSB002', evidence: 'simulated' }]),
    });
    const hasPush = (as: 'owner' | 'admin') =>
      createFakeHomeApp({ as })
        .session.call(directory, {})
        .then(({ connections }) => connections.some((c) => c.family === 'mqtt' || c.family === 'esphome'));
    expect(await hasPush('owner')).toBe(true);
    expect(await hasPush('admin')).toBe(false);
  });

  it('shows each configured Shelly once and keeps configured addresses out of nearby offers', async () => {
    const { session: api } = createFakeHomeApp();
    const { families, connections } = await api.call(directory, {});
    const shelly = connections.filter((c) => c.family === 'c-shelly');
    expect(shelly).toHaveLength(4);
    expect(shelly.flatMap((c) => c.deviceIds).sort()).toEqual([
      'kitchen-dishwasher',
      'kitchen-fridge',
      'study-workstation',
      'utility-room-heat-pump',
    ]);
    const { items } = await api.call('discovery', {});
    for (const item of items.filter((d) => d.state === 'new' || d.state === 'needs_step')) {
      const family = families.find((f) => f.maker === item.maker)?.id;
      expect(connections.some((c) => c.family === family && !!c.address && c.address === item.address)).toBe(
        false,
      );
    }
  });

  it('honours the role, negotiated minor and optional per-call advertisement', async () => {
    const member = createFakeHomeApp({ as: 'member' }).session;
    const denied = { error: { code: 'not_allowed', need: 'admin' } };
    await expect(member.call('connectors', {})).rejects.toMatchObject(denied);
    await expect(member.call(directory, {})).rejects.toMatchObject(denied);
    await expect(member.call(guide, begin({ address: downstairs }))).rejects.toMatchObject(denied);
    await expect(member.call('knx.mapping', { action: 'status' })).rejects.toMatchObject(denied);
    const unknown = { error: { code: 'unknown_call' } };
    await expect(createFakeHomeApp({ minor: 8 }).session.call('connectors', {})).rejects.toMatchObject(
      unknown,
    );
    for (const options of [{ minor: 46 }, { minor: 47, connectors: { setup: false as const } }]) {
      const old = createFakeHomeApp(options).session;
      expect((await old.call('connectors', {})).setup).toBeUndefined();
      await expect(old.call(directory, {})).rejects.toMatchObject(unknown);
      await expect(old.call(guide, begin({ address: downstairs }))).rejects.toMatchObject(unknown);
      await expect(old.call('knx.mapping', { action: 'status' })).rejects.toMatchObject(unknown);
    }
    const partial = createFakeHomeApp({ connectors: { setup: { directory: true } } }).session;
    expect((await partial.call('connectors', {})).setup).toEqual({ directory: true });
    expect((await partial.call(directory, {})).families.length).toBeGreaterThan(0);
    await expect(partial.call(guide, begin({ address: downstairs }))).rejects.toMatchObject(unknown);
    await expect(partial.call('knx.mapping', { action: 'status' })).rejects.toMatchObject(unknown);
  });

  it('places each bridge’s own devices once and never overwrites a newer room choice', async () => {
    let offline = '';
    const api = createFakeHomeApp({
      as: 'admin',
      connectors: { hueOffline: (address) => address === offline },
    }).session;
    const bridges = (await api.call('discovery.scan', {})).items.filter((d) => d.maker === 'hue');
    const [first, second] = bridges;
    if (!first || !second) throw new Error('Missing bridges');
    expect(bridges).toHaveLength(2);
    expect(first.hardwareId).not.toBe(second.hardwareId);
    expect(first.address).not.toBe(second.address);
    expect(await api.call('discovery.add', { items: [{ id: first.id }] })).toMatchObject({
      added: [],
      needsAttention: [{ need: 'press_link_button' }],
    });
    const review = await api.call(guide, begin({ discovery: first.id }));
    expect(review).toMatchObject({
      state: 'step',
      step: { kind: 'confirm' },
      target: { address: first.address },
    });
    expect(await api.call(guide, begin({ address: first.address }))).toEqual(review);
    const paired = await pair(api, review);
    expect(paired.devices).toHaveLength(2);
    const [one, two] = paired.devices;
    if (!one || !two) throw new Error('Missing lights');
    const updates = {
      action: 'finish',
      ...current(paired),
      changes: [
        { device: one, name: 'Hall light', room: 'kitchen' },
        { device: two, room: 'study' },
      ],
    } as const;
    expect(
      await api.call(guide, {
        ...updates,
        changes: [
          { device: one, name: 'A' },
          { device: two, room: 'absent' },
        ],
      }),
    ).toMatchObject({ problem: 'invalid_placement' });
    expect((await api.call('device', { device: one })).device.name).not.toBe('A');
    await api.call('devices.update', { device: one, room: 'garage' });
    expect(await api.call(guide, { ...updates, changes: [...updates.changes] })).toMatchObject({
      problem: 'stale',
    });
    const revised = await api.call(guide, { action: 'resume', setup: paired.setup });
    expect(
      await api.call(guide, { ...updates, ...current(revised), changes: [...updates.changes] }),
    ).toMatchObject({ state: 'done' });
    expect(await api.call('device', { device: one })).toMatchObject({
      device: { name: 'Hall light', room: 'kitchen', roomName: 'Kitchen' },
      source: { via: 'hue', bridgeId: first.hardwareId, address: first.address },
    });
    expect(
      (await api.call('room', { room: 'study' })).groups.flatMap((g) => g.devices.map((d) => d.id)),
    ).toContain(two);
    expect(
      (await api.call('discovery', {})).items.filter((d) => d.maker === 'hue').map((d) => d.state),
    ).toEqual(['added', 'needs_step']);
    const again = await pair(api, await api.call(guide, begin({ connection: paired.connection })));
    expect(again.devices).toEqual(paired.devices);
    expect(await api.call(guide, { action: 'cancel', ...current(again) })).toMatchObject({ state: 'done' });
    const upstairs = await pair(api, await api.call(guide, begin({ address: second.address })));
    await api.call(guide, { action: 'finish', ...current(upstairs) });
    offline = first.address;
    const active = (await api.call(directory, {})).connections.filter((c) => c.family === HUE_FAMILY);
    expect(active).toMatchObject([
      { id: paired.connection, state: 'degraded', problem: 'unreachable', deviceIds: paired.devices },
      { id: upstairs.connection, state: 'reading', problem: null, deviceIds: upstairs.devices },
    ]);
    const devices = await api.call('devices', { maker: 'hue' });
    expect(devices.total).toBe(4);
    expect(devices.rows.find((d) => d.id === one)).toMatchObject({ room: 'kitchen', name: 'Hall light' });
    expect((await api.call(directory, {})).pending).toEqual([]);
  });

  it('expires the review and button separately and discards approval on reconnect', async () => {
    let ms = Date.UTC(2031, 0, 1);
    const app = createFakeHomeApp({ now: () => new Date(ms), connectors: { hueButton: () => false } });
    const api = app.session;
    expect(await api.call(guide, begin({ address: '10.100.20.200' }))).toMatchObject({
      problem: 'unreachable',
    });
    const review = await api.call(guide, begin({ address: '10.100.20.83' }));
    const button = await api.call(guide, { action: 'approve', understood: true, ...current(review) });
    expect(await api.call(guide, { action: 'check', ...current(button) })).toMatchObject({ state: 'step' });
    ms += HUE_BUTTON_SECONDS * 1000;
    const timeout = await api.call(guide, { action: 'check', ...current(button) });
    expect(timeout).toMatchObject({ state: 'failed', problem: 'timed_out', recovery: 'retry' });
    const retry = await api.call(guide, { action: 'retry', ...current(timeout) });
    const waiting = await api.call(guide, { action: 'approve', understood: true, ...current(retry) });
    app.setReachable(false);
    app.setReachable(true);
    expect(await api.call(guide, { action: 'check', ...current(waiting) })).toMatchObject({
      problem: 'stale',
    });
    const resume = { action: 'resume', setup: current(waiting).setup } as const;
    expect(await api.call(guide, resume)).toMatchObject({ state: 'step', step: { kind: 'confirm' } });
    ms += CONNECTOR_GUIDE_SECONDS * 1000;
    expect(await api.call(guide, resume)).toMatchObject({ problem: 'expired' });
    expect((await api.call(directory, {})).pending).toEqual([]);
  });

  it('resumes on a second sealed device with fresh approval, isolating the person and setup after a lost reply', async () => {
    const { box } = await start('new');
    const browser = await generateIdentity();
    const mobile = await generateIdentity();
    await joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: browser,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Lena Waters',
      joiner: { kind: 'browser', device: 'Browser' },
    });
    const web = await session(box, browser, 'home_network');
    const person = (await web.call('me', {})).person;
    const invite = await web.call('invites.make', { person, kind: 'app' });
    await joinHomeBoxByInviteOverPipe({
      pipe: letters(box),
      appIdentity: mobile,
      expectedHomeBoxPeerId: box.key as PeerIdString,
      code: invite.link.code,
      joiner: { kind: 'phone', device: 'Phone' },
    });
    const phone = await session(box, mobile, 'home_network', 'phone', 47, 'nl');
    const old = await session(box, browser, 'home_network', 'browser', 46);
    const guest = await generateIdentity();
    const waiting = joinHomeBoxOverPipe({
      pipe: letters(box),
      appIdentity: guest,
      letters: FAKE_WORLD_HOME_LETTERS,
      name: 'Robin',
      joiner: { kind: 'phone', device: 'Guest' },
    });
    await expect.poll(() => box.home().joins.length).toBe(1);
    box.ownerAnswers('admin');
    await waiting;
    const admin = await session(box, guest);
    try {
      expect((await web.call('connectors', {})).setup).toEqual(flags);
      expect((await web.call(directory, {})).connections).toEqual([]);
      expect((await old.call('connectors', {})).setup).toBeUndefined();
      await expect(old.call(directory, {})).rejects.toMatchObject({ error: { code: 'unknown_call' } });
      const start = begin({ address: downstairs });
      const review = await web.call(guide, start);
      const button = await web.call(guide, { action: 'approve', understood: true, ...current(review) });
      const resume = { action: 'resume', setup: current(button).setup } as const;
      expect((await admin.call(directory, {})).pending).toHaveLength(0);
      expect(await admin.call(guide, resume)).toMatchObject({ problem: 'expired' });
      expect(await admin.call(guide, start)).toMatchObject({ problem: 'busy' });
      expect((await phone.call(directory, {})).pending).toMatchObject([{ setup: resume.setup }]);
      const onPhone = await phone.call(guide, resume);
      expect(onPhone).toMatchObject({
        state: 'step',
        step: { kind: 'confirm', text: expect.stringContaining('bewaart') },
      });
      expect(await web.call(guide, { action: 'check', ...current(button) })).toMatchObject({
        problem: 'stale',
      });
      const paired = await pair(phone, onPhone);
      const placement = await web.call(guide, resume);
      expect(placement).toMatchObject({ state: 'connected', devices: paired.devices });
      expect(await phone.call(guide, { action: 'finish', ...current(paired) })).toMatchObject({
        problem: 'stale',
      });
      const device = paired.devices[0];
      if (!device) throw new Error('No light to place');
      await web.call(guide, {
        action: 'finish',
        ...current(placement),
        changes: [{ device, room: 'study', name: 'Study lamp' }],
      });
      expect((await phone.call('device', { device })).device).toMatchObject({
        name: 'Study lamp',
        room: 'study',
      });
      expect((await phone.call('devices', { maker: 'hue' })).rows).toHaveLength(2);
      expect(await web.call(guide, resume)).toMatchObject({ state: 'done' });
      const adminId = (await admin.call('me', {})).person;
      await web.call('people.role', { person: adminId, role: 'member' });
      const downgraded = await session(box, guest);
      try {
        await expect(downgraded.call(directory, {})).rejects.toMatchObject({
          error: { code: 'not_allowed', need: 'admin' },
        });
      } finally {
        await downgraded.close();
      }
    } finally {
      await Promise.all([web.close(), phone.close(), old.close(), admin.close()]);
      box.stop();
    }
  });
});

it('keeps the existing pairing form working without guide support', async () => {
  for (const options of [{ minor: 46 }, { minor: 47, connectors: { setup: false as const } }]) {
    const api = createFakeHomeApp({ empty: true, ...options }).session;
    const input = { address: downstairs };
    expect(await api.call('hue.pair', input)).toMatchObject({ state: 'press_button' });
    expect(await api.call('hue.pair', input)).toMatchObject({ state: 'press_button' });
    expect(await api.call('hue.pair', input)).toMatchObject({ state: 'paired', address: downstairs });
    expect((await api.call('devices', { maker: 'hue' })).total).toBe(2);
  }
});

it('keeps repeated discovery, manual add, room changes and removal in the same home', async () => {
  const api = createFakeHomeApp({ empty: true }).session;
  const first = (await api.call('discovery', {})).items.find((d) => d.maker === 'shelly');
  if (!first) throw new Error('Missing Shelly');
  const { floor } = await api.call('floors.create', { name: 'Shed' });
  const { room } = await api.call('rooms.create', { name: 'Workshop', floor, outside: false });
  const { added } = await api.call('discovery.add', { items: [{ id: first.id, room }] });
  const device = added[0]?.id;
  if (!device) throw new Error('Missing added device');
  expect(await api.call('device', { device })).toMatchObject({ device: { room, roomName: 'Workshop' } });
  await api.call('rooms.update', { room, name: 'New workshop' });
  expect(
    await api.call('discovery.addManual', { maker: 'shelly', address: first.address, testOnly: false }),
  ).toMatchObject({
    device: { id: device, room, roomName: 'New workshop' },
  });
  expect((await api.call('devices', { maker: 'shelly' })).total).toBe(1);
  expect((await api.call('discovery.scan', {})).items.find((d) => d.id === first.id)).toMatchObject({
    state: 'added',
    existingDevice: device,
  });
  await api.call('devices.delete', { device });
  expect((await api.call('devices', { maker: 'shelly' })).total).toBe(0);
  expect((await api.call(directory, {})).connections).toEqual([]);
  expect((await api.call('discovery', {})).items.find((d) => d.id === first.id)).toMatchObject({
    state: 'new',
    existingDevice: null,
  });
});

it('configures USB adapters only on request and probes a Hue address without saving it', async () => {
  const api = createFakeHomeApp({ empty: true }).session;
  const found = (await api.call('discovery', {})).items.filter((d) => d.via === 'usb');
  expect(found.map((d) => d.maker)).toEqual(['p1', 'zigbee']);
  expect(
    await api.call('discovery.addManual', { maker: 'hue', address: '10.100.20.83', testOnly: true }),
  ).toMatchObject({
    reachable: true,
    device: null,
    detectedModel: 'BSB002',
  });
  expect(await api.call(directory, {})).toMatchObject({ connections: [], pending: [] });
  await api.call('discovery.add', { items: found.map(({ id }) => ({ id })) });
  expect((await api.call('sources', {})).settings).toMatchObject({
    p1: { on: true, portPath: 'auto' },
    zigbee: { on: true, channel: 20 },
  });
  expect(
    (await api.call('discovery.scan', {})).items
      .filter((d) => d.via === 'usb')
      .every((d) => d.state === 'added'),
  ).toBe(true);
  expect((await api.call(directory, {})).connections.map((c) => c.family).sort()).toEqual([
    'c-p1',
    'c-zigbee',
  ]);
  expect((await api.call('devices', {})).total).toBe(0);
});

it('shows only newly accepted push endpoints in the directory of a new home', async () => {
  let ms = Date.UTC(2031, 0, 1);
  const api = createFakeHomeApp({ empty: true, route: 'home_network', now: () => new Date(ms) }).session;
  const preview = await api.call('push.setup', PushSetupInput.parse(PUSH_EXAMPLES.addPreview.input));
  if (preview.status !== 'preview' || !preview.confirm) throw new Error(preview.status);
  expect((await api.call(directory, {})).connections).toEqual([]);
  await api.call('push.setup', { action: 'confirm', confirm: preview.confirm, request: 'accept_push' });
  ms += 3000;
  const connected = (await api.call(directory, {})).connections;
  expect(connected).toMatchObject([
    { family: 'mqtt', devices: 1, state: 'reading' },
    { family: 'esphome', devices: 1, state: 'reading' },
  ]);
  expect(connected[0]?.id).not.toBe(connected[1]?.id);
});

it('keeps push equipment private to a direct connection, even for the same owner', async () => {
  const { box } = await start('fresh');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Lena Waters',
    joiner: { kind: 'browser', device: 'Browser' },
  });
  const direct = await session(box, app, 'home_network');
  const linked = await session(box, app, 'whombat');
  try {
    const endpoints = async (api: HomeAppSession) =>
      (await api.call(directory, {})).connections.filter(
        (c) => c.family === 'mqtt' || c.family === 'esphome',
      );
    expect((await endpoints(direct)).length).toBeGreaterThan(0);
    expect(await endpoints(linked)).toEqual([]);
  } finally {
    await Promise.all([direct.close(), linked.close()]);
    box.stop();
  }
});
