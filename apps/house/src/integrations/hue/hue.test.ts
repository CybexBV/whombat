import { HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { actionRequest, fakeContext, recordEvents } from '../testing.js';
import { createHueIntegration, hue } from './index.js';
import { sampleHueResources } from './mapper.test.js';
import { HueTlsError } from './tls.js';
import {
  createFetchHueTransportFactory,
  type HueEventStreamHandle,
  HueStreamHttpError,
  type HueTransportFactory,
  type SseMessage,
  SseParser,
} from './transport.js';
import type { HueConfig } from './types.js';

const BRIDGE_A_ID = '001788fffe123456';
const BRIDGE_B_ID = '001788fffeabcdef';
const BRIDGE_A_HOST = '192.0.2.10';
const BRIDGE_B_HOST = '198.51.100.20';
const BRIDGE_A_NEW_HOST = '203.0.113.55';

async function flushMicrotasks(turns = 30): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await Promise.resolve();
  }
}

interface ControllableStream {
  push(rawSse: string): void;
  close(): void;
  fail(err: Error): void;
}

/** Wraps `createFetchHueTransportFactory` with controllable SSE streams for deterministic push & reconnect tests. */
function makeTestTransportFactory(
  ctx: ReturnType<typeof fakeContext>,
  options: {
    probeCertificate?: Parameters<typeof createFetchHueTransportFactory>[1] extends infer O
      ? O extends { probeCertificate?: infer P }
        ? P
        : never
      : never;
    onOpenStream?: (info: { attempt: number; host: string }) => ControllableStream | Promise<never>;
    onRequest?: (
      req: { method: string; path: string; host: string },
      fallback: () => ReturnType<ReturnType<HueTransportFactory['createTransport']>['request']>,
    ) => ReturnType<ReturnType<HueTransportFactory['createTransport']>['request']>;
  } = {},
): HueTransportFactory {
  const base = createFetchHueTransportFactory(ctx, { probeCertificate: options.probeCertificate });
  let streamAttempt = 0;

  return {
    probeCertificate: (host, port, probeOpts) => base.probeCertificate(host, port, probeOpts),
    createTransport(tOpts) {
      const inner = base.createTransport(tOpts);
      return {
        request: (req) =>
          options.onRequest
            ? options.onRequest({ method: req.method, path: req.path, host: tOpts.host }, () =>
                inner.request(req),
              )
            : inner.request(req),
        close: () => inner.close(),
        async openEventStream(streamOpts): Promise<HueEventStreamHandle> {
          if (!options.onOpenStream) return inner.openEventStream(streamOpts);
          streamAttempt += 1;
          const result = await options.onOpenStream({ attempt: streamAttempt, host: tOpts.host });
          const parser = new SseParser();
          let closed = false;
          let resolveDone!: () => void;
          let rejectDone!: (err: Error) => void;
          const done = new Promise<void>((res, rej) => {
            resolveDone = res;
            rejectDone = rej;
          });
          const finish = (err?: Error) => {
            if (closed) return;
            closed = true;
            streamOpts.signal?.removeEventListener('abort', onAbort);
            if (err) rejectDone(err);
            else resolveDone();
          };
          const onAbort = () => finish();
          streamOpts.signal?.addEventListener('abort', onAbort, { once: true });

          Object.assign(result, {
            push(rawSse: string) {
              if (closed) return;
              for (const msg of parser.push(rawSse) as SseMessage[]) {
                streamOpts.onEvent(msg);
              }
            },
            close() {
              finish();
            },
            fail(err: Error) {
              finish(err);
            },
          });

          return { close: () => finish(), done };
        },
      };
    },
  };
}

function makeStreamSlot(): {
  slot: ControllableStream;
  handler: () => ControllableStream;
} {
  const slot: ControllableStream = {
    push() {},
    close() {},
    fail() {},
  };
  return { slot, handler: () => slot };
}

describe('Hue integration metadata & mDNS discovery', () => {
  it('declares shared mode, local-only mDNS/443 network needs, and valid text keys', () => {
    expect(hue.id).toBe('hue');
    expect(hue.sharing).toBe('shared');
    expect(hue.network).toEqual({ mdns: ['_hue._tcp'], homePorts: [443] });
    for (const key of hue.textKeys) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
    }
  });

  it('discovers bridges over mDNS _hue._tcp, deduplicates by bridgeid, and prefers IPv4', async () => {
    const ctx = fakeContext([], undefined, {
      mdns: {
        '_hue._tcp': [
          {
            name: 'Hue Bridge - Living',
            host: 'hue-a.local.',
            addresses: ['fe80::1', '2001:db8::10'],
            port: 443,
            txt: { bridgeid: '001788FFFE123456', modelid: 'BSB002' },
          },
          // Same bridge announced again with an IPv4 address: should merge and prefer IPv4.
          {
            name: 'Hue Bridge - Living',
            host: 'hue-a.local.',
            addresses: [BRIDGE_A_HOST],
            port: 443,
            txt: { BRIDGEID: '001788fffe123456', modelid: 'BSB002' },
          },
          {
            name: 'Hue Bridge - Garden',
            host: 'hue-b.local.',
            addresses: [BRIDGE_B_HOST],
            port: 443,
            txt: { bridgeid: BRIDGE_B_ID, modelid: 'BSB003' },
          },
          // Entry without bridgeid or non-443 port must be ignored.
          {
            name: 'Unknown service',
            host: 'other.local.',
            addresses: ['203.0.113.5'],
            port: 443,
            txt: {},
          },
          {
            name: 'Wrong port',
            host: 'bad.local.',
            addresses: ['203.0.113.6'],
            port: 8443,
            txt: { bridgeid: '001788fffe999999' },
          },
        ],
      },
    });

    const found = await hue.discover?.(ctx);
    expect(found).toEqual([
      {
        integration: 'hue',
        key: BRIDGE_B_ID,
        name: 'Hue Bridge - Garden',
        model: 'BSB003',
        host: BRIDGE_B_HOST,
        port: 443,
        alreadySetUp: false,
      },
      {
        integration: 'hue',
        key: BRIDGE_A_ID,
        name: 'Hue Bridge - Living',
        model: 'BSB002',
        host: BRIDGE_A_HOST,
        port: 443,
        alreadySetUp: false,
      },
    ]);
  });
});

