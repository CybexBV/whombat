import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { HouseSetupStep } from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { IntegrationContext, SerialDeviceInfo } from '../integration.js';
import { fakeContext } from '../testing.js';
import type { ZwaveProbeFn } from './driver.js';
import { zwave } from './index.js';
import { beginZwaveSetup, continueZwaveSetup, discoverZwave, ZWAVE_TEXT_KEYS } from './setup.js';

const VALID_KEYS = {
  s0_legacy_key: '101112131415161718191a1b1c1d1e1f',
  s2_unauthenticated_key: '202122232425262728292a2b2c2d2e2f',
  s2_authenticated_key: '303132333435363738393a3b3c3d3e3f',
  s2_access_control_key: '404142434445464748494a4b4c4d4e4f',
  lr_s2_authenticated_key: '505152535455565758595a5b5c5d5e5f',
  lr_s2_access_control_key: '606162636465666768696a6b6c6d6e6f',
};

function makeSerialCtx(opts?: {
  devices?: SerialDeviceInfo[];
  withBridge?: boolean;
  withDataDir?: boolean;
}): IntegrationContext {
  const base = fakeContext();
  const devices = opts?.devices;
  return {
    ...base,
    ...(devices !== undefined ? { serialDevices: async () => devices } : {}),
    ...(opts?.withBridge !== false
      ? {
          serialBridge: async () => ({ port: 12345, close: async () => {} }),
        }
      : {}),
    ...(opts?.withDataDir !== false ? { dataDir: '/var/lib/whombat-house/zwave-test' } : {}),
  };
}

const okProbe: ZwaveProbeFn = async () => ({
  ok: true,
  homeId: 'a1b2c3d4',
  ownNodeId: 1,
  nodeCount: 0,
  firmwareVersion: '7.22.0',
  chipType: 'EFR32ZG23',
});

/** A stick that already holds three devices (a network Home Assistant ran). */
const populatedProbe: ZwaveProbeFn = async () => ({
  ok: true,
  homeId: 'a1b2c3d4',
  ownNodeId: 1,
  nodeCount: 3,
  firmwareVersion: '7.22.0',
  chipType: 'EFR32ZG23',
});

