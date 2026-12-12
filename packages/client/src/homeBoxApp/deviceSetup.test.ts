import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  deviceVoiceOn,
  formatCountdown,
  formatMatterManualCode,
  homeDeviceSetupSpoken,
  homeVoiceSpoken,
  matterCodeCheck,
  matterCodeFromScan,
  matterProblemOf,
  matterProgress,
  voicePairingOpen,
  voicePairingText,
  voiceSummary,
  zigbeeSecondsLeft,
} from './deviceSetup';

const QR = 'MT:Y.K9042C00KA0648G00';

describe('when the apps show device setup and voice assistants', () => {
  it('only from Home API 2.8', () => {
    expect(homeDeviceSetupSpoken({ major: 2, minor: 7 })).toBe(false);
    expect(homeDeviceSetupSpoken({ major: 2, minor: 8 })).toBe(true);
    expect(homeVoiceSpoken({ major: 2, minor: 9 })).toBe(true);
    expect(homeVoiceSpoken({ major: 1, minor: 9 })).toBe(false);
    expect(homeVoiceSpoken(null)).toBe(false);
  });
});

describe('a Matter code as typed or scanned', () => {
  it('takes 11 or 21 digits with spaces and hyphens, and a QR code’s text', () => {
    expect(matterCodeCheck(' 3497-011-2332 ')).toEqual({ ok: true, code: '34970112332' });
    expect(matterCodeCheck('3497 0112 3320 0000 0000 1')).toEqual({
      ok: true,
      code: '349701123320000000001',
    });
    expect(matterCodeCheck(QR)).toEqual({ ok: true, code: QR });
    expect(matterCodeCheck('mt:Y.K9042C00KA0648G00')).toEqual({ ok: true, code: QR });
  });

  it('says why it refuses one', () => {
    expect(matterCodeCheck('   ')).toEqual({ ok: false, why: 'empty' });
    expect(matterCodeCheck('3497-011-233')).toEqual({ ok: false, why: 'invalid' });
    expect(matterCodeCheck('MT:abc')).toEqual({ ok: false, why: 'invalid' });
  });

  it('reads only a Matter QR code off the camera', () => {
    expect(matterCodeFromScan(` ${QR}\n`)).toBe(QR);
    expect(matterCodeFromScan('https://example.com/34970112332')).toBeNull();
    expect(matterCodeFromScan('34970112332')).toBeNull();
    expect(matterCodeFromScan('MT:lowercase')).toBeNull();
  });

  it('writes a manual code as it is printed', () => {
    expect(formatMatterManualCode('34970112332')).toBe('3497-011-2332');
    expect(formatMatterManualCode('3497-011-2332')).toBe('3497-011-2332');
  });
});

describe('adding a Matter device, step by step', () => {
  const states = (v: ReturnType<typeof matterProgress>) => v.steps.map((s) => s.state);

  it('marks the steps before the current one done', () => {
    const v = matterProgress({ step: 'connecting' });
    expect(states(v)).toEqual(['done', 'done', 'now', 'next', 'next']);
    expect(v.done || v.failed).toBe(false);
  });

  it('marks every step done when it is added', () => {
    expect(states(matterProgress({ step: 'done' }))).toEqual(['done', 'done', 'done', 'done', 'done']);
  });

  it('fails the step it stood at, with the problem in plain words', () => {
    const v = matterProgress({ step: 'failed', last: 'discovering', problem: 'not_found' });
    expect(states(v)).toEqual(['done', 'failed', 'next', 'next', 'next']);
    expect(v.failed).toBe(true);
    expect(v.problem).toBeTruthy();
    const ble = matterProgress({ step: null, problem: 'ble_only' }, 'en');
    expect(states(ble)[0]).toBe('failed');
    expect(ble.problem).toMatch(/Bluetooth/);
    expect(matterProgress({ step: null, problem: 'ble_only' }, 'nl').problem).toMatch(/Bluetooth/);
  });

  it('leaves any error that isn’t a Matter one to be said in its own words', () => {
    const at = { step: 'failed', last: 'connecting', problem: null } as const;
    const busy = matterProgress({ ...at, error: new HomeBoxV2Error({ code: 'busy' } as never) }, 'en');
    expect(busy.failed).toBe(true);
    expect(busy.problem).toBeNull();
    const matter = new HomeBoxV2Error({ code: 'matter', problem: 'not_found' });
    expect(matterProgress({ ...at, problem: 'not_found', error: matter }, 'en').problem).toBeTruthy();
    expect(matterProgress(at, 'en').problem).toBeTruthy();
  });

  it('finds the problem in the Home box’s refusal', () => {
    expect(matterProblemOf(new HomeBoxV2Error({ code: 'matter', problem: 'busy' }))).toBe('busy');
    expect(matterProblemOf(new HomeBoxV2Error({ code: 'busy' } as never))).toBeNull();
    expect(matterProblemOf(new Error('x'))).toBeNull();
  });
});

describe('Zigbee’s countdown', () => {
  const now = Date.parse('2026-12-12T14:32:00+01:00');
  it('counts whole seconds to the window’s end', () => {
    expect(zigbeeSecondsLeft('2026-12-12T14:36:14+01:00', now)).toBe(254);
    expect(zigbeeSecondsLeft('2026-12-12T14:31:00+01:00', now)).toBe(0);
    expect(zigbeeSecondsLeft(null, now)).toBe(0);
    expect(formatCountdown(254)).toBe('4:14');
    expect(formatCountdown(9)).toBe('0:09');
  });
});

describe('voice assistants', () => {
  it('shares a device as the Home box says, else as its kind is by default', () => {
    expect(deviceVoiceOn({ kind: 'light' })).toBe(true);
    expect(deviceVoiceOn({ kind: 'contact' })).toBe(false);
    expect(deviceVoiceOn({ kind: 'light', voice: false })).toBe(false);
    expect(deviceVoiceOn({ kind: 'sensor', voice: true })).toBe(true);
  });

  it('keeps Home Settings readable on phones without Intl.ListFormat', () => {
    const real = Intl.ListFormat;
    try {
      (Intl as { ListFormat?: unknown }).ListFormat = undefined;
      const state: Parameters<typeof voiceSummary>[0] = {
        controllers: 0,
        exposedDevices: 2,
        exposedKinds: ['light', 'blind'],
      };
      for (const [locale, conjunction] of [
        ['en', ' and '],
        ['nl', ' en '],
      ] as const) {
        expect(voiceSummary(state, locale).shared).toContain(conjunction);
      }
    } finally {
      (Intl as { ListFormat?: unknown }).ListFormat = real;
    }
  });

  it('knows when pairing is open and sums up what is shared', () => {
    const now = Date.parse('2026-12-12T14:32:00+01:00');
    const pairing = { manualCode: '3497-011-2332', qrPayload: QR, until: '2026-12-12T14:47:00+01:00' };
    expect(voicePairingOpen(pairing, now)).toBe(true);
    expect(voicePairingOpen(pairing, now + 16 * 60_000)).toBe(false);
    expect(voicePairingOpen(null, now)).toBe(false);
    expect(voicePairingText(pairing, 'en', 'Europe/Amsterdam')).toContain('14:47');
    const s = voiceSummary(
      { controllers: 2, exposedDevices: 26, exposedKinds: ['light', 'blind', 'power'] },
      'en',
    );
    expect(s.assistants).toContain('2');
    expect(s.devices).toContain('26');
    expect(s.shared).toContain('lights, blinds and plugs');
    expect(
      voiceSummary({ controllers: 0, exposedDevices: 1, exposedKinds: [] }, 'en').assistants,
    ).not.toContain('0');
  });
});
