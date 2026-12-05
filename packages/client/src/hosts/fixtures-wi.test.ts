import {
  HostFleet,
  HostGuestDetail,
  HostManageReadResult,
  HostServerDetail,
  HostTask,
} from '@whombat/core/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHostsFixtures, type HostsFixtureAnswer } from './fixtures';

const NOW = Date.parse('2026-10-17T12:00:00Z');
const enc = encodeURIComponent;

// The world is seeded at NOW and its wall clock (backups' expiry, tasks' times) is `Date.now()`: the same moment, so a
// backup that expires four days after NOW is still listed whatever today's date is.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
});
afterEach(() => {
  vi.useRealTimers();
});

function world() {
  const { handle } = createHostsFixtures(NOW);
  const get = (path: string, query: Record<string, string> = {}) =>
    handle({ method: 'GET', path, query, body: {} });
  const read = (query: Record<string, string>) => get('/servers/thetitan/manage', query);
  const manage = (body: Record<string, unknown>) =>
    handle({ method: 'POST', path: '/servers/thetitan/manage', query: {}, body });
  /** Reads a task until it ends. */
  const finish = (a: HostsFixtureAnswer | null): HostTask => {
    const id = (a?.body as { task: { id: string } } | undefined)?.task.id ?? '';
    let last: HostTask | undefined;
    for (let i = 0; i < 12; i++) {
      last = HostTask.parse(get(`/servers/thetitan/tasks/${enc(id)}`, { logStart: '0' })?.body);
      if (last.status !== 'running') break;
    }
    return last as HostTask;
  };
  return { get, read, manage, finish };
}

const parsed = (a: HostsFixtureAnswer | null) => HostManageReadResult.parse(a?.body);

describe('stream WI fixtures (The Titan as an Incus server)', () => {
  it('show thetitan as an Incus server that runs this Whombat, in the contracts’ shapes', () => {
    const { get } = world();
    const d = HostServerDetail.parse(get('/servers/thetitan')?.body);
    expect(d.server.platform).toBe('incus');
    expect(d.server.hostsThisWhombat).toBe(true);
    expect(d.incus?.version).toBe('6.0.4');
    expect(d.incus?.projects.map((p) => p.name)).toEqual(['default', 'ci-platform']);
    expect(d.incus?.pools.map((p) => p.name)).toEqual(['default', 'ci-nvme', 'demo']);
    expect(d.incus?.profiles.find((p) => p.name === 'default')?.usedBy).toBe(4);
    const self = d.workloads?.incus?.guests.filter((g) => g.self);
    expect(self?.map((g) => g.name)).toEqual(['whombat-dev-box']);
    const fleet = HostFleet.parse(get('/fleet')?.body);
    expect(fleet.servers.find((s) => s.id === 'thetitan')?.platform).toBe('incus');
    expect(
      HostGuestDetail.parse(get(`/servers/thetitan/guests/${enc('incus:whombat-dev-box')}`)?.body).self,
    ).toBe(true);
  });

  it('refuse what would change the guest Whombat runs in, and allow its backups', () => {
    const { manage } = world();
    const self = 'incus:whombat-dev-box';
    const set = manage({ op: 'config.set', guestId: self, params: { set: { 'limits.cpu': '8' } } });
    expect(set?.status).toBe(409);
    expect(manage({ op: 'guest.rename', guestId: self, params: { name: 'x' } })?.status).toBe(409);
    expect(manage({ op: 'backup.create', guestId: self, params: { platform: 'incus' } })?.status).toBe(200);
  });

  it('keep the allowlist: restricted keys, keys from a profile, digests', () => {
    const { manage, read } = world();
    const cfg = parsed(read({ op: 'config.get', guestId: 'incus:dashboard' }));
    if (cfg.op !== 'config.get') throw new Error('not a config');
    const digest = cfg.config.digest;
    expect(
      manage({ op: 'config.set', guestId: 'incus:dashboard', digest, params: { set: { 'raw.lxc': 'x' } } })
        ?.status,
    ).toBe(403);
    expect(
      manage({
        op: 'config.set',
        guestId: 'incus:dashboard',
        digest,
        params: { set: { 'snapshots.expiry': '' } },
      })?.status,
    ).toBe(400);
    const ok = manage({
      op: 'config.set',
      guestId: 'incus:dashboard',
      digest,
      params: { set: { 'limits.memory': '4GiB', 'user.note': 'hi' } },
    });
    expect(ok?.status).toBe(200);
    expect(
      manage({ op: 'config.set', guestId: 'incus:dashboard', digest, params: { set: {} } })?.status,
    ).toBe(409);
  });
});