describe('Hue bridge setup & pairing', () => {
  it('sets up a discovered bridge, retries until the link button is pressed, and omits generateclientkey', async () => {
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Living Bridge', bridgeid: BRIDGE_A_ID.toUpperCase(), modelid: 'BSB002' },
      },
      {
        match: `POST https://${BRIDGE_A_HOST}/api`,
        body: [{ error: { type: 101, address: '', description: 'link button not pressed' } }],
        once: true,
      },
      {
        match: `POST https://${BRIDGE_A_HOST}/api`,
        body: [{ error: { type: 101, address: '', description: 'link button not pressed' } }],
        once: true,
      },
      {
        match: `POST https://${BRIDGE_A_HOST}/api`,
        body: [{ success: { username: 'demo-app-key-1' } }],
        once: true,
      },
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource/bridge`,
        body: { errors: [], data: [{ id: 'b1', type: 'bridge', bridge_id: BRIDGE_A_ID }] },
      },
    ]);

    const integration = createHueIntegration({
      transportFactory: (c) => makeTestTransportFactory(c as ReturnType<typeof fakeContext>),
    });

    const step1 = await integration.beginSetup(ctx, {
      found: {
        integration: 'hue',
        key: BRIDGE_A_ID,
        name: 'Hue Bridge - Living',
        model: 'BSB002',
        host: BRIDGE_A_HOST,
        port: 443,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') throw new Error('Expected press_button step');
    expect(HouseSetupStep.parse(step1.step)).toEqual({
      kind: 'press_button',
      stepKey: 'hue.press_link',
      seconds: 30,
    });

    const donePromise = integration.continueSetup(ctx, step1.state, { kind: 'pressed' });
    await flushMicrotasks();
    ctx.advance(2_000);
    await flushMicrotasks();
    ctx.advance(2_000);
    const done = await donePromise;

    expect(done).toEqual({
      kind: 'done',
      title: 'Living Bridge',
      uniqueKey: BRIDGE_A_ID,
      config: {
        bridgeId: BRIDGE_A_ID,
        host: BRIDGE_A_HOST,
        port: 443,
        appKey: 'demo-app-key-1',
        name: 'Living Bridge',
        modelId: 'BSB002',
      },
    });
    const postCall = ctx.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api'));
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({ devicetype: 'whombat#house' });
  });

  it('sets up a second bridge from a typed host with its own bridge ID uniqueKey', async () => {
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_B_HOST}/api/0/config`,
        body: { name: 'Garden Bridge', bridgeid: BRIDGE_B_ID, modelid: 'BSB003' },
      },
      {
        match: `POST https://${BRIDGE_B_HOST}/api`,
        body: [{ success: { username: 'demo-app-key-2' } }],
      },
      {
        match: `GET https://${BRIDGE_B_HOST}/clip/v2/resource/bridge`,
        body: { errors: [], data: [{ id: 'b2', type: 'bridge', bridge_id: BRIDGE_B_ID }] },
      },
    ]);

    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({ certBridgeId: BRIDGE_B_ID }),
        }),
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: BRIDGE_B_HOST });
    if (step1.kind !== 'step') throw new Error('Expected step');
    const done = await integration.continueSetup(ctx, step1.state, { kind: 'pressed' });
    expect(done).toMatchObject({
      kind: 'done',
      uniqueKey: BRIDGE_B_ID,
      title: 'Garden Bridge',
      config: { bridgeId: BRIDGE_B_ID, host: BRIDGE_B_HOST, port: 443 },
    });
  });

  it('prompts for a bridge address when neither discovered item nor host is given, and refuses non-443 ports', async () => {
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Studio Hue', bridgeid: BRIDGE_A_ID, modelid: 'BSB003' },
      },
    ]);
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({ certBridgeId: BRIDGE_A_ID }),
        }),
    });

    const s0 = await integration.beginSetup(ctx, { found: null, host: null });
    if (s0.kind !== 'step') throw new Error('Expected host form step');
    expect(s0.step.kind).toBe('form');
    expect(s0.step.stepKey).toBe('hue.enter_host');

    // Port other than 443 must be refused.
    const badPort = await integration.continueSetup(ctx, s0.state, {
      kind: 'form',
      values: { host: `${BRIDGE_A_HOST}:8443` },
    });
    expect(badPort).toMatchObject({ kind: 'error', errorCode: 'not_found' });

    // Port 443 explicitly succeeds.
    const s1 = await integration.continueSetup(ctx, s0.state, {
      kind: 'form',
      values: { host: `${BRIDGE_A_HOST}:443` },
    });
    expect(s1.kind).toBe('step');
    if (s1.kind !== 'step') throw new Error('Expected press_button step');
    expect(s1.step.kind).toBe('press_button');
  });

  it('returns button_not_pressed after polling for the full step window', async () => {
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Living Bridge', bridgeid: BRIDGE_A_ID, modelid: 'BSB002' },
      },
      {
        match: `POST https://${BRIDGE_A_HOST}/api`,
        body: [{ error: { type: 101, address: '', description: 'link button not pressed' } }],
      },
    ]);
    const integration = createHueIntegration({
      transportFactory: (c) => makeTestTransportFactory(c as ReturnType<typeof fakeContext>),
      setup: { linkButtonSeconds: 6, authPollIntervalMs: 2_000 },
    });

    const s1 = await integration.beginSetup(ctx, {
      found: {
        integration: 'hue',
        key: BRIDGE_A_ID,
        name: 'Living',
        model: 'BSB002',
        host: BRIDGE_A_HOST,
        port: 443,
        alreadySetUp: false,
      },
      host: null,
    });
    if (s1.kind !== 'step') throw new Error('Expected step');

    const resPromise = integration.continueSetup(ctx, s1.state, { kind: 'pressed' });
    for (let i = 0; i < 4; i++) {
      await flushMicrotasks();
      ctx.advance(2_000);
    }
    const res = await resPromise;
    expect(res).toMatchObject({
      kind: 'error',
      errorCode: 'button_not_pressed',
      detail: 'link button not pressed',
      step: { kind: 'press_button', stepKey: 'hue.press_link', seconds: 6 },
    });
    expect(ctx.calls.filter((c) => c.method === 'POST')).toHaveLength(4);
  });

  it('returns structured refusal codes for unreachable, non-Signify cert, bad port, v1 bridge, missing CLIP v2, mismatch, and abort', async () => {
    // 1. Unreachable host
    const ctxUnreach = fakeContext();
    const unreachInt = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => {
            throw new Error('ECONNREFUSED');
          },
        }),
    });
    expect(await unreachInt.beginSetup(ctxUnreach, { found: null, host: BRIDGE_A_HOST })).toMatchObject({
      kind: 'error',
      errorCode: 'not_reached',
    });

    // 2a. Old self-signed Hue certificate -> unsupported_model with translatable hintKey (no English prose in detail)
    const ctxOldCert = fakeContext();
    const oldCertInt = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => {
            throw new HueTlsError('old_bridge_cert', `Old self-signed Hue certificate for ${BRIDGE_A_ID}.`);
          },
        }),
    });
    expect(await oldCertInt.beginSetup(ctxOldCert, { found: null, host: BRIDGE_A_HOST })).toMatchObject({
      kind: 'error',
      errorCode: 'unsupported_model',
      hintKey: 'hue.update_bridge',
      detail: null,
      step: null,
    });

    // 2b. Unrelated HTTPS host (router / Hue Sync Box / rogue CA) -> not_found with host form so owner can fix address
    const ctxNotBridge = fakeContext();
    const notBridgeInt = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => {
            throw new HueTlsError('not_a_bridge', 'Certificate is not a Hue Bridge certificate.');
          },
        }),
    });
    expect(await notBridgeInt.beginSetup(ctxNotBridge, { found: null, host: BRIDGE_A_HOST })).toMatchObject({
      kind: 'error',
      errorCode: 'not_found',
      detail: null,
      step: { kind: 'form', stepKey: 'hue.enter_host' },
    });

    // 3. Non-443 typed port & non-Hue JSON
    const ctxNotFound = fakeContext([
      { match: `GET https://${BRIDGE_A_HOST}/api/0/config`, body: { hello: 'world' } },
    ]);
    const nfInt = createHueIntegration({
      transportFactory: (c) => makeTestTransportFactory(c as ReturnType<typeof fakeContext>),
    });
    expect(await nfInt.beginSetup(ctxNotFound, { found: null, host: `${BRIDGE_A_HOST}:8080` })).toMatchObject(
      {
        kind: 'error',
        errorCode: 'not_found',
      },
    );
    expect(await nfInt.beginSetup(ctxNotFound, { found: null, host: BRIDGE_A_HOST })).toMatchObject({
      kind: 'error',
      errorCode: 'not_found',
    });

    // 4. Bridge v1 (BSB001) -> unsupported_model
    const ctxV1 = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Old Hue', bridgeid: BRIDGE_A_ID, modelid: 'BSB001' },
      },
    ]);
    const v1Int = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({ certBridgeId: BRIDGE_A_ID }),
        }),
    });
    expect(await v1Int.beginSetup(ctxV1, { found: null, host: BRIDGE_A_HOST })).toMatchObject({
      kind: 'error',
      errorCode: 'unsupported_model',
      step: null,
    });

    // 5. Bridge without CLIP v2 (/clip/v2/resource/bridge returns 404) -> unsupported_model
    const ctxNoV2 = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Old Firmware', bridgeid: BRIDGE_A_ID, modelid: 'BSB002' },
      },
      {
        match: `POST https://${BRIDGE_A_HOST}/api`,
        body: [{ success: { username: 'demo-key' } }],
      },
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource/bridge`,
        status: 404,
        body: '',
      },
    ]);
    const noV2Int = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({ certBridgeId: BRIDGE_A_ID }),
        }),
    });
    const noV2Step = await noV2Int.beginSetup(ctxNoV2, { found: null, host: BRIDGE_A_HOST });
    if (noV2Step.kind !== 'step') throw new Error('Expected step');
    expect(await noV2Int.continueSetup(ctxNoV2, noV2Step.state, { kind: 'pressed' })).toMatchObject({
      kind: 'error',
      errorCode: 'unsupported_model',
      hintKey: 'hue.update_bridge',
      detail: null,
      step: null,
    });

    // 6. Aborted while waiting on link button -> timed_out
    const ctxAbort = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Living Bridge', bridgeid: BRIDGE_A_ID, modelid: 'BSB002' },
      },
      {
        match: `POST https://${BRIDGE_A_HOST}/api`,
        body: [{ error: { type: 101, address: '', description: 'link button not pressed' } }],
      },
    ]);
    const abortInt = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({ certBridgeId: BRIDGE_A_ID }),
        }),
    });
    const abortStep = await abortInt.beginSetup(ctxAbort, { found: null, host: BRIDGE_A_HOST });
    if (abortStep.kind !== 'step') throw new Error('Expected step');
    const pending = abortInt.continueSetup(ctxAbort, abortStep.state, { kind: 'pressed' });
    await flushMicrotasks();
    ctxAbort.abort();
    expect(await pending).toMatchObject({ kind: 'error', errorCode: 'timed_out' });

    // 7. Bridge ID from /api/0/config disagrees with certificate CN -> refused
    const ctxMismatch = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Wrong Bridge', bridgeid: BRIDGE_B_ID, modelid: 'BSB002' },
      },
    ]);
    const mismatchInt = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({ certBridgeId: BRIDGE_A_ID }),
        }),
    });
    expect(await mismatchInt.beginSetup(ctxMismatch, { found: null, host: BRIDGE_A_HOST })).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
    });

    // 8. Non-101 Hue error during POST /api -> refused with bridge's own words
    const ctxApiErr = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/api/0/config`,
        body: { name: 'Living Bridge', bridgeid: BRIDGE_A_ID, modelid: 'BSB002' },
      },
      {
        match: `POST https://${BRIDGE_A_HOST}/api`,
        body: [
          {
            error: {
              type: 7,
              address: '/devicetype',
              description: 'invalid value for parameter, devicetype',
            },
          },
        ],
      },
    ]);
    const apiErrInt = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({ certBridgeId: BRIDGE_A_ID }),
        }),
    });
    const apiErrStep = await apiErrInt.beginSetup(ctxApiErr, { found: null, host: BRIDGE_A_HOST });
    if (apiErrStep.kind !== 'step') throw new Error('Expected step');
    expect(await apiErrInt.continueSetup(ctxApiErr, apiErrStep.state, { kind: 'pressed' })).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      detail: 'invalid value for parameter, devicetype',
    });
  });
});

