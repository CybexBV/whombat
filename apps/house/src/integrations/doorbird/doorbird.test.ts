import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { classifyCapability, HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { INTEGRATIONS } from '../index.js';
import type { IntegrationContext } from '../integration.js';
import { type FakeNetwork, fakeContext, recordEvents } from '../testing.js';
import { startCallbackServer } from './callback-server.js';
import { MonitorStreamParser } from './client.js';
import { collectUdpBroadcasts, parseMdnsService, parseUdpPacket, type UdpPacketInfo } from './discovery.js';
import { createDoorBirdIntegration, doorbird } from './index.js';
import {
  CAMERA_CAPABILITY_KEY,
  IR_LIGHT_CAPABILITY_KEY,
  MOTION_CAPABILITY_KEY,
  relayCapabilityKey,
} from './model.js';
import {
  type DoorBirdConfig,
  DoorBirdConfigSchema,
  HEALTH_BACKOFF_INITIAL_MS,
  HEALTH_POLL_INTERVAL_MS,
  IR_LIGHT_AUTO_OFF_MS,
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
        WIFI_MAC_ADDR: '1CCAE3001122',
        RELAYS: ['1'],
        'DEVICE-TYPE': 'DoorBird D1101V',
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
        WIFI_MAC_ADDR: '1CCAE3003344',
        RELAYS: ['1', '2', 'ghch1@1'],
        'DEVICE-TYPE': 'DoorBird D2102V',
      },
    ],
  },
};

const SAMPLE_CONFIG: DoorBirdConfig = DoorBirdConfigSchema.parse({
  host: '192.0.2.50',
  port: 80,
  scheme: 'http',
  username: 'abcdef0001',
  password: 'example-secret-password',
  mac: '1ccae3001122',
  deviceType: 'DoorBird D1101V',
  firmware: '000142',
  relays: ['1', 'ghch1@1'],
  doorbellParams: ['1'],
  callbackToken: '0123456789abcdef0123456789abcdef',
});

async function flushMicrotasks(turns = 10): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

describe('doorbird integration contract and copy keys', () => {
  it('registers in INTEGRATIONS with declared network needs and shared mode', () => {
    expect(INTEGRATIONS.some((i) => i.id === 'doorbird')).toBe(true);
    expect(doorbird.id).toBe('doorbird');
    expect(doorbird.sharing).toBe('shared');
    expect(doorbird.configVersion).toBe(1);
    expect(doorbird.network.mdns).toEqual(['_axis-video._tcp']);
    expect(doorbird.network.udpListen).toEqual([{ port: 6524 }, { port: 35344 }]);
    expect(doorbird.network.homePorts).toEqual([80, 443]);
    expect(doorbird.network.listenerPorts).toBe(1);
  });

  it('uses valid HouseTextKey entries documented in TEXT.md', () => {
    const textMd = readFileSync(join(import.meta.dirname, 'TEXT.md'), 'utf8');
    expect(doorbird.textKeys.length).toBeGreaterThan(0);
    for (const key of doorbird.textKeys) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
      expect(textMd).toContain(`\`${key}\``);
    }
  });
});

