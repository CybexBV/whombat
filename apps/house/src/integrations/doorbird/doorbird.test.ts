import { readFileSync } from 'node:fs';
import net from 'node:net';
import { join } from 'node:path';
import { classifyCapability, HOUSE_NAME_KEYS, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from '../index.js';
import type { IntegrationContext } from '../integration.js';
import { actionRequest, type FakeNetwork, fakeContext, recordEvents } from '../testing.js';
import {
  createCallbackHub,
  getSharedCallbackHub,
  parseCallbackPath,
  startCallbackServer,
} from './callback-server.js';
import {
  doorbellFavoriteTitle,
  findOwnFavorite,
  instanceFavoriteTag,
  MonitorStreamParser,
  motionFavoriteTitle,
} from './client.js';
import { parseMdnsService } from './discovery.js';
import { createDoorBirdIntegration, doorbird } from './index.js';
import {
  CAMERA_CAPABILITY_KEY,
  DOORBELL_CAPABILITY_KEY,
  IR_LIGHT_CAPABILITY_KEY,
  MOTION_CAPABILITY_KEY,
  relayCapabilityKey,
} from './model.js';
import {
  CALLBACK_RECHECK_INTERVAL_MS,
  type DoorBirdConfig,
  DoorBirdConfigSchema,
  HEALTH_BACKOFF_INITIAL_MS,
  HEALTH_POLL_INTERVAL_MS,
  MONITOR_BACKOFF_INITIAL_MS,
  MONITOR_BUSY_BACKOFF_MS,
  MONITOR_RING_COALESCE_MS,
  MOTION_CALLBACK_CLEAR_MS,
} from './types.js';

interface RecordedDoorBirdReply {
  match: string | RegExp;
  status?: number;
  statusText?: string;
  body?: unknown;
  bytes?: Uint8Array;
  stream?: ReadableStream<Uint8Array>;
  brokenBody?: Error;
  headers?: Record<string, string>;
  error?: Error;
  once?: boolean;
  onCall?: (call: RecordedCall) => void;
}

interface RecordedCall {
  method: string;
  url: string;
  body: string | null;
  headers: Record<string, string>;
  signal?: AbortSignal | null;
}

interface DoorBirdTestContext extends IntegrationContext {
  advance(ms: number): void;
  abort(): void;
  calls: RecordedCall[];
  replies: RecordedDoorBirdReply[];
}

function makeDoorBirdContext(
  replies: RecordedDoorBirdReply[] = [],
  options: {
    startMs?: number;
    network?: FakeNetwork;
    listenerPorts?: readonly number[];
    localAddress?: string | null;
  } = {},
): DoorBirdTestContext {
  const base = fakeContext([], options.startMs, options.network);
  const calls: RecordedCall[] = [];
  const replyList = [...replies];

  const ctx: DoorBirdTestContext = {
    log: base.log,
    now: base.now,
    setTimeout: base.setTimeout,
    setInterval: base.setInterval,
    signal: base.signal,
    mdns: base.mdns,
    ssdp: base.ssdp,
    listenerPorts: options.listenerPorts,
    localAddress: options.localAddress,
    advance: base.advance,
    abort: base.abort,
    calls,
    replies: replyList,
    async fetch(url, init) {
      const method = (init?.method ?? 'GET').toUpperCase();
      const body = typeof init?.body === 'string' ? init.body : null;
      const headers: Record<string, string> = {};
      if (init?.headers) {
        for (const [k, v] of new Headers(init.headers).entries()) {
          headers[k.toLowerCase()] = v;
        }
      }
      const call: RecordedCall = { method, url, body, headers, signal: init?.signal ?? null };
      calls.push(call);

      const key = `${method} ${url}`;
      const idx = replyList.findIndex((r) =>
        typeof r.match === 'string' ? r.match === key : r.match.test(key),
      );
      if (idx < 0) {
        throw new TypeError(`fetch failed: no recorded reply for ${key}`);
      }
      const reply = replyList[idx] as RecordedDoorBirdReply;
      if (reply.once) replyList.splice(idx, 1);
      reply.onCall?.(call);

      if (reply.error) throw reply.error;

      const status = reply.status ?? 200;
      const resInit = {
        status,
        statusText: reply.statusText,
        headers: reply.headers,
      };
      if (reply.brokenBody) {
        const brokenErr = reply.brokenBody;
        const brokenStream = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(brokenErr);
          },
        });
        return new Response(brokenStream, resInit);
      }
      if (status === 204 || status === 304) {
        return new Response(null, resInit);
      }
      if (reply.stream) {
        return new Response(reply.stream, resInit);
      }
      if (reply.bytes) {
        const copy = new Uint8Array(reply.bytes.byteLength);
        copy.set(reply.bytes);
        return new Response(copy, resInit);
      }
      const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null);
      return new Response(text, resInit);
    },
  };
  return ctx;
}

const SAMPLE_INFO_D1101V = {
  BHA: {
    RETURNCODE: '1',
    VERSION: [
      {
        FIRMWARE: '000142',
        BUILD_NUMBER: '17012345',
        PRIMARY_MAC_ADDR: '1CCAE3001122',
        WIFI_MAC_ADDR: '1CCAE3009999',
        RELAYS: ['1'],
        'DEVICE-TYPE': 'DoorBird D1101V',
      },
    ],
  },
};

const SAMPLE_INFO_WIFI_ONLY = {
  BHA: {
    RETURNCODE: '1',
    VERSION: [
      {
        FIRMWARE: '000142',
        BUILD_NUMBER: '17012345',
        WIFI_MAC_ADDR: '1CCAE3005566',
        RELAYS: ['1'],
        'DEVICE-TYPE': 'DoorBird D101S',
      },
    ],
  },
};

const SAMPLE_INFO_D2102V = {
  BHA: {
    RETURNCODE: '1',
    VERSION: [
      {
        FIRMWARE: '000142',
        BUILD_NUMBER: '17012345',
        PRIMARY_MAC_ADDR: '1CCAE3003344',
        WIFI_MAC_ADDR: '1CCAE3003345',
        RELAYS: ['1', '2', 'ghch1@1'],
        'DEVICE-TYPE': 'DoorBird D2102V',
      },
    ],
  },
};

const TOKEN_A = '0123456789abcdef0123456789abcdef';
const TOKEN_B = 'fedcba9876543210fedcba9876543210';

const SAMPLE_CONFIG: DoorBirdConfig = DoorBirdConfigSchema.parse({
  host: '192.0.2.50',
  username: 'abcdef0001',
  password: 'example-secret-password',
  mac: '1ccae3001122',
  deviceType: 'DoorBird D1101V',
  firmware: '000142',
  relays: ['1', 'ghch1@1'],
  doorbellParams: ['1'],
  callbackToken: TOKEN_A,
});

const MULTI_BUTTON_CONFIG: DoorBirdConfig = DoorBirdConfigSchema.parse({
  host: '192.0.2.50',
  username: 'abcdef0001',
  password: 'example-secret-password',
  mac: '1ccae3003344',
  deviceType: 'DoorBird D2102V',
  firmware: '000142',
  relays: ['1', '2', 'ghch1@1'],
  doorbellParams: ['1', '2'],
  callbackToken: TOKEN_A,
});

async function flushMicrotasks(turns = 50): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

/**
 * Simulates a real DoorBird station's favorites & schedules store per LAN-2-LAN API rev 0.36:
 * - Only one `http` output can occupy a schedule entry (writing a second overwrites the earlier one).
 * - Deleting a favorite that ANY schedule entry still references removes that whole schedule entry
 *   (including push notifications and Home Assistant's outputs), catching unsafe cleanup in tests.
 */
interface SimulatedStation {
  favorites: Record<string, { title: string; value: string }>;
  schedules: Record<string, unknown>[];
  makeContext(options?: {
    listenerPorts?: readonly number[];
    localAddress?: string | null;
    monitorStream?: ReadableStream<Uint8Array>;
    scheduleGetStatus?: number;
    schedulePostStatus?: number;
    ignoreSchedulePost?: boolean;
    onScheduleGet?: (callIndex: number, schedules: Record<string, unknown>[]) => void;
    scheduleReadBackMutator?: (schedules: Record<string, unknown>[]) => Record<string, unknown>[];
  }): DoorBirdTestContext;
}

