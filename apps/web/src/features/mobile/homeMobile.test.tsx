import { render, screen, waitFor } from '@testing-library/react';
import { type AndroidDownload, type ControlApi, parsePhoneSignInLink } from '@whombat/client/managed';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DownloadCard } from './DownloadCard';
import { MOBILE_HOME_IPHONE, MOBILE_HOME_TEXT } from './homeCopy';
import { AccountMobilePage } from './MobilePage';
import { appLink, PhoneLinkPage, PublicMobilePage, takePhoneLink } from './PhoneLinkPage';
import { boxAndroidDownload } from './sources';

const ORIGIN = window.location.origin;
const PEER = '12D3KooWQYhTNQdmr3ArTeUHRYzFg94BKyTkoWBDWez9kSCVe2Xo';
const WHOMBAT_APK: AndroidDownload = {
  version: '3.375.0',
  versionCode: 3_375_000,
  size: 41_234_567,
  sha256: 'a'.repeat(64),
  publishedAt: '2026-12-18T12:00:00.000Z',
  url: 'https://api.whombat.com/v1/downloads/android/whombat-3.375.0.apk',
};
const HOME_APK: AndroidDownload = {
  ...WHOMBAT_APK,
  version: '1.0.0',
  versionCode: 1_000_000,
  size: 28_456_789,
  url: 'https://api.whombat.com/v1/downloads/android/whombat-home-1.0.0.apk',
  app: 'home',
};

/** A control that hands out one code and the APK `apk` answers. */
function control(apk: AndroidDownload | null) {
  return {
    createPhoneHandoff: vi.fn(async () => ({
      handoffId: 'ph_handoff_1',
      token: 'token_token_token_token_1',
      expiresAt: new Date(Date.now() + 300_000).toISOString(),
    })),
    phoneHandoff: vi.fn(() => new Promise(() => {})),
    androidDownload: vi.fn(async () => apk),
  };
}

function at(path: string) {
  window.history.replaceState(null, '', path);
}

afterEach(() => {
  at('/');
  vi.restoreAllMocks();
});

