import { describe, expect, it } from 'vitest';
import { createMockPixelSession, HEALTHY_SAFETY_STDOUT, makeHealthyContext } from './_testHarness';
import { createPixelMaintenanceClient } from './client';
import { buildUpdateReminderIcs, parseAndroidUpdateStatusOutput, validateUpdateReminderIcs } from './updates';

const NOW = 1_700_000_000_000;

const SAMPLE_UPDATE_STATUS = [
  'up.slot=a',
  'up.rel=17',
  'up.sdk=37',
  'up.pat=2026-12-05',
  'up.bid=BP2A.261205.001',
  'up.noauto=1',
  'up.eng=IDLE',
  'up.sys=2',
  'up.sec=true',
].join('\n');

const SAMPLE_PREFLIGHT_ENV_ROOTED_BATTERY_CARE = [
  'hw.vb=orange',
  'hw.bl=0',
  'st.df=250000000,150000000,40',
  'st.low=false',
  'bat.ac=false',
  'bat.usb=true',
  'bat.wl=false',
  'bat.dk=false',
  'bat.st=4', // paused (Link Gateway Battery Care at 80%)
  'bat.hl=2',
  'bat.lv=80',
  'bat.sc=100',
  'bat.tc=275',
  'hw.thst=0',
  'usb.conn=true',
  'usb.conf=true',
  'usb.cont=NOT_DETECTED',
  'usb.tact=true',
].join('\n');

function makeUpdateMock(
  overrides: { updateStdout?: string; envStdout?: string; safetyStdout?: string; launchStdout?: string } = {},
) {
  return createMockPixelSession((call) => {
    if (call.command.includes('dumpsys -t 2 update_engine')) {
      return { stdout: overrides.updateStdout ?? SAMPLE_UPDATE_STATUS };
    }
    if (call.command.includes('ro.boot.verifiedbootstate')) {
      return { stdout: overrides.envStdout ?? SAMPLE_PREFLIGHT_ENV_ROOTED_BATTERY_CARE };
    }
    if (call.command.includes('dumpsys -t 2 window policy')) {
      return { stdout: overrides.safetyStdout ?? HEALTHY_SAFETY_STDOUT };
    }
    if (call.command.includes('SYSTEM_UPDATE_SETTINGS')) {
      return {
        stdout: overrides.launchStdout ?? 'am.st=ok\nam.done=1\nact.res=update_settings\n',
      };
    }
    return { stdout: '' };
  });
}

