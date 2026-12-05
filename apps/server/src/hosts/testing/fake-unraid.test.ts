import { HostServerDetail } from '@whombat/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostsClient, HostsError } from '../client';
import { toHostServerDetail } from '../map';
import { type FakeHostsService, startFakeHosts } from './fake';

type Json = Record<string, unknown>;

const admin = { id: 'prn_mara', name: 'Mara', role: 'admin' as const };

let fake: FakeHostsService;
let client: HostsClient;

beforeEach(async () => {
  fake = await startFakeHosts();
  fake.manage.taskMs = 5;
  client = new HostsClient({ socket: fake.socket, tokenFile: fake.tokenFile });
});
afterEach(() => fake.stop());

function call<T = Json>(
  method: 'GET' | 'POST' | 'PUT',
  path: string,
  body?: unknown,
  actor: { id: string; name: string; role: 'viewer' | 'operator' | 'admin' } = admin,
): Promise<T> {
  return client.json<T>({ method, path: `/api/v1/servers/${path}`, body, actor });
}

/** The problem a call ends with. */
async function refusal(p: Promise<unknown>): Promise<HostsError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(HostsError);
  return err as HostsError;
}

/** Waits for an agent task to end and gives its status. */
async function ended(server: string, id: string): Promise<Json> {
  for (let i = 0; i < 200; i++) {
    const t = await client.json<Json>({
      path: `/api/v1/servers/${server}/tasks/${encodeURIComponent(id)}`,
      query: { platform: 'unraid' },
      actor: admin,
    });
    if (t.status !== 'running') return t;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`task ${id} didn't end`);
}

const taskId = (answer: Json) => String((answer.task as Json).id);
const unraid = () => fake.details.blackbox?.unraid as Json & { array: Json & { parity: Json } };
const parity = () => unraid().array.parity as Json & { history: Json[] };
const hintKinds = () => ((fake.details.blackbox?.hints as Json[]) ?? []).map((h) => String(h.kind)).sort();

