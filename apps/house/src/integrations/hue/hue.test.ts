import { HouseSetupStep, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { fakeContext, recordEvents } from '../testing.js';
import { createHueIntegration, hue } from './index.js';
import { sampleHueResources } from './mapper.test.js';
import { HueTlsError } from './tls.js';
import {
  createFetchHueTransportFactory,
  type HueEventStreamHandle,
  type HueTransportFactory,
  type SseMessage,
  SseParser,
} from './transport.js';
import type { HueConfig } from './types.js';

const BRIDGE_A_ID = '001788fffe123456';
const BRIDGE_B_ID = '001788fffeabcdef';
const BRIDGE_A_HOST = '192.0.2.10';
const BRIDGE_B_HOST = '198.51.100.20';

async function flushMicrotasks(turns = 8): Promise<void> {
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
    onOpenStream?: (attempt: number) => ControllableStream | Promise<never>;
  } = {},
): HueTransportFactory {
  const base = createFetchHueTransportFactory(ctx, { probeCertificate: options.probeCertificate });
  let streamAttempt = 0;

  return {
    probeCertificate: (host, port, probeOpts) => base.probeCertificate(host, port, probeOpts),
    createTransport(tOpts) {
      const inner = base.createTransport(tOpts);
      return {
        request: (req) => inner.request(req),
        close: () => inner.close(),
        async openEventStream(streamOpts): Promise<HueEventStreamHandle> {
          if (!options.onOpenStream) return inner.openEventStream(streamOpts);
          streamAttempt += 1;
          const result = await options.onOpenStream(streamAttempt);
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

          // Connect controller callbacks to parser + done promise.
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
          // Entry without bridgeid must be ignored.
          {
            name: 'Unknown service',
            host: 'other.local.',
            addresses: ['203.0.113.5'],
            port: 443,
            txt: {},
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
  it('sets up a discovered bridge (Signify CA) and retries until the link button is pressed', async () => {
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
        body: [{ success: { username: 'demo-app-key-1', clientkey: 'demo-client-key-1' } }],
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
        clientKey: 'demo-client-key-1',
        name: 'Living Bridge',
        modelId: 'BSB002',
        tls: { mode: 'signify_ca' },
      },
    });
    // Confirm POST /api sent devicetype and generateclientkey: true.
    const postCall = ctx.calls.find((c) => c.method === 'POST' && c.url.endsWith('/api'));
    expect(JSON.parse(postCall?.body ?? '{}')).toEqual({
      devicetype: 'whombat#house',
      generateclientkey: true,
    });
  });

  it('sets up a legacy self-signed bridge from a typed address and pins its fingerprint', async () => {
    const pin = 'B'.repeat(64);
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_B_HOST}/api/0/config`,
        body: { name: 'Garden Bridge', bridgeid: BRIDGE_B_ID, modelid: 'BSB002' },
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
          probeCertificate: async () => ({
            tls: { mode: 'pinned', certSha256: pin },
            certBridgeId: BRIDGE_B_ID,
            fingerprint256: pin,
          }),
        }),
    });

    const step1 = await integration.beginSetup(ctx, { found: null, host: BRIDGE_B_HOST });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') throw new Error('Expected step');

    const done = await integration.continueSetup(ctx, step1.state, { kind: 'pressed' });
    expect(done).toMatchObject({
      kind: 'done',
      uniqueKey: BRIDGE_B_ID,
      title: 'Garden Bridge',
      config: {
        bridgeId: BRIDGE_B_ID,
        host: BRIDGE_B_HOST,
        tls: { mode: 'pinned', certSha256: pin },
      },
    });
  });

  it('prompts for a bridge address when neither discovered item nor host is given', async () => {
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}:8443/api/0/config`,
        body: { name: 'Studio Hue', bridgeid: BRIDGE_A_ID, modelid: 'BSB003' },
      },
    ]);
    const integration = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => ({
            tls: { mode: 'signify_ca' },
            certBridgeId: BRIDGE_A_ID,
            fingerprint256: 'A'.repeat(64),
          }),
        }),
    });

    const s0 = await integration.beginSetup(ctx, { found: null, host: null });
    expect(s0.kind).toBe('step');
    if (s0.kind !== 'step') throw new Error('Expected host form step');
    expect(s0.step.kind).toBe('form');
    expect(s0.step.stepKey).toBe('hue.enter_host');

    const s1 = await integration.continueSetup(ctx, s0.state, {
      kind: 'form',
      values: { host: `${BRIDGE_A_HOST}:8443` },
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
    // Initial attempt at t=0 + retries at 2s, 4s, 6s.
    expect(ctx.calls.filter((c) => c.method === 'POST')).toHaveLength(4);
  });

  it('returns structured refusal codes for unreachable, invalid, bad TLS, v1 bridge, missing CLIP v2, and abort', async () => {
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

    // 2. Untrusted TLS certificate
    const ctxTls = fakeContext();
    const tlsInt = createHueIntegration({
      transportFactory: (c) =>
        makeTestTransportFactory(c as ReturnType<typeof fakeContext>, {
          probeCertificate: async () => {
            throw new HueTlsError('untrusted', 'Certificate is not signed by Signify');
          },
        }),
    });
    expect(await tlsInt.beginSetup(ctxTls, { found: null, host: BRIDGE_A_HOST })).toMatchObject({
      kind: 'error',
      errorCode: 'refused',
      detail: 'Certificate is not signed by Signify',
    });

    // 3. Invalid host & non-Hue JSON
    const ctxNotFound = fakeContext([
      { match: `GET https://${BRIDGE_A_HOST}/api/0/config`, body: { hello: 'world' } },
    ]);
    const nfInt = createHueIntegration({
      transportFactory: (c) => makeTestTransportFactory(c as ReturnType<typeof fakeContext>),
    });
    expect(await nfInt.beginSetup(ctxNotFound, { found: null, host: '   ' })).toMatchObject({
      kind: 'error',
      errorCode: 'not_found',
    });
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
          probeCertificate: async () => ({
            tls: { mode: 'signify_ca' },
            certBridgeId: BRIDGE_A_ID,
            fingerprint256: 'A'.repeat(64),
          }),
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
          probeCertificate: async () => ({
            tls: { mode: 'signify_ca' },
            certBridgeId: BRIDGE_A_ID,
            fingerprint256: 'A'.repeat(64),
          }),
        }),
    });
    const noV2Step = await noV2Int.beginSetup(ctxNoV2, { found: null, host: BRIDGE_A_HOST });
    if (noV2Step.kind !== 'step') throw new Error('Expected step');
    expect(await noV2Int.continueSetup(ctxNoV2, noV2Step.state, { kind: 'pressed' })).toMatchObject({
      kind: 'error',
      errorCode: 'unsupported_model',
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
          probeCertificate: async () => ({
            tls: { mode: 'signify_ca' },
            certBridgeId: BRIDGE_A_ID,
            fingerprint256: 'A'.repeat(64),
          }),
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
          probeCertificate: async () => ({
            tls: { mode: 'signify_ca' },
            certBridgeId: BRIDGE_A_ID,
            fingerprint256: 'A'.repeat(64),
          }),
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
          probeCertificate: async () => ({
            tls: { mode: 'signify_ca' },
            certBridgeId: BRIDGE_A_ID,
            fingerprint256: 'A'.repeat(64),
          }),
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

describe('Hue live instance: SSE push, actions, rate limits, outage recovery, and stop', () => {
  const baseConfig: HueConfig = {
    bridgeId: BRIDGE_A_ID,
    host: BRIDGE_A_HOST,
    port: 443,
    appKey: 'demo-app-key',
    name: 'Living Bridge',
    modelId: 'BSB002',
    tls: { mode: 'signify_ca' },
  };

  it('reads devices, pushes live SSE updates and button presses, and ignores malformed SSE payloads', async () => {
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
    expect(events.healths).toEqual([true]);
    expect(events.deviceLists).toHaveLength(1);
    expect(events.pressed).toEqual([]); // Historical button_report must NOT replay on start.

    // Malformed SSE payload never crashes or drops health.
    stream.slot.push(': hi\n\ndata: {not json\n\n');
    expect(events.healths).toEqual([true]);

    // Push a light update + contact close + live dimmer press.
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
        status: 403,
        body: { errors: [{ description: 'unauthorized user' }] },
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

    // Light turn_on with brightness + color
    const r1 = await inst.act({
      deviceKey: 'dev-lamp',
      capabilityKey: 'light:light-lamp',
      kind: 'light',
      action: { kind: 'turn_on', brightness: 60, rgb: [255, 120, 40] },
    });
    expect(r1).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Light 207 communication issues -> not_confirmed
    const r2 = await inst.act({
      deviceKey: 'dev-lamp',
      capabilityKey: 'light:light-lamp',
      kind: 'light',
      action: { kind: 'turn_off' },
    });
    expect(r2).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });

    // 403 -> not_allowed
    const r3 = await inst.act({
      deviceKey: 'dev-lamp',
      capabilityKey: 'light:light-lamp',
      kind: 'light',
      action: { kind: 'toggle' },
    });
    expect(r3).toEqual({ outcome: 'failed', errorCode: 'not_allowed', detail: 'unauthorized user' });

    // 400 -> refused
    const r4 = await inst.act({
      deviceKey: 'dev-lamp',
      capabilityKey: 'light:light-lamp',
      kind: 'light',
      action: { kind: 'set_color_temp', colorTempK: 3000 },
    });
    expect(r4).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'invalid mirek value' });

    // Network drop (no remaining recorded reply for light-lamp) -> not_confirmed
    const r5 = await inst.act({
      deviceKey: 'dev-lamp',
      capabilityKey: 'light:light-lamp',
      kind: 'light',
      action: { kind: 'turn_off' },
    });
    expect(r5.outcome).toBe('not_confirmed');
    expect(r5.errorCode).toBe('not_confirmed');

    // Smart plug, grouped_light, and scene recall
    expect(
      await inst.act({
        deviceKey: 'dev-plug',
        capabilityKey: 'light:light-plug',
        kind: 'switch',
        action: { kind: 'toggle' },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await inst.act({
        deviceKey: 'group:room-living',
        capabilityKey: 'grouped_light:gl-living',
        kind: 'light',
        action: { kind: 'set_brightness', brightness: 40 },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    expect(
      await inst.act({
        deviceKey: 'group:room-living',
        capabilityKey: 'scene:scene-relax',
        kind: 'scene',
        action: { kind: 'activate_scene' },
      }),
    ).toEqual({ outcome: 'done', errorCode: null, detail: null });

    // Local validation errors: no_entity, read_only, unavailable, unsupported
    expect(
      await inst.act({
        deviceKey: 'missing',
        capabilityKey: 'light:x',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'no_entity', detail: null });

    expect(
      await inst.act({
        deviceKey: 'dev-motion',
        capabilityKey: 'motion:motion-1',
        kind: 'binary',
        action: { kind: 'turn_on' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'read_only', detail: null });

    expect(
      await inst.act({
        deviceKey: 'dev-porch',
        capabilityKey: 'light:light-porch',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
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

    // Queue 2 light commands: first dispatches immediately (gets 429, retries after 200ms); second waits 100ms.
    const l1 = inst.act({
      deviceKey: 'dev-lamp',
      capabilityKey: 'light:light-lamp',
      kind: 'light',
      action: { kind: 'turn_off' },
    });
    const l2 = inst.act({
      deviceKey: 'dev-lamp',
      capabilityKey: 'light:light-lamp',
      kind: 'light',
      action: { kind: 'turn_on' },
    });
    await flushMicrotasks();
    const lightCalls = () => ctx.calls.filter((c) => c.url.endsWith('/light/light-lamp')).length;
    expect(lightCalls()).toBe(1);

    ctx.advance(100);
    await flushMicrotasks();
    expect(lightCalls()).toBe(2); // Second light command dispatched at t=100ms.

    ctx.advance(100); // t=200ms -> first light command's 429 retry runs.
    await flushMicrotasks();
    expect(await l1).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(await l2).toEqual({ outcome: 'done', errorCode: null, detail: null });
    expect(lightCalls()).toBe(3);

    // Queue 2 group-lane commands (grouped_light + scene recall): second waits 1,000 ms.
    const g1 = inst.act({
      deviceKey: 'group:room-living',
      capabilityKey: 'grouped_light:gl-living',
      kind: 'light',
      action: { kind: 'turn_off' },
    });
    const g2 = inst.act({
      deviceKey: 'group:room-living',
      capabilityKey: 'scene:scene-relax',
      kind: 'scene',
      action: { kind: 'activate_scene' },
    });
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

  it('reports health loss on disconnect, reconnects with backoff, runs a full read, and stops cleanly', async () => {
    const streams: ControllableStream[] = [];
    const updatedResources = sampleHueResources().map((r) =>
      r.id === 'light-lamp' ? { ...r, on: { on: false }, dimming: { brightness: 20 } } : r,
    );

    const ctx = fakeContext([
      // Initial full read
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
        once: true,
      },
      // First reconnect full read fails (503) -> triggers exponential backoff (2s)
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        status: 503,
        body: '',
        once: true,
      },
      // Second reconnect full read succeeds with updated state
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
    expect(inst.stateOf('dev-lamp', 'light:light-lamp')?.stale).toBe(false);

    // Bridge drops SSE stream -> marks unhealthy + stale, refuses actions with not_answering.
    streams[0]?.fail(new Error('socket hang up'));
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);
    expect(inst.stateOf('dev-lamp', 'light:light-lamp')?.stale).toBe(true);
    expect(
      await inst.act({
        deviceKey: 'dev-lamp',
        capabilityKey: 'light:light-lamp',
        kind: 'light',
        action: { kind: 'turn_on' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'not_answering', detail: null });

    // Backoff 1: 1,000 ms -> full read gets 503 -> stays down.
    ctx.advance(1_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    // Backoff 2: 2,000 ms -> full read succeeds with new state -> healthy again and SSE reopened!
    ctx.advance(1_999);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    ctx.advance(1);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false, true]);
    expect(inst.stateOf('dev-lamp', 'light:light-lamp')).toMatchObject({
      stale: false,
      on: false,
      brightness: 20,
    });
    expect(streams).toHaveLength(2);

    // Stop (and second idempotent stop) prevents any further reconnects.
    await inst.stop();
    await inst.stop();
    const callsAfterStop = ctx.calls.length;
    streams[1]?.fail(new Error('closed'));
    ctx.advance(120_000);
    await flushMicrotasks();
    expect(ctx.calls.length).toBe(callsAfterStop);
  });

  it('detects a silent dead bridge via the idle keepalive probe and recovers when it answers again', async () => {
    const streams: ControllableStream[] = [];
    const ctx = fakeContext([
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
      },
      // Keepalive probe fails (no reply registered for /clip/v2/resource/bridge)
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

    // Advance 60s of silence -> keepalive probe runs, fails, tears down stream, marks unhealthy.
    ctx.advance(60_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false]);

    // After 1s backoff, reconnect full read succeeds -> healthy again.
    ctx.advance(1_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([true, false, true]);

    // Aborting ctx.signal tears down cleanly.
    ctx.abort();
    await flushMicrotasks();
    expect(
      await inst.act({
        deviceKey: 'dev-lamp',
        capabilityKey: 'light:light-lamp',
        kind: 'light',
        action: { kind: 'turn_off' },
      }),
    ).toEqual({ outcome: 'failed', errorCode: 'not_answering', detail: null });
  });

  it('recovers automatically when the bridge is offline at startup', async () => {
    const streams: ControllableStream[] = [];
    const ctx = fakeContext([
      { match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`, status: 503, body: '', once: true },
      {
        match: `GET https://${BRIDGE_A_HOST}/clip/v2/resource`,
        body: { errors: [], data: sampleHueResources() },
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
    expect(events.healths).toEqual([false]);
    expect(inst.devices()).toEqual([]);

    ctx.advance(1_000);
    await flushMicrotasks();
    expect(events.healths).toEqual([false, true]);
    expect(inst.devices().length).toBeGreaterThan(0);

    await inst.stop();
  });

  it('parses chunked SSE streams across CRLF and multi-line data blocks', () => {
    const parser = new SseParser();
    expect(parser.push(': hi\r\nid: 1:0\r\ndata: [{"type":')).toEqual([]);
    expect(parser.push('"update",\r\ndata: "data":[]}]\r\n\r\n')).toEqual([
      { id: '1:0', event: 'message', data: '[{"type":"update",\n"data":[]}]' },
    ]);
  });

  it('validates HueConfigSchema and rejects invalid bridge IDs or certificate pins', () => {
    expect(hue.configSchema.safeParse(baseConfig).success).toBe(true);
    expect(
      hue.configSchema.safeParse({
        ...baseConfig,
        bridgeId: 'not-a-bridge-id',
      }).success,
    ).toBe(false);
    expect(
      hue.configSchema.safeParse({
        ...baseConfig,
        tls: { mode: 'pinned', certSha256: 'short' },
      }).success,
    ).toBe(false);
  });
});