describe('doorbird discovery', () => {
  it('filters _axis-video._tcp mDNS services to DoorBird OUI and ignores Axis cameras', () => {
    const doorbirdSvc = parseMdnsService({
      name: 'DoorBird - 1CCAE3001122',
      host: 'doorbird-1122.local',
      addresses: ['169.254.10.2', '192.0.2.50'],
      port: 80,
      txt: { macaddress: '1CCAE3001122', model: 'DoorBird D1101V' },
    });
    expect(doorbirdSvc).toEqual({
      integration: 'doorbird',
      key: '1ccae3001122',
      name: 'DoorBird - 1CCAE3001122',
      model: 'DoorBird D1101V',
      host: '192.0.2.50',
      port: 80,
      alreadySetUp: false,
    });

    const axisCamera = parseMdnsService({
      name: 'AXIS M3046-V - ACCC8E123456',
      host: 'axis-cam.local',
      addresses: ['192.0.2.99'],
      port: 80,
      txt: { macaddress: 'ACCC8E123456' },
    });
    expect(axisCamera).toBeNull();
  });

  it('parses plaintext keep-alive and encrypted UDP broadcast packets on 6524/35344', () => {
    expect(parseUdpPacket(Buffer.from(':abcdef:1700000100\n'), '192.0.2.51')).toEqual({
      kind: 'keepalive',
      intercomId: 'abcdef',
      timestamp: 1700000100,
      host: '192.0.2.51',
    });

    expect(parseUdpPacket(Buffer.from('270:GHIJ12:1700000200'), '192.0.2.52')).toEqual({
      kind: 'keepalive',
      intercomId: 'ghij12',
      timestamp: 1700000200,
      host: '192.0.2.52',
    });

    const v2Packet = new Uint8Array(64);
    v2Packet.set([0xde, 0xad, 0xbe, 0x02], 0);
    expect(parseUdpPacket(v2Packet, '192.0.2.53')).toEqual({
      kind: 'event',
      version: 2,
      host: '192.0.2.53',
    });

    const paddedV1 = new Uint8Array(64);
    paddedV1.set([0x00, 0x00, 0x00, 0x00, 0xde, 0xad, 0xbe, 0x01], 0);
    expect(parseUdpPacket(paddedV1, '192.0.2.54')).toEqual({
      kind: 'event',
      version: 1,
      host: '192.0.2.54',
    });

    expect(parseUdpPacket(Buffer.from('unrelated broadcast'), '192.0.2.55')).toBeNull();
  });

  it('merges mDNS and UDP discoveries and deduplicates stations by MAC and IP', async () => {
    const udpPackets: UdpPacketInfo[] = [
      // Same IP as mDNS station: must deduplicate to the mDNS MAC key.
      { data: Buffer.from(':abc111:1700000100'), address: '192.0.2.50', port: 6524 },
      // Station seen only via UDP: encrypted event first, then keep-alive upgrades key to intercom id.
      {
        data: new Uint8Array([0xde, 0xad, 0xbe, 0x02, ...new Array<number>(20).fill(0)]),
        address: '192.0.2.60',
        port: 35344,
      },
      { data: Buffer.from('270:xyz999:1700000105'), address: '192.0.2.60', port: 6524 },
      // Duplicate keep-alive on second port.
      { data: Buffer.from(':xyz999:1700000112'), address: '192.0.2.60', port: 35344 },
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

    const found = await integration.discover?.(ctx);
    expect(found).toHaveLength(2);
    expect(found?.map((f) => ({ key: f.key, host: f.host }))).toEqual([
      { key: '1ccae3001122', host: '192.0.2.50' },
      { key: 'intercom:xyz999', host: '192.0.2.60' },
    ]);
  });

  it('closes real UDP discovery sockets cleanly when ctx.signal aborts', async () => {
    const ctx = makeDoorBirdContext();
    const pending = collectUdpBroadcasts(ctx, 5000, [0]);
    await flushMicrotasks();
    ctx.abort();
    const packets = await pending;
    expect(packets).toEqual([]);
  });
});

describe('doorbird setup', () => {
  const integration = createDoorBirdIntegration({
    generateToken: () => '0123456789abcdef0123456789abcdef',
  });

  it('sets up from a discovered device using Basic Auth and reads multi-button schedules', async () => {
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D2102V },
      {
        match: 'GET http://192.0.2.50/bha-api/schedule.cgi',
        body: [
          { input: 'doorbell', param: '1', output: [] },
          { input: 'doorbell', param: '2', output: [] },
          { input: 'motion', param: '', output: [] },
        ],
      },
    ]);

    const first = await integration.beginSetup(ctx, {
      found: {
        integration: 'doorbird',
        key: '1ccae3003344',
        name: 'DoorBird Gate',
        model: 'DoorBird D2102V',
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

    expect(done.uniqueKey).toBe('1ccae3003344');
    expect(done.title).toBe('DoorBird D2102V');
    const cfg = DoorBirdConfigSchema.parse(done.config);
    expect(cfg.relays).toEqual(['1', '2', 'ghch1@1']);
    expect(cfg.doorbellParams).toEqual(['1', '2']);

    // Credentials travel in Authorization Basic header, never in the URL query string.
    const infoCall = ctx.calls[0];
    expect(infoCall?.url).toBe('http://192.0.2.50/bha-api/info.cgi');
    expect(infoCall?.headers.authorization).toBe(
      `Basic ${Buffer.from('abcdef0001:example-secret-password').toString('base64')}`,
    );
  });

  it('sets up from a typed https URL with custom port', async () => {
    const ctx = makeDoorBirdContext([
      { match: 'GET https://192.0.2.70:8443/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET https://192.0.2.70:8443/bha-api/schedule.cgi', status: 204 },
    ]);

    const first = await integration.beginSetup(ctx, {
      found: null,
      host: 'https://192.0.2.70:8443',
    });
    expect(first.kind).toBe('step');
    if (first.kind !== 'step') throw new Error('expected step');

    const done = await integration.continueSetup(ctx, first.state, {
      kind: 'form',
      values: {
        host: '192.0.2.70',
        username: 'abcdef0002',
        password: 'pw',
        port: 8443,
      },
    });
    expect(done.kind).toBe('done');
    if (done.kind !== 'done') throw new Error('expected done');
    const cfg = DoorBirdConfigSchema.parse(done.config);
    expect(cfg.scheme).toBe('https');
    expect(cfg.port).toBe(8443);
    expect(cfg.doorbellParams).toEqual(['1']);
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
      // Never prefill a secret field on retry.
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

describe('doorbird device mapping, callbacks, Home Assistant sharing, and removal', () => {
  it('maps doorbell, motion, camera, door relays (gated by doors) and IR light, registers favorites preserving HA, and reuses them on restart', async () => {
    // Mutable simulated DoorBird state shared across first start, restart, and removal.
    const storedFavorites: Record<string, { title: string; value: string }> = {
      '0': {
        title: 'Home Assistant (front_ring)',
        value: 'http://192.0.2.10:8123/api/doorbird/front_ring?token=ha',
      },
      '1': {
        title: 'Home Assistant (front_motion)',
        value: 'http://192.0.2.10:8123/api/doorbird/front_motion?token=ha',
      },
    };
    let nextFavId = 2;
    const storedSchedules: Record<string, unknown>[] = [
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
            event: 'http',
            param: '1',
            schedule: { weekdays: [{ from: '0', to: '604799' }] },
          },
        ],
      },
    ];

    const makeStatefulReplies = (): RecordedDoorBirdReply[] => [
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D2102V },
      {
        match: 'GET http://192.0.2.50/bha-api/favorites.cgi',
        body: {},
        onCall() {},
      },
      {
        match: /^GET http:\/\/192\.0\.2\.50\/bha-api\/favorites\.cgi\?action=save/,
        body: { BHA: { RETURNCODE: '1' } },
        onCall(call) {
          const params = new URL(call.url).searchParams;
          const id = params.get('id') ?? String(nextFavId++);
          storedFavorites[id] = {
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
          if (id) delete storedFavorites[id];
        },
      },
      {
        match: 'GET http://192.0.2.50/bha-api/schedule.cgi',
        body: {},
      },
      {
        match: 'POST http://192.0.2.50/bha-api/schedule.cgi',
        body: { BHA: { RETURNCODE: '1' } },
        onCall(call) {
          const next = JSON.parse(call.body ?? '{}') as { input: string; param?: string };
          const idx = storedSchedules.findIndex(
            (e) => e.input === next.input && (e.param ?? '') === (next.param ?? ''),
          );
          if (idx >= 0) storedSchedules[idx] = next;
          else storedSchedules.push(next);
        },
      },
    ];

    const makeStatefulCtx = (port: number, localAddress = '127.0.0.1') => {
      const replies = makeStatefulReplies();
      const ctx = makeDoorBirdContext(replies, {
        listenerPorts: [port],
        localAddress,
      });
      // Serve live snapshots of storedFavorites / storedSchedules on GET.
      const origFetch = ctx.fetch;
      ctx.fetch = async (url, init) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'GET' && url === 'http://192.0.2.50/bha-api/favorites.cgi') {
          ctx.calls.push({ method, url, body: null, headers: {} });
          return new Response(JSON.stringify({ http: structuredClone(storedFavorites) }), {
            status: 200,
          });
        }
        if (method === 'GET' && url === 'http://192.0.2.50/bha-api/schedule.cgi') {
          ctx.calls.push({ method, url, body: null, headers: {} });
          return new Response(JSON.stringify(structuredClone(storedSchedules)), { status: 200 });
        }
        return origFetch(url, init);
      };
      return ctx;
    };

    const integration = createDoorBirdIntegration({
      startCallbackServer: (opts) => startCallbackServer({ ...opts, bindHost: '127.0.0.1' }),
    });

    // 1. First start: binds ephemeral loopback port 0, registers Whombat favorites and schedules.
    const ctx1 = makeStatefulCtx(0, '127.0.0.1');
    const ev1 = recordEvents();
    const inst1 = await integration.start(ctx1, SAMPLE_CONFIG, ev1);

    const devices = inst1.devices();
    expect(devices).toHaveLength(1);
    const dev = devices[0];
    if (!dev) throw new Error('expected device');
    expect(dev.key).toBe('1ccae3001122');
    expect(dev.model).toBe('DoorBird D2102V');

    // Verify all mapped capabilities and door classification.
    const relay1 = dev.capabilities.find((c) => c.key === relayCapabilityKey('1'));
    const relayExt = dev.capabilities.find((c) => c.key === relayCapabilityKey('ghch1@1'));
    if (!relay1 || !relayExt) throw new Error('expected relay capabilities');
    expect(relay1.kind).toBe('switch');
    expect(relay1.meta).toMatchObject({ deviceClass: 'door', doorKind: 'pulse' });
    expect(relayExt.meta).toMatchObject({ deviceClass: 'door', doorKind: 'pulse' });

    const relayClass = classifyCapability({
      kind: relay1.kind,
      engine: 'native',
      placement: 'room',
      deviceClass: 'door',
      ownerSetClass: false,
      entityDeviceClass: relay1.meta.deviceClass,
      name: relay1.name,
    });
    expect(relayClass.seenWith).toBe('doors');
    expect(relayClass.actedWith).toBe('doors');
    expect(relayClass.doorKind).toBe('pulse');

    expect(dev.capabilities.find((c) => c.key === 'doorbell')?.kind).toBe('button');
    expect(dev.capabilities.find((c) => c.key === MOTION_CAPABILITY_KEY)?.kind).toBe('binary');
    expect(dev.capabilities.find((c) => c.key === CAMERA_CAPABILITY_KEY)?.kind).toBe('camera');
    expect(dev.capabilities.find((c) => c.key === IR_LIGHT_CAPABILITY_KEY)?.kind).toBe('switch');

    // Verify HA favorites and schedules were preserved alongside Whombat's.
    expect(storedFavorites['0']?.title).toBe('Home Assistant (front_ring)');
    expect(storedFavorites['1']?.title).toBe('Home Assistant (front_motion)');
    const whombatDoorbellUrl = storedFavorites['2']?.value;
    const whombatMotionUrl = storedFavorites['3']?.value;
    if (!whombatDoorbellUrl || !whombatMotionUrl) {
      throw new Error('expected registered Whombat favorites');
    }
    expect(whombatDoorbellUrl).toContain(`/doorbird/${SAMPLE_CONFIG.callbackToken}/doorbell/1`);
    expect(whombatMotionUrl).toContain(`/doorbird/${SAMPLE_CONFIG.callbackToken}/motion`);

    const boundPort = Number(new URL(whombatDoorbellUrl).port);

    // Hit the real local callback server over loopback: bad token rejected, valid doorbell & motion delivered.
    const badRes = await fetch(`http://127.0.0.1:${boundPort}/doorbird/wrong-token/motion`);
    expect(badRes.status).toBe(404);
    const badMethod = await fetch(whombatMotionUrl, { method: 'DELETE' });
    expect(badMethod.status).toBe(405);

    const ringRes = await fetch(whombatDoorbellUrl);
    expect(ringRes.status).toBe(204);
    expect(ev1.pressed.some((e) => e.capabilityKey === 'doorbell' && e.kind === 'ring')).toBe(true);
    expect(inst1.stateOf(dev.key, 'doorbell')?.lastPressedAt).toBeTruthy();

    const motionRes = await fetch(whombatMotionUrl);
    expect(motionRes.status).toBe(204);
    expect(ev1.pressed.some((e) => e.capabilityKey === 'motion' && e.kind === 'motion')).toBe(true);
    expect(inst1.stateOf(dev.key, MOTION_CAPABILITY_KEY)?.value).toBe(true);

    // Motion auto-clears back to false after 30 seconds.
    ctx1.advance(MOTION_CALLBACK_CLEAR_MS);
    expect(inst1.stateOf(dev.key, MOTION_CAPABILITY_KEY)?.value).toBe(false);

    // Stop leaves DoorBird favorites intact for restart reuse.
    await inst1.stop();
    expect(storedFavorites['2']).toBeDefined();
    expect(storedFavorites['3']).toBeDefined();

    // 2. Restart on the same port: reuses existing favorites with zero writes to favorites.cgi or schedule.cgi.
    const ctx2 = makeStatefulCtx(boundPort, '127.0.0.1');
    const ev2 = recordEvents();
    const inst2 = await integration.start(ctx2, SAMPLE_CONFIG, ev2);
    expect(ctx2.calls.some((c) => c.url.includes('action=save'))).toBe(false);
    expect(ctx2.calls.some((c) => c.method === 'POST' && c.url.includes('schedule.cgi'))).toBe(false);
    await inst2.stop();

    // 3. Restart on a new local IP: updates Whombat's existing favorites in place (id=2, id=3), no duplicates.
    const ctx3 = makeStatefulCtx(0, '192.0.2.25');
    const ev3 = recordEvents();
    const inst3 = await integration.start(ctx3, SAMPLE_CONFIG, ev3);
    const saveCalls = ctx3.calls.filter((c) => c.url.includes('action=save'));
    expect(saveCalls).toHaveLength(2);
    expect(saveCalls.every((c) => new URL(c.url).searchParams.has('id'))).toBe(true);
    expect(Object.keys(storedFavorites)).toEqual(['0', '1', '2', '3']);
    expect(storedFavorites['2']?.value).toContain('http://192.0.2.25:');
    await inst3.stop();

    // 4. Instance removal cleans up ONLY Whombat's schedule entries and HTTP favorites.
    const ctxRemove = makeStatefulCtx(0, '127.0.0.1');
    await integration.remove?.(ctxRemove, SAMPLE_CONFIG);

    expect(Object.keys(storedFavorites)).toEqual(['0', '1']);
    const doorbellOutputs = (
      storedSchedules.find((s) => s.input === 'doorbell') as { output: { event: string; param: string }[] }
    ).output;
    expect(doorbellOutputs.map((o) => `${o.event}:${o.param}`)).toEqual(['http:0', 'notify:']);
    const motionOutputs = (
      storedSchedules.find((s) => s.input === 'motion') as { output: { event: string; param: string }[] }
    ).output;
    expect(motionOutputs.map((o) => `${o.event}:${o.param}`)).toEqual(['http:1']);
  });
});

