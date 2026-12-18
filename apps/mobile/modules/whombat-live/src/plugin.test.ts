import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const ROOT = join(__dirname, '..');

type Product = 'whombat' | 'home';
interface PluginProps {
  product?: Product | string;
  iosStatusWidget?: boolean;
  iosAppGroup?: string;
}
type Mod = (c: Record<string, unknown>) => Promise<Record<string, unknown>>;

const plugin = require('../app.plugin.cjs') as ((
  config: Record<string, unknown>,
  props?: PluginProps,
) => { mods?: { ios?: Record<string, Mod>; android?: Record<string, Mod> } }) & {
  productOf(props: PluginProps, env: Record<string, string | undefined>): Product;
  ANDROID_PRODUCT_META: string;
  PRODUCT_INFO_KEY: string;
};

/** Each app as app.config makes it: its name, scheme and store identity. */
const APPS: Record<Product, Record<string, unknown>> = {
  whombat: {
    name: 'Whombat',
    slug: 'whombat',
    scheme: 'whombat',
    version: '3.0.0',
    android: { package: 'com.whombat.mobile' },
    ios: { bundleIdentifier: 'com.whombat.mobile', buildNumber: '3000000' },
  },
  home: {
    name: 'Whombat Home',
    slug: 'whombat-home',
    scheme: 'whombat-home',
    version: '1.0.0',
    android: { package: 'com.whombat.home' },
    ios: { bundleIdentifier: 'com.whombat.home', buildNumber: '1000000' },
  },
};

interface MockXcodeProject {
  hash: { project: { objects: Record<string, Record<string, unknown>> } };
  phases: { files: string[]; type: string; name: string }[];
  groups: { files: string[]; name: string }[];
  buildSettings: Record<string, unknown>;
  targets: { name: string; bundleId: string }[];
  pbxTargetByName(name: string): unknown;
  addTarget(name: string, type: string, subfolder: string, bundleId: string): unknown;
  addPbxGroup(files: string[], name: string, path: string): { uuid: string };
  getFirstProject(): { firstProject: { mainGroup: string } };
  addToPbxGroup(uuid: string, parent: string): void;
  addBuildPhase(files: string[], type: string, name: string, targetUuid: string): void;
  hasFile(path: string): boolean;
  pbxXCConfigurationList(): Record<string, { buildConfigurations: { value: string }[] }>;
  pbxXCBuildConfigurationSection(): Record<string, { buildSettings: Record<string, unknown> }>;
}

/** Enough of the `xcode` package's project for the plugin: one target, its groups, phases and build settings. */
function createMockXcodeProject(): MockXcodeProject {
  const buildSettings: Record<string, unknown> = {};
  const phases: MockXcodeProject['phases'] = [];
  const groups: MockXcodeProject['groups'] = [];
  const targets: MockXcodeProject['targets'] = [];
  return {
    hash: { project: { objects: {} } },
    phases,
    groups,
    buildSettings,
    targets,
    pbxTargetByName: (name) =>
      targets.some((t) => t.name === name) ? { buildConfigurationList: 'cfg-list' } : null,
    addTarget(name, _type, _subfolder, bundleId) {
      targets.push({ name, bundleId });
      return { uuid: 'target-uuid', pbxNativeTarget: { buildConfigurationList: 'cfg-list' } };
    },
    addPbxGroup(files, name) {
      groups.push({ files, name });
      return { uuid: 'group-uuid' };
    },
    getFirstProject: () => ({ firstProject: { mainGroup: 'main-group' } }),
    addToPbxGroup() {},
    addBuildPhase(files, type, name) {
      phases.push({ files, type, name });
    },
    hasFile: (path) => groups.some((g) => g.files.includes(path)),
    pbxXCConfigurationList: () => ({ 'cfg-list': { buildConfigurations: [{ value: 'cfg-release' }] } }),
    pbxXCBuildConfigurationSection: () => ({ 'cfg-release': { buildSettings } }),
  };
}