describe('Pixel supervised Android updates, preflight, and .ics calendar reminder (Item 7)', () => {
  it('parses update_engine progress, reboot requirements, and system_update fallback', () => {
    const downloading = parseAndroidUpdateStatusOutput(
      'up.slot=b\nup.rel=17\nup.sdk=37\nup.pat=2026-12-05\nup.eng=DOWNLOADING\nup.prog=0.634\n',
      NOW,
    );
    expect(downloading).toMatchObject({
      status: 'downloading',
      progressPercent: 63,
      rebootRequired: false,
      activeSlot: 'b',
      androidRelease: '17',
      sdkLevel: 37,
    });

    const needsReboot = parseAndroidUpdateStatusOutput('up.eng=UPDATED_NEED_REBOOT\nup.prog=1.0\n', NOW);
    expect(needsReboot.status).toBe('needs_reboot');
    expect(needsReboot.rebootRequired).toBe(true);
    expect(needsReboot.progressPercent).toBe(100);

    const sysFallback = parseAndroidUpdateStatusOutput('up.eng=IDLE\nup.sys=2\nup.sec=true\n', NOW);
    expect(sysFallback.status).toBe('available');
    expect(sysFallback.securityUpdate).toBe(true);
  });

  it('passes preflight on a rooted Pixel with Battery Care paused while surfacing rooted-update risk', async () => {
    const mock = makeUpdateMock();
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      getGatewayRootAccess: () => true,
      now: () => NOW,
    });

    const pf = await client.preflightAndroidUpdate();
    expect(pf.requiresOwnerPresence).toBe(true);
    expect(pf.canOpenUpdateScreen).toBe(true);
    expect(pf.blockers).toEqual([]);
    expect(pf.checks.rootRisk.status).toBe('elevated');
    expect(pf.checks.rootRisk.risks).toContain('may_lose_root');
    expect(pf.checks.powerAndUsb.status).toBe('warn');
    expect(pf.warnings).toContain('rooted_update_risk');
    expect(pf.warnings).toContain('charging_paused');
    // Never invokes su, reboot, settings put, or update_engine_client
    for (const c of mock.commands) {
      expect(c.command).not.toMatch(/\bsu\b|reboot|settings put|update_engine_client/);
    }
    client.dispose();
  });

  it('blocks update preflight and screen launch on low battery, low storage, contaminant, active call, or active backup', async () => {
    const lowBatEnv = SAMPLE_PREFLIGHT_ENV_ROOTED_BATTERY_CARE.replace('bat.lv=80', 'bat.lv=35')
      .replace('st.df=250000000,150000000,40', 'st.df=250000000,2000000,99')
      .replace('usb.cont=NOT_DETECTED', 'usb.cont=DETECTED');

    const mock = makeUpdateMock({ envStdout: lowBatEnv });
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      getGatewayRootAccess: () => true,
      now: () => NOW,
    });

    const pf = await client.preflightAndroidUpdate();
    expect(pf.canOpenUpdateScreen).toBe(false);
    expect(pf.blockers).toEqual(
      expect.arrayContaining(['usb_contaminant', 'battery_too_low', 'storage_too_low']),
    );

    await expect(
      client.openAndroidUpdateScreen({ confirmed: true, acknowledgedRootRisk: true }),
    ).rejects.toMatchObject({ code: 'update_preflight_blocked' });
    client.dispose();
  });

  it('requires explicit confirmation and root-risk acknowledgment before opening Android System Update screen', async () => {
    const mock = makeUpdateMock();
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      getGatewayRootAccess: () => true,
      now: () => NOW,
    });

    await expect(client.openAndroidUpdateScreen({ confirmed: false })).rejects.toMatchObject({
      code: 'confirmation_required',
    });

    await expect(
      client.openAndroidUpdateScreen({ confirmed: true, acknowledgedRootRisk: false }),
    ).rejects.toMatchObject({ code: 'root_risk_not_acknowledged' });

    const opened = await client.openAndroidUpdateScreen({
      confirmed: true,
      acknowledgedRootRisk: true,
    });
    expect(opened.opened).toBe(true);
    expect(opened.verified).toBe('confirmed');
    client.dispose();
  });

  it('builds and validates RFC 5545 .ics calendar reminders requiring owner presence without remote invites', () => {
    const now = new Date('2026-12-17T09:00:00Z');
    const startAt = new Date('2026-12-20T14:30:00Z');

    const reminder = buildUpdateReminderIcs({
      startAt,
      durationMinutes: 60,
      alarmMinutesBefore: 30,
      summary: 'Pixel Android-update (eigenaar aanwezig; veilig plannen)',
      description:
        'Controleer batterij, opslag, en ontgrendel de Pixel na het herstarten voor sms-berichten.\nLet op: root-toegang kan worden verwijderd door een Android-update.',
      osFacts: {
        androidRelease: '17',
        securityPatch: '2026-12-05',
        activeSlot: 'a',
        rootedRisk: true,
      },
      now,
    });

    expect(reminder.fileName).toBe('pixel-android-update-2026-12-20.ics');
    expect(reminder.mimeType).toBe('text/calendar; charset=utf-8');
    expect(reminder.requiresOwnerPresence).toBe(true);
    expect(validateUpdateReminderIcs(reminder.content)).toEqual({ valid: true });
    expect(reminder.content).toContain('X-WHOMBAT-OWNER-PRESENT:TRUE');
    expect(reminder.content).toContain('TRIGGER:-PT30M');
    expect(reminder.content).not.toContain('ORGANIZER');
    expect(reminder.content).not.toContain('ATTENDEE');

    // Every physical line must respect RFC 5545 75-octet limit
    const encoder = new TextEncoder();
    for (const line of reminder.content.slice(0, -2).split('\r\n')) {
      expect(encoder.encode(line).byteLength).toBeLessThanOrEqual(75);
    }

    // Rejects past dates, bad durations, header injection, and control chars
    expect(() => buildUpdateReminderIcs({ startAt: new Date('2026-12-17T08:00:00Z'), now })).toThrowError();
    expect(() => buildUpdateReminderIcs({ startAt, durationMinutes: 5, now })).toThrowError();
    expect(() =>
      buildUpdateReminderIcs({ startAt, summary: 'Line1\r\nORGANIZER:mailto:evil@example.com', now }),
    ).toThrowError();
    expect(() => buildUpdateReminderIcs({ startAt, description: 'bad\x00byte', now })).toThrowError();

    // Validator rejects forged remote invite fields
    const forged = reminder.content.replace('END:VEVENT', 'ATTENDEE:mailto:test@example.com\r\nEND:VEVENT');
    expect(validateUpdateReminderIcs(forged).valid).toBe(false);
  });
});
