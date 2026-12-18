import { render, screen, within } from '@testing-library/react';
import type { AndroidDownload, AppChannel, ControlApi } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EN_MOBILE_HOME } from '../../i18n/en-mobile-home';
import { liveWordsGaps } from '../../i18n/live';
import { NL_MOBILE_HOME } from '../../i18n/nl-mobile-home';
import { createFakeWorld } from '../../managed/fake/world';
import { controlAndroidDownload } from './androidDownload';
import { DownloadCard } from './DownloadCard';
import {
  MOBILE_BETA_DOWNLOAD,
  MOBILE_BETA_DOWNLOAD_EN,
  MOBILE_BETA_DOWNLOAD_PARAMS,
  MOBILE_HOME_TEXT,
} from './homeCopy';
import { AccountMobilePage } from './MobilePage';
import { PhoneLinkPage, PublicMobilePage } from './PhoneLinkPage';

const WHOMBAT_APK: AndroidDownload = {
  version: '3.375.0',
  versionCode: 3_375_000,
  size: 41_234_567,
  sha256: 'a'.repeat(64),
  publishedAt: '2026-12-18T12:00:00.000Z',
  url: 'https://api.whombat.com/v1/downloads/android/whombat-3.375.0.apk',
  app: 'whombat',
};
const HOME_APK: AndroidDownload = {
  ...WHOMBAT_APK,
  version: '1.0.0',
  versionCode: 1_000_000,
  size: 28_456_789,
  url: 'https://api.whombat.com/v1/downloads/android/whombat-home-1.0.0.apk',
  app: 'home',
};
const HOME_BETA_APK: AndroidDownload = {
  ...HOME_APK,
  version: '1.0.1',
  versionCode: 1_000_100,
  url: 'https://api.whombat.com/v1/downloads/android/whombat-home-1.0.1.apk',
};

type Answer = AndroidDownload | null | Error;

