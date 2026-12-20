import { DISCOVERED_2_9 } from '@whombat/home-api/v2/examples';
import { generateIdentity } from '@whombat/secure-channel';
import { expect, it } from 'vitest';
import { joinHomeBoxOverPipe } from '../homeBox/v2/join';
import { createFakeHomeApp } from './fake';
import { FAKE_WORLD_HOME_LETTERS } from './fakeWorld';
import { letters, session, start } from './fakeWorldTestSession';

const found = DISCOVERED_2_9.wled;
const install = { discovery: found.id, room: 'study', name: 'Desk strip' };
const step = 'connectors.setup.step';
const use = 'connectors.permission.set';

it('keeps learning separate and permits only the owner to turn it on', async () => {
  const admin = createFakeHomeApp({ as: 'admin' }).session;
  expect(await admin.call('builder.status', {})).toMatchObject({
    learning: false,
    cannot: 'learning_off',
    build: null,
  });
  await expect(admin.call('builder.learning.set', { on: true })).rejects.toMatchObject({
    error: { code: 'not_allowed', need: 'owner' },
  });
  const owner = createFakeHomeApp().session;
  expect(await owner.call('builder.learning.set', { on: true })).toMatchObject({
    learning: true,
    cannot: 'signed_out',
    build: null,
  });
  expect(
    (await owner.call('discovery', {})).items.find((d) => d.id === DISCOVERED_2_9.airGradient.id)?.support,
  ).toBe('can_learn');
  await expect(
    owner.call('connectors.build.start', { discovery: DISCOVERED_2_9.airGradient.id, understood: true }),
  ).rejects.toMatchObject({ error: { code: 'connector', problem: 'signed_out' } });
});

it.each([0, 3] as const)(
  'installs the signed demo with Link, shows removal impact and checks grants with %i confirmed uses',
  async (wledConfirmedUses) => {
    const app = createFakeHomeApp({ connectors: { wledConfirmedUses } });
    const api = app.session;
    const before = await api.call('connectors.directory', {});
    expect(before.families.find((f) => f.brand === found.brand)).toMatchObject({
      origin: 'catalog',
      installed: false,
      controls: null,
    });
    await expect(api.call('connectors.install', install)).rejects.toMatchObject({
      error: { code: 'connector', problem: 'link_off' },
    });
    await api.call('ownLink.set', { on: true });
    const first = await api.call('connectors.install', install);
    expect(first).toMatchObject({ state: 'step', step: { kind: 'press_button' } });
    expect(await api.call(step, { setup: first.setup })).toMatchObject({
      state: 'step',
      step: { kind: 'fields', fields: [{ secret: true }] },
    });
    const done = await api.call(step, { setup: first.setup, answers: { pin: '0'.repeat(4) } });
    if (done.state !== 'done' || !done.added[0]) throw new Error(done.state);
    const connector = done.connector.id;
    const device = done.added[0].id;
    expect((await api.call('devices', { maker: 'connector', limit: 200 })).rows).toMatchObject([
      { id: device, room: install.room, name: install.name, connector: done.connector },
    ]);
    expect(await api.call('devices.impact', { device })).toMatchObject({
      device,
      channels: [`${device}.on`],
      rules: [],
      scenes: [],
    });
    const current = await api.call('connectors.directory', {});
    expect(current.connections.find((c) => c.family === connector)).toMatchObject({
      deviceIds: [device],
      state: 'reading',
    });
    expect((await api.call('discovery', {})).items.find((d) => d.id === found.id)).toMatchObject({
      state: 'added',
      existingDevice: device,
    });
    const grant = { connector, action: 'power_on' };
    expect((await api.call('connectors', {})).connectors.find((c) => c.id === connector)).toMatchObject({
      actions: [{ action: grant.action, permission: 'ask' }],
    });
    expect(await api.call('device', { device })).toMatchObject({
      source: { via: 'connector', sends: { actions: [{ permission: 'ask' }] } },
    });
    await api.call(use, { ...grant, permission: 'off' });
    const allowed = { ...grant, permission: 'allowed' } as const;
    const denied = { error: { code: 'connector', problem: 'allowed_not_offered' } };
    await expect(api.call(use, allowed)).rejects.toMatchObject(denied);
    await api.call('ownLink.set', { on: false });
    expect(await api.call(use, { ...grant, permission: 'ask' })).toMatchObject({
      actions: [{ permission: 'ask', confirmedUses: wledConfirmedUses }],
    });
    expect(await api.call('device', { device })).toMatchObject({
      device: { connector: done.connector },
      source: { via: 'connector', sends: { actions: [{ permission: 'ask' }] } },
    });
    if (wledConfirmedUses === 3) {
      expect(await api.call(use, allowed)).toMatchObject({ actions: [{ permission: 'allowed' }] });
      const { draft } = await api.call('scenes.draft', {
        name: 'Work',
        room: 'study',
        sets: [{ device, control: 'on', value: true }],
      });
      const { scene } = await api.call('scenes.save', { draft });
      const rule = app.rules.workshop.create('Start working', {
        kind: 'steps',
        when: [{ on: 'start' }],
        onlyIf: [],
        do: [{ do: 'scene', scene }],
        until: null,
      });
      const favourite = { kind: 'value', value: `${device}.on` } as const;
      await api.call('favourites.set', { items: [favourite] });
      expect(await api.call('devices.impact', { device })).toMatchObject({
        device,
        rules: [rule],
        scenes: [scene],
        favourites: [favourite],
      });
    } else await expect(api.call(use, allowed)).rejects.toMatchObject(denied);
    expect(await api.call(use, { ...grant, permission: 'off' })).toMatchObject({
      actions: [{ permission: 'off' }],
    });
    expect(await api.call('connectors.remove', { connector })).toEqual({ removed: true, devices: 1 });
    expect((await api.call('devices', { maker: 'connector' })).rows).toHaveLength(0);
    expect((await api.call('discovery', {})).items.find((d) => d.id === found.id)).toMatchObject({
      state: 'new',
      existingDevice: null,
    });
  },
);

