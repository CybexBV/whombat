import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { api } from '../contracts/index.js';
import { REALTIME_EVENT_TOPICS, RealtimeEvent } from '../contracts/realtime.js';
import {
  type CatalogEntry,
  catalogEntry,
  SERVERS_TOOLS,
  sensitiveReason,
  toolAlwaysAsks,
} from './connections-catalog.js';
import { STARTABLE_GUIDE_TOPICS } from './guides.js';
import { HostRemoteToggles } from './hosts.js';
import {
  HOST_CONTROL_LEVEL_DEFAULT,
  HOST_CONTROL_LEVEL_SWITCHES,
  HOST_CONTROL_LEVELS,
  type HostControlLevel,
  HostCreateEnrollmentBody,
  HostInstallBody,
  hostInstallErrorText,
  parseHostInstallAddress,
} from './hosts-enroll.js';

const INSTALL_ID = 'inst_q3Vx9LpA0dZk';

const servers = (): CatalogEntry => {
  const e = catalogEntry('whombat_servers');
  if (!e) throw new Error('no Servers entry');
  return e;
};
const tool = (name: string) => SERVERS_TOOLS.find((t) => t.name === name);

describe('control levels (CT-373, 0.85.0)', () => {
  it('has three levels, full by default, each with exact switches', () => {
    expect(HOST_CONTROL_LEVEL_DEFAULT).toBe('full');
    for (const level of HOST_CONTROL_LEVELS) {
      const switches = HOST_CONTROL_LEVEL_SWITCHES[level];
      expect(HostRemoteToggles.parse(switches), level).toEqual(switches);
      expect(Object.keys(switches).sort(), level).toEqual(Object.keys(HostRemoteToggles.shape).sort());
      // Every level runs read-only checks.
      expect(switches.diagnose, level).toBe(true);
    }
    const on = (level: HostControlLevel) =>
      Object.entries(HOST_CONTROL_LEVEL_SWITCHES[level])
        .filter(([, v]) => v)
        .map(([k]) => k)
        .sort();
    expect(on('watch')).toEqual(['diagnose']);
    expect(on('operate')).toEqual(['console', 'diagnose', 'power']);
    expect(on('full')).toEqual(['console', 'diagnose', 'hostPower', 'hostShell', 'manage', 'power']);
  });
});

describe('pre-approved enrollments (CT-374, 0.85.0)', () => {
  it('keeps an empty POST valid and takes the level and a name', () => {
    const body = api.hosts.createEnrollment.body;
    expect(body.safeParse(undefined).success).toBe(true);
    expect(body.parse({})).toEqual({});
    expect(body.parse({ control: 'operate', name: 'pve-03' })).toEqual({
      control: 'operate',
      name: 'pve-03',
    });
    expect(HostCreateEnrollmentBody.safeParse({ control: 'root' }).success).toBe(false);
    expect(HostCreateEnrollmentBody.safeParse({ name: '' }).success).toBe(false);
    expect(HostCreateEnrollmentBody.safeParse({ name: 'x'.repeat(64) }).success).toBe(false);
    // Whombat always pre-approves: there is no `approve` to send.
    expect(HostCreateEnrollmentBody.safeParse({ approve: true }).success).toBe(false);
  });
});