describe('zwave discovery and setup flow', () => {
  it('declares takeover sharing, serial network need, and matching TEXT.md keys', () => {
    expect(zwave.id).toBe('zwave');
    expect(zwave.sharing).toBe('takeover');
    expect(zwave.network.serial).toBe(true);
    expect(zwave.network.homePorts.length).toBeGreaterThan(0);

    const textMd = readFileSync(join(import.meta.dirname, 'TEXT.md'), 'utf8');
    for (const key of ZWAVE_TEXT_KEYS) {
      // Each key has its own row with English and Dutch words.
      const row = textMd.split('\n').find((line) => line.startsWith(`| \`${key}\` |`));
      expect(row, key).toBeDefined();
      const [, english, dutch] = (row ?? '')
        .split('|')
        .map((cell) => cell.trim())
        .filter(Boolean);
      expect(english, `${key} in English`).toBeTruthy();
      expect(dutch, `${key} in Dutch`).toBeTruthy();
    }
    expect(ZWAVE_TEXT_KEYS).toContain('zwave.step.joined_without_security');
  });

  it('discovers USB sticks via ctx.serialDevices and handles absent serialDevices gracefully', async () => {
    const withoutSerial = fakeContext();
    expect(await discoverZwave(withoutSerial)).toEqual([]);

    const ctx = makeSerialCtx({
      devices: [
        {
          path: '/dev/serial/by-id/usb-Nabu_Casa_Connect_ZWA-2_1234-if00',
          vendorId: '303a',
          productId: '4001',
          manufacturer: 'Nabu Casa',
          product: 'Home Assistant Connect ZWA-2',
          serialNumber: '1234',
        },
      ],
    });
    const found = await discoverZwave(ctx);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({
      integration: 'zwave',
      name: 'Home Assistant Connect ZWA-2',
      model: 'Connect ZWA-2',
      host: '/dev/serial/by-id/usb-Nabu_Casa_Connect_ZWA-2_1234-if00',
      port: null,
    });
  });

  it('migrates an existing Home Assistant stick with secret key fields and Home ID uniqueKey', async () => {
    const ctx = makeSerialCtx();
    const found = {
      integration: 'zwave' as const,
      key: 'usb:303a:4001:1234',
      name: 'Home Assistant Connect ZWA-2',
      model: 'Connect ZWA-2',
      host: '/dev/serial/by-id/usb-Nabu_Casa_Connect_ZWA-2_1234-if00',
      port: null,
      alreadySetUp: false,
    };

    const step1 = await beginZwaveSetup(ctx, { found, host: null });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;
    expect(HouseSetupStep.safeParse(step1.step).success).toBe(true);
    expect(step1.step.kind).toBe('form');

    const step2 = await continueZwaveSetup(
      ctx,
      step1.state,
      { kind: 'form', values: { mode: 'migrate_ha' } },
      okProbe,
    );
    expect(step2.kind).toBe('step');
    if (step2.kind !== 'step' || step2.step.kind !== 'form') return;
    expect(HouseSetupStep.safeParse(step2.step).success).toBe(true);
    expect(step2.step.fields.every((f) => f.kind === 'secret' && f.value === undefined)).toBe(true);
    expect(step2.step.fields.map((f) => f.key)).toEqual([
      's0_legacy_key',
      's2_unauthenticated_key',
      's2_authenticated_key',
      's2_access_control_key',
      'lr_s2_authenticated_key',
      'lr_s2_access_control_key',
    ]);

    // Bad key is refused with wrong_code and never leaks the secret in detail.
    const bad = await continueZwaveSetup(
      ctx,
      step2.state,
      { kind: 'form', values: { ...VALID_KEYS, s2_authenticated_key: 'badsecret123' } },
      okProbe,
    );
    expect(bad.kind).toBe('error');
    if (bad.kind === 'error') {
      expect(bad.errorCode).toBe('wrong_code');
      expect(bad.detail).not.toContain('badsecret123');
      expect(bad.step?.kind).toBe('form');
    }

    // Valid keys succeed and return sealed config keyed by controller Home ID.
    const done = await continueZwaveSetup(ctx, step2.state, { kind: 'form', values: VALID_KEYS }, okProbe);
    expect(done.kind).toBe('done');
    if (done.kind === 'done') {
      expect(done.uniqueKey).toBe('zwave:home:a1b2c3d4');
      expect(done.title).toBe('Home Assistant Connect ZWA-2');
      expect(done.config.transport).toMatchObject({
        kind: 'usb',
        path: '/dev/serial/by-id/usb-Nabu_Casa_Connect_ZWA-2_1234-if00',
      });
      expect(done.config.securityKeys.s2Authenticated).toBe(VALID_KEYS.s2_authenticated_key);
      expect(done.config.homeId).toBe('a1b2c3d4');
    }
  });

  it('sets up a new network from a typed host:port and generates all six keys randomly', async () => {
    const ctx = makeSerialCtx({ withBridge: false }); // TCP does not need serialBridge.
    const step1 = await beginZwaveSetup(ctx, { found: null, host: '192.0.2.50:3333' });
    expect(step1.kind).toBe('step');
    if (step1.kind !== 'step') return;

    const done = await continueZwaveSetup(
      ctx,
      step1.state,
      { kind: 'form', values: { mode: 'new_network' } },
      okProbe,
    );
    expect(done.kind).toBe('done');
    if (done.kind === 'done') {
      expect(done.uniqueKey).toBe('zwave:home:a1b2c3d4');
      expect(done.title).toBe('Z-Wave (192.0.2.50:3333)');
      expect(done.config.transport).toEqual({ kind: 'tcp', host: '192.0.2.50', port: 3333 });
      expect(Object.keys(done.config.securityKeys)).toHaveLength(6);
      expect(new Set(Object.values(done.config.securityKeys)).size).toBe(6);
    }
  });

  it('moving needs the S0 key and makes missing Long Range keys new', async () => {
    const ctx = makeSerialCtx({ withBridge: false });
    const step1 = await beginZwaveSetup(ctx, { found: null, host: '192.0.2.50:3333' });
    if (step1.kind !== 'step') throw new Error('expected step');
    const keysStep = await continueZwaveSetup(
      ctx,
      step1.state,
      { kind: 'form', values: { mode: 'migrate_ha' } },
      okProbe,
    );
    if (keysStep.kind !== 'step' || keysStep.step.kind !== 'form') throw new Error('expected the keys step');
    expect(keysStep.step.fields.find((f) => f.key === 's0_legacy_key')?.optional).toBe(false);
    expect(keysStep.step.fields.find((f) => f.key === 'lr_s2_authenticated_key')?.optional).toBe(true);

    const { s0_legacy_key: _s0, ...withoutS0 } = VALID_KEYS;
    const noS0 = await continueZwaveSetup(ctx, keysStep.state, { kind: 'form', values: withoutS0 }, okProbe);
    expect(noS0).toMatchObject({ kind: 'error', errorCode: 'wrong_code', step: { kind: 'form' } });

    const { lr_s2_authenticated_key: _lr1, lr_s2_access_control_key: _lr2, ...classicOnly } = VALID_KEYS;
    const done = await continueZwaveSetup(
      ctx,
      keysStep.state,
      { kind: 'form', values: classicOnly },
      okProbe,
    );
    if (done.kind !== 'done') throw new Error(`expected done, got ${JSON.stringify(done)}`);
    expect(done.config.securityKeys).toMatchObject({
      s0Legacy: VALID_KEYS.s0_legacy_key,
      s2AccessControl: VALID_KEYS.s2_access_control_key,
    });
    expect(done.config.securityKeys.lrS2Authenticated).toMatch(/^[0-9a-f]{32}$/);
    expect(done.config.securityKeys.lrS2AccessControl).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set(Object.values(done.config.securityKeys)).size).toBe(6);
  });

  it('asks before a new network on a stick that already has devices, and offers moving instead', async () => {
    const ctx = makeSerialCtx({ withBridge: false });
    const step1 = await beginZwaveSetup(ctx, { found: null, host: '192.0.2.50:3333' });
    if (step1.kind !== 'step') throw new Error('expected step');

    const ask = await continueZwaveSetup(
      ctx,
      step1.state,
      { kind: 'form', values: { mode: 'new_network' } },
      populatedProbe,
    );
    if (ask.kind !== 'step' || ask.step.kind !== 'form')
      throw new Error(`expected a question, got ${JSON.stringify(ask)}`);
    expect(HouseSetupStep.safeParse(ask.step).success).toBe(true);
    expect(ask.step.stepKey).toBe('zwave.step.confirm_new_network');
    expect(ask.step.fields[0]).toMatchObject({
      key: 'choice',
      options: ['move', 'new_network'],
      value: 'move',
    });

    // "Move it instead" goes to the keys.
    const move = await continueZwaveSetup(
      ctx,
      ask.state,
      { kind: 'form', values: { choice: 'move' } },
      populatedProbe,
    );
    expect(move).toMatchObject({ kind: 'step', step: { stepKey: 'zwave.step.keys' } });

    // An explicit yes makes the new network.
    const yes = await continueZwaveSetup(
      ctx,
      ask.state,
      { kind: 'form', values: { choice: 'new_network' } },
      populatedProbe,
    );
    if (yes.kind !== 'done') throw new Error(`expected done, got ${JSON.stringify(yes)}`);
    expect(Object.keys(yes.config.securityKeys)).toHaveLength(6);

    // An empty stick doesn't ask.
    expect(
      (await continueZwaveSetup(ctx, step1.state, { kind: 'form', values: { mode: 'new_network' } }, okProbe))
        .kind,
    ).toBe('done');
  });

  it('refuses a network bridge on a port the box does not open for Z-Wave', async () => {
    const ctx = makeSerialCtx({ withBridge: false });
    const typed = await beginZwaveSetup(ctx, { found: null, host: '192.0.2.50:2000' });
    expect(typed).toMatchObject({ kind: 'error', errorCode: 'refused', step: { kind: 'form' } });
    if (typed.kind === 'error') expect(typed.detail).toContain('3333');

    const step1 = await beginZwaveSetup(ctx, { found: null, host: null });
    if (step1.kind !== 'step') throw new Error('expected step');
    const inForm = await continueZwaveSetup(
      ctx,
      step1.state,
      { kind: 'form', values: { target: 'tcp://192.0.2.50:8080', mode: 'new_network' } },
      okProbe,
    );
    expect(inForm).toMatchObject({ kind: 'error', errorCode: 'refused', step: { kind: 'form' } });

    const found = await beginZwaveSetup(ctx, {
      found: {
        integration: 'zwave',
        key: 'tcp:192.0.2.51',
        name: 'Z-Wave bridge',
        model: null,
        host: '192.0.2.51',
        port: 23,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(found).toMatchObject({ kind: 'error', errorCode: 'refused' });

    for (const port of [3333, 4001, 6638, 20108]) {
      expect((await beginZwaveSetup(ctx, { found: null, host: `192.0.2.50:${port}` })).kind).toBe('step');
    }
  });

  it('refuses cleanly when host capabilities are absent, address is invalid, or stick fails probe', async () => {
    // Missing dataDir -> failed.
    const noDataDir = makeSerialCtx({ withDataDir: false });
    const r1 = await beginZwaveSetup(noDataDir, { found: null, host: '192.0.2.50:3333' });
    expect(r1).toMatchObject({ kind: 'error', errorCode: 'failed', step: null });

    // Missing serialBridge for USB stick -> failed.
    const noBridge = makeSerialCtx({ withBridge: false });
    const r2 = await beginZwaveSetup(noBridge, {
      found: {
        integration: 'zwave',
        key: 'usb:0658:0200:1',
        name: 'Z-Stick',
        model: 'Z-Stick',
        host: '/dev/serial/by-id/usb-0658_0200-if00',
        port: null,
        alreadySetUp: false,
      },
      host: null,
    });
    expect(r2).toMatchObject({ kind: 'error', errorCode: 'failed', step: null });

    // Invalid typed host -> refused with retry form.
    const ctx = makeSerialCtx();
    const r3 = await beginZwaveSetup(ctx, { found: null, host: '192.0.2.50' });
    expect(r3.kind).toBe('error');
    if (r3.kind === 'error') {
      expect(r3.errorCode).toBe('refused');
      expect(r3.step?.kind).toBe('form');
    }

    // Probe failures map cleanly to not_reached, not_found, timed_out.
    const step1 = await beginZwaveSetup(ctx, { found: null, host: '192.0.2.50:3333' });
    if (step1.kind !== 'step') throw new Error('expected step');
    for (const reason of ['not_reached', 'not_found', 'timed_out'] as const) {
      const failProbe: ZwaveProbeFn = async () => ({ ok: false, reason, detail: `probe ${reason}` });
      const res = await continueZwaveSetup(
        ctx,
        step1.state,
        { kind: 'form', values: { mode: 'new_network' } },
        failProbe,
      );
      expect(res).toMatchObject({ kind: 'error', errorCode: reason, detail: `probe ${reason}` });
    }
  });
});
