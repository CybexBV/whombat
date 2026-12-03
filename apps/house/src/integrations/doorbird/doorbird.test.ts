import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyCapability, HOUSE_NAME_KEYS, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from '../index.js';
import type { IntegrationContext } from '../integration.js';
import { type FakeNetwork, fakeContext, recordEvents } from '../testing.js';
import { parseCallbackPath, startCallbackServer } from './callback-server.js';
import {
  doorbellFavoriteTitle,
  instanceFavoriteTag,
  MonitorStreamParser,
  motionFavoriteTitle,
} from './client.js';
import { collectUdpBroadcasts, parseMdnsService, parseUdpPacket, type UdpPacketInfo } from './discovery.js';
import { createDoorBirdIntegration, doorbird } from './index.js';
import {
  CAMERA_CAPABILITY_KEY,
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
  MOTION_CALLBACK_CLEAR_MS,
} from './types.js';

interface RecordedDoorBirdReply {
  match: string | RegExp;
  status?: number;
  statusText?: string;
  body?: unknown;
  bytes?: Uint8Array;
  stream?: ReadableStream<Uint8Array>;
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
      const call: RecordedCall = { method, url, body, headers };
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
  port: 80,
  username: 'abcdef0001',
  password: 'example-secret-password',
  mac: '1ccae3001122',
  deviceType: 'DoorBird D1101V',
  firmware: '000142',
  relays: ['1', 'ghch1@1'],
  doorbellParams: ['1'],
  callbackToken: TOKEN_A,
});

async function flushMicrotasks(turns = 40): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