/** Control's answer per channel, as the question names it (no channel: Production). */
function control(production: Answer, beta: Answer = production) {
  const answer = (a: Answer) => (a instanceof Error ? Promise.reject(a) : Promise.resolve(a));
  return {
    androidDownload: vi.fn((channel?: AppChannel) => answer(channel === 'beta' ? beta : production)),
    createPhoneHandoff: vi.fn(async () => ({
      handoffId: 'ph_handoff_1',
      token: 'token_token_token_token_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    })),
    phoneHandoff: vi.fn(() => new Promise(() => {})),
  };
}

const at = (path: string) => window.history.replaceState(null, '', path);

afterEach(() => {
  at('/');
  localStorage.clear();
});

describe('the hosted pages’ one Android download question', () => {
  it('Home: Production’s build wins, and Beta is never asked while it has one', async () => {
    const c = control(HOME_APK, HOME_BETA_APK);
    const offered = await controlAndroidDownload(c, 'home')();
    expect(offered).toEqual(HOME_APK);
    expect(offered).not.toHaveProperty('beta');
    expect(c.androidDownload.mock.calls).toEqual([[undefined, { app: 'home' }]]);
  });

  it('Home: with none in Production, Beta’s Home build, marked as Beta', async () => {
    const c = control(null, HOME_BETA_APK);
    expect(await controlAndroidDownload(c, 'home')()).toEqual({ ...HOME_BETA_APK, beta: true });
    expect(c.androidDownload.mock.calls).toEqual([
      [undefined, { app: 'home' }],
      ['beta', { app: 'home' }],
    ]);
  });

  it('Home: none in either is none', async () => {
    expect(await controlAndroidDownload(control(null, null), 'home')()).toBeNull();
  });

  it('Home: another app’s build counts as none on either channel, never offered in Home’s place', async () => {
    expect(await controlAndroidDownload(control(WHOMBAT_APK, WHOMBAT_APK), 'home')()).toBeNull();
    // An answer without `app` is Whombat's (an older control).
    const { app: _app, ...unnamed } = WHOMBAT_APK;
    expect(await controlAndroidDownload(control(unnamed, unnamed), 'home')()).toBeNull();
    // Whombat's in Production doesn't hide Home's Beta.
    expect(await controlAndroidDownload(control(WHOMBAT_APK, HOME_BETA_APK), 'home')()).toMatchObject({
      url: HOME_BETA_APK.url,
      beta: true,
    });
  });

  it('Home: a failed question fails, so the card offers to ask again', async () => {
    const production = control(new Error('offline'), HOME_BETA_APK);
    await expect(controlAndroidDownload(production, 'home')()).rejects.toThrow('offline');
    expect(production.androidDownload).toHaveBeenCalledTimes(1);
    await expect(controlAndroidDownload(control(null, new Error('offline')), 'home')()).rejects.toThrow();
  });

  it('Whombat: asks Production as before, and never Beta, even with none', async () => {
    const c = control(null, WHOMBAT_APK);
    expect(await controlAndroidDownload(c, 'whombat')()).toBeNull();
    expect(c.androidDownload.mock.calls).toEqual([[]]);
  });
});

describe('the card offering a Beta build', () => {
  async function betaCard() {
    const card = await screen.findByTestId('android-download');
    await within(card).findByRole('link', { name: MOBILE_BETA_DOWNLOAD.button });
    return card;
  }

  it('names it Beta on the row, the version and the button, and starts nothing by itself', async () => {
    at('/mobile?app=home');
    const c = control(null, HOME_BETA_APK);
    render(<AccountMobilePage control={c as unknown as ControlApi} onBack={() => {}} />);
    const card = await betaCard();
    expect(card.dataset.app).toBe('home');
    expect(card.dataset.channel).toBe('beta');
    const link = within(card).getByRole('link', { name: MOBILE_BETA_DOWNLOAD.button });
    expect(link.getAttribute('href')).toBe(HOME_BETA_APK.url);
    expect(link.hasAttribute('download')).toBe(true);
    expect(within(card).getByText(MOBILE_BETA_DOWNLOAD.tag)).toBeTruthy();
    expect(within(card).getByText(/1\.0\.1/).textContent).toContain(MOBILE_BETA_DOWNLOAD.tag);
    expect(card.textContent).toContain(MOBILE_BETA_DOWNLOAD.note);
    expect(within(card).getByText(MOBILE_HOME_TEXT.download.name)).toBeTruthy();
    // Not the stable app's button, wording or promise.
    expect(within(card).queryByRole('link', { name: MOBILE_HOME_TEXT.download.button })).toBeNull();
    expect(card.textContent).not.toContain('Updates itself');
    // Step 1 still sends the camera to the download page, where the Beta is offered.
    expect(screen.queryByText(MOBILE_HOME_TEXT.signIn.installNone)).toBeNull();
    expect(window.location.pathname).toBe('/mobile');
  });

  it('on the Home QR code’s phone page and the public Home page alike', async () => {
    const load = controlAndroidDownload(control(null, HOME_BETA_APK), 'home');
    at('/home/auth/phone');
    const landing = render(<PhoneLinkPage app="home" loadDownload={load} />);
    expect((await betaCard()).dataset.channel).toBe('beta');
    landing.unmount();
    render(<PublicMobilePage app="home" loadDownload={load} onSignIn={() => {}} />);
    expect((await betaCard()).dataset.channel).toBe('beta');
  });

  it('a Production build shows as ever, with no Beta words', async () => {
    render(<DownloadCard load={controlAndroidDownload(control(HOME_APK), 'home')} app="home" />);
    const card = screen.getByTestId('android-download');
    expect(
      (await within(card).findByRole('link', { name: MOBILE_HOME_TEXT.download.button })).getAttribute(
        'href',
      ),
    ).toBe(HOME_APK.url);
    expect(card.dataset.channel).toBeUndefined();
    expect(card.textContent).not.toContain(MOBILE_BETA_DOWNLOAD.note);
  });

  it('Whombat’s card never offers Home’s Beta, even marked', async () => {
    render(<DownloadCard load={() => Promise.resolve({ ...HOME_BETA_APK, beta: true as const })} />);
    expect(await screen.findByText(MOBILE_HOME_TEXT.download.none)).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Download/ })).toBeNull();
  });

  it('has its words in English and Dutch, with the same placeholders', () => {
    expect(liveWordsGaps(MOBILE_BETA_DOWNLOAD_EN, 'mobileHome.beta', MOBILE_BETA_DOWNLOAD_PARAMS)).toEqual(
      [],
    );
    expect(MOBILE_BETA_DOWNLOAD.meta('1.0.1', '28 MB')).toBe(MOBILE_BETA_DOWNLOAD_EN.meta('1.0.1', '28 MB'));
    for (const key of ['tag', 'meta', 'button', 'note'] as const) {
      const id = `mobileHome.beta.${key}` as const;
      expect(EN_MOBILE_HOME[id]).toMatch(/Beta/);
      expect(NL_MOBILE_HOME[id]).toMatch(/bèta/i);
    }
    expect(NL_MOBILE_HOME['mobileHome.beta.meta']).toContain('{version}');
    expect(NL_MOBILE_HOME['mobileHome.beta.meta']).toContain('{size}');
  });
});

describe('the fake control’s Beta builds', () => {
  it('answers Beta’s own build on Beta, Production’s elsewhere, per app', async () => {
    const { control: fake, faults } = await createFakeWorld();
    faults.androidDownload(null, 'home');
    faults.androidDownload(HOME_BETA_APK, 'home', 'beta');
    expect(await fake.androidDownload(undefined, { app: 'home' })).toBeNull();
    expect(await fake.androidDownload('beta', { app: 'home' })).toMatchObject({ url: HOME_BETA_APK.url });
    // Whombat's is untouched, on either channel.
    expect((await fake.androidDownload('beta'))?.app).toBe('whombat');
    expect(await controlAndroidDownload(fake, 'home')()).toMatchObject({ beta: true });
  });
});
