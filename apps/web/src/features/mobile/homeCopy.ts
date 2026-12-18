/**
 * What the “Mobile app” pages say for Whombat Home (`/mobile?app=home`, `/home/auth/phone`): only the words that differ
 * from Whombat's (`copy.ts`), laid over them, so both pages keep the same steps, errors and layout. The English here is
 * the source; each word is in the web catalog under `mobileHome.…` (`i18n/en-mobile-home.ts`, Dutch beside it), and
 * `homeCopy.test.ts` checks every word has its key.
 *
 * i18n-ignore-file: the English source of a liveWords table; every word is in the web catalog.
 */
import { liveT, liveWords } from '../../i18n/live';
import { MOBILE_TEXT, type MOBILE_TEXT_EN } from './copy';
import type { AppProduct } from './product';

export const MOBILE_HOME_TEXT_EN = {
  title: 'Get Whombat Home on your phone',
  sub: 'See your home, control it and hear when something needs you. Scan the code with the app and your phone is in.',
  subPhone:
    'See your home, control it and hear when something needs you. Get the app, then open it from here.',
  tip: 'Signing in by QR code never asks for your email: this computer vouches for your phone. Each home still decides who gets in.',
  back: '← Back to Whombat Home',
  backToWhombats: '← Back to your homes',

  signIn: {
    steps: [
      {
        title: 'Install Whombat Home on your phone',
        body: 'No app yet? Point your phone’s camera at this code: it opens the download.',
      },
      { title: 'Open the app and tap “Scan the QR code”', body: null },
      { title: 'Point your phone at this code', body: 'Then open your home in the app.' },
    ],
    /** No iPhone listing for Home yet: an iPhone uses Home's web pages, which Get the app explains. */
    installNone:
      'The Android app isn’t published here yet. On an iPhone, use Whombat Home in Safari: see Get the app.',
    qrLabel: 'QR code that signs your phone in to Whombat Home',
    /** Home's code names no box: the phone carries on in the app, where each home lets it in. */
    doneBody: (_whombat: string | null) => liveT('mobileHome.signIn.doneBodyApp'),
  },

  download: {
    name: 'Whombat Home for Android',
  },

  landing: {
    title: 'Open this with the Whombat Home app',
    sub: 'This code signs a phone in to Whombat Home. It works in the app, not in a browser.',
    open: 'Open in the Whombat Home app',
    /** An iPhone has no Home app to install yet: its way is the web pages under Get the app. */
    noApp: 'No app yet? On Android, install it, then scan the code again. On an iPhone, see Get the app.',
    computer: 'On a computer? This code is for your phone: scan it with the Whombat Home app.',
    tip: 'Once the app is installed, scan the code on your computer again, or come back here and tap Open in the Whombat Home app.',
  },

  public: {
    title: 'Get Whombat Home for your phone',
    sub: 'Install the app and open it. Join your home with its invitation, or sign in with your account.',
  },
} as const;

/**
 * Whombat Home on an iPhone while it has no iPhone app anyone can install: its web pages, added to the Home Screen from
 * Safari. Words of their own (Whombat's card has a TestFlight row instead), under `mobileHome.iphone.…`.
 */
export const MOBILE_HOME_IPHONE_EN = {
  name: 'Whombat Home on iPhone',
  /** `address`: where Home's web pages are, as typed in Safari (`app.whombat.com/homebox`). */
  web: (address: string) =>
    `No iPhone app yet. Open ${address} in Safari, tap Share, then Add to Home Screen.`,
  open: 'Open Whombat Home',
} as const;

/** The argument names of `MOBILE_HOME_IPHONE`'s template words. */
export const MOBILE_HOME_IPHONE_PARAMS: Readonly<Record<string, readonly string[]>> = {
  'mobileHome.iphone.web': ['address'],
};

export const MOBILE_HOME_IPHONE: typeof MOBILE_HOME_IPHONE_EN = liveWords(
  MOBILE_HOME_IPHONE_EN,
  'mobileHome.iphone',
  MOBILE_HOME_IPHONE_PARAMS,
);

/**
 * An Android build offered from Beta because its app has none in Production yet (Whombat Home's first builds), under
 * `mobileHome.beta.…`: named Beta on the card, its version shown, and a plain word on what that means.
 */
export const MOBILE_BETA_DOWNLOAD_EN = {
  tag: 'Beta',
  meta: (version: string, size: string) => `Beta ${version} · ${size}`,
  button: 'Download the Beta',
  note: 'Only a Beta of the Android app is out so far: a test version that can still change. Download it only if you want to try it now.',
} as const;

/** The argument names of `MOBILE_BETA_DOWNLOAD`'s template words. */
export const MOBILE_BETA_DOWNLOAD_PARAMS: Readonly<Record<string, readonly string[]>> = {
  'mobileHome.beta.meta': ['version', 'size'],
};

export const MOBILE_BETA_DOWNLOAD: typeof MOBILE_BETA_DOWNLOAD_EN = liveWords(
  MOBILE_BETA_DOWNLOAD_EN,
  'mobileHome.beta',
  MOBILE_BETA_DOWNLOAD_PARAMS,
);

/** The words of one app's pages: Whombat's shape, any words. */
export type MobileText = Words<typeof MOBILE_TEXT_EN>;
type Words<T> = T extends string
  ? string
  : T extends (...args: infer A) => infer R
    ? (...args: A) => R
    : T extends readonly (infer U)[]
      ? readonly Words<U>[]
      : T extends object
        ? { readonly [K in keyof T]: Words<T[K]> }
        : T;

const isTable = (value: unknown): value is object =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `base` with `over`'s words in their place, table by table (a list, like the steps, is replaced whole). Both are
 * `liveWords` tables, so their getters are kept: each word is still read in the page's language when it is used.
 */
function overlay<T extends object>(base: T, over: object): T {
  const out: Record<string, unknown> = {};
  for (const name of Object.keys(base)) {
    const own = Object.getOwnPropertyDescriptor(over, name);
    if (!own) {
      Object.defineProperty(out, name, Object.getOwnPropertyDescriptor(base, name) as PropertyDescriptor);
      continue;
    }
    const b: unknown = (base as Record<string, unknown>)[name];
    const o: unknown = (over as Record<string, unknown>)[name];
    if (isTable(b) && isTable(o)) {
      const nested = overlay(b, o);
      Object.defineProperty(out, name, { enumerable: true, get: () => nested });
    } else Object.defineProperty(out, name, own);
  }
  return out as T;
}

export const MOBILE_HOME_TEXT: MobileText = overlay<MobileText>(
  MOBILE_TEXT,
  liveWords(MOBILE_HOME_TEXT_EN, 'mobileHome'),
);

/** The words of `app`'s pages. */
export function mobileText(app: AppProduct): MobileText {
  return app === 'home' ? MOBILE_HOME_TEXT : MOBILE_TEXT;
}
