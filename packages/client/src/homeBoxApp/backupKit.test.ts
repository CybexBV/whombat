import { KIT_PRF_SALT_V2, toBase64url } from '@whombat/core/backup';
import { homeAnswerOutput } from '@whombat/home-api/v2';
import { HOME_BOX, KEYS, RECOVERY_CODE } from '@whombat/home-api/v2/examples';
import { describe, expect, it, vi } from 'vitest';
import { homeMaintenanceSpoken } from '../homeBox/rules';
import { PasskeyCancelled, type PasskeyPlatform } from '../managed/passkeys';
import type { HomeAppApi } from './api';
import {
  HOME_CODE_TTL_MS,
  HOME_KIT_MAX_BYTES,
  homeBackupLabel,
  prepareHomeKit,
  readHomeKit,
  reviewHomeRestore,
} from './backupKit';
import { createFakeHomeApp } from './fake';

const source = { box: HOME_BOX.key, name: 'Linden Lane' };
// Even two homes with the same name must be visibly distinct.
const destination = { box: KEYS.teoBrowser, name: source.name };
const rp = 'app.whombat.com';
const id = 'AQID';
const other = 'AQIE';
const backup = { name: 'home-20261202T000000Z.backup', at: '2026-12-02T00:00:00Z', bytes: 42 };

function session(ids = [id]) {
  const calls = vi.fn(async (call: string, input: unknown) => {
    switch (call) {
      case 'backup.recovery.check':
        return { valid: (input as { recoveryCode: string }).recoveryCode === RECOVERY_CODE };
      case 'personalPasskey.begin':
        return { appliance: source.box, rpId: rp, excludeCredentialIds: ids };
      case 'backup.restore':
        return { restored: true, from: backup.at };
      default:
        throw new Error(call);
    }
  });
  return { calls, app: { call: calls as HomeAppApi['call'] } };
}

function passkey(credentialId = id, secret = 7, length = 32) {
  const outputs: Uint8Array[] = [];
  const prf = vi.fn<NonNullable<PasskeyPlatform['prf']>>(async () => {
    const output = new Uint8Array(length).fill(secret);
    outputs.push(output);
    return { credentialId, output };
  });
  return { platform: { prf }, prf, outputs };
}

async function makeKit() {
  const { app, calls } = session([other, id]);
  const { platform, prf, outputs } = passkey();
  const prepared = await prepareHomeKit(app, source, RECOVERY_CODE, rp);
  const text = await prepared.lock(platform);
  return { text, prf, outputs, calls };
}

