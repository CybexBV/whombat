// The socket answers requests side by side, never waits for hubs, drops peers it refuses or that stop reading, and
// reads long lines without copying them again for every chunk.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HouseIntegrationId } from '@whombat/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { HouseHost, type HouseLogger } from '../host/host.js';
import {
  type AnyIntegration,
  defineIntegration,
  type InstanceEvents,
  type IntegrationInstance,
} from '../integrations/integration.js';
import { HouseStore } from '../store/store.js';
import { HouseSocketServer } from './server.js';

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const TOKEN = `whh_${'s'.repeat(40)}`;

function integration(
  id: HouseIntegrationId,
  start: (events: InstanceEvents) => Promise<IntegrationInstance>,
) {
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
    start: (_ctx, _config, events) => start(events),
  });
}

async function serve(
  integrations: AnyIntegration[],
  instances: { id: string; integration: HouseIntegrationId }[],
  options: { paused?: boolean; maxUnreadBytes?: number; log?: HouseLogger } = {},
) {
  const dir = mkdtempSync(join(tmpdir(), 'house-socket-'));
  const store = new HouseStore({ stateDir: join(dir, 'state'), sealingKey: randomBytes(32) });
  for (const inst of instances) {
    store.createInstance({
      id: inst.id,
      integration: inst.integration,
      configVersion: 1,
      config: { host: '192.0.2.10' },
      title: inst.id,
      uniqueKey: `${inst.integration}:${inst.id}`,
    });
  }
  if (options.paused) store.setPaused(true, 'restore');
  const quiet = { info() {}, warn() {}, error() {} };
  const host = new HouseHost({ store, integrations, backupDir: null, localAddress: null, log: quiet });
  const server = new HouseSocketServer({
    host,
    log: options.log ?? quiet,
    ...(options.maxUnreadBytes !== undefined ? { maxUnreadBytes: options.maxUnreadBytes } : {}),
  });
  const socketPath = join(dir, 'api.sock');
  await server.listen(socketPath);
  host.setReady(true);
  await host.start();
  cleanups.push(async () => {
    await server.close();
    await host.stop();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { host, socketPath };
}

interface Answer {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: { code: string };
}

async function connect(socketPath: string) {
  const socket: Socket = createConnection(socketPath);
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  const answers: Answer[] = [];
  const waiters = new Map<string, (a: Answer) => void>();
  let buf = '';
  socket.on('data', (chunk) => {
    buf += chunk.toString('utf8');
    for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
      const msg = JSON.parse(buf.slice(0, nl)) as Answer & { kind: string };
      buf = buf.slice(nl + 1);
      if (msg.kind !== 'res') continue;
      answers.push(msg);
      waiters.get(msg.id)?.(msg);
    }
  });
  const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()));
  cleanups.push(() => {
    socket.destroy();
  });
  const answered = (id: string) => new Promise<Answer>((resolve) => waiters.set(id, resolve));
  return {
    socket,
    answers,
    closed,
    answered,
    send(id: string, method: string, params: unknown, extra: Record<string, unknown> = {}): Promise<Answer> {
      const answer = answered(id);
      socket.write(`${JSON.stringify({ kind: 'req', v: 1, id, method, params, ...extra })}\n`);
      return answer;
    },
  };
}

function working(): IntegrationInstance {
  return {
    devices: () => [],
    stateOf: () => null,
    act: () => new Promise(() => {}),
    stop: async () => undefined,
  };
}

