/**
 * The two apps, Whombat and Whombat Home: one account, one Link and the same passkeys, but each app its own identity,
 * sign-in callbacks and links. This module is the one source of the files that tie the apps to the web, so they can't
 * drift apart: the hosted app's `/.well-known/assetlinks.json` and `apple-app-site-association`
 * (apps/web/public/.well-known, which a test compares), the own-address zone's (`whombat.app`, your passkey) and a
 * box's own address (`BOX_ASSET_LINKS`).
 *
 * Links are disjoint: each path opens one app only, so Android never asks which app and an iPhone never guesses. Home
 * takes its box pages, its invitations and its own sign-in callbacks; Whombat keeps the rest and names Home's paths as
 * excluded, so its wider patterns (a burrow's `/<burrow>/chat`) can't catch a Home link. Where an app isn't installed,
 * the browser opens the link. Pure data: no I/O.
 */
import { z } from 'zod';

/**
 * Which app a sign-in link, a phone handoff or an Android download is for. Absent means `whombat`: what every client
 * sent before Home had an app of its own, so older clients keep their behaviour.
 */
export const AppProduct = z.enum(['whombat', 'home']);
export type AppProduct = z.infer<typeof AppProduct>;
export const DEFAULT_APP_PRODUCT: AppProduct = 'whombat';

/** The app a request or a record names, `whombat` when it names none. */
export function appProductOf(app: AppProduct | null | undefined): AppProduct {
  return app ?? DEFAULT_APP_PRODUCT;
}

/**
 * Whether what one side named and what the other answered are for the same app, each absent one counting as
 * `whombat`. Control uses it to bind a sign-in link or a phone handoff to the app that asked for it.
 */
export function sameAppProduct(a: AppProduct | null | undefined, b: AppProduct | null | undefined): boolean {
  return appProductOf(a) === appProductOf(b);
}

/** The Apple developer team that signs both iPhone apps. */
export const APPLE_TEAM_ID = '4R8P9MTF9T';

/**
 * SHA-256 of the Android release certificate. Both apps are signed with it, so the Android passkey origin every box
 * and control already accept (`PASSKEY_ANDROID_ORIGINS`, this key's hash) covers the Home app too, on older boxes as
 * well. A separate Home key would need its own origin on every verifier first.
 */
export const ANDROID_RELEASE_CERT_SHA256 =
  '85:C4:44:97:C5:F5:0E:D1:DF:5E:A9:35:C9:E5:45:4C:06:7B:9E:1B:18:79:21:AB:F2:EA:25:CB:8F:60:66:D3';

export interface AppIdentity {
  /** The Android package (`applicationId`). */
  readonly androidPackage: string;
  /** The iPhone bundle identifier. */
  readonly iosBundleId: string;
  /** The app's own URL scheme (`<scheme>://auth/verify#…`). */
  readonly scheme: string;
}

/** Whombat keeps the identity it always had; Home has its own. */
export const APP_IDENTITIES: Readonly<Record<AppProduct, AppIdentity>> = Object.freeze({
  whombat: Object.freeze({
    androidPackage: 'com.whombat.mobile',
    iosBundleId: 'com.whombat.mobile',
    scheme: 'whombat',
  }),
  home: Object.freeze({
    androidPackage: 'com.whombat.home',
    iosBundleId: 'com.whombat.home',
    scheme: 'whombat-home',
  }),
});

/** The app's App ID in Apple's association files (`<team>.<bundle id>`). */
export function appleAppId(app: AppProduct): string {
  return `${APPLE_TEAM_ID}.${APP_IDENTITIES[app].iosBundleId}`;
}

/**
 * Where each app's sign-in callbacks land on the hosted app: the emailed sign-in link (`#token=…&next=…`) and the phone
 * sign-in QR code (`#t=…&k=…`). Secrets stay in the fragment, so they never reach a server log.
 */
export const APP_SIGN_IN_PATHS: Readonly<
  Record<AppProduct, { readonly magicLink: string; readonly phone: string }>
> = Object.freeze({
  whombat: Object.freeze({ magicLink: '/auth/verify', phone: '/auth/phone' }),
  home: Object.freeze({ magicLink: '/home/auth/verify', phone: '/home/auth/phone' }),
});

/** The path of the emailed sign-in link for `app` (absent: Whombat's `/auth/verify`). */
export function magicLinkPath(app?: AppProduct | null): string {
  return APP_SIGN_IN_PATHS[appProductOf(app)].magicLink;
}

/** The path of the phone sign-in QR code for `app` (absent: Whombat's `/auth/phone`). */
export function phoneSignInPath(app?: AppProduct | null): string {
  return APP_SIGN_IN_PATHS[appProductOf(app)].phone;
}

/**
 * The hosted app's paths each app opens, in the glob of Apple's `applinks` components (`*`: any characters). Android
 * App Links name the same paths in each app's intent filters. Home: its box pages (`/homebox` and `/homebox/<key>…`),
 * an invitation (`/home/join`) and its own sign-in callbacks. Whombat: everything it opened before, without Home's.
 */
export const APP_LINK_PATHS: Readonly<Record<AppProduct, readonly string[]>> = Object.freeze({
  whombat: Object.freeze([
    '/auth/verify',
    '/auth/phone',
    '/appliances/*',
    '/connect/*',
    '/invitations/accept',
    '/claim',
    '/pr/*',
    '/runs/*',
    '/automations/*',
    '/automation-runs/*',
    '/chat',
    '/feedback',
    '/work',
    '/automations',
    '/vault',
    '/log',
    '/*/pr/*',
    '/*/runs/*',
    '/*/automations/*',
    '/*/automation-runs/*',
    '/*/chat',
    '/*/feedback',
    '/*/work',
    '/*/automations',
    '/*/vault',
    '/*/log',
  ]),
  home: Object.freeze([
    '/homebox',
    '/homebox/*',
    '/home/join',
    APP_SIGN_IN_PATHS.home.magicLink,
    APP_SIGN_IN_PATHS.home.phone,
  ]),
});

