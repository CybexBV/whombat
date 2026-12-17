import { describe, expect, it } from 'vitest';
import { createMockPixelSession, HEALTHY_SAFETY_STDOUT, makeHealthyContext } from './_testHarness';
import { createPixelMaintenanceClient } from './client';
import { isPixelMaintenanceError } from './errors';
import { assertSafetyPolicy, evaluateSafetyPolicy, parseSafetyOutput } from './safety';

const NOW = 1_700_000_000_000;

describe('Pixel live safety checks (Android 17 KeyguardServiceDelegate + telephony + context)', () => {
  it('allows interaction only when KeyguardServiceDelegate showing=false, line idle, backup off, Gateway idle, and device verified', () => {
    const snap = parseSafetyOutput(HEALTHY_SAFETY_STDOUT, {
      context: makeHealthyContext(NOW),
      expectedDevice: { model: 'Pixel 9 Pro XL', device: 'komodo' },
      nowMs: NOW,
    });

    expect(snap.keyguard).toBe('unlocked');
    expect(snap.keyguardLocked).toBe(false);
    expect(snap.userUnlocked).toBe(true);
    expect(snap.bootCompleted).toBe(true);
    expect(snap.line).toBe('idle');
    expect(snap.lineIdle).toBe(true);
    expect(snap.modemCount).toBe(1);
    expect(snap.deviceVerified).toBe(true);
    expect(snap.adbSafeForInput).toBe(true);
    expect(snap.interactionAllowed).toBe(true);
    expect(snap.blockReasons).toEqual([]);
  });

  it('blocks all interaction when Android 17 KeyguardServiceDelegate reports showing=true', () => {
    const stdout = HEALTHY_SAFETY_STDOUT.replace('kg.ksd_show=false', 'kg.ksd_show=true');
    const snap = parseSafetyOutput(stdout, {
      context: makeHealthyContext(NOW),
      nowMs: NOW,
    });

    expect(snap.keyguard).toBe('locked');
    expect(snap.keyguardLocked).toBe(true);
    expect(snap.adbSafeForInput).toBe(false);
    expect(snap.interactionAllowed).toBe(false);
    expect(snap.blockReasons).toContain('keyguard_locked');
    expect(() => assertSafetyPolicy(snap, 'screen_input')).toThrowError();
    try {
      assertSafetyPolicy(snap, 'screen_input');
    } catch (err) {
      expect(isPixelMaintenanceError(err) && err.code).toBe('keyguard_locked');
    }
  });

  it('blocks all interaction when keyguard reading is missing', () => {
    const stdout = [
      'dev.model=Pixel 9 Pro XL',
      'dev.device=komodo',
      'bt.done=1',
      'bt.ce=true',
      'bt.ust=RUNNING_UNLOCKED',
      'kg.ksd=1',
      'tel.phone=0',
      'tel.call=0',
      'tel.end=1',
    ].join('\n');
    const snap = parseSafetyOutput(stdout, { context: makeHealthyContext(NOW), nowMs: NOW });

    expect(snap.keyguard).toBe('unknown');
    expect(snap.keyguardLocked).toBeNull();
    expect(snap.adbSafeForInput).toBe(false);
    expect(snap.interactionAllowed).toBe(false);
    expect(snap.blockReasons).toContain('keyguard_unknown');
    expect(evaluateSafetyPolicy(snap, 'screen_input')).toContain('keyguard_unknown');
    expect(evaluateSafetyPolicy(snap, 'file_read')).toContain('keyguard_unknown');
    expect(evaluateSafetyPolicy(snap, 'file_write')).toContain('keyguard_unknown');
  });

  it('blocks all interaction when keyguard signals are ambiguous or contradictory', () => {
    const contradictory = [HEALTHY_SAFETY_STDOUT, 'kg.mlock=true'].join('\n');
    const snap1 = parseSafetyOutput(contradictory, { context: makeHealthyContext(NOW), nowMs: NOW });
    expect(snap1.keyguard).toBe('ambiguous');
    expect(snap1.keyguardLocked).toBeNull();
    expect(snap1.adbSafeForInput).toBe(false);
    expect(snap1.interactionAllowed).toBe(false);
    expect(snap1.blockReasons).toContain('keyguard_ambiguous');

    const inputRestricted = HEALTHY_SAFETY_STDOUT.replace('kg.ksd_in=false', 'kg.ksd_in=true');
    const snap2 = parseSafetyOutput(inputRestricted, { context: makeHealthyContext(NOW), nowMs: NOW });
    expect(snap2.keyguard).toBe('ambiguous');
    expect(snap2.interactionAllowed).toBe(false);

    const malformed = HEALTHY_SAFETY_STDOUT.replace('kg.ksd_show=false', 'kg.ksd_show=maybe');
    const snap3 = parseSafetyOutput(malformed, { context: makeHealthyContext(NOW), nowMs: NOW });
    expect(snap3.keyguard).toBe('ambiguous');
    expect(snap3.interactionAllowed).toBe(false);
  });

  it('handles dual-SIM telephony dumps strictly and fails closed on ringing, active call, audio call, or partial dumps', () => {
    const dualIdle = [
      'dev.model=Pixel 9 Pro XL',
      'dev.device=komodo',
      'bt.done=1',
      'bt.ce=true',
      'kg.ksd_show=false',
      'tel.phone=0',
      'tel.call=0',
      'tel.phone=1',
      'tel.call=0',
      'tel.end=1',
      'aud.mode=MODE_NORMAL',
    ].join('\n');
    const okSnap = parseSafetyOutput(dualIdle, { context: makeHealthyContext(NOW), nowMs: NOW });
    expect(okSnap.line).toBe('idle');
    expect(okSnap.modemCount).toBe(2);
    expect(okSnap.interactionAllowed).toBe(true);

    const sim2Ringing = dualIdle.replace('tel.phone=1\ntel.call=0', 'tel.phone=1\ntel.call=1');
    const ringSnap = parseSafetyOutput(sim2Ringing, { context: makeHealthyContext(NOW), nowMs: NOW });
    expect(ringSnap.line).toBe('ringing');
    expect(ringSnap.lineIdle).toBe(false);
    expect(ringSnap.interactionAllowed).toBe(false);
    expect(ringSnap.blockReasons).toContain('line_ringing');

    const partialDump = dualIdle.replace('\ntel.end=1', '');
    const partialSnap = parseSafetyOutput(partialDump, { context: makeHealthyContext(NOW), nowMs: NOW });
    expect(partialSnap.line).toBe('unknown');
    expect(partialSnap.lineIdle).toBeNull();
    expect(partialSnap.interactionAllowed).toBe(false);
    expect(partialSnap.blockReasons).toContain('line_unknown');

    const audioCall = HEALTHY_SAFETY_STDOUT.replace('aud.mode=MODE_NORMAL', 'aud.mode=MODE_IN_CALL');
    const audioSnap = parseSafetyOutput(audioCall, { context: makeHealthyContext(NOW), nowMs: NOW });
    expect(audioSnap.line).toBe('active_call');
    expect(audioSnap.interactionAllowed).toBe(false);
  });

  it('fails closed on stale context, missing backup state, active backup, busy Gateway, and device mismatch', () => {
    const staleSnap = parseSafetyOutput(HEALTHY_SAFETY_STDOUT, {
      context: { ...makeHealthyContext(NOW), capturedAtMs: NOW - 20_000 },
      nowMs: NOW,
    });
    expect(staleSnap.contextFresh).toBe(false);
    expect(staleSnap.interactionAllowed).toBe(false);
    expect(staleSnap.blockReasons).toContain('context_stale');

    const missingCtx = parseSafetyOutput(HEALTHY_SAFETY_STDOUT, { nowMs: NOW });
    expect(missingCtx.adbSafeForInput).toBe(true);
    expect(missingCtx.interactionAllowed).toBe(false);
    expect(missingCtx.blockReasons).toContain('backup_unknown');
    expect(missingCtx.blockReasons).toContain('gateway_status_unknown');

    const backupSnap = parseSafetyOutput(HEALTHY_SAFETY_STDOUT, {
      context: { ...makeHealthyContext(NOW), backupActive: true },
      nowMs: NOW,
    });
    expect(backupSnap.interactionAllowed).toBe(false);
    expect(backupSnap.blockReasons).toContain('backup_active');

    const wrongDevice = parseSafetyOutput(HEALTHY_SAFETY_STDOUT, {
      context: makeHealthyContext(NOW),
      expectedDevice: { model: 'Pixel 9 Pro XL', device: 'other' },
      nowMs: NOW,
    });
    expect(wrongDevice.deviceVerified).toBe(false);
    expect(wrongDevice.interactionAllowed).toBe(false);
    expect(wrongDevice.blockReasons).toContain('device_mismatch');
  });

  it('reserves offlineRecovery for the Gateway settings screen and verified repairs', () => {
    const snap = parseSafetyOutput(HEALTHY_SAFETY_STDOUT, {
      context: {
        gatewayIdle: false,
        backupActive: false,
        offlineRecovery: true,
        capturedAtMs: NOW - 1_000,
      },
      nowMs: NOW,
    });
    expect(snap.interactionAllowed).toBe(false);
    expect(evaluateSafetyPolicy(snap, 'screen_activity')).toEqual([]);
    for (const policy of ['screen_input', 'file_read', 'file_write', 'network_test'] as const) {
      expect(evaluateSafetyPolicy(snap, policy)).toContain('gateway_busy');
    }
    expect(evaluateSafetyPolicy(snap, 'update_screen')).toContain('gateway_busy');
  });

  it('requires an unlocked user, confirmed boot, fresh status and no Android audio call', () => {
    for (const [before, after] of [
      ['bt.done=1', ''],
      ['bt.ce=true', 'bt.ce=false'],
      ['aud.mode=MODE_NORMAL', 'aud.mode=MODE_IN_COMMUNICATION'],
      ['dev.model=Pixel 9 Pro XL', ''],
    ] as const) {
      const snap = parseSafetyOutput(HEALTHY_SAFETY_STDOUT.replace(before, after), {
        context: makeHealthyContext(NOW),
        nowMs: NOW,
      });
      expect(snap.interactionAllowed, before).toBe(false);
      expect(evaluateSafetyPolicy(snap, 'screen_input').length).toBeGreaterThan(0);
    }
    const unstamped = parseSafetyOutput(HEALTHY_SAFETY_STDOUT, {
      context: { gatewayIdle: true, backupActive: false },
    });
    expect(unstamped.interactionAllowed).toBe(false);
    expect(evaluateSafetyPolicy(unstamped, 'file_write')).toContain('context_stale');
  });

  it('coalesces concurrent readSafetyState calls and lets one caller abort without killing the other', async () => {
    const mock = createMockPixelSession(() => ({
      stdout: HEALTHY_SAFETY_STDOUT,
      delayMs: 30,
    }));
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    const acB = new AbortController();
    const pA = client.readSafetyState();
    const pB = client.readSafetyState({ signal: acB.signal });
    acB.abort();

    await expect(pB).rejects.toMatchObject({ code: 'aborted' });
    const resA = await pA;
    expect(resA.interactionAllowed).toBe(true);
    expect(mock.commands).toHaveLength(1);
    client.dispose();
  });

  it('rejects expired/non-ready sessions, works over noneProtocol fallback, and blocks sensitive actions on stale context or ambiguous keyguard', async () => {
    let safetyOut = [HEALTHY_SAFETY_STDOUT, 'kg.mlock=true'].join('\n'); // ambiguous keyguard
    const mock = createMockPixelSession(() => ({ stdout: safetyOut }), { supportShellProtocol: false });

    let capturedAtMs = NOW - 30_000; // stale
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => ({
        gatewayIdle: true,
        backupActive: false,
        capturedAtMs,
      }),
      now: () => NOW,
    });

    // Stale context + ambiguous keyguard blocks screen activity & network test
    await expect(client.openGatewayScreen({ screen: 'app_details', confirmed: true })).rejects.toMatchObject({
      code: 'context_stale',
    });

    // Fresh context, still ambiguous keyguard -> blocks with keyguard_ambiguous
    capturedAtMs = NOW - 1_000;
    await expect(client.openGatewayScreen({ screen: 'app_details', confirmed: true })).rejects.toMatchObject({
      code: 'keyguard_ambiguous',
    });

    // Clean unlocked keyguard works even over noneProtocol fallback
    safetyOut = HEALTHY_SAFETY_STDOUT;
    const clean = await client.readSafetyState();
    expect(clean.interactionAllowed).toBe(true);

    // Expired session rejected immediately
    mock.setRemainingMs(0);
    await expect(client.readSafetyState()).rejects.toMatchObject({ code: 'session_expired' });

    // Connecting (non-ready) session rejected immediately
    mock.setRemainingMs(60_000);
    mock.setState('connecting');
    await expect(client.readSafetyState()).rejects.toMatchObject({ code: 'session_not_ready' });

    client.dispose();
  });
});
