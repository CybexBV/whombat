import { describe, expect, it } from 'vitest';
import { createMockPixelSession, HEALTHY_SAFETY_STDOUT, makeHealthyContext } from './_testHarness';
import { createPixelMaintenanceClient } from './client';
import {
  ALL_MAINTENANCE_ERROR_CODES,
  isAllowlistedMaintenanceErrorCode,
  isPixelMaintenanceError,
} from './errors';
import { parseHardwareCheckOutput } from './hardware';
import * as maintenanceApi from './index';
import { type PixelNetworkProbeId, summarizeNetworkProbes } from './network';
import { parseDebugRecoveryOutput } from './recovery';
import { LINK_GATEWAY_PACKAGE_DIGEST } from './shell';

const NOW = 1_700_000_000_000;

const SAMPLE_NET_STATE = [
  'net.air=0',
  'dns.mode=opportunistic',
  'net.tr=WIFI',
  'net.caps=1',
  'net.val=1',
  'net.nmet=1',
  'net.nvpn=1',
  'net.inet=1',
  'dns.srv=1',
  'dns.pdok=true',
].join('\n');

const SAMPLE_RECOVERY_STATUS = [
  'gw.pkg=ok',
  'gw.vn=0.21.0',
  'gw.vc=210',
  'gw.sdk=35',
  'gw.inst=true',
  'gw.stop=false',
  'gw.susp=false',
  'gw.en=0',
  'gw.rperm=1',
  'gw.p=READ_PHONE_STATE:true',
  'gw.p=READ_PHONE_NUMBERS:true',
  'gw.p=CALL_PHONE:true',
  'gw.p=SEND_SMS:true',
  'gw.p=RECEIVE_SMS:false',
  'gw.p=POST_NOTIFICATIONS:true',
  'gw.doze=false',
  'gw.bkt=30',
  'gw.op=RUN_ANY_IN_BACKGROUND:allow',
  'gw.hib=false',
  'gw.rec=false',
  'gw.svc=hdr',
  'gw.svc=empty',
  'gw.exit=hdr',
  'gw.exit=4',
  'usb.conn=true',
  'usb.conf=true',
  'usb.adb=true',
  'usb.tmode=none',
  'usb.tact=true',
].join('\n');

const SAMPLE_HW_POWER_USB = [
  'bat.ac=false',
  'bat.usb=true',
  'bat.wl=false',
  'bat.dk=false',
  'bat.maxc=3000000',
  'bat.maxv=9000000',
  'bat.st=4',
  'bat.hl=2',
  'bat.pr=true',
  'bat.lv=80',
  'bat.sc=100',
  'bat.mv=4120',
  'bat.tc=275',
  'bat.cc=3920000',
  'bat.cy=140',
  'bat.cnow=-45000',
  'bat.cap=4950000,5060000',
  'usb.conn=true',
  'usb.conf=true',
  'usb.pconn=true',
  'usb.cont=NOT_DETECTED',
  'usb.dr=device',
  'usb.pr=sink',
  'usb.spd=super-speed',
  'disp.wake=Awake',
  'disp.stay=false',
  'disp.st=ON',
  'disp.hz=120.0',
  'disp.br=128',
].join('\n');

const SAMPLE_HW_SENSORS_THERMAL = [
  'hw.thst=0',
  'hw.th=0:39.2',
  'hw.th=1:35.0',
  'hw.th=2:27.5',
  'hw.th=3:30.1',
  'hw.th=4:28.4',
  'hw.th=5:31.8',
  'hw.modem=true',
  'hw.sim=READY',
  'hw.amode=MODE_NORMAL',
  'hw.micm=false',
  'hw.ahal=true',
  'hw.sens=44',
  'hw.vb=orange',
  'hw.bl=0',
  'hw.ufs_a=0x01',
  'hw.ufs_b=0x02',
  'hw.ufs_eol=0x01',
  'sys.svc=phone:ok',
  'sys.svc=isms:ok',
  'sys.svc=telecom:ok',
  'sys.svc=audio:ok',
  'sys.svc=connectivity:ok',
  'sys.svc=wifi:ok',
  'sys.svc=usb:ok',
].join('\n');