describe('doorbird monitor.cgi fallback', () => {
  it('parses chunked multipart frames across arbitrary splits', () => {
    const parser = new MonitorStreamParser();
    const chunks = [
      '--ioboundary\r\nContent-Type: text/plain\r\n\r\ndoorb',
      'ell:L\r\n--ioboundary\r\nContent-Type: text/plain\r\n\r\ndoorbell:H\r\n',
      '--ioboundary\r\n\r\nmotionsensor:H\r\n--ioboundary\r\n\r\nmotionsensor:L\r\n',
    ];
    const events = chunks.flatMap((c) => parser.push(c));
    expect(events).toEqual([
      { kind: 'doorbell', param: '1', active: false },
      { kind: 'doorbell', param: '1', active: true },
      { kind: 'motion', active: true },
      { kind: 'motion', active: false },
    ]);
  });

  it('falls back to monitor.cgi when no listener port is provided and emits rising-edge events', async () => {
    const holder: { controller: ReadableStreamDefaultController<Uint8Array> | null } = {
      controller: null,
    };
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        holder.controller = controller;
      },
    });

    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      {
        match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
        stream,
        headers: { 'content-type': 'multipart/x-mixed-replace; boundary=--ioboundary' },
      },
    ]);

    const ev = recordEvents();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, ev);
    await flushMicrotasks();

    const encode = (s: string) => new TextEncoder().encode(s);
    holder.controller?.enqueue(
      encode(
        '--ioboundary\r\nContent-Type: text/plain\r\n\r\ndoorbell:L\r\n' +
          '--ioboundary\r\nContent-Type: text/plain\r\n\r\nmotionsensor:L\r\n',
      ),
    );
    await flushMicrotasks();
    expect(ev.pressed).toHaveLength(0);

    // Doorbell rings (duplicate H must not double-fire), then releases.
    holder.controller?.enqueue(
      encode(
        '--ioboundary\r\n\r\ndoorbell:H\r\n--ioboundary\r\n\r\ndoorbell:H\r\n--ioboundary\r\n\r\ndoorbell:L\r\n',
      ),
    );
    await flushMicrotasks();
    expect(ev.pressed.filter((e) => e.kind === 'ring')).toHaveLength(1);

    // Motion rises and clears via monitor.cgi.
    holder.controller?.enqueue(encode('--ioboundary\r\n\r\nmotionsensor:H\r\n'));
    await flushMicrotasks();
    expect(inst.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.value).toBe(true);
    expect(ev.pressed.filter((e) => e.kind === 'motion')).toHaveLength(1);

    holder.controller?.enqueue(encode('--ioboundary\r\n\r\nmotionsensor:L\r\n'));
    await flushMicrotasks();
    expect(inst.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.value).toBe(false);

    await inst.stop();
  });

  it('closes callback server and falls back to monitor.cgi when favorites.cgi returns 204', async () => {
    let closedCallbackServer = false;
    const integration = createDoorBirdIntegration({
      startCallbackServer: async (opts) => ({
        port: opts.port || 45123,
        urlForDoorbell: (p) => `http://${opts.localAddress}:45123/doorbird/${opts.token}/doorbell/${p}`,
        urlForMotion: () => `http://${opts.localAddress}:45123/doorbird/${opts.token}/motion`,
        close: async () => {
          closedCallbackServer = true;
        },
      }),
    });

    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ctx = makeDoorBirdContext(
      [
        { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
        { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', body: [] },
        { match: 'GET http://192.0.2.50/bha-api/favorites.cgi', status: 204 },
        {
          match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor',
          stream,
        },
      ],
      { listenerPorts: [45123], localAddress: '192.0.2.20' },
    );

    const inst = await integration.start(ctx, SAMPLE_CONFIG, recordEvents());
    await flushMicrotasks();

    expect(closedCallbackServer).toBe(true);
    expect(ctx.calls.some((c) => c.url.includes('monitor.cgi'))).toBe(true);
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
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(1);

    // After EOF, reconnects in 2s -> hits 509 busy without dropping health.
    ctx.advance(MONITOR_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(2);
    expect(ev.healths).toEqual([true]);

    // After 509 busy, backs off 30s before reconnecting cleanly.
    ctx.advance(MONITOR_BUSY_BACKOFF_MS - 1);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(2);

    ctx.advance(1);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('monitor.cgi'))).toHaveLength(3);

    await inst.stop();
  });
});

