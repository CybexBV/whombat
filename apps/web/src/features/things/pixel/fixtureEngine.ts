/**
 * A stand-in Pixel for fixture mode (the app without a box: screenshots, the visual checks and tests). Every reading is
 * made up; no phone, network, key store or server action is touched. It never runs on a box's session
 * (`loadPixelEngine`). A scene can be chosen for screenshots with `localStorage['whombat:pixel-fixture']`:
 * `locked` (the lock screen is up), `call` (a call is going on), `slow` (Android waits for the tap until stopped).
 */
// i18n-ignore-file: made-up phone readings and the stand-in home screen's pixels, never a person's words.
import type {
  ApkPlanOptions,
  ApkRunOptions,
  OpenSessionOptions,
  PixelEngine,
  PixelEngineSession,
  PixelKey,
  PixelScreen,
  ScreenHandlers,
} from './engine';
import type {
  PixelAppEntry,
  PixelCallerSafetyContext,
  PixelMaintenanceClient,
  PixelNetworkProbeDescriptor,
  PixelSafetySnapshot,
  PixelUpdateReminderFile,
} from './maintenance';
import type { PixelApkPlan } from './packages';

type Scene = 'normal' | 'locked' | 'call' | 'slow';

function scene(): Scene {
  try {
    const v = globalThis.localStorage?.getItem('whombat:pixel-fixture');
    return v === 'locked' || v === 'call' || v === 'slow' ? v : 'normal';
  } catch {
    return 'normal';
  }
}

const FINGERPRINT = '3F:A2:71:0C:9B:44:E8:15:D6:2A:5E:90:C3:7B:1F:9C';
const KEY: PixelKey = { fingerprint: FINGERPRINT, createdAt: Date.UTC(2026, 8, 20, 9, 12) };
let keyKept = true;

function wait(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t);
        reject(Object.assign(new Error('aborted'), { name: 'PixelMaintenanceError', code: 'aborted' }));
      },
      { once: true },
    );
  });
}

function fail(code: string, name = 'PixelMaintenanceError'): never {
  throw Object.assign(new Error(code), { name, code });
}

const PROBES: readonly PixelNetworkProbeDescriptor[] = [
  { id: 'android_connectivity', kind: 'dns_and_reachability', host: 'connectivitycheck.gstatic.com' },
  { id: 'dns_cloudflare', kind: 'dns_and_reachability', host: 'one.one.one.one' },
  { id: 'dns_google', kind: 'dns_and_reachability', host: 'dns.google' },
  { id: 'ip_cloudflare', kind: 'ip_reachability', host: '1.1.1.1' },
  { id: 'ip_google', kind: 'ip_reachability', host: '8.8.8.8' },
];

function safety(ctx: PixelCallerSafetyContext | undefined, now: number): PixelSafetySnapshot {
  const s = scene();
  const locked = s === 'locked';
  const call = s === 'call';
  const fresh = typeof ctx?.capturedAtMs === 'number' && now - ctx.capturedAtMs <= 15_000;
  const blockReasons: PixelSafetySnapshot['blockReasons'][number][] = [];
  if (locked) blockReasons.push('keyguard_locked');
  if (call) blockReasons.push('line_busy');
  const adbSafeForInput = blockReasons.length === 0;
  if (!fresh) blockReasons.unshift('context_stale');
  if (ctx?.backupActive !== false) blockReasons.push(ctx?.backupActive ? 'backup_active' : 'backup_unknown');
  if (ctx?.gatewayIdle !== true)
    blockReasons.push(ctx?.gatewayIdle === false ? 'gateway_busy' : 'gateway_status_unknown');
  return {
    checkedAtMs: now,
    keyguard: locked ? 'locked' : 'unlocked',
    keyguardLocked: locked,
    userUnlocked: true,
    bootCompleted: true,
    line: call ? 'active_call' : 'idle',
    lineIdle: !call,
    modemCount: 1,
    audioMode: call ? 'in_call' : 'normal',
    deviceVerified: true,
    backupActive: typeof ctx?.backupActive === 'boolean' ? ctx.backupActive : null,
    gatewayIdle: typeof ctx?.gatewayIdle === 'boolean' ? ctx.gatewayIdle : null,
    offlineRecovery: false,
    contextFresh: fresh,
    adbSafeForInput,
    interactionAllowed: blockReasons.length === 0,
    blockReasons,
  };
}