describe('Pixel live safe network tests (Item 8)', () => {
  it('requires owner confirmation, rejects arbitrary probes, blocks on active backup, and diagnoses DNS vs IP reachability', async () => {
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('dumpsys -t 2 window policy')) {
        return { stdout: HEALTHY_SAFETY_STDOUT };
      }
      if (call.command.includes('dumpsys -t 2 connectivity')) {
        return { stdout: SAMPLE_NET_STATE };
      }
      if (call.command.includes('1.1.1.1')) {
        return { stdout: 'p.rc=0\np.dns=ok\np.pkts=2,2\np.rtt=12.4\n' };
      }
      if (
        call.command.includes('connectivitycheck.gstatic.com') ||
        call.command.includes('one.one.one.one')
      ) {
        return { stdout: 'p.rc=2\np.dns=fail\n' };
      }
      return { stdout: '' };
    });

    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    // Confirmation required
    await expect(client.runNetworkTest({ confirmed: false })).rejects.toMatchObject({
      code: 'confirmation_required',
    });

    // Arbitrary host / URL rejected before running any ADB command
    await expect(
      client.runNetworkTest({
        confirmed: true,
        probes: ['https://evil.example.com' as PixelNetworkProbeId],
      }),
    ).rejects.toMatchObject({ code: 'invalid_probe' });

    // Blocked when mobile backup failover is active
    await expect(
      client.runNetworkTest({
        confirmed: true,
        context: { ...makeHealthyContext(NOW), backupActive: true },
      }),
    ).rejects.toMatchObject({ code: 'backup_active' });

    // DNS failed while direct IP 1.1.1.1 succeeded -> summary = dns_issue
    const result = await client.runNetworkTest({ confirmed: true });
    expect(result.summary).toBe('dns_issue');
    const dns = result.probes.filter((probe) => probe.status === 'dns_failed');
    expect(summarizeNetworkProbes(dns)).toBe('inconclusive');
    expect(
      summarizeNetworkProbes(
        result.probes.map((probe) =>
          probe.kind === 'ip_reachability' ? { ...probe, status: 'unreachable', reachable: false } : probe,
        ),
      ),
    ).toBe('no_internet');
    expect(result.network.defaultTransport).toBe('wifi');
    expect(result.network.privateDnsValidated).toBe(true);
    expect(result.probes.find((p) => p.id === 'ip_cloudflare')).toMatchObject({
      status: 'ok',
      reachable: true,
      avgLatencyMs: 12.4,
    });
    expect(result.probes.find((p) => p.id === 'dns_cloudflare')).toMatchObject({
      status: 'dns_failed',
      dnsResolved: false,
      reachable: false,
    });
    client.dispose();
  });

  it('records per-probe timeout without crashing the whole network test', async () => {
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('dumpsys -t 2 window policy')) {
        return { stdout: HEALTHY_SAFETY_STDOUT };
      }
      if (call.command.includes('dumpsys -t 2 connectivity')) {
        return { stdout: SAMPLE_NET_STATE };
      }
      if (call.command.includes('one.one.one.one')) {
        return { hangUntilKilled: true };
      }
      return { stdout: 'p.rc=0\np.dns=ok\np.pkts=2,2\np.rtt=9.1\n' };
    });

    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    const result = await client.runNetworkTest({
      confirmed: true,
      probes: ['dns_cloudflare', 'ip_cloudflare'],
      timeoutMs: 1_200,
    });
    expect(result.probes[0]?.status).toBe('timeout');
    expect(result.probes[1]?.status).toBe('ok');
    expect(result.summary).toBe('partial');
    expect(summarizeNetworkProbes(result.probes.slice(0, 1))).toBe('inconclusive');
    expect(summarizeNetworkProbes(result.probes.slice(1))).toBe('healthy');
    for (const status of ['permission_denied', 'unsupported'] as const) {
      expect(
        summarizeNetworkProbes(result.probes.map((probe, i) => (i === 0 ? { ...probe, status } : probe))),
      ).toBe('partial');
    }
    client.dispose();
  });
});