function createSimulatedStation(
  initial: {
    host?: string;
    info?: unknown;
    favorites?: Record<string, { title: string; value: string }>;
    schedules?: Record<string, unknown>[];
    emptySchedulesReturn204?: boolean;
    refuseSecondHttp?: boolean;
  } = {},
): SimulatedStation {
  const host = initial.host ?? '192.0.2.50';
  const hostEscaped = host.replace(/\./g, '\\.');
  const info = initial.info ?? SAMPLE_INFO_D1101V;
  const favorites: Record<string, { title: string; value: string }> = structuredClone(
    initial.favorites ?? {},
  );
  const schedules: Record<string, unknown>[] = structuredClone(initial.schedules ?? []);
  let schedulePostCount = 0;
  let scheduleGetCount = 0;
  let nextFavId =
    Math.max(
      -1,
      ...Object.keys(favorites)
        .map((k) => Number(k))
        .filter((n) => Number.isInteger(n)),
    ) + 1;

  return {
    favorites,
    schedules,
    makeContext(options = {}) {
      const stream = options.monitorStream ?? new ReadableStream<Uint8Array>({ start() {} });
      const ctx = makeDoorBirdContext(
        [
          { match: `GET http://${host}/bha-api/info.cgi`, body: info },
          {
            match: new RegExp(`^GET http://${hostEscaped}/bha-api/favorites\\.cgi\\?action=save`),
            body: { BHA: { RETURNCODE: '1' } },
            onCall(call) {
              const params = new URL(call.url).searchParams;
              const id = params.get('id') ?? String(nextFavId++);
              favorites[id] = {
                title: params.get('title') ?? '',
                value: params.get('value') ?? '',
              };
            },
          },
          {
            match: new RegExp(`^GET http://${hostEscaped}/bha-api/favorites\\.cgi\\?action=remove`),
            body: { BHA: { RETURNCODE: '1' } },
            onCall(call) {
              const id = new URL(call.url).searchParams.get('id');
              if (!id) return;
              delete favorites[id];
              // Per DoorBird rev 0.36: deleting a favorite still used by a schedule wipes the whole entry.
              for (let i = schedules.length - 1; i >= 0; i--) {
                const entry = schedules[i] as { output?: { event?: string; param?: string }[] };
                const usesDeleted = (entry.output ?? []).some(
                  (o) => o.event === 'http' && String(o.param ?? '') === id,
                );
                if (usesDeleted) schedules.splice(i, 1);
              }
            },
          },
          {
            match: `POST http://${host}/bha-api/schedule.cgi`,
            status: options.schedulePostStatus ?? 200,
            body: options.schedulePostStatus ? '' : { BHA: { RETURNCODE: '1' } },
            onCall(call) {
              if (options.schedulePostStatus && options.schedulePostStatus !== 200) return;
              schedulePostCount += 1;
              if (options.ignoreSchedulePost) return;
              const next = JSON.parse(call.body ?? '{}') as {
                input: string;
                param?: string;
                output: { event: string }[];
              };
              const nonHttp = next.output.filter((o) => o.event !== 'http');
              const httpOutputs = next.output.filter((o) => o.event === 'http');
              const stored = {
                ...next,
                output: httpOutputs.length > 0 ? [...nonHttp, httpOutputs[httpOutputs.length - 1]] : nonHttp,
              };
              const idx = schedules.findIndex(
                (e) => e.input === next.input && (e.param ?? '') === (next.param ?? ''),
              );
              if (idx >= 0) schedules[idx] = stored;
              else schedules.push(stored);
            },
          },
          {
            match: `GET http://${host}/bha-api/monitor.cgi?ring=doorbell,motionsensor`,
            stream,
            headers: { 'content-type': 'multipart/x-mixed-replace; boundary=--ioboundary' },
          },
        ],
        {
          listenerPorts: options.listenerPorts,
          localAddress: options.localAddress,
        },
      );

      const origFetch = ctx.fetch;
      ctx.fetch = async (url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && url === `http://${host}/bha-api/favorites.cgi`) {
          ctx.calls.push({ method, url, body: null, headers: {} });
          return new Response(JSON.stringify({ http: structuredClone(favorites) }), {
            status: 200,
          });
        }
        if (method === 'POST' && url === `http://${host}/bha-api/schedule.cgi` && initial.refuseSecondHttp) {
          const bodyStr = typeof init?.body === 'string' ? init.body : '';
          const parsed = JSON.parse(bodyStr || '{}') as { output?: { event?: string }[] };
          const httpCount = (parsed.output ?? []).filter((o) => o.event === 'http').length;
          if (httpCount > 1) {
            ctx.calls.push({ method, url, body: bodyStr, headers: {} });
            return new Response('Too many HTTP outputs', { status: 400 });
          }
        }
        if (method === 'GET' && url === `http://${host}/bha-api/schedule.cgi`) {
          ctx.calls.push({ method, url, body: null, headers: {} });
          scheduleGetCount += 1;
          options.onScheduleGet?.(scheduleGetCount, schedules);
          if (options.scheduleGetStatus && options.scheduleGetStatus !== 200) {
            return new Response(null, { status: options.scheduleGetStatus });
          }
          if (initial.emptySchedulesReturn204 && schedules.length === 0) {
            return new Response(null, { status: 204 });
          }
          const snapshot = structuredClone(schedules);
          const payload =
            schedulePostCount > 0 && options.scheduleReadBackMutator
              ? options.scheduleReadBackMutator(snapshot)
              : snapshot;
          return new Response(JSON.stringify(payload), { status: 200 });
        }
        return origFetch(url, init);
      };
      return ctx;
    },
  };
}

describe('doorbird integration contract, copy keys, and notices', () => {
  it('registers in INTEGRATIONS with HTTP port 80, mDNS only (no UDP discovery), and 1 listener port', () => {
    expect(INTEGRATIONS.some((i) => i.id === 'doorbird')).toBe(true);
    expect(doorbird.id).toBe('doorbird');
    expect(doorbird.sharing).toBe('shared');
    expect(doorbird.configVersion).toBe(1);
    expect(doorbird.network.mdns).toEqual(['_axis-video._tcp']);
    expect(doorbird.network.udpListen).toBeUndefined();
    expect(doorbird.network.homePorts).toEqual([80]);
    expect(doorbird.network.listenerPorts).toBe(1);
  });

  it('uses valid HouseTextKey entries documented in TEXT.md and accurate attribution in NOTICE.md', () => {
    const textMd = readFileSync(join(import.meta.dirname, 'TEXT.md'), 'utf8');
    expect(doorbird.textKeys.length).toBeGreaterThan(0);
    expect(doorbird.textKeys).not.toContain('doorbird.port');
    for (const key of doorbird.textKeys) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
      expect(textMd).toContain(`\`${key}\``);
    }

    const noticeMd = readFileSync(join(import.meta.dirname, 'NOTICE.md'), 'utf8');
    expect(noticeMd).toMatch(/observed/i);
    expect(noticeMd).toContain('_axis-video._tcp');
    expect(noticeMd).toContain('1CCAE3');

    for (const nameKey of ['doorbell', 'motion', 'camera', 'relay', 'ir_light'] as const) {
      expect(HOUSE_NAME_KEYS).toContain(nameKey);
      expect(textMd).toContain(`\`${nameKey}\``);
    }
  });
});

describe('doorbird discovery (mDNS observed OUI, ignoring mDNS port)', () => {
  it('normalizes mDNS macaddress, ignores non-80 mDNS ports, and filters out Axis cameras', async () => {
    const withColons = parseMdnsService({
      name: 'DoorBird - 1CCAE3001122',
      host: 'doorbird-1122.local',
      addresses: ['169.254.10.2', '192.0.2.50'],
      port: 554,
      txt: { macaddress: '1C:CA:E3:00:11:22', model: 'DoorBird D1101V' },
    });
    expect(withColons).toEqual({
      integration: 'doorbird',
      key: '1ccae3001122',
      name: 'DoorBird - 1CCAE3001122',
      model: 'DoorBird D1101V',
      host: '192.0.2.50',
      port: 80,
      alreadySetUp: false,
    });

    const fromName = parseMdnsService({
      name: 'DoorBird - 1CCAE3001122',
      host: 'doorbird-1122.local',
      addresses: ['192.0.2.50'],
      port: 8080,
      txt: {},
    });
    expect(fromName?.key).toBe('1ccae3001122');
    expect(fromName?.port).toBe(80);

    const axisCamera = parseMdnsService({
      name: 'AXIS M3046-V - ACCC8E123456',
      host: 'axis-cam.local',
      addresses: ['192.0.2.99'],
      port: 80,
      txt: { macaddress: 'ACCC8E123456' },
    });
    expect(axisCamera).toBeNull();

    const ctx = makeDoorBirdContext([], {
      network: {
        mdns: {
          '_axis-video._tcp': [
            {
              name: 'DoorBird Front',
              host: 'doorbird.local',
              addresses: ['192.0.2.50'],
              port: 8080,
              txt: { macaddress: '1C:CA:E3:00:11:22' },
            },
            {
              name: 'DoorBird Duplicate',
              host: 'doorbird.local',
              addresses: ['192.0.2.50'],
              port: 80,
              txt: { macaddress: '1CCAE3001122' },
            },
            {
              name: 'AXIS P1448',
              host: 'axis.local',
              addresses: ['192.0.2.99'],
              port: 80,
              txt: { macaddress: '00408C998877' },
            },
          ],
        },
      },
    });
    const found = await doorbird.discover?.(ctx);
    expect(found).toHaveLength(1);
    expect(found?.[0]).toMatchObject({ key: '1ccae3001122', host: '192.0.2.50', port: 80 });
  });
});

