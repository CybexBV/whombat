// Recorded-reply tests for Shelly discovery, setup flows, refusals, auth helpers, and CoIoT packet parsing.
import { createHash } from 'node:crypto';
import { HouseTextKey } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import { fakeContext } from '../testing.js';
import {
  basicAuthHeader,
  buildHttpDigestHeader,
  buildRpcAuthObject,
  parseRpcAuthChallenge,
  parseWwwAuthenticate,
} from './auth.js';
import {
  homeNetworkIpv4Addresses,
  isHomeNetworkIpv4,
  matchCoIotSubscribers,
  parseCoIotPacket,
  parseCoIotValiditySec,
} from './coiot.js';
import { shelly } from './index.js';
import {
  computeWsAccept,
  decodeWsFrames,
  extractOutboundToken,
  formatOutboundWsUrl,
  isOwnOutboundWsServer,
  maskOutboundWsUrl,
  matchesRegisteredDevice,
  tokensEqual,
  WS_OP_TEXT,
} from './outbound-ws.js';
import { parseHostInput } from './setup.js';
import { ShellyConfigSchema } from './types.js';

function maskClientFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const maskKey = Buffer.from([0x37, 0xfa, 0x21, 0x3d]);
  const masked = Buffer.alloc(payload.length);
  for (let i = 0; i < payload.length; i++) {
    masked[i] = (payload[i] ?? 0) ^ (maskKey[i & 3] ?? 0);
  }
  const b0 = (fin ? 0x80 : 0) | (opcode & 0x0f);
  if (payload.length < 126) {
    return Buffer.concat([Buffer.from([b0, 0x80 | payload.length]), maskKey, masked]);
  }
  const hdr = Buffer.alloc(4);
  hdr[0] = b0;
  hdr[1] = 0x80 | 126;
  hdr.writeUInt16BE(payload.length, 2);
  return Buffer.concat([hdr, maskKey, masked]);
}

function must<T>(v: T | null | undefined, label = 'value'): T {
  if (v === null || v === undefined) throw new Error(`Expected ${label} to be defined`);
  return v;
}

/** Builds a raw CoAP 0.30 CoIoT v2 binary packet for parser tests. */
function buildCoIotDatagram(opts: {
  devId: string;
  validity?: number;
  serial?: number;
  payload: unknown;
}): Uint8Array {
  const bytes: number[] = [0x50, 0x1e, 0x00, 0x01]; // v1, NON, tkl=0, code=0.30, msgId=1
  let prevOpt = 0;

  const pushOpt = (optNum: number, val: Uint8Array) => {
    const delta = optNum - prevOpt;
    prevOpt = optNum;
    const enc = (n: number): [number, number[]] => {
      if (n < 13) return [n, []];
      if (n < 269) return [13, [n - 13]];
      const x = n - 269;
      return [14, [(x >> 8) & 0xff, x & 0xff]];
    };
    const [dNib, dExt] = enc(delta);
    const [lNib, lExt] = enc(val.length);
    bytes.push((dNib << 4) | lNib, ...dExt, ...lExt, ...val);
  };

  pushOpt(3332, Buffer.from(opts.devId, 'utf8'));
  if (opts.validity !== undefined) {
    pushOpt(3412, new Uint8Array([(opts.validity >> 8) & 0xff, opts.validity & 0xff]));
  }
  if (opts.serial !== undefined) {
    pushOpt(3420, new Uint8Array([(opts.serial >> 8) & 0xff, opts.serial & 0xff]));
  }
  bytes.push(0xff, ...Buffer.from(JSON.stringify(opts.payload), 'utf8'));
  return new Uint8Array(bytes);
}

describe('shelly integration metadata', () => {
  it('declares shared id, network needs, and valid text keys', () => {
    expect(shelly.id).toBe('shelly');
    expect(shelly.sharing).toBe('shared');
    expect(shelly.configVersion).toBe(1);
    expect(shelly.network.mdns).toEqual(['_shelly._tcp', '_http._tcp']);
    expect(shelly.network.udpListen).toEqual([{ port: 5683, multicast: '224.0.1.187' }]);
    expect(shelly.network.homePorts).toEqual([80]);
    expect(shelly.network.listenerPorts).toBe(1);
    expect(shelly.textKeys.length).toBeGreaterThan(0);
    for (const key of shelly.textKeys) {
      expect(HouseTextKey.safeParse(key).success).toBe(true);
    }
  });

  it('parses host inputs safely', () => {
    expect(parseHostInput('192.0.2.20')).toEqual({ host: '192.0.2.20', port: 80 });
    expect(parseHostInput('192.0.2.20:8080')).toEqual({ host: '192.0.2.20', port: 8080 });
    expect(parseHostInput('http://shellyplug.local/shelly')).toEqual({ host: 'shellyplug.local', port: 80 });
    expect(parseHostInput('[2001:db8::10]:8081')).toEqual({ host: '2001:db8::10', port: 8081 });
    expect(parseHostInput('https://192.0.2.20')).toBeNull();
    expect(parseHostInput('bad host name')).toBeNull();
    expect(parseHostInput('')).toBeNull();
  });
});

