import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { buildNumberOfVersion } from '@whombat/client/managed';
import { brandColors } from '@whombat/tokens';
import type { AndroidConfig } from 'expo/config-plugins';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
type Config = {
  name: string;
  scheme: string;
  icon: string;
  locales: { en: string; nl: string };
  plugins: (string | [string, Record<string, unknown>])[];
  version: string;
  updates: Record<string, unknown>;
  android: {
    package: string;
    runtimeVersion?: string;
    adaptiveIcon: { backgroundColor: string };
    versionCode: number;
    intentFilters: {
      autoVerify: boolean;
      data: { path?: string; pathPrefix?: string; pathPattern?: string }[];
    }[];
  };
  ios: {
    buildNumber: string;
    bundleIdentifier: string;
    associatedDomains: string[];
    infoPlist: Record<string, unknown>;
    entitlements?: Record<string, unknown>;
  };
};
function readConfig(product?: string, ui?: string, runtime?: string): Config {
  const file = require.resolve('../../app.config.cjs');
  try {
    vi.stubEnv('EXPO_PUBLIC_WHOMBAT_PRODUCT', product);
    vi.stubEnv('EXPO_PUBLIC_WHOMBAT_UI_URL', ui);
    vi.stubEnv('WHOMBAT_ANDROID_RUNTIME', runtime);
    delete require.cache[file];
    return require(file);
  } finally {
    vi.unstubAllEnvs();
    delete require.cache[file];
  }
}

const config = readConfig();
const home = readConfig('home');
const variants = [
  {
    product: 'whombat',
    app: config,
    id: 'com.whombat.mobile',
    version: require('../../../web/package.json').version,
  },
  { product: 'home', app: home, id: 'com.whombat.home', version: require('../../home-version.json').version },
] as const;
const appleIds = variants.map(({ id }) => `4R8P9MTF9T.${id}`);
const assetLinks = require('../../../web/public/.well-known/assetlinks.json') as {
  relation: string[];
  target: { namespace: string; package_name: string; sha256_cert_fingerprints: string[] };
}[];
/** React Native's debug keystore: public, in every checkout, so the hosted UI must never vouch for it. */
const RN_DEBUG_KEY =
  'FA:C6:17:45:DC:09:03:78:6F:B9:ED:E6:2A:96:2B:39:9F:73:48:F0:BB:6F:89:9B:83:32:66:75:91:03:3B:9C';

