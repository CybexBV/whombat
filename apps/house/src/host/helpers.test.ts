import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { type AnyIntegration, defineIntegration, type InstanceEvents } from '../integrations/integration.js';
import { createMemoryStore, recordEvents } from '../integrations/testing.js';
import { HouseStore } from '../store/store.js';
import {
  configPreservesIdentity,
  isSecretConfigKey,
  parseLiveConfigUpdate,
  preserveStoredSecrets,
} from './helpers.js';
import { HouseHost, type HousePushPayload } from './host.js';

const KEY = Buffer.alloc(32, 0x3b);
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'whombat-house-helpers-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('live events.config secret preservation and identity checks', () => {
  const hubSchema = z.object({
    host: z.string().min(1),
    bridgeId: z.string().min(1),
    appKey: z.string().min(1),
    nested: z
      .object({
        port: z.number().int(),
        token: z.string().min(1),
      })
      .optional(),
  });

  const dummyDef: AnyIntegration = defineIntegration({
    id: 'hue',
    configVersion: 1,
    configSchema: hubSchema,
    network: { homePorts: [443] },
    sharing: 'shared',
    textKeys: [],
    async beginSetup() {
      return { kind: 'error', errorCode: 'not_reached', detail: null, step: null, state: null };
    },
    async continueSetup() {
      return { kind: 'error', errorCode: 'not_reached', detail: null, step: null, state: null };
    },
    async start() {
      return {
        devices: () => [],
        stateOf: () => null,
        act: async () => ({ outcome: 'failed', errorCode: 'failed', detail: null }),
        stop: async () => undefined,
      };
    },
  });

  it('identifies secret keys while leaving non-secret *Key identifiers distinct', () => {
    expect(isSecretConfigKey('key')).toBe(true);
    expect(isSecretConfigKey('appKey')).toBe(true);
    expect(isSecretConfigKey('applicationKey')).toBe(true);
    expect(isSecretConfigKey('username')).toBe(true);
    expect(isSecretConfigKey('password')).toBe(true);
    expect(isSecretConfigKey('accessToken')).toBe(true);
    expect(isSecretConfigKey('uniqueKey')).toBe(false);
    expect(isSecretConfigKey('deviceKey')).toBe(false);
  });

  it('restores omitted top-level and nested sealed secrets from stored config', () => {
    const current = {
      host: '192.0.2.10',
      bridgeId: '001788fffe123456',
      appKey: 'sealed-hue-key',
      nested: { port: 443, token: 'sealed-nested-token' },
    };
    const parsed = parseLiveConfigUpdate(
      dummyDef,
      { host: '192.0.2.44', bridgeId: '001788fffe123456', nested: { port: 8443 } },
      current,
    );
    expect(parsed).toEqual({
      ok: true,
      config: {
        host: '192.0.2.44',
        bridgeId: '001788fffe123456',
        appKey: 'sealed-hue-key',
        nested: { port: 8443, token: 'sealed-nested-token' },
      },
    });
    expect(configPreservesIdentity(current, parsed.ok ? parsed.config : null, 'hue:001788fffe123456')).toBe(
      true,
    );
  });

  it('refuses any candidate that alters an existing secret or introduces a new secret key', () => {
    const current = {
      host: '192.0.2.10',
      bridgeId: '001788fffe123456',
      appKey: 'sealed-hue-key',
      nested: { port: 443, token: 'sealed-nested-token' },
    };

    expect(
      parseLiveConfigUpdate(dummyDef, { ...current, host: '192.0.2.44', appKey: 'attacker-key' }, current),
    ).toEqual({ ok: false, reason: 'secret_changed' });

    expect(
      parseLiveConfigUpdate(
        dummyDef,
        { ...current, host: '192.0.2.44', nested: { port: 443, token: 'attacker-token' } },
        current,
      ),
    ).toEqual({ ok: false, reason: 'secret_changed' });

    expect(
      preserveStoredSecrets(
        { host: '192.0.2.10', bridgeId: 'b1' },
        { host: '192.0.2.11', bridgeId: 'b1', token: 'injected' },
      ),
    ).toEqual({ ok: false });
  });
});

