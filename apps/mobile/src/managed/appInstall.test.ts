import type { AndroidDownload } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import {
  createAppInstaller,
  downloadPercent,
  type Foreground,
  type InstallState,
  installView,
  type SmallInstall,
  type Updater,
} from './appInstall';
import { managedCopy } from './copy';

vi.mock('../product', () => ({ IS_HOME: false, PRODUCT: 'whombat', APP_ID: 'com.whombat.mobile' }));

const apk = (versionCode = 44_000): AndroidDownload => ({
  version: `0.${Math.floor(versionCode / 1000)}.${versionCode % 1000}`,
  versionCode,
  size: 96_000_000,
  sha256: 'ab'.repeat(32),
  publishedAt: '2026-10-06T10:00:00Z',
  url: `https://api.whombat.com/v1/downloads/android/whombat-${versionCode}.apk`,
});

const fail = (code: string) => Object.assign(new Error(code), { code });

function world({ allowed = true, active = true } = {}) {
  let returnToApp: () => void = () => {};
  const phone = { allowed, active };
  const foreground: Foreground = {
    active: () => phone.active,
    onActive(listener) {
      returnToApp = listener;
      return () => {};
    },
  };
  const updater = {
    download: vi.fn<Updater['download']>(async (a, onProgress) => {
      onProgress({ received: a.size / 2, total: a.size });
      return `/cache/updates/whombat-${a.versionCode}.apk`;
    }),
    canInstall: vi.fn(() => phone.allowed),
    openInstallSettings: vi.fn(() => true),
    openAppDetails: vi.fn(() => true),
    install: vi.fn(async (_path: string) => {}),
    failureCode: (e: unknown) => (e as { code: string }).code,
  } satisfies Updater;
  const small = {
    fetch: vi.fn<SmallInstall['fetch']>(async (u, onProgress) =>
      onProgress({ received: u.size, total: u.size }),
    ),
    restart: vi.fn(async () => {}),
    giveUp: vi.fn(),
    calm: vi.fn(() => true),
    lookAgain: vi.fn(),
  } satisfies SmallInstall;
  const installer = createAppInstaller(updater, foreground, small);
  const steps: InstallState['step'][] = [];
  installer.subscribe(() => {
    const step = installer.get().step;
    if (steps.at(-1) !== step) steps.push(step);
  });
  /** The person leaves the app and comes back (Android's settings or installer in between). */
  const back = () => {
    phone.active = true;
    returnToApp();
  };
  return { installer, updater, phone, steps, back, small };
}

describe('the app updates itself (AP-813)', () => {
  it('refuses another product even with a matching version already staged', async () => {
    const { installer, updater, back } = world();
    await installer.start(apk());
    back();
    await installer.start({ ...apk(), app: 'home' });
    expect(installer.get()).toMatchObject({ step: 'failed', reason: 'verify' });
    expect(updater.download).toHaveBeenCalledTimes(1);
    expect(updater.install).toHaveBeenCalledTimes(1);
  });

  it('checks a changed checksum again before reusing a staged version', async () => {
    const { installer, updater, back } = world();
    await installer.start(apk());
    back();
    const changed = { ...apk(), sha256: 'ef'.repeat(32) };
    await installer.start(changed);
    expect(updater.download).toHaveBeenLastCalledWith(changed, expect.any(Function));
  });

  it('downloads the APK with progress and opens Android’s installer on it', async () => {
    const { installer, updater, steps } = world();
    await installer.start(apk());
    expect(steps).toEqual(['downloading', 'installing']);
    expect(updater.install).toHaveBeenCalledWith('/cache/updates/whombat-44000.apk');
    expect(updater.openInstallSettings).not.toHaveBeenCalled();
  });

  it('asks to allow installs the first time, then installs when the person comes back allowed', async () => {
    const { installer, updater, phone, back } = world({ allowed: false });
    await installer.start(apk());
    expect(installer.get().step).toBe('allow');
    expect(updater.openInstallSettings).toHaveBeenCalledTimes(1);
    expect(updater.install).not.toHaveBeenCalled();
    // Came back without allowing: still waiting, the button asks again.
    back();
    expect(installer.get().step).toBe('allow');
    phone.allowed = true;
    back();
    await vi.waitFor(() => expect(updater.install).toHaveBeenCalledTimes(1));
    expect(updater.download).toHaveBeenCalledTimes(1);
  });

  it('opens the app’s page when Android can’t open the install setting, and says where to look', async () => {
    const { installer, updater, phone, back } = world({ allowed: false });
    updater.openInstallSettings.mockReturnValue(false);
    await installer.start(apk());
    expect(installer.get()).toMatchObject({ step: 'allow', opened: 'details' });
    expect(updater.openAppDetails).toHaveBeenCalledTimes(1);
    updater.openAppDetails.mockReturnValue(false);
    await installer.start(apk());
    expect(installer.get()).toMatchObject({ step: 'allow', opened: 'none' });
    phone.allowed = true;
    back();
    await vi.waitFor(() => expect(updater.install).toHaveBeenCalledTimes(1));
  });

  it('offers “Install” again after the installer was cancelled, without downloading again', async () => {
    const { installer, updater, back } = world();
    await installer.start(apk());
    back();
    expect(installer.get()).toMatchObject({ step: 'ready', versionCode: 44_000 });
    await installer.start(apk());
    expect(updater.download).toHaveBeenCalledTimes(1);
    expect(updater.install).toHaveBeenCalledTimes(2);
  });

  it('waits for the app to be in front when the download finished in the background', async () => {
    const { installer, updater, phone, back } = world();
    phone.active = false;
    await installer.start(apk());
    expect(installer.get().step).toBe('ready');
    expect(updater.install).not.toHaveBeenCalled();
    back();
    await vi.waitFor(() => expect(updater.install).toHaveBeenCalledTimes(1));
  });

  it('says why a download failed', async () => {
    for (const [code, reason] of [
      ['signature', 'signature'],
      ['busy', 'failed'],
    ] as const) {
      const { installer, updater } = world();
      updater.download.mockRejectedValueOnce(fail(code));
      await installer.start(apk());
      expect(installer.get()).toEqual({ step: 'failed', versionCode: 44_000, reason });
      // “Try again” downloads again.
      await installer.start(apk());
      expect(installer.get().step).toBe('installing');
    }
  });

  it('ignores taps while it downloads or the installer is open', async () => {
    const { installer, updater } = world();
    let finish: (path: string) => void = () => {};
    updater.download.mockImplementationOnce(() => new Promise((r) => (finish = r)));
    const first = installer.start(apk());
    await installer.start(apk());
    expect(updater.download).toHaveBeenCalledTimes(1);
    finish('/cache/updates/whombat-44000.apk');
    await first;
    await installer.start(apk());
    expect(updater.install).toHaveBeenCalledTimes(1);
  });

  it('downloads a newer published APK instead of installing the one staged before', async () => {
    const { installer, updater, back } = world();
    await installer.start(apk(44_000));
    back();
    await installer.start(apk(44_001));
    expect(updater.download).toHaveBeenCalledTimes(2);
    expect(updater.install).toHaveBeenLastCalledWith('/cache/updates/whombat-44001.apk');
  });
});