/** Home first: its paths are the narrower ones, and an iPhone reads the entries in this order. */
const APP_ORDER: readonly AppProduct[] = ['home', 'whombat'];

/** Apple's component glob: `*` any run of characters (`/` too), `?` one, everything else itself. */
function globMatches(glob: string, path: string): boolean {
  let pattern = '^';
  for (const c of glob) {
    if (c === '*') pattern += '.*';
    else if (c === '?') pattern += '.';
    else pattern += c.replace(/[.+^${}()|[\]\\/-]/g, '\\$&');
  }
  return new RegExp(`${pattern}$`).test(path);
}

/**
 * Whether `app`'s links open `path` (a URL's path, without query or fragment), as an iPhone reads its `applinks`
 * components: the first that matches decides, and an excluded one says no.
 */
export function appOpensLinkPath(app: AppProduct, path: string): boolean {
  for (const component of appleLinkComponents(app)) {
    if (globMatches(component['/'], path)) return component.exclude !== true;
  }
  return false;
}

/** The app that opens `path` on the hosted app, or null when neither does (the browser shows it). */
export function appForLinkPath(path: string): AppProduct | null {
  return APP_ORDER.find((app) => appOpensLinkPath(app, path)) ?? null;
}

/* Association files ------------------------------------------------------------------------------------------- */

/** One Digital Asset Links statement (`/.well-known/assetlinks.json`). */
export interface AssetLinkStatement {
  readonly relation: readonly string[];
  readonly target: {
    readonly namespace: 'android_app';
    readonly package_name: string;
    readonly sha256_cert_fingerprints: readonly string[];
  };
}

export const ASSET_LINK_HANDLE_ALL_URLS = 'delegate_permission/common.handle_all_urls';
export const ASSET_LINK_GET_LOGIN_CREDS = 'delegate_permission/common.get_login_creds';

/** One `applinks` component: a path glob, or one excluded from the app. */
export interface AppleLinkComponent {
  readonly '/': string;
  readonly exclude?: true;
}

export interface AppleAppSiteAssociation {
  readonly applinks?: {
    readonly details: readonly {
      readonly appIDs: readonly string[];
      readonly components: readonly AppleLinkComponent[];
    }[];
  };
  readonly webcredentials: { readonly apps: readonly string[] };
}

/** Both apps, Whombat first: it was the only one, so older readers of `[0]` still find it. */
const APPS: readonly AppProduct[] = ['whombat', 'home'];

function assetLinks(relation: readonly string[]): readonly AssetLinkStatement[] {
  return Object.freeze(
    APPS.map((app) =>
      Object.freeze({
        relation: Object.freeze([...relation]),
        target: Object.freeze({
          namespace: 'android_app' as const,
          package_name: APP_IDENTITIES[app].androidPackage,
          sha256_cert_fingerprints: Object.freeze([ANDROID_RELEASE_CERT_SHA256]),
        }),
      }),
    ),
  );
}

/**
 * The components of `app`'s `applinks` entry: its own paths, and for Whombat first every Home path excluded, so a
 * Home link never opens Whombat, also where Home isn't installed (the browser opens it then).
 */
export function appleLinkComponents(app: AppProduct): readonly AppleLinkComponent[] {
  const others = app === 'whombat' ? APP_LINK_PATHS.home : [];
  return Object.freeze([
    ...others.map((path) => Object.freeze({ '/': path, exclude: true as const })),
    ...APP_LINK_PATHS[app].map((path) => Object.freeze({ '/': path })),
  ]);
}

/**
 * `https://app.whombat.com/.well-known/assetlinks.json`: both apps may open the hosted app's links (each its own
 * paths, in its intent filters) and use its passkeys. Signed with the release key only.
 */
export const HOSTED_ASSET_LINKS: readonly AssetLinkStatement[] = assetLinks([
  ASSET_LINK_HANDLE_ALL_URLS,
  ASSET_LINK_GET_LOGIN_CREDS,
]);

/**
 * `https://app.whombat.com/.well-known/apple-app-site-association`: Home's links first, then Whombat's without them,
 * and both apps may use the hosted app's passkeys.
 */
export const HOSTED_APPLE_APP_SITE_ASSOCIATION: AppleAppSiteAssociation = Object.freeze({
  applinks: Object.freeze({
    details: Object.freeze(
      APP_ORDER.map((app) =>
        Object.freeze({ appIDs: Object.freeze([appleAppId(app)]), components: appleLinkComponents(app) }),
      ),
    ),
  }),
  webcredentials: Object.freeze({ apps: Object.freeze(APPS.map(appleAppId)) }),
});

/**
 * `https://whombat.app/.well-known/assetlinks.json` (the own-address zone, your passkey's RP ID): both apps may use
 * your passkey. No links: nothing opens at the zone itself.
 */
export const ZONE_ASSET_LINKS: readonly AssetLinkStatement[] = assetLinks([ASSET_LINK_GET_LOGIN_CREDS]);

/** `https://whombat.app/.well-known/apple-app-site-association`: both iPhone apps may use your passkey; no links. */
export const ZONE_APPLE_APP_SITE_ASSOCIATION: AppleAppSiteAssociation = Object.freeze({
  webcredentials: Object.freeze({ apps: Object.freeze(APPS.map(appleAppId)) }),
});
