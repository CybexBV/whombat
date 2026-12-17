import { beforeAll, describe, expect, it } from 'vitest';
import type { PixelAdbSession } from '../transport/adbSession';
import {
  type CheckedPath,
  checkedPackage,
  GATEWAY_LOOKUP,
  GATEWAY_SERVICE,
  INSTALLED_TAIL_BYTES,
  installScript,
  LINE_STATE,
  listPackageScript,
  type PixelApkShell,
  packagePathScript,
  SDK_LEVEL,
  type ShellRunOptions,
  tailScript,
  versionNameScript,
} from './device';
import { PixelApkError, type PixelApkErrorCode } from './errors';
import {
  discardPixelApkPlan,
  hasActivePixelApkTask,
  type PixelApkInternals,
  type PixelApkPlan,
  type PixelApkProgress,
  type PixelApkSafety,
  planPixelApkInstall,
  runPixelApkInstall,
} from './plan';
import { buildApk, type FixtureSigner, makeSigner, sha256Hex, subtle } from './testApk';

const GATEWAY = 'com.example.link.gateway';
const NOTES = 'com.example.notes';
const IDLE = 'phone=0\ncall=0\nend\n';
const text = (s: string) => ({ exitCode: 0, stdout: new TextEncoder().encode(s) });

interface FakeApp {
  version: number;
  path: string;
  apk: Uint8Array;
  thirdParty: boolean;
  splits?: boolean;
}

/** A scripted phone that answers only the module's fixed scripts. Anything else fails the test. */
class FakePhone implements PixelApkShell {
  sdk = 37;
  line = IDLE;
  service = 'services\nactive\ngateway\nprocess\n';
  gateway: string | null = GATEWAY;
  apps = new Map<string, FakeApp>();
  commands: string[] = [];
  installs: Uint8Array[] = [];
  onInstall: (
    pkg: string,
    bytes: Uint8Array,
    options: ShellRunOptions,
  ) => Promise<{ exitCode: number; stdout: Uint8Array }> = async (pkg, bytes) => {
    const app = this.apps.get(pkg) as FakeApp;
    app.apk = bytes.slice();
    app.version = this.nextVersion;
    app.path = `/data/app/~~new${this.installs.length}==/${pkg}-n==/base.apk`;
    return text('Performing Streamed Install\nSuccess\n');
  };
  nextVersion = 0;

  async run(command: string, options: ShellRunOptions) {
    this.commands.push(command);
    if (command === SDK_LEVEL) return text(`${this.sdk}\n`);
    if (command === LINE_STATE) return text(this.line);
    if (command === GATEWAY_LOOKUP) return text(this.gateway ? `package=${this.gateway}\n` : 'missing\n');
    if (command === GATEWAY_SERVICE) return text(this.service);
    for (const [name, app] of this.apps) {
      const pkg = checkedPackage(name);
      const listed = `package:${name} versionCode:${app.version}\n`;
      if (command === listPackageScript(pkg, true)) return text(app.thirdParty ? listed : '');
      if (command === listPackageScript(pkg, false)) return text(listed);
      if (command === packagePathScript(pkg)) {
        return text(
          `package:${app.path}\n${app.splits ? `package:${app.path.replace('base', 'split_a')}\n` : ''}`,
        );
      }
      if (command === versionNameScript(pkg)) return text('1.0.0\n');
      for (const size of [256 * 1024, INSTALLED_TAIL_BYTES]) {
        if (command === tailScript(app.path as CheckedPath, size)) {
          return { exitCode: 0, stdout: app.apk.subarray(Math.max(0, app.apk.length - size)) };
        }
      }
      if (options.stdin && command === installScript(pkg, options.stdin.length)) {
        this.installs.push(options.stdin.slice());
        options.onStdinProgress?.(options.stdin.length);
        return this.onInstall(name, options.stdin, options);
      }
    }
    if (/^exec 2>\/dev\/null; set -o pipefail \|\| exit 1; cmd package (list packages|path) /.test(command)) {
      return text('');
    }
    throw new Error('unexpected command');
  }
}