describe('the fake hosts service as an unRAID server (blackbox)', () => {
  it('serves the unRAID detail in the shape the contract maps', async () => {
    const d = await call<Json>('GET', 'blackbox');
    expect((d.server as Json).detail_view).toBe('unraid');
    const mapped = toHostServerDetail(d, [], null, new Date('2026-10-11T14:00:00Z'));
    expect(HostServerDetail.safeParse(mapped).error).toBeUndefined();
    expect(mapped.unraid?.array.parity.last?.result).toBe('ok');
    expect(mapped.unraid?.pools.map((p) => p.name)).toEqual(['apps', 'data', 'storage']);
    // Two finished agent tasks from before.
    const list = await client.json<{ items: Json[] }>({
      path: '/api/v1/servers/blackbox/tasks',
      query: { platform: 'unraid' },
      actor: admin,
    });
    expect(list.items.map((t) => t.status).sort()).toEqual(['error', 'ok']);
    expect(list.items.every((t) => String(t.id).startsWith('unraid:'))).toBe(true);
  });

  it('pauses, resumes and cancels a parity check', async () => {
    expect((await refusal(call('POST', 'blackbox/unraid/parity/pause'))).code).toBe('busy');
    fake.manage.holdTasks = true;
    const check = taskId(await call<Json>('POST', 'blackbox/unraid/parity/start'));
    const pause = taskId(await call<Json>('POST', 'blackbox/unraid/parity/pause'));
    fake.manage.finishTask(pause);
    expect(parity().state).toBe('paused');
    expect((await refusal(call('POST', 'blackbox/unraid/parity/pause'))).code).toBe('busy');
    const resume = taskId(await call<Json>('POST', 'blackbox/unraid/parity/resume'));
    fake.manage.finishTask(resume);
    expect(parity().state).toBe('running');
    const cancel = taskId(await call<Json>('POST', 'blackbox/unraid/parity/cancel'));
    fake.manage.finishTask(cancel);
    expect(await ended('blackbox', check)).toMatchObject({ status: 'error', message: 'cancelled' });
    expect(parity()).toMatchObject({ state: 'idle', last: { result: 'cancelled' } });
  });

  it('spins disks down and up, and runs the mover once at a time', async () => {
    const bad = await refusal(call('POST', 'blackbox/unraid/disks/disk9/spin-down'));
    expect([bad.code, bad.fieldErrors]).toEqual(['invalid_value', { disk: 'No disk of that name.' }]);
    const disks = () => unraid().array.disks as Json[];
    await ended('blackbox', taskId(await call<Json>('POST', 'blackbox/unraid/disks/parity/spin-down')));
    expect(disks()[0]).toMatchObject({ name: 'parity', spun_down: true, temp_c: null });
    expect(disks()[1]).toMatchObject({ name: 'disk1', spun_down: false });
    await ended('blackbox', taskId(await call<Json>('POST', 'blackbox/unraid/disks/all/spin-up')));
    expect(disks()[0]).toMatchObject({ spun_down: false, temp_c: 33 });

    fake.manage.holdTasks = true;
    const mover = taskId(await call<Json>('POST', 'blackbox/unraid/mover'));
    expect(unraid().array.mover_running).toBe(true);
    expect((await refusal(call('POST', 'blackbox/unraid/mover'))).code).toBe('busy');
    fake.manage.finishTask(mover);
    expect(unraid().array.mover_running).toBe(false);
  });

  it('checks and updates plugins, never Unraid itself', async () => {
    expect(taskId(await call<Json>('POST', 'blackbox/unraid/plugins/check'))).toMatch(/^unraid:/);
    const own = await refusal(
      call('POST', 'blackbox/unraid/plugins/unRAIDServer.plg/update', { confirm: true }),
    );
    expect([own.status, own.code]).toEqual([403, 'not_allowed']);
    expect(
      (await refusal(call('POST', 'blackbox/unraid/plugins/nope.plg/update', { confirm: true }))).code,
    ).toBe('not_found');
    expect((await refusal(call('POST', 'blackbox/unraid/plugins/unassigned.devices.plg/update'))).code).toBe(
      'confirm_required',
    );
    const up = await call<Json>('POST', 'blackbox/unraid/plugins/unassigned.devices.plg/update', {
      confirm: true,
    });
    await ended('blackbox', taskId(up));
    const plugins = () => unraid().plugins as Json[];
    expect(plugins().find((p) => p.file === 'unassigned.devices.plg')).toMatchObject({
      version: '2026.10.12',
      update: null,
    });
    expect(fake.details.blackbox?.hints).toContainEqual(
      expect.objectContaining({ kind: 'unraid.plugin_updates', title: '1 plugin update' }),
    );
    await ended(
      'blackbox',
      taskId(await call<Json>('POST', 'blackbox/unraid/plugins/all/update', { confirm: true })),
    );
    expect(plugins().every((p) => p.update === null)).toBe(true);
    expect(hintKinds()).not.toContain('unraid.plugin_updates');
  });

  it('archives unRAID notifications, one or all', async () => {
    const notes = () => unraid().notifications as Json[];
    const alert = String(notes()[0]?.id);
    expect(fake.details.blackbox?.hints).toContainEqual(
      expect.objectContaining({ kind: 'unraid.notification', entity: alert, severity: 'warning' }),
    );
    expect((await refusal(call('POST', 'blackbox/unraid/notifications/archive', { id: 'nope' }))).code).toBe(
      'not_found',
    );
    expect(await call<Json>('POST', 'blackbox/unraid/notifications/archive', { id: alert })).toMatchObject({
      ok: true,
    });
    expect(notes().map((n) => n.id)).not.toContain(alert);
    expect(fake.details.blackbox?.hints).toContainEqual(
      expect.objectContaining({ kind: 'unraid.notification', severity: 'info' }),
    );
    await call('POST', 'blackbox/unraid/notifications/archive');
    expect(notes()).toEqual([]);
    expect(hintKinds()).not.toContain('unraid.notification');
  });

  it('refuses when managing is off, and on a server without unRAID', async () => {
    const switches = fake.switchesOf('blackbox') as Json;
    switches.manage = false;
    const off = await refusal(call('POST', 'blackbox/unraid/parity/start'));
    expect([off.status, off.code]).toEqual([403, 'manage_disabled']);
    expect((await refusal(call('PUT', 'blackbox/guests/docker:plex/autostart', { on: false }))).code).toBe(
      'manage_disabled',
    );
    const none = await refusal(call('POST', 'basalt/unraid/mover'));
    expect([none.status, none.code]).toEqual([501, 'unsupported']);
  });
});