describe('HouseSocketServer', () => {
  it('answers hello and quarantine without waiting for hubs, and a slow action holds up nothing else', async () => {
    let actStarted = false;
    // Hue's start never finishes; Shelly runs but its action never answers.
    const hue = integration('hue', () => new Promise(() => {}));
    const shelly = integration('shelly', async (events) => {
      events.health(true);
      return {
        ...working(),
        act: () => {
          actStarted = true;
          return new Promise(() => {});
        },
      };
    });
    const { host, socketPath } = await serve(
      [hue, shelly],
      [
        { id: 'hin_hue', integration: 'hue' },
        { id: 'hin_shelly', integration: 'shelly' },
      ],
      { paused: true },
    );
    const client = await connect(socketPath);

    // Leaving the pause starts both instances; the answer doesn't wait for Hue's start.
    expect(await client.send('h', 'hello', { token: TOKEN, quarantined: false })).toMatchObject({
      ok: true,
      result: { paused: false },
    });
    await vi.waitFor(() =>
      expect(host.status().instances.find((i) => i.id === 'hin_shelly')?.answering).toBe(true),
    );

    const act = client.send('a', 'act', {
      instanceId: 'hin_shelly',
      deviceKey: 'relay',
      capabilityKey: 'on',
      kind: 'switch',
      action: { kind: 'turn_on' },
      notAfter: Date.now() + 20_000,
    });
    await vi.waitFor(() => expect(actStarted).toBe(true));
    expect(await client.send('s', 'status', {})).toMatchObject({ ok: true });
    expect(await client.send('q', 'quarantine', { paused: true })).toMatchObject({
      ok: true,
      result: { paused: true },
    });
    // Pausing stopped Shelly: the action that was still running ends as not confirmed, never later.
    expect(await act).toMatchObject({ ok: true, result: { outcome: 'not_confirmed' } });
    expect(client.answers.map((a) => a.id)).toEqual(['h', 's', 'q', 'a']);
  }, 30_000);

  it('closes a peer that sends anything before hello', async () => {
    const { socketPath } = await serve([], []);
    const client = await connect(socketPath);
    expect(await client.send('x', 'status', {})).toMatchObject({
      ok: false,
      error: { code: 'unauthorized' },
    });
    await client.closed;
  });

  it('wires setup files through to the host', async () => {
    const { socketPath } = await serve([], []);
    const client = await connect(socketPath);
    await client.send('h', 'hello', { token: TOKEN, quarantined: false });
    expect(
      await client.send('f', 'setup.file', {
        setupId: 'hst_missing',
        size: 3,
        offset: 0,
        bytesBase64: 'AAAA',
      }),
    ).toMatchObject({ ok: false, error: { code: 'setup_not_found' } });
    expect(
      await client.send('d', 'setup.fileDone', {
        setupId: 'hst_missing',
        name: 'a.knxproj',
        sha256: '0'.repeat(64),
      }),
    ).toMatchObject({ ok: false, error: { code: 'setup_not_found' } });
  });

  it('ends the setups a peer began when that peer goes', async () => {
    const signals: AbortSignal[] = [];
    const knx = defineIntegration<{ host: string }>({
      id: 'knx',
      configVersion: 1,
      sharing: 'shared',
      network: { homePorts: [3671] },
      configSchema: z.object({ host: z.string() }),
      textKeys: [],
      async beginSetup(ctx) {
        signals.push(ctx.signal);
        return {
          kind: 'step',
          step: { kind: 'pairing_window', stepKey: 'knx.press', seconds: 30 },
          state: null,
        };
      },
      async continueSetup() {
        return { kind: 'error', errorCode: 'failed', detail: null, step: null, state: null };
      },
      start: async () => working(),
    });
    const { socketPath } = await serve([knx], []);
    const server = await connect(socketPath);
    await server.send('h', 'hello', { token: TOKEN, quarantined: false });
    const begun = await server.send('b', 'setup.begin', {
      integration: 'knx',
      found: null,
      host: '192.0.2.40',
    });
    expect(begun).toMatchObject({ ok: true, result: { kind: 'step' } });
    const setupId = (begun.result as { setupId: string }).setupId;

    // The server restarts: the setup it began closes its window, and the new server can't pick it up.
    server.socket.destroy();
    await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
    const restarted = await connect(socketPath);
    await restarted.send('h', 'hello', { token: TOKEN, quarantined: false });
    expect(
      await restarted.send('c', 'setup.continue', { setupId, answer: { kind: 'pairing_open' } }),
    ).toMatchObject({ ok: false, error: { code: 'setup_not_found' } });
  });

  it('reads a long line once, not once per chunk, and refuses one past the limit', async () => {
    const { socketPath } = await serve([], []);
    const client = await connect(socketPath);
    await client.send('h', 'hello', { token: TOKEN, quarantined: false });

    const concat = vi.spyOn(Buffer, 'concat');
    try {
      // Unknown fields are dropped by the request schema, so a padded status is still a status.
      const answered = client.answered('long');
      const line = `${JSON.stringify({ kind: 'req', v: 1, id: 'long', method: 'status', params: {}, pad: 'p'.repeat(4 * 1024 * 1024) })}\n`;
      for (let at = 0; at < line.length; at += 64 * 1024) client.socket.write(line.slice(at, at + 64 * 1024));
      expect(await answered).toMatchObject({ ok: true });
      expect(concat.mock.calls.length).toBeLessThanOrEqual(2);
    } finally {
      concat.mockRestore();
    }

    const tooLong = 'p'.repeat(17 * 1024 * 1024);
    for (let at = 0; at < tooLong.length; at += 1024 * 1024)
      client.socket.write(tooLong.slice(at, at + 1024 * 1024));
    await client.closed;
    expect(client.answers.at(-1)).toMatchObject({ ok: false, error: { code: 'bad_request' } });
  }, 30_000);

  it('drops a peer that stops reading', async () => {
    let events!: InstanceEvents;
    const hue = integration('hue', async (ev) => {
      events = ev;
      ev.health(true);
      return working();
    });
    const warnings: string[] = [];
    const { socketPath } = await serve([hue], [{ id: 'hin_hue', integration: 'hue' }], {
      maxUnreadBytes: 256 * 1024,
      log: { info() {}, warn: (msg) => warnings.push(msg), error() {} },
    });
    const client = await connect(socketPath);
    await client.send('h', 'hello', { token: TOKEN, quarantined: false });
    await vi.waitFor(() => expect(events).toBeDefined());
    client.socket.pause();

    const devices = Array.from({ length: 200 }, (_, i) => ({
      key: `lamp-${i}`,
      name: `Lamp ${i} ${'in the long hallway '.repeat(5)}`,
      manufacturer: null,
      model: null,
      suggestedRoom: null,
      capabilities: [{ key: 'on', kind: 'light' as const, name: 'Light', readOnly: false, meta: {} }],
    }));
    for (let i = 0; i < 100 && warnings.length === 0; i += 1) events.devices(devices);
    await vi.waitFor(() => expect(warnings.some((w) => w.includes('stopped reading'))).toBe(true));
  }, 30_000);
});