const APPS: PixelAppEntry[] = [
  app('com.example.linkgateway', '0.21.0', 34, 'user', { gateway: true, mem: 182_400, cpu: 1.8, size: 64e6 }),
  app('com.android.chrome', '131.0.6778.200', 677820000, 'system', {
    mem: 241_300,
    cpu: 0.4,
    size: 512e6,
    updated: true,
  }),
  app('com.google.android.gms', '25.38.33', 253833000, 'system', {
    mem: 312_900,
    cpu: 2.6,
    size: 890e6,
    updated: true,
  }),
  app('com.android.systemui', '17', 36, 'system', { mem: 288_100, cpu: 1.1, size: 48e6 }),
  app('com.google.android.apps.messaging', '20260901_00', 291000, 'system', {
    mem: 96_200,
    cpu: 0,
    size: 210e6,
    updated: true,
  }),
  app('com.google.android.dialer', '178.0', 17800, 'system', {
    mem: 88_700,
    cpu: 0,
    size: 160e6,
    updated: true,
  }),
  app('org.example.notes', '4.2.1', 4210, 'user', { mem: 41_800, cpu: 0, size: 38e6, running: false }),
  app('org.example.tasker', '6.3.13', 6313, 'user', { mem: 57_500, cpu: 0.2, size: 41e6 }),
  app('com.android.settings', '17', 36, 'system', { mem: 74_200, cpu: 0, size: 32e6 }),
  app('com.google.android.apps.photos', '7.41.0', 7410, 'system', {
    mem: null,
    cpu: null,
    size: 402e6,
    running: false,
    updated: true,
  }),
];

function app(
  packageName: string,
  versionName: string,
  versionCode: number,
  category: 'user' | 'system',
  o: {
    gateway?: boolean;
    mem: number | null;
    cpu: number | null;
    size: number;
    running?: boolean;
    updated?: boolean;
  },
): PixelAppEntry {
  const running = o.running ?? true;
  return {
    packageName,
    versionName,
    versionCode,
    category,
    updatedSystemApp: o.updated === true,
    enabled: true,
    stopped: !running,
    suspended: false,
    isLinkGateway: o.gateway === true,
    running,
    processCount: running ? 1 : 0,
    memoryPssKb: running ? o.mem : null,
    cpuPercent: running ? o.cpu : null,
    storageBytes: o.size,
    appBytes: Math.round(o.size * 0.7),
    dataBytes: Math.round(o.size * 0.25),
    cacheBytes: Math.round(o.size * 0.05),
  };
}

let files = [
  { name: 'readme.txt', sizeBytes: 1_284, mtimeMs: Date.UTC(2026, 8, 18, 14, 2) },
  { name: 'settings-copy.json', sizeBytes: 212, mtimeMs: Date.UTC(2026, 8, 21, 8, 40) },
  { name: 'screenshot-0921.png', sizeBytes: 1_904_221, mtimeMs: Date.UTC(2026, 8, 21, 17, 15) },
];

