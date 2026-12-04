// One integration's mistakes stay with its own instance; actions keep to their deadline; slow calls end on time.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HouseIntegrationId } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  type AnyIntegration,
  defineIntegration,
  type InstanceEvents,
  type IntegrationContext,
  type IntegrationInstance,
  type NativeActionRequest,
} from '../integrations/integration.js';
import { HouseStore } from '../store/store.js';
import { HouseHost, type HousePushPayload } from './host.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

type Logged = { level: string; msg: string; fields?: Record<string, unknown> };

function lamp(name = 'Hall lamp') {
  return {
    key: 'lamp',
    name,
    manufacturer: null,
    model: null,
    suggestedRoom: null,
    capabilities: [{ key: 'on', kind: 'light' as const, name: 'Light', readOnly: false, meta: {} }],
  };
}

function instance(overrides: Partial<IntegrationInstance> = {}): IntegrationInstance {
  return {
    devices: () => [lamp()],
    stateOf: () => null,
    act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
    stop: async () => undefined,
    ...overrides,
  };
}

function integration(
  id: HouseIntegrationId,
  start: (
    ctx: IntegrationContext,
    config: { host: string },
    events: InstanceEvents,
  ) => Promise<IntegrationInstance>,
  extra: Partial<Parameters<typeof defineIntegration<{ host: string }>>[0]> = {},
): AnyIntegration {
  return defineIntegration<{ host: string }>({
    id,
    configVersion: 1,
    sharing: 'shared',
    network: { homePorts: [80] },
    configSchema: z.object({ host: z.string() }),
    textKeys: [],
    async beginSetup() {
      return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
    },
    async continueSetup() {
      return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
    },
    start,
    ...extra,
  });
}