it('shares the installed device and removal preview between sealed sessions, but never a private prompt', async () => {
  const { box } = await start('new');
  const app = await generateIdentity();
  await joinHomeBoxOverPipe({
    pipe: letters(box),
    appIdentity: app,
    letters: FAKE_WORLD_HOME_LETTERS,
    name: 'Lena Waters',
    joiner: { kind: 'phone', device: 'Phone' },
  });
  const first = await session(box, app, 'home_network', 'phone', 47, 'nl');
  const other = await session(box, app, 'home_network', 'phone');
  try {
    await first.call('ownLink.set', { on: true });
    const { setup } = await first.call('connectors.install', install);
    await expect(other.call(step, { setup })).rejects.toMatchObject({
      error: { code: 'not_found', what: 'setup' },
    });
    expect(await first.call(step, { setup })).toMatchObject({
      state: 'step',
      step: { kind: 'fields', fields: [{ label: 'Pincode van de ledstrip', secret: true }] },
    });
    const done = await first.call(step, { setup, answers: { pin: '0'.repeat(4) } });
    if (done.state !== 'done' || !done.added[0]) throw new Error(done.state);
    const device = done.added[0].id;
    expect(await other.call('devices', { maker: 'connector', limit: 200 })).toMatchObject({
      rows: [{ id: device, connector: done.connector }],
      total: 1,
      next: null,
      counts: { makers: [{ maker: 'connector', count: 1 }] },
    });
    expect(await other.call('devices.impact', { device })).toMatchObject({
      device,
      channels: [`${device}.on`],
      scenes: [],
      rules: [],
    });
    expect(await other.call('rules.helpers', { action: 'helpers' })).toMatchObject({
      status: 'helpers',
      helpers: [],
    });
    expect(await other.call('connectors.remove', { connector: done.connector.id })).toMatchObject({
      removed: true,
      devices: 1,
    });
    expect((await first.call('devices', { maker: 'connector' })).rows).toEqual([]);
  } finally {
    await Promise.all([first.close(), other.close()]);
    box.stop();
  }
});
