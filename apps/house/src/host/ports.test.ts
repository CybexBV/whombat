import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HouseServiceResponse } from '@whombat/core';
import { afterEach, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { defineIntegration } from '../integrations/integration.js';
import { fakeContext } from '../integrations/testing.js';
import { HouseSocketServer } from '../socket/server.js';
import { HouseStore } from '../store/store.js';
import { HouseHost } from './host.js';

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    await fn();
  }
});

async function connectSocket(socketPath: string): Promise<{
  call(method: string, params?: unknown): Promise<HouseServiceResponse>;
  close(): void;
}> {
  const socket: Socket = createConnection(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  const pending = new Map<string, (res: HouseServiceResponse) => void>();
  let buf = '';
  let seq = 0;
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    let nl = buf.indexOf('\n');
    while (nl !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line) {
        const msg = JSON.parse(line) as HouseServiceResponse | { kind: 'push' };
        if (msg.kind === 'res') {
          const resolve = pending.get(msg.id);
          if (resolve) {
            pending.delete(msg.id);
            resolve(msg);
          }
        }
      }
      nl = buf.indexOf('\n');
    }
  });
  return {
    call(method, params = {}) {
      const id = `r_${++seq}`;
      return new Promise((resolve) => {
        pending.set(id, resolve);
        socket.write(`${JSON.stringify({ kind: 'req', id, v: 1, method, params })}\n`);
      });
    },
    close() {
      socket.destroy();
    },
  };
}

