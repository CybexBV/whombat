import { getEventListeners } from 'node:events';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HouseNameKey, HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { actionRequest, fakeContext, recordEvents } from '../testing.js';
import { createHomeWizardIntegration, homewizard } from './index.js';
import {
  BACKOFF_BASE_MS,
  REDISCOVER_AFTER_FAILURES,
  V1_POLL_INTERVAL_MS,
  V2_POLL_INTERVAL_MS,
  WS_BATTERIES_POLL_INTERVAL_MS,
  WS_PROBE_TIMEOUT_MS,
  WS_SILENCE_PROBE_MS,
  WS_SYSTEM_POLL_INTERVAL_MS,
} from './instance.js';
import {
  generateLocalUserName,
  HOMEWIZARD_TEXT_KEYS,
  HomeWizardConfigSchema,
  V2_PAIR_POLL_INTERVAL_MS,
  V2_PAIR_WINDOW_SECONDS,
} from './setup.js';
import { HomeWizardTlsError } from './tls.js';
import {
  type HomeWizardHttpsRequest,
  type HomeWizardHttpsResponse,
  HomeWizardNetworkError,
  HomeWizardTimeoutError,
  type HomeWizardTransport,
  type HomeWizardWebSocket,
  type HomeWizardWsOptions,
} from './transport.js';

interface RecordedHttpsReply {
  match: string | RegExp;
  status?: number;
  body?: unknown;
  peerCertId?: string | null;
  error?: Error;
  once?: boolean;
}

class FakeWs implements HomeWizardWebSocket {
  readonly sent: string[] = [];
  closed = false;
  terminated = false;
  readonly opts: HomeWizardWsOptions;
  #onOpen: (() => void)[] = [];
  #onMessage: ((text: string) => void)[] = [];
  #onClose: ((code: number, reason: string) => void)[] = [];
  #onError: ((err: Error) => void)[] = [];
  #onUnexpected: ((status: number) => void)[] = [];

  constructor(opts: HomeWizardWsOptions) {
    this.opts = opts;
  }

  send(text: string): void {
    this.sent.push(text);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const fn of this.#onClose) fn(1000, 'closed');
  }

  terminate(): void {
    this.terminated = true;
    this.close();
  }

  onOpen(fn: () => void): void {
    this.#onOpen.push(fn);
  }

  onMessage(fn: (text: string) => void): void {
    this.#onMessage.push(fn);
  }

  onClose(fn: (code: number, reason: string) => void): void {
    this.#onClose.push(fn);
  }

  onError(fn: (err: Error) => void): void {
    this.#onError.push(fn);
  }

  onUnexpectedResponse(fn: (status: number) => void): void {
    this.#onUnexpected.push(fn);
  }