describe('Sign in once (CT-375, CT-376, 0.85.0)', () => {
  it('words an error with what the person can act on', () => {
    const ctx = { address: '10.100.0.14', name: 'pve-03', whombat: '10.100.1.160:8443' };
    expect(hostInstallErrorText('sign_in_failed', ctx)).toContain('10.100.0.14');
    expect(hostInstallErrorText('sign_in_failed', ctx)).toContain('password');
    expect(hostInstallErrorText('sign_in_failed', { ...ctx, withKey: true })).toContain('user name or key');
    expect(hostInstallErrorText('cant_reach_whombat', ctx)).toMatch(/^pve-03 .*10\.100\.1\.160:8443/);
    // Without a name or Whombat address it falls back to the address it tried.
    const bare = hostInstallErrorText('cant_reach_whombat', { address: '10.100.0.14' });
    expect(bare).toMatch(/^10\.100\.0\.14 /);
    expect(bare).not.toContain('undefined');
    expect(hostInstallErrorText('timed_out', { ...ctx, installed: true })).toContain('installed');
  });

  it('takes a password or a Vault key, strictly, and never anything else', () => {
    const body = {
      address: '10.100.0.14',
      username: 'root',
      auth: { kind: 'password', password: 'correct horse' },
      control: 'full',
    };
    expect(HostInstallBody.parse(body)).toEqual(body);
    expect(api.hosts.startInstall.body.parse(body)).toEqual(body);
    const withKey = {
      ...body,
      username: 'deploy',
      auth: { kind: 'vault', entryId: 'vlt_servers' },
      name: 'pve-03',
      keepKey: { entryId: 'vlt_servers' },
    };
    expect(HostInstallBody.parse(withKey)).toEqual(withKey);
    expect(
      HostInstallBody.parse({ ...withKey, auth: { ...withKey.auth, password: 'sudo pw' } }).auth,
    ).toEqual({
      kind: 'vault',
      entryId: 'vlt_servers',
      password: 'sudo pw',
    });
    expect(HostInstallBody.parse({ ...body, keepKey: { create: true } }).keepKey).toEqual({ create: true });

    const refused: unknown[] = [
      { ...body, control: undefined },
      { ...body, auth: { kind: 'password', password: '' } },
      { ...body, auth: { kind: 'password' } },
      { ...body, auth: { kind: 'password', password: 'x', entryId: 'vlt_1' } },
      { ...body, auth: { kind: 'token', token: 'x' } },
      { ...body, keepKey: { create: false } },
      { ...body, keepKey: { entryId: 'vlt_1', create: true } },
      { ...body, keepKey: {} },
      { ...body, address: '' },
      { ...body, address: 'x'.repeat(256) },
      { ...body, username: 'x'.repeat(65) },
      { ...body, approve: true },
    ];
    for (const b of refused) expect(HostInstallBody.safeParse(b).success, JSON.stringify(b)).toBe(false);
  });

  it('reads an address as typed, port 22 unless given', () => {
    expect(parseHostInstallAddress('10.100.0.14')).toEqual({
      host: '10.100.0.14',
      hostKind: 'ipv4',
      port: 22,
    });
    expect(parseHostInstallAddress(' PVE-03.lan:2222 ')).toEqual({
      host: 'pve-03.lan',
      hostKind: 'name',
      port: 2222,
    });
    expect(parseHostInstallAddress('2001:db8::7')).toEqual({
      host: '2001:db8::7',
      hostKind: 'ipv6',
      port: 22,
    });
    expect(parseHostInstallAddress('[2001:db8::7]:2200')).toEqual({
      host: '2001:db8::7',
      hostKind: 'ipv6',
      port: 2200,
    });
    expect(parseHostInstallAddress('[2001:db8::7]')?.port).toBe(22);
    for (const bad of [
      '',
      'pve-03:',
      'pve-03:0',
      'pve-03:65536',
      'pve-03:22a',
      '[2001:db8::7',
      '[::1]x',
      'a b',
      '10.0.0.1:22:1',
    ])
      expect(parseHostInstallAddress(bad), bad).toBeNull();
  });

  it('says when a job moves on', () => {
    expect(RealtimeEvent.parse({ type: 'hosts.install', installId: INSTALL_ID, state: 'ready' })).toEqual({
      type: 'hosts.install',
      installId: INSTALL_ID,
      state: 'ready',
    });
    expect(REALTIME_EVENT_TOPICS['hosts.install']).toEqual(['hosts']);
  });
});

describe('server_add (CT-378, 0.85.0)', () => {
  it('only asks the owner, with a card', () => {
    const t = tool('server_add');
    expect(t?.access).toBe('read');
    expect(t?.sensitive).toBeUndefined();
    expect(t?.description).toContain('never get the password');
    expect(toolAlwaysAsks(servers(), 'server_add')).toBe(false);
    expect(sensitiveReason(servers(), 'server_add', { address: '10.100.0.40' })).toBeNull();
    expect(servers().guide).toContain('server_add');
    // Its card is posted by the tool, never started from the guides list.
    expect(STARTABLE_GUIDE_TOPICS as readonly string[]).not.toContain('add_server');
  });

  it('takes an address, and the user, level and name when given', () => {
    const schema = z.fromJSONSchema(tool('server_add')?.inputSchema as never);
    expect(schema.safeParse({ address: '10.100.0.40' }).success).toBe(true);
    expect(
      schema.safeParse({ address: '10.100.0.40', username: 'root', control: 'operate', name: 'pve-04' })
        .success,
    ).toBe(true);
    expect(schema.safeParse({}).success).toBe(false);
    expect(schema.safeParse({ address: '10.100.0.40', control: 'root' }).success).toBe(false);
    expect(schema.safeParse({ address: '10.100.0.40', password: 'x' }).success).toBe(false);
  });
});
