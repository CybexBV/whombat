import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { fakeContext, recordEvents } from '../testing.js';
import { createHomeWizardIntegration, homewizard } from './index.js';
import {
  BACKOFF_BASE_MS,
  V1_POLL_INTERVAL_MS,
  V2_POLL_INTERVAL_MS,
  WS_PROBE_TIMEOUT_MS,
  WS_SILENCE_PROBE_MS,
} from './instance.js';
import { HOMEWIZARD_TEXT_KEYS, HomeWizardConfigSchema } from './setup.js';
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
    this.closed = true;
    for (const fn of this.#onUnexpected) fn(status);
  }
}

function fakeTransport(httpsReplies: RecordedHttpsReply[] = []) {
  const httpsCalls: HomeWizardHttpsRequest[] = [];
  const sockets: FakeWs[] = [];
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
  };

  return { transport, httpsCalls, sockets, replies };
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 4; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

describe('HomeWizard Energy integration', () => {
  it('declares metadata, shared status, network needs, valid textKeys, and TEXT.md coverage', () => {
    expect(homewizard.id).toBe('homewizard');
    expect(homewizard.sharing).toBe('shared');
    expect(homewizard.network.mdns).toEqual(['_hwenergy._tcp', '_homewizard._tcp']);
    expect(homewizard.network.homePorts).toEqual([80, 443]);

    const textDoc = readFileSync(join(import.meta.dirname, 'TEXT.md'), 'utf8');
    for (const key of HOMEWIZARD_TEXT_KEYS) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
      expect(textDoc).toContain(`\`${key}\``);
    }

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
        userName: 'local/whombat-test',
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
            // Same P1 meter also advertising v1 -> must deduplicate and keep v2 port 443.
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
    it('asks for a host when started with neither found nor host', async () => {
      const { transport } = fakeTransport();
      const integ = createHomeWizardIntegration({ transport, makeUserName: () => 'local/whombat-test' });
      const ctx = fakeContext();

      const res = await integ.beginSetup(ctx, { found: null, host: null });
      expect(res.kind).toBe('step');
      if (res.kind !== 'step') return;
      expect(res.step).toMatchObject({ kind: 'form', stepKey: 'homewizard.enter_host' });
    });

    it('pairs a found v2 P1 Meter via button press, handles button_not_pressed, then completes', async () => {
      const { transport, httpsCalls } = fakeTransport([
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
        {
          match: 'POST https://192.0.2.10:443/api/user',
          status: 200,
          body: { name: 'local/whombat-test', token: '0123456789ABCDEF0123456789ABCDEF' },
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
      const integ = createHomeWizardIntegration({ transport, makeUserName: () => 'local/whombat-test' });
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
      expect(step1.step).toEqual({ kind: 'press_button', stepKey: 'homewizard.press_button', seconds: 30 });
      expect(httpsCalls[0]?.expectedCertId).toBe('appliance/p1dongle/5c2fafaabbcc');

      const notYet = await integ.continueSetup(ctx, step1.state, { kind: 'pressed' });
      expect(notYet.kind).toBe('error');
      if (notYet.kind !== 'error') return;
      expect(notYet.errorCode).toBe('button_not_pressed');
      expect(notYet.detail).toBe('user:creation-not-enabled');

      const done = await integ.continueSetup(ctx, notYet.state, { kind: 'pressed' });
      expect(done.kind).toBe('done');
      if (done.kind !== 'done') return;
      expect(done.uniqueKey).toBe('5c2fafaabbcc');
      expect(done.title).toBe('HomeWizard P1 Meter');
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
        userName: 'local/whombat-test',
        token: '0123456789ABCDEF0123456789ABCDEF',
      });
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
          body: { name: 'local/whombat-test', token: 'FEDCBA9876543210FEDCBA9876543210' },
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
      const integ = createHomeWizardIntegration({ transport, makeUserName: () => 'local/whombat-test' });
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
      const integ = createHomeWizardIntegration({ transport, makeUserName: () => 'local/whombat-test' });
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
      // Plain HTTP v1 must not have been probed after TLS failed.
      expect(ctx.calls).toHaveLength(0);
    });

    it('rejects mismatched TLS peer CN vs /api serial, user:no-storage, unsupported models, timeout, not_found, not_reached', async () => {
      const { transport } = fakeTransport([
        {
          match: 'POST https://203.0.113.10:443/api/user',
          status: 200,
          body: { name: 'local/whombat-test', token: 'AAAA' },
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
      const integ = createHomeWizardIntegration({ transport, makeUserName: () => 'local/whombat-test' });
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

  describe('running v1 instance (polling, outages, actions, stop)', () => {
    it('polls socket readings, updates today totals, handles outage + recovery, and stops cleanly', async () => {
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
          body: { active_power_w: 250, total_power_import_kwh: 50.4, total_power_export_kwh: 0 },
          once: true,
        },
        {
          match: 'GET http://192.0.2.30/api/v1/state',
          body: { power_on: true, switch_lock: false, brightness: 255 },
          once: true,
        },
        // Outage: malformed JSON reply does not crash instance.
        {
          match: 'GET http://192.0.2.30/api/v1/data',
          body: '{broken',
          once: true,
        },
        // Recovery on backoff tick.
        {
          match: 'GET http://192.0.2.30/api/v1/data',
          body: { active_power_w: 180, total_power_import_kwh: 50.6, total_power_export_kwh: 0 },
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
      expect(inst.devices()).toHaveLength(1);
      expect(inst.stateOf('112233aabbcc', 'power')).toMatchObject({ powerW: 100, stale: false });
      expect(inst.stateOf('112233aabbcc', 'energy_import_today')?.energyKwh).toBe(0);

      // Next poll at 5s updates power and today's total.
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushMicrotasks();
      expect(inst.stateOf('112233aabbcc', 'power')?.powerW).toBe(250);
      expect(inst.stateOf('112233aabbcc', 'energy_import_today')?.energyKwh).toBe(0.4);

      // Next poll gets malformed reply -> marks down and stale.
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushMicrotasks();
      expect(events.healths).toEqual([true, false]);
      expect(inst.stateOf('112233aabbcc', 'power')?.stale).toBe(true);

      // Recovery on backoff tick -> marks answering again and clears stale.
      ctx.advance(V1_POLL_INTERVAL_MS);
      await flushMicrotasks();
      expect(events.healths).toEqual([true, false, true]);
      expect(inst.stateOf('112233aabbcc', 'power')).toMatchObject({ powerW: 180, stale: false });

      // Stop cancels timers so further clock advances make zero calls.
      const callsBeforeStop = ctx.calls.length;
      await inst.stop();
      ctx.advance(V1_POLL_INTERVAL_MS * 10);
      await flushMicrotasks();
      expect(ctx.calls.length).toBe(callsBeforeStop);
    });

    it('enforces Energy Socket switch_lock locally and on device refusal, controls keep_on, brightness, and identify', async () => {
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
        {
          match: 'PUT http://192.0.2.31/api/v1/state',
          body: { switch_lock: false },
          once: true,
        },
        {
          match: 'PUT http://192.0.2.31/api/v1/state',
          status: 400,
          body: { error: { id: 8, description: 'power_on cannot be turned off when switch_lock is on' } },
          once: true,
        },
        {
          match: 'PUT http://192.0.2.31/api/v1/state',
          body: { switch_lock: false },
          once: true,
        },
        {
          match: 'PUT http://192.0.2.31/api/v1/state',
          body: { power_on: false },
          once: true,
        },
        {
          match: 'PUT http://192.0.2.31/api/v1/state',
          body: { brightness: 128 },
          once: true,
        },
        {
          match: 'PUT http://192.0.2.31/api/v1/identify',
          body: { identify: 'ok' },
          once: true,
        },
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

      // Switch is locked -> turning off or toggling off is refused locally without even calling PUT.
      const callsBeforeLocked = ctx.calls.length;
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'switch',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'switch',
          kind: 'switch',
          action: { kind: 'toggle' },
        }),
      ).toMatchObject({ outcome: 'failed', errorCode: 'refused' });
      expect(ctx.calls.length).toBe(callsBeforeLocked);

      // Unlock via keep_on -> if device itself still refuses with error id 8, sync lock state back to true.
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'keep_on',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'switch',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ).toEqual({
        outcome: 'failed',
        errorCode: 'refused',
        detail: 'power_on cannot be turned off when switch_lock is on',
      });
      expect(inst.stateOf('112233445566', 'keep_on')?.on).toBe(true);

      // Unlock again and turn off cleanly.
      await inst.act({
        deviceKey: '112233445566',
        capabilityKey: 'keep_on',
        kind: 'switch',
        action: { kind: 'turn_off' },
      });
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'switch',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(inst.stateOf('112233445566', 'switch')?.on).toBe(false);

      // LED brightness scales 50% -> 128 on v1, rejects out-of-range.
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'led_brightness',
          kind: 'button',
          action: { kind: 'set_value', value: 150 },
        }),
      ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'led_brightness',
          kind: 'button',
          action: { kind: 'set_value', value: 50 },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(ctx.calls.at(-1)?.body).toBe(JSON.stringify({ brightness: 128 }));

      // Identify emits button event and timestamp.
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'identify',
          kind: 'button',
          action: { kind: 'press' },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(events.pressed).toHaveLength(1);
      expect(events.pressed[0]?.capabilityKey).toBe('identify');

      // Read-only and missing entity error codes.
      expect(
        await inst.act({
          deviceKey: '112233445566',
          capabilityKey: 'power',
          kind: 'energy',
          action: { kind: 'turn_off' },
        }),
      ).toMatchObject({ outcome: 'failed', errorCode: 'read_only' });
      expect(
        await inst.act({
          deviceKey: 'wrong-device',
          capabilityKey: 'switch',
          kind: 'switch',
          action: { kind: 'turn_on' },
        }),
      ).toMatchObject({ outcome: 'failed', errorCode: 'no_entity' });

      await inst.stop();
    });
  });

  describe('running v2 instance (WebSocket push, reconnect, polling fallback, battery mode)', () => {
    it('streams measurement/system/batteries via WS, ignores bad frames, reconnects with backoff, and sets battery mode', async () => {
      const { transport, sockets, httpsCalls } = fakeTransport([
        {
          match: 'GET https://192.0.2.40:443/api/measurement',
          body: {
            power_w: 350,
            energy_import_kwh: 1000.0,
            energy_export_kwh: 200.0,
            power_l1_w: 350,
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
          body: {
            mode: 'zero',
            permissions: ['charge_allowed', 'discharge_allowed'],
            charge_to_full: false,
            battery_count: 1,
            power_w: -100,
            target_power_w: -100,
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
          userName: 'local/whombat-test',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      expect(sockets).toHaveLength(1);
      const ws1 = sockets[0] as FakeWs;
      expect(ws1.opts.expectedCertId).toBe('appliance/p1dongle/5c2fafaabbcc');

      // Handshake: authorization_requested -> sends token -> authorized -> subscribes to '*'.
      ws1.emitJson({ type: 'authorization_requested', data: { api_version: '2.3.0' } });
      expect(JSON.parse(ws1.sent[0] ?? '')).toEqual({
        type: 'authorization',
        data: '0123456789ABCDEF0123456789ABCDEF',
      });
      ws1.emitJson({ type: 'authorized' });
      expect(JSON.parse(ws1.sent[1] ?? '')).toEqual({ type: 'subscribe', data: '*' });

      // Live measurement push + malformed frame (ignored safely).
      ws1.emitRaw('not-json');
      ws1.emitJson({ type: 'error', data: { message: 'ignored' } });
      ws1.emitJson({
        type: 'measurement',
        data: { power_w: -420, energy_import_kwh: 1000.2, energy_export_kwh: 200.5, power_l1_w: -420 },
      });
      expect(inst.stateOf('5c2fafaabbcc', 'power')).toMatchObject({ powerW: -420, direction: 'export' });
      expect(inst.stateOf('5c2fafaabbcc', 'energy_export_today')?.energyKwh).toBe(0.5);

      // Battery mode owner setting: invalid value rejected, valid modes sent cleanly.
      expect(
        await inst.act({
          deviceKey: '5c2fafaabbcc',
          capabilityKey: 'battery_mode',
          kind: 'button',
          action: { kind: 'set_value', value: 'turbo' },
        }),
      ).toMatchObject({ outcome: 'failed', errorCode: 'out_of_range' });

      expect(
        await inst.act({
          deviceKey: '5c2fafaabbcc',
          capabilityKey: 'battery_mode',
          kind: 'button',
          action: { kind: 'set_value', value: 'to_full' },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(inst.stateOf('5c2fafaabbcc', 'battery_mode')?.value).toBe('to_full');

      expect(
        await inst.act({
          deviceKey: '5c2fafaabbcc',
          capabilityKey: 'battery_mode',
          kind: 'button',
          action: { kind: 'set_value', value: 'zero' },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({
        mode: 'zero',
        permissions: ['charge_allowed', 'discharge_allowed'],
      });

      // Timeout returns `not_confirmed`.
      expect(
        await inst.act({
          deviceKey: '5c2fafaabbcc',
          capabilityKey: 'battery_mode',
          kind: 'button',
          action: { kind: 'set_value', value: 'standby' },
        }),
      ).toMatchObject({ outcome: 'not_confirmed', errorCode: 'not_confirmed' });

      // Silence probe after 60s sends `{ type: 'device' }` and closes if unanswered.
      ctx.advance(WS_SILENCE_PROBE_MS);
      expect(JSON.parse(ws1.sent.at(-1) ?? '')).toEqual({ type: 'device' });
      ctx.advance(WS_PROBE_TIMEOUT_MS);
      expect(ws1.closed).toBe(true);
      expect(events.healths).toEqual([true, false]);
      expect(inst.stateOf('5c2fafaabbcc', 'power')?.stale).toBe(true);

      // Reconnect after backoff restores health and clears stale.
      ctx.advance(BACKOFF_BASE_MS);
      expect(sockets).toHaveLength(2);
      const ws2 = sockets[1] as FakeWs;
      ws2.emitJson({ type: 'authorization_requested', data: { api_version: '2.3.0' } });
      ws2.emitJson({ type: 'authorized' });
      expect(events.healths).toEqual([true, false, true]);
      expect(inst.stateOf('5c2fafaabbcc', 'power')?.stale).toBe(false);

      // Signal abort closes WS cleanly.
      ctx.abort();
      expect(ws2.closed).toBe(true);
    });

    it('falls back to v2 HTTPS polling when WebSocket returns 404 (Energy Socket v2 beta) and respects v2 switch lock', async () => {
      const { transport, sockets } = fakeTransport([
        {
          match: 'GET https://192.0.2.41:443/api/measurement',
          body: { power_w: 40, energy_import_kwh: 12.0, energy_export_kwh: 0 },
          once: true,
        },
        {
          match: 'GET https://192.0.2.41:443/api/system',
          body: { power_on: true, switch_lock: false, status_led_brightness_pct: 90 },
          once: true,
        },
        {
          match: 'PUT https://192.0.2.41:443/api/system',
          status: 400,
          body: { error: 'request:switch-lock-enabled' },
          once: true,
        },
        {
          match: 'GET https://192.0.2.41:443/api/measurement',
          body: { power_w: 65, energy_import_kwh: 12.1, energy_export_kwh: 0 },
        },
        {
          match: 'GET https://192.0.2.41:443/api/system',
          body: { power_on: true, switch_lock: true, status_led_brightness_pct: 90 },
        },
      ]);
      const integ = createHomeWizardIntegration({ transport });
      const ctx = fakeContext();
      const events = recordEvents();

      const inst = await integ.start(
        ctx,
        {
          apiVersion: 'v2',
          host: '192.0.2.41',
          port: 443,
          serial: 'aa11bb22cc33',
          productType: 'HWE-SKT',
          productName: 'Energy Socket',
          firmwareVersion: '6.01',
          apiSemver: '2.3.1',
          certId: 'appliance/energysocket/aa11bb22cc33',
          userName: 'local/whombat-test',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      // Device refuses WebSocket with 404 -> falls back to 5s HTTPS polling without marking offline.
      sockets[0]?.emitUnexpected(404);
      expect(events.healths).toEqual([true]);

      // v2 switch lock refusal maps to `refused` with device's own error string.
      expect(
        await inst.act({
          deviceKey: 'aa11bb22cc33',
          capabilityKey: 'switch',
          kind: 'switch',
          action: { kind: 'turn_off' },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'refused', detail: 'request:switch-lock-enabled' });

      // Polling continues updating power every 5s.
      ctx.advance(V2_POLL_INTERVAL_MS);
      await flushMicrotasks();
      expect(inst.stateOf('aa11bb22cc33', 'power')?.powerW).toBe(65);
      expect(sockets).toHaveLength(1);

      await inst.stop();
    });

    it('handles v2 Plug-In Battery, v2 identify/brightness, API 2.1 battery mode, unauthorized/not_reached actions, and dynamic WS battery updates', async () => {
      const { transport, sockets, httpsCalls } = fakeTransport([
        {
          match: 'GET https://192.0.2.42:443/api/measurement',
          body: {
            energy_import_kwh: 10.0,
            energy_export_kwh: 8.0,
            power_w: 250,
            voltage_v: 230,
            current_a: 1.1,
            frequency_hz: 50,
          },
        },
        {
          match: 'GET https://192.0.2.42:443/api/system',
          body: { status_led_brightness_pct: 60 },
        },
        // Initially no batteries paired (404) -> later appears via WS push.
        {
          match: 'GET https://192.0.2.42:443/api/batteries',
          status: 404,
          body: { error: 'request:not-found' },
        },
        {
          match: 'PUT https://192.0.2.42:443/api/batteries',
          body: {
            mode: 'zero',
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
        {
          match: 'PUT https://192.0.2.42:443/api/system/identify',
          status: 204,
          body: '',
          once: true,
        },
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
          userName: 'local/whombat-test',
          token: '0123456789ABCDEF0123456789ABCDEF',
        },
        events,
      );

      expect(events.deviceLists).toHaveLength(1);
      expect(inst.devices()[0]?.capabilities.some((c) => c.key === 'battery_mode')).toBe(false);

      // WS push announces connected battery group -> device list re-emits with API 2.1 modes (without `predictive`).
      const ws = sockets[0] as FakeWs;
      ws.emitJson({ type: 'authorization_requested', data: { api_version: '2.1.0' } });
      ws.emitJson({ type: 'authorized' });
      ws.emitJson({
        type: 'batteries',
        data: {
          mode: 'standby',
          power_w: 0,
          target_power_w: 0,
          max_consumption_w: 800,
          max_production_w: 800,
        },
      });

      expect(events.deviceLists).toHaveLength(2);
      const batModeCap = inst.devices()[0]?.capabilities.find((c) => c.key === 'battery_mode');
      expect(batModeCap?.meta.options).toEqual(['zero', 'to_full', 'standby']);

      // API 2.1 sends `{ mode: 'zero' }` without `permissions`.
      expect(
        await inst.act({
          deviceKey: 'bb22cc33dd44',
          capabilityKey: 'battery_mode',
          kind: 'button',
          action: { kind: 'set_value', value: 'zero' },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({ mode: 'zero' });

      // v2 LED brightness + identify + unauthorized + unreachable action error codes.
      expect(
        await inst.act({
          deviceKey: 'bb22cc33dd44',
          capabilityKey: 'led_brightness',
          kind: 'button',
          action: { kind: 'set_brightness', brightness: 40 },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(JSON.parse(httpsCalls.at(-1)?.body ?? '')).toEqual({ status_led_brightness_pct: 40 });

      expect(
        await inst.act({
          deviceKey: 'bb22cc33dd44',
          capabilityKey: 'identify',
          kind: 'button',
          action: { kind: 'press' },
        }),
      ).toMatchObject({ outcome: 'done' });
      expect(
        await inst.act({
          deviceKey: 'bb22cc33dd44',
          capabilityKey: 'identify',
          kind: 'button',
          action: { kind: 'press' },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'not_allowed', detail: 'user:unauthorized' });
      expect(
        await inst.act({
          deviceKey: 'bb22cc33dd44',
          capabilityKey: 'identify',
          kind: 'button',
          action: { kind: 'press' },
        }),
      ).toEqual({ outcome: 'failed', errorCode: 'not_reached', detail: null });

      await inst.stop();
    });
  });
});
