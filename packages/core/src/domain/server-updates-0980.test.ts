/**
 * Contracts 0.98.0, a server's operating-system updates (Whombat server-updates.md SWU-01…SWU-15, CT-500…CT-506): the
 * host's package ops and their task, the server's report, the Servers tools and the asking.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { api } from '../contracts/index.js';
import {
  type CatalogEntry,
  catalogEntry,
  SERVERS_SENSITIVE,
  SERVERS_TOOLS,
  sensitiveReason,
  toolAlwaysAsks,
} from './connections-catalog.js';
import { serverAsksApply } from './hosts.js';
import { HOST_PACKAGE_NAME_PATTERN, HOST_PACKAGES_MAX } from './hosts-detail.js';
import { HOST_MANAGE_DESTRUCTIVE_OPS, HostManageRequest, isHostPackageManageOp } from './hosts-manage.js';

const servers = (): CatalogEntry => {
  const e = catalogEntry('whombat_servers');
  if (!e) throw new Error('no Servers entry');
  return e;
};
const tool = (name: string) => SERVERS_TOOLS.find((t) => t.name === name);
const schema = (name: string) => z.fromJSONSchema(tool(name)?.inputSchema as never);

describe('the host’s package ops (CT-500)', () => {
  it('knows Check and Install as package ops, and only Install as destructive', () => {
    expect(isHostPackageManageOp('packages.install')).toBe(true);
    expect(isHostPackageManageOp('plugin.update')).toBe(false);
    // Installing asks like updating a plugin or a container; checking changes nothing.
    expect(HOST_MANAGE_DESTRUCTIVE_OPS).toContain('packages.install');
    expect(HOST_MANAGE_DESTRUCTIVE_OPS).not.toContain('packages.check');
  });

  it('keeps the host platform to the package ops and their tasks', () => {
    expect(HostManageRequest.parse({ op: 'packages.check', platform: 'host' }).params).toEqual({});
    expect(HostManageRequest.safeParse({ op: 'packages.check' }).success).toBe(true);
    const named = HostManageRequest.parse({
      op: 'packages.install',
      platform: 'host',
      params: { packages: ['nginx', 'openssl:amd64', 'libstdc++6', 'linux-image-6.1.0-26-amd64', 'g++'] },
    });
    expect(named.params.packages).toHaveLength(5);
    const refused = (req: unknown, path: string) => {
      const r = HostManageRequest.safeParse(req);
      expect(r.success, JSON.stringify(req)).toBe(false);
      expect(r.error?.issues.map((i) => i.path.join('.'))).toContain(path);
    };
    refused({ op: 'config.set', platform: 'host', guestId: 'pve:101' }, 'platform');
    refused({ op: 'packages.install', platform: 'pve' }, 'platform');
    refused({ op: 'packages.install', guestId: 'pve:101' }, 'guestId');
    refused({ op: 'packages.check', params: { packages: ['nginx'] } }, 'params.packages');
    // Stopping a Check goes through `task.stop` on the host.
    expect(
      HostManageRequest.safeParse({
        op: 'task.stop',
        platform: 'host',
        params: { task: 'pkg:0123456789abcdef' },
      }).success,
    ).toBe(true);
    expect(api.hosts.getTask.query?.parse({ platform: 'host', logStart: '40' })).toEqual({
      platform: 'host',
      logStart: 40,
    });
  });

  it('takes only package names, 1 to 200 of them', () => {
    const install = (packages: unknown) =>
      HostManageRequest.safeParse({ op: 'packages.install', platform: 'host', params: { packages } }).success;
    for (const bad of ['-y', '', 'a b', 'nginx;reboot', '$(id)', 'x'.repeat(129)]) {
      expect(HOST_PACKAGE_NAME_PATTERN.test(bad), bad).toBe(false);
      expect(install([bad]), bad).toBe(false);
    }
    expect(install([])).toBe(false);
    expect(install('nginx')).toBe(false);
    expect(install(Array.from({ length: HOST_PACKAGES_MAX }, (_, i) => `pkg${i}`))).toBe(true);
    expect(install(Array.from({ length: HOST_PACKAGES_MAX + 1 }, (_, i) => `pkg${i}`))).toBe(false);
  });
});

describe('the Servers tools for updates (CT-505)', () => {
  it('reads with server_updates and changes with server_update', () => {
    expect(tool('server_updates')?.access).toBe('read');
    expect(tool('server_update')?.access).toBe('write');
    expect(tool('server_update')?.sensitive).toBeUndefined();
    expect(tool('server_update')?.description).toContain('unless the server is set not to ask');
  });

  it('takes a call as a model would make it', () => {
    expect(schema('server_updates').safeParse({ server: 'pve-02' }).success).toBe(true);
    expect(schema('server_updates').safeParse({ server: 'pve-02', all: true }).success).toBe(false);
    const update = schema('server_update');
    const S = { server: 'pve-02', reason: 'Security updates are waiting' };
    expect(update.safeParse({ ...S, action: 'check' }).success).toBe(true);
    expect(update.safeParse({ ...S, action: 'install' }).success).toBe(true);
    expect(update.safeParse({ ...S, action: 'install', packages: ['nginx', 'openssl'] }).success).toBe(true);
    expect(update.safeParse({ ...S, action: 'upgrade' }).success).toBe(false);
    expect(update.safeParse({ ...S, action: 'install', packages: ['nginx; reboot'] }).success).toBe(false);
    expect(update.safeParse({ ...S, action: 'install', packages: [] }).success).toBe(false);
    expect(update.safeParse({ server: 'pve-02', action: 'install' }).success).toBe(false);
  });

  it('asks before installing, never before checking', () => {
    const S = { server: 'pve-02', reason: 'x' };
    expect(sensitiveReason(servers(), 'server_update', { ...S, action: 'install' })).not.toBeNull();
    expect(
      sensitiveReason(servers(), 'server_update', { ...S, action: 'install', packages: ['nginx'] }),
    ).not.toBeNull();
    expect(sensitiveReason(servers(), 'server_update', { ...S, action: 'check' })).toBeNull();
    expect(sensitiveReason(servers(), 'server_updates', { server: 'pve-02' })).toBeNull();
    expect(toolAlwaysAsks(servers(), 'server_update')).toBe(false);
    expect(SERVERS_SENSITIVE.filter((r) => r.tools?.includes('server_update'))).toHaveLength(1);
  });

  it('tells the assistant how, within the guide’s 1 500 characters', () => {
    const guide = servers().guide;
    expect(guide.length).toBeLessThanOrEqual(1500);
    for (const fact of [
      'server_updates',
      'server_update',
      'server_power',
      'one node at a time',
      'major release',
    ])
      expect(guide).toContain(fact);
  });
});

describe('asking about updates (CT-504, SWU-08, SWU-09)', () => {
  it('always asks before installing on the server this Whombat runs on', () => {
    expect(serverAsksApply('server_update', { asksFirst: 'never', hostsThisWhombat: true })).toBe(true);
    expect(serverAsksApply('server_update', { asksFirst: 'never' })).toBe(false);
    expect(serverAsksApply('server_update', { asksFirst: 'risky' })).toBe(true);
    expect(serverAsksApply('server_update', { hostsThisWhombat: true })).toBe(true);
    expect(serverAsksApply('server_command', { asksFirst: 'never', hostsThisWhombat: true })).toBe(false);
  });
});