function fakeSession(targetId = 'peer:thing') {
  const cleanups = new Set<() => void>();
  const session = {
    state: 'ready',
    targetId,
    remainingMs: 9 * 60_000,
    expiresAt: Date.now() + 9 * 60_000,
    adb: {},
    registerCleanup(fn: () => void) {
      cleanups.add(fn);
      return () => cleanups.delete(fn);
    },
    end() {
      session.state = 'closed';
      for (const fn of [...cleanups]) fn();
    },
  };
  return session as unknown as PixelAdbSession & { end(): void; state: string };
}

async function code(promise: Promise<unknown>): Promise<PixelApkErrorCode | 'ok'> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    if (error instanceof PixelApkError) return error.code;
    throw error;
  }
}

let owner: FixtureSigner;
let gatewaySigner: FixtureSigner;
let stranger: FixtureSigner;
let pins: { packageSha256: string; signerSha256: string };
beforeAll(async () => {
  [owner, gatewaySigner, stranger] = await Promise.all([makeSigner(), makeSigner(), makeSigner()]);
  pins = {
    packageSha256: await sha256Hex(new TextEncoder().encode(GATEWAY)),
    signerSha256: gatewaySigner.certSha256,
  };
});

const fresh =
  (overrides: Partial<PixelApkSafety> = {}): (() => Promise<PixelApkSafety | null>) =>
  async () => ({
    checkedAt: Date.now(),
    manage: true,
    idle: true,
    backup: false,
    ...overrides,
  });

async function world() {
  const phone = new FakePhone();
  phone.apps.set(GATEWAY, {
    version: 210,
    path: `/data/app/~~g==/${GATEWAY}-g==/base.apk`,
    apk: await buildApk({ package: GATEWAY, versionCode: 210, signer: gatewaySigner }),
    thirdParty: true,
  });
  phone.apps.set(NOTES, {
    version: 5,
    path: `/data/app/~~n==/${NOTES}-n==/base.apk`,
    apk: await buildApk({ package: NOTES, versionCode: 5, signer: owner }),
    thirdParty: true,
  });
  const session = fakeSession();
  const internals: PixelApkInternals = { shell: phone, subtle, gatewayPins: pins };
  const plan = (
    apk: Uint8Array,
    target = { kind: 'app' } as const as Parameters<typeof planPixelApkInstall>[0]['target'],
    safety = fresh(),
  ) => planPixelApkInstall({ session, apk, target, safety }, internals);
  const run = (
    p: PixelApkPlan,
    extra: { onProgress?: (p: PixelApkProgress) => void; safety?: () => Promise<PixelApkSafety | null> } = {},
  ) =>
    runPixelApkInstall(
      {
        session,
        plan: p,
        confirmation: { planId: p.id, apkSha256: p.apk.sha256 },
        safety: extra.safety ?? fresh(),
        onProgress: extra.onProgress,
      },
      internals,
    );
  return { phone, session, internals, plan, run };
}