describe('shelly discovery', () => {
  it('discovers Gen2+ and Gen1 devices, ignores unrelated HTTP services, and deduplicates by MAC', async () => {
    const ctx = fakeContext(
      [
        {
          match: 'GET http://192.0.2.10/shelly',
          body: {
            name: 'Living Room Plug',
            id: 'shellyplusplugs-aabbcc001122',
            mac: 'AABBCC001122',
            model: 'SNPL-00112EU',
            gen: 2,
            ver: '1.4.4',
            app: 'PlusPlugS',
            auth_en: false,
            auth_domain: null,
          },
        },
        {
          match: 'GET http://192.0.2.11/shelly',
          body: {
            type: 'SHSW-25',
            mac: 'DDEEFF334455',
            auth: true,
            fw: '20230913-112234/v1.14.0',
            num_outputs: 2,
          },
        },
      ],
      undefined,
      {
        mdns: {
          '_shelly._tcp': [
            {
              name: 'shellyplusplugs-aabbcc001122',
              host: 'shellyplusplugs-aabbcc001122.local',
              addresses: ['192.0.2.10'],
              port: 80,
              txt: { gen: '2', app: 'PlusPlugS' },
            },
            {
              // Sleeping Gen3 H&T that misses the `/shelly` probe while asleep.
              name: 'shellyhtg3-112233445566',
              host: 'shellyhtg3-112233445566.local',
              addresses: ['192.0.2.12'],
              port: 80,
              txt: { gen: '3', app: 'HTG3' },
            },
          ],
          '_http._tcp': [
            // Same Gen2+ plug also advertised on `_http._tcp` — must deduplicate.
            {
              name: 'shellyplusplugs-aabbcc001122',
              host: 'shellyplusplugs-aabbcc001122.local',
              addresses: ['192.0.2.10'],
              port: 80,
              txt: { gen: '2' },
            },
            // Gen1 Shelly 2.5 on `_http._tcp`.
            {
              name: 'shellyswitch25-ddeeff334455',
              host: 'shellyswitch25-ddeeff334455.local',
              addresses: ['192.0.2.11'],
              port: 80,
              txt: {},
            },
            // Unrelated printer on `_http._tcp` — must never be probed.
            {
              name: 'Office Printer',
              host: 'printer.local',
              addresses: ['192.0.2.99'],
              port: 80,
              txt: {},
            },
          ],
        },
      },
    );

    const found = await must(shelly.discover, 'discover')(ctx);
    expect(found).toHaveLength(3);
    expect(found.map((f) => f.key)).toEqual(['AABBCC001122', '112233445566', 'DDEEFF334455']);
    expect(found[0]).toMatchObject({
      integration: 'shelly',
      key: 'AABBCC001122',
      name: 'Living Room Plug',
      model: 'Shelly Plus Plug S',
      host: '192.0.2.10',
      port: 80,
      alreadySetUp: false,
    });
    expect(found[2]).toMatchObject({
      key: 'DDEEFF334455',
      model: 'Shelly 2.5',
      host: '192.0.2.11',
    });
    // Ensure unrelated printer was never contacted.
    expect(ctx.calls.some((c) => c.url.includes('192.0.2.99'))).toBe(false);
    // Ensure deduplicated Gen2+ device was only probed once.
    expect(ctx.calls.filter((c) => c.url.includes('192.0.2.10'))).toHaveLength(1);
  });
});

