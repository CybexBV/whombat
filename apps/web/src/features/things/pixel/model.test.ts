/**
 * What the Pixel tools decide without the phone: who may ask for a session and in which mode, the key's scope, when a
 * newer page ends a session, the settings copy's review, and which words an engine's code gets. Also the two signed
 * presses: a session request counts only when it was recorded.
 */
import type { LinkGatewayCopyState, PixelManagement } from '@whombat/core';
import { linkGatewayRestorePlan } from '@whombat/core';
import { describe, expect, it, vi } from 'vitest';
import { EN_PIXEL } from '../../../i18n/en-pixel';
import {
  browserReady,
  defaultPicked,
  engineError,
  launchState,
  pageVerdict,
  pixelTargetId,
  restoreProgress,
  restoreRows,
  safetyContext,
  sessionDeadline,
  settingsFile,
  sizeOf,
  toolAllowed,
} from './model';
import { askForBrowser, pressSetting } from './ownerActions';
import { errorKey, wasCancelled } from './words';

const PAIRING = 'a'.repeat(64);

function pixel(
  over: Partial<PixelManagement> = {},
  adb: Partial<PixelManagement['adb']> = {},
): PixelManagement {
  return {
    pairing: PAIRING,
    manage: true,
    idle: true,
    backup: false,
    adb: { enabled: true, state: 'ready', session: 'closed', remaining_s: 0, ...adb },
    ...over,
  } as PixelManagement;
}

const err = (name: string, code: string) =>
  Object.assign(new Error('raw words from the phone'), { name, code });

describe('who may ask for a session', () => {
  it('opens a normal session only for the owner with ADB ready, the line idle and no backup', () => {
    expect(launchState(pixel(), true)).toEqual({ mode: 'normal', block: null });
    expect(launchState(pixel({}, { state: 'unknown' }), true).mode).toBe('normal');
    expect(launchState(pixel({ idle: false }, { state: 'unknown' }), true).block).toBe('check_gateway');
    expect(launchState(pixel({ idle: false, backup: true }, { state: 'unknown' }), true).block).toBe(
      'backup',
    );
    expect(launchState(pixel({ idle: false }, { state: 'unknown', session: 'connected' }), true).block).toBe(
      'other_session',
    );
    expect(launchState(pixel({ manage: false }), true).block).toBe('look_only');
    expect(launchState(pixel({}, { enabled: false }), true).block).toBe('checks_off');
    expect(launchState(pixel({}, { state: 'unauthorized' }), true).block).toBe('adb_unauthorized');
    expect(launchState(pixel({}, { state: 'absent' }), true).block).toBe('adb_absent');
    expect(launchState(pixel({}, { state: 'busy' }), true).block).toBe('adb_not_ready');
    expect(launchState(pixel({}, { session: 'waiting' }), true).block).toBe('other_session');
    expect(launchState(pixel({ backup: true }), true).block).toBe('backup');
    expect(launchState(pixel(), false).block).toBe('browser');
  });

  it('opens the offline repair only on the page’s word, never on a missing idle reading', () => {
    expect(launchState(pixel({ idle: false, offlineRecovery: true }), true)).toEqual({
      mode: 'offline',
      block: null,
    });
    expect(launchState(pixel({ idle: false }), true)).toEqual({ mode: null, block: 'busy' });
    expect(toolAllowed('offline', 'packages')).toBe(true);
    expect(toolAllowed('offline', 'permissions')).toBe(true);
    for (const tool of ['screen', 'apps', 'files', 'update', 'network', 'hardware'] as const)
      expect(toolAllowed('offline', tool)).toBe(false);
    // Its own session doesn't block itself.
    expect(launchState(pixel({}, { session: 'connected' }), true, true).mode).toBe('normal');
  });

  it('never hands the offline approval to the maintenance engine', () => {
    expect(safetyContext(pixel({ idle: false, offlineRecovery: true }), 5).offlineRecovery).toBe(false);
    expect(safetyContext(null, 5)).toMatchObject({ gatewayIdle: null, backupActive: null });
  });

  it('needs a secure page with WebCrypto and IndexedDB', () => {
    const env = { isSecureContext: true, crypto: { subtle: {}, getRandomValues: () => 0 }, indexedDB: {} };
    expect(browserReady(env)).toBe(true);
    expect(browserReady({ ...env, isSecureContext: false })).toBe(false);
    expect(browserReady({ ...env, indexedDB: undefined })).toBe(false);
  });
});