describe('what the update buttons say', () => {
  const a = apk();
  it('follows the steps', () => {
    const idle = installView({ step: 'idle' }, a, 'Update');
    expect(idle).toMatchObject({ label: 'Update', busy: false, note: null });
    expect(idle.meta).toContain('96 MB');
    // A tiny APK still reads as 1 MB, never 0.
    expect(installView({ step: 'idle' }, { ...a, size: 1 }, 'Update').meta).toContain('1 MB');
    const downloading = installView(
      { step: 'downloading', versionCode: 44_000, received: 33_600_000, total: 96_000_000 },
      a,
      'Update',
    );
    expect(downloading.label).toContain('35%');
    expect(downloading.meta).toContain('34 of 96 MB');
    expect(
      installView({ step: 'allow', versionCode: 44_000, path: 'p', opened: 'details' }, a, 'Update').note,
    ).toBe(managedCopy().update.allowWhere.details);
    expect(installView({ step: 'installing', versionCode: 44_000, path: 'p' }, a, 'Update')).toMatchObject({
      label: managedCopy().update.ready,
      busy: true,
    });
    expect(
      installView({ step: 'failed', versionCode: 44_000, reason: 'network' }, a, 'Update'),
    ).toMatchObject({
      label: managedCopy().update.retry,
      note: managedCopy().update.failed.network,
    });
  });

  it('shows an older version’s step as nothing started', () => {
    expect(
      installView({ step: 'failed', versionCode: 43_001, reason: 'network' }, a, 'Update the app').label,
    ).toBe('Update the app');
  });

  it('never says 100% before the download is done', () => {
    expect(downloadPercent(999, 1000)).toBe(99);
    expect(downloadPercent(1000, 1000)).toBe(100);
    expect(downloadPercent(0, 0)).toBe(0);
  });
});

describe('a small update', () => {
  const update = { ...apk(), size: 11_000_000, url: '', small: true as const };

  it('comes in and starts the app again, without Android’s installer', async () => {
    const w = world();
    await w.installer.start(update);
    expect(w.steps).toEqual(['downloading', 'restarting']);
    expect(w.small.restart).toHaveBeenCalledTimes(1);
    expect(w.updater.download).not.toHaveBeenCalled();
    expect(w.updater.install).not.toHaveBeenCalled();
  });

  it('waits for “Restart” while somebody types, or is in another app', async () => {
    for (const away of [false, true]) {
      const w = world({ active: !away });
      w.small.calm.mockReturnValue(away);
      await w.installer.start(update);
      expect(w.installer.get()).toEqual({ step: 'fetched', versionCode: update.versionCode });
      expect(installView(w.installer.get(), update, 'Update').label).toBe('Restart');
      w.back();
      expect(w.small.restart).not.toHaveBeenCalled();
      await w.installer.start(update);
      expect(w.small.restart).toHaveBeenCalledTimes(1);
      expect(w.small.fetch).toHaveBeenCalledTimes(1);
    }
  });

  it('that fails twice makes room for the whole app of that version', async () => {
    const w = world();
    w.small.fetch.mockRejectedValue(new Error('no'));
    await w.installer.start(update);
    expect(w.installer.get()).toMatchObject({ step: 'failed', reason: 'network' });
    expect(w.small.giveUp).not.toHaveBeenCalled();
    await w.installer.start(update);
    expect(w.small.giveUp).toHaveBeenCalledWith(update);
    expect(w.small.lookAgain).toHaveBeenCalledTimes(1);
    await w.installer.start(apk());
    expect(w.updater.install).toHaveBeenCalledTimes(1);
  });

  it('says what to do when the app can’t start itself again', async () => {
    const w = world();
    w.small.restart.mockRejectedValue(new Error('no'));
    await w.installer.start(update);
    expect(installView(w.installer.get(), update, 'Update').note).toContain('open it again');
  });
});