describe('Whombat Home’s phone page (/mobile?app=home, signed in)', () => {
  it('makes a code for the Home app: Home’s handoff, a link only Home opens, naming no Whombat', async () => {
    at('/mobile?app=home');
    const c = control(HOME_APK);
    render(<AccountMobilePage control={c as unknown as ControlApi} onBack={() => {}} />);
    expect(await screen.findByRole('img', { name: /Whombat Home/ })).toBeTruthy();
    expect(c.createPhoneHandoff).toHaveBeenCalledWith({ app: 'home' });

    const open = screen.getByRole('link', { name: MOBILE_HOME_TEXT.landing.open });
    const href = open.getAttribute('href') ?? '';
    expect(href.startsWith('whombat-home://home/auth/phone#')).toBe(true);
    const parsed = parsePhoneSignInLink(href, [ORIGIN], 'home');
    expect(parsed?.token).toBe('token_token_token_token_1');
    expect(parsed?.appliance).toBeNull();
    // Whombat's app doesn't take it.
    expect(parsePhoneSignInLink(href, [ORIGIN])).toBeNull();
  });

  it('offers Home’s APK, asked for Home, and no iPhone listing that doesn’t exist', async () => {
    at('/mobile?app=home');
    const c = control(HOME_APK);
    render(<AccountMobilePage control={c as unknown as ControlApi} onBack={() => {}} />);
    const download = await screen.findByRole('link', { name: 'Download for Android' });
    expect(download.getAttribute('href')).toBe(HOME_APK.url);
    expect(screen.getByText(MOBILE_HOME_TEXT.download.name)).toBeTruthy();
    expect(c.androidDownload).toHaveBeenCalledWith(undefined, { app: 'home' });
    expect(screen.queryByTestId('iphone-download')).toBeNull();
    expect(document.querySelector('a[href*="testflight"]')).toBeNull();
  });

  it('tells an iPhone to use Home’s web pages from its Home Screen, at this site’s address', async () => {
    at('/mobile?app=home');
    render(<AccountMobilePage control={control(HOME_APK) as unknown as ControlApi} onBack={() => {}} />);
    const row = await screen.findByTestId('iphone-web');
    expect(row.textContent).toContain(MOBILE_HOME_IPHONE.name);
    expect(row.textContent).toContain(`${window.location.host}/homebox`);
    expect(row.textContent).toContain('Safari');
    const open = screen.getByRole('link', { name: MOBILE_HOME_IPHONE.open });
    expect(open.getAttribute('href')).toBe('/homebox');
    expect(open.getAttribute('target')).toBeNull();
  });

  it('never offers Whombat’s APK in Home’s place (an older control answers Whombat’s)', async () => {
    at('/mobile?app=home');
    const c = control(WHOMBAT_APK);
    render(<AccountMobilePage control={c as unknown as ControlApi} onBack={() => {}} />);
    await waitFor(() => expect(c.androidDownload).toHaveBeenCalled());
    expect(await screen.findByText(MOBILE_HOME_TEXT.download.none)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Download for Android' })).toBeNull();
    // Step 1 doesn't send the camera to a download that isn't there.
    expect(screen.getByText(MOBILE_HOME_TEXT.signIn.installNone)).toBeTruthy();
  });

  it('the page’s own `app` wins over the address, and Whombat’s page asks as before', async () => {
    at('/mobile?app=home');
    const c = control(WHOMBAT_APK);
    render(<AccountMobilePage control={c as unknown as ControlApi} onBack={() => {}} app="whombat" />);
    expect(await screen.findByRole('link', { name: 'Download for Android' })).toBeTruthy();
    // Whombat's requests carry no app, exactly what older controls take.
    expect(c.createPhoneHandoff).toHaveBeenCalledWith();
    expect(c.androidDownload).toHaveBeenCalledWith();
    expect(screen.getByTestId('iphone-download')).toBeTruthy();
  });
});

describe('the download card of each app', () => {
  it('Whombat’s never offers Home’s APK either', async () => {
    render(<DownloadCard load={() => Promise.resolve(HOME_APK)} />);
    expect(await screen.findByText(MOBILE_HOME_TEXT.download.none)).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Download for Android' })).toBeNull();
  });

  it('a Whombat’s own page links Home’s download to the hosted Home page', async () => {
    render(<DownloadCard load={boxAndroidDownload} app="home" />);
    const link = await screen.findByRole('link', { name: 'Download for Android' });
    expect(link.getAttribute('href')).toBe('https://app.whombat.com/mobile?app=home');
    // Its iPhone way is the hosted Home too, never this box's own address.
    const open = screen.getByRole('link', { name: MOBILE_HOME_IPHONE.open });
    expect(open.getAttribute('href')).toBe('https://app.whombat.com/homebox');
    expect(screen.getByTestId('iphone-web').textContent).toContain('app.whombat.com/homebox');
  });

  it('Whombat’s keeps its TestFlight row and no Home iPhone row', async () => {
    render(<DownloadCard load={() => Promise.resolve(WHOMBAT_APK)} />);
    expect(await screen.findByTestId('iphone-download')).toBeTruthy();
    expect(screen.queryByTestId('iphone-web')).toBeNull();
  });
});

describe('/home/auth/phone in a browser', () => {
  const FRAGMENT = 't=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&k=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8';

  it('holds Home’s link, takes the fragment out of the address bar, and opens the Home app', async () => {
    at(`/home/auth/phone#${FRAGMENT}`);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<PhoneLinkPage loadDownload={() => Promise.resolve(HOME_APK)} />);
    expect(window.location.hash).toBe('');
    expect(window.location.pathname).toBe('/home/auth/phone');
    const open = screen.getByRole('link', { name: MOBILE_HOME_TEXT.landing.open });
    expect(open.getAttribute('href')).toBe(`whombat-home://home/auth/phone#${FRAGMENT}`);
    // An iPhone has no Home app to install: the line sends it to Get the app, where the web way is.
    expect(screen.getByText(MOBILE_HOME_TEXT.landing.noApp)).toBeTruthy();
    expect(MOBILE_HOME_TEXT.landing.noApp).toContain('iPhone');
    expect(screen.getByTestId('iphone-web')).toBeTruthy();
    expect((await screen.findByRole('link', { name: 'Download for Android' })).getAttribute('href')).toBe(
      HOME_APK.url,
    );
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('each app’s page reads only its own link', () => {
    const loc = (path: string) => ({
      href: `${ORIGIN}${path}#${FRAGMENT}`,
      origin: ORIGIN,
      pathname: path,
      hash: `#${FRAGMENT}`,
    });
    const home = takePhoneLink(loc('/home/auth/phone'));
    expect(home).not.toBeNull();
    // Whombat's page, opened after, doesn't hand out Home's held link.
    expect(takePhoneLink({ ...loc('/auth/phone'), hash: '' })).toBeNull();
    // Home's sign-in link's page isn't a QR code's page.
    expect(takePhoneLink(loc('/home/auth/verify'))).toBeNull();
    const again = parsePhoneSignInLink(appLink(home as NonNullable<typeof home>, 'home'), [ORIGIN], 'home');
    expect(again).toEqual(home);
  });

  it('Whombat’s link keeps opening the Whombat app', () => {
    const fragment = `${FRAGMENT}&d=wmb_0001&p=${PEER}`;
    const parsed = parsePhoneSignInLink(`${ORIGIN}/auth/phone#${fragment}`, [ORIGIN]);
    expect(appLink(parsed as NonNullable<typeof parsed>)).toBe(`whombat://auth/phone#${fragment}`);
  });
});

describe('/mobile?app=home signed out', () => {
  it('is Home’s download page', async () => {
    at('/mobile?app=home');
    render(<PublicMobilePage loadDownload={() => Promise.resolve(HOME_APK)} onSignIn={() => {}} />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(MOBILE_HOME_TEXT.public.title);
    expect((await screen.findByRole('link', { name: 'Download for Android' })).getAttribute('href')).toBe(
      HOME_APK.url,
    );
    expect(screen.queryByTestId('iphone-download')).toBeNull();
    expect(screen.getByTestId('iphone-web')).toBeTruthy();
  });
});