/** An element of the manifest as xml2js reads it: attributes in `$`, children by tag name. */
interface Xml {
  $: Record<string, string>;
  [child: string]: unknown;
}
interface Receiver extends Xml {
  'intent-filter': { action: Xml[] }[];
  'meta-data': Xml[];
}
interface Manifest extends Xml {
  'uses-permission': Xml[];
  queries?: { intent?: { action?: Xml[]; [child: string]: unknown }[] }[];
  application: { $: Record<string, string>; 'meta-data'?: Xml[]; receiver?: Receiver[] }[];
}

/** A prebuilt app manifest before this plugin: the main application, and what other plugins put there. */
function baseManifest(): { manifest: Manifest } {
  return {
    manifest: {
      $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
      'uses-permission': [{ $: { 'android:name': 'android.permission.INTERNET' } }],
      queries: [
        {
          intent: [
            {
              action: [{ $: { 'android:name': 'android.intent.action.VIEW' } }],
              data: [{ $: { 'android:scheme': 'https' } }],
            },
          ],
        },
      ],
      application: [{ $: { 'android:name': '.MainApplication' } }],
    },
  };
}

async function runPlugin(
  product: Product,
  props: PluginProps = {},
  options: { existingXcode?: MockXcodeProject; config?: Record<string, unknown> } = {},
) {
  const app = { ...APPS[product], ...options.config };
  const dir = mkdtempSync(join(tmpdir(), 'whombat-live-plugin-'));
  try {
    const mods = plugin({ ...app }, { product, ...props }).mods ?? {};
    const ios = mods.ios ?? {};
    const call = (mod: Mod | undefined, modResults: unknown, modRequest: Record<string, unknown> = {}) =>
      mod ? mod({ ...app, modResults, modRequest }) : Promise.resolve(null);

    const manifest = baseManifest();
    await call(mods.android?.manifest, manifest);

    const infoPlist: Record<string, unknown> = { NSSupportsLiveActivities: true };
    await call(ios.infoPlist, infoPlist);

    // As the share extension's plugin leaves it once the App Group is on.
    const entitlements: Record<string, unknown> = {
      'com.apple.security.application-groups': [
        product === 'home' ? 'group.com.whombat.home' : 'group.com.whombat.mobile',
      ],
    };
    const hadEntitlementsMod = typeof ios.entitlements === 'function';
    await call(ios.entitlements, entitlements);

    await call(ios.dangerous, {}, { platformProjectRoot: dir });

    const xcode = options.existingXcode ?? createMockXcodeProject();
    await call(ios.xcodeproj, xcode);

    const widgetDirs = readdirSync(dir);
    const widgetFiles = Object.fromEntries(widgetDirs.map((d) => [d, readdirSync(join(dir, d)).sort()]));
    // What the extension's folder holds, read before the folder goes.
    const contents = new Map(
      Object.entries(widgetFiles).flatMap(([d, files]) =>
        files.map((f) => [`${d}/${f}`, readFileSync(join(dir, d, f), 'utf8')] as const),
      ),
    );
    const read = (target: string, file: string) => contents.get(`${target}/${file}`) ?? null;
    return {
      manifest: manifest.manifest,
      infoPlist,
      hadEntitlementsMod,
      entitlements,
      xcode,
      widgetDirs,
      widgetFiles,
      read,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const sourcesPhase = (xcode: MockXcodeProject) => xcode.phases.find((p) => p.type === 'PBXSourcesBuildPhase');
const resourcesPhase = (xcode: MockXcodeProject) =>
  xcode.phases.find((p) => p.type === 'PBXResourcesBuildPhase');
const receivers = (m: Manifest) => (m.application[0]?.receiver ?? []).map((r) => r.$['android:name']);
const meta = (m: Manifest) =>
  Object.fromEntries(
    (m.application[0]?.['meta-data'] ?? []).map((x) => [x.$['android:name'], x.$['android:value']]),
  );
const permission = (m: Manifest, name: string) =>
  m['uses-permission'].filter((p) => p.$['android:name'] === name);
const queryActions = (m: Manifest) =>
  (m.queries ?? []).flatMap((q) =>
    (q.intent ?? []).flatMap((i) => (i.action ?? []).map((a) => a.$['android:name'])),
  );

describe('which app the plugin builds', () => {
  it('takes the product option, else EXPO_PUBLIC_WHOMBAT_PRODUCT=home, else Whombat', () => {
    expect(plugin.productOf({ product: 'home' }, {})).toBe('home');
    expect(plugin.productOf({ product: 'whombat' }, { EXPO_PUBLIC_WHOMBAT_PRODUCT: 'home' })).toBe('whombat');
    expect(plugin.productOf({}, { EXPO_PUBLIC_WHOMBAT_PRODUCT: 'home' })).toBe('home');
    expect(plugin.productOf({}, { EXPO_PUBLIC_WHOMBAT_PRODUCT: 'whombat' })).toBe('whombat');
    expect(plugin.productOf({}, { EXPO_PUBLIC_WHOMBAT_PRODUCT: 'Home' })).toBe('whombat');
    expect(plugin.productOf({}, {})).toBe('whombat');
    expect(() => plugin.productOf({ product: 'house' }, {})).toThrow(/'home' or 'whombat'/);
  });

  it('refuses to make an app open the other app’s links or carry its identity', async () => {
    await expect(runPlugin('home', {}, { config: { scheme: 'whombat' } })).rejects.toThrow(/whombat-home/);
    await expect(runPlugin('home', {}, { config: { scheme: ['whombat-home', 'whombat'] } })).rejects.toThrow(
      /must not open/,
    );
    await expect(runPlugin('whombat', {}, { config: { scheme: undefined } })).rejects.toThrow(/scheme/);
    await expect(
      runPlugin('home', {}, { config: { android: { package: 'com.whombat.mobile' } } }),
    ).rejects.toThrow(/install over/);
    await expect(
      runPlugin('home', {}, { config: { ios: { bundleIdentifier: 'com.whombat.mobile' } } }),
    ).rejects.toThrow(/install over/);
    await expect(
      runPlugin('whombat', {}, { config: { ios: { bundleIdentifier: 'com.whombat.home' } } }),
    ).rejects.toThrow(/install over/);
  });

  it('keeps each app’s App Group its own', async () => {
    await expect(
      runPlugin('home', { iosStatusWidget: true, iosAppGroup: 'group.com.whombat.mobile' }),
    ).rejects.toThrow(/own storage/);
    // While the App Group is off it isn't used, so app.config's shared constant does no harm.
    await expect(runPlugin('home', { iosAppGroup: 'group.com.whombat.mobile' })).resolves.toBeDefined();
  });
});

describe('Android: each app registers only its own extensions', () => {
  it('gives Whombat the status widget and Live Updates, and names the product', async () => {
    const { manifest } = await runPlugin('whombat');
    expect(meta(manifest)[plugin.ANDROID_PRODUCT_META]).toBe('whombat');
    expect(receivers(manifest)).toEqual(['com.whombat.live.WhombatStatusWidgetProvider']);
    const status = manifest.application[0]?.receiver?.[0];
    expect(status?.['meta-data'][0]?.$['android:resource']).toBe('@xml/whombat_status_widget_info');
    expect(status?.$['android:exported']).toBe('true');
    expect(permission(manifest, 'android.permission.POST_PROMOTED_NOTIFICATIONS')).toEqual([
      { $: { 'android:name': 'android.permission.POST_PROMOTED_NOTIFICATIONS' } },
    ]);
    expect(queryActions(manifest)).toEqual([
      'android.intent.action.VIEW',
      'android.settings.APP_NOTIFICATION_PROMOTION_SETTINGS',
    ]);
  });

  it('gives Whombat Home the Home widget only, without Live Updates', async () => {
    const { manifest } = await runPlugin('home');
    expect(meta(manifest)[plugin.ANDROID_PRODUCT_META]).toBe('home');
    expect(receivers(manifest)).toEqual(['com.whombat.live.WhombatHomeWidgetProvider']);
    const home = manifest.application[0]?.receiver?.[0];
    expect(home?.['meta-data'][0]?.$['android:resource']).toBe('@xml/whombat_home_widget_info');
    // Removed from the merged manifest even if a library asks for it.
    expect(permission(manifest, 'android.permission.POST_PROMOTED_NOTIFICATIONS')).toEqual([
      { $: { 'android:name': 'android.permission.POST_PROMOTED_NOTIFICATIONS', 'tools:node': 'remove' } },
    ]);
    expect(manifest.$['xmlns:tools']).toBe('http://schemas.android.com/tools');
    expect(queryActions(manifest)).toEqual(['android.intent.action.VIEW']);
  });

  it('leaves the module’s own manifest with only what both apps need', () => {
    const xml = readFileSync(join(ROOT, 'android/src/main/AndroidManifest.xml'), 'utf8');
    expect(xml).toContain('com.whombat.live.WhombatMessagingService');
    expect(xml).toContain('android.permission.POST_NOTIFICATIONS');
    for (const own of [
      'WidgetProvider',
      'POST_PROMOTED_NOTIFICATIONS',
      'APP_NOTIFICATION_PROMOTION_SETTINGS',
    ]) {
      expect(xml).not.toContain(own);
    }
  });

  it('stays the same when run again', async () => {
    const plugged = plugin({ ...APPS.whombat }, { product: 'whombat' }).mods?.android?.manifest;
    const manifest = baseManifest();
    await plugged?.({ ...APPS.whombat, modResults: manifest, modRequest: {} });
    const once = JSON.stringify(manifest);
    await plugged?.({ ...APPS.whombat, modResults: manifest, modRequest: {} });
    expect(JSON.stringify(manifest)).toBe(once);
  });
});

describe('iOS: each app registers only its own extensions', () => {
  it('keeps Whombat’s build unchanged with iosStatusWidget off (live activities, no App Group or status widget)', async () => {
    const out = await runPlugin('whombat', {
      iosStatusWidget: false,
      iosAppGroup: 'group.com.whombat.mobile',
    });
    expect(out.infoPlist.NSSupportsLiveActivities).toBe(true);
    expect(out.infoPlist[plugin.PRODUCT_INFO_KEY]).toBe('whombat');
    expect(out.infoPlist.WhombatStatusWidgetAppGroup).toBeUndefined();
    expect(out.hadEntitlementsMod).toBe(false);
    expect(out.widgetFiles).toEqual({
      WhombatLiveWidget: [
        'Info.plist',
        'WhombatLiveAttributes.swift',
        'WhombatLiveShared.swift',
        'WhombatLiveWidget.swift',
        'WidgetDesign.swift',
      ],
    });
    expect(out.read('WhombatLiveWidget', 'Info.plist')).not.toContain('WhombatStatusWidgetAppGroup');
    expect(out.read('WhombatLiveWidget', 'Info.plist')).toContain('<string>whombat</string>');
    expect(sourcesPhase(out.xcode)?.files).toEqual([
      'WhombatLiveWidget/WhombatLiveWidget.swift',
      'WhombatLiveWidget/WhombatLiveAttributes.swift',
      'WhombatLiveWidget/WhombatLiveShared.swift',
      'WhombatLiveWidget/WidgetDesign.swift',
    ]);
    expect(out.xcode.targets).toEqual([
      { name: 'WhombatLiveWidget', bundleId: 'com.whombat.mobile.WhombatLiveWidget' },
    ]);
    expect(out.xcode.buildSettings.CODE_SIGN_ENTITLEMENTS).toBeUndefined();
    expect(out.xcode.buildSettings.SWIFT_ACTIVE_COMPILATION_CONDITIONS).toBeUndefined();
  });

  it('adds Whombat’s App Group, status widget, privacy manifest and build flag when iosStatusWidget is on', async () => {
    const out = await runPlugin('whombat', {
      iosStatusWidget: true,
      iosAppGroup: 'group.com.whombat.mobile',
    });
    expect(out.infoPlist.WhombatStatusWidgetAppGroup).toBe('group.com.whombat.mobile');
    expect(out.hadEntitlementsMod).toBe(true);
    // Deduplicated even when the share extension already added the same group.
    expect(out.entitlements['com.apple.security.application-groups']).toEqual(['group.com.whombat.mobile']);
    const files = out.widgetFiles.WhombatLiveWidget;
    expect(files).toContain('WhombatStatusWidget.swift');
    expect(files).not.toContain('WhombatHomeWidget.swift');
    expect(files).toContain('PrivacyInfo.xcprivacy');
    expect(readFileSync(join(ROOT, 'ios/widget/PrivacyInfo.xcprivacy'), 'utf8')).toContain('1C8F.1');
    expect(out.read('WhombatLiveWidget', 'WhombatLiveWidget.entitlements')).toContain(
      'group.com.whombat.mobile',
    );
    expect(out.read('WhombatLiveWidget', 'Info.plist')).toContain('WhombatStatusWidgetAppGroup');
    expect(sourcesPhase(out.xcode)?.files).toContain('WhombatLiveWidget/WhombatStatusWidget.swift');
    expect(sourcesPhase(out.xcode)?.files).not.toContain('WhombatLiveWidget/WhombatHomeWidget.swift');
    expect(resourcesPhase(out.xcode)?.files).toContain('WhombatLiveWidget/PrivacyInfo.xcprivacy');
    // Target-prefixed paths keep PrivacyInfo.xcprivacy distinct from ShareExtension's own manifest.
    expect(out.xcode.groups[0]?.files).toContain('WhombatLiveWidget/PrivacyInfo.xcprivacy');
    expect(out.xcode.groups[0]?.files).not.toContain('PrivacyInfo.xcprivacy');
    expect(out.xcode.buildSettings.CODE_SIGN_ENTITLEMENTS).toBe(
      'WhombatLiveWidget/WhombatLiveWidget.entitlements',
    );
    expect(String(out.xcode.buildSettings.SWIFT_ACTIVE_COMPILATION_CONDITIONS)).toContain(
      'WHOMBAT_STATUS_WIDGET',
    );
  });

  it('gives Whombat Home no live activities and no extension while its App Group is off', async () => {
    const out = await runPlugin('home');
    expect(out.infoPlist[plugin.PRODUCT_INFO_KEY]).toBe('home');
    expect(out.infoPlist.NSSupportsLiveActivities).toBeUndefined();
    expect(out.infoPlist.NSSupportsLiveActivitiesFrequentUpdates).toBeUndefined();
    expect(out.infoPlist.WhombatStatusWidgetAppGroup).toBeUndefined();
    expect(out.hadEntitlementsMod).toBe(false);
    expect(out.widgetDirs).toEqual([]);
    expect(out.xcode.targets).toEqual([]);
  });

  it('gives Whombat Home its own widget extension with the Home widget only once its App Group is on', async () => {
    const out = await runPlugin('home', { iosStatusWidget: true });
    expect(out.infoPlist.WhombatStatusWidgetAppGroup).toBe('group.com.whombat.home');
    expect(out.entitlements['com.apple.security.application-groups']).toEqual(['group.com.whombat.home']);
    expect(out.widgetFiles).toEqual({
      WhombatHomeWidgets: [
        'Info.plist',
        'PrivacyInfo.xcprivacy',
        'WhombatHomeWidget.swift',
        'WhombatHomeWidgetBundle.swift',
        'WhombatHomeWidgets.entitlements',
        'WhombatLiveShared.swift',
        'WidgetDesign.swift',
      ],
    });
    const info = out.read('WhombatHomeWidgets', 'Info.plist') ?? '';
    expect(info).toContain('<string>Whombat Home</string>');
    expect(info).toContain('<string>home</string>');
    expect(info).toContain('group.com.whombat.home');
    expect(out.read('WhombatHomeWidgets', 'WhombatHomeWidgets.entitlements')).toContain(
      'group.com.whombat.home',
    );
    expect(out.xcode.targets).toEqual([
      { name: 'WhombatHomeWidgets', bundleId: 'com.whombat.home.WhombatHomeWidgets' },
    ]);
    expect(sourcesPhase(out.xcode)?.files).toEqual([
      'WhombatHomeWidgets/WhombatHomeWidgetBundle.swift',
      'WhombatHomeWidgets/WhombatHomeWidget.swift',
      'WhombatHomeWidgets/WhombatLiveShared.swift',
      'WhombatHomeWidgets/WidgetDesign.swift',
    ]);
    expect(out.xcode.buildSettings.CODE_SIGN_ENTITLEMENTS).toBe(
      'WhombatHomeWidgets/WhombatHomeWidgets.entitlements',
    );
    expect(out.xcode.buildSettings.SWIFT_ACTIVE_COMPILATION_CONDITIONS).toBeUndefined();
  });

  it('gives each widget extension exactly one entry point, with only its own widgets', () => {
    const swift = (file: string) => readFileSync(join(ROOT, 'ios/widget', file), 'utf8');
    const whombat = swift('WhombatLiveWidget.swift');
    const home = swift('WhombatHomeWidgetBundle.swift');
    for (const bundle of [whombat, home]) expect(bundle.match(/@main/g)).toHaveLength(1);
    expect(whombat).toContain('WhombatLiveActivityWidget()');
    expect(whombat).toContain('WhombatStatusWidget()');
    expect(whombat).not.toContain('WhombatHomeWidget()');
    expect(home).toContain('WhombatHomeWidget()');
    expect(home).not.toMatch(/WhombatLiveActivityWidget\(\)|WhombatStatusWidget\(\)/);
    // Nothing a widget opens is another app's: links are built from the app's own scheme.
    for (const file of ['WhombatHomeWidget.swift', 'WhombatStatusWidget.swift', 'WhombatLiveWidget.swift']) {
      expect(swift(file)).not.toContain('"whombat://');
    }
    expect(readFileSync(join(ROOT, 'ios/WhombatLiveAttributes.swift'), 'utf8')).not.toContain('"whombat://');
  });

  it('stays idempotent when iosStatusWidget matches the existing target and refuses incremental flips', async () => {
    const group = { iosAppGroup: 'group.com.whombat.mobile' };
    // Made with iosStatusWidget off: running it off again succeeds, turning it on asks for a clean prebuild.
    const off = await runPlugin('whombat', { iosStatusWidget: false, ...group });
    await expect(
      runPlugin('whombat', { iosStatusWidget: false, ...group }, { existingXcode: off.xcode }),
    ).resolves.toBeDefined();
    await expect(
      runPlugin('whombat', { iosStatusWidget: true, ...group }, { existingXcode: off.xcode }),
    ).rejects.toThrow(/expo prebuild --clean/);

    // Made with iosStatusWidget on: running it on again succeeds, turning it off asks for a clean prebuild.
    const on = await runPlugin('whombat', { iosStatusWidget: true, ...group });
    await expect(
      runPlugin('whombat', { iosStatusWidget: true, ...group }, { existingXcode: on.xcode }),
    ).resolves.toBeDefined();
    await expect(
      runPlugin('whombat', { iosStatusWidget: false, ...group }, { existingXcode: on.xcode }),
    ).rejects.toThrow(/expo prebuild --clean/);

    // Whombat Home's extension exists only with its App Group.
    const home = await runPlugin('home', { iosStatusWidget: true });
    await expect(
      runPlugin('home', { iosStatusWidget: true }, { existingXcode: home.xcode }),
    ).resolves.toBeDefined();
    await expect(runPlugin('home', {}, { existingXcode: home.xcode })).rejects.toThrow(
      /expo prebuild --clean/,
    );
  });

  it('refuses a project made for the other app, or by an older plugin', async () => {
    const whombat = await runPlugin('whombat');
    await expect(
      runPlugin('home', { iosStatusWidget: true }, { existingXcode: whombat.xcode }),
    ).rejects.toThrow(/Whombat's widget target/);
    const home = await runPlugin('home', { iosStatusWidget: true });
    await expect(runPlugin('whombat', {}, { existingXcode: home.xcode })).rejects.toThrow(
      /Whombat Home's widget target/,
    );

    // A target from before the split lacks the shared sources.
    const old = createMockXcodeProject();
    old.addTarget(
      'WhombatLiveWidget',
      'app_extension',
      'WhombatLiveWidget',
      'com.whombat.mobile.WhombatLiveWidget',
    );
    old.addPbxGroup(
      ['WhombatLiveWidget/WhombatLiveWidget.swift', 'WhombatLiveWidget/WhombatLiveAttributes.swift'],
      'g',
      '',
    );
    await expect(runPlugin('whombat', {}, { existingXcode: old })).rejects.toThrow(
      /WhombatLiveShared\.swift/,
    );
  });
});