  emitOpen(): void {
    for (const fn of this.#onOpen) fn();
  }

  emitJson(payload: unknown): void {
    const text = JSON.stringify(payload);
    for (const fn of this.#onMessage) fn(text);
  }

  emitRaw(text: string): void {
    for (const fn of this.#onMessage) fn(text);
  }

  emitDrop(code = 1006, reason = 'dropped'): void {
    this.closed = true;
    for (const fn of this.#onError) fn(new Error(reason));
    for (const fn of this.#onClose) fn(code, reason);
  }

  emitUnexpected(status: number): void {
    for (const fn of this.#onUnexpected) fn(status);
  }
}

function fakeTransport(httpsReplies: RecordedHttpsReply[] = []) {
  const httpsCalls: HomeWizardHttpsRequest[] = [];
  const sockets: FakeWs[] = [];
  const pinnedSessions: { expectedCertId: string; closed: boolean }[] = [];
  const replies = [...httpsReplies];

  const transport: HomeWizardTransport = {
    async httpsRequest(_ctx, req): Promise<HomeWizardHttpsResponse> {
      httpsCalls.push(req);
      const key = `${req.method} https://${req.host}:${req.port}${req.path}`;
      const idx = replies.findIndex((r) =>
        typeof r.match === 'string' ? r.match === key : r.match.test(key),
      );
      if (idx < 0) throw new HomeWizardNetworkError(`no recorded HTTPS reply for ${key}`, true);
      const reply = replies[idx] as RecordedHttpsReply;
      if (reply.once) replies.splice(idx, 1);
      if (reply.error) throw reply.error;
      const body = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body ?? null);
      return {
        status: reply.status ?? 200,
        headers: { 'content-type': 'application/json' },
        body,
        peerCertId: reply.peerCertId !== undefined ? reply.peerCertId : req.expectedCertId,
      };
    },
    openWebSocket(_ctx, opts) {
      const ws = new FakeWs(opts);
      sockets.push(ws);
      return ws;
    },
    createPinnedSession(opts) {
      const record = { expectedCertId: opts.expectedCertId, closed: false };
      pinnedSessions.push(record);
      return {
        transport,
        close() {
          record.closed = true;
        },
      };
    },
  };

  return { transport, httpsCalls, sockets, pinnedSessions, replies };
}

async function flushAsync(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

const ADDED_NAME_KEYS = [
  'outlet',
  'energy',
  'gas',
  'water',
  'flow',
  'power_factor',
  'apparent_power',
  'reactive_power',
  'tariff',
  'average_power',
  'peak_power',
  'cycles',
  'target_power',
  'keep_on',
  'led_brightness',
  'identify',
  'battery_mode',
] as const;

describe('HomeWizard Energy integration', () => {
  it('declares metadata, shared status, network needs, valid textKeys, and TEXT.md coverage for setup and name keys', () => {
    expect(homewizard.id).toBe('homewizard');
    expect(homewizard.sharing).toBe('shared');
    expect(homewizard.network.mdns).toEqual(['_hwenergy._tcp', '_homewizard._tcp']);
    expect(homewizard.network.homePorts).toEqual([80, 443]);

    const textDoc = readFileSync(join(import.meta.dirname, 'TEXT.md'), 'utf8');
    for (const key of HOMEWIZARD_TEXT_KEYS) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
      expect(textDoc).toContain(`\`${key}\``);
    }
    for (const key of ADDED_NAME_KEYS) {
      expect(HouseNameKey.safeParse(key).success).toBe(true);
      expect(textDoc).toContain(`\`${key}\``);
    }
    expect(textDoc).toContain('| `cycles` | Cycles | Cycli |');
    expect(textDoc).toContain('| `led_brightness` | Status light brightness | Helderheid statuslampje |');
    expect(textDoc).toContain('| `identify` | Identify | Identificeren |');
    expect(textDoc).toContain('| `keep_on` | Keep on | Altijd aan |');
    expect(textDoc).toContain('| `battery_mode` | Battery mode | Batterijmodus |');

    expect(
      HomeWizardConfigSchema.safeParse({
        apiVersion: 'v1',
        host: '192.0.2.10',
        port: 80,
        serial: '3c39e7aabbcc',
        productType: 'HWE-P1',
        productName: 'P1 Meter',
        firmwareVersion: '5.18',
      }).success,
    ).toBe(true);

    expect(
      HomeWizardConfigSchema.safeParse({
        apiVersion: 'v2',
        host: '192.0.2.11',
        port: 443,
        serial: '5c2fafaabbcc',
        productType: 'HWE-P1',
        productName: 'P1 Meter',
        firmwareVersion: '6.00',
        apiSemver: '2.3.0',
        certId: 'appliance/p1dongle/5c2fafaabbcc',
        userName: 'local/whombat',
        token: '0123456789ABCDEF0123456789ABCDEF',
      }).success,
    ).toBe(true);
  });

  describe('discovery', () => {
    it('merges v2 and v1 mDNS services by serial, prefers v2, prefers IPv4, and skips unsupported models', async () => {
      const ctx = fakeContext([], undefined, {
        mdns: {
          '_homewizard._tcp': [
            {
              name: 'p1meter-aabbcc',
              host: 'p1meter-aabbcc.local.',
              addresses: ['fe80::1', '192.0.2.10'],
              port: 443,
              txt: {
                api_version: '2.3.0',
                id: 'appliance/p1dongle/5c2fafaabbcc',
                serial: '5C2FAFAABBCC',
                product_name: 'P1 Meter',
                product_type: 'HWE-P1',
              },
            },
            {
              name: 'battery-112233',
              host: 'battery-112233.local.',
              addresses: ['192.0.2.15'],
              port: 443,
              txt: {
                api_version: '2.0.1',
                id: 'appliance/battery/aabbcc112233',
                product_name: 'Plug-In Battery',
                product_type: 'HWE-BAT',
              },
            },
            {
              name: 'display-999999',
              host: 'display.local.',
              addresses: ['192.0.2.19'],
              port: 443,
              txt: { serial: '998877665544', product_type: 'HWE-DSP', product_name: 'Energy Display' },
            },
          ],
          '_hwenergy._tcp': [
            {
              name: 'p1meter-aabbcc',
              host: 'p1meter-aabbcc.local.',
              addresses: ['192.0.2.10'],
              port: 80,
              txt: {
                api_enabled: '1',
                path: '/api/v1',
                serial: '5c2fafaabbcc',
                product_name: 'P1 Meter',
                product_type: 'HWE-P1',
              },
            },
            {
              name: 'watermeter-ddeeff',
              host: 'watermeter.local.',
              addresses: ['192.0.2.20'],
              port: 80,
              txt: {
                api_enabled: '1',
                path: '/api/v1',
                serial: '112233ddeeff',
                product_name: 'Watermeter',
                product_type: 'HWE-WTR',
              },
            },
          ],
        },
      });

      const found = await homewizard.discover?.(ctx);
      expect(found).toEqual([
        {
          integration: 'homewizard',
          key: '112233ddeeff',
          name: 'HomeWizard Watermeter',
          model: 'HWE-WTR',
          host: '192.0.2.20',
          port: 80,
          alreadySetUp: false,
        },
        {
          integration: 'homewizard',
          key: '5c2fafaabbcc',
          name: 'HomeWizard P1 Meter',
          model: 'HWE-P1',
          host: '192.0.2.10',
          port: 443,
          alreadySetUp: false,
        },
        {
          integration: 'homewizard',
          key: 'aabbcc112233',
          name: 'HomeWizard Plug-In Battery',
          model: 'HWE-BAT',
          host: '192.0.2.15',
          port: 443,
          alreadySetUp: false,
        },
      ]);
    });
  });

  describe('setup', () => {
    it('generates a distinct random local/whombat-<8 hex> user name per setup', () => {
      const a = generateLocalUserName();
      const b = generateLocalUserName();
      expect(a).toMatch(/^local\/whombat-[0-9a-f]{8}$/);
      expect(b).toMatch(/^local\/whombat-[0-9a-f]{8}$/);
      expect(a).not.toBe(b);
    });

    it('asks for a host when started with neither found nor host', async () => {
      const { transport } = fakeTransport();
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();

      const res = await integ.beginSetup(ctx, { found: null, host: null });
      expect(res.kind).toBe('step');
      if (res.kind !== 'step') return;
      expect(res.step).toMatchObject({ kind: 'form', stepKey: 'homewizard.enter_host' });
    });

    it('retries POST /api/user every 1.5 s with the same random userName from setup state until the button is pressed', async () => {
      const { transport, httpsCalls } = fakeTransport([
        // Initial probe in beginSetup -> prompts press_button
        {
          match: 'POST https://192.0.2.10:443/api/user',
          status: 403,
          body: { error: 'user:creation-not-enabled' },
          once: true,
        },
        // Two retries during continueSetup before the person reaches the meter
        {
          match: 'POST https://192.0.2.10:443/api/user',
          status: 403,
          body: { error: 'user:creation-not-enabled' },
          once: true,
        },
        {
          match: 'POST https://192.0.2.10:443/api/user',
          status: 403,
          body: { error: 'user:creation-not-enabled' },
          once: true,
        },
        // Third retry succeeds after button press (echoing a valid user response)
        {
          match: 'POST https://192.0.2.10:443/api/user',
          status: 200,
          body: { name: 'local/whombat-1234abcd', token: '0123456789ABCDEF0123456789ABCDEF' },
          once: true,
        },
        {
          match: 'GET https://192.0.2.10:443/api',
          status: 200,
          body: {
            product_name: 'P1 Meter',
            product_type: 'HWE-P1',
            serial: '5c2fafaabbcc',
            firmware_version: '6.02',
            api_version: '2.3.0',
          },
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();

      const step1 = await integ.beginSetup(ctx, {
        found: {
          integration: 'homewizard',
          key: '5c2fafaabbcc',
          name: 'HomeWizard P1 Meter',
          model: 'HWE-P1',
          host: '192.0.2.10',
          port: 443,
          alreadySetUp: false,
        },
        host: null,
      });
      expect(step1.kind).toBe('step');
      if (step1.kind !== 'step') return;
      expect(step1.step).toEqual({
        kind: 'press_button',
        stepKey: 'homewizard.press_button',
        seconds: V2_PAIR_WINDOW_SECONDS,
      });
      expect(httpsCalls[0]?.expectedCertId).toBe('appliance/p1dongle/5c2fafaabbcc');
      const generatedName = (JSON.parse(httpsCalls[0]?.body ?? '{}') as { name?: string }).name ?? '';
      expect(generatedName).toMatch(/^local\/whombat-[0-9a-f]{8}$/);

      const pending = integ.continueSetup(ctx, step1.state, { kind: 'pressed' });
      await flushAsync();
      ctx.advance(V2_PAIR_POLL_INTERVAL_MS);
      await flushAsync();
      ctx.advance(V2_PAIR_POLL_INTERVAL_MS);
      const done = await pending;

      // Every retry in continueSetup kept the exact same generated name from setup state and never sent DELETE.
      const postNames = httpsCalls
        .filter((c) => c.method === 'POST' && c.path === '/api/user')
        .map((c) => (JSON.parse(c.body ?? '{}') as { name?: string }).name);
      expect(postNames).toHaveLength(4);
      expect(new Set(postNames)).toEqual(new Set([generatedName]));
      expect(httpsCalls.some((c) => c.method === 'DELETE')).toBe(false);

      expect(done.kind).toBe('done');
      if (done.kind !== 'done') return;
      expect(done.uniqueKey).toBe('5c2fafaabbcc');
      expect(done.config).toEqual({
        apiVersion: 'v2',
        host: '192.0.2.10',
        port: 443,
        serial: '5c2fafaabbcc',
        productType: 'HWE-P1',
        productName: 'P1 Meter',
        firmwareVersion: '6.02',
        apiSemver: '2.3.0',
        certId: 'appliance/p1dongle/5c2fafaabbcc',
        userName: 'local/whombat-1234abcd',
        token: '0123456789ABCDEF0123456789ABCDEF',
      });
    });

    it('returns button_not_pressed once the full 30 s retry window expires without deleting any existing user', async () => {
      const { transport, httpsCalls } = fakeTransport([
        {
          match: 'POST https://192.0.2.10:443/api/user',
          status: 403,
          body: { error: 'user:creation-not-enabled' },
        },
      ]);
      const integ = createHomeWizardIntegration({
        transport,
        previousUserName: () => 'local/whombat-existing',
      });
      const ctx = fakeContext();

      const step1 = await integ.beginSetup(ctx, { found: null, host: 'https://192.0.2.10' });
      expect(step1.kind).toBe('step');
      if (step1.kind !== 'step') return;

      const pending = integ.continueSetup(ctx, step1.state, { kind: 'pressed' });
      for (let elapsed = 0; elapsed <= V2_PAIR_WINDOW_SECONDS * 1_000; elapsed += V2_PAIR_POLL_INTERVAL_MS) {
        await flushAsync();
        ctx.advance(V2_PAIR_POLL_INTERVAL_MS);
      }
      const res = await pending;
      expect(res.kind).toBe('error');
      if (res.kind !== 'error') return;
      expect(res.errorCode).toBe('button_not_pressed');
      expect(res.detail).toBe('user:creation-not-enabled');
      // Never deletes the working previous user when pairing does not complete.
      expect(httpsCalls.some((c) => c.method === 'DELETE')).toBe(false);
    });

    it('deletes only the stored earlier local/whombat* user after pairing succeeds, and deletes config.userName on remove()', async () => {
      const { transport, httpsCalls } = fakeTransport([
        {
          match: 'POST https://192.0.2.14:443/api/user',
          status: 200,
          body: { name: 'local/whombat-new00001', token: 'NEWTOKEN000000000000000000000001' },
          peerCertId: 'appliance/p1dongle/5c2fafaabbcc',
          once: true,
        },
        {
          match: 'GET https://192.0.2.14:443/api',
          status: 200,
          body: {
            product_name: 'P1 Meter',
            product_type: 'HWE-P1',
            serial: '5c2fafaabbcc',
            firmware_version: '6.02',
            api_version: '2.3.0',
          },
          peerCertId: 'appliance/p1dongle/5c2fafaabbcc',
        },
        {
          match: 'GET https://192.0.2.14:443/api/user',
          status: 200,
          body: [
            { name: 'local/whombat-new00001', current: true },
            { name: 'local/whombat-old00001' },
            { name: 'local/whombat-otherbox' },
            { name: 'local/homeassistant' },
          ],
          once: true,
        },
        { match: 'DELETE https://192.0.2.14:443/api/user', status: 204, body: '' },
      ]);
      const integ = createHomeWizardIntegration({
        transport,
        previousUserName: () => 'local/whombat-old00001',
      });
      const ctx = fakeContext();

      const done = await integ.beginSetup(ctx, { found: null, host: 'https://192.0.2.14' });
      expect(done.kind).toBe('done');
      if (done.kind !== 'done') return;

      // Order must be POST /api/user -> GET /api -> GET /api/user -> DELETE /api/user (never DELETE before POST).
      expect(httpsCalls.map((c) => `${c.method} ${c.path}`)).toEqual([
        'POST /api/user',
        'GET /api',
        'GET /api/user',
        'DELETE /api/user',
      ]);
      expect(JSON.parse(httpsCalls[3]?.body ?? '{}')).toEqual({ name: 'local/whombat-old00001' });

      // Never touches a stored previous user name that does not start with `local/whombat`.
      const nonWhombat = fakeTransport([
        {
          match: 'POST https://192.0.2.14:443/api/user',
          status: 200,
          body: { name: 'local/whombat-new00002', token: 'NEWTOKEN000000000000000000000002' },
          peerCertId: 'appliance/p1dongle/5c2fafaabbcc',
        },
        {
          match: 'GET https://192.0.2.14:443/api',
          status: 200,
          body: {
            product_name: 'P1 Meter',
            product_type: 'HWE-P1',
            serial: '5c2fafaabbcc',
            firmware_version: '6.02',
            api_version: '2.3.0',
          },
          peerCertId: 'appliance/p1dongle/5c2fafaabbcc',
        },
      ]);
      const guardedInteg = createHomeWizardIntegration({
        transport: nonWhombat.transport,
        previousUserName: () => 'local/homeassistant',
      });
      const done2 = await guardedInteg.beginSetup(ctx, { found: null, host: 'https://192.0.2.14' });
      expect(done2.kind).toBe('done');
      expect(nonWhombat.httpsCalls.some((c) => c.method === 'DELETE')).toBe(false);

      // Removing a v2 device deletes its own `config.userName`; removing a v1 device is a no-op.
      await integ.remove?.(ctx, done.config);
      expect(httpsCalls.at(-1)?.method).toBe('DELETE');
      expect(httpsCalls.at(-1)?.path).toBe('/api/user');
      expect(httpsCalls.at(-1)?.headers?.Authorization).toBe('Bearer NEWTOKEN000000000000000000000001');
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '{}')).toEqual({ name: 'local/whombat-new00001' });

      const callsBeforeV1Remove = httpsCalls.length;
      await integ.remove?.(ctx, {
        apiVersion: 'v1',
        host: '192.0.2.30',
        port: 80,
        serial: '112233445566',
        productType: 'HWE-SKT',
        productName: 'Energy Socket',
        firmwareVersion: '5.13',
      });
      expect(httpsCalls.length).toBe(callsBeforeV1Remove);
    });

    it('uses the kWh meter press-button hint and completes immediately if button is already pressed', async () => {
      const { transport } = fakeTransport([
        {
          match: 'POST https://192.0.2.12:443/api/user',
          status: 403,
          body: { error: 'user:creation-not-enabled' },
          once: true,
        },
        {
          match: 'POST https://192.0.2.13:443/api/user',
          status: 200,
          body: { name: 'local/whombat', token: 'FEDCBA9876543210FEDCBA9876543210' },
          peerCertId: 'appliance/energymeter/aabbcc112233',
        },
        {
          match: 'GET https://192.0.2.13:443/api',
          status: 200,
          body: {
            product_name: 'kWh Meter',
            product_type: 'HWE-KWH3',
            serial: 'aabbcc112233',
            firmware_version: '6.00',
            api_version: '2.3.0',
          },
          peerCertId: 'appliance/energymeter/aabbcc112233',
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();

      const kwhStep = await integ.beginSetup(ctx, {
        found: {
          integration: 'homewizard',
          key: 'aabbcc112233',
          name: 'HomeWizard kWh Meter 3-Phase',
          model: 'HWE-KWH3',
          host: '192.0.2.12',
          port: 443,
          alreadySetUp: false,
        },
        host: null,
      });
      expect(kwhStep.kind).toBe('step');
      if (kwhStep.kind === 'step') {
        expect(kwhStep.step.stepKey).toBe('homewizard.press_button_kwh');
      }

      const immediate = await integ.beginSetup(ctx, { found: null, host: '192.0.2.13' });
      expect(immediate.kind).toBe('done');
      if (immediate.kind === 'done') {
        expect(immediate.config.apiVersion).toBe('v2');
        expect(immediate.uniqueKey).toBe('aabbcc112233');
      }
    });

    it('falls back from manual IP to v1 when v2 is unavailable, handles Local API disabled refusal, and retries', async () => {
      const { transport } = fakeTransport([
        {
          match: 'POST https://198.51.100.10:443/api/user',
          error: new HomeWizardNetworkError('ECONNREFUSED', true),
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext([
        {
          match: 'GET http://198.51.100.10/api',
          body: {
            product_type: 'HWE-SKT',
            product_name: 'Energy Socket',
            serial: '112233445566',
            firmware_version: '5.13',
            api_version: 'v1',
          },
        },
        {
          match: 'GET http://198.51.100.10/api/v1/data',
          status: 403,
          body: { error: { id: 202, description: 'API not enabled' } },
          once: true,
        },
        {
          match: 'GET http://198.51.100.10/api/v1/data',
          status: 200,
          body: { active_power_w: 12.5, total_power_import_kwh: 10.1 },
        },
      ]);

      const first = await integ.beginSetup(ctx, { found: null, host: '198.51.100.10' });
      expect(first.kind).toBe('error');
      if (first.kind !== 'error') return;
      expect(first.errorCode).toBe('refused');
      expect(first.detail).toBe('API not enabled');
      expect(first.step?.stepKey).toBe('homewizard.enable_local_api');

      const retry = await integ.continueSetup(ctx, first.state, {
        kind: 'form',
        values: { host: '198.51.100.10' },
      });
      expect(retry.kind).toBe('done');
      if (retry.kind !== 'done') return;
      expect(retry.config).toEqual({
        apiVersion: 'v1',
        host: '198.51.100.10',
        port: 80,
        serial: '112233445566',
        productType: 'HWE-SKT',
        productName: 'Energy Socket',
        firmwareVersion: '5.13',
      });
    });

    it('never downgrades to HTTP v1 when HTTPS TLS certificate verification fails', async () => {
      const { transport } = fakeTransport([
        {
          match: 'POST https://198.51.100.20:443/api/user',
          error: new HomeWizardTlsError('Certificate identity mismatch'),
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext([
        {
          match: 'GET http://198.51.100.20/api',
          body: {
            product_type: 'HWE-P1',
            product_name: 'P1 Meter',
            serial: '5c2fafaabbcc',
            firmware_version: '5.18',
            api_version: 'v1',
          },
        },
      ]);

      const res = await integ.beginSetup(ctx, { found: null, host: '198.51.100.20' });
      expect(res.kind).toBe('error');
      if (res.kind !== 'error') return;
      expect(res.errorCode).toBe('refused');
      expect(res.detail).toContain('Certificate');
      expect(ctx.calls).toHaveLength(0);
    });

    it('rejects mismatched TLS peer CN vs /api serial, user:no-storage, unsupported models, timeout, not_found, not_reached', async () => {
      const { transport } = fakeTransport([
        {
          match: 'POST https://203.0.113.10:443/api/user',
          status: 200,
          body: { name: 'local/whombat', token: 'AAAA' },
          peerCertId: 'appliance/p1dongle/001122334455',
        },
        {
          match: 'GET https://203.0.113.10:443/api',
          status: 200,
          body: {
            product_name: 'P1 Meter',
            product_type: 'HWE-P1',
            serial: '5c2fafaabbcc',
            firmware_version: '6.00',
            api_version: '2.3.0',
          },
          peerCertId: 'appliance/p1dongle/001122334455',
        },
        {
          match: 'POST https://203.0.113.11:443/api/user',
          status: 403,
          body: { error: 'user:no-storage' },
        },
        {
          match: 'POST https://203.0.113.12:443/api/user',
          error: new HomeWizardTimeoutError('Timed out'),
        },
        {
          match: 'POST https://203.0.113.13:443/api/user',
          error: new HomeWizardNetworkError('ECONNREFUSED', true),
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext([
        { match: 'GET http://203.0.113.13/api', body: { hello: 'not homewizard' } },
        {
          match: 'GET http://203.0.113.14/api',
          body: {
            product_type: 'HWE-TMP',
            product_name: 'Temp Sensor',
            serial: '112233445566',
            firmware_version: '1.0',
            api_version: 'v1',
          },
        },
      ]);

      const mismatch = await integ.beginSetup(ctx, { found: null, host: 'https://203.0.113.10' });
      expect(mismatch.kind === 'error' && mismatch.errorCode).toBe('refused');

      const noStorage = await integ.beginSetup(ctx, { found: null, host: 'https://203.0.113.11' });
      expect(noStorage.kind === 'error' && noStorage.errorCode).toBe('refused');
      if (noStorage.kind === 'error') expect(noStorage.detail).toBe('user:no-storage');

      const timedOut = await integ.beginSetup(ctx, { found: null, host: 'https://203.0.113.12' });
      expect(timedOut.kind === 'error' && timedOut.errorCode).toBe('timed_out');

      const notFound = await integ.beginSetup(ctx, { found: null, host: '203.0.113.13' });
      expect(notFound.kind === 'error' && notFound.errorCode).toBe('not_found');

      const unsupported = await integ.beginSetup(ctx, { found: null, host: 'http://203.0.113.14' });
      expect(unsupported.kind === 'error' && unsupported.errorCode).toBe('unsupported_model');

      const unreachable = await integ.beginSetup(ctx, { found: null, host: 'http://203.0.113.99' });
      expect(unreachable.kind === 'error' && unreachable.errorCode).toBe('not_reached');
    });
  });

  describe('running v1 instance (offline start, polling, outages, actions, restart)', () => {
    it('withholds device list while offline at start, then reports full capabilities once the device answers', async () => {
      const { transport } = fakeTransport();
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext([
        // Offline on first poll -> no recorded reply initially, added after start.
      ]);
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v1',
          host: '192.0.2.35',
          port: 80,
          serial: '445566778899',
          productType: 'HWE-WTR',
          productName: 'Watermeter',
          firmwareVersion: '5.10',
        },
        events,
      );

      // Must NOT emit a shrunk device list containing only `identify`.
      expect(events.healths).toEqual([false]);
      expect(events.deviceLists).toEqual([]);
      expect(inst.devices()).toEqual([]);

      // Device comes back online on the next poll.
      ctx.replies.push({
        match: 'GET http://192.0.2.35/api/v1/data',
        body: { total_liter_m3: 42.125, active_liter_lpm: 3.5 },
      });
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushAsync();

      expect(events.healths).toEqual([false, true]);
      expect(events.deviceLists).toHaveLength(1);
      expect(inst.devices()[0]?.capabilities.map((c) => c.key)).toEqual([
        'water_flow',
        'water_total',
        'identify',
      ]);

      await inst.stop();
    });

    it('polls socket readings, reveals export only when non-zero, handles outage + recovery, and stops cleanly', async () => {
      const { transport } = fakeTransport();
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext([
        {
          match: 'GET http://192.0.2.30/api/v1/data',
          body: { active_power_w: 100, total_power_import_kwh: 50.0, total_power_export_kwh: 0 },
          once: true,
        },
        {
          match: 'GET http://192.0.2.30/api/v1/state',
          body: { power_on: true, switch_lock: false, brightness: 255 },
          once: true,
        },
        {
          match: 'GET http://192.0.2.30/api/v1/data',
          body: { active_power_w: -250, total_power_import_kwh: 50.4, total_power_export_kwh: 0.25 },
          once: true,
        },
        {
          match: 'GET http://192.0.2.30/api/v1/state',
          body: { power_on: true, switch_lock: false, brightness: 255 },
          once: true,
        },
        { match: 'GET http://192.0.2.30/api/v1/data', body: '{broken', once: true },
        {
          match: 'GET http://192.0.2.30/api/v1/data',
          body: { active_power_w: 10, total_power_import_kwh: 50.6, total_power_export_kwh: 0.25 },
        },
        {
          match: 'GET http://192.0.2.30/api/v1/state',
          body: { power_on: true, switch_lock: false, brightness: 255 },
        },
      ]);
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v1',
          host: '192.0.2.30',
          port: 80,
          serial: '112233aabbcc',
          productType: 'HWE-SKT',
          productName: 'Energy Socket',
          firmwareVersion: '5.13',
        },
        events,
      );

      expect(events.healths).toEqual([true]);
      expect(inst.devices()[0]?.capabilities.some((c) => c.key === 'energy_export')).toBe(false);
      expect(inst.stateOf('112233aabbcc', 'power')).toMatchObject({ powerW: 100, direction: 'import' });
      expect(inst.stateOf('112233aabbcc', 'energy_import')?.energyKwh).toBe(50.0);

      // Next poll sees non-zero export -> adds `energy_export` and emits updated device list.
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushAsync();
      expect(inst.devices()[0]?.capabilities.some((c) => c.key === 'energy_export')).toBe(true);
      expect(inst.stateOf('112233aabbcc', 'power')).toMatchObject({ powerW: -250, direction: 'export' });
      expect(inst.stateOf('112233aabbcc', 'energy_export')?.energyKwh).toBe(0.25);

      // Malformed reply -> marks down and stale.
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushAsync();
      expect(events.healths).toEqual([true, false]);
      expect(inst.stateOf('112233aabbcc', 'power')?.stale).toBe(true);

      // Recovery on backoff tick -> clears stale and uses ±15 W idle band (10 W -> idle).
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushAsync();
      expect(events.healths).toEqual([true, false, true]);
      expect(inst.stateOf('112233aabbcc', 'power')).toMatchObject({
        powerW: 10,
        direction: 'idle',
        stale: false,
      });

      const callsBeforeStop = ctx.calls.length;
      await inst.stop();
      ctx.advance(V1_POLL_INTERVAL_MS * 10);
      await flushAsync();
      expect(ctx.calls.length).toBe(callsBeforeStop);
    });

    it('enforces Energy Socket switch_lock, controls keep_on as owner-only switch, brightness as number, and identify without pressed event', async () => {
      const { transport } = fakeTransport();
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext([
        {
          match: 'GET http://192.0.2.31/api/v1/data',
          body: { active_power_w: 80, total_power_import_kwh: 10 },
        },
        {
          match: 'GET http://192.0.2.31/api/v1/state',
          body: { power_on: true, switch_lock: true, brightness: 255 },
        },
        { match: 'PUT http://192.0.2.31/api/v1/state', body: { switch_lock: false }, once: true },
        { match: 'PUT http://192.0.2.31/api/v1/state', body: { switch_lock: true }, once: true },
        { match: 'PUT http://192.0.2.31/api/v1/state', body: { switch_lock: false }, once: true },
        {
          match: 'PUT http://192.0.2.31/api/v1/state',
          status: 400,
          body: { error: { id: 8, description: 'power_on cannot be turned off when switch_lock is on' } },
          once: true,
        },
        { match: 'PUT http://192.0.2.31/api/v1/state', body: { switch_lock: false }, once: true },
        { match: 'PUT http://192.0.2.31/api/v1/state', body: { power_on: false }, once: true },
        { match: 'PUT http://192.0.2.31/api/v1/state', body: { brightness: 128 }, once: true },
        { match: 'PUT http://192.0.2.31/api/v1/identify', body: { identify: 'ok' }, once: true },
      ]);
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v1',
          host: '192.0.2.31',
          port: 80,
          serial: '112233445566',
          productType: 'HWE-SKT',
          productName: 'Energy Socket',
          firmwareVersion: '5.13',
        },
        events,
      );

      // Switch is locked -> turning off or toggling off is refused locally without calling PUT.
      const callsBeforeLocked = ctx.calls.length;
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'toggle' },
          }),
        ),
      ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
      expect(ctx.calls.length).toBe(callsBeforeLocked);

      // `keep_on` is an owner-only switch (`input_boolean`), accepting `turn_on`, `turn_off`, `toggle`.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'keep_on',
            kind: 'switch',
            action: { kind: 'set_value', value: 'off' },
          }),
        ),
      ).toMatchObject({ outcome: 'failed', errorCode: 'unsupported' });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'keep_on',
            kind: 'switch',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(inst.stateOf('112233445566', 'keep_on')?.on).toBe(false);

      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'keep_on',
            kind: 'switch',
            action: { kind: 'toggle' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(inst.stateOf('112233445566', 'keep_on')?.on).toBe(true);

      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'keep_on',
            kind: 'switch',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(inst.stateOf('112233445566', 'keep_on')?.on).toBe(false);

      // Device-side lock refusal syncs `keep_on` back to `on: true`.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toEqual({
        outcome: 'failed',
        errorCode: 'refused',
        detail: 'power_on cannot be turned off when switch_lock is on',
      });
      expect(inst.stateOf('112233445566', 'keep_on')?.on).toBe(true);

      await inst.act(
        actionRequest({
          deviceKey: '112233445566',
          capabilityKey: 'keep_on',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      );
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(inst.stateOf('112233445566', 'switch')?.on).toBe(false);

      // LED brightness scales 50% -> 128 on v1, rejects out-of-range.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'led_brightness',
            kind: 'button',
            action: { kind: 'set_value', value: 150 },
          }),
        ),
      ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'led_brightness',
            kind: 'button',
            action: { kind: 'set_value', value: 50 },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(ctx.calls.at(-1)?.body).toBe(JSON.stringify({ brightness: 128 }));

      // Identify updates timestamp and MUST NOT emit a "pressed" automation event.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'identify',
            kind: 'button',
            action: { kind: 'press' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(inst.stateOf('112233445566', 'identify')?.lastPressedAt).not.toBeNull();
      expect(events.pressed).toEqual([]);

      // Read-only and missing entity error codes.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'power',
            kind: 'energy',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toMatchObject({ outcome: 'failed', errorCode: 'read_only' });
      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'wrong-device',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'turn_on' },
          }),
        ),
      ).toMatchObject({ outcome: 'failed', errorCode: 'no_entity' });

      await inst.stop();
    });
  });

  describe('running v2 instance (WS push, batteries polling, refusals, fallback, restart)', () => {
    it('streams WS updates, polls /api/batteries every 45 s for battery_power, supports all 6 battery modes, and exposes external P1 meters', async () => {
      const { transport, sockets, httpsCalls } = fakeTransport([
        {
          match: 'GET https://192.0.2.40:443/api/measurement',
          body: {
            power_w: 350,
            energy_import_kwh: 1000.0,
            energy_export_kwh: 200.0,
            power_l1_w: 350,
            external: [{ unique_id: 'GAS-METER-1', type: 'gas_meter', value: 512.3, unit: 'm3' }],
          },
        },
        {
          match: 'GET https://192.0.2.40:443/api/system',
          body: { status_led_brightness_pct: 100, cloud_enabled: true },
        },
        {
          match: 'GET https://192.0.2.40:443/api/batteries',
          body: {
            mode: 'zero',
            permissions: ['charge_allowed', 'discharge_allowed'],
            charge_to_full: false,
            battery_count: 1,
            power_w: -200,
            target_power_w: -200,
            max_consumption_w: 800,
            max_production_w: 800,
          },
          once: true,
        },
        // Periodic 45 s poll refreshes `power_w` which HomeWizard does not push over WS.
        {
          match: 'GET https://192.0.2.40:443/api/batteries',
          body: {
            mode: 'zero',
            permissions: ['charge_allowed', 'discharge_allowed'],
            charge_to_full: false,
            battery_count: 1,
            power_w: -580,
            target_power_w: -600,
            max_consumption_w: 800,
            max_production_w: 800,
          },
        },
        {
          match: 'PUT https://192.0.2.40:443/api/batteries',
          body: {
            mode: 'zero',
            permissions: ['charge_allowed'],
            charge_to_full: false,
            battery_count: 1,
            power_w: 400,
            target_power_w: 400,
            max_consumption_w: 800,
            max_production_w: 800,
          },
          once: true,
        },
        {
          match: 'PUT https://192.0.2.40:443/api/batteries',
          body: {
            mode: 'standby',
            permissions: [],
            charge_to_full: false,
            battery_count: 1,
            power_w: 0,
            target_power_w: 0,
            max_consumption_w: 800,
            max_production_w: 800,
          },
          once: true,
        },
        {
          match: 'PUT https://192.0.2.40:443/api/batteries',
          body: {
            mode: 'to_full',
            permissions: [],
            charge_to_full: true,
            battery_count: 1,
            power_w: 800,
            target_power_w: 800,
            max_consumption_w: 800,
            max_production_w: 800,
          },
          once: true,
        },
        {
          match: 'PUT https://192.0.2.40:443/api/batteries',
          error: new HomeWizardTimeoutError('Timed out'),
          once: true,
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v2',
          host: '192.0.2.40',
          port: 443,
          serial: '5c2fafaabbcc',
          productType: 'HWE-P1',
          productName: 'P1 Meter',
          firmwareVersion: '6.02',
          apiSemver: '2.3.0',
          certId: 'appliance/p1dongle/5c2fafaabbcc',
          userName: 'local/whombat',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      // P1 and external gas meter are separate devices; acting on the gas meter returns read_only.
      expect(inst.devices().map((d) => d.key)).toEqual(['5c2fafaabbcc', 'gas-meter-1']);
      expect(inst.stateOf('gas-meter-1', 'gas')).toMatchObject({ value: 512.3, unit: 'm³' });
      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'gas-meter-1',
            capabilityKey: 'gas',
            kind: 'sensor',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toMatchObject({ outcome: 'failed', errorCode: 'read_only' });

      const ws1 = sockets[0] as FakeWs;
      ws1.emitJson({ type: 'authorization_requested', data: { api_version: '2.3.0' } });
      ws1.emitJson({ type: 'authorized' });
      expect(JSON.parse(ws1.sent[1] ?? '')).toEqual({ type: 'subscribe', data: '*' });

      // Periodic 45 s `/api/batteries` poll updates non-pushed `battery_power` while WS stays connected.
      expect(inst.stateOf('5c2fafaabbcc', 'battery_power')?.powerW).toBe(-200);
      ctx.advance(WS_BATTERIES_POLL_INTERVAL_MS);
      await flushAsync();
      expect(inst.stateOf('5c2fafaabbcc', 'battery_power')?.powerW).toBe(-580);

      // Live measurement push + malformed frames ignored safely.
      ws1.emitRaw('not-json');
      ws1.emitJson({ type: 'error', data: { message: 'ignored' } });
      ws1.emitJson({
        type: 'measurement',
        data: {
          power_w: -420,
          energy_import_kwh: 1000.2,
          energy_export_kwh: 200.5,
          power_l1_w: -420,
          external: [{ unique_id: 'GAS-METER-1', type: 'gas_meter', value: 512.4, unit: 'm3' }],
        },
      });
      expect(inst.stateOf('5c2fafaabbcc', 'power')).toMatchObject({ powerW: -420, direction: 'export' });
      expect(inst.stateOf('gas-meter-1', 'gas')?.value).toBe(512.4);

      // API 2.3 battery mode actions send modern `permissions` and `charge_to_full`.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '5c2fafaabbcc',
            capabilityKey: 'battery_mode',
            kind: 'button',
            action: { kind: 'set_value', value: 'zero_charge_only' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({
        mode: 'zero',
        permissions: ['charge_allowed'],
        charge_to_full: false,
      });
      expect(inst.stateOf('5c2fafaabbcc', 'battery_mode')?.value).toBe('zero_charge_only');

      expect(
        await inst.act(
          actionRequest({
            deviceKey: '5c2fafaabbcc',
            capabilityKey: 'battery_mode',
            kind: 'button',
            action: { kind: 'set_value', value: 'standby' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({
        mode: 'zero',
        permissions: [],
        charge_to_full: false,
      });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: '5c2fafaabbcc',
            capabilityKey: 'battery_mode',
            kind: 'button',
            action: { kind: 'set_value', value: 'to_full' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({ charge_to_full: true });

      // Timeout -> not_confirmed.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: '5c2fafaabbcc',
            capabilityKey: 'battery_mode',
            kind: 'button',
            action: { kind: 'set_value', value: 'predictive' },
          }),
        ),
      ).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });

      // Silence probe after 60 s closes and reconnects with backoff.
      ctx.advance(WS_SILENCE_PROBE_MS);
      expect(JSON.parse(ws1.sent.at(-1) ?? '')).toEqual({ type: 'device' });
      ctx.advance(WS_PROBE_TIMEOUT_MS);
      expect(ws1.terminated).toBe(true);
      expect(events.healths).toEqual([true, false]);

      ctx.advance(BACKOFF_BASE_MS);
      expect(sockets).toHaveLength(2);
      const ws2 = sockets[1] as FakeWs;
      ws2.emitJson({ type: 'authorization_requested', data: { api_version: '2.3.0' } });
      ws2.emitJson({ type: 'authorized' });
      expect(events.healths).toEqual([true, false, true]);

      ctx.abort();
      expect(ws2.terminated).toBe(true);
      expect(getEventListeners(ctx.signal, 'abort')).toHaveLength(0);
    });

    it('terminates every refused WebSocket upgrade across three 503 refusals without leaking listeners', async () => {
      const { transport, sockets } = fakeTransport([
        { match: 'GET https://192.0.2.45:443/api/measurement', body: { power_w: 50, energy_import_kwh: 1 } },
        { match: 'GET https://192.0.2.45:443/api/system', body: { status_led_brightness_pct: 50 } },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v2',
          host: '192.0.2.45',
          port: 443,
          serial: '5c2fafaabbdd',
          productType: 'HWE-BAT',
          productName: 'Plug-In Battery',
          firmwareVersion: '2.01',
          apiSemver: '2.0.1',
          certId: 'appliance/battery/5c2fafaabbdd',
          userName: 'local/whombat',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      // First refusal -> terminates socket and schedules backoff (2 s).
      sockets[0]?.emitUnexpected(503);
      expect(sockets[0]?.terminated).toBe(true);

      // Second refusal -> terminates socket and schedules backoff (4 s).
      ctx.advance(BACKOFF_BASE_MS);
      expect(sockets).toHaveLength(2);
      sockets[1]?.emitUnexpected(503);
      expect(sockets[1]?.terminated).toBe(true);

      // Third refusal -> terminates socket cleanly.
      ctx.advance(BACKOFF_BASE_MS * 2);
      expect(sockets).toHaveLength(3);
      sockets[2]?.emitUnexpected(503);
      expect(sockets[2]?.terminated).toBe(true);

      // Only the instance's single shutdown abort listener exists while running; stop removes it completely.
      expect(getEventListeners(ctx.signal, 'abort')).toHaveLength(1);
      await inst.stop();
      expect(getEventListeners(ctx.signal, 'abort')).toHaveLength(0);
    });

    it('falls back to v2 HTTPS polling on 404 WS upgrade, terminates socket, and restarts cleanly from persisted config', async () => {
      const replies: RecordedHttpsReply[] = [
        {
          match: 'GET https://192.0.2.41:443/api/measurement',
          body: { power_w: 40, energy_import_kwh: 12.0, energy_export_kwh: 0 },
        },
        {
          match: 'GET https://192.0.2.41:443/api/system',
          body: { power_on: true, switch_lock: false, status_led_brightness_pct: 90 },
        },
        {
          match: 'PUT https://192.0.2.41:443/api/system',
          status: 400,
          body: { error: 'request:switch-lock-enabled' },
          once: true,
        },
        {
          match: 'PUT https://192.0.2.41:443/api/system',
          body: { power_on: true, switch_lock: false, status_led_brightness_pct: 90 },
        },
      ];
      const { transport, sockets } = fakeTransport(replies);
      const integ = createHomeWizardIntegration({ transport });

      const sealedConfig = HomeWizardConfigSchema.parse(
        JSON.parse(
          JSON.stringify({
            apiVersion: 'v2',
            host: '192.0.2.41',
            port: 443,
            serial: 'aa11bb22cc33',
            productType: 'HWE-SKT',
            productName: 'Energy Socket',
            firmwareVersion: '6.01',
            apiSemver: '2.3.1',
            certId: 'appliance/energysocket/aa11bb22cc33',
            userName: 'local/whombat',
            token: '0123456789ABCDEF0123456789ABCDEF',
          }),
        ),
      );

      // First run: WS 404 terminates socket and switches to 5 s v2 HTTPS polling.
      const ctx1 = fakeContext();
      const events1 = recordEvents();
      const inst1 = await integ.start(ctx1, sealedConfig, events1);
      sockets[0]?.emitUnexpected(404);
      expect(sockets[0]?.terminated).toBe(true);
      expect(events1.healths).toEqual([true]);

      expect(
        await inst1.act(
          actionRequest({
            deviceKey: 'aa11bb22cc33',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'turn_off' },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'request:switch-lock-enabled' });

      ctx1.advance(V2_POLL_INTERVAL_MS);
      await flushAsync();
      expect(sockets).toHaveLength(1);
      const keysBeforeRestart = inst1.devices()[0]?.capabilities.map((c) => c.key);
      await inst1.stop();

      // Simulate host restart: fresh context + deserialized sealed config -> same device & capability keys, actions work.
      const ctx2 = fakeContext();
      const events2 = recordEvents();
      const reparsed = HomeWizardConfigSchema.parse(JSON.parse(JSON.stringify(sealedConfig)));
      const inst2 = await integ.start(ctx2, reparsed, events2);
      expect(events2.healths).toEqual([true]);
      expect(inst2.devices()[0]?.key).toBe('aa11bb22cc33');
      expect(inst2.devices()[0]?.capabilities.map((c) => c.key)).toEqual(keysBeforeRestart);
      expect(
        await inst2.act(
          actionRequest({
            deviceKey: 'aa11bb22cc33',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'turn_on' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      await inst2.stop();
    });

    it('sends no command once the action’s deadline passed or its signal fired, and lets the signal end a request', async () => {
      const { transport, httpsCalls } = fakeTransport([
        {
          match: 'GET https://192.0.2.42:443/api/measurement',
          body: { power_w: 250, energy_import_kwh: 10 },
        },
        { match: 'GET https://192.0.2.42:443/api/system', body: { status_led_brightness_pct: 60 } },
        { match: 'PUT https://192.0.2.42:443/api/system/identify', status: 204, body: '' },
      ]);
      const ctx = fakeContext([
        {
          match: 'GET http://192.0.2.31/api/v1/data',
          body: { active_power_w: 80, total_power_import_kwh: 10 },
        },
        { match: 'GET http://192.0.2.31/api/v1/state', body: { power_on: true, switch_lock: false } },
        { match: 'PUT http://192.0.2.31/api/v1/state', body: { power_on: false } },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const socket = await integ.start(
        ctx,
        {
          apiVersion: 'v1',
          host: '192.0.2.31',
          port: 80,
          serial: '112233445566',
          productType: 'HWE-SKT',
          productName: 'Energy Socket',
          firmwareVersion: '5.13',
        },
        recordEvents(),
      );
      const off = (extra: { notAfter?: number; signal?: AbortSignal }) =>
        socket.act(
          actionRequest({
            deviceKey: '112233445566',
            capabilityKey: 'switch',
            kind: 'switch',
            action: { kind: 'turn_off' },
            ...extra,
          }),
        );
      const notReached = { outcome: 'failed', errorCode: 'not_reached', detail: null };
      expect(await off({ notAfter: ctx.now() })).toEqual(notReached);
      const gaveUp = new AbortController();
      gaveUp.abort();
      expect(await off({ signal: gaveUp.signal })).toEqual(notReached);
      expect(ctx.calls.filter((c) => c.method === 'PUT')).toHaveLength(0);
      await socket.stop();

      const meter = await integ.start(
        fakeContext(),
        {
          apiVersion: 'v2',
          host: '192.0.2.42',
          port: 443,
          serial: 'bb22cc33dd44',
          productType: 'HWE-KWH1',
          productName: 'kWh Meter 1-Phase',
          firmwareVersion: '6.00',
          apiSemver: '2.1.0',
          certId: 'appliance/energymeter/bb22cc33dd44',
          userName: 'local/whombat',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        recordEvents(),
      );
      const live = new AbortController();
      expect(
        await meter.act(
          actionRequest({
            deviceKey: 'bb22cc33dd44',
            capabilityKey: 'identify',
            kind: 'button',
            action: { kind: 'press' },
            signal: live.signal,
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      const identify = httpsCalls.find((c) => c.path === '/api/system/identify');
      expect(identify?.signal?.aborted).toBe(false);
      live.abort();
      expect(identify?.signal?.aborted).toBe(true);
      await meter.stop();
    });

    it('uses legacy battery mode payloads on API 2.1 and handles unauthorized/not_reached action errors', async () => {
      const { transport, sockets, httpsCalls } = fakeTransport([
        {
          match: 'GET https://192.0.2.42:443/api/measurement',
          body: { energy_import_kwh: 10.0, energy_export_kwh: 8.0, power_w: 250, voltage_v: 230 },
        },
        { match: 'GET https://192.0.2.42:443/api/system', body: { status_led_brightness_pct: 60 } },
        {
          match: 'GET https://192.0.2.42:443/api/batteries',
          status: 404,
          body: { error: 'request:not-found' },
        },
        {
          match: 'PUT https://192.0.2.42:443/api/batteries',
          body: {
            mode: 'standby',
            power_w: 0,
            target_power_w: 0,
            max_consumption_w: 800,
            max_production_w: 800,
          },
          once: true,
        },
        {
          match: 'PUT https://192.0.2.42:443/api/system',
          body: { status_led_brightness_pct: 40 },
          once: true,
        },
        { match: 'PUT https://192.0.2.42:443/api/system/identify', status: 204, body: '', once: true },
        {
          match: 'PUT https://192.0.2.42:443/api/system/identify',
          status: 401,
          body: { error: 'user:unauthorized' },
          once: true,
        },
        {
          match: 'PUT https://192.0.2.42:443/api/system/identify',
          error: new HomeWizardNetworkError('ECONNREFUSED', true),
          once: true,
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v2',
          host: '192.0.2.42',
          port: 443,
          serial: 'bb22cc33dd44',
          productType: 'HWE-KWH1',
          productName: 'kWh Meter 1-Phase',
          firmwareVersion: '6.00',
          apiSemver: '2.1.0',
          certId: 'appliance/energymeter/bb22cc33dd44',
          userName: 'local/whombat',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      expect(events.deviceLists).toHaveLength(1);
      expect(inst.devices()[0]?.capabilities.some((c) => c.key === 'battery_mode')).toBe(false);

      const ws = sockets[0] as FakeWs;
      ws.emitJson({ type: 'authorization_requested', data: { api_version: '2.1.0' } });
      ws.emitJson({ type: 'authorized' });
      ws.emitJson({
        type: 'batteries',
        data: { mode: 'zero', power_w: 0, target_power_w: 0, max_consumption_w: 800, max_production_w: 800 },
      });

      expect(events.deviceLists).toHaveLength(2);
      const batModeCap = inst.devices()[0]?.capabilities.find((c) => c.key === 'battery_mode');
      expect(batModeCap?.meta.options).toEqual(['zero', 'standby', 'to_full']);

      // API 2.1 sends legacy `{ mode: 'standby' }` without `permissions` or `charge_to_full`.
      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'bb22cc33dd44',
            capabilityKey: 'battery_mode',
            kind: 'button',
            action: { kind: 'set_value', value: 'standby' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({ mode: 'standby' });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'bb22cc33dd44',
            capabilityKey: 'led_brightness',
            kind: 'button',
            action: { kind: 'set_value', value: 40 },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({ status_led_brightness_pct: 40 });

      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'bb22cc33dd44',
            capabilityKey: 'identify',
            kind: 'button',
            action: { kind: 'press' },
          }),
        ),
      ).toMatchObject({ outcome: 'done' });
      expect(events.pressed).toEqual([]);

      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'bb22cc33dd44',
            capabilityKey: 'identify',
            kind: 'button',
            action: { kind: 'press' },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'not_allowed', detail: 'user:unauthorized' });
      expect(
        await inst.act(
          actionRequest({
            deviceKey: 'bb22cc33dd44',
            capabilityKey: 'identify',
            kind: 'button',
            action: { kind: 'press' },
          }),
        ),
      ).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });

      await inst.stop();
    });

    it('polls /api/system while WS is up on Energy Sockets to track external on/off changes and uses a pinned session', async () => {
      const { transport, httpsCalls, sockets, pinnedSessions } = fakeTransport([
        {
          match: 'GET https://192.0.2.43:443/api/measurement',
          body: { energy_import_kwh: 12.5, energy_export_kwh: 0, power_w: 95 },
        },
        {
          match: 'GET https://192.0.2.43:443/api/system',
          body: { power_on: true, switch_lock: false, status_led_brightness_pct: 80 },
          once: true,
        },
        {
          match: 'GET https://192.0.2.43:443/api/system',
          body: { power_on: false, switch_lock: false, status_led_brightness_pct: 80 },
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v2',
          host: '192.0.2.43',
          port: 443,
          serial: 'aa11bb22cc44',
          productType: 'HWE-SKT',
          productName: 'Energy Socket',
          firmwareVersion: '6.05',
          apiSemver: '2.3.1',
          certId: 'appliance/energysocket/aa11bb22cc44',
          userName: 'local/whombat-abcd1234',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      expect(pinnedSessions).toEqual([
        { expectedCertId: 'appliance/energysocket/aa11bb22cc44', closed: false },
      ]);
      expect(inst.stateOf('aa11bb22cc44', 'switch')?.on).toBe(true);

      const ws = sockets[0] as FakeWs;
      ws.emitJson({ type: 'authorization_requested', data: { api_version: '2.3.1' } });
      ws.emitJson({ type: 'authorized' });

      // WS system frame omits power_on (as on real sockets), preserving current power_on until poll runs.
      ws.emitJson({ type: 'system', data: { status_led_brightness_pct: 50 } });
      expect(inst.stateOf('aa11bb22cc44', 'switch')?.on).toBe(true);
      expect(inst.stateOf('aa11bb22cc44', 'led_brightness')?.value).toBe(50);

      // After WS_SYSTEM_POLL_INTERVAL_MS, /api/system poll discovers socket was turned off externally.
      ctx.advance(WS_SYSTEM_POLL_INTERVAL_MS);
      await flushAsync();
      expect(httpsCalls.filter((c) => c.path === '/api/system')).toHaveLength(2);
      expect(inst.stateOf('aa11bb22cc44', 'switch')?.on).toBe(false);

      await inst.stop();
      expect(pinnedSessions[0]?.closed).toBe(true);

      // No further /api/system polls after stop().
      const callsAfterStop = httpsCalls.length;
      ctx.advance(WS_SYSTEM_POLL_INTERVAL_MS * 2);
      await flushAsync();
      expect(httpsCalls.length).toBe(callsAfterStop);
    });

    it('keeps capabilities and external meters (marked unavailable) across partial WS frames without re-emitting devices', async () => {
      const { transport, sockets } = fakeTransport([
        {
          match: 'GET https://192.0.2.44:443/api/measurement',
          body: {
            energy_import_kwh: 100,
            energy_export_kwh: 10,
            power_w: 300,
            voltage_l1_v: 230.2,
            external: [{ unique_id: 'GAS99', type: 'gas_meter', value: 500.1, unit: 'm3' }],
          },
        },
        { match: 'GET https://192.0.2.44:443/api/system', body: { status_led_brightness_pct: 60 } },
        { match: 'GET https://192.0.2.44:443/api/batteries', body: { battery_count: 0 } },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v2',
          host: '192.0.2.44',
          port: 443,
          serial: '5c2faf112233',
          productType: 'HWE-P1',
          productName: 'P1 Meter',
          firmwareVersion: '6.02',
          apiSemver: '2.3.0',
          certId: 'appliance/p1dongle/5c2faf112233',
          userName: 'local/whombat-beef1234',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      expect(events.deviceLists).toHaveLength(1);
      expect(inst.devices().map((d) => d.key)).toEqual(['5c2faf112233', 'gas99']);

      const ws = sockets[0] as FakeWs;
      ws.emitJson({ type: 'authorization_requested', data: { api_version: '2.3.0' } });
      ws.emitJson({ type: 'authorized' });

      // Partial WS measurement briefly omits voltage_l1_v and external gas meter.
      ws.emitJson({
        type: 'measurement',
        data: { energy_import_kwh: 100.2, energy_export_kwh: 10, power_w: 350, external: [] },
      });

      expect(events.deviceLists).toHaveLength(1);
      expect(inst.devices().map((d) => d.key)).toEqual(['5c2faf112233', 'gas99']);
      expect(inst.stateOf('5c2faf112233', 'voltage_l1')?.available).toBe(false);
      expect(inst.stateOf('gas99', 'gas')?.available).toBe(false);

      // Next WS frame brings both back -> flips to available without re-emitting devices.
      ws.emitJson({
        type: 'measurement',
        data: {
          energy_import_kwh: 100.4,
          energy_export_kwh: 10,
          power_w: 360,
          voltage_l1_v: 231.5,
          external: [{ unique_id: 'GAS99', type: 'gas_meter', value: 500.4, unit: 'm3' }],
        },
      });
      expect(events.deviceLists).toHaveLength(1);
      expect(inst.stateOf('5c2faf112233', 'voltage_l1')).toMatchObject({ available: true, value: 231.5 });
      expect(inst.stateOf('gas99', 'gas')).toMatchObject({ available: true, value: 500.4 });

      await inst.stop();
    });

    it('rediscovers a v2 device at a new DHCP address via ctx.mdns after repeated failures and saves via events.config', async () => {
      const { transport, sockets, pinnedSessions, replies } = fakeTransport([
        // Initial read at old IP 192.0.2.40 succeeds.
        {
          match: 'GET https://192.0.2.40:443/api/measurement',
          body: { energy_import_kwh: 50, energy_export_kwh: 5, power_w: 200 },
          once: true,
        },
        {
          match: 'GET https://192.0.2.40:443/api/system',
          body: { status_led_brightness_pct: 70 },
          once: true,
        },
        { match: 'GET https://192.0.2.40:443/api/batteries', body: { battery_count: 0 }, once: true },
        // Device moves to 192.0.2.55 with valid pinned certificate.
        {
          match: 'GET https://192.0.2.55:443/api/measurement',
          body: { energy_import_kwh: 51, energy_export_kwh: 5, power_w: 420 },
          peerCertId: 'appliance/p1dongle/5c2faf998877',
        },
        {
          match: 'GET https://192.0.2.55:443/api/system',
          body: { status_led_brightness_pct: 70 },
          peerCertId: 'appliance/p1dongle/5c2faf998877',
        },
        {
          match: 'GET https://192.0.2.55:443/api/batteries',
          body: { battery_count: 0 },
          peerCertId: 'appliance/p1dongle/5c2faf998877',
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext([], undefined, {
        mdns: {
          '_homewizard._tcp': [
            {
              name: 'p1meter-998877',
              host: 'p1meter-998877.local.',
              addresses: ['192.0.2.55'],
              port: 443,
              txt: { serial: '5c2faf998877', product_type: 'HWE-P1' },
            },
          ],
          '_hwenergy._tcp': [],
        },
      });
      const savedConfigs: unknown[] = [];
      const baseEvents = recordEvents();
      const events = { ...baseEvents, config: (cfg: unknown) => savedConfigs.push(cfg) };

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v2',
          host: '192.0.2.40',
          port: 443,
          serial: '5c2faf998877',
          productType: 'HWE-P1',
          productName: 'P1 Meter',
          firmwareVersion: '6.02',
          apiSemver: '2.3.0',
          certId: 'appliance/p1dongle/5c2faf998877',
          userName: 'local/whombat-cafe0001',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      // Simulate 3 consecutive WS drops against old IP 192.0.2.40.
      for (let i = 0; i < REDISCOVER_AFTER_FAILURES; i++) {
        sockets.at(-1)?.emitDrop(1006, 'EHOSTUNREACH');
        if (i < REDISCOVER_AFTER_FAILURES - 1) {
          ctx.advance(BACKOFF_BASE_MS * 2 ** i);
        }
      }
      await flushAsync();

      expect(savedConfigs).toHaveLength(1);
      expect(savedConfigs[0]).toMatchObject({
        apiVersion: 'v2',
        host: '192.0.2.55',
        port: 443,
        serial: '5c2faf998877',
      });
      expect(pinnedSessions).toHaveLength(2);
      expect(pinnedSessions[0]?.closed).toBe(true);
      expect(pinnedSessions[1]?.closed).toBe(false);
      expect(sockets.at(-1)?.opts.host).toBe('192.0.2.55');
      expect(inst.stateOf('5c2faf998877', 'power')?.powerW).toBe(420);
      expect(baseEvents.healths.at(-1)).toBe(true);

      // Refuses to save a spoofed DHCP address whose TLS certificate fails verification.
      replies.unshift({
        match: 'GET https://192.0.2.99:443/api/measurement',
        error: new HomeWizardTlsError('CN mismatch'),
      });
      const spoofedCtx = fakeContext([], undefined, {
        mdns: {
          '_homewizard._tcp': [
            {
              name: 'p1meter-998877',
              host: 'p1meter-998877.local.',
              addresses: ['192.0.2.99'],
              port: 443,
              txt: { serial: '5c2faf998877', product_type: 'HWE-P1' },
            },
          ],
          '_hwenergy._tcp': [],
        },
      });
      const spoofedConfigs: unknown[] = [];
      const spoofedTransport = fakeTransport([
        {
          match: 'GET https://192.0.2.40:443/api/measurement',
          error: new HomeWizardNetworkError('EHOSTUNREACH', true),
        },
        {
          match: 'GET https://192.0.2.99:443/api/measurement',
          error: new HomeWizardTlsError('CN mismatch'),
        },
      ]);
      const spoofedInst = await createHomeWizardIntegration({
        transport: spoofedTransport.transport,
      }).start(
        spoofedCtx,
        {
          apiVersion: 'v2',
          host: '192.0.2.40',
          port: 443,
          serial: '5c2faf998877',
          productType: 'HWE-P1',
          productName: 'P1 Meter',
          firmwareVersion: '6.02',
          apiSemver: '2.3.0',
          certId: 'appliance/p1dongle/5c2faf998877',
          userName: 'local/whombat-cafe0001',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        { ...recordEvents(), config: (cfg) => spoofedConfigs.push(cfg) },
      );
      // Initial poll was failure #1; two WS drops reach REDISCOVER_AFTER_FAILURES.
      spoofedTransport.sockets.at(-1)?.emitDrop(1006, 'EHOSTUNREACH');
      spoofedCtx.advance(BACKOFF_BASE_MS * 2);
      spoofedTransport.sockets.at(-1)?.emitDrop(1006, 'EHOSTUNREACH');
      await flushAsync();
      expect(spoofedConfigs).toEqual([]);

      await spoofedInst.stop();
      await inst.stop();
    });

    it('rediscovers a v1 device at a new DHCP address via ctx.mdns after repeated failures and saves via events.config', async () => {
      const { transport } = fakeTransport();
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext(
        [
          {
            match: 'GET http://192.0.2.30/api/v1/data',
            body: { active_power_w: 60, total_power_import_kwh: 10 },
            once: true,
          },
          {
            match: 'GET http://192.0.2.30/api/v1/state',
            body: { power_on: true, switch_lock: false, brightness: 200 },
            once: true,
          },
          // New IP 192.0.2.66 answers `/api`, `/api/v1/data`, and `/api/v1/state`.
          {
            match: 'GET http://192.0.2.66/api',
            body: {
              product_name: 'Energy Socket',
              product_type: 'HWE-SKT',
              serial: '112233445577',
              firmware_version: '5.13',
              api_version: 'v1',
            },
          },
          {
            match: 'GET http://192.0.2.66/api/v1/data',
            body: { active_power_w: 145, total_power_import_kwh: 10.5 },
          },
          {
            match: 'GET http://192.0.2.66/api/v1/state',
            body: { power_on: true, switch_lock: false, brightness: 200 },
          },
        ],
        undefined,
        {
          mdns: {
            '_homewizard._tcp': [],
            '_hwenergy._tcp': [
              {
                name: 'socket-445577',
                host: 'socket-445577.local.',
                addresses: ['192.0.2.66'],
                port: 80,
                txt: { serial: '112233445577', product_type: 'HWE-SKT' },
              },
            ],
          },
        },
      );
      const savedConfigs: unknown[] = [];
      const baseEvents = recordEvents();
      const events = { ...baseEvents, config: (cfg: unknown) => savedConfigs.push(cfg) };

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v1',
          host: '192.0.2.30',
          port: 80,
          serial: '112233445577',
          productType: 'HWE-SKT',
          productName: 'Energy Socket',
          firmwareVersion: '5.13',
        },
        events,
      );

      // Three failed polls against old IP 192.0.2.30 trigger mDNS rediscovery.
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushAsync();
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushAsync();
      ctx.advance(V1_POLL_INTERVAL_MS * 2);
      await flushAsync();

      expect(savedConfigs).toHaveLength(1);
      expect(savedConfigs[0]).toMatchObject({
        apiVersion: 'v1',
        host: '192.0.2.66',
        port: 80,
        serial: '112233445577',
      });
      expect(inst.stateOf('112233445577', 'power')?.powerW).toBe(145);
      expect(baseEvents.healths.at(-1)).toBe(true);

      await inst.stop();
    });
  });
});