describe('doorbird actions and camera stills', () => {
  it('opens door relays once, never retries on timeout, and maps every refusal code', async () => {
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
        status: 401,
        statusText: 'Unauthorized',
        once: true,
      },
      {
        match: 'GET http://192.0.2.50/bha-api/open-door.cgi?r=2',
        body: { BHA: { RETURNCODE: '0', ERROR: { MESSAGE: 'Relay busy' } } },
        once: true,
      },
    ]);

    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, recordEvents());

    // Success on relay 1.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('1'),
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Timeout on peripheral relay: must answer not_confirmed and NEVER resend.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('ghch1@1'),
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'not_confirmed', errorCode: 'not_confirmed', detail: null });
    ctx.advance(30_000);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('r=ghch1%401'))).toHaveLength(1);

    // 204 -> not_allowed, 401 -> refused, RETURNCODE 0 -> refused with detail.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('2'),
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_allowed' });

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('2'),
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });

    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('2'),
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'Relay busy' });

    // Unsupported door command (close on pulse relay), read-only capability, unknown entity.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: relayCapabilityKey('1'),
        kind: 'switch',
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
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

    await inst.stop();
  });

  it('turns IR light on with 3-minute auto-off, refuses turn_off, and fetches camera stills', async () => {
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
        kind: 'switch',
        action: { kind: 'turn_on' },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(inst.stateOf('1ccae3001122', IR_LIGHT_CAPABILITY_KEY)?.on).toBe(true);

    // Turning off early is unsupported by DoorBird LAN API.
    expect(
      await inst.act({
        deviceKey: '1ccae3001122',
        capabilityKey: IR_LIGHT_CAPABILITY_KEY,
        kind: 'switch',
        action: { kind: 'turn_off' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unsupported', detail: null });

    // Hardware auto-off after 3 minutes resets state to off.
    ctx.advance(IR_LIGHT_AUTO_OFF_MS);
    expect(inst.stateOf('1ccae3001122', IR_LIGHT_CAPABILITY_KEY)?.on).toBe(false);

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
  it('marks the station down on outage, retries with backoff, recovers cleanly, and stops on abort', async () => {
    const stream = new ReadableStream<Uint8Array>({ start() {} });
    const ctx = makeDoorBirdContext([
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V, once: true },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', status: 204 },
      { match: 'GET http://192.0.2.50/bha-api/monitor.cgi?ring=doorbell,motionsensor', stream },
      // First health poll fails with malformed body; second fails with network error; third recovers.
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: 'not-json', once: true },
      {
        match: 'GET http://192.0.2.50/bha-api/info.cgi',
        error: new TypeError('fetch failed'),
        once: true,
      },
      { match: 'GET http://192.0.2.50/bha-api/info.cgi', body: SAMPLE_INFO_D1101V },
    ]);

    const ev = recordEvents();
    const inst = await doorbird.start(ctx, SAMPLE_CONFIG, ev);
    expect(ev.healths).toEqual([true]);

    // Trigger periodic health poll -> malformed reply marks station down without crashing.
    ctx.advance(HEALTH_POLL_INTERVAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([true, false]);
    expect(inst.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.stale).toBe(true);
    expect(inst.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.available).toBe(false);

    // First backoff (5s) fails -> backoff doubles to 10s, still down.
    ctx.advance(HEALTH_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([true, false]);

    // Before 10s elapses, no retry yet; at 10s it polls and recovers.
    const callsBefore = ctx.calls.filter((c) => c.url.includes('info.cgi')).length;
    ctx.advance(HEALTH_BACKOFF_INITIAL_MS * 2 - 1);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('info.cgi')).length).toBe(callsBefore);

    ctx.advance(1);
    await flushMicrotasks();
    expect(ev.healths).toEqual([true, false, true]);
    expect(inst.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.available).toBe(true);
    expect(inst.stateOf('1ccae3001122', MOTION_CAPABILITY_KEY)?.stale).toBe(false);

    // Aborting context stops timers and rejects subsequent actions cleanly.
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
        kind: 'switch',
        action: { kind: 'door', command: 'open' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: null });
  });

  it('starts cleanly when the DoorBird is offline at boot and comes online later', async () => {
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
    expect(inst.devices()).toHaveLength(1);
    expect(inst.stateOf('1ccae3001122', CAMERA_CAPABILITY_KEY)?.available).toBe(false);

    ctx.advance(HEALTH_BACKOFF_INITIAL_MS);
    await flushMicrotasks();
    expect(ev.healths).toEqual([false, true]);
    expect(inst.stateOf('1ccae3001122', CAMERA_CAPABILITY_KEY)?.available).toBe(true);

    await inst.stop();
  });

  it('handles remove cleanly when the DoorBird is unreachable or uses BHA-wrapped favorites', async () => {
    // Offline DoorBird during removal logs a warning and resolves without throwing.
    const offlineCtx = makeDoorBirdContext([
      { match: /favorites\.cgi$/, error: new TypeError('fetch failed') },
    ]);
    await expect(doorbird.remove?.(offlineCtx, SAMPLE_CONFIG)).resolves.toBeUndefined();

    // BHA-wrapped favorites response removes only Whombat's entry.
    const wrappedCtx = makeDoorBirdContext([
      {
        match: 'GET http://192.0.2.50/bha-api/favorites.cgi',
        body: {
          BHA: {
            RETURNCODE: '1',
            FAVORITES: {
              http: {
                '0': { title: 'Home Assistant', value: 'http://192.0.2.10:8123/api/doorbird' },
                '7': {
                  title: 'whombat_motion',
                  value: `http://192.0.2.20:45001/doorbird/${SAMPLE_CONFIG.callbackToken}/motion`,
                },
              },
            },
          },
        },
      },
      { match: 'GET http://192.0.2.50/bha-api/schedule.cgi', body: [] },
      {
        match: 'GET http://192.0.2.50/bha-api/favorites.cgi?action=remove&type=http&id=7',
        body: { BHA: { RETURNCODE: '1' } },
      },
    ]);
    await doorbird.remove?.(wrappedCtx, SAMPLE_CONFIG);
    expect(wrappedCtx.calls.filter((c) => c.url.includes('action=remove'))).toHaveLength(1);
  });
});