describe('shelly setup flows and refusals', () => {
  it('asks for a host when started with neither found nor host, then completes for a typed Gen1 address', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.20/shelly',
        body: { type: 'SHPLG-S', mac: 'AA11BB22CC33', auth: false, fw: 'v1.14.0' },
      },
      {
        match: 'GET http://192.0.2.20/settings',
        body: { name: 'Coffee Maker', device: { type: 'SHPLG-S', mac: 'AA11BB22CC33' } },
      },
    ]);

    const first = await shelly.beginSetup(ctx, { found: null, host: null });
    expect(first.kind).toBe('step');
    if (first.kind !== 'step') return;
    expect(first.step.kind).toBe('form');
    expect(first.step.stepKey).toBe('shelly.connect');

    const second = await shelly.continueSetup(ctx, first.state, {
      kind: 'form',
      values: { host: '192.0.2.20' },
    });
    expect(second.kind).toBe('done');
    if (second.kind !== 'done') return;
    expect(second.uniqueKey).toBe('AA11BB22CC33');
    expect(second.title).toBe('Coffee Maker');
    const parsed = ShellyConfigSchema.parse(second.config);
    expect(parsed).toMatchObject({
      host: '192.0.2.20',
      port: 80,
      mac: 'AA11BB22CC33',
      generation: 1,
      model: 'SHPLG-S',
      authEnabled: false,
      sleepy: false,
    });
  });

  it('sets up an unprotected Gen2+ device directly from a found entry', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.21/shelly',
        body: {
          id: 'shellyplus2pm-112233aabbcc',
          mac: '112233AABBCC',
          model: 'SNSW-002P16EU',
          gen: 2,
          app: 'Plus2PM',
          auth_en: false,
          profile: 'cover',
        },
      },
      {
        match: 'GET http://192.0.2.21/rpc/Shelly.GetConfig',
        body: { sys: { device: { name: 'Patio Blind' } } },
      },
    ]);

    const res = await shelly.beginSetup(ctx, {
      found: {
        integration: 'shelly',
        key: '112233AABBCC',
        name: 'Shelly Plus 2PM',
        model: 'Shelly Plus 2PM',
        host: '192.0.2.21',
        port: 80,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(res.kind).toBe('done');
    if (res.kind !== 'done') return;
    expect(res.uniqueKey).toBe('112233AABBCC');
    expect(res.title).toBe('Patio Blind');
    expect(ShellyConfigSchema.parse(res.config).generation).toBe(2);
  });

  it('prompts for password on a protected Gen2+ device, refuses wrong password, and finishes with Digest auth', async () => {
    const challengeHeader =
      'Digest qop="auth", realm="shellypro3em-998877665544", nonce="6570a1b2", algorithm=SHA-256';
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.22/shelly',
        body: {
          id: 'shellypro3em-998877665544',
          mac: '998877665544',
          model: 'SPEM-003CEBEU',
          gen: 2,
          app: 'Pro3EM',
          auth_en: true,
          auth_domain: 'shellypro3em-998877665544',
        },
      },
      // First attempt (wrong password): initial 401 challenge + second 401 rejection.
      {
        match: 'GET http://192.0.2.22/rpc/Shelly.GetConfig',
        status: 401,
        headers: { 'WWW-Authenticate': challengeHeader },
        body: 'Unauthorized',
        once: true,
      },
      {
        match: 'GET http://192.0.2.22/rpc/Shelly.GetConfig',
        status: 401,
        headers: { 'WWW-Authenticate': challengeHeader },
        body: 'Bad password',
        once: true,
      },
      // Second attempt (right password): initial 401 challenge + 200 OK.
      {
        match: 'GET http://192.0.2.22/rpc/Shelly.GetConfig',
        status: 401,
        headers: { 'WWW-Authenticate': challengeHeader },
        body: 'Unauthorized',
        once: true,
      },
      {
        match: 'GET http://192.0.2.22/rpc/Shelly.GetConfig',
        status: 200,
        body: { sys: { device: { name: 'Main Meter' } } },
        once: true,
      },
    ]);

    const step1 = await shelly.beginSetup(ctx, { found: null, host: '192.0.2.22' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(step1.step.kind).toBe('form');
    expect(step1.step.stepKey).toBe('shelly.auth');
    if (step1.step.kind === 'form') {
      expect(step1.step.fields.map((f) => f.key)).toEqual(['password']);
    }

    const wrong = await shelly.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { password: 'wrong' },
    });
    expect(wrong.kind).toBe('error');
    if (wrong.kind !== 'error') return;
    expect(wrong.errorCode).toBe('wrong_code');
    expect(wrong.detail).toBe('Bad password');
    expect(wrong.step?.kind).toBe('form');

    const ok = await shelly.continueSetup(ctx, wrong.state, {
      kind: 'form',
      values: { password: 'correct-password' },
    });
    expect(ok.kind).toBe('done');
    if (ok.kind !== 'done') return;
    const cfg = ShellyConfigSchema.parse(ok.config);
    expect(cfg.authEnabled).toBe(true);
    expect(cfg.username).toBe('admin');
    expect(cfg.password).toBe('correct-password');
    expect(cfg.name).toBe('Main Meter');
  });

  it('prompts for username and password on a protected Gen1 device and verifies Basic auth', async () => {
    const ctx = fakeContext([
      {
        match: 'GET http://192.0.2.23/shelly',
        body: { type: 'SHSW-1', mac: '102030405060', auth: true, fw: 'v1.14.0' },
      },
      {
        match: 'GET http://192.0.2.23/settings',
        status: 401,
        body: '401 Unauthorized',
        once: true,
      },
      {
        match: 'GET http://192.0.2.23/settings',
        status: 200,
        body: { name: 'Garden Relay' },
        once: true,
      },
    ]);

    const step1 = await shelly.beginSetup(ctx, { found: null, host: '192.0.2.23' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step' || step1.step.kind !== 'form') return;
    expect(step1.step.fields.map((f) => f.key)).toEqual(['username', 'password']);

    const bad = await shelly.continueSetup(ctx, step1.state, {
      kind: 'form',
      values: { username: 'admin', password: 'bad' },
    });
    expect(bad.kind).toBe('error');
    if (bad.kind !== 'error') return;
    expect(bad.errorCode).toBe('wrong_code');

    const good = await shelly.continueSetup(ctx, bad.state, {
      kind: 'form',
      values: { username: 'owner', password: 'secret' },
    });
    expect(good.kind).toBe('done');
    if (good.kind !== 'done') return;
    const cfg = ShellyConfigSchema.parse(good.config);
    expect(cfg.username).toBe('owner');
    expect(cfg.password).toBe('secret');
    expect(cfg.authEnabled).toBe(true);
  });

  it('returns clear refusal codes for unreachable, non-Shelly, timeout, and unsupported generations', async () => {
    // Unreachable host (no recorded reply -> fetch throws).
    const ctxUnreachable = fakeContext([]);
    const r1 = await shelly.beginSetup(ctxUnreachable, { found: null, host: '192.0.2.30' });
    expect(r1.kind).toBe('error');
    if (r1.kind === 'error') expect(r1.errorCode).toBe('not_reached');

    // Non-Shelly HTTP service returning unrelated JSON.
    const ctxOther = fakeContext([{ match: 'GET http://192.0.2.31/shelly', status: 404, body: 'Not Found' }]);
    const r2 = await shelly.beginSetup(ctxOther, { found: null, host: '192.0.2.31' });
    expect(r2.kind).toBe('error');
    if (r2.kind === 'error') {
      expect(r2.errorCode).toBe('not_found');
      expect(r2.detail).toBe('Not Found');
    }

    // Unsupported future generation.
    const ctxFuture = fakeContext([
      { match: 'GET http://192.0.2.32/shelly', body: { mac: 'AABBCCDDEEFF', gen: 9, model: 'S9X' } },
    ]);
    const r3 = await shelly.beginSetup(ctxFuture, { found: null, host: '192.0.2.32' });
    expect(r3.kind).toBe('error');
    if (r3.kind === 'error') expect(r3.errorCode).toBe('unsupported_model');

    // Timeout error.
    const ctxTimeout = fakeContext([]);
    ctxTimeout.fetch = async () => {
      const err = new Error('The operation timed out');
      err.name = 'TimeoutError';
      throw err;
    };
    const r4 = await shelly.beginSetup(ctxTimeout, { found: null, host: '192.0.2.33' });
    expect(r4.kind).toBe('error');
    if (r4.kind === 'error') expect(r4.errorCode).toBe('timed_out');
  });

  it('refuses sleeping Gen2+ setup without listener port/address, configures outbound WS when empty, and confirms takeover from Home Assistant', async () => {
    const htShellyReply = {
      id: 'shellyhtg3-a1b2c3d4e5f6',
      mac: 'A1B2C3D4E5F6',
      model: 'S3SN-0U12A',
      gen: 3,
      app: 'HTG3',
      auth_en: false,
    };

    // 1. Without listenerPorts or localAddress -> refused with unsupported_model.
    const ctxNoPort = fakeContext([{ match: 'GET http://192.0.2.34/shelly', body: htShellyReply }]);
    const noPortRes = await shelly.beginSetup(ctxNoPort, { found: null, host: '192.0.2.34' });
    expect(noPortRes.kind).toBe('error');
    if (noPortRes.kind === 'error') expect(noPortRes.errorCode).toBe('unsupported_model');

    // 2. With listenerPorts + localAddress and empty Ws.GetConfig.server -> sets outbound WS and reboots when required.
    const ctxEmpty = Object.assign(
      fakeContext([
        { match: 'GET http://192.0.2.34/shelly', body: htShellyReply },
        {
          match: 'GET http://192.0.2.34/rpc/Shelly.GetConfig',
          body: { sys: { device: { name: 'Attic H&T' } } },
        },
        { match: 'GET http://192.0.2.34/rpc/Shelly.GetStatus', body: { sys: { wakeup_period: 7200 } } },
        { match: 'GET http://192.0.2.34/rpc/Ws.GetConfig', body: { enable: false, server: null } },
        { match: 'POST http://192.0.2.34/rpc/Ws.SetConfig', body: { restart_required: true } },
        { match: 'POST http://192.0.2.34/rpc/Shelly.Reboot', body: null },
      ]),
      { listenerPorts: [45100] as readonly number[], localAddress: '10.100.0.10' },
    );
    const okEmpty = await shelly.beginSetup(ctxEmpty, { found: null, host: '192.0.2.34' });
    expect(okEmpty.kind).toBe('done');
    if (okEmpty.kind !== 'done') return;
    const cfg = ShellyConfigSchema.parse(okEmpty.config);
    expect(cfg.sleepy).toBe(true);
    expect(cfg.wakeIntervalSec).toBe(7200);
    expect(cfg.outboundWsToken).toMatch(/^[0-9a-f]{32}$/);
    const expectedUrl = `ws://10.100.0.10:45100/shelly/${cfg.outboundWsToken}`;
    expect(cfg.outboundWsUrl).toBe(expectedUrl);
    const setCall = must(
      ctxEmpty.calls.find((c) => c.url.endsWith('/rpc/Ws.SetConfig')),
      'Ws.SetConfig',
    );
    expect(JSON.parse(must(setCall.body, 'set body'))).toEqual({
      config: { enable: true, server: expectedUrl },
    });
    expect(ctxEmpty.calls.some((c) => c.url.endsWith('/rpc/Shelly.Reboot'))).toBe(true);

    // 3. When Ws.GetConfig.server already points to THIS box's `/shelly/` URL — even after the box's IP address changed —
    // re-point silently without asking or ever leaking the old token.
    const oldToken = 'oldsecrettoken1234567890abcdef12';
    const ctxOwn = Object.assign(
      fakeContext([
        { match: 'GET http://192.0.2.36/shelly', body: htShellyReply },
        {
          match: 'GET http://192.0.2.36/rpc/Shelly.GetConfig',
          body: { sys: { device: { name: 'Re-paired H&T' } } },
        },
        { match: 'GET http://192.0.2.36/rpc/Shelly.GetStatus', body: { sys: { wakeup_period: 7200 } } },
        {
          // Old box IP 10.100.0.10, same listener port 45100, box is now at 10.100.0.99!
          match: 'GET http://192.0.2.36/rpc/Ws.GetConfig',
          body: { enable: true, server: `ws://10.100.0.10:45100/shelly/${oldToken}` },
        },
        { match: 'POST http://192.0.2.36/rpc/Ws.SetConfig', body: { restart_required: false } },
      ]),
      { listenerPorts: [45100] as readonly number[], localAddress: '10.100.0.99' },
    );
    const okOwn = await shelly.beginSetup(ctxOwn, { found: null, host: '192.0.2.36' });
    expect(okOwn.kind).toBe('done');
    if (okOwn.kind !== 'done') return;
    const ownCfg = ShellyConfigSchema.parse(okOwn.config);
    expect(ownCfg.outboundWsToken).not.toBe(oldToken);
    expect(ownCfg.outboundWsUrl).toBe(`ws://10.100.0.99:45100/shelly/${ownCfg.outboundWsToken}`);
    expect(JSON.stringify(okOwn)).not.toContain(oldToken);

    // 4. When Ws.GetConfig.server points to another host/port (even with a `/shelly/<token>` path),
    // ask confirmation showing ONLY scheme://host:port (never any path or token), cap detail at 300 chars,
    // and prompt to wake the sensor if it falls asleep before confirmation completes.
    const otherSecret = 'otherboxsecret9876543210abcdef12';
    const otherServer = `ws://10.100.0.5:45200/shelly/${otherSecret}`;
    const ctxOther = Object.assign(
      fakeContext([
        { match: 'GET http://192.0.2.35/shelly', body: htShellyReply },
        {
          match: 'GET http://192.0.2.35/rpc/Shelly.GetConfig',
          body: { sys: { device: { name: 'Hall H&T' } } },
        },
        { match: 'GET http://192.0.2.35/rpc/Shelly.GetStatus', body: { sys: { wakeup_period: 7200 } } },
        {
          match: 'GET http://192.0.2.35/rpc/Ws.GetConfig',
          body: { enable: true, server: otherServer },
        },
        // First Ws.SetConfig fails because sensor fell asleep while the person read the step (no reply -> network error).
      ]),
      { listenerPorts: [45100] as readonly number[], localAddress: '10.100.0.10' },
    );
    const ask = await shelly.beginSetup(ctxOther, { found: null, host: '192.0.2.35' });
    expect(ask.kind).toBe('step');
    if (ask.kind !== 'step' || ask.step.kind !== 'choose') return;
    expect(ask.step.stepKey).toBe('shelly.outbound_ws_takeover');
    expect(ask.step.choices[0]?.chosen).toBe(false);
    expect(ask.step.choices[0]?.name).toBe('Hall H&T (ws://10.100.0.5:45200)');
    expect(JSON.stringify(ask)).not.toContain(otherSecret);
    expect(ctxOther.calls.some((c) => c.url.endsWith('/rpc/Ws.SetConfig'))).toBe(false);

    // Declining takeover refuses without calling Ws.SetConfig and shows only scheme://host:port (no token).
    const declined = await shelly.continueSetup(ctxOther, ask.state, { kind: 'choose', keys: [] });
    expect(declined.kind).toBe('error');
    if (declined.kind === 'error') {
      expect(declined.errorCode).toBe('refused');
      expect(declined.detail).toBe('ws://10.100.0.5:45200');
      expect(JSON.stringify(declined)).not.toContain(otherSecret);
    }
    expect(ctxOther.calls.some((c) => c.url.endsWith('/rpc/Ws.SetConfig'))).toBe(false);

    // A very long unmasked hostname in another system's URL still caps refused `detail` at 300 chars.
    const longHost = `ws://${'a'.repeat(320)}.example.com:8123/api/shelly/ws`;
    const ctxLong = Object.assign(
      fakeContext([
        { match: 'GET http://192.0.2.37/shelly', body: htShellyReply },
        {
          match: 'GET http://192.0.2.37/rpc/Shelly.GetConfig',
          body: { sys: { device: { name: 'Long Host H&T' } } },
        },
        { match: 'GET http://192.0.2.37/rpc/Shelly.GetStatus', body: { sys: { wakeup_period: 7200 } } },
        {
          match: 'GET http://192.0.2.37/rpc/Ws.GetConfig',
          body: { enable: true, server: longHost },
        },
      ]),
      { listenerPorts: [45100] as readonly number[], localAddress: '10.100.0.10' },
    );
    const askLong = await shelly.beginSetup(ctxLong, { found: null, host: '192.0.2.37' });
    expect(askLong.kind).toBe('step');
    if (askLong.kind === 'step') {
      const decLong = await shelly.continueSetup(ctxLong, askLong.state, { kind: 'choose', keys: [] });
      expect(decLong.kind).toBe('error');
      if (decLong.kind === 'error') {
        expect(decLong.detail?.length).toBeLessThanOrEqual(300);
        expect(decLong.detail).not.toContain('/api/shelly/ws');
      }
    }

    // Confirming while asleep returns `shelly.outbound_ws_wake` telling the person to press its button and choose again.
    const asleepRetry = await shelly.continueSetup(ctxOther, ask.state, {
      kind: 'choose',
      keys: [must(ask.step.choices[0], 'choice').key],
    });
    expect(asleepRetry.kind).toBe('error');
    if (asleepRetry.kind !== 'error') return;
    expect(asleepRetry.errorCode).toBe('not_reached');
    expect(asleepRetry.step?.kind).toBe('choose');
    expect(asleepRetry.step?.stepKey).toBe('shelly.outbound_ws_wake');

    // Person wakes the sensor and chooses again -> writes Ws.SetConfig, skips reboot since restart_required is false, and stores outboundWsUrl.
    ctxOther.replies.push({
      match: 'POST http://192.0.2.35/rpc/Ws.SetConfig',
      body: { restart_required: false },
    });
    const moved = await shelly.continueSetup(ctxOther, asleepRetry.state, {
      kind: 'choose',
      keys: [must(ask.step.choices[0], 'choice').key],
    });
    expect(moved.kind).toBe('done');
    if (moved.kind !== 'done') return;
    const movedCfg = ShellyConfigSchema.parse(moved.config);
    expect(movedCfg.outboundWsUrl).toBe(`ws://10.100.0.10:45100/shelly/${movedCfg.outboundWsToken}`);
    expect(ctxOther.calls.some((c) => c.url.endsWith('/rpc/Ws.SetConfig'))).toBe(true);
    expect(ctxOther.calls.some((c) => c.url.endsWith('/rpc/Shelly.Reboot'))).toBe(false);
  });
});