function makeHost(
  integrations: AnyIntegration[],
  instances: { id: string; integration: HouseIntegrationId; config?: unknown }[],
  options: Partial<ConstructorParameters<typeof HouseHost>[0]> = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'house-faults-'));
  const store = new HouseStore({ stateDir: dir, sealingKey: randomBytes(32) });
  for (const inst of instances) {
    store.createInstance({
      id: inst.id,
      integration: inst.integration,
      configVersion: 1,
      config: inst.config ?? { host: '192.0.2.10' },
      title: inst.id,
      uniqueKey: `${inst.integration}:${inst.id}`,
    });
  }
  const logged: Logged[] = [];
  const host = new HouseHost({
    store,
    integrations,
    backupDir: null,
    localAddress: null,
    retryTiming: { firstMs: 10, maxMs: 40 },
    log: {
      info: (msg, fields) => logged.push({ level: 'info', msg, ...(fields ? { fields } : {}) }),
      warn: (msg, fields) => logged.push({ level: 'warn', msg, ...(fields ? { fields } : {}) }),
      error: (msg, fields) => logged.push({ level: 'error', msg, ...(fields ? { fields } : {}) }),
    },
    ...options,
  });
  const pushes: HousePushPayload[] = [];
  host.onPush((p) => pushes.push(p));
  cleanups.push(async () => {
    await host.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { host, store, logged, pushes };
}

describe('an integration that misbehaves', () => {
  it('restarts only its own instance when one of its timers throws or rejects', async () => {
    let hueStarts = 0;
    let shellyStarts = 0;
    const hue = integration('hue', async (ctx, _config, events) => {
      hueStarts += 1;
      events.health(true);
      if (hueStarts === 1) {
        ctx.setTimeout(() => {
          throw new Error('integration bug in a timer');
        }, 5);
      } else if (hueStarts === 2) {
        ctx.setInterval(async () => {
          throw new Error('integration bug in an async timer');
        }, 5);
      }
      return instance();
    });
    const shelly = integration('shelly', async (_ctx, _config, events) => {
      shellyStarts += 1;
      events.health(true);
      return instance();
    });
    const { host, logged, pushes } = makeHost(
      [hue, shelly],
      [
        { id: 'hin_hue', integration: 'hue' },
        { id: 'hin_shelly', integration: 'shelly' },
      ],
    );
    await host.start();

    await vi.waitFor(() => expect(hueStarts).toBe(3), { timeout: 3_000 });
    await vi.waitFor(() =>
      expect(host.status().instances.find((i) => i.id === 'hin_hue')?.answering).toBe(true),
    );
    expect(shellyStarts).toBe(1);
    expect(host.status().instances.find((i) => i.id === 'hin_shelly')?.answering).toBe(true);
    expect(logged.filter((l) => l.msg.includes('restarting its instance'))).toHaveLength(2);
    // Only the failing instance was reported down.
    const downs = pushes.filter((p) => p.event === 'health_changed' && !p.answering);
    expect(downs.length).toBeGreaterThan(0);
    expect(downs.every((p) => p.instanceId === 'hin_hue')).toBe(true);
  });

  it('keeps the good devices and readings of a list with bad ones, and never throws back', async () => {
    let events!: InstanceEvents;
    let stateOfThrows = false;
    const hue = integration('hue', async (_ctx, _config, ev) => {
      events = ev;
      ev.health(true);
      return instance({
        devices: () => [],
        stateOf: () => {
          if (stateOfThrows) throw new Error('integration bug in stateOf');
          return null;
        },
      });
    });
    const { host, logged } = makeHost([hue], [{ id: 'hin_hue', integration: 'hue' }]);
    await host.start();
    await vi.waitFor(() => expect(events).toBeDefined());

    const tooLong = 'A hub name far longer than anything the contract takes '.repeat(6);
    expect(() =>
      events.devices([
        {
          ...lamp(tooLong),
          capabilities: [
            { key: 'on', kind: 'light', name: 'Light', readOnly: false, meta: {} },
            // biome-ignore lint/suspicious/noExplicitAny: an integration sending a kind that doesn't exist
            { key: 'odd', kind: 'teleporter' as any, name: 'Odd', readOnly: false, meta: {} },
          ],
        },
        { ...lamp('No key'), key: '' },
        // biome-ignore lint/suspicious/noExplicitAny: what a buggy integration might send
        null as any,
        { ...lamp('The same key again'), capabilities: [] },
      ]),
    ).not.toThrow();
    const devices = host.devices('hin_hue').instances[0]?.devices ?? [];
    expect(devices).toHaveLength(1);
    expect(devices[0]?.name.length).toBe(120);
    expect(devices[0]?.capabilities.map((c) => c.key)).toEqual(['on']);
    expect(logged.find((l) => l.msg.includes('left them out'))?.fields?.dropped).toBe(4);

    // A reading that doesn't fit is left out; a good one is kept.
    // biome-ignore lint/suspicious/noExplicitAny: a reading of the wrong shape
    expect(() => events.state('lamp', 'on', { available: 'yes' } as any)).not.toThrow();
    events.state('lamp', 'on', { available: true, stale: false, lastChanged: null, on: true });
    expect(host.devices('hin_hue').instances[0]?.devices[0]?.states.on?.on).toBe(true);

    // A `stateOf` that throws falls back to the cached reading for that capability.
    stateOfThrows = true;
    expect(host.devices('hin_hue').instances[0]?.devices[0]?.states.on?.on).toBe(true);
    expect(logged.some((l) => l.msg.includes('could not tell a reading'))).toBe(true);
  });

  it('counts a start that never finishes as failed and stops it if it finishes late', async () => {
    let starts = 0;
    let lateStopped = false;
    let finishFirstStart!: () => void;
    const firstStartMayFinish = new Promise<void>((resolve) => {
      finishFirstStart = resolve;
    });
    const hue = integration('hue', async (_ctx, _config, events) => {
      starts += 1;
      if (starts === 1) {
        // The first start finishes only after the host gave up on it.
        await firstStartMayFinish;
        return instance({
          stop: async () => {
            lateStopped = true;
          },
        });
      }
      events.health(true);
      return instance();
    });
    const { host, logged } = makeHost([hue], [{ id: 'hin_hue', integration: 'hue' }], { startTimeoutMs: 30 });
    await host.start();
    await vi.waitFor(() => expect(host.status().instances[0]?.answering).toBe(true));
    expect(starts).toBe(2);
    expect(logged.some((l) => l.msg.includes('could not start'))).toBe(true);
    finishFirstStart();
    await vi.waitFor(() => expect(lateStopped).toBe(true));
    expect(host.status().instances[0]?.answering).toBe(true);
  });

  it('logs a stored config that no longer fits and keeps trying without an unhandled rejection', async () => {
    let starts = 0;
    const hue = integration('hue', async () => {
      starts += 1;
      return instance();
    });
    const { host, logged } = makeHost([hue], [{ id: 'hin_hue', integration: 'hue', config: { host: 5 } }]);
    await host.start();
    await vi.waitFor(() =>
      expect(logged.filter((l) => l.msg.includes('could not start')).length).toBeGreaterThanOrEqual(2),
    );
    expect(starts).toBe(0);
    expect(host.status().instances[0]?.answering).toBe(false);
  });
});

describe('actions keep to their deadline', () => {
  it('refuses a late action, says not confirmed when the integration is still busy, and passes the deadline on', async () => {
    const seen: NativeActionRequest[] = [];
    let mode: 'hang' | 'done' | 'garbage' = 'done';
    const hue = integration('hue', async (_ctx, _config, events) => {
      events.health(true);
      return instance({
        act: (req) => {
          seen.push(req);
          if (mode === 'hang') return new Promise(() => {});
          if (mode === 'garbage') return Promise.resolve({ outcome: 'maybe' } as never);
          return Promise.resolve({ outcome: 'done', errorCode: null, detail: null });
        },
      });
    });
    const { host } = makeHost([hue], [{ id: 'hin_hue', integration: 'hue' }], { actLateMs: 20 });
    await host.start();
    await vi.waitFor(() => expect(host.status().instances[0]?.answering).toBe(true));
    const base = {
      instanceId: 'hin_hue',
      deviceKey: 'lamp',
      capabilityKey: 'on',
      kind: 'light' as const,
      action: { kind: 'turn_on' as const },
    };

    expect(await host.act({ ...base, notAfter: Date.now() - 1 })).toEqual({
      outcome: 'failed',
      errorCode: 'not_reached',
      detail: null,
    });
    expect(seen).toHaveLength(0);

    const notAfter = Date.now() + 20_000;
    expect(await host.act({ ...base, notAfter })).toMatchObject({ outcome: 'done' });
    expect(seen[0]?.notAfter).toBe(notAfter);
    expect(seen[0]?.signal.aborted).toBe(true);

    mode = 'hang';
    const hanging = await host.act({ ...base, notAfter: Date.now() + 40 });
    expect(hanging).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
    expect(seen[1]?.signal.aborted).toBe(true);

    // An answer that doesn't fit may still follow a command that went out.
    mode = 'garbage';
    expect(await host.act({ ...base, notAfter: Date.now() + 20_000 })).toMatchObject({
      outcome: 'not_confirmed',
      errorCode: 'not_confirmed',
    });
  });

  it('says not confirmed when a gate’s request that follows the signal is cut off at the deadline', async () => {
    // The gate takes the command and never answers: it may well have opened.
    const received: string[] = [];
    const gate = createServer((req) => {
      received.push(req.url ?? '');
    });
    await new Promise<void>((resolve) => gate.listen(0, '127.0.0.1', () => resolve()));
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          gate.closeAllConnections();
          gate.close(() => resolve());
        }),
    );
    const { port } = gate.address() as AddressInfo;
    const doorbird = integration('doorbird', async (ctx, _config, events) => {
      events.health(true);
      return instance({
        act: async (req) => {
          await ctx.fetch(`http://127.0.0.1:${port}/open-door`, { signal: req.signal, timeoutMs: 0 });
          return { outcome: 'done', errorCode: null, detail: null };
        },
      });
    });
    const { host, logged } = makeHost([doorbird], [{ id: 'hin_gate', integration: 'doorbird' }]);
    await host.start();
    await vi.waitFor(() => expect(host.status().instances[0]?.answering).toBe(true));

    const result = await host.act({
      instanceId: 'hin_gate',
      deviceKey: 'lamp',
      capabilityKey: 'on',
      kind: 'switch',
      action: { kind: 'turn_on' },
      notAfter: Date.now() + 300,
    });
    expect(result).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
    await vi.waitFor(() => expect(received).toEqual(['/open-door']));
    expect(logged.some((l) => l.msg === 'integration act threw')).toBe(true);
  });

  it('gives up on a still picture or a search that takes too long, and leaves out what doesn’t fit', async () => {
    let stillMode: 'hang' | 'throw' | 'huge' | 'ok' = 'hang';
    const hue = integration(
      'hue',
      async (_ctx, _config, events) => {
        events.health(true);
        return instance({
          still: async () => {
            if (stillMode === 'hang') return new Promise(() => {});
            if (stillMode === 'throw') throw new Error('camera bug');
            if (stillMode === 'huge')
              return { contentType: 'image/jpeg', bytes: new Uint8Array(9 * 1024 * 1024) };
            return { contentType: 'image/jpeg', bytes: new Uint8Array([0xff, 0xd8]) };
          },
        });
      },
      {
        // A search that ignores its signal.
        discover: () => new Promise(() => {}),
      },
    );
    const shelly = integration('shelly', async () => instance(), {
      discover: async () => [
        // biome-ignore lint/suspicious/noExplicitAny: something found that doesn't fit the contract
        { integration: 'shelly', key: '', name: 'Broken' } as any,
        {
          integration: 'shelly',
          key: 'shelly-0a0b0c',
          name: 'Porch relay',
          model: null,
          host: '192.0.2.31',
          port: 80,
          alreadySetUp: false,
        },
      ],
    });
    const { host } = makeHost([hue, shelly], [{ id: 'hin_hue', integration: 'hue' }], { stillTimeoutMs: 30 });
    await host.start();
    await vi.waitFor(() => expect(host.status().instances[0]?.answering).toBe(true));
    const ask = { instanceId: 'hin_hue', deviceKey: 'lamp', capabilityKey: 'cam' };

    expect(await host.still(ask)).toEqual({ still: null });
    stillMode = 'throw';
    expect(await host.still(ask)).toEqual({ still: null });
    stillMode = 'huge';
    expect(await host.still(ask)).toEqual({ still: null });
    stillMode = 'ok';
    expect(await host.still(ask)).toEqual({
      still: { contentType: 'image/jpeg', bytesBase64: Buffer.from([0xff, 0xd8]).toString('base64') },
    });

    const started = Date.now();
    const { found } = await host.discover({ timeoutMs: 50 });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(found.map((f) => f.key)).toEqual(['shelly-0a0b0c']);
  });
});