function maintenance(options: OpenSessionOptions): PixelMaintenanceClient {
  const ctx = () => options.getSafetyContext();
  const snap = () => safety(ctx(), Date.now());
  const guard = (input = true) => {
    const s = snap();
    if (input && !s.interactionAllowed) fail(s.blockReasons[0] ?? 'context_stale', 'PixelMaintenanceError');
    return s;
  };
  return {
    activeTask: null,
    busy: false,
    onTaskChange: () => () => {},
    cancelActiveTask: () => {},
    dispose: () => {},
    async readSafetyState(o) {
      await wait(120, o?.signal);
      return safety(o?.context ?? ctx(), Date.now());
    },
    async listApps(o) {
      await wait(700, o?.signal);
      const filter = o?.filter ?? 'all';
      const list = APPS.filter((a) => filter === 'all' || a.category === filter);
      const sortBy = o?.sortBy ?? 'memory';
      const key = (a: PixelAppEntry) =>
        sortBy === 'memory'
          ? (a.memoryPssKb ?? -1)
          : sortBy === 'cpu'
            ? (a.cpuPercent ?? -1)
            : (a.storageBytes ?? -1);
      const sorted =
        sortBy === 'name'
          ? [...list].sort((a, b) => a.packageName.localeCompare(b.packageName))
          : [...list].sort((a, b) => key(b) - key(a));
      return {
        collectedAtMs: Date.now(),
        filter,
        sortBy,
        limit: o?.limit ?? 200,
        totalInstalled: 312,
        totalMatched: filter === 'user' ? 24 : filter === 'system' ? 288 : 312,
        truncated: true,
        metricsAvailable: { memory: true, cpu: true, storage: true },
        system: {
          cpuCores: 8,
          cpuUsagePercent: 9,
          load1m: 0.85,
          load5m: 0.92,
          load15m: 1.04,
          memoryTotalMb: 15_872,
          memoryAvailableMb: 7_373,
          memoryUsedPercent: 54,
          swapTotalMb: 8_192,
          swapFreeMb: 6_900,
          storageTotalMb: 243_712,
          storageFreeMb: 180_224,
          storageUsedPercent: 26,
          lowStorage: false,
        },
        apps: sorted,
      };
    },
    async listFiles(o) {
      await wait(500, o?.signal);
      const s = guard();
      return {
        rootPath: '/storage/emulated/0/Download/Whombat',
        exists: true,
        entries: files.map((f) => ({
          ...f,
          path: `/storage/emulated/0/Download/Whombat/${f.name}`,
          exceedsSizeLimit: false,
        })),
        totalEntries: files.length,
        skippedCount: 0,
        truncated: false,
        maxFileBytes: 25 * 1024 * 1024,
        maxFileCount: 100,
        safety: s,
      };
    },
    async downloadFile(o) {
      const f = files.find((x) => x.name === o.name) ?? fail('file_not_found');
      for (let i = 1; i <= 4; i += 1) {
        await wait(250, o.signal);
        o.onProgress?.({
          phase: 'transferring',
          transferredBytes: (f.sizeBytes * i) / 4,
          totalBytes: f.sizeBytes,
        });
      }
      const s = guard();
      return {
        name: f.name,
        path: `/storage/emulated/0/Download/Whombat/${f.name}`,
        sizeBytes: f.sizeBytes,
        mtimeMs: f.mtimeMs,
        bytes: new TextEncoder().encode('Made-up file from the stand-in Pixel.\n'),
        safety: s,
      };
    },
    async uploadFile(o) {
      if (!o.confirmed) fail('confirmation_required');
      guard();
      if (files.some((f) => f.name === o.name)) fail('file_already_exists');
      const size = o.data instanceof Blob ? o.data.size : o.data.byteLength;
      for (let i = 1; i <= 5; i += 1) {
        await wait(300, o.signal);
        o.onProgress?.({
          phase: i < 5 ? 'transferring' : 'verifying',
          transferredBytes: (size * i) / 5,
          totalBytes: size,
        });
      }
      const s = guard();
      files = [...files, { name: o.name, sizeBytes: size, mtimeMs: Date.now() }];
      return {
        name: o.name,
        path: `/storage/emulated/0/Download/Whombat/${o.name}`,
        sizeBytes: size,
        mtimeMs: Date.now(),
        verified: true,
        safety: s,
      };
    },
    async readUpdateStatus(o) {
      await wait(400, o?.signal);
      return updateStatus();
    },
    async preflightAndroidUpdate(o) {
      await wait(900, o?.signal);
      return preflight(snap());
    },
    async openAndroidUpdateScreen(o) {
      if (!o.confirmed) fail('confirmation_required');
      if (!o.acknowledgedRootRisk) fail('root_risk_not_acknowledged');
      await wait(600, o.signal);
      return { opened: true, verified: 'confirmed', preflight: preflight(guard()) };
    },
    async runNetworkTest(o) {
      if (!o.confirmed) fail('confirmation_required');
      guard();
      await wait(1400, o.signal);
      const ids = o.probes ?? ['android_connectivity', 'dns_cloudflare', 'ip_cloudflare'];
      return {
        testedAtMs: Date.now(),
        network: {
          airplaneMode: false,
          defaultTransport: 'wifi',
          validated: true,
          captivePortal: false,
          metered: false,
          vpnActive: false,
          internetCapability: true,
          privateDnsMode: 'opportunistic',
          dnsServersConfigured: true,
          privateDnsValidated: true,
        },
        probes: ids.map((id, i) => {
          const p = PROBES.find((x) => x.id === id) ?? fail('invalid_probe');
          return {
            id: p.id,
            kind: p.kind,
            status: 'ok' as const,
            dnsResolved: p.kind === 'dns_and_reachability' ? true : null,
            reachable: true,
            packetsSent: 3,
            packetsReceived: 3,
            avgLatencyMs: 11 + i * 4,
          };
        }),
        summary: 'healthy',
        safety: snap(),
      };
    },
    async readDebugRecoveryStatus(o) {
      await wait(800, o?.signal);
      return {
        checkedAtMs: Date.now(),
        gateway: {
          identity: 'verified',
          installed: true,
          versionName: '0.21.0',
          versionCode: 34,
          targetSdk: 36,
          enabledState: 'default',
          stopped: false,
          suspended: false,
          recoveryServiceRunning: true,
          activeServiceCount: 3,
          foregroundServiceCount: 1,
          restartingServiceCount: 0,
          recentCrashCount: 0,
          lastExitReason: null,
        },
        permissions: {
          allRequiredGranted: false,
          missingRequired: ['receive_sms'],
          details: [
            { name: 'read_phone_state', required: true, state: 'granted' },
            { name: 'read_phone_numbers', required: true, state: 'granted' },
            { name: 'call_phone', required: true, state: 'granted' },
            { name: 'send_sms', required: true, state: 'granted' },
            { name: 'receive_sms', required: true, state: 'denied' },
            { name: 'post_notifications', required: true, state: 'granted' },
            { name: 'record_audio', required: false, state: 'not_requested' },
          ],
        },
        batteryRestrictions: {
          mode: 'unrestricted',
          dozeExempt: true,
          backgroundRun: 'allow',
          standbyBucket: 'active',
          hibernated: false,
          autoRevokeUnused: false,
          powerSaveMode: false,
          dataSaverEnabled: false,
        },
        usb: {
          connected: true,
          configured: true,
          adbEnabled: true,
          tetheringMode: 'ncm',
          tetherActive: true,
        },
        recommendedSteps: ['grant_gateway_permissions'],
        safety: snap(),
      };
    },
    async openGatewayScreen(o) {
      if (!o.confirmed) fail('confirmation_required');
      guard();
      await wait(500, o.signal);
      return { screen: o.screen, openedTarget: o.screen, verified: 'confirmed', safety: snap() };
    },
    async readHardwareCheck(o) {
      await wait(1100, o?.signal);
      return {
        checkedAtMs: Date.now(),
        complete: true,
        overall: 'healthy',
        findings: [],
        thermal: {
          status: 'none',
          skinDeciC: 291,
          cpuDeciC: 364,
          gpuDeciC: 338,
          batteryDeciC: 285,
          usbPortDeciC: 272,
          modemDeciC: 301,
        },
        battery: {
          percent: 79,
          charge: 'paused',
          plugged: 'usb',
          health: 'good',
          present: true,
          tempDeciC: 285,
          voltageMv: 4_012,
          currentNowMa: -3,
          maxChargingCurrentMa: 3_000,
          maxChargingVoltageMv: 9_000,
          cycles: 212,
          chargeCounterMah: 3_930,
          capacityPercent: 96,
        },
        usb: {
          connected: true,
          configured: true,
          portConnected: true,
          contaminant: false,
          dataRole: 'device',
          powerRole: 'sink',
          linkSpeed: 'super_speed',
        },
        display: { state: 'off', wakefulness: 'asleep', stayOn: false, brightness: 102, refreshRateHz: 60 },
        radioAndAudio: {
          modemPresent: true,
          simSlotsPresent: 1,
          simSlotsReady: 1,
          audioMode: 'normal',
          micMuted: false,
          audioHalOk: true,
        },
        platform: {
          sensorCount: 21,
          sensorsOk: true,
          storageWearPercent: 4,
          storagePreEol: 'normal',
          verifiedBoot: 'orange',
          bootloaderLocked: false,
          failedSystemServices: [],
        },
      };
    },
  };
}