describe('shelly auth and CoIoT primitives', () => {
  it('formats Basic, HTTP Digest SHA-256, and WS JSON-RPC SHA-256 auth correctly', () => {
    expect(basicAuthHeader('admin', 'pass')).toBe(`Basic ${Buffer.from('admin:pass').toString('base64')}`);

    const challenge = parseWwwAuthenticate(
      'Digest qop="auth", realm="shellyplus1-aabbccddeeff", nonce="12345", algorithm=SHA-256, stale=true',
    );
    expect(challenge).toEqual({
      realm: 'shellyplus1-aabbccddeeff',
      nonce: '12345',
      qop: 'auth',
      algorithm: 'SHA-256',
      opaque: null,
      stale: true,
    });

    const header = buildHttpDigestHeader(must(challenge, 'challenge'), {
      username: 'admin',
      password: 'secret',
      method: 'POST',
      uri: '/rpc/Switch.Set',
      nc: 2,
      cnonce: '987654321',
    });
    expect(header).toContain('Digest username="admin"');
    expect(header).toContain('realm="shellyplus1-aabbccddeeff"');
    expect(header).toContain('algorithm=SHA-256');
    expect(header).toContain('nc=00000002');
    expect(header).toMatch(/response="[0-9a-f]{64}"/);

    const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

    // Firmware 2.0+ WebSocket 401 challenge omits `nc`: must always send and hash 8-hex-digit "00000001".
    const fw2Challenge = parseRpcAuthChallenge(
      JSON.stringify({
        auth_type: 'digest',
        nonce: 1685710700,
        realm: 'shellypro4pm-aabbccddeeff',
        algorithm: 'SHA-256',
      }),
    );
    expect(fw2Challenge).not.toBeNull();
    expect(fw2Challenge?.nc).toBeUndefined();
    const wsAuth = buildRpcAuthObject(must(fw2Challenge, 'fw2Challenge'), {
      username: 'admin',
      password: 'secret',
      cnonce: 313273957,
    });
    const expectedHa1 = sha256('admin:shellypro4pm-aabbccddeeff:secret');
    const expectedHa2 = sha256('dummy_method:dummy_uri');
    const expectedResp = sha256(`${expectedHa1}:1685710700:00000001:313273957:auth:${expectedHa2}`);
    expect(wsAuth.username).toBe('admin');
    expect(wsAuth.realm).toBe('shellypro4pm-aabbccddeeff');
    expect(wsAuth.nc).toBe('00000001');
    expect(wsAuth.algorithm).toBe('SHA-256');
    expect(wsAuth.response).toBe(expectedResp);

    // Subsequent request (`nc: 2`) hashes and sends "00000002".
    const wsAuth2 = buildRpcAuthObject(must(fw2Challenge, 'fw2Challenge'), {
      username: 'admin',
      password: 'secret',
      nc: 2,
      cnonce: 313273957,
    });
    expect(wsAuth2.nc).toBe('00000002');
    expect(wsAuth2.response).toBe(sha256(`${expectedHa1}:1685710700:00000002:313273957:auth:${expectedHa2}`));
  });

  it('parses full and 6-hex short CoIoT packets, matches short ids by MAC suffix or sender IP, and rejects malformed frames', () => {
    const raw = buildCoIotDatagram({
      devId: 'SHHT-1#AABBCCDDEEFF#2',
      validity: 901, // LSB 1 -> 901 * 4 = 3604 s
      serial: 42,
      payload: {
        G: [
          [0, 3101, 21.4],
          [0, 3103, 52.0],
          [0, 3111, 88],
        ],
      },
    });
    const pkt = parseCoIotPacket(raw);
    expect(pkt).toEqual({
      deviceType: 'SHHT-1',
      mac: 'AABBCCDDEEFF',
      protocolVersion: 2,
      validity: 901,
      serial: 42,
      values: [
        [0, 3101, 21.4],
        [0, 3103, 52],
        [0, 3111, 88],
      ],
    });
    expect(parseCoIotValiditySec(must(pkt, 'pkt').validity)).toBe(3604);
    expect(parseCoIotValiditySec(600)).toBe(60); // LSB 0 -> 600 / 10 = 60 s

    // Short 6-hex device id (`longid: 0`, e.g. `SHSEN-1#4B3F9E#1`).
    const shortRaw = buildCoIotDatagram({
      devId: 'SHSEN-1#4B3F9E#1',
      validity: 600,
      serial: 7,
      payload: { G: [[0, 3101, 20.5]] },
    });
    const shortPkt = parseCoIotPacket(shortRaw, '192.0.2.77');
    expect(shortPkt).toEqual({
      deviceType: 'SHSEN-1',
      mac: '4B3F9E',
      protocolVersion: 1,
      validity: 600,
      serial: 7,
      values: [[0, 3101, 20.5]],
      remoteAddress: '192.0.2.77',
    });

    const subA = { mac: 'AABBCC4B3F9E', getHost: () => '192.0.2.77', onPacket: () => {} };
    const subB = { mac: '1122334B3F9E', getHost: () => '192.0.2.88', onPacket: () => {} };
    const subC = { mac: 'DDEEFF001122', getHost: () => '192.0.2.99', onPacket: () => {} };
    // Unique suffix match works even without remoteAddress.
    expect(
      matchCoIotSubscribers([subA, subC], { ...must(shortPkt, 'shortPkt'), remoteAddress: undefined }),
    ).toEqual([subA]);
    // Ambiguous suffix match disambiguates by sender address.
    expect(matchCoIotSubscribers([subA, subB, subC], must(shortPkt, 'shortPkt'))).toEqual([subA]);
    // Unmatched 6-hex short id falls back to sender address match.
    expect(
      matchCoIotSubscribers([subC], {
        ...must(shortPkt, 'shortPkt'),
        mac: '999999',
        remoteAddress: '192.0.2.99',
      }),
    ).toEqual([subC]);

    // Malformed frames must return null safely.
    expect(parseCoIotPacket(new Uint8Array([0x00, 0x01]))).toBeNull();
    expect(parseCoIotPacket(new Uint8Array([0x50, 0x1e, 0x00, 0x01, 0xf0]))).toBeNull();
    expect(parseCoIotPacket(new Uint8Array([0x50, 0x1e, 0x00, 0x01, 0xff, 0x7b]))).toBeNull();
  });

  it('validates outbound WebSocket path tokens, own-box matching, masking, device ids, and RFC 6455 framing', () => {
    expect(formatOutboundWsUrl('10.100.0.10', 45100, 'abcdef0123456789')).toBe(
      'ws://10.100.0.10:45100/shelly/abcdef0123456789',
    );
    expect(maskOutboundWsUrl('ws://10.100.0.10:45100/shelly/abcdef0123456789')).toBe(
      'ws://10.100.0.10:45100',
    );
    expect(maskOutboundWsUrl('ws://user:pass@10.100.0.5:8123/api/shelly/ws?token=xyz')).toBe(
      'ws://10.100.0.5:8123',
    );
    expect(
      isOwnOutboundWsServer('ws://10.100.0.10:45100/shelly/abcdef0123456789', '10.100.0.10', 45100),
    ).toBe(true);
    expect(
      isOwnOutboundWsServer('ws://10.100.0.10:45199/shelly/abcdef0123456789', '10.100.0.10', 45100),
    ).toBe(true);
    // Box IP changed (old IP 10.100.0.10, now 10.100.0.99), same listener port 45100 -> still this box's own!
    expect(
      isOwnOutboundWsServer('ws://10.100.0.10:45100/shelly/abcdef0123456789', '10.100.0.99', 45100),
    ).toBe(true);
    expect(
      isOwnOutboundWsServer('ws://[2001:db8::10]:45100/shelly/abcdef0123456789', '2001:db8::10', 45100),
    ).toBe(true);
    expect(isOwnOutboundWsServer('ws://10.100.0.10:8123/api/shelly/ws', '10.100.0.10', 45100)).toBe(false);
    expect(isOwnOutboundWsServer('ws://10.100.0.5:45200/shelly/abcdef0123456789', '10.100.0.10', 45100)).toBe(
      false,
    );
    expect(extractOutboundToken('/shelly/abcdef0123456789abcdef')).toBe('abcdef0123456789abcdef');
    expect(extractOutboundToken('/shelly/short')).toBeNull();
    expect(extractOutboundToken('/other/abcdef0123456789')).toBeNull();
    expect(tokensEqual('abcdef0123456789', 'abcdef0123456789')).toBe(true);
    expect(tokensEqual('abcdef0123456789', 'abcdef0123456780')).toBe(false);
    // RFC 6455 section 1.3 test vector.
    expect(computeWsAccept('dGhlIHNhbXBsZSBub25jZQ==')).toBe('s3pPLMBiTxaQ9kYGzzhZRbK+xOo=');

    expect(
      matchesRegisteredDevice(
        { deviceId: 'shellyplusht-aabbccddeeff' },
        { src: 'shellyplusht-aabbccddeeff' },
      ),
    ).toBe(true);
    expect(
      matchesRegisteredDevice(
        { deviceId: 'shellyplusht-aabbccddeeff' },
        { src: 'shellyplusht-000000000000' },
      ),
    ).toBe(false);
    expect(matchesRegisteredDevice({ deviceId: 'shellyplusht-aabbccddeeff' }, {})).toBe(false);

    const payload = Buffer.from('{"src":"shellyplusht-aabbccddeeff","method":"NotifyFullStatus"}', 'utf8');
    const masked = maskClientFrame(WS_OP_TEXT, payload);
    const decoded = decodeWsFrames(masked);
    expect(decoded.protocolError).toBe(false);
    expect(decoded.frames).toHaveLength(1);
    expect(decoded.frames[0]?.payload.toString('utf8')).toBe(payload.toString('utf8'));

    // Unmasked client frames must be rejected as protocol errors.
    const unmasked = Buffer.concat([Buffer.from([0x81, 0x02]), Buffer.from('hi')]);
    expect(decodeWsFrames(unmasked).protocolError).toBe(true);
  });

  it('selects only home-network IPv4 interfaces for CoIoT multicast membership', () => {
    expect(isHomeNetworkIpv4('10.100.0.5')).toBe(true);
    expect(isHomeNetworkIpv4('172.20.1.5')).toBe(true);
    expect(isHomeNetworkIpv4('169.254.1.5')).toBe(true);
    expect(isHomeNetworkIpv4('169.254.169.254')).toBe(false); // cloud metadata
    expect(isHomeNetworkIpv4('100.100.100.200')).toBe(false); // cloud / Tailscale CGNAT
    expect(isHomeNetworkIpv4('127.0.0.1')).toBe(false);
    expect(isHomeNetworkIpv4('203.0.113.10')).toBe(false);

    const addrs = homeNetworkIpv4Addresses({
      lo: [
        {
          address: '127.0.0.1',
          netmask: '255.0.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: true,
          cidr: '127.0.0.1/8',
        },
      ],
      eth0: [
        {
          address: '10.100.0.5',
          netmask: '255.255.0.0',
          family: 'IPv4',
          mac: '00:11:22:33:44:55',
          internal: false,
          cidr: '10.100.0.5/16',
        },
        {
          address: 'fe80::1',
          netmask: 'ffff:ffff:ffff:ffff::',
          family: 'IPv6',
          mac: '00:11:22:33:44:55',
          internal: false,
          cidr: 'fe80::1/64',
          scopeid: 2,
        },
      ],
      wlan0: [
        {
          address: '172.20.1.5',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:11:22:33:44:66',
          internal: false,
          cidr: '172.20.1.5/24',
        },
      ],
      tailscale0: [
        {
          address: '100.100.100.200',
          netmask: '255.192.0.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '100.100.100.200/10',
        },
      ],
    });
    expect(addrs).toEqual(['10.100.0.5', '172.20.1.5']);
  });
});
