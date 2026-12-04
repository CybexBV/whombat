import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { type AnyIntegration, defineIntegration, type InstanceEvents } from '../integrations/integration.js';
import { createMemoryStore, recordEvents } from '../integrations/testing.js';
import { HouseStore } from '../store/store.js';
import { parseLiveConfigUpdate, sanitizeDevices } from './helpers.js';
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

describe('live events.config checks', () => {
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

  it('checks a config update against the schema and keeps it whole', () => {
    const current = {
      host: '192.0.2.10',
      bridgeId: '001788fffe123456',
      appKey: 'hue-app-key',
      nested: { port: 443, token: 'nested-token' },
    };
    expect(parseLiveConfigUpdate(dummyDef, { ...current, host: '192.0.2.44' })).toEqual({
      ok: true,
      config: { ...current, host: '192.0.2.44' },
    });
    // Fields named like keys, tokens or ids are the integration's to change: nothing is guessed from a key's name.
    const moved = { ...current, appKey: 'renewed-key', nested: { port: 8443, token: 'renewed-token' } };
    expect(parseLiveConfigUpdate(dummyDef, moved)).toEqual({ ok: true, config: moved });
    // A config that doesn't fit the schema is refused.
    expect(parseLiveConfigUpdate(dummyDef, { host: '192.0.2.44', bridgeId: '001788fffe123456' })).toEqual({
      ok: false,
    });
  });

  it('takes a controller config whose node counter moved and gained a peer', () => {
    const matterLike: AnyIntegration = defineIntegration({
      ...dummyDef,
      configSchema: z.object({
        controllerId: z.string(),
        fabricId: z.string(),
        fabricStorage: z.record(z.string(), z.record(z.string(), z.string())),
      }),
    });
    const next = {
      controllerId: 'c',
      fabricId: 'f1',
      fabricStorage: {
        'root.controller': { nextNodeId: '"3"' },
        'nodes.peer2.endpoints.0.commissioning': { a: 'b' },
      },
    };
    expect(parseLiveConfigUpdate(matterLike, next)).toEqual({ ok: true, config: next });
  });
});