describe('the key’s scope', () => {
  it('hashes box, connection and pairing so none of them is stored', async () => {
    const id = await pixelTargetId('box-1', 'connection:con_x', PAIRING, crypto.subtle);
    expect(id).toMatch(/^px-[0-9a-f]{64}$/);
    expect(id).not.toContain(PAIRING);
    expect(await pixelTargetId('box-1', 'connection:con_x', PAIRING, crypto.subtle)).toBe(id);
    expect(await pixelTargetId('box-2', 'connection:con_x', PAIRING, crypto.subtle)).not.toBe(id);
    expect(await pixelTargetId('box-1', 'connection:con_x', 'b'.repeat(64), crypto.subtle)).not.toBe(id);
    await expect(
      pixelTargetId('box-1', 'connection:con_x', 'not-a-pairing', crypto.subtle),
    ).rejects.toThrow();
  });
});

describe('a newer page and an open session', () => {
  it('ends the session when the rights, the pairing or the Pixel go', () => {
    expect(pageVerdict(PAIRING, pixel())).toBe('keep');
    expect(pageVerdict(PAIRING, pixel({ manage: false }))).toBe('rights_lost');
    expect(pageVerdict(PAIRING, pixel({ pairing: 'b'.repeat(64) }))).toBe('pairing_changed');
    expect(pageVerdict(PAIRING, null)).toBe('gone');
  });

  it('ends no later than the daemon’s own window', () => {
    const page = pixel({}, { session: 'connected', remaining_s: 120 });
    expect(sessionDeadline(1_000_000, page, 10_000)).toBe(130_000);
    expect(sessionDeadline(50_000, page, 10_000)).toBe(50_000);
    expect(sessionDeadline(1_000_000, pixel(), 10_000)).toBe(1_000_000);
    expect(sessionDeadline(1_000_000, pixel({}, { session: 'connected', remaining_s: 0 }), 10_000)).toBe(
      10_000,
    );
  });
});

describe('a settings copy', () => {
  const state: LinkGatewayCopyState = {
    copy: {
      version: 1,
      budget_mb: 2048,
      battery: { care: true, limit_percent: 80 },
      switches: { silent: true, reduce_wakes: true, mute_media: false },
    },
    canRestore: true,
    canSetCare: true,
  };

  it('accepts only the reviewed transition and requires direct readback of that value', () => {
    const wanted = { version: 1, budget_mb: 5120 };
    const [row] = restoreRows(linkGatewayRestorePlan(wanted, state)?.changes ?? [], state);
    if (!row) throw new Error('Missing budget change');
    const budget = (budget_mb: number) => ({ ...state, copy: { version: 1 as const, budget_mb } });
    expect(restoreProgress(row, state)).toBe('before');
    expect(restoreProgress(row, budget(5120))).toBe('after');
    expect(restoreProgress(row, budget(512))).toBe('changed');
    expect(restoreProgress(row, { ...state, copy: { version: 1 } })).toBe('changed');
    expect(restoreProgress(row, { ...budget(5120), canRestore: false })).toBe('busy');
    expect(restoreProgress(row, undefined)).toBe('busy');
  });

  it('saves only the copy', () => {
    const file = JSON.parse(settingsFile(state));
    expect(file).toEqual(state.copy);
    expect(file).not.toHaveProperty('canRestore');
  });

  it('proposes each change, with the monthly limit left for the owner to tick', () => {
    const wanted = {
      version: 1,
      budget_mb: 5120,
      battery: { care: true, limit_percent: 70 },
      switches: { silent: false },
    };
    const plan = linkGatewayRestorePlan(wanted, state);
    expect(plan).not.toBeNull();
    const rows = restoreRows(plan?.changes ?? [], state);
    expect(rows.map((r) => r.field).sort()).toEqual(['battery', 'budget_mb', 'silent']);
    const silent = rows.find((r) => r.field === 'silent');
    expect(silent?.before).toEqual({ kind: 'switch', on: true });
    expect(silent?.after).toEqual({ kind: 'switch', on: false });
    const picked = defaultPicked(rows);
    expect(rows.filter((r) => picked.has(r.id)).map((r) => r.field)).not.toContain('budget_mb');
    expect(picked.size).toBe(2);
  });
});