describe('Gateway repair', () => {
  it('reinstalls the same signed version in place and checks the result', async () => {
    const { phone, plan, run } = await world();
    const apk = await buildApk({ package: GATEWAY, versionCode: 210, signer: gatewaySigner });
    const review = await plan(apk, { kind: 'gateway' });
    expect(review).toMatchObject({
      mode: 'gateway_repair',
      packageName: null,
      change: 'reinstall_same_version',
      installed: { versionCode: 210, signerSha256: gatewaySigner.certSha256 },
      apk: { versionCode: 210, signerSha256: gatewaySigner.certSha256 },
      keepsAppData: true,
      grantsPermissions: false,
    });
    expect(JSON.stringify(review)).not.toContain('link.gateway');
    expect(phone.installs).toHaveLength(0);

    phone.nextVersion = 210;
    const phases: string[] = [];
    const result = await run(review, { onProgress: (p) => phases.push(p.phase) });
    expect(result).toEqual({
      outcome: 'installed',
      failure: null,
      after: {
        versionCode: 210,
        matchesApk: true,
        replaced: true,
        unchanged: false,
        gatewayRunning: true,
        lineIdle: true,
      },
    });
    expect(phone.installs).toEqual([apk]);
    expect(phone.commands).toContain(`cmd package install --user 0 --pkg '${GATEWAY}' -S ${apk.length} 2>&1`);
    expect(phases).toEqual(['checking_phone', 'sending', 'installing', 'verifying']);
  });

  it('refuses anything but the pinned Gateway, its signer and a version at least as new', async () => {
    const { phone, plan } = await world();
    const target = { kind: 'gateway' } as const;
    expect(
      await code(plan(await buildApk({ package: NOTES, versionCode: 9, signer: gatewaySigner }), target)),
    ).toBe('apk_package_mismatch');
    expect(
      await code(plan(await buildApk({ package: GATEWAY, versionCode: 211, signer: stranger }), target)),
    ).toBe('apk_signer_mismatch');
    expect(
      await code(plan(await buildApk({ package: GATEWAY, versionCode: 209, signer: gatewaySigner }), target)),
    ).toBe('apk_version_older');
    const gateway = phone.apps.get(GATEWAY) as FakeApp;
    gateway.apk = await buildApk({ package: GATEWAY, versionCode: 210, signer: stranger });
    expect(
      await code(plan(await buildApk({ package: GATEWAY, versionCode: 211, signer: gatewaySigner }), target)),
    ).toBe('apk_signer_mismatch');
    phone.gateway = null;
    expect(
      await code(plan(await buildApk({ package: GATEWAY, versionCode: 211, signer: gatewaySigner }), target)),
    ).toBe('gateway_not_found');
    expect(phone.installs).toHaveLength(0);
  });

  it('stops an offline repair when the service has restarted or can no longer be checked', async () => {
    const { phone, plan, run } = await world();
    const safety = fresh({ idle: false, offlineRecovery: true });
    const apk = await buildApk({ package: GATEWAY, versionCode: 211, signer: gatewaySigner });
    for (const service of [phone.service, 'services\n']) {
      phone.service = 'services\nempty\n';
      const review = await plan(apk, { kind: 'gateway' }, safety);
      phone.service = service;
      expect(await code(run(review, { safety }))).toBe('not_idle');
      expect(phone.installs).toHaveLength(0);
    }
  });

  it('withholds the APK when the remaining USB lease shrinks during approval', async () => {
    const { phone, plan, run, session } = await world();
    const review = await plan(await buildApk({ package: NOTES, versionCode: 6, signer: owner }));
    Object.assign(session, { remainingMs: 45_000 });
    expect(await code(run(review))).toBe('session_too_short');
    expect(phone.installs).toHaveLength(0);
  });

  it('checks expiry after a slow final phone read', async () => {
    const { phone, plan, run, internals } = await world();
    const review = await plan(await buildApk({ package: NOTES, versionCode: 6, signer: owner }));
    let time = review.createdAt;
    const safety = async () => {
      time = review.expiresAt;
      return fresh({ checkedAt: time })();
    };
    Object.assign(internals, { now: () => time });
    expect(await code(run(review, { safety }))).toBe('plan_expired');
    expect(phone.installs).toHaveLength(0);
  });

  it('may repair a stopped Gateway the daemon just saw idle, but an app update needs a live idle report', async () => {
    const { plan, phone } = await world();
    phone.service = 'services\nempty\n';
    const offline = fresh({ idle: false, offlineRecovery: true });
    const gatewayApk = await buildApk({ package: GATEWAY, versionCode: 211, signer: gatewaySigner });
    expect((await plan(gatewayApk, { kind: 'gateway' }, offline)).change).toBe('newer_version');
    const notesApk = await buildApk({ package: NOTES, versionCode: 6, signer: owner });
    expect(await code(plan(notesApk, { kind: 'app' }, offline))).toBe('not_idle');
  });
});

