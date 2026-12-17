import { sha256Hex } from '@whombat/core/audit';
import { cameraSnapshotPieceFollows, type HomeCallInput, type HomeCallName } from '@whombat/home-api/v2';
import { CAMERA_CALL_EXAMPLES, CAMERAS_REFUSED } from '@whombat/home-api/v2/examples';
import { expect, it } from 'vitest';
import { decodeBase64 } from '../homeBox/v2/tunnel-pipe';
import { createFakeHomeApp } from './fake';

const door = { source: 'porch', camera: 'front-door' };
const take = { ...door, action: 'take', quality: 'standard' } as const;
const open = { ...door, quality: 'low', seconds: 120 } as const;

it('requires explicit camera grants, honors the route and expires both media with the grant', async () => {
  let time = Date.UTC(2032, 3, 7);
  const { session } = createFakeHomeApp({ now: () => new Date(time), route: 'home_network' });
  const { person } = await session.call('me', {});
  expect((await session.call('cameras', {})).cameras).toMatchObject([
    { media: [], last: { kind: 'doorbell' } },
    { media: [], live: false },
  ]);
  expect(await session.call('cameras.snapshot', take)).toEqual({ status: 'refused', why: 'no_grant' });
  const change = {
    ...door,
    person,
    revision: 1,
    days: 1,
    ops: ['snapshot', 'stream'],
  } satisfies HomeCallInput<'cameras.access.set'>;
  const grant = await session.call('cameras.access.set', change);
  if (grant.status !== 'granted') throw Error(grant.why);
  expect(await session.call('cameras.access.set', change)).toMatchObject({ why: 'stale' });
  expect((await session.call('cameras', {})).cameras[0]?.media).toEqual(['snapshot', 'stream']);
  const first = await session.call('cameras.snapshot', take);
  if (first.status !== 'piece') throw Error(first.why);
  const last = await session.call('cameras.snapshot', {
    action: 'piece',
    snapshot: first.snapshot,
    index: 1,
  });
  if (last.status !== 'piece') throw Error(last.why);
  expect(cameraSnapshotPieceFollows(first, last, 1)).toBe(true);
  const bytes = new Uint8Array(first.bytes);
  bytes.set(decodeBase64(first.data));
  bytes.set(decodeBase64(last.data), decodeBase64(first.data).length);
  expect(sha256Hex(bytes)).toBe(first.sha256);
  time += 86400000 - 15000;
  expect(await session.call('cameras.stream.open', open)).toMatchObject({
    status: 'open',
    until: grant.grant.until,
  });
  const pending = await session.call('cameras.snapshot', take);
  if (pending.status !== 'piece') throw Error(pending.why);
  time += 15000;
  expect(
    await session.call('cameras.snapshot', { action: 'piece', snapshot: pending.snapshot, index: 1 }),
  ).toEqual({ status: 'refused', why: 'expired' });
  expect(await session.call('cameras.access', {})).toMatchObject({ grants: [] });
  expect(await session.call('cameras.stream.open', open)).toMatchObject({ why: 'no_grant' });
  const app = createFakeHomeApp();
  const link = app.session;
  expect(await link.call('cameras.access.set', change)).toMatchObject({ status: 'granted' });
  expect((await link.call('cameras', {})).cameras[0]?.media).toEqual(['snapshot']);
  expect(await link.call('cameras.stream.open', open)).toEqual({ status: 'refused', why: 'route' });
  const held = await link.call('cameras.snapshot', take);
  if (held.status !== 'piece') throw Error(held.why);
  app.setReachable(false);
  app.setReachable(true);
  expect(await link.call('cameras.snapshot', { action: 'piece', snapshot: held.snapshot, index: 1 })).toEqual(
    { status: 'refused', why: 'unknown_snapshot' },
  );
});