describe('doorbird setup (always port 80, no port field, PRIMARY_MAC_ADDR, 423 lockout)', () => {
  const integration = createDoorBirdIntegration({
    generateToken: () => TOKEN_A,
  });

  it('has no port field, prefers PRIMARY_MAC_ADDR over WIFI_MAC_ADDR, and uses HTTP Basic Auth', async () => {
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
    ]);

    const first = await integration.beginSetup(ctx, {
      found: {
        integration: 'doorbird',
        key: '1ccae3001122',
        name: 'DoorBird Front',
        model: 'DoorBird D1101V',
        host: '192.0.2.50',
        port: 8080,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(first.kind).toBe('step');
    if (first.kind !== 'step') throw new Error('expected step');
    const parsedStep = HouseSetupStep.parse(first.step);
    expect(parsedStep.kind).toBe('form');
    if (parsedStep.kind !== 'form') throw new Error('expected form');
    expect(parsedStep.fields.map((f) => f.key)).toEqual(['host', 'username', 'password']);
    expect(parsedStep.fields.find((f) => f.key === 'host')?.value).toBe('192.0.2.50');
    expect(parsedStep.fields.find((f) => f.key === 'password')?.value).toBeUndefined();

    const done = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: {
        host: '192.0.2.50',
        username: 'abcdef0001',
        password: 'example-secret-password',
      },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') throw new Error('expected done');

    expect(done.uniqueKey).toBe('1ccae3001122');
    const cfg = DoorBirdConfigSchema.parse(done.config);
    expect(cfg.mac).toBe('1ccae3001122');

    const infoCall = ctx.calls[0];
    expect(infoCall?.url).toBe('http://192.0.2.50/bha-api/info.cgi');
    expect(infoCall?.headers.authorization).toBe(
      `Basic ${Buffer.from('abcdef0001:example-secret-password').toString('base64')}`,
    );
  });

  it('falls back to WIFI_MAC_ADDR when PRIMARY_MAC_ADDR is absent and discovers multi-button schedules', async () => {
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.70/bha-api/info.cgi', body: SAMPLE_INFO_WIFI_ONLY },
      {
        match: 'GET http://192.0.2.70/bha-api/schedule.cgi',
        body: [
          { input: 'doorbell', param: '1', output: [] },
          { input: 'doorbell', param: '2', output: [] },
        ],
      },
    ]);

    const first = await integration.beginSetup(ctx, { found: null, host: 'http://192.0.2.70' });
    if (first.kind !== 'step') throw new Error('expected step');

    const done = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: { host: '192.0.2.70', username: 'abcdef0002', password: 'pw' },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') throw new Error('expected done');
    expect(done.uniqueKey).toBe('1ccae3005566');
    const cfg = DoorBirdConfigSchema.parse(done.config);
    expect(cfg.doorbellParams).toEqual(['1', '2']);
  });

  it('refuses https:// and rejects non-80 ports without sending HTTP requests', async () => {
    const ctx = makeDoorBirdContext();
    const first = await integration.beginSetup(ctx, { found: null, host: null });
    if (first.kind !== 'step') throw new Error('expected step');

    const httpsRes = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: { host: 'https://192.0.2.50', username: 'u', password: 'p' },
    });
    expect(httpsRes.kind).toBe('error');
    if (httpsRes.kind === 'error') expect(httpsRes.errorCode).toBe('refused');

    for (const values of [
      { host: '192.0.2.50:8080', username: 'u', password: 'p' },
      { host: 'http://user:pass@192.0.2.50', username: 'u', password: 'p' },
      { host: '192.0.2.50/evil', username: 'u', password: 'p' },
      { host: '192.0.2.50', username: '', password: 'p' },
    ]) {
      const res = await integration.continueSetup(ctx, first.state, { kind: 'form', values });
      expect(res.kind).toBe('error');
      if (res.kind === 'error') expect(res.errorCode).toBe('failed');
    }
    expect(ctx.calls).toHaveLength(0);
  });

  it('maps HTTP 423 lockout to refused with the station own words', async () => {
    const ctx = makeDoorBirdContext([
      {
        match: /info\.cgi$/,
        status: 423,
        statusText: 'Locked',
        body: 'Too many failed logins, try again in 5 minutes',
      },
    ]);
    const first = await integration.beginSetup(ctx, { found: null, host: '192.0.2.50' });
    if (first.kind !== 'step') throw new Error('expected step');

    const res = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: { host: '192.0.2.50', username: 'abcdef0001', password: 'wrong' },
    });
    expect(res.kind).toBe('error');
    if (res.kind !== 'error') throw new Error('expected error');
    expect(res.errorCode).toBe('refused');
    expect(res.detail).toBe('Too many failed logins, try again in 5 minutes');
  });

  it.each([
    {
      name: '401 Unauthorized',
      reply: { match: /info\.cgi$/, status: 401, statusText: 'Unauthorized', body: '' },
      expectedCode: 'refused',
    },
    {
      name: '204 No Content',
      reply: { match: /info\.cgi$/, status: 204, statusText: 'No Content' },
      expectedCode: 'refused',
    },
    {
      name: 'RETURNCODE 0',
      reply: {
        match: /info\.cgi$/,
        status: 200,
        body: { BHA: { RETURNCODE: '0', ERROR: { MESSAGE: 'Permission denied' } } },
      },
      expectedCode: 'refused',
    },
    {
      name: '404 Not Found',
      reply: { match: /info\.cgi$/, status: 404, statusText: 'Not Found', body: '' },
      expectedCode: 'not_found',
    },
    {
      name: 'Non-DoorBird HTML',
      reply: { match: /info\.cgi$/, status: 200, body: '<html>Other device</html>' },
      expectedCode: 'not_found',
    },
    {
      name: 'Timeout',
      reply: {
        match: /info\.cgi$/,
        error: Object.assign(new Error('The operation timed out'), { name: 'TimeoutError' }),
      },
      expectedCode: 'timed_out',
    },
    {
      name: 'Network unreachable',
      reply: { match: /info\.cgi$/, error: new TypeError('fetch failed') },
      expectedCode: 'not_reached',
    },
    {
      name: '500 Server Error',
      reply: { match: /info\.cgi$/, status: 500, statusText: 'Internal Server Error', body: '' },
      expectedCode: 'failed',
    },
  ])('maps setup refusal cleanly: $name -> $expectedCode', async ({ reply, expectedCode }) => {
    const ctx = makeDoorBirdContext([reply]);
    const first = await integration.beginSetup(ctx, { found: null, host: '192.0.2.50' });
    if (first.kind !== 'step') throw new Error('expected step');

    const res = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: { host: '192.0.2.50', username: 'abcdef0001', password: 'wrong' },
    });
    expect(res.kind).toBe('error');
    if (res.kind !== 'error') throw new Error('expected error');
    expect(res.errorCode).toBe(expectedCode);
    expect(res.step?.kind).toBe('form');
    if (res.step?.kind === 'form') {
      expect(res.step.fields.find((f) => f.key === 'password')?.value).toBeUndefined();
    }
  });
});

describe('doorbird capability mapping, exact favorite matching, and buttonless monitor rings', () => {
  it('maps relays/IR light as buttons, sets matter: true only on doorbell/motion/camera, and uses shared HOUSE_NAME_KEYS', async () => {
    const station = createSimulatedStation({
      info: SAMPLE_INFO_D2102V,
      schedules: [
        { input: 'doorbell', param: '1', output: [] },
        { input: 'doorbell', param: '2', output: [] },
      ],
    });
    const ctx = station.makeContext();
    const inst = await doorbird.start(ctx, MULTI_BUTTON_CONFIG, recordEvents());

    const dev = inst.devices()[0];
    if (!dev) throw new Error('expected device');
    expect(dev.key).toBe('1ccae3003344');

    const bellGeneric = dev.capabilities.find((c) => c.key === DOORBELL_CAPABILITY_KEY);
    const bell1 = dev.capabilities.find((c) => c.key === 'doorbell:1');
    const bell2 = dev.capabilities.find((c) => c.key === 'doorbell:2');
    const motion = dev.capabilities.find((c) => c.key === MOTION_CAPABILITY_KEY);
    const camera = dev.capabilities.find((c) => c.key === CAMERA_CAPABILITY_KEY);
    const relay1 = dev.capabilities.find((c) => c.key === relayCapabilityKey('1'));
    const relay2 = dev.capabilities.find((c) => c.key === relayCapabilityKey('2'));
    const relayExt = dev.capabilities.find((c) => c.key === relayCapabilityKey('ghch1@1'));
    const irLight = dev.capabilities.find((c) => c.key === IR_LIGHT_CAPABILITY_KEY);
    if (
      !bellGeneric ||
      !bell1 ||
      !bell2 ||
      !motion ||
      !camera ||
      !relay1 ||
      !relay2 ||
      !relayExt ||
      !irLight
    ) {
      throw new Error('expected all capabilities');
    }

    expect(bellGeneric.meta).toMatchObject({ matter: true, nameKey: 'doorbell' });
    expect(bellGeneric.meta.nameNumber).toBeUndefined();
    expect(bell1.meta).toMatchObject({ matter: true, nameKey: 'doorbell', nameNumber: 1 });
    expect(bell2.meta).toMatchObject({ matter: true, nameKey: 'doorbell', nameNumber: 2 });
    expect(motion.meta).toMatchObject({ matter: true, nameKey: 'motion' });
    expect(camera.meta).toMatchObject({ matter: true, nameKey: 'camera' });
    expect(relay1.kind).toBe('button');
    expect(relay1.meta).toMatchObject({ matter: false, nameKey: 'relay', nameNumber: 1 });
    expect(relay2.meta).toMatchObject({ matter: false, nameKey: 'relay', nameNumber: 2 });
    expect(relayExt.meta.nameKey).toBeUndefined();
    expect(relayExt.name).toContain('ghch1@1');
    expect(irLight.kind).toBe('button');
    expect(irLight.meta).toMatchObject({ matter: false, nameKey: 'ir_light' });

    for (const relay of [relay1, relay2, relayExt]) {
      const cls = classifyCapability({
        kind: relay.kind,
        engine: 'native',
        placement: 'room',
        deviceClass: 'door',
        ownerSetClass: false,
        entityDeviceClass: relay.meta.deviceClass,
        name: relay.name,
      });
      expect(cls.seenWith).toBe('doors');
      expect(cls.actedWith).toBe('doors');
      expect(cls.doorKind).toBe('pulse');
    }

    await inst.stop();
  });

  it('matches favorites by exact whole URL / exact pathname so doorbell/1 never matches doorbell/10', () => {
    const favs = [
      {
        id: '10',
        title: doorbellFavoriteTitle(TOKEN_A, '10'),
        value: `http://192.0.2.20:45001/doorbird/${TOKEN_A}/doorbell/10`,
      },
    ];
    expect(
      findOwnFavorite(favs, TOKEN_A, `http://192.0.2.20:45001/doorbird/${TOKEN_A}/doorbell/1`, 'doorbell/1'),
    ).toBeNull();
    expect(
      findOwnFavorite(favs, TOKEN_A, `http://192.0.2.25:45002/doorbird/${TOKEN_A}/doorbell/10`, 'doorbell/10')
        ?.id,
    ).toBe('10');
  });

  it('reports an unnumbered monitor.cgi ring on buttonless doorbell (not Doorbell 1) on a multi-button station', async () => {
    const holder: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        holder.controller = c;
      },
    });
    const station = createSimulatedStation({
      info: SAMPLE_INFO_D2102V,
      schedules: [
        { input: 'doorbell', param: '1', output: [] },
        { input: 'doorbell', param: '2', output: [] },
      ],
    });
    const ctx = station.makeContext({ monitorStream: stream });
    const ev = recordEvents();
    const inst = await doorbird.start(ctx, MULTI_BUTTON_CONFIG, ev);
    await flushMicrotasks();

    holder.controller?.enqueue(new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();

    const rings = ev.pressed.filter((e) => e.kind === 'ring');
    expect(rings).toHaveLength(1);
    expect(rings[0]?.capabilityKey).toBe(DOORBELL_CAPABILITY_KEY);
    expect(inst.stateOf('1ccae3003344', 'doorbell:1')?.lastPressedAt).toBeNull();

    await inst.stop();
  });
});