describe('per-integration listenerPorts and localAddress', () => {
  it('persists listenerPorts per integration across setup, sibling instances, restarts, and removal without reuse, and passes localAddress as string | null', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'house-host-ports-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const key = randomBytes(32);

    const setupContexts: {
      integration: string;
      phase: 'begin' | 'continue';
      listenerPorts: readonly number[] | undefined;
      localAddress: string | null | undefined;
    }[] = [];
    const startedContexts: {
      integration: string;
      host: string;
      listenerPorts: readonly number[] | undefined;
      localAddress: string | null | undefined;
    }[] = [];
    const stoppedCount = { n: 0 };
    const removedCalls: {
      config: { host: string };
      listenerPorts: readonly number[] | undefined;
      localAddress: string | null | undefined;
    }[] = [];

    const doorbirdDef = defineIntegration({
      id: 'doorbird',
      configVersion: 1,
      sharing: 'shared',
      network: { homePorts: [80], listenerPorts: 2 },
      configSchema: z.object({ host: z.string() }),
      textKeys: ['doorbird.host'],
      async beginSetup(ctx, from) {
        expect(typeof ctx.localAddress).not.toBe('function');
        setupContexts.push({
          integration: 'doorbird',
          phase: 'begin',
          listenerPorts: ctx.listenerPorts,
          localAddress: ctx.localAddress,
        });
        return {
          kind: 'step',
          state: { host: from.host ?? '192.0.2.50' },
          step: { kind: 'press_button', stepKey: 'doorbird.host', seconds: 10 },
        };
      },
      async continueSetup(ctx, state) {
        setupContexts.push({
          integration: 'doorbird',
          phase: 'continue',
          listenerPorts: ctx.listenerPorts,
          localAddress: ctx.localAddress,
        });
        const host = (state as { host: string }).host;
        return {
          kind: 'done',
          config: { host },
          title: `DoorBird (${host})`,
          uniqueKey: host,
        };
      },
      async start(ctx, config, events) {
        startedContexts.push({
          integration: 'doorbird',
          host: config.host,
          listenerPorts: ctx.listenerPorts,
          localAddress: ctx.localAddress,
        });
        events.health(true);
        return {
          devices: () => [],
          stateOf: () => null,
          act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
          stop: async () => {
            stoppedCount.n += 1;
          },
        };
      },
      async remove(ctx, config) {
        removedCalls.push({
          config,
          listenerPorts: ctx.listenerPorts,
          localAddress: ctx.localAddress,
        });
      },
    });

    const makePushIntegration = (id: 'shelly' | 'sonos') =>
      defineIntegration({
        id,
        configVersion: 1,
        sharing: 'shared',
        network: { homePorts: [80], listenerPorts: 1 },
        configSchema: z.object({ host: z.string() }),
        textKeys: [],
        async beginSetup(ctx, from) {
          setupContexts.push({
            integration: id,
            phase: 'begin',
            listenerPorts: ctx.listenerPorts,
            localAddress: ctx.localAddress,
          });
          const host = from.host ?? '192.0.2.60';
          return { kind: 'done', config: { host }, title: `${id} (${host})`, uniqueKey: host };
        },
        async continueSetup() {
          return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
        },
        async start(ctx, config, events) {
          startedContexts.push({
            integration: id,
            host: config.host,
            listenerPorts: ctx.listenerPorts,
            localAddress: ctx.localAddress,
          });
          events.health(true);
          return {
            devices: () => [],
            stateOf: () => null,
            act: async () => ({ outcome: 'done', errorCode: null, detail: null }),
            stop: async () => undefined,
          };
        },
      });

    const shellyDef = makePushIntegration('shelly');
    const sonosDef = makePushIntegration('sonos');

    const listenPorts = { first: 21000, last: 21049 };
    const sock1 = join(dir, 'house1.sock');
    const store1 = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: key });
    const host1 = new HouseHost({
      store: store1,
      integrations: [doorbirdDef, shellyDef, sonosDef],
      backupDir: null,
      listenPorts,
      localAddress: '192.0.2.5',
      createContext: () => fakeContext(),
    });
    expect(host1.ssdpLocalPort).toBe(21000);
    expect(host1.instanceListenPorts).toEqual({ first: 21001, last: 21049 });
    const server1 = new HouseSocketServer({ host: host1 });
    await server1.listen(sock1);
    host1.setReady(true);
    await host1.start();

    const token = `whh_${'p'.repeat(40)}`;
    const client1 = await connectSocket(sock1);
    await client1.call('hello', { token, quarantined: false, localAddress: '192.0.2.10' });

    // Multi-step setup for two sibling DoorBird instances: setup turns AND both instances get [21001, 21002].
    const b1 = await client1.call('setup.begin', {
      integration: 'doorbird',
      found: null,
      host: '192.0.2.51',
    });
    const r1 = await client1.call('setup.continue', {
      setupId: (b1 as { ok: true; result: { setupId: string } }).result.setupId,
      answer: { kind: 'pressed' },
    });
    const b2 = await client1.call('setup.begin', {
      integration: 'doorbird',
      found: null,
      host: '192.0.2.52',
    });
    const r2 = await client1.call('setup.continue', {
      setupId: (b2 as { ok: true; result: { setupId: string } }).result.setupId,
      answer: { kind: 'pressed' },
    });
    const id1 = (r1 as { ok: true; result: { instanceId: string } }).result.instanceId;
    const id2 = (r2 as { ok: true; result: { instanceId: string } }).result.instanceId;

    // A second integration (Shelly) gets the next free port [21003].
    await client1.call('setup.begin', { integration: 'shelly', found: null, host: '192.0.2.61' });

    expect(setupContexts).toEqual([
      { integration: 'doorbird', phase: 'begin', listenerPorts: [21001, 21002], localAddress: '192.0.2.10' },
      {
        integration: 'doorbird',
        phase: 'continue',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.10',
      },
      { integration: 'doorbird', phase: 'begin', listenerPorts: [21001, 21002], localAddress: '192.0.2.10' },
      {
        integration: 'doorbird',
        phase: 'continue',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.10',
      },
      { integration: 'shelly', phase: 'begin', listenerPorts: [21003], localAddress: '192.0.2.10' },
    ]);
    expect(startedContexts).toEqual([
      {
        integration: 'doorbird',
        host: '192.0.2.51',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.10',
      },
      {
        integration: 'doorbird',
        host: '192.0.2.52',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.10',
      },
      { integration: 'shelly', host: '192.0.2.61', listenerPorts: [21003], localAddress: '192.0.2.10' },
    ]);

    // Moving the network updates localAddress and restarts running instances with the same ports + new IP.
    startedContexts.length = 0;
    const moved = await client1.call('network', { localAddress: '192.0.2.99' });
    expect(moved).toMatchObject({ ok: true, result: { localAddress: '192.0.2.99' } });
    expect(startedContexts).toEqual([
      {
        integration: 'doorbird',
        host: '192.0.2.51',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.99',
      },
      {
        integration: 'doorbird',
        host: '192.0.2.52',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.99',
      },
      { integration: 'shelly', host: '192.0.2.61', listenerPorts: [21003], localAddress: '192.0.2.99' },
    ]);

    // Stopping the host for a restart calls stop() (NOT remove()), keeping ports persisted in SQLite.
    client1.close();
    await server1.close();
    await host1.stop();
    store1.close();
    expect(stoppedCount.n).toBeGreaterThanOrEqual(4);
    expect(removedCalls).toHaveLength(0);

    // Booting a fresh host on the same store reuses the exact same ports per integration.
    startedContexts.length = 0;
    const sock2 = join(dir, 'house2.sock');
    const store2 = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: key });
    const host2 = new HouseHost({
      store: store2,
      integrations: [doorbirdDef, shellyDef, sonosDef],
      backupDir: null,
      listenPorts,
      localAddress: '192.0.2.99',
      createContext: () => fakeContext(),
    });
    const server2 = new HouseSocketServer({ host: host2 });
    await server2.listen(sock2);
    host2.setReady(true);
    await host2.start();
    cleanups.push(async () => {
      await server2.close();
      await host2.stop();
      store2.close();
    });

    expect(startedContexts).toEqual([
      {
        integration: 'doorbird',
        host: '192.0.2.51',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.99',
      },
      {
        integration: 'doorbird',
        host: '192.0.2.52',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.99',
      },
      { integration: 'shelly', host: '192.0.2.61', listenerPorts: [21003], localAddress: '192.0.2.99' },
    ]);

    // Removing ALL DoorBird instances calls def.remove(ctx, config) with [21001, 21002], and NEVER frees those
    // ports for another integration: setting up Sonos next gets [21004], and re-adding DoorBird still gets [21001, 21002].
    const client2 = await connectSocket(sock2);
    await client2.call('hello', { token, quarantined: false });
    expect(await client2.call('instance.remove', { instanceId: id1 })).toMatchObject({
      ok: true,
      result: { removed: true },
    });
    expect(await client2.call('instance.remove', { instanceId: id2 })).toMatchObject({
      ok: true,
      result: { removed: true },
    });
    expect(removedCalls).toEqual([
      { config: { host: '192.0.2.51' }, listenerPorts: [21001, 21002], localAddress: '192.0.2.99' },
      { config: { host: '192.0.2.52' }, listenerPorts: [21001, 21002], localAddress: '192.0.2.99' },
    ]);
    expect(store2.getIntegrationPorts('doorbird')).toEqual([21001, 21002]);

    startedContexts.length = 0;
    await client2.call('setup.begin', { integration: 'sonos', found: null, host: '192.0.2.71' });
    expect(startedContexts).toEqual([
      { integration: 'sonos', host: '192.0.2.71', listenerPorts: [21004], localAddress: '192.0.2.99' },
    ]);

    startedContexts.length = 0;
    const b3 = await client2.call('setup.begin', {
      integration: 'doorbird',
      found: null,
      host: '192.0.2.53',
    });
    await client2.call('setup.continue', {
      setupId: (b3 as { ok: true; result: { setupId: string } }).result.setupId,
      answer: { kind: 'pressed' },
    });
    expect(startedContexts).toEqual([
      {
        integration: 'doorbird',
        host: '192.0.2.53',
        listenerPorts: [21001, 21002],
        localAddress: '192.0.2.99',
      },
    ]);
    client2.close();
  });
});
