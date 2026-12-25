/**
 * The pop-up for a newer app: shown once per version, naming this app, and gone again when the build it offers is no
 * longer the one on offer (the phone moved to the other channel, or the build was taken back).
 */
import type { AndroidDownload } from '@whombat/client/managed';
import { describe, expect, it, vi } from 'vitest';
import { renderOnPhone } from '../test/render';

const offer = vi.hoisted(() => ({
  update: null as AndroidDownload | null,
  seen: 0 as number | null,
  wentBack: false,
}));

vi.mock('./useAppUpdate', () => ({ useAppUpdate: () => offer.update }));
vi.mock('./useAppInstall', () => ({ useAppInstall: () => null }));
vi.mock('./smallUpdates', () => ({
  smallUpdates: {
    untold: () => offer.wentBack,
    told: () => {
      offer.wentBack = false;
    },
  },
}));
vi.mock('../../modules/whombat-updater', () => ({
  WhombatUpdater: {
    updateSeen: () => offer.seen,
    markUpdateSeen: (versionCode: number) => {
      offer.seen = versionCode;
    },
  },
}));

const { AppUpdatePrompt, stillOffered } = await import('./AppUpdatePrompt');
const { managedCopy } = await import('./copy');

function apk(version: string, versionCode: number, sha = 'a'): AndroidDownload {
  return {
    version,
    versionCode,
    size: 40_000_000,
    sha256: sha.repeat(64),
    publishedAt: '2026-12-18T08:00:00Z',
    url: `https://example.com/whombat-${version}.apk`,
  };
}

const control = { androidDownload: vi.fn(async () => null) };
const title = managedCopy('en').update.newTitle;

describe('the pop-up for a newer app', () => {
  it('shows a newer build once, and goes when nothing newer is on offer any more', async () => {
    offer.seen = 0;
    offer.update = apk('3.380.0', 3380000);
    const phone = await renderOnPhone(<AppUpdatePrompt control={control} />);
    expect(phone.texts()).toContain(title);
    expect(offer.seen).toBe(3380000);
    // The phone moved to Production, which has nothing newer than this build.
    offer.update = null;
    await phone.rerender(<AppUpdatePrompt control={control} />);
    expect(phone.texts()).not.toContain(title);
    // The same build on offer again doesn't bring it back: it was shown once.
    offer.update = apk('3.380.0', 3380000);
    await phone.rerender(<AppUpdatePrompt control={control} />);
    expect(phone.texts()).not.toContain(title);
  });

  it('goes when another build takes its place, and offers a newer one it hasn’t shown', async () => {
    offer.seen = 0;
    offer.update = apk('3.381.0', 3381000);
    const phone = await renderOnPhone(<AppUpdatePrompt control={control} />);
    expect(phone.texts().some((t) => t.includes('3.381.0'))).toBe(true);
    // Taken back: an older build is what's offered now, and it was never this sheet's.
    offer.update = apk('3.380.5', 3380005, 'b');
    await phone.rerender(<AppUpdatePrompt control={control} />);
    expect(phone.texts()).not.toContain(title);
    offer.update = apk('3.382.0', 3382000, 'c');
    await phone.rerender(<AppUpdatePrompt control={control} />);
    expect(phone.texts().some((t) => t.includes('3.382.0'))).toBe(true);
  });

  it('says once that a version didn’t start, before it offers the next', async () => {
    offer.seen = 0;
    offer.wentBack = true;
    offer.update = apk('3.383.0', 3383000);
    const { wentBackTitle, wentBackClose } = managedCopy('en').update;
    const phone = await renderOnPhone(<AppUpdatePrompt control={control} />);
    expect(phone.texts()).toContain(wentBackTitle);
    expect(phone.texts()).not.toContain(title);
    await phone
      .buttons()
      .find((b) => b.label === wentBackClose)
      ?.press();
    expect(offer.wentBack).toBe(false);
    expect(phone.texts()).not.toContain(wentBackTitle);
    expect(phone.texts()).toContain(title);
  });

  it('counts a build as the one on offer only while it is the same file', () => {
    const shown = apk('3.380.0', 3380000);
    expect(stillOffered(shown, apk('3.380.0', 3380000))).toBe(true);
    expect(stillOffered(shown, null)).toBe(false);
    expect(stillOffered(shown, apk('3.380.0', 3380000, 'b'))).toBe(false);
    expect(stillOffered(shown, apk('3.381.0', 3381000))).toBe(false);
  });

  it('names Whombat Home in the Home app, in English and Dutch', () => {
    expect(managedCopy('en', 'home').update.newTitle).toContain('Whombat Home');
    expect(managedCopy('nl', 'home').update.newTitle).toContain('Whombat Home');
    expect(managedCopy('nl', 'home').update.newTitle).not.toBe(managedCopy('en', 'home').update.newTitle);
    expect(managedCopy('en', 'whombat').update.newTitle).not.toContain('Home');
    expect(managedCopy('en').update.newTitle).toBe(managedCopy('en', 'whombat').update.newTitle);
  });
});