/**
 * Simulates a real DoorBird station's favorites & schedules store, including the documented rev 0.36
 * constraint that only one `http` output can occupy a schedule entry (writing a second overwrites or
 * drops the earlier one, unless `mode` simulates a misbehaving station for read-back tests).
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
    scheduleReadBackMutator?: (schedules: Record<string, unknown>[]) => Record<string, unknown>[];
  }): DoorBirdTestContext;
}

function createSimulatedStation(
  initial: {
    info?: unknown;
    favorites?: Record<string, { title: string; value: string }>;
    schedules?: Record<string, unknown>[];
    emptySchedulesReturn204?: boolean;
  } = {},
): SimulatedStation {
  const info = initial.info ?? SAMPLE_INFO_D1101V;
  const favorites: Record<string, { title: string; value: string }> = structuredClone(
    initial.favorites ?? {},
  );
  const schedules: Record<string, unknown>[] = structuredClone(initial.schedules ?? []);
  let schedulePostCount = 0;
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
          { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: info },
          {
            match: /^GET http:\/\/192\.0\.2\.50\/bha-api\/favorites\.cgi\?action=save/,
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
            match: /^GET http:\/\/192\.0\.2\.50\/bha-api\/favorites\.cgi\?action=remove/,
            body: { BHA: { RETURNCODE: '1' } },
            onCall(call) {
              const id = new URL(call.url).searchParams.get('id');
              if (id) delete favorites[id];
            },
          },
          {
            match: 'POST http://192.0.2.50/bha-api/schedule.cgi',
            status: options.schedulePostStatus ?? 200,
            body: options.schedulePostStatus ? '' : { BHA: { RETURNCODE: '1' } },
            onCall(call) {
              if (options.schedulePostStatus && options.schedulePostStatus !== 200) return;
              schedulePostCount += 1;
              const next = JSON.parse(call.body ?? '{}') as {
                input: string;
                param?: string;
                output: { event: string }[];
              };
              // Enforce DoorBird's one-HTTP-output-per-slot constraint: keep only the last http output.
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
            match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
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
        if (method === 'GET' && url === 'http://192.0.2.50/bha-api/favorites.cgi') {
          ctx.calls.push({ method, url, body: null, headers: {} });
          return new Response(JSON.stringify({ http: structuredClone(favorites) }), {
            status: 200,
          });
        }
        if (method === 'GET' && url === 'http://192.0.2.50/bha-api/schedule.cgi') {
          ctx.calls.push({ method, url, body: null, headers: {} });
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
  it('registers in INTEGRATIONS with HTTP-only homePorts and declared discovery/listener needs', () => {
    expect(INTEGRATIONS.some((i) => i.id === 'doorbird')).toBe(true);
    expect(doorbird.id).toBe('doorbird');
    expect(doorbird.sharing).toBe('shared');
    expect(doorbird.configVersion).toBe(1);
    expect(doorbird.network.mdns).toEqual(['_axis-video._tcp']);
    expect(doorbird.network.udpListen).toEqual([{ port: 6524 }, { port: 35344 }]);
    expect(doorbird.network.homePorts).toEqual([80]);
    expect(doorbird.network.listenerPorts).toBe(1);
  });

  it('uses valid HouseTextKey entries documented in TEXT.md and accurate attribution in NOTICE.md', () => {
    const textMd = readFileSync(join(import.meta.dirname, 'TEXT.md'), 'utf8');
    expect(doorbird.textKeys.length).toBeGreaterThan(0);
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

describe('doorbird discovery (mDNS observed OUI + documented UDP 6524/35344)', () => {
  it('normalizes mDNS macaddress (with colons/uppercase) to match info.cgi MAC key and ignores Axis cameras', () => {
    const withColons = parseMdnsService({
      name: 'DoorBird - 1CCAE3001122',
      host: 'doorbird-1122.local',
      addresses: ['169.254.10.2', '192.0.2.50'],
      port: 80,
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

    // Also normalizes MAC from instance name when TXT lacks macaddress.
    const fromName = parseMdnsService({
      name: 'DoorBird - 1CCAE3001122',
      host: 'doorbird-1122.local',
      addresses: ['192.0.2.50'],
      port: 80,
      txt: {},
    });
    expect(fromName?.key).toBe('1ccae3001122');

    const axisCamera = parseMdnsService({
      name: 'AXIS M3046-V - ACCC8E123456',
      host: 'axis-cam.local',
      addresses: ['192.0.2.99'],
      port: 80,
      txt: { macaddress: 'ACCC8E123456' },
    });
    expect(axisCamera).toBeNull();
  });

  it('parses only documented DE AD BE v1/v2 UDP event packets and rejects unconfirmed keep-alive text', () => {
    const v1Packet = new Uint8Array(64);
    v1Packet.set([0xde, 0xad, 0xbe, 0x01], 0);
    expect(parseUdpPacket(v1Packet, '192.0.2.53')).toEqual({
      kind: 'event',
      version: 1,
      host: '192.0.2.53',
    });

    const v2Packet = new Uint8Array(64);
    v2Packet.set([0xde, 0xad, 0xbe, 0x02], 0);
    expect(parseUdpPacket(v2Packet, '192.0.2.54')).toEqual({
      kind: 'event',
      version: 2,
      host: '192.0.2.54',
    });

    // Undocumented plaintext keep-alive formats are rejected.
    expect(parseUdpPacket(Buffer.from(':abcdef:1700000100\n'), '192.0.2.51')).toBeNull();
    expect(parseUdpPacket(Buffer.from('270:GHIJ12:1700000200'), '192.0.2.52')).toBeNull();
    expect(parseUdpPacket(Buffer.from('unrelated broadcast'), '192.0.2.55')).toBeNull();
  });

  it('merges mDNS and UDP discoveries and deduplicates stations by normalized MAC and IP', async () => {
    const udpPackets: UdpPacketInfo[] = [
      // Same IP as mDNS station: deduplicates to the normalized MAC key.
      {
        data: new Uint8Array([0xde, 0xad, 0xbe, 0x02, ...new Array<number>(20).fill(0)]),
        address: '192.0.2.50',
        port: 6524,
      },
      // Station seen only via documented UDP event broadcast on both ports.
      {
        data: new Uint8Array([0xde, 0xad, 0xbe, 0x02, ...new Array<number>(20).fill(0)]),
        address: '192.0.2.60',
        port: 35344,
      },
      {
        data: new Uint8Array([0xde, 0xad, 0xbe, 0x02, ...new Array<number>(20).fill(0)]),
        address: '192.0.2.60',
        port: 6524,
      },
    ];

    const integration = createDoorBirdIntegration({
      discover: {
        collectUdp: async () => udpPackets,
      },
    });

    const ctx = makeDoorBirdContext([], {
      network: {
        mdns: {
          '_axis-video._tcp': [
            {
              name: 'DoorBird Front',
              host: 'doorbird.local',
              addresses: ['192.0.2.50'],
              port: 80,
              txt: { macaddress: '1C:CA:E3:00:11:22' },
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

    const found = await integration.discover?.(ctx);
    expect(found).toHaveLength(2);
    expect(found?.map((f) => ({ key: f.key, host: f.host }))).toEqual([
      { key: '1ccae3001122', host: '192.0.2.50' },
      { key: '192.0.2.60:80', host: '192.0.2.60' },
    ]);
  });

  it('closes real passive UDP discovery sockets cleanly when ctx.signal aborts', async () => {
    const ctx = makeDoorBirdContext();
    const pending = collectUdpBroadcasts(ctx, 5000, [0]);
    await flushMicrotasks();
    ctx.abort();
    const packets = await pending;
    expect(packets).toEqual([]);
  });
});

describe('doorbird setup (PRIMARY_MAC_ADDR, HTTP-only, 423 lockout, refusals)', () => {
  const integration = createDoorBirdIntegration({
    generateToken: () => TOKEN_A,
  });

  it('prefers PRIMARY_MAC_ADDR over WIFI_MAC_ADDR and matches mDNS discovery key', async () => {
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
        port: 80,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(first.kind).toBe('step');
    if (first.kind !== 'step') throw new Error('expected step');
    const parsedStep = HouseSetupStep.parse(first.step);
    expect(parsedStep.kind).toBe('form');
    if (parsedStep.kind !== 'form') throw new Error('expected form');
    expect(parsedStep.fields.find((f) => f.key === 'host')?.value).toBe('192.0.2.50');
    expect(parsedStep.fields.find((f) => f.key === 'password')?.value).toBeUndefined();

    const done = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: {
        host: '192.0.2.50',
        username: 'abcdef0001',
        password: 'example-secret-password',
        port: 80,
      },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') throw new Error('expected done');

    // Uses PRIMARY_MAC_ADDR (1ccae3001122), NOT WIFI_MAC_ADDR (1ccae3009999).
    expect(done.uniqueKey).toBe('1ccae3001122');
    const cfg = DoorBirdConfigSchema.parse(done.config);
    expect(cfg.mac).toBe('1ccae3001122');

    // Credentials travel in Authorization Basic header, never in the URL query string.
    const infoCall = ctx.calls[0];
    expect(infoCall?.url).toBe('http://192.0.2.50/bha-api/info.cgi');
    expect(infoCall?.headers.authorization).toBe(
      `Basic ${Buffer.from('abcdef0001:example-secret-password').toString('base64')}`,
    );
  });

  it('falls back to WIFI_MAC_ADDR when PRIMARY_MAC_ADDR is absent and supports custom HTTP ports', async () => {
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.70:8080/bha-api/info.cgi', body: SAMPLE_INFO_WIFI_ONLY },
      {
        match: 'GET http://192.0.2.70:8080/bha-api/schedule.cgi',
        body: [
          { input: 'doorbell', param: '1', output: [] },
          { input: 'doorbell', param: '2', output: [] },
        ],
      },
    ]);

    const first = await integration.beginSetup(ctx, {
      found: null,
      host: 'http://192.0.2.70:8080',
    });
    if (first.kind !== 'step') throw new Error('expected step');

    const done = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: {
        host: '192.0.2.70',
        username: 'abcdef0002',
        password: 'pw',
        port: 8080,
      },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') throw new Error('expected done');
    expect(done.uniqueKey).toBe('1ccae3005566');
    const cfg = DoorBirdConfigSchema.parse(done.config);
    expect(cfg.port).toBe(8080);
    expect(cfg.doorbellParams).toEqual(['1', '2']);
  });

  it('explicitly refuses https:// URLs without sending a request (never silent not_reached)', async () => {
    const ctx = makeDoorBirdContext();
    const first = await integration.beginSetup(ctx, { found: null, host: 'https://192.0.2.50' });
    if (first.kind !== 'step') throw new Error('expected step');

    const res = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: {
        host: 'https://192.0.2.50:443',
        username: 'abcdef0001',
        password: 'pw',
        port: 443,
      },
    });
    expect(res.kind).toBe('error');
    if (res.kind !== 'error') throw new Error('expected error');
    expect(res.errorCode).toBe('refused');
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
      values: {
        host: '192.0.2.50',
        username: 'abcdef0001',
        password: 'wrong-password',
        port: 80,
      },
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
      name: '204 No Content (missing API-Operator rights)',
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
      name: 'Non-DoorBird HTML response',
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
      values: {
        host: '192.0.2.50',
        username: 'abcdef0001',
        password: 'wrong-password',
        port: 80,
      },
    });
    expect(res.kind).toBe('error');
    if (res.kind !== 'error') throw new Error('expected error');
    expect(res.errorCode).toBe(expectedCode);
    expect(res.step?.kind).toBe('form');
    if (res.step?.kind === 'form') {
      expect(res.step.fields.find((f) => f.key === 'host')?.value).toBe('192.0.2.50');
      expect(res.step.fields.find((f) => f.key === 'username')?.value).toBe('abcdef0001');
      expect(res.step.fields.find((f) => f.key === 'password')?.value).toBeUndefined();
    }
  });

  it('rejects invalid form inputs without sending HTTP requests', async () => {
    const ctx = makeDoorBirdContext();
    const first = await integration.beginSetup(ctx, { found: null, host: null });
    if (first.kind !== 'step') throw new Error('expected step');

    for (const values of [
      { host: 'http://user:pass@192.0.2.50', username: 'u', password: 'p', port: 80 },
      { host: '192.0.2.50/evil', username: 'u', password: 'p', port: 80 },
      { host: '192.0.2.50', username: '', password: 'p', port: 80 },
      { host: '192.0.2.50', username: 'u', password: 'p', port: 70000 },
    ]) {
      const res = await integration.continueSetup(ctx, first.state, { kind: 'form', values });
      expect(res.kind).toBe('error');
      if (res.kind === 'error') expect(res.errorCode).toBe('failed');
    }
    expect(ctx.calls).toHaveLength(0);
  });
});

describe('doorbird capability mapping (HA bridge parity & shared HOUSE_NAME_KEYS)', () => {
  it('maps relays and IR light as buttons, sets matter: true only on doorbell/motion/camera, and uses meta.nameKey from HOUSE_NAME_KEYS', async () => {
    const station = createSimulatedStation({ info: SAMPLE_INFO_D2102V });
    const ctx = station.makeContext();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, recordEvents());

    const dev = inst.devices()[0];
    if (!dev) throw new Error('expected device');
    expect(dev.key).toBe('1ccae3001122');
    expect(dev.model).toBe('DoorBird D2102V');

    const doorbell = dev.capabilities.find((c) => c.key === 'doorbell');
    const motion = dev.capabilities.find((c) => c.key === MOTION_CAPABILITY_KEY);
    const camera = dev.capabilities.find((c) => c.key === CAMERA_CAPABILITY_KEY);
    const relay1 = dev.capabilities.find((c) => c.key === relayCapabilityKey('1'));
    const relay2 = dev.capabilities.find((c) => c.key === relayCapabilityKey('2'));
    const relayExt = dev.capabilities.find((c) => c.key === relayCapabilityKey('ghch1@1'));
    const irLight = dev.capabilities.find((c) => c.key === IR_LIGHT_CAPABILITY_KEY);
    if (!doorbell || !motion || !camera || !relay1 || !relay2 || !relayExt || !irLight) {
      throw new Error('expected all capabilities');
    }

    // Relays and IR light are `button` capabilities matching the HA bridge.
    expect(doorbell.kind).toBe('button');
    expect(motion.kind).toBe('binary');
    expect(camera.kind).toBe('camera');
    expect(relay1.kind).toBe('button');
    expect(relay2.kind).toBe('button');
    expect(relayExt.kind).toBe('button');
    expect(irLight.kind).toBe('button');

    // `matter: true` ONLY on doorbell, motion, and camera.
    expect(doorbell.meta.matter).toBe(true);
    expect(motion.meta.matter).toBe(true);
    expect(camera.meta.matter).toBe(true);
    expect(relay1.meta.matter).toBe(false);
    expect(relay2.meta.matter).toBe(false);
    expect(relayExt.meta.matter).toBe(false);
    expect(irLight.meta.matter).toBe(false);

    // Shared `meta.nameKey` from HOUSE_NAME_KEYS (with `meta.nameNumber` on numbered relays).
    expect(doorbell.meta.nameKey).toBe('doorbell');
    expect(motion.meta.nameKey).toBe('motion');
    expect(camera.meta.nameKey).toBe('camera');
    expect(relay1.meta.nameKey).toBe('relay');
    expect(relay1.meta.nameNumber).toBe(1);
    expect(relay2.meta.nameKey).toBe('relay');
    expect(relay2.meta.nameNumber).toBe(2);
    // Peripheral controller relay keeps the station's own identifier without losing it to a generic nameKey.
    expect(relayExt.meta.nameKey).toBeUndefined();
    expect(relayExt.name).toContain('ghch1@1');
    expect(irLight.meta.nameKey).toBe('ir_light');

    // Relays stay gated behind `doors` with `doorKind: 'pulse'` in core classification.
    for (const relay of [relay1, relay2, relayExt]) {
      expect(relay.meta).toMatchObject({ deviceClass: 'door', doorKind: 'pulse' });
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
});

describe('doorbird callback server hardening (bad percent-encoding & station-IP restriction)', () => {
  it('returns null on malformed percent-encoding instead of throwing URIError', () => {
    expect(parseCallbackPath(`/doorbird/${TOKEN_A}/doorbell/%E0`, TOKEN_A)).toBeNull();
    expect(parseCallbackPath(`/doorbird/${TOKEN_A}/doorbell/%ZZ`, TOKEN_A)).toBeNull();
    expect(parseCallbackPath(`/doorbird/${TOKEN_A}/doorbell/1`, TOKEN_A)).toEqual({
      kind: 'doorbell',
      param: '1',
    });
  });

  it('handles malformed %E0 over HTTP without crashing and rejects callbacks from non-station IPs', async () => {
    const received: unknown[] = [];

    // Server configured for station 192.0.2.50 rejects loopback caller (127.0.0.1) with 403.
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
      const spoofed = await fetch(restricted.urlForMotion());
      expect(spoofed.status).toBe(403);
      expect(received).toHaveLength(0);
    } finally {
      await restricted.close();
    }

    // Server configured for station 127.0.0.1 accepts valid requests, returns 404 on %E0 without crashing.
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
      const badEncoding = await fetch(`http://127.0.0.1:${allowed.port}/doorbird/${TOKEN_A}/doorbell/%E0`);
      expect(badEncoding.status).toBe(404);

      const badToken = await fetch(`http://127.0.0.1:${allowed.port}/doorbird/wrong/motion`);
      expect(badToken.status).toBe(404);

      const badMethod = await fetch(allowed.urlForMotion(), { method: 'DELETE' });
      expect(badMethod.status).toBe(405);

      // Server is still alive after %E0 and delivers valid events cleanly.
      const okRing = await fetch(allowed.urlForDoorbell('1'));
      expect(okRing.status).toBe(204);
      const okMotion = await fetch(allowed.urlForMotion());
      expect(okMotion.status).toBe(204);
      expect(received).toEqual([{ kind: 'doorbell', param: '1' }, { kind: 'motion' }]);
    } finally {
      await allowed.close();
    }
  });
});

describe('doorbird schedule slot sharing, read-back verification, localAddress gating, and removal', () => {
  it('uses monitor.cgi and writes nothing to favorites/schedule when Home Assistant holds both HTTP slots', async () => {
    const station = createSimulatedStation({
      favorites: {
        '0': { title: 'Home Assistant (ring)', value: 'http://192.0.2.10:8123/api/doorbird/ring' },
        '1': {
          title: 'Home Assistant (motion)',
          value: 'http://192.0.2.10:8123/api/doorbird/motion',
        },
      },
      schedules: [
        {
          input: 'doorbell',
          param: '1',
          output: [
            {
              enabled: '1',
              event: 'http',
              param: '0',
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
              event: 'http',
              param: '1',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
      ],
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

    // Never steals HA's slots: zero favorite writes, zero schedule writes, no callback server, uses monitor.cgi.
    expect(callbackServerStarted).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('action=save'))).toBe(false);
    expect(ctx.calls.some((c) => c.method === 'POST' && c.url.includes('schedule.cgi'))).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);
    expect(Object.keys(station.favorites)).toEqual(['0', '1']);

    await inst.stop();
  });

  it('registers only the free motion slot when Home Assistant holds doorbell, and falls back to monitor.cgi for doorbell', async () => {
    const holder: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        holder.controller = c;
      },
    });

    const station = createSimulatedStation({
      favorites: {
        '0': { title: 'Home Assistant (ring)', value: 'http://192.0.2.10:8123/api/doorbird/ring' },
      },
      schedules: [
        {
          input: 'doorbell',
          param: '1',
          output: [
            {
              enabled: '1',
              event: 'http',
              param: '0',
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

    // Only motion favorite created; doorbell schedule untouched; monitor.cgi runs for doorbell.
    expect(Object.keys(station.favorites)).toEqual(['0', '1']);
    expect(station.favorites['1']?.title).toBe(motionFavoriteTitle(TOKEN_A));
    const doorbellOutputs = (
      station.schedules.find((s) => s.input === 'doorbell') as { output: { param: string }[] }
    ).output;
    expect(doorbellOutputs.map((o) => o.param)).toEqual(['0']);
    expect(ctx.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);

    // Monitor stream delivers doorbell rings without double-firing callback-covered motion.
    holder.controller?.enqueue(
      new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:H\r\n--ioboundary\r\n\r\nmotionsensor:H\r\n'),
    );
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);
    expect(ev.pressed.filter((e) => e.kind === 'motion')).toHaveLength(0);

    await inst.stop();
  });

  it('falls back to monitor.cgi when schedule read-back shows Whombat output missing or another output altered', async () => {
    // Case A: station silently drops Whombat's output on read-back.
    const stationDrop = createSimulatedStation();
    const ctxDrop = stationDrop.makeContext({
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      scheduleReadBackMutator: () => [],
    });
    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) =>
        startCallbackServer({ ...opts, bindHost: '127.0.0.1', allowedHost: '127.0.0.1' }),
    });

    const instDrop = await integration.start(ctxDrop, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();
    expect(ctxDrop.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);
    await instDrop.stop();

    // Case B: station keeps Whombat's output on read-back, but drops pre-existing `notify` output.
    const stationAlter = createSimulatedStation({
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
      ],
    });
    const ctxAlter = stationAlter.makeContext({
      listenerPorts: [0],
      localAddress: '127.0.0.1',
      scheduleReadBackMutator: (list) =>
        list.map((entry) => ({
          ...entry,
          output: (entry.output as { event: string }[]).filter((o) => o.event !== 'notify'),
        })),
    });

    const instAlter = await integration.start(ctxAlter, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();
    expect(ctxAlter.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);
    await instAlter.stop();
  });

  it('treats schedule.cgi 204 as empty (free slots), registers callbacks with token-tagged titles, reuses on restart, rechecks periodically, and isolates two Whombats', async () => {
    const station = createSimulatedStation({
      emptySchedulesReturn204: true,
      favorites: {
        // Another Whombat instance (TOKEN_B) already has an unscheduled favorite on the station.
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

    // 1. Fresh start with schedule.cgi returning 204 registers callbacks cleanly without overwriting TOKEN_B.
    const ctx1 = station.makeContext({ listenerPorts: [0], localAddress: '127.0.0.1' });
    const ev1 = recordEvents();
    const inst1 = await integration.start(ctx1, SAMPLE_CONFIG, ev1);

    expect(station.favorites['0']?.value).toContain(TOKEN_B);
    expect(station.favorites['1']?.title).toBe(doorbellFavoriteTitle(TOKEN_A, '1'));
    expect(station.favorites['2']?.title).toBe(motionFavoriteTitle(TOKEN_A));
    expect(station.favorites['1']?.title).toContain(instanceFavoriteTag(TOKEN_A));
    expect(ctx1.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(false);

    const doorbellUrl = station.favorites['1']?.value;
    const motionUrl = station.favorites['2']?.value;
    if (!doorbellUrl || !motionUrl) throw new Error('expected registered URLs');
    const boundPort = Number(new URL(doorbellUrl).port);

    // Callback delivery & motion 30s auto-clear.
    expect((await fetch(doorbellUrl)).status).toBe(204);
    expect(ev1.pressed.some((e) => e.capabilityKey === 'doorbell' && e.kind === 'ring')).toBe(true);
    expect((await fetch(motionUrl)).status).toBe(204);
    expect(inst1.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.value).toBe(true);
    ctx1.advance(MOTION_CALLBACK_CLEAR_MS);
    expect(inst1.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.value).toBe(false);

    // 2. Periodic URL recheck: someone edits Whombat's favorite URL in the DoorBird app -> recheck repairs it!
    station.favorites['2'] = {
      title: motionFavoriteTitle(TOKEN_A),
      value: `http://192.0.2.99:9999/doorbird/${TOKEN_A}/motion`,
    };
    const savesBeforeRecheck = ctx1.calls.filter((c) => c.url.includes('action=save')).length;
    ctx1.advance(CALLBACK_RECHECK_INTERVAL_MS);
    await flushMicrotasks();
    expect(ctx1.calls.filter((c) => c.url.includes('action=save')).length).toBeGreaterThan(
      savesBeforeRecheck,
    );
    expect(station.favorites['2']?.value).toBe(motionUrl);

    // Stop preserves favorites for restart reuse.
    await inst1.stop();
    expect(station.favorites['1']).toBeDefined();
    expect(station.favorites['2']).toBeDefined();

    // 3. Restart on same port reuses existing favorites with zero writes to favorites.cgi or schedule.cgi.
    const ctx2 = station.makeContext({ listenerPorts: [boundPort], localAddress: '127.0.0.1' });
    const inst2 = await integration.start(ctx2, SAMPLE_CONFIG, recordEvents());
    expect(ctx2.calls.some((c) => c.url.includes('action=save'))).toBe(false);
    expect(ctx2.calls.some((c) => c.method === 'POST' && c.url.includes('schedule.cgi'))).toBe(false);
    await inst2.stop();

    // 4. Removal deletes ONLY TOKEN_A's favorites and leaves TOKEN_B untouched.
    const ctxRemove = station.makeContext();
    await integration.remove?.(ctxRemove, SAMPLE_CONFIG);
    expect(Object.keys(station.favorites)).toEqual(['0']);
    expect(station.favorites['0']?.value).toContain(TOKEN_B);
  });

  it('never guesses localAddress from network interfaces: uses monitor.cgi when localAddress is absent', async () => {
    const station = createSimulatedStation();
    let serverStarted = false;
    const integration = createDoorBirdIntegration({
      startCallbackServer: async (opts) => {
        serverStarted = true;
        return startCallbackServer(opts);
      },
    });

    // listenerPorts is provided, but localAddress is omitted -> must not guess interfaces or register favorites.
    const ctx = station.makeContext({ listenerPorts: [45123] });
    const inst = await integration.start(ctx, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();

    expect(serverStarted).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('favorites.cgi'))).toBe(false);
    expect(ctx.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);
    await inst.stop();
  });

  it('never deletes a favorite during remove() if reading or updating schedule.cgi fails', async () => {
    const makeFavsAndSchedules = () => ({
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
              event: 'http',
              param: '2',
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
              event: 'http',
              param: '3',
              schedule: { weekdays: [{ from: '0', to: '604799' }] },
            },
          ],
        },
      ],
    });

    // Case A: GET schedule.cgi returns 500 -> ZERO favorites deleted.
    const stationGetFail = createSimulatedStation(makeFavsAndSchedules());
    const ctxGetFail = stationGetFail.makeContext({ scheduleGetStatus: 500 });
    await doorbird.remove?.(ctxGetFail, SAMPLE_CONFIG);
    expect(ctxGetFail.calls.some((c) => c.url.includes('action=remove'))).toBe(false);
    expect(Object.keys(stationGetFail.favorites)).toEqual(['2', '3']);

    // Case B: POST schedule.cgi fails for doorbell (fav 2) and succeeds for motion (fav 3) -> only fav 3 deleted.
    const data = makeFavsAndSchedules();
    const ctxPartial = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/favorites.cgi', body: { http: data.favorites } },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', body: data.schedules },
      {
        match: 'POST http://192.0.2.50/bha-api/schedule.cgi',
        status: 500,
        body: '',
        once: true,
      },
      {
        match: 'POST http://192.0.2.50/bha-api/schedule.cgi',
        status: 200,
        body: { BHA: { RETURNCODE: '1' } },
        once: true,
      },
      {
        match: /^GET http:\/\/192\.0\.2\.50\/bha-api\/favorites\.cgi\?action=remove/,
        body: { BHA: { RETURNCODE: '1' } },
      },
    ]);
    await doorbird.remove?.(ctxPartial, SAMPLE_CONFIG);
    const removedUrls = ctxPartial.calls.filter((c) => c.url.includes('action=remove')).map((c) => c.url);
    expect(removedUrls).toHaveLength(1);
    expect(removedUrls[0]).toContain('id=3');
    expect(removedUrls.some((u) => u.includes('id=2'))).toBe(false);
  });
});

describe('doorbird monitor.cgi streaming, buffer cap, and dead-stream recovery', () => {
  it('caps unterminated line buffers and resumes cleanly after oversized garbage', () => {
    const parser = new MonitorStreamParser(64);
    // Feed 500 bytes with no newline -> buffer stays strictly capped at 0 (discarding oversized line).
    expect(parser.push('A'.repeat(500))).toEqual([]);
    expect(parser.bufferedLength).toBeLessThanOrEqual(64);

    // Tail of the oversized line (even if it looks like doorbell:H) is discarded until the newline.
    expect(parser.push('doorbell:H\r\n--ioboundary\r\n\r\nmotionsensor:H\r\n')).toEqual([
      { kind: 'motion', active: true },
    ]);
  });

  it('aborts a hung monitor.cgi stream when health goes false and starts a fresh stream on recovery', async () => {
    let firstStreamCancelled = false;
    const hungFirstStream = new ReadableStream<Uint8Array>({
      start() {
        // Never enqueues or closes: simulates a dead half-open TCP stream.
      },
      cancel() {
        firstStreamCancelled = true;
      },
    });
    const holder2: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const recoveredSecondStream = new ReadableStream<Uint8Array>({
      start(c) {
        holder2.controller = c;
      },
    });

    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V, once: true },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        stream: hungFirstStream,
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/info.cgi',
        error: new TypeError('fetch failed'),
        once: true,
      },
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        stream: recoveredSecondStream,
      },
    ]);

    const ev = recordEvents();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, ev);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(1);
    expect(firstStreamCancelled).toBe(false);

    // Health poll fails -> dead stream is aborted immediately.
    ctx.advance(HEALTH_POLL_INTERVAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([true, false]);
    expect(firstStreamCancelled).toBe(true);

    // Next backoff poll succeeds -> station recovers and opens a brand-new monitor.cgi stream!
    ctx.advance(HEALTH_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([true, false, true]);
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(2);

    // Events arrive on the replacement stream.
    holder2.controller?.enqueue(new TextEncoder().encode('--ioboundary\r\n\r\ndoorbell:H\r\n'));
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);

    await inst.stop();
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

    ctx.advance(MONITOR_BUSY_BACKOFF_MS - 1);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(2);

    ctx.advance(1);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(3);

    await inst.stop();
  });
});

describe('doorbird actions (no-retry relays, IR light button, 423 lockout) and stills', () => {
  it('opens door relays once, never retries on timeout, and maps 204, 401, 423 and RETURNCODE 0', async () => {
    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D2102V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      { match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor', stream },
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=1',
        body: { BHA: { RETURNCODE: '1' } },
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=ghch1%401',
        error: Object.assign(new Error('timeout'), { name: 'TimeoutError' }),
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

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('1'),
        kind: 'button',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Timeout on peripheral relay: answers not_confirmed and NEVER resends.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('ghch1@1'),
        kind: 'button',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
    ctx.advance(30_000);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('r=ghch1%401'))).toHaveLength(1);

    // 204 -> not_allowed, 423 -> refused with device words, RETURNCODE 0 -> refused with detail.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('2'),
        kind: 'button',
        action: { kind: 'door', command: 'open' },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_allowed' });

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('2'),
        kind: 'button',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'User locked' });

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('2'),
        kind: 'button',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'Relay busy' });

    // Unsupported door command, read-only capability, unknown entity.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('1'),
        kind: 'button',
        action: { kind: 'door', command: 'close' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: 'doorbell',
        kind: 'button',
        action: { kind: 'press' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: 'relay:99',
        kind: 'button',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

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
        status: 204,
        once: true,
      },
    ]);

    const ev = recordEvents();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, ev);

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: IR_LIGHT_CAPABILITY_KEY,
        kind: 'button',
        action: { kind: 'press' },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    const irState = inst.stateOf('1ccae3001122', IR_LIGHT_CAPABILITY_KEY);
    expect(irState?.lastPressedAt).toBeTruthy();
    expect(irState?.on).toBeUndefined();

    // No synthetic 3-minute off timer fires later.
    const irStatesBefore = ev.states.filter((s) => s.capabilityKey === IR_LIGHT_CAPABILITY_KEY).length;
    ctx.advance(200_000);
    expect(ev.states.filter((s) => s.capabilityKey === IR_LIGHT_CAPABILITY_KEY)).toHaveLength(irStatesBefore);

    // Camera still succeeds with JPEG bytes, then returns null on 204 or unknown capability.
    const still = await inst.still?.('1ccae3001122', CAMERA_CAPABILITY_KEY);
    expect(still?.contentType).toBe('image/jpeg');
    expect(Array.from(still?.bytes ?? [])).toEqual(Array.from(jpegBytes));

    expect(await inst.still?.('1ccae3001122', CAMERA_CAPABILITY_KEY)).toBeNull();
    expect(await inst.still?.('1ccae3001122', 'wrong')).toBeNull();

    await inst.stop();
  });
});

describe('doorbird health outages, recovery, and stop', () => {
  it('starts cleanly offline, recovers with backoff, and stops all timers on abort', async () => {
    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ctx = makeDoorBirdContext([
      {
        match: 'GET http://192.0.2.50/bha-api/info.cgi',
        error: new TypeError('fetch failed'),
        once: true,
      },
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      { match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor', stream },
    ]);

    const ev = recordEvents();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, ev);
    expect(ev.healths).toEqual([false]);
    expect(inst.stateOf('1ccae3001122', CAMERA_CAPABILITY_KEY)?.available).toBe(false);

    ctx.advance(HEALTH_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([false, true]);
    expect(inst.stateOf('1ccae3001122', CAMERA_CAPABILITY_KEY)?.available).toBe(true);

    const callsAtAbort = ctx.calls.length;
    ctx.abort();
    await flushMicrotasks();
    ctx.advance(HEALTH_POLL_INTERVAL_MS * 3);
    await flushMicrotasks();
    expect(ctx.calls.length).toBe(callsAtAbort);

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('1'),
        kind: 'button',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: null });
  });
});