function updateStatus() {
  return {
    checkedAtMs: Date.now(),
    status: 'available' as const,
    progressPercent: null,
    rebootRequired: false,
    securityUpdate: true,
    autoUpdateDisabled: true,
    activeSlot: 'a' as const,
    androidRelease: '17',
    sdkLevel: 37,
    securityPatch: '2026-09-05',
    buildId: 'CP1A.260905.005',
  };
}

function preflight(s: PixelSafetySnapshot) {
  return {
    checkedAtMs: Date.now(),
    requiresOwnerPresence: true as const,
    update: updateStatus(),
    safety: s,
    checks: {
      rootRisk: {
        status: 'elevated' as const,
        bootloaderLocked: false,
        verifiedBoot: 'orange' as const,
        gatewayUsesRoot: true,
        risks: ['may_lose_root' as const, 'requires_manual_post_update_unlock' as const],
      },
      powerAndUsb: {
        status: 'warn' as const,
        plugged: 'usb' as const,
        charge: 'paused' as const,
        usbConnected: true,
        usbConfigured: true,
        usbContaminant: false,
        tetherActive: true,
      },
      battery: {
        status: 'pass' as const,
        percent: 79,
        minRequiredPercent: 50,
        health: 'good' as const,
        tempDeciC: 285,
        thermalStatus: 'none' as const,
      },
      storage: {
        status: 'pass' as const,
        totalMb: 243_712,
        freeMb: 180_224,
        minRequiredFreeMb: 8_192,
        lowStorage: false,
      },
      lineAndBackup: { status: s.lineIdle ? ('pass' as const) : ('block' as const), blockers: [] },
    },
    blockers: [],
    warnings: ['rooted_update_risk' as const, 'charging_paused' as const],
    canOpenUpdateScreen: true,
  };
}