describe('HouseHost health reasons, whole config updates and repair', () => {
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
    await vi.waitFor(() => expect(host.status().instances[0]?.answering).toBe(true));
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

    // A live config update is stored whole; the instance's own id and uniqueKey never change through it.
    events.config?.({ host: '192.0.2.77', bridgeId: '001788fffe010203', appKey: 'sealed-hue-secret' });
    expect(store.unsealInstanceConfig(instanceId)?.config).toEqual({
      host: '192.0.2.77',
      bridgeId: '001788fffe010203',
      appKey: 'sealed-hue-secret',
    });
    clock += 120_000;
    events.config?.({ host: '192.0.2.88', bridgeId: '001788fffe0a0b0c', appKey: 'renewed-key' });
    expect(store.unsealInstanceConfig(instanceId)?.config).toEqual({
      host: '192.0.2.88',
      bridgeId: '001788fffe0a0b0c',
      appKey: 'renewed-key',
    });
    expect(store.getInstance(instanceId)).toMatchObject({
      id: instanceId,
      uniqueKey: 'hue:001788fffe010203',
    });

    // One that doesn't fit the schema is dropped and the stored config stays.
    clock += 120_000;
    events.config?.({ host: '192.0.2.99' });
    expect(store.unsealInstanceConfig(instanceId)?.config).toMatchObject({ host: '192.0.2.88' });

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

  it('turns a duplicate-uniqueKey setup into an owner-confirmed repair that re-seals, restarts, and keeps devices', async () => {
    const dir = makeTempDir();
    const store = new HouseStore({ stateDir: dir, sealingKey: KEY });

    const startedConfigs: { host: string; key: string }[] = [];
    let stopCount = 0;
    let removeCount = 0;
    let nextSetupConfig = { host: '192.0.2.10', gatewayMac: 'aa:bb:cc:dd:ee:ff', key: 'key-v1' };

    const mbDef: AnyIntegration = defineIntegration({
      id: 'motionblinds',
      configVersion: 1,
      configSchema: z.object({
        host: z.string().min(1),
        gatewayMac: z.string().min(1),
        key: z.string().min(1),
      }),
      network: { homePorts: [32100] },
      sharing: 'shared',
      textKeys: [],
      async beginSetup(ctx) {
        // The pairing keeps a key in the instance's store; the first setup also keeps one the repair never writes.
        await ctx.store?.set('pairing', nextSetupConfig.key);
        if (nextSetupConfig.key === 'key-v1') await ctx.store?.set('history', 'first-pairing');
        return {
          kind: 'done',
          title: 'Motion Blinds Gateway',
          uniqueKey: 'motionblinds:aa:bb:cc:dd:ee:ff',
          config: { ...nextSetupConfig },
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'not_reached', detail: null, step: null, state: null };
      },
      async start(_ctx, rawCfg, events) {
        const cfg = rawCfg as { host: string; key: string };
        startedConfigs.push({ host: cfg.host, key: cfg.key });
        events.devices([
          {
            key: 'blind-1',
            name: 'Living Room Blind',
            manufacturer: 'Motion Blinds',
            model: 'CM-03',
            suggestedRoom: 'Living Room',
            capabilities: [{ key: 'cover', kind: 'cover', name: 'Blind', readOnly: false, meta: {} }],
          },
        ]);
        events.health(true);
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => {
            stopCount += 1;
          },
        };
      },
      async remove() {
        removeCount += 1;
      },
    });

    const host = new HouseHost({
      store,
      integrations: [mbDef],
      backupDir: null,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    await host.start();

    // Initial setup creates the instance.
    const first = await host.beginSetup({ integration: 'motionblinds', found: null, host: '192.0.2.10' });
    expect(first.kind).toBe('done');
    const instanceId = first.kind === 'done' ? first.instanceId : '';
    // The setup answers without waiting for the instance to start.
    await vi.waitFor(() => expect(host.devices(instanceId).instances[0]?.devices).toHaveLength(1));

    // Second setup with same uniqueKey but new address + re-paired key asks for repair confirmation.
    nextSetupConfig = { host: '192.0.2.99', gatewayMac: 'aa:bb:cc:dd:ee:ff', key: 'key-v2-repaired' };
    const declineStep = await host.beginSetup({
      integration: 'motionblinds',
      found: null,
      host: '192.0.2.99',
    });
    expect(declineStep).toMatchObject({
      kind: 'step',
      step: {
        kind: 'confirm',
        stepKey: 'house.repair_confirm',
        title: 'Motion Blinds Gateway',
        instanceId,
      },
    });

    // Declining leaves the existing instance and its config completely untouched.
    const declined = await host.continueSetup({
      setupId: declineStep.setupId,
      answer: { kind: 'confirm', confirmed: false },
    });
    expect(declined).toMatchObject({ kind: 'error', errorCode: 'already_set_up', step: null });
    expect(store.unsealInstanceConfig(instanceId)?.config).toEqual({
      host: '192.0.2.10',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'key-v1',
    });
    expect(stopCount).toBe(0);

    // Confirming repair re-seals the new settings onto the SAME instanceId, restarts it (without remove()),
    // and keeps its existing devices intact.
    const confirmStep = await host.beginSetup({
      integration: 'motionblinds',
      found: null,
      host: '192.0.2.99',
    });
    expect(confirmStep.kind).toBe('step');
    const repaired = await host.continueSetup({
      setupId: confirmStep.setupId,
      answer: { kind: 'confirm', confirmed: true },
    });
    expect(repaired).toMatchObject({
      kind: 'done',
      instanceId,
      title: 'Motion Blinds Gateway',
    });
    expect(host.status().instances).toHaveLength(1);
    expect(store.unsealInstanceConfig(instanceId)?.config).toEqual({
      host: '192.0.2.99',
      gatewayMac: 'aa:bb:cc:dd:ee:ff',
      key: 'key-v2-repaired',
    });
    const kept = store.instanceStore(instanceId);
    expect(await kept.get('pairing')).toBe('key-v2-repaired');
    expect(await kept.get('history')).toBe('first-pairing');
    await vi.waitFor(() => expect(startedConfigs).toHaveLength(2));
    expect(startedConfigs).toEqual([
      { host: '192.0.2.10', key: 'key-v1' },
      { host: '192.0.2.99', key: 'key-v2-repaired' },
    ]);
    expect(stopCount).toBe(1);
    expect(removeCount).toBe(0);
    expect(host.devices(instanceId).instances[0]?.devices.map((d) => d.key)).toEqual(['blind-1']);

    await host.stop();
    store.close();
  });
});

describe('a device list from an integration', () => {
  it('keeps what proves which channel a control is, for moving it off Home Assistant', () => {
    const cap = (key: string, extra: Record<string, unknown>) => ({
      key,
      kind: 'switch',
      name: key,
      readOnly: false,
      meta: { deviceClass: null, unit: null, min: null, max: null, step: null },
      ...extra,
    });
    const { devices, dropped } = sanitizeDevices([
      {
        key: 'shellypro2-a8032ab12345',
        name: 'Shelly Pro 2',
        manufacturer: null,
        model: null,
        suggestedRoom: null,
        identifiers: { macs: ['a8:03:2a:b1:23:45'] },
        capabilities: [
          cap('switch:0', { channel: 0, haUniqueIds: ['a8032ab12345-switch:0'] }),
          cap('switch:1', { channel: -1 }),
        ],
      },
    ]);
    expect(dropped).toBe(1);
    expect(devices[0]?.identifiers).toEqual({ macs: ['a8:03:2a:b1:23:45'] });
    expect(devices[0]?.capabilities).toEqual([
      expect.objectContaining({ key: 'switch:0', channel: 0, haUniqueIds: ['a8032ab12345-switch:0'] }),
    ]);
  });
});