describe('doorbird always-on monitor.cgi + dual-path ring deduplication', () => {
  it('keeps monitor.cgi open even when callbacks cover every input, coalesces dual-path rings keeping callback button number, and delivers monitor-only rings if callback drops', async () => {
    const holder: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        holder.controller = c;
      },
    });
    const station = createSimulatedStation({
      info: SAMPLE_INFO_D2102V,
      schedules: [
        { input: 'doorbell', param: '1', output: [] },
        { input: 'doorbell', param: '2', output: [] },
        { input: 'motion', param: '', output: [] },
      ],
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const ctx = station.makeContext({
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      monitorStream: stream,
    });
    const ev = recordEvents();
    const inst = await integration.start(ctx, MULTI_BUTTON_CONFIG, ev);
    await flushMicrotasks();

    // Callbacks cover all inputs AND monitor.cgi is STILL open!
    const bell2Fav = Object.values(station.favorites).find((f) =>
      f.value.endsWith(`/doorbird/${TOKEN_A}/doorbell/2`),
    );
    const motionFav = Object.values(station.favorites).find((f) =>
      f.value.endsWith(`/doorbird/${TOKEN_A}/motion`),
    );
    if (!bell2Fav || !motionFav) throw new Error('expected callbacks registered');
    expect(ctx.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);

    const enc = (s: string) => new TextEncoder().encode(s);

    // 1. monitor.cgi sees unnumbered doorbell:H FIRST, then callback /doorbell/2 arrives 200ms later -> ONE ring on doorbell:2.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(0);
    ctx.advance(200);
    expect((await fetch(bell2Fav.value)).status).toBe(204);
    ctx.advance(MONITOR_RING_COALESCE_MS + 100);
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring').map((e) => e.capabilityKey)).toEqual(['doorbell:2']);

    // Release monitor doorbell and move past dedup window.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:L\r\n'));
    await flushMicrotasks();
    ctx.advance(6_000);

    // 2. Callback /doorbell/2 arrives FIRST, then monitor.cgi doorbell:H arrives 500ms later -> ONE ring on doorbell:2.
    expect((await fetch(bell2Fav.value)).status).toBe(204);
    ctx.advance(500);
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring').map((e) => e.capabilityKey)).toEqual([
      'doorbell:2',
      'doorbell:2',
    ]);

    // Release monitor doorbell and move past dedup window.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:L\r\n'));
    await flushMicrotasks();
    ctx.advance(6_000);

    // 3. Callback dropped on LAN: monitor.cgi sees doorbell:H and no callback arrives -> after grace window, emits buttonless ring.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    ctx.advance(MONITOR_RING_COALESCE_MS);
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring').map((e) => e.capabilityKey)).toEqual([
      'doorbell:2',
      'doorbell:2',
      DOORBELL_CAPABILITY_KEY,
    ]);

    // 4. Motion on monitor + callback within 5s counts as ONE motion event.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\nmotionsensor:H\r\n'));
    await flushMicrotasks();
    ctx.advance(300);
    expect((await fetch(motionFav.value)).status).toBe(204);
    expect(ev.pressed.filter((e) => e.kind === 'motion')).toHaveLength(1);

    await inst.stop();
  });

  it('pairs rings and motion 1-to-1 so button 2 pressed 3s after button 1 (and back-to-back motion) are never swallowed', async () => {
    const holder: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        holder.controller = c;
      },
    });
    // 2-button station: button 1 is free (Whombat registers callback), button 2's HTTP slot is
    // already held by another app (monitor.cgi only for button 2), motion is free.
    const station = createSimulatedStation({
      info: SAMPLE_INFO_D2102V,
      favorites: {
        '9': { title: 'Other App Bell 2', value: 'http://192.0.2.90:9000/bell2' },
      },
      schedules: [
        { input: 'doorbell', param: '1', output: [] },
        {
          input: 'doorbell',
          param: '2',
          output: [
            {
              enabled: '1',
              event: 'http',
              param: '9',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
        { input: 'motion', param: '', output: [] },
      ],
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const ctx = station.makeContext({
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      monitorStream: stream,
    });
    const ev = recordEvents();
    const inst = await integration.start(ctx, MULTI_BUTTON_CONFIG, ev);
    await flushMicrotasks();

    const bell1Fav = Object.values(station.favorites).find((f) =>
      f.value.endsWith(`/doorbird/${TOKEN_A}/doorbell/1`),
    );
    const motionFav = Object.values(station.favorites).find((f) =>
      f.value.endsWith(`/doorbird/${TOKEN_A}/motion`),
    );
    if (!bell1Fav || !motionFav) throw new Error('expected button 1 and motion callbacks registered');
    expect(
      Object.values(station.favorites).some((f) => f.value.endsWith(`/doorbird/${TOKEN_A}/doorbell/2`)),
    ).toBe(false);

    const enc = (s: string) => new TextEncoder().encode(s);
    const ringCaps = () => ev.pressed.filter((e) => e.kind === 'ring').map((e) => e.capabilityKey);

    // 1. Monitor-first on button 1 (paired with callback), then button 2 pressed 3s later (monitor-only).
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    ctx.advance(200);
    expect((await fetch(bell1Fav.value)).status).toBe(204);
    await flushMicrotasks();
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:L\r\n'));
    await flushMicrotasks();

    ctx.advance(2_800);
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    ctx.advance(MONITOR_RING_COALESCE_MS + 100);
    await flushMicrotasks();
    expect(ringCaps()).toEqual(['doorbell:1', DOORBELL_CAPABILITY_KEY]);

    // Reset past dedup window.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:L\r\n'));
    await flushMicrotasks();
    ctx.advance(6_000);

    // 2. Callback-first on button 1 (paired with monitor 200ms later), then button 2 pressed 3s later.
    expect((await fetch(bell1Fav.value)).status).toBe(204);
    await flushMicrotasks();
    ctx.advance(200);
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:L\r\n'));
    await flushMicrotasks();

    ctx.advance(2_800);
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    ctx.advance(MONITOR_RING_COALESCE_MS + 100);
    await flushMicrotasks();
    expect(ringCaps()).toEqual([
      'doorbell:1',
      DOORBELL_CAPABILITY_KEY,
      'doorbell:1',
      DOORBELL_CAPABILITY_KEY,
    ]);

    // Reset past dedup window.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:L\r\n'));
    await flushMicrotasks();
    ctx.advance(6_000);

    // 3. Slow callback arrives after monitor emitted (paired 1-to-1), then a second press 1.5s later is NOT swallowed.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    ctx.advance(MONITOR_RING_COALESCE_MS + 100);
    await flushMicrotasks();
    ctx.advance(400);
    expect((await fetch(bell1Fav.value)).status).toBe(204);
    await flushMicrotasks();
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\ndoorbell:L\r\n'));
    await flushMicrotasks();
    ctx.advance(1_500);
    expect((await fetch(bell1Fav.value)).status).toBe(204);
    await flushMicrotasks();
    expect(ringCaps()).toEqual([
      'doorbell:1',
      DOORBELL_CAPABILITY_KEY,
      'doorbell:1',
      DOORBELL_CAPABILITY_KEY,
      DOORBELL_CAPABILITY_KEY,
      'doorbell:1',
    ]);

    // 4. 1-to-1 pairing for motion (both callback-first and monitor-first).
    expect((await fetch(motionFav.value)).status).toBe(204);
    await flushMicrotasks();
    ctx.advance(300);
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\nmotionsensor:H\r\n'));
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'motion')).toHaveLength(1);
    ctx.advance(500);
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\nmotionsensor:L\r\n'));
    await flushMicrotasks();
    ctx.advance(1_500);
    // Second motion within 5s window via monitor only -> must NOT be swallowed.
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\nmotionsensor:H\r\n'));
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'motion')).toHaveLength(2);
    // Pair that second monitor motion with its callback, then release and send a third via callback within 5s.
    ctx.advance(300);
    expect((await fetch(motionFav.value)).status).toBe(204);
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'motion')).toHaveLength(2);
    ctx.advance(500);
    holder.controller?.enqueue(enc('--ioboundary\r\n\r\nmotionsensor:L\r\n'));
    await flushMicrotasks();
    ctx.advance(1_500);
    expect((await fetch(motionFav.value)).status).toBe(204);
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'motion')).toHaveLength(3);

    await inst.stop();
  });
});