describe('Pixel debugging and Gateway recovery support (Item 9)', () => {
  it('reads Gateway permissions, battery restrictions, crashes, and supports offline recovery screen launch', async () => {
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('dumpsys -t 2 window policy')) {
        return { stdout: HEALTHY_SAFETY_STDOUT };
      }
      if (call.command.includes('dumpsys -t 2 package "$pkg"')) {
        return { stdout: SAMPLE_RECOVERY_STATUS };
      }
      if (call.command.includes('MANAGE_APP_PERMISSIONS')) {
        return { stdout: 'gw.pkg=ok\nopen.st=ok\nopen.tgt=app_details_fallback\nact.res=settings\n' };
      }
      return { stdout: '' };
    });

    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => ({
        gatewayIdle: false,
        backupActive: false,
        offlineRecovery: true,
        capturedAtMs: NOW - 1_000,
      }),
      now: () => NOW,
    });

    const diag = await client.readDebugRecoveryStatus();
    expect(diag.gateway.identity).toBe('verified');
    expect(diag.usb).toMatchObject({ tetherActive: true, tetheringMode: 'unknown' });
    expect(diag.gateway.versionName).toBe('0.21.0');
    expect(diag.gateway.recoveryServiceRunning).toBe(false);
    expect(diag.permissions.allRequiredGranted).toBe(false);
    expect(diag.permissions.missingRequired).toEqual(['receive_sms']);
    const incomplete = parseDebugRecoveryOutput(
      SAMPLE_RECOVERY_STATUS.replace('gw.p=RECEIVE_SMS:false', ''),
      diag.safety,
    );
    expect(incomplete.permissions.allRequiredGranted).toBeNull();
    expect(diag.batteryRestrictions.mode).toBe('optimized');
    expect(diag.recommendedSteps).toEqual(
      expect.arrayContaining([
        'grant_gateway_permissions',
        'disable_battery_restrictions',
        'start_gateway',
        'investigate_crashes',
      ]),
    );

    // Every Gateway command pins via SHA-256 digest and never grants permissions
    const diagCmd = mock.commands.find((c) => c.command.includes('dumpsys -t 2 package'))?.command ?? '';
    expect(diagCmd).toContain(LINK_GATEWAY_PACKAGE_DIGEST);
    expect(diagCmd).not.toContain('pm grant');

    // Open Gateway permissions screen (with confirmation) succeeds in offlineRecovery and reports honest fallback
    await expect(
      client.openGatewayScreen({ screen: 'app_permissions', confirmed: false }),
    ).rejects.toMatchObject({ code: 'confirmation_required' });

    const opened = await client.openGatewayScreen({
      screen: 'app_permissions',
      confirmed: true,
    });
    expect(opened.openedTarget).toBe('app_details_fallback');
    expect(opened.verified).toBe('confirmed');
    client.dispose();
  });

  it('fails closed on missing Gateway or digest mismatch when opening Gateway settings screen', async () => {
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('dumpsys -t 2 window policy')) {
        return { stdout: HEALTHY_SAFETY_STDOUT };
      }
      return { stdout: 'gw.pkg=mismatch\n' };
    });
    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    await expect(client.openGatewayScreen({ screen: 'app_details', confirmed: true })).rejects.toMatchObject({
      code: 'gateway_identity_mismatch',
    });
    client.dispose();
  });
});

describe('Pixel complementary hardware checks (Item 15)', () => {
  it('parses battery USB-PD electrical telemetry, USB super-speed, display, thermal, and UFS health', async () => {
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('Max charging current')) {
        return { stdout: SAMPLE_HW_POWER_USB };
      }
      return { stdout: SAMPLE_HW_SENSORS_THERMAL };
    });
    const client = createPixelMaintenanceClient(mock.session, { now: () => NOW });

    const hw = await client.readHardwareCheck();
    expect(hw.complete).toBe(true);
    expect(hw.overall).toBe('attention'); // bootloader_unlocked
    expect(hw.findings).toEqual(['bootloader_unlocked']);
    expect(hw.battery).toMatchObject({
      percent: 80,
      charge: 'paused',
      currentNowMa: -45,
      maxChargingCurrentMa: 3_000,
      maxChargingVoltageMv: 9_000,
      capacityPercent: 98,
    });
    expect(hw.usb.linkSpeed).toBe('super_speed');
    expect(hw.display).toMatchObject({ state: 'on', refreshRateHz: 120, brightness: 128 });
    expect(hw.platform).toMatchObject({
      storageWearPercent: 20,
      storagePreEol: 'normal',
      sensorCount: 44,
      sensorsOk: true,
    });
    client.dispose();
  });

  it('reports small positive and negative battery currents in milliamps', () => {
    for (const ua of [-12000, 30000]) {
      const hw = parseHardwareCheckOutput(`bat.cnow=${ua}`, '', { complete: true, nowMs: NOW });
      expect(hw.battery.currentNowMa).toBe(ua / 1000);
    }
  });

  it('never reports healthy when readings are empty and degrades cleanly when second probe group times out', async () => {
    const empty = parseHardwareCheckOutput('', '', { complete: true, nowMs: NOW });
    expect(empty.complete).toBe(false);
    expect(empty.overall).toBe('partial');
    expect(empty.findings).toContain('incomplete_reading');

    const mock = createMockPixelSession((call) => {
      if (call.command.includes('Max charging current')) {
        return { stdout: SAMPLE_HW_POWER_USB };
      }
      return { hangUntilKilled: true };
    });
    const client = createPixelMaintenanceClient(mock.session, { now: () => NOW });
    const partial = await client.readHardwareCheck({ timeoutMs: 600 });
    expect(partial.complete).toBe(false);
    expect(partial.overall).toBe('partial');
    expect(partial.battery.percent).toBe(80);
    expect(partial.findings).toContain('incomplete_reading');
    client.dispose();
  });
});