/** A made-up home screen: a clock and a few tiles, nothing anyone wrote. */
function paint(canvas: HTMLCanvasElement, locked: boolean): void {
  canvas.width = 576;
  canvas.height = 1280;
  const g = canvas.getContext('2d');
  if (!g) return;
  const sky = g.createLinearGradient(0, 0, 0, 1280);
  sky.addColorStop(0, locked ? 'rgb(28 33 46)' : 'rgb(35 66 92)');
  sky.addColorStop(1, locked ? 'rgb(12 14 20)' : 'rgb(21 32 48)');
  g.fillStyle = sky;
  g.fillRect(0, 0, 576, 1280);
  g.fillStyle = 'rgb(240 244 248)';
  g.textAlign = 'center';
  g.font = '300 132px system-ui, sans-serif';
  g.fillText('09:22', 288, locked ? 360 : 250);
  g.font = '400 30px system-ui, sans-serif';
  g.fillText('Wed 23 Sep', 288, locked ? 412 : 300);
  if (locked) {
    g.font = '400 26px system-ui, sans-serif';
    g.fillText('Swipe up to unlock', 288, 1180);
    return;
  }
  const tiles = ['Link', 'Settings', 'Files', 'Phone', 'Messages', 'Chrome', 'Camera', 'Clock'];
  tiles.forEach((label, i) => {
    const x = 72 + (i % 4) * 144;
    const y = 900 + Math.floor(i / 4) * 160;
    g.fillStyle = `hsl(${(i * 47 + 190) % 360} 45% 62%)`;
    g.beginPath();
    g.arc(x, y, 44, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = 'rgb(232 238 244)';
    g.font = '400 22px system-ui, sans-serif';
    g.fillText(label, x, y + 80);
  });
}

function screen(canvas: HTMLCanvasElement, handlers: ScreenHandlers): PixelScreen {
  const locked = scene() === 'locked';
  paint(canvas, locked);
  handlers.onSize({ width: 576, height: 1280 });
  const noop = () => {};
  return {
    size: { width: 576, height: 1280 },
    attachPointer: () => noop,
    keyDown: () => true,
    keyUp: () => true,
    releaseAll: noop,
    back: noop,
    home: noop,
    recents: noop,
    notifications: noop,
    quickSettings: noop,
    collapse: noop,
    sendText: (text) => text.length > 0,
    async close() {
      canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      canvas.width = 0;
      canvas.height = 0;
    },
  };
}

function plan(o: ApkPlanOptions): PixelApkPlan {
  const gateway = o.target.kind === 'gateway';
  const now = Date.now();
  return {
    id: 'fixture-plan',
    mode: gateway ? 'gateway_repair' : 'app_update',
    packageName: gateway
      ? null
      : o.target.kind === 'app'
        ? (o.target.packageName ?? 'org.example.notes')
        : null,
    createdAt: now,
    expiresAt: now + 5 * 60_000,
    deviceSdk: 37,
    apk: {
      sha256: 'b7c41e09d2a85f63a1e04c7d9f22b8615e3a90c4d7f1286be5a03c9d41f7e2a8',
      sizeBytes: o.file.size || 18_400_000,
      versionCode: gateway ? 34 : 4300,
      versionName: gateway ? '0.21.0' : '4.3.0',
      minSdk: 33,
      targetSdk: 36,
      signerSha256: '5d0e2f8a41c97b36e8d1a4f07c2b95e3d6a81f4c09b72e5d3a6f18c4b90e27d1',
    },
    installed: {
      versionCode: gateway ? 34 : 4210,
      versionName: gateway ? '0.21.0' : '4.2.1',
      signerSha256: '5d0e2f8a41c97b36e8d1a4f07c2b95e3d6a81f4c09b72e5d3a6f18c4b90e27d1',
    },
    change: gateway ? 'reinstall_same_version' : 'newer_version',
    keepsAppData: true,
    grantsPermissions: false,
    restartsApp: true,
  };
}

function session(options: OpenSessionOptions): PixelEngineSession {
  const startedAt = Date.now();
  let resolveEnd: (v: { reason: 'client_closed'; code: null }) => void = () => {};
  const ended = new Promise<{ reason: 'client_closed'; code: null }>((r) => {
    resolveEnd = r;
  });
  let apkBusy = false;
  let expiresAt = startedAt + 600_000;
  return {
    startedAt,
    get expiresAt() {
      return expiresAt;
    },
    limitDeadline(until) {
      expiresAt = Math.min(expiresAt, until);
    },
    key: KEY,
    maintenance: maintenance(options),
    ended,
    async close() {
      resolveEnd({ reason: 'client_closed', code: null });
    },
    async startScreen(canvas, handlers, signal) {
      await wait(500, signal);
      return screen(canvas, handlers);
    },
    async planApk(o: ApkPlanOptions) {
      apkBusy = true;
      try {
        for (const phase of ['reading_file', 'checking_file', 'checking_phone'] as const) {
          o.onProgress({ phase });
          await wait(350, o.signal);
        }
        if ((await o.safety(o.signal)) === null) fail('safety_unavailable', 'PixelApkError');
        return plan(o);
      } finally {
        apkBusy = false;
      }
    },
    async runApk(o: ApkRunOptions) {
      apkBusy = true;
      try {
        const total = o.plan.apk.sizeBytes;
        for (let i = 1; i <= 5; i += 1) {
          o.onProgress({ phase: 'sending', sentBytes: (total * i) / 5, totalBytes: total });
          await wait(250, o.signal);
        }
        o.onProgress({ phase: 'installing' });
        await wait(600, o.signal);
        o.onProgress({ phase: 'verifying' });
        await wait(400, o.signal);
        return {
          outcome: 'installed',
          failure: null,
          after: {
            versionCode: o.plan.apk.versionCode,
            matchesApk: true,
            unchanged: false,
            gatewayRunning: o.plan.mode === 'gateway_repair' ? true : null,
            lineIdle: true,
            replaced: true,
          },
        };
      } finally {
        apkBusy = false;
      }
    },
    discardApk: () => {},
    apkBusy: () => apkBusy,
  };
}

export function fixtureEngine(): PixelEngine {
  return {
    screenSupported: async () => true,
    keyInfo: async () => (keyKept ? KEY : null),
    async forgetKey() {
      keyKept = false;
    },
    async open(options) {
      options.onStep('key', null);
      await wait(300, options.signal);
      options.onStep('connecting', KEY);
      await wait(400, options.signal);
      options.onStep('approval', KEY);
      // Android waits for the owner's tap on the phone; the stand-in taps by itself unless the scene waits.
      if (scene() === 'slow') await wait(600_000, options.signal);
      else await wait(keyKept ? 2500 : 5000, options.signal);
      keyKept = true;
      return session(options);
    },
    buildReminder(input): PixelUpdateReminderFile {
      const start = new Date(input.startAt);
      const end = new Date(start.getTime() + (input.durationMinutes ?? 45) * 60_000);
      const content = `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Whombat//Pixel//EN\r\nBEGIN:VEVENT\r\nUID:fixture@example.com\r\nDTSTART:${start.toISOString().replace(/[-:]/g, '').slice(0, 15)}Z\r\nSUMMARY:${input.summary ?? ''}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n`;
      return {
        fileName: 'pixel-update.ics',
        mimeType: 'text/calendar; charset=utf-8',
        content,
        sizeBytes: content.length,
        startAtIso: start.toISOString(),
        endAtIso: end.toISOString(),
        requiresOwnerPresence: true,
      };
    },
    validateFileName(name) {
      const trimmed = name.trim();
      if (!trimmed) return { ok: false, reason: 'empty' };
      if (trimmed.length > 120) return { ok: false, reason: 'too_long' };
      if (trimmed.startsWith('.')) return { ok: false, reason: 'hidden_or_dotfile' };
      if (!/^[A-Za-z0-9 ._()-]+$/.test(trimmed)) return { ok: false, reason: 'invalid_characters' };
      return { ok: true, name: trimmed };
    },
    probes: PROBES,
    defaultProbes: ['android_connectivity', 'dns_cloudflare', 'ip_cloudflare'],
    limits: { fileBytes: 25 * 1024 * 1024, fileCount: 100, apkBytes: 200 * 1024 * 1024, nameLength: 120 },
  };
}