it('rejects invalid and older camera calls and restricts grant changes to owners', async () => {
  const owner = createFakeHomeApp().session;
  const old = createFakeHomeApp({ minor: 30 }).session;
  const admin = createFakeHomeApp({ as: 'admin' }).session;
  for (const [name, example] of Object.entries(CAMERA_CALL_EXAMPLES)) {
    const call = name as keyof typeof CAMERA_CALL_EXAMPLES;
    const input = example.input as HomeCallInput<typeof call>;
    await expect(old.call(call, input)).rejects.toMatchObject({ code: 'unknown_call' });
    if (name.startsWith('cameras.access'))
      await expect(admin.call(call, input)).rejects.toMatchObject({ code: 'not_allowed' });
  }
  for (const { call, input } of CAMERAS_REFUSED)
    await expect(owner.call(call, input as HomeCallInput<HomeCallName>)).rejects.toMatchObject({
      code: 'invalid_input',
    });
});

it('links the workshop to a disabled local rule and rechecks its permission on a dry run', async () => {
  const owner = createFakeHomeApp({ migration: 'not_started' }).session;
  const sources = await owner.call('rules.workshop', { action: 'sources' });
  if (sources.status !== 'sources') throw Error(sources.status);
  const cameras = sources.sources.filter((s) => s.kind === 'camera');
  expect(cameras).toHaveLength(2);
  const ring = cameras[0],
    rule = ring?.rules[0]?.rule;
  if (!ring || !rule) throw Error('Missing local ring rule');
  expect(await owner.call('rule', { rule })).toMatchObject({
    on: false,
    takesOver: [],
    body: { when: [{ value: ring.value }] },
  });
  const preview = { action: 'dry_run', of: { of: 'rule', rule }, part: 'do' } as const;
  expect(await owner.call('rules.workshop', preview)).toMatchObject({
    dryRun: { triggers: [{ permitted: true }], sent: 0, changes: [{ value: 'living-reading-lamp.on' }] },
  });
  const edit = {
    action: 'source.permissions.set' as const,
    source: ring.source,
    revision: ring.revision,
    fields: [],
    rules: [],
  };
  const saved = await owner.call('rules.workshop', edit);
  if (saved.status !== 'saved') throw Error(saved.status);
  expect(await owner.call('rules.workshop', edit)).toMatchObject({ why: 'conflict' });
  expect(await owner.call('rules.workshop', preview)).toMatchObject({
    dryRun: { triggers: [{ permitted: false }] },
  });
  expect(await owner.call('rules.workshop', { action: 'undo', undo: saved.undo })).toMatchObject({
    status: 'undone',
  });
  expect(await owner.call('cameras.access', {})).toMatchObject({ grants: [] });
});

it('lists live view only with the stream grant at home from 2.40, and sends it only while the grant holds', async () => {
  const { session } = createFakeHomeApp({ route: 'home_network' });
  const { person } = await session.call('me', {});
  expect((await session.call('cameras', {})).cameras[0]).not.toHaveProperty('liveView');
  const grant = await session.call('cameras.access.set', {
    ...door,
    person,
    revision: 1,
    days: 1,
    ops: ['stream'],
  });
  if (grant.status !== 'granted') throw Error(grant.why);
  expect((await session.call('cameras', {})).cameras[0]?.liveView).toEqual(['low', 'medium']);
  const live = { action: 'open', ...door, quality: 'medium', seconds: 60 } as const;
  const opened = await session.call('cameras.live', live);
  if (opened.status !== 'open') throw Error(opened.status);
  const read = { action: 'read', view: opened.view, frame: 1 } as const;
  expect(await session.call('cameras.live', { ...read, page: 0 })).toMatchObject({
    status: 'page',
    pages: 3,
  });
  await session.call('cameras.access.revoke', { revision: grant.revision, grant: grant.grant.grant });
  expect(await session.call('cameras.live', { ...read, page: 1 })).toEqual({
    status: 'ended',
    why: 'no_grant',
  });
  expect(await session.call('cameras.live', live)).toEqual({ status: 'refused', why: 'no_grant' });

  // An app at 2.39 hears its stream grant as before, without live view, and the call is unknown to it.
  const older = createFakeHomeApp({ route: 'home_network', minor: 39 }).session;
  const mine = (await older.call('me', {})).person;
  await older.call('cameras.access.set', { ...door, person: mine, revision: 1, days: 1, ops: ['stream'] });
  const row = (await older.call('cameras', {})).cameras[0];
  expect(row?.media).toEqual(['stream']);
  expect(row).not.toHaveProperty('liveView');
  await expect(older.call('cameras.live', live)).rejects.toMatchObject({ code: 'unknown_call' });
});