describe('doorbird Home Assistant hands-off, fresh reads, hands-off read-back, and safe removal', () => {
  it('stays completely hands-off on schedules while any HTTP favorite starts with "Home Assistant"', async () => {
    // Even when schedule.cgi is completely empty, presence of a "Home Assistant..." favorite keeps Whombat hands-off!
    const station = createSimulatedStation({
      emptySchedulesReturn204: true,
      favorites: {
        '0': {
          title: 'Home Assistant (front_door)',
          value: 'http://192.0.2.10:8123/api/doorbird/front_door',
        },
      },
      schedules: [],
    });

    let callbackServerStarted = false;
    const integration = createDoorBirdIntegration({
      startCallbackServer: async (opts) => {
        callbackServerStarted = true;
        return startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' });
      },
    });

    const ctx = station.makeContext({ listenerPorts: [0], localAddress: '127.0.0.1' });
    const inst = await integration.start(ctx, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();

    expect(callbackServerStarted).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('action=save'))).toBe(false);
    expect(ctx.calls.some((c) => c.method === 'POST' && c.url.includes('schedule.cgi'))).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);
    await inst.stop();
  });

  it('removes Whombat HTTP outputs when Home Assistant arrives later on a station that refuses a second HTTP output', async () => {
    const holder: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        holder.controller = c;
      },
    });
    const station = createSimulatedStation({
      refuseSecondHttp: true,
      schedules: [
        {
          input: 'doorbell',
          param: '1',
          output: [
            {
              enabled: '1',
              event: 'notify',
              param: '',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
        {
          input: 'motion',
          param: '',
          output: [
            {
              enabled: '1',
              event: 'notify',
              param: '',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
      ],
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const ctx = station.makeContext({
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      monitorStream: stream,
    });
    const ev = recordEvents();
    const inst = await integration.start(ctx, SAMPLE_CONFIG, ev);
    await flushMicrotasks();

    // Whombat started first and claimed both doorbell and motion HTTP slots (preserving notify).
    const httpParams = (input: string) => {
      const entry = station.schedules.find((s) => s.input === input) as
        | { output?: { event: string; param: string }[] }
        | undefined;
      return (entry?.output ?? []).filter((o) => o.event === 'http').map((o) => o.param);
    };
    const allEvents = (input: string) => {
      const entry = station.schedules.find((s) => s.input === input) as
        | { output?: { event: string; param: string }[] }
        | undefined;
      return (entry?.output ?? []).map((o) => o.event);
    };
    expect(httpParams('doorbell')).toHaveLength(1);
    expect(httpParams('motion')).toHaveLength(1);

    // Home Assistant arrives later: creates its favorites, and attempting to append a second HTTP
    // output while Whombat holds the slot is refused by the station with HTTP 400.
    station.favorites['10'] = {
      title: 'Home Assistant (front_doorbell)',
      value: 'http://192.0.2.10:8123/api/doorbird/front_doorbell',
    };
    station.favorites['11'] = {
      title: 'Home Assistant (front_motion)',
      value: 'http://192.0.2.10:8123/api/doorbird/front_motion',
    };
    const blockedHaAttempt = await ctx.fetch('http://192.0.2.50/bha-api/schedule.cgi', {
      method: 'POST',
      body: JSON.stringify({
        ...(station.schedules.find((s) => s.input === 'doorbell') as Record<string, unknown>),
        output: [
          ...((station.schedules.find((s) => s.input === 'doorbell') as { output: unknown[] }).output ?? []),
          {
            enabled: '1',
            event: 'http',
            param: '10',
            schedule: { weekdays: [{ from: '0', to: '604799' }] },
          },
        ],
      }),
    });
    expect(blockedHaAttempt.status).toBe(400);

    // Next periodic callback recheck runs: Whombat removes its own HTTP outputs from every schedule
    // entry (read fresh, write, read back), preserves notify, closes its callback server, and stays on monitor.cgi.
    const steps = Math.ceil(CALLBACK_RECHECK_INTERVAL_MS / HEALTH_POLL_INTERVAL_MS) + 1;
    for (let i = 0; i < steps; i++) {
      ctx.advance(HEALTH_POLL_INTERVAL_MS);
      await flushMicrotasks();
    }

    expect(httpParams('doorbell')).toEqual([]);
    expect(httpParams('motion')).toEqual([]);
    expect(allEvents('doorbell')).toEqual(['notify']);
    expect(allEvents('motion')).toEqual(['notify']);

    // Home Assistant can now write its own HTTP outputs without hitting 400.
    const haDoorbellWrite = await ctx.fetch('http://192.0.2.50/bha-api/schedule.cgi', {
      method: 'POST',
      body: JSON.stringify({
        ...(station.schedules.find((s) => s.input === 'doorbell') as Record<string, unknown>),
        output: [
          ...((station.schedules.find((s) => s.input === 'doorbell') as { output: unknown[] }).output ?? []),
          {
            enabled: '1',
            event: 'http',
            param: '10',
            schedule: { weekdays: [{ from: '0', to: '604799' }] },
          },
        ],
      }),
    });
    expect(haDoorbellWrite.status).toBe(200);
    expect(httpParams('doorbell')).toEqual(['10']);

    // Whombat still delivers rings through monitor.cgi.
    holder.controller?.enqueue(new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);

    await inst.stop();
  });

  it('removes Whombat output (read fresh, write, read back) when a foreign HTTP output appears alongside Whombat output', async () => {
    const station = createSimulatedStation({
      favorites: {
        '2': {
          title: doorbellFavoriteTitle(TOKEN_A, '1'),
          value: `http://192.0.2.20:45001/doorbird/${TOKEN_A}/doorbell/1`,
        },
        '9': {
          title: 'Other Smart Home',
          value: 'http://192.0.2.90:9000/hook',
        },
      },
      schedules: [
        {
          input: 'doorbell',
          param: '1',
          output: [
            {
              enabled: '1',
              event: 'notify',
              param: '',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
            {
              enabled: '1',
              event: 'http',
              param: '2',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
            {
              enabled: '1',
              event: 'http',
              param: '9',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
      ],
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const ctx = station.makeContext({ listenerPorts: [0], localAddress: '127.0.0.1' });
    const inst = await integration.start(ctx, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();

    const doorbellEntry = station.schedules.find((s) => s.input === 'doorbell') as {
      output: { event: string; param: string }[];
    };
    // Whombat's param '2' removed; notify and foreign HTTP '9' preserved!
    expect(doorbellEntry.output.map((o) => `${o.event}:${o.param}`)).toEqual(['notify:', 'http:9']);
    await inst.stop();
  });

  it('reads schedule.cgi fresh right before each write so concurrent edits are preserved', async () => {
    const station = createSimulatedStation({
      schedules: [
        { input: 'doorbell', param: '1', output: [] },
        { input: 'motion', param: '', output: [] },
      ],
    });

    // Inject a concurrent `notify` output onto `motion` AFTER initial scan + doorbell write,
    // right before the fresh read preceding Whombat's `motion` write!
    let injected = false;
    const ctx = station.makeContext({
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      onScheduleGet(_callIndex, schedules) {
        const doorbellHasHttp = (
          schedules.find((s) => s.input === 'doorbell') as { output: { event: string }[] }
        )?.output.some((o) => o.event === 'http');
        if (doorbellHasHttp && !injected) {
          injected = true;
          const motionEntry = schedules.find((s) => s.input === 'motion') as {
            output: Record<string, unknown>[];
          };
          motionEntry.output.push({
            enabled: '1',
            event: 'notify',
            param: 'concurrent_app',
            schedule: { weekdays: [{ from: '0', to: '604799' }] },
          });
        }
      },
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });
    const inst = await integration.start(ctx, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();

    expect(injected).toBe(true);
    const motionOutputs = (
      station.schedules.find((s) => s.input === 'motion') as {
        output: { event: string; param: string }[];
      }
    ).output;
    expect(motionOutputs.some((o) => o.event === 'notify' && o.param === 'concurrent_app')).toBe(true);
    expect(motionOutputs.some((o) => o.event === 'http')).toBe(true);

    await inst.stop();
  });

  it('on failed read-back, removes Whombat output and keeps that slot hands-off for the rest of the run', async () => {
    // Station drops pre-existing `notify` output on doorbell read-back -> read-back verification fails!
    let corruptReadBack = true;
    const station = createSimulatedStation({
      schedules: [
        {
          input: 'doorbell',
          param: '1',
          output: [
            {
              enabled: '1',
              event: 'notify',
              param: '',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
        { input: 'motion', param: '', output: [] },
      ],
    });

    const ctx = station.makeContext({
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      scheduleReadBackMutator: (list) =>
        corruptReadBack
          ? list.map((entry) =>
              entry.input === 'doorbell'
                ? {
                    ...entry,
                    output: (entry.output as { event: string }[]).filter((o) => o.event !== 'notify'),
                  }
                : entry,
            )
          : list,
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const inst = await integration.start(ctx, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();

    // Whombat removed its own output from doorbell after failed read-back!
    const doorbellOutputs = (
      station.schedules.find((s) => s.input === 'doorbell') as { output: { event: string }[] }
    ).output;
    expect(doorbellOutputs.some((o) => o.event === 'http')).toBe(false);

    // Even if read-back stops failing later and 15 min pass, doorbell stays hands-off for the rest of the run!
    corruptReadBack = false;
    const doorbellPostsBefore = ctx.calls.filter(
      (c) => c.method === 'POST' && c.url.includes('schedule.cgi') && c.body?.includes('"input":"doorbell"'),
    ).length;

    ctx.advance(CALLBACK_RECHECK_INTERVAL_MS);
    await flushMicrotasks();

    const doorbellPostsAfter = ctx.calls.filter(
      (c) => c.method === 'POST' && c.url.includes('schedule.cgi') && c.body?.includes('"input":"doorbell"'),
    ).length;
    expect(doorbellPostsAfter).toBe(doorbellPostsBefore);

    await inst.stop();
  });

  it('on removal, re-reads schedule.cgi after cleanup and never deletes a favorite still referenced by a schedule', async () => {
    // Simulate a station that returns 200 OK to POST schedule.cgi but silently ignores the cleanup!
    // Because the simulated station wipes the whole schedule entry if a used favorite is deleted,
    // failing to re-read schedule.cgi would destroy the `notify` entry!
    const station = createSimulatedStation({
      favorites: {
        '2': {
          title: doorbellFavoriteTitle(TOKEN_A, '1'),
          value: `http://192.0.2.20:45001/doorbird/${TOKEN_A}/doorbell/1`,
        },
        '3': {
          title: motionFavoriteTitle(TOKEN_A),
          value: `http://192.0.2.20:45001/doorbird/${TOKEN_A}/motion`,
        },
      },
      schedules: [
        {
          input: 'doorbell',
          param: '1',
          output: [
            {
              enabled: '1',
              event: 'notify',
              param: '',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
            {
              enabled: '1',
              event: 'http',
              param: '2',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
      ],
    });

    const ctxIgnored = station.makeContext({ ignoreSchedulePost: true });
    await doorbird.remove?.(ctxIgnored, SAMPLE_CONFIG);

    // Fav '2' is STILL referenced on read-back -> NOT deleted -> doorbell `notify` schedule entry survives!
    // Fav '3' is NOT referenced by any schedule -> safely deleted!
    expect(station.favorites['2']).toBeDefined();
    expect(station.favorites['3']).toBeUndefined();
    expect(station.schedules.find((s) => s.input === 'doorbell')).toBeDefined();
  });

  it('treats schedule.cgi 204 as free slots, reuses on restart, rechecks periodically, and isolates two Whombats on remove()', async () => {
    const station = createSimulatedStation({
      emptySchedulesReturn204: true,
      favorites: {
        '0': {
          title: motionFavoriteTitle(TOKEN_B),
          value: `http://192.0.2.30:45001/doorbird/${TOKEN_B}/motion`,
        },
      },
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const ctx1 = station.makeContext({ listenerPorts: [0], localAddress: '127.0.0.1' });
    const ev1 = recordEvents();
    const inst1 = await integration.start(ctx1, SAMPLE_CONFIG, ev1);

    expect(station.favorites['0']?.value).toContain(TOKEN_B);
    expect(station.favorites['1']?.title).toBe(doorbellFavoriteTitle(TOKEN_A, '1'));
    expect(station.favorites['2']?.title).toBe(motionFavoriteTitle(TOKEN_A));
    expect(station.favorites['1']?.title).toContain(instanceFavoriteTag(TOKEN_A));

    const doorbellUrl = station.favorites['1']?.value;
    const motionUrl = station.favorites['2']?.value;
    if (!doorbellUrl || !motionUrl) throw new Error('expected registered URLs');
    const boundPort = Number(new URL(doorbellUrl).port);

    // Motion callback + 30s auto-clear.
    expect((await fetch(motionUrl)).status).toBe(204);
    expect(inst1.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.value).toBe(true);
    ctx1.advance(MOTION_CALLBACK_CLEAR_MS);
    expect(inst1.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.value).toBe(false);

    // Periodic recheck repairs a tampered Whombat URL.
    station.favorites['2'] = {
      title: motionFavoriteTitle(TOKEN_A),
      value: `http://192.0.2.99:9999/doorbird/${TOKEN_A}/motion`,
    };
    ctx1.advance(CALLBACK_RECHECK_INTERVAL_MS);
    await flushMicrotasks();
    expect(station.favorites['2']?.value).toBe(motionUrl);

    // Stop leaves favorites intact; restart reuses them with zero writes.
    await inst1.stop();
    const ctx2 = station.makeContext({ listenerPorts: [boundPort], localAddress: '127.0.0.1' });
    const inst2 = await integration.start(ctx2, SAMPLE_CONFIG, recordEvents());
    expect(ctx2.calls.some((c) => c.url.includes('action=save'))).toBe(false);
    expect(ctx2.calls.some((c) => c.method === 'POST' && c.url.includes('schedule.cgi'))).toBe(false);
    await inst2.stop();

    // Clean removal deletes ONLY TOKEN_A's favorites after cleaning & re-reading schedule.cgi.
    const ctxRemove = station.makeContext();
    await integration.remove?.(ctxRemove, SAMPLE_CONFIG);
    expect(Object.keys(station.favorites)).toEqual(['0']);
    expect(station.favorites['0']?.value).toContain(TOKEN_B);
  });

  it('never guesses localAddress from network interfaces: uses monitor.cgi only when localAddress is absent', async () => {
    const station = createSimulatedStation();
    let serverStarted = false;
    const integration = createDoorBirdIntegration({
      startCallbackServer: async (opts) => {
        serverStarted = true;
        return startCallbackServer(opts);
      },
    });

    const ctx = station.makeContext({ listenerPorts: [45123] });
    const inst = await integration.start(ctx, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();

    expect(serverStarted).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('favorites.cgi'))).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);
    await inst.stop();
  });
});

describe('doorbird callback server hardening', () => {
  it('catches malformed percent-encoding and restricts callbacks to the station IP', async () => {
    expect(parseCallbackPath(`/doorbird/${TOKEN_A}/doorbell/%E0`, TOKEN_A)).toBeNull();

    const received: unknown[] = [];
    const restricted = await startCallbackServer({
      port: 0,
      bindHost: '127.0.0.1',
      localAddress: '127.0.0.1',
      allowedHost: '192.0.2.50',
      token: TOKEN_A,
      onEvent: (e) => received.push(e),
      log: { info() {}, warn() {}, error() {} },
    });
    try {
      expect((await fetch(restricted.urlForMotion())).status).toBe(403);
      expect(received).toHaveLength(0);
    } finally {
      await restricted.close();
    }

    const allowed = await startCallbackServer({
      port: 0,
      bindHost: '127.0.0.1',
      localAddress: '127.0.0.1',
      allowedHost: '127.0.0.1',
      token: TOKEN_A,
      onEvent: (e) => received.push(e),
      log: { info() {}, warn() {}, error() {} },
    });
    try {
      expect((await fetch(`http://127.0.0.1:${allowed.port}/doorbird/${TOKEN_A}/doorbell/%E0`)).status).toBe(
        404,
      );
      expect((await fetch(allowed.urlForMotion(), { method: 'DELETE' })).status).toBe(405);
      expect((await fetch(allowed.urlForDoorbell('1'))).status).toBe(204);
      expect(received).toEqual([{ kind: 'doorbell', param: '1' }]);
    } finally {
      await allowed.close();
    }
  });

  it('shares one module-level listener port across two DoorBirds, routes by token path, and keeps delivering rings after one is removed', async () => {
    const noopLog: IntegrationContext['log'] = { info() {}, warn() {}, error() {} };
    const sharedHub = getSharedCallbackHub(noopLog);

    // Pick one concrete free port that both DoorBird instances share via ctx.listenerPorts[0].
    const probe = net.createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    const sharedPort = (probe.address() as net.AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const infoB = {
      BHA: {
        RETURNCODE: '1',
        VERSION: [
          {
            FIRMWARE: '000142',
            BUILD_NUMBER: '17000000',
            PRIMARY_MAC_ADDR: '1CCAE3005566',
            WIFI_MAC_ADDR: '1CCAE3005567',
            'DEVICE-TYPE': 'DoorBird D1101V',
            RELAYS: ['1'],
          },
        ],
      },
    };
    const configB: DoorBirdConfig = DoorBirdConfigSchema.parse({
      host: '192.0.2.51',
      username: 'abcdef0002',
      password: 'example-secret-password-b',
      mac: '1ccae3005566',
      deviceType: 'DoorBird D1101V',
      firmware: '000142',
      relays: ['1'],
      doorbellParams: ['1'],
      callbackToken: TOKEN_B,
    });

    const stationA = createSimulatedStation({
      host: '192.0.2.50',
      schedules: [
        { input: 'doorbell', param: '1', output: [] },
        { input: 'motion', param: '', output: [] },
      ],
    });
    const stationB = createSimulatedStation({
      host: '192.0.2.51',
      info: infoB,
      schedules: [
        { input: 'doorbell', param: '1', output: [] },
        { input: 'motion', param: '', output: [] },
      ],
    });

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const ctxA = stationA.makeContext({ listenerPorts: [sharedPort], localAddress: '127.0.0.1' });
    const ctxB = stationB.makeContext({ listenerPorts: [sharedPort], localAddress: '127.0.0.1' });
    const evA = recordEvents();
    const evB = recordEvents();

    const [instA, instB] = await Promise.all([
      integration.start(ctxA, SAMPLE_CONFIG, evA),
      integration.start(ctxB, configB, evB),
    ]);
    await flushMicrotasks();

    try {
      // Only ONE HTTP server is bound on sharedPort for both DoorBird instances.
      expect(sharedHub.activeServerCount()).toBe(1);

      const expectedUrlA = `http://127.0.0.1:${sharedPort}/doorbird/${TOKEN_A}/doorbell/1`;
      const expectedUrlB = `http://127.0.0.1:${sharedPort}/doorbird/${TOKEN_B}/doorbell/1`;
      const favA = Object.entries(stationA.favorites).find(([, f]) => f.value === expectedUrlA);
      const favB = Object.entries(stationB.favorites).find(([, f]) => f.value === expectedUrlB);
      expect(favA).toBeDefined();
      expect(favB).toBeDefined();

      // Both stations' doorbell schedules point at their own per-instance favorite on sharedPort.
      const schedA = stationA.schedules.find((s) => s.input === 'doorbell') as {
        output: { event: string; param: string }[];
      };
      const schedB = stationB.schedules.find((s) => s.input === 'doorbell') as {
        output: { event: string; param: string }[];
      };
      expect(schedA.output.some((o) => o.event === 'http' && o.param === favA?.[0])).toBe(true);
      expect(schedB.output.some((o) => o.event === 'http' && o.param === favB?.[0])).toBe(true);

      // Rings route strictly to the matching DoorBird instance.
      expect((await fetch(expectedUrlA)).status).toBe(204);
      expect(evA.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);
      expect(evB.pressed.filter((e) => e.kind === 'ring')).toHaveLength(0);

      expect((await fetch(expectedUrlB)).status).toBe(204);
      expect(evA.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);
      expect(evB.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);

      // Remove DoorBird A (stop + remove): A's path returns 404 and A's favorites are gone,
      // while the shared listener stays alive and DoorBird B keeps receiving rings.
      await instA.stop();
      await integration.remove?.(stationA.makeContext(), SAMPLE_CONFIG);
      expect(Object.keys(stationA.favorites)).toEqual([]);
      expect(sharedHub.activeServerCount()).toBe(1);

      expect((await fetch(expectedUrlA)).status).toBe(404);
      expect((await fetch(expectedUrlB)).status).toBe(204);
      expect(evA.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);
      expect(evB.pressed.filter((e) => e.kind === 'ring')).toHaveLength(2);
    } finally {
      await instA.stop();
      await instB.stop();
    }

    // Once the last instance stops, the shared server closes and is dropped from the module map.
    expect(sharedHub.activeServerCount()).toBe(0);
  });

  it('enforces per-instance allowedHost isolation and keeps a newer registration when an older unregister runs', async () => {
    const noopLog: IntegrationContext['log'] = { info() {}, warn() {}, error() {} };
    const hub = createCallbackHub(noopLog, { bindHost: '127.0.0.1' });

    const eventsA: unknown[] = [];
    const eventsB1: unknown[] = [];
    const eventsB2: unknown[] = [];

    const unregA = hub.register(0, {
      token: TOKEN_A,
      allowedHost: '192.0.2.50',
      onEvent: (e) => eventsA.push(e),
    });
    const unregB1 = hub.register(0, {
      token: TOKEN_B,
      allowedHost: '127.0.0.1',
      onEvent: (e) => eventsB1.push(e),
    });

    try {
      const boundPort = await hub.waitForPort(0);
      expect(hub.activeServerCount()).toBe(1);

      // Same shared port: A rejects 127.0.0.1 (403) while B accepts 127.0.0.1 (204).
      expect((await fetch(`http://127.0.0.1:${boundPort}/doorbird/${TOKEN_A}/doorbell/1`)).status).toBe(403);
      expect((await fetch(`http://127.0.0.1:${boundPort}/doorbird/${TOKEN_B}/doorbell/1`)).status).toBe(204);
      expect(eventsA).toHaveLength(0);
      expect(eventsB1).toEqual([{ kind: 'doorbell', param: '1' }]);

      // Re-registering TOKEN_B before the old unregB1 runs must NOT remove the newer registration.
      const unregB2 = hub.register(0, {
        token: TOKEN_B,
        allowedHost: '127.0.0.1',
        onEvent: (e) => eventsB2.push(e),
      });
      try {
        await unregB1();
        await unregA();
        expect(hub.activeServerCount()).toBe(1);

        expect((await fetch(`http://127.0.0.1:${boundPort}/doorbird/${TOKEN_B}/motion`)).status).toBe(204);
        expect(eventsB1).toHaveLength(1);
        expect(eventsB2).toEqual([{ kind: 'motion' }]);
      } finally {
        await unregB2();
      }
      expect(hub.activeServerCount()).toBe(0);
    } finally {
      await unregA();
      await unregB1();
    }
  });

  it('handles a late EADDRINUSE listen error cleanly, drops the broken server, and recovers once the port is free', async () => {
    const noopLog: IntegrationContext['log'] = { info() {}, warn() {}, error() {} };
    const blocker = net.createServer();
    await new Promise<void>((resolve) => blocker.listen(0, '127.0.0.1', resolve));
    const busyPort = (blocker.address() as net.AddressInfo).port;

    const hub = createCallbackHub(noopLog, { bindHost: '127.0.0.1' });

    let resolveErrA: (err: Error) => void = () => {};
    let resolveErrB: (err: Error) => void = () => {};
    const errAPromise = new Promise<Error>((resolve) => {
      resolveErrA = resolve;
    });
    const errBPromise = new Promise<Error>((resolve) => {
      resolveErrB = resolve;
    });

    const unregA = hub.register(busyPort, {
      token: TOKEN_A,
      allowedHost: '127.0.0.1',
      onEvent: () => {},
      onListenError: (err) => resolveErrA(err),
    });
    const unregB = hub.register(busyPort, {
      token: TOKEN_B,
      allowedHost: '127.0.0.1',
      onEvent: () => {},
      onListenError: (err) => resolveErrB(err),
    });
    const readyPromise = hub.waitForPort(busyPort);

    try {
      const [errA, errB] = await Promise.all([errAPromise, errBPromise]);
      expect(errA.message).toMatch(/EADDRINUSE|in use/i);
      expect(errB.message).toMatch(/EADDRINUSE|in use/i);
      await expect(readyPromise).rejects.toThrow(/EADDRINUSE|in use/i);
      // Broken server must have been dropped from the hub map so retries work once free.
      expect(hub.activeServerCount()).toBe(0);
      await unregA();
      await unregB();

      // Also verify full DoorBird instance resilience on a busy port: stays on monitor.cgi,
      // writes no broken favorites/schedules, and binds automatically on recheck once free.
      const holder: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
        controller: null,
      };
      const stream = new ReadableStream<Uint8Array>({
        start(c) {
          holder.controller = c;
        },
      });
      const station = createSimulatedStation({
        schedules: [
          { input: 'doorbell', param: '1', output: [] },
          { input: 'motion', param: '', output: [] },
        ],
      });
      const integration = createDoorBirdIntegration({
        startCallbackServer: (opts) => startCallbackServer({ ...opts, hub, allowedHost: '127.0.0.1' }),
      });
      const ctx = station.makeContext({
        listenerPorts: [busyPort],
        localAddress: '127.0.0.1',
        monitorStream: stream,
      });
      const ev = recordEvents();
      const inst = await integration.start(ctx, SAMPLE_CONFIG, ev);
      await flushMicrotasks();

      try {
        expect(hub.activeServerCount()).toBe(0);
        expect(Object.keys(station.favorites)).toEqual([]);

        // monitor.cgi still delivers rings while callback port is occupied.
        holder.controller?.enqueue(new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:H\r\n'));
        await flushMicrotasks();
        expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);
        holder.controller?.enqueue(new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:L\r\n'));
        await flushMicrotasks();

        // Free the port; next periodic recheck binds busyPort and delivers HTTP callback rings.
        await new Promise<void>((resolve) => blocker.close(() => resolve()));
        const steps = Math.ceil(CALLBACK_RECHECK_INTERVAL_MS / HEALTH_POLL_INTERVAL_MS) + 1;
        for (let i = 0; i < steps; i++) {
          ctx.advance(HEALTH_POLL_INTERVAL_MS);
          await flushMicrotasks();
        }
        await hub.waitForPort(busyPort);
        await flushMicrotasks();

        expect(hub.activeServerCount()).toBe(1);
        const bellUrl = `http://127.0.0.1:${busyPort}/doorbird/${TOKEN_A}/doorbell/1`;
        expect(Object.values(station.favorites).some((f) => f.value === bellUrl)).toBe(true);
        expect((await fetch(bellUrl)).status).toBe(204);
        expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(2);
      } finally {
        await inst.stop();
      }
      expect(hub.activeServerCount()).toBe(0);
    } finally {
      blocker.close();
      await unregA();
      await unregB();
    }
  });
});

describe('doorbird actions (unescaped @, guarded body reads, no retries) and stills', () => {
  it('sends @ unescaped in r=ghch1@1, answers not_confirmed on broken/truncated HTTP 200 body without throwing, and maps 204/423/RETURNCODE 0', async () => {
    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D2102V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      { match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor', stream },
      // Literal `@` in peripheral relay address!
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=ghch1@1',
        body: { BHA: { RETURNCODE: '1' } },
        once: true,
      },
      // Mid-body read failure after HTTP 200 -> must answer not_confirmed, never throw!
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=1',
        status: 200,
        brokenBody: new TypeError('terminated'),
        once: true,
      },
      // Truncated non-JSON body after HTTP 200 -> must answer not_confirmed!
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=1',
        status: 200,
        body: '{"BHA":',
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=2',
        status: 204,
        statusText: 'No Content',
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=2',
        status: 423,
        statusText: 'Locked',
        body: 'User locked',
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=2',
        body: { BHA: { RETURNCODE: '0', ERROR: { MESSAGE: 'Relay busy' } } },
        once: true,
      },
    ]);

    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, recordEvents());

    // Literal `@` sent (never `%40`).
    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('ghch1@1'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(ctx.calls.some((c) => c.url.endsWith('open-door.cgi?r=ghch1@1'))).toBe(true);

    // Broken body after HTTP 200 -> not_confirmed, zero retries.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('1'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });

    // Truncated body after HTTP 200 -> not_confirmed, zero retries.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('1'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
    expect(ctx.calls.filter((c) => c.url.endsWith('open-door.cgi?r=1'))).toHaveLength(2);

    // 204 -> not_allowed, 423 -> refused with device words, RETURNCODE 0 -> refused with detail.
    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('2'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_allowed' });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('2'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'User locked' });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('2'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'Relay busy' });

    await inst.stop();
  });

  it('triggers IR light button via press (no synthetic on/off timer) and fetches camera stills', async () => {
    const jpegBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      { match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor', stream },
      {
        match: 'GET http://192.0.2.50/bha-api/light-on.cgi',
        body: { BHA: { RETURNCODE: '1' } },
      },
      {
        match: 'GET http://192.0.2.50/bha-api/image.cgi',
        bytes: jpegBytes,
        headers: { 'content-type': 'image/jpeg' },
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/image.cgi',
        status: 200,
        brokenBody: new TypeError('terminated'),
        once: true,
      },
    ]);

    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, recordEvents());

    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: IR_LIGHT_CAPABILITY_KEY,
          kind: 'button',
          action: { kind: 'press' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf('1ccae3001122', IR_LIGHT_CAPABILITY_KEY)?.on).toBeUndefined();

    const still = await inst.still?.('1ccae3001122', CAMERA_CAPABILITY_KEY);
    expect(still?.contentType).toBe('image/jpeg');
    expect(Array.from(still?.bytes ?? [])).toEqual(Array.from(jpegBytes));

    // Broken image.cgi body returns null without throwing.
    expect(await inst.still?.('1ccae3001122', CAMERA_CAPABILITY_KEY)).toBeNull();

    await inst.stop();
  });
});

describe('doorbird actions keep to their deadline', () => {
  it('sends no door command once its deadline passed or its signal fired, and lets the signal cut a request off', async () => {
    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      { match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor', stream },
      { match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=1', body: { BHA: { RETURNCODE: '1' } } },
      { match: 'GET http://192.0.2.50/bha-api/light-on.cgi', body: { BHA: { RETURNCODE: '1' } } },
    ]);
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, recordEvents());
    const open = (extra: { notAfter?: number; signal?: AbortSignal } = {}) =>
      inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('1'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
          ...extra,
        }),
      );
    const doorCalls = () => ctx.calls.filter((c) => c.url.includes('/open-door.cgi'));
    const notReached = { outcome: 'failed', errorCode: 'not_reached', detail: null };

    expect(await open({ notAfter: ctx.now() })).toEqual(notReached);
    const gaveUp = new AbortController();
    gaveUp.abort();
    expect(await open({ signal: gaveUp.signal })).toEqual(notReached);
    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: IR_LIGHT_CAPABILITY_KEY,
          kind: 'button',
          action: { kind: 'press' },
          notAfter: ctx.now() - 1,
        }),
      ),
    ).toEqual(notReached);
    expect(doorCalls()).toHaveLength(0);
    expect(ctx.calls.filter((c) => c.url.includes('/light-on.cgi'))).toHaveLength(0);

    // In time, the request carries the action's signal: when the host gives up, a request still waiting ends.
    const live = new AbortController();
    expect(await open({ signal: live.signal })).toMatchObject({ outcome: 'done' });
    const sent = doorCalls()[0];
    expect(sent?.signal?.aborted).toBe(false);
    live.abort();
    expect(sent?.signal?.aborted).toBe(true);

    await inst.stop();
  });
});

describe('doorbird monitor.cgi buffer cap, dead-stream recovery, and broken initial info.cgi', () => {
  it('caps unterminated line buffers and parses unnumbered vs numbered doorbell lines accurately', () => {
    const parser = new MonitorStreamParser(64);
    expect(parser.push('A'.repeat(500))).toEqual([]);
    expect(parser.bufferedLength).toBeLessThanOrEqual(64);
    expect(
      parser.push('doorbell:H\r\n--ioboundary\r\n\r\ndoorbell:H\r\ndoorbell2:H\r\nmotionsensor:L\r\n'),
    ).toEqual([
      { kind: 'doorbell', param: null, active: true },
      { kind: 'doorbell', param: '2', active: true },
      { kind: 'motion', active: false },
    ]);
  });

  it('never throws on a broken first info.cgi body, recovers with backoff, and replaces dead monitor streams', async () => {
    let firstStreamCancelled = false;
    const hungStream = new ReadableStream<Uint8Array>({
      start() {},
      cancel() {
        firstStreamCancelled = true;
      },
    });
    const holder2: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const recoveredStream = new ReadableStream<Uint8Array>({
      start(c) {
        holder2.controller = c;
      },
    });

    const ctx = makeDoorBirdContext([
      // First info.cgi returns 200 OK then breaks mid-body -> start() must NOT throw!
      {
        match: 'GET http://192.0.2.50/bha-api/info.cgi',
        status: 200,
        brokenBody: new TypeError('terminated'),
        once: true,
      },
      // Recovery info.cgi succeeds, then later fails, then recovers again.
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V, once: true },
      {
        match: 'GET http://192.0.2.50/bha-api/info.cgi',
        error: new TypeError('fetch failed'),
        once: true,
      },
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        stream: hungStream,
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        stream: recoveredStream,
      },
    ]);

    const ev = recordEvents();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, ev);
    expect(ev.healths).toEqual([false]);

    // Backoff poll succeeds -> healthy and opens first (hung) monitor stream.
    ctx.advance(HEALTH_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([false, true]);
    expect(firstStreamCancelled).toBe(false);

    // Health poll fails -> aborts hung monitor stream immediately.
    ctx.advance(HEALTH_POLL_INTERVAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([false, true, false]);
    expect(firstStreamCancelled).toBe(true);

    // Recovery opens replacement stream and delivers events.
    ctx.advance(HEALTH_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([false, true, false, true]);
    holder2.controller?.enqueue(new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);

    // Abort cleanly stops everything.
    ctx.abort();
    await flushMicrotasks();
    expect(
      await inst.act(
        actionRequest({
          deviceKey: '1ccae3001122',
          capabilityKey: relayCapabilityKey('1'),
          kind: 'button',
          action: { kind: 'door', command: 'open' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: null });
  });

  it('reconnects monitor.cgi after EOF and backs off on 509 busy', async () => {
    const closingStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:H\r\n'));
        controller.close();
      },
    });
    const steadyStream = new ReadableStream<Uint8Array>({ start() {} });

    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        stream: closingStream,
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        status: 509,
        statusText: 'Bandwidth Limit Exceeded',
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        stream: steadyStream,
      },
    ]);

    const ev = recordEvents();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, ev);
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);

    ctx.advance(MONITOR_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(2);
    expect(ev.healths).toEqual([true]);

    ctx.advance(MONITOR_BUSY_BACKOFF_MS);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(3);

    await inst.stop();
  });
});