describe('Hue live instance: SSE ordering, resync, IP change, 401 auth loss, actions, and rate limits', () => {
  const baseConfig: HueConfig = {
    bridgeId: BRIDGE_A_ID,
    host: BRIDGE_A_HOST,
    port: 443,
    appKey: 'demo-app-key',
    name: 'Living Bridge',
    modelId: 'BSB002',
  };

  it('opens SSE first, holds events during full read, replays them in order, and resyncs on unknown resources', async () => {
    const stream = makeStreamSlot();
    const order: string[] = [];
    let releaseFirstRead!: () => void;
    const firstReadGate = new Promise<void>((r) => {
      releaseFirstRead = r;
    });

    const resourcesWithExtra = [
      ...sampleHueResources(),
      {
        id: 'dev-added',
        type: 'device' as const,
        metadata: { name: 'Desk Lamp' },
        services: [{ rid: 'light-added', rtype: 'light' }],
      },
      {
        id: 'light-added',
        type: 'light' as const,
        owner: { rid: 'dev-added', rtype: 'device' },
        metadata: { name: 'Desk Lamp' },
        on: { on: true },
        dimming: { brightness: 40 },
      },
    ];

    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
        once: true,
      },
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: resourcesWithExtra },
      },
    ]);

    const events = recordEvents();
    let fullReadCount = 0;
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          onOpenStream() {
            order.push('open_stream');
            return stream.handler();
          },
          async onRequest(req, fallback) {
            if (req.path === '/clip/v2/resource') {
              fullReadCount += 1;
              order.push(`full_read_${fullReadCount}`);
              if (fullReadCount === 1) await firstReadGate;
            }
            return fallback();
          },
        }),
    });

    const startPromise = integration.start(ctx, baseConfig, events);
    await flushMicrotasks();

    // SSE stream is ALREADY open while full_read_1 is still waiting!
    expect(order).toEqual(['open_stream', 'full_read_1']);

    // Push two SSE updates while the full read is in flight (must be held, then replayed in order).
    stream.slot.push(
      `id: 1:0\ndata: ${JSON.stringify([
        {
          type: 'update',
          creationtime: '2026-01-15T12:00:01Z',
          data: [{ id: 'light-lamp', type: 'light', dimming: { brightness: 33 } }],
        },
      ])}\n\n`,
    );
    stream.slot.push(
      `id: 2:0\ndata: ${JSON.stringify([
        {
          type: 'update',
          creationtime: '2026-01-15T12:00:02Z',
          data: [{ id: 'light-lamp', type: 'light', on: { on: false }, dimming: { brightness: 22 } }],
        },
      ])}\n\n`,
    );

    // Full read still hasn't resolved, so devices aren't emitted yet.
    expect(events.deviceLists).toHaveLength(0);

    releaseFirstRead();
    const inst = await startPromise;

    // After full read + ordered replay, light-lamp reflects the second buffered SSE event!
    expect(events.healths).toEqual([true]);
    expect(inst.stateOf('dev-lamp', 'light:light-lamp')).toMatchObject({
      on: false,
      brightness: 22,
    });
    expect(events.pressed).toEqual([]); // Historical button_report still must NOT replay.

    // Now push an SSE update for an unknown tracked resource -> must trigger a full re-read!
    stream.slot.push(
      `id: 3:0\ndata: ${JSON.stringify([
        {
          type: 'update',
          creationtime: '2026-01-15T12:01:00Z',
          data: [{ id: 'light-added', type: 'light', on: { on: true } }],
        },
      ])}\n\n`,
    );
    await flushMicrotasks();
    expect(fullReadCount).toBe(2);
    expect(inst.devices().some((d) => d.key === 'dev-added')).toBe(true);
    expect(inst.stateOf('dev-added', 'light:light-added')?.brightness).toBe(40);

    await inst.stop();
  });

  it('triggers a follow-up full read when more than 1,000 SSE events arrive during a full read', async () => {
    const stream = makeStreamSlot();
    let releaseFirstRead!: () => void;
    const firstReadGate = new Promise<void>((r) => {
      releaseFirstRead = r;
    });

    const resourcesAfterOverflow = sampleHueResources().map((r) =>
      r.id === 'light-lamp' ? { ...r, on: { on: true }, dimming: { brightness: 17 } } : r,
    );

    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
        once: true,
      },
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: resourcesAfterOverflow },
      },
    ]);

    const events = recordEvents();
    let fullReadCount = 0;
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          onOpenStream: stream.handler,
          async onRequest(req, fallback) {
            if (req.path === '/clip/v2/resource') {
              fullReadCount += 1;
              if (fullReadCount === 1) await firstReadGate;
            }
            return fallback();
          },
        }),
    });

    const startPromise = integration.start(ctx, baseConfig, events);
    await flushMicrotasks();

    // Flood 1,005 SSE events while the initial full read is still in flight (exceeds the 1,000-event buffer cap).
    const payload = JSON.stringify([
      {
        type: 'update',
        creationtime: '2026-01-15T12:00:01Z',
        data: [{ id: 'light-lamp', type: 'light', dimming: { brightness: 50 } }],
      },
    ]);
    for (let i = 0; i < 1_005; i++) {
      stream.slot.push(`id: ${i}:0\ndata: ${payload}\n\n`);
    }

    releaseFirstRead();
    const inst = await startPromise;
    await flushMicrotasks();

    // Overflow must have triggered a follow-up full read, reconciling state to 17%.
    expect(fullReadCount).toBe(2);
    expect(inst.stateOf('dev-lamp', 'light:light-lamp')?.brightness).toBe(17);

    await inst.stop();
  });

  it('pushes live SSE updates and button presses and ignores malformed SSE payloads', async () => {
    const stream = makeStreamSlot();
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
      },
    ]);
    const events = recordEvents();
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, { onOpenStream: stream.handler }),
    });

    const inst = await integration.start(ctx, baseConfig, events);
    stream.slot.push(': hi\n\ndata: {not json\n\n');
    expect(events.healths).toEqual([true]);

    stream.slot.push(
      `id: 100:0\ndata: ${JSON.stringify([
        {
          type: 'update',
          creationtime: '2026-01-15T12:05:00Z',
          data: [
            { id: 'light-lamp', type: 'light', on: { on: false } },
            {
              id: 'contact-1',
              type: 'contact',
              contact_report: { changed: '2026-01-15T12:05:00Z', state: 'contact' },
            },
            {
              id: 'btn-1',
              type: 'button',
              button: { button_report: { updated: '2026-01-15T12:05:00Z', event: 'long_press' } },
            },
          ],
        },
      ])}\n\n`,
    );

    expect(inst.stateOf('dev-lamp', 'light:light-lamp')?.on).toBe(false);
    expect(inst.stateOf('dev-contact', 'contact:contact-1')?.contactOpen).toBe(false);
    expect(events.pressed).toEqual([
      {
        deviceKey: 'dev-dimmer',
        capabilityKey: 'button:btn-1',
        kind: 'long_press',
        at: Date.UTC(2026, 0, 15, 12, 5, 0),
      },
    ]);

    await inst.stop();
  });

  it('executes light, plug, grouped_light, and scene actions and maps every error code', async () => {
    const stream = makeStreamSlot();
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/light/light-lamp`,
        body: { errors: [], data: [{ rid: 'light-lamp', rtype: 'light' }] },
        once: true,
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/light/light-lamp`,
        status: 207,
        body: {
          errors: [
            { description: 'device (light) has communication issues, command (on) may not have effect' },
          ],
          data: [{ rid: 'light-lamp', rtype: 'light' }],
        },
        once: true,
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/light/light-lamp`,
        status: 400,
        body: { errors: [{ description: 'invalid mirek value' }] },
        once: true,
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/light/light-plug`,
        body: { errors: [], data: [{ rid: 'light-plug', rtype: 'light' }] },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/grouped_light/gl-living`,
        body: { errors: [], data: [{ rid: 'gl-living', rtype: 'grouped_light' }] },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/scene/scene-relax`,
        body: { errors: [], data: [{ rid: 'scene-relax', rtype: 'scene' }] },
      },
    ]);

    const events = recordEvents();
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, { onOpenStream: stream.handler }),
      instance: { queue: { lightIntervalMs: 0, groupIntervalMs: 0 } },
    });

    const inst = await integration.start(ctx, baseConfig, events);

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'turn_on', brightness: 60, rgb: [255, 120, 40] },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'turn_off' },
        }),
      ),
    ).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'set_color_temp', colorTempK: 3000 },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'invalid mirek value' });

    // Network drop (no remaining reply) -> not_confirmed
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'turn_off' },
        }),
      ),
    ).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-plug',
          capabilityKey: 'light:light-plug',
          kind: 'switch',
          action: { kind: 'toggle' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'group:room-living',
          capabilityKey: 'grouped_light:gl-living',
          kind: 'light',
          action: { kind: 'set_brightness', brightness: 40 },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'group:room-living',
          capabilityKey: 'scene:scene-relax',
          kind: 'scene',
          action: { kind: 'activate_scene' },
        }),
      ),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Local validation errors
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'missing',
          capabilityKey: 'light:x',
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-motion',
          capabilityKey: 'motion:motion-1',
          kind: 'binary',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-porch',
          capabilityKey: 'light:light-porch',
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toEqual({ outcome: 'failed', errorCode: 'unavailable', detail: null });

    await inst.stop();
  });

  it('queues light commands at 10/s, group/scene commands at 1/s, and retries HTTP 429', async () => {
    const stream = makeStreamSlot();
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/light/light-lamp`,
        status: 429,
        headers: { 'retry-after': '0.2' },
        body: '',
        once: true,
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/light/light-lamp`,
        body: { errors: [], data: [{ rid: 'light-lamp', rtype: 'light' }] },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/grouped_light/gl-living`,
        body: { errors: [], data: [{ rid: 'gl-living', rtype: 'grouped_light' }] },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/scene/scene-relax`,
        body: { errors: [], data: [{ rid: 'scene-relax', rtype: 'scene' }] },
      },
    ]);
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, { onOpenStream: stream.handler }),
    });
    const inst = await integration.start(ctx, baseConfig, recordEvents());

    const l1 = inst.act(
      actionRequest({
        deviceKey: 'dev-lamp',
        capabilityKey: 'light:light-lamp',
        kind: 'light',
        action: { kind: 'turn_off' },
      }),
    );
    const l2 = inst.act(
      actionRequest({
        deviceKey: 'dev-lamp',
        capabilityKey: 'light:light-lamp',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    );
    await flushMicrotasks();
    const lightCalls = () => ctx.calls.filter((c) => c.url.endsWith('/light/light-lamp')).length;
    expect(lightCalls()).toBe(1);

    ctx.advance(100);
    await flushMicrotasks();
    expect(lightCalls()).toBe(2);

    ctx.advance(100);
    await flushMicrotasks();
    expect(await l1).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(await l2).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(lightCalls()).toBe(3);

    const g1 = inst.act(
      actionRequest({
        deviceKey: 'group:room-living',
        capabilityKey: 'grouped_light:gl-living',
        kind: 'light',
        action: { kind: 'turn_off' },
      }),
    );
    const g2 = inst.act(
      actionRequest({
        deviceKey: 'group:room-living',
        capabilityKey: 'scene:scene-relax',
        kind: 'scene',
        action: { kind: 'activate_scene' },
      }),
    );
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('/grouped_light/'))).toHaveLength(1);
    expect(ctx.calls.filter((c) => c.url.includes('/scene/'))).toHaveLength(0);

    ctx.advance(999);
    await flushMicrotasks();
    expect(ctx.calls.filter((c) => c.url.includes('/scene/'))).toHaveLength(0);

    ctx.advance(1);
    await flushMicrotasks();
    expect(await g1).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(await g2).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(ctx.calls.filter((c) => c.url.includes('/scene/'))).toHaveLength(1);

    await inst.stop();
  });

  it('drops a queued command whose deadline passes or whose signal fires, and never retries past the deadline', async () => {
    const stream = makeStreamSlot();
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/light/light-lamp`,
        body: { errors: [], data: [{ rid: 'light-lamp', rtype: 'light' }] },
      },
      {
        match: `PUT https://${BRIDGE_A_HOST}/clip/v2/resource/grouped_light/gl-living`,
        status: 503,
        headers: { 'retry-after': '2' },
        body: '',
      },
    ]);
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, { onOpenStream: stream.handler }),
    });
    const inst = await integration.start(ctx, baseConfig, recordEvents());
    const lamp = (extra: { notAfter?: number; signal?: AbortSignal } = {}) =>
      inst.act(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'turn_on' },
          ...extra,
        }),
      );
    const lampPuts = () => ctx.calls.filter((c) => c.url.endsWith('/light/light-lamp')).length;

    // The second command waits 100 ms for its turn, but its deadline comes after 50 ms: it never goes.
    const first = lamp();
    const late = lamp({ notAfter: ctx.now() + 50 });
    await flushMicrotasks();
    expect(lampPuts()).toBe(1);
    ctx.advance(100);
    await flushMicrotasks();
    expect(await first).toMatchObject({ outcome: 'done' });
    expect(await late).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    expect(lampPuts()).toBe(1);

    // Given up while it waits: it leaves the queue at once, unsent.
    const third = lamp();
    const giveUp = new AbortController();
    const abandoned = lamp({ signal: giveUp.signal });
    await flushMicrotasks();
    giveUp.abort();
    expect(await abandoned).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });
    ctx.advance(100);
    await flushMicrotasks();
    expect(await third).toMatchObject({ outcome: 'done' });
    expect(lampPuts()).toBe(2);

    // The bridge is overloaded and asks for 2 s; the action has 1 s left, so it isn't tried again.
    const group = await inst.act(
      actionRequest({
        deviceKey: 'group:room-living',
        capabilityKey: 'grouped_light:gl-living',
        kind: 'light',
        action: { kind: 'turn_off' },
        notAfter: ctx.now() + 1_000,
      }),
    );
    expect(group).toMatchObject({ outcome: 'failed', errorCode: 'not_answering' });
    expect(ctx.calls.filter((c) => c.url.includes('/grouped_light/'))).toHaveLength(1);

    await inst.stop();
  });

  it('rediscovers a bridge that moved to a new IP over mDNS and reports the new config via events.config', async () => {
    const streams: ControllableStream[] = [];
    const ctx = fakeContext(
      [
        // Initial read at old IP succeeds
        {
          match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
          body: { errors: [], data: sampleHueResources() },
          once: true,
        },
        // Three reconnect attempts at old IP fail (503)
        { match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`, status: 503, body: '' },
        // Full read at the NEW IP succeeds
        {
          match: `GET https://${BRIDGE_A_NEW_HOST}/clip/v2/resource`,
          body: { errors: [], data: sampleHueResources() },
        },
      ],
      undefined,
      {
        mdns: {
          '_hue._tcp': [
            {
              name: 'Living Bridge',
              host: 'hue-a.local.',
              addresses: [BRIDGE_A_NEW_HOST],
              port: 443,
              txt: { bridgeid: BRIDGE_A_ID, modelid: 'BSB002' },
            },
          ],
        },
      },
    );

    const events = recordEvents();
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          onOpenStream() {
            const slot: ControllableStream = { push() {}, close() {}, fail() {} };
            streams.push(slot);
            return slot;
          },
        }),
    });

    const inst = await integration.start(ctx, baseConfig, events);
    expect(events.healths).toEqual([true]);

    // Old IP goes away.
    streams[0]?.fail(new Error('network unreachable'));
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    // Backoff attempt 1 (1s), attempt 2 (2s), attempt 3 (4s -> triggers mDNS rediscovery and switches to new IP).
    ctx.advance(1_000);
    await flushMicrotasks();
    ctx.advance(2_000);
    await flushMicrotasks();
    expect(events.configs).toEqual([]);

    ctx.advance(4_000);
    await flushMicrotasks();
    expect(events.configs).toEqual([{ ...baseConfig, host: BRIDGE_A_NEW_HOST, port: 443 }]);
    expect(events.healths).toEqual([true, false, true]);

    await inst.stop();
  });

  it('marks unhealthy, logs pair-again, and stops retrying on HTTP 401 from the bridge', async () => {
    const errors: { msg: string; fields?: Record<string, unknown> }[] = [];
    const ctx = fakeContext([]);
    ctx.log.error = (msg, fields) => errors.push({ msg, fields });

    const events = recordEvents();
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          onOpenStream() {
            return Promise.reject(
              new HueStreamHttpError(401, JSON.stringify({ errors: [{ description: 'unauthorized' }] })),
            );
          },
        }),
    });

    const inst = await integration.start(ctx, baseConfig, events);
    expect(events.healths).toEqual([false]);
    expect(events.healths).toEqual([false]);
    expect(events.healthReasons).toEqual(['auth_revoked']);
    expect(errors).toHaveLength(1);
    expect(errors[0]?.fields).toMatchObject({
      bridgeId: BRIDGE_A_ID,
      status: 401,
      reason: 'auth_revoked',
    });

    // Does not keep retrying after 401; actions return not_allowed.
    const callsBefore = ctx.calls.length;
    ctx.advance(120_000);
    await flushMicrotasks();
    expect(ctx.calls.length).toBe(callsBefore);
    expect(
      await inst.act(
        actionRequest({
          deviceKey: 'dev-lamp',
          capabilityKey: 'light:light-lamp',
          kind: 'light',
          action: { kind: 'turn_on' },
        }),
      ),
    ).toMatchObject({ outcome: 'failed', errorCode: 'not_allowed' });

    await inst.stop();

    // Also verify transitioning from an ordinary network drop (`health(false)`) to `401` on reconnect still reports `auth_revoked`.
    const streams2: ControllableStream[] = [];
    let openAttempt = 0;
    const ctx2 = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
      },
    ]);
    const events2 = recordEvents();
    const integration2 = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          onOpenStream() {
            openAttempt += 1;
            if (openAttempt === 1) {
              const slot: ControllableStream = { push() {}, close() {}, fail() {} };
              streams2.push(slot);
              return slot;
            }
            return Promise.reject(
              new HueStreamHttpError(403, JSON.stringify({ errors: [{ description: 'forbidden' }] })),
            );
          },
        }),
    });
    const inst2 = await integration2.start(ctx2, baseConfig, events2);
    streams2[0]?.fail(new Error('network drop'));
    await flushMicrotasks();
    ctx2.advance(1_000);
    await flushMicrotasks();
    expect(events2.healths).toEqual([true, false, false]);
    expect(events2.healthReasons).toEqual([undefined, undefined, 'auth_revoked']);
    await inst2.stop();
  });

  it('detects a silent dead bridge via keepalive, reconnects with backoff + full read, and stops cleanly', async () => {
    const streams: ControllableStream[] = [];
    const updatedResources = sampleHueResources().map((r) =>
      r.id === 'light-lamp' ? { ...r, on: { on: false }, dimming: { brightness: 20 } } : r,
    );
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
        once: true,
      },
      // Reconnect full read returns updated state.
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: updatedResources },
      },
    ]);

    const events = recordEvents();
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          onOpenStream() {
            const slot: ControllableStream = { push() {}, close() {}, fail() {} };
            streams.push(slot);
            return slot;
          },
        }),
    });

    const inst = await integration.start(ctx, baseConfig, events);
    expect(events.healths).toEqual([true]);

    // 60s of silence -> keepalive fails -> marks unhealthy + stale.
    ctx.advance(60_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);
    expect(inst.stateOf('dev-lamp', 'light:light-lamp')?.stale).toBe(true);

    // 1s backoff -> full read catches updated state -> healthy again.
    ctx.advance(1_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false, true]);
    expect(inst.stateOf('dev-lamp', 'light:light-lamp')).toMatchObject({
      stale: false,
      on: false,
      brightness: 20,
    });

    // Idempotent stop prevents any further reconnects.
    await inst.stop();
    await inst.stop();
    const callsAfterStop = ctx.calls.length;
    streams[1]?.fail(new Error('closed'));
    ctx.advance(120_000);
    await flushMicrotasks();
    expect(ctx.calls.length).toBe(callsAfterStop);
  });

  it('parses chunked SSE streams including CRLF split across chunks', () => {
    const parser = new SseParser();
    // Split \r\n right between \r and \n mid-event (must NOT emit a premature blank-line dispatch).
    expect(parser.push('id: 1:0\r')).toEqual([]);
    expect(parser.push('')).toEqual([]);
    expect(parser.push('\ndata: {"a":1}\r')).toEqual([]);
    expect(parser.push('\n\r')).toEqual([{ id: '1:0', event: 'message', data: '{"a":1}' }]);
    // Leading \n completes the split trailing \r\n without emitting an extra event.
    expect(parser.push('\ndata: {"b":2}\r\n\r\n')).toEqual([
      { id: '1:0', event: 'message', data: '{"b":2}' },
    ]);
  });

  it('validates HueConfigSchema and rejects invalid bridge IDs or non-443 ports', () => {
    expect(hue.configSchema.safeParse(baseConfig).success).toBe(true);
    expect(hue.configSchema.safeParse({ ...baseConfig, bridgeId: 'not-a-bridge-id' }).success).toBe(false);
    expect(hue.configSchema.safeParse({ ...baseConfig, port: 8443 }).success).toBe(false);
  });
});