describe('app updates', () => {
  it('updates an existing user app to a strictly newer build with the same signer', async () => {
    const { phone, plan, run } = await world();
    const review = await plan(await buildApk({ package: NOTES, versionCode: 6, signer: owner }), {
      kind: 'app',
      packageName: NOTES,
    });
    expect(review).toMatchObject({ mode: 'app_update', packageName: NOTES, change: 'newer_version' });
    phone.nextVersion = 6;
    expect((await run(review)).outcome).toBe('installed');
  });

  it('refuses new packages, system apps, splits, other signers, the Gateway and non-newer builds', async () => {
    const { phone, plan } = await world();
    const build = (pkg: string, versionCode: number, signer = owner) =>
      buildApk({ package: pkg, versionCode, signer });
    expect(await code(plan(await build('com.example.unknown', 1)))).toBe('package_not_installed');
    expect(await code(plan(await build(NOTES, 5)))).toBe('apk_version_not_newer');
    expect(await code(plan(await build(NOTES, 4)))).toBe('apk_version_older');
    expect(await code(plan(await build(NOTES, 6, stranger)))).toBe('apk_signer_mismatch');
    expect(await code(plan(await build(GATEWAY, 211, gatewaySigner)))).toBe('apk_is_gateway');
    expect(await code(plan(await build(NOTES, 6), { kind: 'app', packageName: 'com.example.other' }))).toBe(
      'apk_package_mismatch',
    );
    const notes = phone.apps.get(NOTES) as FakeApp;
    notes.splits = true;
    expect(await code(plan(await build(NOTES, 6)))).toBe('package_has_splits');
    notes.splits = false;
    notes.thirdParty = false;
    expect(await code(plan(await build(NOTES, 6)))).toBe('package_not_user_app');
    expect(phone.installs).toHaveLength(0);
  });

  it('refuses debuggable or test-only builds before touching the phone', async () => {
    const { phone, plan } = await world();
    expect(
      await code(plan(await buildApk({ package: NOTES, versionCode: 6, signer: owner, debuggable: true }))),
    ).toBe('apk_debuggable');
    expect(
      await code(plan(await buildApk({ package: NOTES, versionCode: 6, signer: owner, testOnly: true }))),
    ).toBe('apk_test_only');
    expect(phone.commands).toHaveLength(0);
  });
});

describe('safety', () => {
  it('fails closed on a stale, unknown or unsafe page and on the phone’s own line and SDK', async () => {
    const { phone, plan } = await world();
    const apk = await buildApk({ package: NOTES, versionCode: 6, signer: owner });
    const cases: [() => Promise<PixelApkSafety | null>, PixelApkErrorCode][] = [
      [fresh({ checkedAt: Date.now() - 60_000 }), 'safety_stale'],
      [fresh({ manage: false }), 'not_allowed'],
      [fresh({ backup: true }), 'backup_active'],
      [fresh({ idle: false }), 'not_idle'],
      [async () => null, 'safety_unavailable'],
      [() => Promise.reject(new Error('offline')), 'safety_unavailable'],
    ];
    for (const [safety, expected] of cases)
      expect(await code(plan(apk, { kind: 'app' }, safety))).toBe(expected);
    phone.line = 'phone=0\ncall=1\nend\n';
    expect(await code(plan(apk))).toBe('line_busy');
    phone.line = 'phone=0\ncall=0\n';
    expect(await code(plan(apk))).toBe('line_unknown');
    phone.line = IDLE;
    phone.sdk = 28;
    expect(await code(plan(apk))).toBe('apk_sdk_unsupported');
  });

  it('holds one task at a time per phone', async () => {
    const { plan } = await world();
    const apk = await buildApk({ package: NOTES, versionCode: 6, signer: owner });
    const first = plan(apk);
    expect(hasActivePixelApkTask('peer:thing')).toBe(true);
    expect(await code(plan(apk))).toBe('busy');
    await first;
    expect(hasActivePixelApkTask('peer:thing')).toBe(false);
  });
});

