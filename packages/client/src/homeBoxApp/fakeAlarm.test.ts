import type { HomeCallInput, HomeCallName } from '@whombat/home-api/v2';
import { ALARM_CALL_EXAMPLES, ALARM_REFUSED } from '@whombat/home-api/v2/examples';
import { expect, it } from 'vitest';
import { createFakeHomeApp } from './fake';

it('keeps alarm setup private and refuses impersonation, live operation and old apps', async () => {
  const owner = createFakeHomeApp().session;
  const old = createFakeHomeApp({ minor: 33 }).session;
  const admin = createFakeHomeApp({ as: 'admin' }).session;
  const member = createFakeHomeApp({ as: 'member' }).session;
  for (const [name, example] of Object.entries(ALARM_CALL_EXAMPLES)) {
    const call = name as keyof typeof ALARM_CALL_EXAMPLES;
    const input = example.input as HomeCallInput<typeof call>;
    await expect(old.call(call, input)).rejects.toMatchObject({ code: 'unknown_call' });
    if (name.startsWith('alarm.setup') || name === 'alarm.operation')
      await expect(admin.call(call, input)).rejects.toMatchObject({
        error: { code: 'not_allowed', need: 'owner' },
      });
  }
  for (const { call, input } of ALARM_REFUSED)
    await expect(owner.call(call, input as HomeCallInput<HomeCallName>)).rejects.toMatchObject({
      code: 'invalid_input',
    });
  const view = await member.call('alarm', {});
  if (view.status !== 'alarm') throw Error(view.status);
  expect(view).toMatchObject({
    you: { arm: ['house'], disarm: [], access: ['drive_gate'] },
    gaps: null,
    needed: [{ need: 'acknowledge', you: false }],
  });
  expect(JSON.stringify(view)).not.toContain('hp_');
  await expect(
    member.call('alarm.reset', { partition: 'house', revision: view.revision }),
  ).rejects.toMatchObject({ code: 'not_allowed' });
  expect(
    await member.call('alarm.arm', {
      partition: 'house',
      mode: 'armed_home',
      bypass: ['living_window'],
      revision: view.revision,
    }),
  ).toMatchObject({ why: 'not_granted' });
  expect(await admin.call('alarm', {})).toMatchObject({
    you: { arm: ['house'], disarm: ['house'], access: ['front_lock'] },
    gaps: null,
  });
});

it('checks the alarm preview at save and uses the box clock for expiry and exit, and locks nobody out for refused tries', async () => {
  let time = Date.UTC(2031, 3, 7);
  const { session: s } = createFakeHomeApp({
    migration: 'not_started',
    route: 'home_network',
    now: () => new Date(time),
  });
  const read = async () => {
    const alarm = await s.call('alarm', {});
    if (alarm.status !== 'alarm') throw Error(alarm.status);
    return alarm;
  };
  const before = await s.call('alarm.setup', {});
  if (before.status !== 'setup' || !before.setup) throw Error('missing setup');
  const { revision, setup } = before;
  const draft = { from: 'draft', revision, setup } as const;
  const preview = async () => {
    const p = await s.call('alarm.setup.preview', draft);
    if (p.status !== 'preview' || !p.confirm) throw Error('not confirmed');
    return { confirm: p.confirm, revision };
  };
  const stale = await preview();
  time += 300000;
  expect(await s.call('alarm.setup.save', stale)).toMatchObject({ why: 'expired' });
  const review = await preview();
  const request = { partition: 'house', revision: (await read()).revision };
  expect(await s.call('alarm.reset', request)).toMatchObject({ why: 'unacknowledged' });
  const ack = await s.call('alarm.acknowledge', request);
  expect(ack.status).toBe('done');
  expect(await s.call('alarm.setup.save', review)).toMatchObject({ why: 'changed' });
  expect(await s.call('alarm.setup.save', review)).toMatchObject({ why: 'unknown_confirm' });
  expect(await s.call('alarm.reset', { ...request, revision: ack.revision })).toMatchObject({
    status: 'done',
  });
  const arm = {
    partition: 'house',
    mode: 'armed_home',
    revision: (await read()).revision,
    bypass: [],
  } as const;
  expect(await s.call('alarm.arm', { ...arm, bypass: [] })).toMatchObject({
    why: 'not_ready',
    items: [{ id: 'living_window' }],
  });
  const armed = await s.call('alarm.arm', { ...arm, bypass: ['living_window'] });
  expect(armed.status).toBe('done');
  expect((await read()).partitions[0]).toMatchObject({ phase: 'exit' });
  time += 30000;
  expect(await s.call('alarm.disarm', { ...request, revision: armed.revision })).toMatchObject({
    why: 'stale',
  });
  const status = await read();
  expect(status.partitions[0]).toMatchObject({ phase: 'armed', deadline: null });
  const done = await s.call('alarm.disarm', { ...request, revision: status.revision });
  expect(done.status).toBe('done');
  const release = await s.call('alarm.access.release', { revision: done.revision, access: 'front_lock' });
  expect(release.status).toBe('withheld');
  expect((await read()).access[0]?.secured).toBe('secured');
  setup.grants = setup.grants.map((g) => ({ ...g, access: [] }));
  const saved = await s.call('alarm.setup.save', await preview());
  if (saved.status !== 'saved' || !saved.digest) throw Error('not saved');
  expect(saved.operation).toBe('off');
  expect(
    await s.call('alarm.operation', { revision: saved.revision, digest: saved.digest, operation: 'shadow' }),
  ).toMatchObject({ status: 'set' });
  const unlock = async () =>
    s.call('alarm.access.release', { access: 'front_lock', revision: (await read()).revision });
  for (let i = 0; i < 3; i++) expect(await unlock()).toMatchObject({ why: 'not_granted' });
  expect(await unlock()).toMatchObject({ why: 'not_granted' });
  expect((await read()).latches).toMatchObject([
    { kind: 'denied', items: [{ kind: 'access', id: 'front_lock' }] },
  ]);
  expect((await read()).access[0]?.lockedUntil).toBeNull();
});