describe('HouseHost health reasons and sealed-secret preservation', () => {
  it('carries health(false, auth_revoked) through pushes, status(), and devices(), then clears on recovery', async () => {
    const dir = makeTempDir();
    let clock = 1_700_000_000_000;
    const store = new HouseStore({
      stateDir: dir,
      sealingKey: KEY,
      now: () => clock,
    });

    let capturedEvents: InstanceEvents | null = null;
    const schema = z.object({
      host: z.string().min(1),
      bridgeId: z.string().min(1),
      appKey: z.string().min(1),
    });

    const hueDef: AnyIntegration = defineIntegration({
      id: 'hue',
      configVersion: 1,
      configSchema: schema,
      network: { homePorts: [443] },
      sharing: 'shared',
      textKeys: [],
      async beginSetup() {
        return {
          kind: 'done',
          title: 'Hue Bridge',
          uniqueKey: 'hue:001788fffe010203',
          config: { host: '192.0.2.10', bridgeId: '001788fffe010203', appKey: 'sealed-hue-secret' },
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'not_reached', detail: null, step: null, state: null };
      },
      async start(_ctx, _cfg, events) {
        capturedEvents = events;
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => undefined,
        };
      },
    });

    const host = new HouseHost({
      store,
      integrations: [hueDef],
      backupDir: null,
      now: () => clock,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });

    const pushes: HousePushPayload[] = [];
    host.onPush((p) => pushes.push(p));

    await host.start();
    const res = await host.beginSetup({ integration: 'hue', found: null, host: '192.0.2.10' });
    expect(res.kind).toBe('done');
    const instanceId = res.kind === 'done' ? res.instanceId : '';
    expect(capturedEvents).not.toBeNull();
    if (!capturedEvents) throw new Error('expected captured events');
    const events: InstanceEvents = capturedEvents;

    pushes.length = 0;
    clock += 1_000;
    events.health(false, 'auth_revoked');

    expect(pushes).toEqual([
      {
        kind: 'push',
        event: 'health_changed',
        instanceId,
        answering: false,
        downSince: new Date(clock).toISOString(),
        reason: 'auth_revoked',
      },
    ]);
    expect(host.status().instances[0]).toMatchObject({
      id: instanceId,
      answering: false,
      reason: 'auth_revoked',
    });
    expect(host.devices(instanceId).instances[0]).toMatchObject({
      instanceId,
      answering: false,
      reason: 'auth_revoked',
    });

    // Updating only the reason while still down emits an updated health_changed push and keeps downSince.
    const originalDownSince = new Date(clock).toISOString();
    pushes.length = 0;
    clock += 5_000;
    events.health(false, 'unreachable');
    expect(pushes).toEqual([
      {
        kind: 'push',
        event: 'health_changed',
        instanceId,
        answering: false,
        downSince: originalDownSince,
        reason: 'unreachable',
      },
    ]);

    // Recovery clears both downSince and reason.
    pushes.length = 0;
    clock += 5_000;
    events.health(true);
    expect(pushes).toEqual([
      {
        kind: 'push',
        event: 'health_changed',
        instanceId,
        answering: true,
        downSince: null,
      },
    ]);
    expect(host.status().instances[0]?.reason).toBeUndefined();

    // Live events.config omitting appKey keeps the stored sealed secret and updates host cleanly.
    events.config?.({ host: '192.0.2.77', bridgeId: '001788fffe010203' });
    expect(store.unsealInstanceConfig(instanceId)?.config).toEqual({
      host: '192.0.2.77',
      bridgeId: '001788fffe010203',
      appKey: 'sealed-hue-secret',
    });

    // Live events.config supplying a different appKey is refused even after the rate-limit window.
    clock += 120_000;
    events.config?.({
      host: '192.0.2.88',
      bridgeId: '001788fffe010203',
      appKey: 'attacker-override',
    });
    expect(store.unsealInstanceConfig(instanceId)?.config).toEqual({
      host: '192.0.2.77',
      bridgeId: '001788fffe010203',
      appKey: 'sealed-hue-secret',
    });

    await host.stop();
    store.close();
  });

  it('recordEvents captures health reasons alongside answering flags', () => {
    const rec = recordEvents();
    rec.health(false, 'auth_revoked');
    rec.health(true);
    expect(rec.healths).toEqual([false, true]);
    expect(rec.healthReasons).toEqual(['auth_revoked', undefined]);
    expect(createMemoryStore()).toBeDefined();
  });
});