describe('an engine’s words', () => {
  it('says only allowlisted codes, never what the error carries', () => {
    expect(errorKey(err('PixelTransportError', 'approval_timeout'))).toBe('px.err.approvalTimeout');
    expect(errorKey(err('PixelMaintenanceError', 'keyguard_locked'))).toBe('px.block.locked');
    expect(errorKey(err('PixelApkError', 'apk_signer_mismatch'))).toBe('px.apk.err.signer');
    expect(errorKey(err('PixelApkError', 'something_new'))).toBe('px.err.generic');
    expect(errorKey(new Error('anything at all'))).toBe('px.err.generic');
    expect(errorKey(err('PixelTransportError', 'Not A Code!'))).toBe('px.err.generic');
    expect(engineError(err('SomethingElse', 'aborted'))).toBeNull();
  });

  it('keeps quiet about the owner’s own Stop', () => {
    expect(wasCancelled(err('PixelMaintenanceError', 'aborted'))).toBe(true);
    expect(wasCancelled(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe(true);
    expect(wasCancelled(err('PixelMaintenanceError', 'timeout'))).toBe(false);
  });

  it('has English for every key the engines can name', () => {
    const codes = ['insecure_context', 'unauthorized', 'session_expired', 'scrcpy_exited'];
    for (const code of codes) expect(EN_PIXEL).toHaveProperty([errorKey(err('PixelTransportError', code))]);
  });

  it('leaves an unknown size unknown', () => {
    expect(sizeOf(null, undefined)).toBeNull();
    expect(sizeOf(-1, undefined)).toBeNull();
    expect(sizeOf(2_000_000, undefined)).toContain('MB');
  });
});

describe('the signed presses', () => {
  it('counts a session request only when it was recorded with a change', async () => {
    const send = vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: { message: 'Go', changeId: 'chg_1' }, httpStatus: 202 });
    await expect(askForBrowser(send, 'f'.repeat(64), PAIRING)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledWith({
      action: 'adb_browser',
      target: 'f'.repeat(64),
      pixelPairing: PAIRING,
    });

    send.mockResolvedValueOnce({ status: 'ok', data: { message: 'Go' }, httpStatus: 202 });
    await expect(askForBrowser(send, 'f'.repeat(64), PAIRING)).rejects.toMatchObject({
      name: 'PixelOwnerActionError',
    });
    send.mockResolvedValueOnce({ status: 'blocked', message: 'Not now', eventId: 'evt_1', keyNeeded: {} });
    await expect(askForBrowser(send, 'f'.repeat(64), PAIRING)).rejects.toMatchObject({ said: 'Not now' });
    send.mockRejectedValueOnce(new Error('offline'));
    await expect(askForBrowser(send, 'f'.repeat(64), PAIRING)).rejects.toMatchObject({
      name: 'PixelOwnerActionError',
    });
  });

  it('restores a setting with the pairing it was reviewed under', async () => {
    const send = vi
      .fn()
      .mockResolvedValue({ status: 'ok', data: { message: 'Done', changeId: 'chg_2' }, httpStatus: 202 });
    const change = { action: 'switches', target: 'silent', value: false } as const;
    expect(await pressSetting(send, change, PAIRING)).toEqual({ ok: true });
    expect(send).toHaveBeenCalledWith({ ...change, pixelPairing: PAIRING });
    send.mockResolvedValueOnce({ status: 'ok', data: { message: 'No change' } });
    expect(await pressSetting(send, change, PAIRING)).toEqual({ ok: false, said: null });
    send.mockResolvedValueOnce({
      status: 'blocked',
      message: 'The line is busy',
      eventId: 'evt_2',
      keyNeeded: {},
    });
    expect(await pressSetting(send, change, PAIRING)).toEqual({ ok: false, said: 'The line is busy' });
  });
});
