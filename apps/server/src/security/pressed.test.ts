import { describe, expect, it } from 'vitest';
import type { SecurityTargetRow } from '../db/schema/index';
import { containerUpdate } from './inventory';
import { coversCall } from './pressed';

const container = (name: string, over: Partial<SecurityTargetRow> = {}): SecurityTargetRow => ({
  thing: 'server:nas-01',
  name: `${name} on nas-01`,
  how: 'container',
  container: `docker:${name}`,
  canUpdate: true,
  ...over,
});
const TARGETS = [
  container('flaresolverr', { via: 'unraid' }),
  container('immich'),
  container('paperless', { canUpdate: false }),
];
const server = { id: 'nas-01' };

describe('what a press on Update covers', () => {
  it('covers the containers the card names, each by its own way, on their own server', () => {
    const unraid = (guest: string, on = server) =>
      coversCall(TARGETS, { tool: 'container_update', args: { action: 'update', guest }, server: on });
    expect(unraid('docker:flaresolverr')).toBe(true);
    expect(unraid('flaresolverr')).toBe(true);
    expect(unraid('docker:immich')).toBe(false);
    expect(unraid('docker:flaresolverr', { id: 'nas-02' })).toBe(false);
    const compose = (args: Record<string, unknown>) =>
      coversCall(TARGETS, { tool: 'app_update', args, server });
    expect(compose({ apps: ['docker:immich'] })).toBe(true);
    expect(compose({ apps: ['docker:immich', 'docker:paperless'] })).toBe(false);
    // A database or a new major version asks by itself.
    expect(compose({ apps: ['docker:immich'], reasons: ['major'] })).toBe(false);
    expect(compose({ apps: ['docker:immich'], ask: true })).toBe(false);
  });

  it('never covers the server Whombat runs on, a restart, or everything that waits', () => {
    const targets: SecurityTargetRow[] = [
      { thing: 'server:nas-01', name: 'nas-01', how: 'package', packages: ['openssl'], canUpdate: true },
    ];
    const install = (args: Record<string, unknown>, own = false) =>
      coversCall(targets, {
        tool: 'server_update',
        args: { action: 'install', ...args },
        server: { ...server, hostsThisWhombat: own },
      });
    expect(install({ packages: ['openssl'] })).toBe(true);
    expect(install({ packages: ['openssl'] }, true)).toBe(false);
    expect(install({})).toBe(false);
    expect(coversCall(targets, { tool: 'server_power', args: { action: 'reboot' }, server })).toBe(false);
  });
});

describe('how a container is updated', () => {
  it('goes by Compose or its Unraid template, and only to something newer', () => {
    const image = 'ghcr.io/example/app:latest';
    const app = { blocked: null };
    expect(containerUpdate({ image, app, updateAvailable: true }, false)).toEqual({ canUpdate: true });
    expect(containerUpdate({ image, app: { blocked: 'pinned' } }, false)).toEqual({ canUpdate: false });
    expect(containerUpdate({ image, template: true }, true)).toEqual({ canUpdate: true, via: 'unraid' });
    expect(containerUpdate({ image, template: true }, false)).toEqual({ canUpdate: false });
    expect(containerUpdate({ image, template: true, updateAvailable: false }, true)).toEqual({ waits: true });
  });

  it('waits for its maker only when it follows the newest version', () => {
    const waits = (image: string) =>
      containerUpdate({ image, app: { blocked: null }, updateAvailable: false }, false).waits === true;
    expect(
      ['flaresolverr/flaresolverr', 'localhost:5000/app', 'app:latest', 'app:release'].map(waits),
    ).toEqual([true, true, true, true]);
    // Set to one version: its maker may well have a newer one.
    expect(['immich-server:v3.3.3', 'redis:6.2-alpine', 'app@sha256:0a'].map(waits)).toEqual([
      false,
      false,
      false,
    ]);
  });
});