describe('Single-task concurrency, cancellation, session teardown leaks, and recoverability', () => {
  it('rejects concurrent maintenance tasks, allows cancellation, recovers cleanly, and cleans up on session close', async () => {
    let hangFirst = true;
    const mock = createMockPixelSession((call) => {
      if (call.command.includes('dumpsys -t 2 window policy')) {
        return { stdout: HEALTHY_SAFETY_STDOUT };
      }
      if (hangFirst) {
        return { hangUntilKilled: true };
      }
      return { stdout: 'up.slot=a\nup.rel=17\nup.sdk=37\nup.eng=IDLE\n' };
    });

    const client = createPixelMaintenanceClient(mock.session, {
      getSafetyContext: () => makeHealthyContext(NOW),
      now: () => NOW,
    });

    const taskTransitions: (string | null)[] = [];
    const unsubscribe = client.onTaskChange((t) => taskTransitions.push(t?.kind ?? null));

    // Start first hanging task
    const first = client.readUpdateStatus();
    expect(client.busy).toBe(true);
    expect(client.activeTask?.kind).toBe('update_status');

    // Second concurrent maintenance task fails immediately
    await expect(client.readHardwareCheck()).rejects.toMatchObject({
      code: 'task_already_running',
    });

    // Lightweight safety check still works while another task is active (screen stays usable)
    const safety = await client.readSafetyState();
    expect(safety.interactionAllowed).toBe(true);

    // Cancel active task -> releases busy lock immediately
    client.cancelActiveTask();
    await expect(first).rejects.toMatchObject({ code: 'aborted' });
    expect(client.busy).toBe(false);
    expect(client.activeTask).toBeNull();
    expect(mock.killedCount()).toBeGreaterThanOrEqual(1);

    // Recoverability: subsequent task succeeds cleanly
    hangFirst = false;
    const second = await client.readUpdateStatus();
    expect(second.androidRelease).toBe('17');
    expect(taskTransitions).toEqual(['update_status', null, 'update_status', null]);

    // Session close aborts in-flight task and blocks future calls without leaking cleanup hooks
    hangFirst = true;
    const third = client.readUpdateStatus();
    await mock.triggerSessionClose();
    await expect(third).rejects.toMatchObject({ code: 'aborted' });
    await expect(client.readUpdateStatus()).rejects.toMatchObject({ code: 'session_closed' });

    unsubscribe();
    client.dispose();
    expect(mock.cleanupCount()).toBe(0);
    expect(mock.activeSyncCount()).toBe(0);
  });

  it('exposes only allowlisted error codes and never leaks arbitrary shell helpers on index.ts', () => {
    for (const code of ALL_MAINTENANCE_ERROR_CODES) {
      expect(isAllowlistedMaintenanceErrorCode(code)).toBe(true);
    }
    expect(isAllowlistedMaintenanceErrorCode('raw_android_stderr')).toBe(false);
    expect('runBoundedCommand' in maintenanceApi).toBe(false);
    expect('withScopedSync' in maintenanceApi).toBe(false);
    expect('SAFETY_PROBE_CMD' in maintenanceApi).toBe(false);

    const err = new maintenanceApi.PixelMaintenanceError('keyguard_locked');
    expect(isPixelMaintenanceError(err)).toBe(true);
    expect(err.message).toBe('keyguard_locked');
  });
});