// Expo reads an existing native project during introspection. Start from the templates even if a
// developer just built the other product. This also runs plugins Expo adds from package.json itself.
function nativeConfig(product: string) {
  const temp = mkdtempSync(resolve(tmpdir(), 'phone-config-'));
  const mobile = resolve(import.meta.dirname, '../..');
  const cwd = resolve(temp, 'mobile');
  try {
    mkdirSync(cwd);
    for (const path of [
      'app.config.cjs',
      'home-version.json',
      'package.json',
      'node_modules',
      'plugins',
      'modules',
      'locales',
      'assets',
      '../web',
    ]) {
      symlinkSync(resolve(mobile, path), resolve(cwd, path));
    }
    const result = execFileSync(
      process.execPath,
      [require.resolve('expo/bin/cli'), 'config', '--type', 'introspect', '--json'],
      {
        cwd,
        encoding: 'utf8',
        env: {
          ...process.env,
          EXPO_NO_TELEMETRY: '1',
          EXPO_NO_DOTENV: '1',
          EXPO_PUBLIC_WHOMBAT_PRODUCT: product,
          EXPO_PUBLIC_WHOMBAT_UI_URL: 'https://app.whombat.com',
          GOOGLE_SERVICES_JSON: '',
        },
      },
    );
    return JSON.parse(result)._internal.modResults as {
      ios: { infoPlist: Record<string, unknown>; entitlements: Record<string, unknown> };
      android: { manifest: AndroidConfig.Manifest.AndroidManifest };
    };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

describe.each(variants)('$product build', ({ product, app, id, version }) => {
  const isHome = product === 'home';
  it('uses burrow ink behind both Android launcher layers', () => {
    expect(app.android.adaptiveIcon.backgroundColor).toBe(brandColors.ink);
    expect(app.plugins).toContainEqual([
      './plugins/with-launcher-icon.cjs',
      expect.objectContaining({ background: brandColors.ink }),
    ]);
  });

  it('keeps the class that starts the app without a screen, which only Expo’s manifest names (AP-9412)', () => {
    const properties = app.plugins.find((p) => p[0] === 'expo-build-properties')?.[1] as {
      android: { extraProguardRules: string };
    };
    const core = require.resolve('expo-modules-core/package.json', { paths: [require.resolve('expo')] });
    const manifest = readFileSync(resolve(core, '../android/src/main/AndroidManifest.xml'), 'utf8');
    const loader = /AppLoader#react-native-headless"\s+android:value="([^"]+)"/.exec(manifest)?.[1];
    expect(loader).toBeTruthy();
    expect(properties.android.extraProguardRules).toBe(`-keep class ${loader} { <init>(); }`);
  });

  it('uses the same identity for push, Android, iOS and the matching widget group', async () => {
    try {
      vi.stubEnv('EXPO_PUBLIC_WHOMBAT_PRODUCT', product);
      vi.resetModules();
      const runtime = await import('../product');
      expect(runtime).toMatchObject({ PRODUCT: product, IS_HOME: isHome, APP_ID: id });
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
    expect(app.name).toBe(isHome ? 'Whombat Home' : 'Whombat');
    expect(app.scheme).toBe(isHome ? 'whombat-home' : 'whombat');
    expect(app.icon).toBe(isHome ? './assets/home-icon.png' : './assets/icon.png');
    expect(app.android.package).toBe(id);
    expect(app.ios.bundleIdentifier).toBe(id);
    expect(app.version).toBe(version);
    expect(app.android.versionCode).toBe(buildNumberOfVersion(version));
    expect(app.android.versionCode).toBeGreaterThan(1);
    expect(app.ios.buildNumber).toBe(String(app.android.versionCode));
    expect(app.plugins).toContainEqual([
      './modules/whombat-live/app.plugin.cjs',
      expect.objectContaining({
        product,
        iosAppGroup: `group.${id}`,
        iosStatusWidget: false,
      }),
    ]);
  });

  it('keeps Gradle and CocoaPods from linking the other app’s native modules on repeated prebuilds', async () => {
    type FileMod = (input: {
      modResults: { contents: string };
    }) => Promise<{ modResults: { contents: string } }>;
    const withProductModules = require('../../plugins/with-product-modules.cjs') as (
      config: object,
      options: { product: string },
    ) => { mods: { ios: { podfile: FileMod }; android: { settingsGradle: FileMod } } };
    const { mods } = withProductModules({}, { product });
    const excluded = JSON.stringify(
      isHome
        ? ['expo-share-intent']
        : ['expo-location', 'expo-task-manager', 'whombat-lan', 'whombat-battery', 'whombat-matter'],
    );
    const applyTwice = async (mod: FileMod, contents: string) => {
      const once = await mod({ modResults: { contents } });
      return (await mod(once)).modResults.contents;
    };
    expect(await applyTwice(mods.ios.podfile, '  use_expo_modules!')).toBe(
      `  use_expo_modules!(exclude: ${excluded})`,
    );
    expect(await applyTwice(mods.android.settingsGradle, 'expoAutolinking.useExpoModules()')).toBe(
      `expoAutolinking.exclude = ${excluded}\nexpoAutolinking.useExpoModules()`,
    );
  });

  it('generates only the permissions and link handlers this product uses', () => {
    const { ios, android } = nativeConfig(product);
    const words = (locale: 'en' | 'nl') =>
      require(resolve(import.meta.dirname, '../..', app.locales[locale])).ios as Record<string, string>;
    const en = words('en');
    const nl = words('nl');
    expect(Object.keys(nl).sort()).toEqual(Object.keys(en).sort());
    const productPermissions = isHome
      ? ['PhotoLibrary', 'LocationWhenInUse', 'LocationAlwaysAndWhenInUse', 'LocationAlways', 'Motion']
      : ['PhotoLibrary', 'PhotoLibraryAdd'];
    expect(Object.keys(en).sort()).toEqual(
      ['Camera', 'Microphone', 'LocalNetwork', ...productPermissions]
        .map((name) => `NS${name}UsageDescription`)
        .sort(),
    );
    for (const key of Object.keys(en)) expect(nl[key], key).toMatch(/\S/);
    expect(nl.NSMicrophoneUsageDescription).toContain(isHome ? 'Home-box' : 'spraaktypen');
    if (isHome) expect(en.NSMicrophoneUsageDescription).toContain('home network');
    expect(ios.infoPlist.UIBackgroundModes ?? []).not.toContain('audio');
    expect(
      Object.fromEntries(Object.entries(ios.infoPlist).filter(([key]) => key.endsWith('UsageDescription'))),
    ).toEqual(en);
    expect(ios.infoPlist.NSBonjourServices).toEqual(
      isHome ? ['_whombat-homebox._tcp', '_matter._tcp', '_matterc._udp', '_matterd._udp'] : undefined,
    );
    // The app's own Keychain group first, or iOS would save its keys where the Matter extension reads.
    expect(ios.entitlements['keychain-access-groups']).toEqual(
      isHome ? [`$(AppIdentifierPrefix)${id}`, `$(AppIdentifierPrefix)${id}.matter`] : undefined,
    );
    expect(ios.infoPlist.WhombatMatterKeychainGroup).toBe(
      isHome ? `$(AppIdentifierPrefix)${id}.matter` : undefined,
    );
    expect(ios.infoPlist.UIBackgroundModes ?? []).toEqual(
      isHome ? expect.arrayContaining(['location', 'fetch']) : [],
    );
    expect(ios.infoPlist.CFBundleURLTypes).toContainEqual({ CFBundleURLSchemes: [app.scheme, id] });
    expect(ios.entitlements['com.apple.developer.associated-domains']).toEqual(app.ios.associatedDomains);
    expect(ios.entitlements['com.apple.security.application-groups']).toBeUndefined();

    const { manifest } = android.manifest;
    const permissions = manifest['uses-permission'] ?? [];
    const granted = permissions.filter((p) => p.$['tools:node'] !== 'remove').map((p) => p.$['android:name']);
    expect(granted).toContain('android.permission.CAMERA');
    expect(granted).not.toContain('android.permission.READ_MEDIA_IMAGES');
    if (isHome) expect(granted).not.toContain('android.permission.READ_EXTERNAL_STORAGE');
    expect(granted).toContain('android.permission.RECORD_AUDIO');
    expect(granted).not.toContain('android.permission.FOREGROUND_SERVICE_MICROPHONE');
    for (const kind of ['COARSE', 'FINE', 'BACKGROUND']) {
      expect(granted.includes(`android.permission.ACCESS_${kind}_LOCATION`)).toBe(isHome);
    }
    expect(granted.includes('android.permission.FOREGROUND_SERVICE_LOCATION')).toBe(isHome);
    if (isHome) expect(granted).toContain('android.permission.FOREGROUND_SERVICE');
    const blocked = permissions.filter((p) => p.$['tools:node'] === 'remove').map((p) => p.$['android:name']);
    expect(blocked).not.toContain('android.permission.RECORD_AUDIO');
    expect(blocked).toEqual(
      expect.arrayContaining(
        isHome
          ? [
              'android.permission.POST_PROMOTED_NOTIFICATIONS',
              'android.permission.READ_EXTERNAL_STORAGE',
              'android.permission.WRITE_EXTERNAL_STORAGE',
            ]
          : [
              'android.permission.CHANGE_WIFI_MULTICAST_STATE',
              'android.permission.ACCESS_FINE_LOCATION',
              'android.permission.ACCESS_COARSE_LOCATION',
              'android.permission.ACCESS_BACKGROUND_LOCATION',
            ],
      ),
    );
    const filters =
      manifest.application?.[0]?.activity?.find((a) => a.$['android:name'] === '.MainActivity')?.[
        'intent-filter'
      ] ?? [];
    const verified = filters.filter((f) => f.$?.['android:autoVerify'] === 'true');
    expect(verified).toHaveLength(1);
    expect(verified[0]?.data?.map((d) => d.$)).toEqual(
      app.android.intentFilters[0]?.data.map((d) =>
        Object.fromEntries(Object.entries(d).map(([k, v]) => [`android:${k}`, v])),
      ),
    );
    const actions = filters.flatMap((f) => f.action?.map((a) => a.$['android:name']) ?? []);
    for (const action of ['SEND', 'SEND_MULTIPLE'])
      expect(actions.includes(`android.intent.action.${action}`)).toBe(!isHome);
  });

  it('keeps test origins separate from verified links and passkeys', () => {
    const dev = readConfig(product, 'https://dev.whombat.com,http://localhost:5180');
    expect(dev.ios.associatedDomains).toEqual([
      'applinks:dev.whombat.com',
      'webcredentials:dev.whombat.com',
      'webcredentials:whombat.app',
    ]);
    expect(dev.android.intentFilters.map((filter) => filter.autoVerify)).toEqual([true, false]);
    for (const data of dev.android.intentFilters[0]?.data ?? []) {
      expect(data).toMatchObject({ scheme: 'https', host: 'dev.whombat.com' });
    }
  });

  it('opens the same paths on both platforms and shares only credentials with the legacy site', async () => {
    const aasa = JSON.parse(
      readFileSync(require.resolve('../../../web/public/.well-known/apple-app-site-association'), 'utf8'),
    ) as {
      applinks: { details: { appIDs: string[]; components: { '/': string; exclude?: boolean }[] }[] };
      webcredentials: { apps: string[] };
    };
    expect(aasa.webcredentials.apps.toSorted()).toEqual(appleIds.toSorted());
    expect(aasa.applinks.details).toHaveLength(2);
    const detail = aasa.applinks.details.find((d) => d.appIDs.includes(`4R8P9MTF9T.${id}`));
    expect(detail?.appIDs).toEqual([`4R8P9MTF9T.${id}`]);
    const android = app.android.intentFilters
      .flatMap((f) => f.data)
      .map(
        (d) => d.path ?? (d.pathPrefix ? `${d.pathPrefix}*` : (d.pathPattern ?? '').replaceAll('.*', '*')),
      );
    expect(
      detail?.components
        .filter((c) => !c.exclude)
        .map((c) => c['/'])
        .sort(),
    ).toEqual(android.toSorted());
    if (isHome)
      expect(android).toEqual([
        '/home/auth/verify',
        '/home/auth/phone',
        '/home/join',
        '/homebox',
        '/homebox/*',
      ]);

    const { PERSONAL_PASSKEY_APPLE_ASSOCIATION, PERSONAL_PASSKEY_ASSET_LINKS, PERSONAL_PASSKEY_RP_ID } =
      await import('@whombat/protocol/session');
    expect(app.ios.associatedDomains).toEqual([
      'applinks:app.whombat.com',
      'webcredentials:app.whombat.com',
      `webcredentials:${PERSONAL_PASSKEY_RP_ID}`,
    ]);
    expect(PERSONAL_PASSKEY_APPLE_ASSOCIATION.webcredentials.apps.toSorted()).toEqual(appleIds.toSorted());
    const hosted = assetLinks.find((link) => link.target.package_name === id);
    expect(assetLinks).toHaveLength(2);
    expect(hosted?.relation).toEqual([
      'delegate_permission/common.handle_all_urls',
      'delegate_permission/common.get_login_creds',
    ]);
    expect(hosted?.target.namespace).toBe('android_app');
    const fingerprints = hosted?.target.sha256_cert_fingerprints ?? [];
    expect(fingerprints.length).toBeGreaterThan(0);
    expect(fingerprints).toEqual(assetLinks[0]?.target.sha256_cert_fingerprints);
    for (const fp of fingerprints) {
      expect(fp).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
      expect(fp).not.toBe(RN_DEBUG_KEY);
    }
    expect(PERSONAL_PASSKEY_ASSET_LINKS).toHaveLength(2);
    expect(PERSONAL_PASSKEY_ASSET_LINKS).toContainEqual({
      target: hosted?.target,
      relation: ['delegate_permission/common.get_login_creds'],
    });
  });
});

describe('the Android passkey origin (PK-02)', () => {
  it('is the release key the UI vouches for: what the Whombat and control accept', async () => {
    const { PASSKEY_ANDROID_ORIGINS } = await import('@whombat/protocol/session');
    const fp = assetLinks[0]?.target.sha256_cert_fingerprints[0] ?? '';
    const bytes = Buffer.from(fp.replaceAll(':', ''), 'hex');
    expect(PASSKEY_ANDROID_ORIGINS).toEqual([`android:apk-key-hash:${bytes.toString('base64url')}`]);
  });
});

describe('Android app links of burrow pages (AP-367, AP-709)', () => {
  it('leaves Home links to Home, including automation pages with the same suffix as a burrow page', () => {
    const handles = (app: Config, path: string) =>
      app.android.intentFilters.some((f) =>
        f.data.some((d) => {
          if (d.pathPrefix) return path.startsWith(d.pathPrefix);
          if (!d.pathPattern) return d.path === path;
          // Android PatternMatcher.matchGlobPattern stops at the first slash after the slug.
          // It never backtracks to a later slash as a regular expression would.
          const tail = d.pathPattern.slice('/.*/'.length);
          expect(d.pathPattern).toMatch(/^\/\.\*\/[a-z-]+(?:\/\.\*)?$/);
          const end = path.indexOf('/', 1);
          if (end === -1) return false;
          const under = path.slice(end + 1);
          return tail.endsWith('/.*') ? under.startsWith(tail.slice(0, -2)) : under === tail;
        }),
      );
    const pages = ['/automations', '/automations/new', '/automations/hr_123', '/automations/hr_123/edit'];
    for (const path of pages) {
      expect(handles(config, `/burrow-hq${path}`)).toBe(true);
      expect(handles(home, `/burrow-hq${path}`)).toBe(false);
    }
    const box = '/homebox/12D3KooWQ9bS5mVd4yTtKX3hZJvnU6b1mRk8pEwzFq2cN7oAxGhL';
    for (const path of [
      '/home/auth/verify',
      '/home/auth/phone',
      '/home/join',
      '/homebox',
      '/homebox/add',
      box,
      `${box}/wall`,
      ...pages.map((page) => box + page),
    ]) {
      expect(handles(home, path), path).toBe(true);
      expect(handles(config, path), path).toBe(false);
    }
  });

  it('open the pages the phone has a screen for, in both forms, and nothing outside the burrow app', async () => {
    const { isBurrowRoutePath } = await import('@whombat/client');
    const { appScreenUrlForPath } = await import('../navigation/routes');
    const data = config.android.intentFilters.flatMap((f) => f.data);
    // The hosted UI's own pages, and a provider's answer to a sign-in the phone started (`/connect/`, AP-2905).
    const own = ['/auth/verify', '/auth/phone', '/appliances/', '/invitations/accept', '/claim', '/connect/'];
    expect(data.some((d) => d.pathPrefix === '/connect/')).toBe(true);
    const pages = data.map((d) => d.path ?? d.pathPrefix).filter((p): p is string => !!p && !own.includes(p));
    // The person's rooms with the agent, no channels, DMs or agents' pages (one-agent.md AP-4962).
    expect([...new Set(pages)]).toEqual([
      '/pr/',
      '/runs/',
      '/automations/',
      '/automation-runs/',
      '/chat',
      '/feedback',
      '/work',
      '/automations',
      '/vault',
      '/log',
    ]);
    const sample = (p: string) => (p.endsWith('/') ? `${p}12` : p);
    for (const p of pages) {
      expect(isBurrowRoutePath(sample(p))).toBe(true);
      expect(appScreenUrlForPath(sample(p))).not.toBeNull();
    }
    // The old form (`/<burrow>/chat`): Android's simple glob, `.*` standing for the burrow's slug.
    const patterns = [...new Set(data.flatMap((d) => (d.pathPattern ? [d.pathPattern] : [])))];
    expect(patterns).toHaveLength(10);
    for (const pattern of patterns) {
      const path = sample(pattern.replace('/.*/', '/burrow-hq/').replace(/\.\*$/, ''));
      expect(appScreenUrlForPath(path)).not.toBeNull();
    }
  });
});

describe('plain sockets to the box itself (AP-5377)', () => {
  it('allows cleartext with the system trust anchors only, names ts.net, and is wired into the app', async () => {
    const plugin = require('../../plugins/with-direct-cleartext.cjs') as {
      NETWORK_SECURITY_CONFIG: string;
      setNetworkSecurityConfig: (m: unknown) => {
        manifest: { application: { $: Record<string, string> }[] };
      };
    };
    const xml = plugin.NETWORK_SECURITY_CONFIG;
    expect(xml).toMatch(/<base-config cleartextTrafficPermitted="true">/);
    expect(xml).toMatch(/<certificates src="system" \/>/);
    expect(xml).not.toMatch(/src="user"/);
    expect(xml).toMatch(/<domain includeSubdomains="true">ts\.net<\/domain>/);
    const manifest = plugin.setNetworkSecurityConfig({
      manifest: { $: {}, application: [{ $: { 'android:name': '.MainApplication' } }] },
    });
    expect(manifest.manifest.application[0]?.$['android:networkSecurityConfig']).toBe(
      '@xml/network_security_config',
    );
    expect(config.plugins).toContain('./plugins/with-direct-cleartext.cjs');
  });
});

describe('libraries that others bring along', () => {
  it('get a lowest version in the app’s Gradle file, once, and is wired into both apps', async () => {
    const plugin = require('../../plugins/with-secure-libraries.cjs') as (config: object) => {
      mods: { android: { appBuildGradle: (c: object) => Promise<{ modResults: { contents: string } }> } };
    };
    const { mods } = plugin({ name: 'x', slug: 'x' });
    const run = async (contents: string) =>
      (
        await mods.android.appBuildGradle({
          modResults: { contents, language: 'groovy' },
          modRequest: { nextMod: (c: object) => c },
        })
      ).modResults.contents;
    const once = await run('android {}\n');
    expect(once).toMatch(/constraints \{\s+implementation\("com\.google\.guava:guava:33\.7\.2-android"\)/);
    expect(await run(once)).toBe(once);
    for (const product of ['whombat', 'home'])
      expect(readConfig(product).plugins).toContain('./plugins/with-secure-libraries.cjs');
  });
});

describe('the iPhone App Group flag for the Share Extension and home-screen widget', () => {
  it('keeps both gated off together until Apple has group.com.whombat.mobile registered', () => {
    const plugins: unknown[] = config.plugins;
    const share = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-share-intent') as
      | [string, { disableIOS?: boolean }]
      | undefined;
    const live = plugins.find((p) => Array.isArray(p) && p[0] === './modules/whombat-live/app.plugin.cjs') as
      | [string, { iosStatusWidget?: boolean; iosAppGroup?: string }]
      | undefined;
    expect(share?.[1]?.disableIOS).toBe(true);
    expect(live?.[1]?.iosStatusWidget).toBe(false);
    expect(live?.[1]?.iosAppGroup).toBe('group.com.whombat.mobile');
    // whombat-live runs after expo-share-intent so the App Group entitlement deduplicates when both turn on.
    expect(plugins.indexOf(live)).toBeGreaterThan(plugins.indexOf(share));
    // Privacy manifest entry for App Group UserDefaults (`1C8F.1`) stays gated on the same flag.
    expect((config.ios as { privacyManifests?: unknown }).privacyManifests).toBeUndefined();
    const rawConfig = readFileSync(require.resolve('../../app.config.cjs'), 'utf8');
    expect(rawConfig).toContain("'1C8F.1'");
  });
});

describe('Home or Away and live location from the phone', () => {
  it('asks in the app’s words and supports background location with an Android foreground service', () => {
    const { plugins, ios } = home;
    const words = require('../../locales/home-en.json').ios as Record<string, string>;
    const location = plugins.find((p) => Array.isArray(p) && p[0] === 'expo-location');
    expect(location?.[1]).toEqual({
      locationWhenInUsePermission: words.NSLocationWhenInUseUsageDescription,
      locationAlwaysAndWhenInUsePermission: words.NSLocationAlwaysAndWhenInUseUsageDescription,
      locationAlwaysPermission: words.NSLocationAlwaysAndWhenInUseUsageDescription,
      // Nothing reads motion, but Apple refuses the app without a motion text: ours says so.
      motionUsagePermission: words.NSMotionUsageDescription,
      isIosBackgroundLocationEnabled: true,
      isAndroidBackgroundLocationEnabled: true,
      isAndroidForegroundServiceEnabled: true,
    });
    expect(ios.infoPlist.NSMotionUsageDescription).toBe(words.NSMotionUsageDescription);
    // No background renewal task and no time-sensitive pushes come with it.
    const names = plugins.map((p) => (Array.isArray(p) ? p[0] : p));
    expect(names).not.toContain('expo-background-task');
    expect(ios.entitlements?.['com.apple.developer.usernotifications.time-sensitive']).toBeUndefined();
  });
});

describe('small updates', () => {
  it('only a published Android build takes them: signed, for its own app and never by itself', () => {
    for (const { product, app } of variants) {
      expect(app.updates).toEqual({ enabled: false });
      expect(app.android.runtimeVersion).toBeUndefined();
      const published = readConfig(product, undefined, `${product}-a`);
      expect(published.android.runtimeVersion).toBe(`${product}-a`);
      expect(published.updates).toMatchObject({
        url: `https://api.whombat.com/v1/downloads/android-small?app=${product}`,
        checkAutomatically: 'NEVER',
        codeSigningCertificate: './certs/small-updates.pem',
        codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
      });
    }
  });

  it('the iPhone apps have no updater', () => {
    const { ios } = require('../../package.json').expo.autolinking;
    expect(ios.exclude).toContain('expo-updates');
  });
});