describe('the owner’s portable Home recovery kit', () => {
  it('only asks a 2.10 or later Home, and the fixture checks the owner, code and list against the contract', async () => {
    expect(homeMaintenanceSpoken(undefined)).toBe(false);
    expect(homeMaintenanceSpoken({ major: 2, minor: 9 })).toBe(false);
    expect(homeMaintenanceSpoken({ major: 2, minor: 10 })).toBe(true);
    expect(homeMaintenanceSpoken({ major: 3, minor: 10 })).toBe(false);
    const open = createFakeHomeApp().session;
    const listed = homeAnswerOutput('backup.list', await open.call('backup.list', {}));
    expect(listed.backups.length).toBeGreaterThan(0);
    const input = { recoveryCode: RECOVERY_CODE };
    expect(
      homeAnswerOutput('backup.recovery.check', await open.call('backup.recovery.check', input)),
    ).toEqual({ valid: true });
    for (const as of ['member', 'admin'] as const) {
      const guest = createFakeHomeApp({ as }).session;
      await expect(guest.call('backup.list', {})).rejects.toMatchObject({ error: { code: 'not_allowed' } });
      await expect(guest.call('backup.recovery.check', input)).rejects.toMatchObject({
        error: { code: 'not_allowed' },
      });
    }
  });

  it('checks on the source, then opens on a different device before sending the old code to the replacement once', async () => {
    const { text, calls, prf, outputs } = await makeKit();
    expect(calls.mock.calls).toEqual([
      ['personalPasskey.begin', { rpId: rp }],
      ['backup.recovery.check', { recoveryCode: RECOVERY_CODE }],
    ]);
    expect(prf).toHaveBeenCalledWith({ rpId: rp, credentialIds: [other, id], salt: expect.any(Uint8Array) });
    const salt = prf.mock.calls[0]?.[0].salt;
    expect(salt).not.toEqual(KIT_PRF_SALT_V2);
    expect(outputs[0]).toEqual(new Uint8Array(32));
    expect(text).not.toContain(RECOVERY_CODE);
    expect(text).not.toContain(source.name);
    expect(text).not.toContain(toBase64url(new Uint8Array(32).fill(7)));
    expect(text.length).toBeLessThan(HOME_KIT_MAX_BYTES);
    const fresh = passkey();
    const target = session([]);
    const review = await reviewHomeRestore(target.app, destination, backup, {
      kit: readHomeKit(text),
      platform: fresh.platform,
    });
    expect(fresh.prf).toHaveBeenCalledWith({ rpId: rp, credentialIds: [id], salt });
    expect(fresh.outputs[0]).toEqual(new Uint8Array(32));
    expect(target.calls).not.toHaveBeenCalled();
    expect(review).toMatchObject({
      source: homeBackupLabel(source),
      destination: homeBackupLabel(destination),
      moving: true,
    });
    expect(review.source).not.toBe(review.destination);
    expect(JSON.stringify(review)).not.toContain(RECOVERY_CODE);
    await review.confirm();
    expect(() => review.confirm()).toThrow('expired');
    expect(target.calls.mock.calls).toEqual([
      ['backup.restore', { name: backup.name, recoveryCode: RECOVERY_CODE }],
    ]);
    expect((await makeKit()).text).not.toEqual(text);
  });

  it('refuses wrong codes, unlinked or mismatched credentials, cancellation and missing PRF without saving a kit', async () => {
    const { app, calls } = session();
    await expect(prepareHomeKit(app, source, 'AAAA-AAAA-AAAA-AAAA-AAAA-AAAA-AAAA', rp)).rejects.toMatchObject(
      { problem: 'code' },
    );
    expect(calls).toHaveBeenCalledTimes(2);
    await expect(prepareHomeKit(session([]).app, source, RECOVERY_CODE, rp)).rejects.toMatchObject({
      problem: 'passkey',
    });
    await expect(prepareHomeKit(app, destination, RECOVERY_CODE, rp)).rejects.toMatchObject({
      problem: 'passkey',
    });
    expect(calls).not.toHaveBeenCalledWith('backup.recovery.check', { recoveryCode: RECOVERY_CODE });
    const start = await prepareHomeKit(app, source, RECOVERY_CODE, rp);
    await expect(start.lock(null)).rejects.toMatchObject({ problem: 'unsupported' });
    await expect(start.lock({ prf: async () => null })).rejects.toMatchObject({ problem: 'unsupported' });
    await expect(
      start.lock({
        prf: async () => {
          throw new PasskeyCancelled();
        },
      }),
    ).rejects.toBeInstanceOf(PasskeyCancelled);
    for (const bad of [passkey(other), passkey(id, 7, 31)]) {
      await expect(start.lock(bad.platform)).rejects.toThrow();
      expect(bad.outputs[0]?.every((byte) => byte === 0)).toBe(true);
    }
    start.forget();
    await expect(start.lock(passkey().platform)).rejects.toMatchObject({ problem: 'expired' });
  });

  it('rejects malformed or oversized input and authenticates every header field, the ciphertext and PRF', async () => {
    const { text } = await makeKit();
    const kit = readHomeKit(text);
    for (const bad of [
      '{',
      text.padEnd(HOME_KIT_MAX_BYTES + 1),
      '{}',
      ...[
        { kind: 'whombat.home-recovery/2' },
        { box: 'bad' },
        { rpId: 'example.com' },
        { credentialId: '' },
        { credentialId: 'AQID=' },
        { recoveryCode: RECOVERY_CODE },
        { envelope: 'wbkit1.bad.payload' },
      ].map((change) => JSON.stringify({ ...kit, ...change })),
    ])
      expect(() => readHomeKit(bad)).toThrow('invalid');
    const { app, calls } = session();
    for (const change of [
      { box: destination.box },
      { credentialId: other },
      { rpId: 'whombat.app' },
      {
        envelope: kit.envelope.replace(
          /\.[^.]+$/,
          (part) => `.${part[1] === 'A' ? 'B' : 'A'}${part.slice(2)}`,
        ),
      },
    ]) {
      const changed = readHomeKit(JSON.stringify({ ...kit, ...change }));
      const key = passkey(changed.credentialId);
      await expect(
        reviewHomeRestore(app, destination, backup, { kit: changed, platform: key.platform }),
      ).rejects.toMatchObject({ problem: 'invalid' });
      expect(key.outputs[0]).toEqual(new Uint8Array(32));
    }
    for (const bad of [passkey(other), passkey(id, 8)]) {
      await expect(
        reviewHomeRestore(app, source, backup, { kit, platform: bad.platform }),
      ).rejects.toMatchObject({ problem: 'invalid' });
      expect(bad.outputs[0]).toEqual(new Uint8Array(32));
    }
    expect(calls).not.toHaveBeenCalled();
  });

  it('can discard a review and restore manually without a passkey or checking the new Home’s key', async () => {
    const { app, calls } = session([]);
    const { text } = await makeKit();
    const same = await reviewHomeRestore(app, source, backup, {
      kit: readHomeKit(text),
      platform: passkey().platform,
    });
    expect(same.moving).toBe(false);
    same.forget();
    expect(() => same.confirm()).toThrow('expired');
    const manual = await reviewHomeRestore(app, destination, backup, { recoveryCode: RECOVERY_CODE });
    expect(calls).not.toHaveBeenCalled();
    await manual.confirm();
    expect(calls.mock.calls).toEqual([
      ['backup.restore', { name: backup.name, recoveryCode: RECOVERY_CODE }],
    ]);
  });

  it('expires a checked or unlocked code even when a sleeping device delayed the cleanup timer', async () => {
    const { app, calls } = session();
    const { platform } = passkey();
    const prepared = await prepareHomeKit(app, source, RECOVERY_CODE, rp);
    const review = await reviewHomeRestore(app, source, backup, { recoveryCode: RECOVERY_CODE });
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + HOME_CODE_TTL_MS);
    try {
      await expect(prepared.lock(platform)).rejects.toMatchObject({ problem: 'expired' });
      expect(() => review.confirm()).toThrow('expired');
      expect(calls).not.toHaveBeenCalledWith('backup.restore', expect.anything());
    } finally {
      clock.mockRestore();
    }
  });
});