describe('the confirmed run', () => {
  it('needs the owner’s confirmation of this plan, once, on the same session, before it expires', async () => {
    const { session, internals, plan } = await world();
    const apk = await buildApk({ package: NOTES, versionCode: 6, signer: owner });
    const review = await plan(apk);
    const base = { session, plan: review, safety: fresh() };
    expect(
      await code(
        runPixelApkInstall(
          { ...base, confirmation: { planId: review.id, apkSha256: '0'.repeat(64) } },
          internals,
        ),
      ),
    ).toBe('confirmation_required');
    const confirmation = { planId: review.id, apkSha256: review.apk.sha256 };
    expect(await code(runPixelApkInstall({ ...base, session: fakeSession(), confirmation }, internals))).toBe(
      'plan_session_mismatch',
    );
    const later = { ...internals, now: () => Date.now() + 6 * 60_000 };
    expect(await code(runPixelApkInstall({ ...base, confirmation }, later))).toBe('plan_expired');

    const again = await plan(apk);
    discardPixelApkPlan(again);
    expect(
      await code(
        runPixelApkInstall(
          { ...base, plan: again, confirmation: { planId: again.id, apkSha256: again.apk.sha256 } },
          internals,
        ),
      ),
    ).toBe('plan_used');
  });

  it('sends nothing when the phone or the page changed since the review', async () => {
    const { phone, plan, run } = await world();
    const apk = await buildApk({ package: NOTES, versionCode: 6, signer: owner });
    const notes = phone.apps.get(NOTES) as FakeApp;
    const changes: [() => void, PixelApkErrorCode, (() => Promise<PixelApkSafety | null>)?][] = [
      [() => (notes.path = `/data/app/~~x==/${NOTES}-x==/base.apk`), 'changed_since_review'],
      [() => (notes.version = 4), 'changed_since_review'],
      [() => (phone.line = 'phone=0\ncall=1\nend\n'), 'line_busy'],
      [() => {}, 'backup_active', fresh({ backup: true })],
    ];
    for (const [change, expected, safety] of changes) {
      notes.path = `/data/app/~~n==/${NOTES}-n==/base.apk`;
      notes.version = 5;
      phone.line = IDLE;
      const review = await plan(apk);
      change();
      expect(await code(run(review, { safety }))).toBe(expected);
      expect(await code(run(review))).toBe('plan_used');
    }
    expect(phone.installs).toHaveLength(0);
  });

  it('reports Android’s refusal without its text and never retries a lost reply', async () => {
    const { phone, plan, run } = await world();
    const apk = await buildApk({ package: NOTES, versionCode: 6, signer: owner });
    phone.onInstall = async () => ({
      exitCode: 1,
      stdout: new TextEncoder().encode(
        'Failure [INSTALL_FAILED_INSUFFICIENT_STORAGE: /data/app/private/path]\n',
      ),
    });
    const refused = await run(await plan(apk));
    expect(refused).toMatchObject({
      outcome: 'failed',
      failure: 'insufficient_storage',
      after: { unchanged: true },
    });
    expect(JSON.stringify(refused)).not.toContain('/data');

    // “Success” alone is not enough: the read-back must show the new build.
    phone.onInstall = async () => text('Success\n');
    expect(await run(await plan(apk))).toMatchObject({ outcome: 'unconfirmed', after: { unchanged: true } });

    phone.onInstall = async () => {
      throw new PixelApkError('session_closed');
    };
    const review = await plan(apk);
    expect((await run(review)).outcome).toBe('unconfirmed');
    expect(await code(run(review))).toBe('plan_used');
    expect(phone.installs).toHaveLength(3);
  });

  it('leaves a run unconfirmed when the session ends while Android installs', async () => {
    const { phone, session, plan, run } = await world();
    const review = await plan(await buildApk({ package: NOTES, versionCode: 6, signer: owner }));
    phone.onInstall = (_pkg, _bytes, options) =>
      new Promise((_resolve, reject) => {
        options.signal.addEventListener('abort', () => reject(new PixelApkError('aborted')));
        session.end();
      });
    expect(await run(review)).toMatchObject({ outcome: 'unconfirmed', after: { versionCode: null } });
    expect(await code(plan(await buildApk({ package: NOTES, versionCode: 6, signer: owner })))).toBe(
      'session_closed',
    );
  });
});
