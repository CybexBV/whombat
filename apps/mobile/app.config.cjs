// The package and bundle IDs give each installation its own storage, Keychain and push registration.
// Keep the selection in step with src/product.ts, which Expo inlines in the JavaScript bundle.
const product = process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home' ? 'home' : 'whombat';
const home = product === 'home';
const appId = home ? 'com.whombat.home' : 'com.whombat.mobile';
const scheme = home ? 'whombat-home' : 'whombat';
const prefix = home ? 'home-' : '';
const asset = (file) => `./assets/${prefix}${file}`;
const locales = { en: `./locales/${prefix}en.json`, nl: `./locales/${prefix}nl.json` };
const allowCleartext = process.env.EXPO_PUBLIC_ALLOW_INSECURE_HTTP === '1';
const uiOrigins = (process.env.EXPO_PUBLIC_WHOMBAT_UI_URL || 'https://app.whombat.com')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)
  .map((o) => new URL(o));
const permissions = require(locales.en).ios;
const {
  NSCameraUsageDescription: CAMERA_TEXT,
  NSMicrophoneUsageDescription: MICROPHONE_TEXT,
  NSPhotoLibraryUsageDescription: PHOTO_TEXT,
  NSLocationWhenInUseUsageDescription: LOCATION_TEXT,
  NSLocationAlwaysAndWhenInUseUsageDescription: LOCATION_ALWAYS_TEXT,
  NSMotionUsageDescription: MOTION_TEXT,
} = permissions;
// Burrow pages of the hosted UI without a burrow in the path (AP-360, AP-367) that the phone has a screen for: they open
// in the Whombat last used (`?burrow=` picks the burrow). Settings and canvases stay in the browser.
// The person's Chat and Feedback room (and the threads, plans and approvals in them, `?thread=` …), branch rooms, runs,
// automations and the Vault, the audit log, and Work's old address, which opens the Inbox. Search stays in the browser.
const BURROW_SECTIONS = ['pr', 'runs', 'automations', 'automation-runs'];
const BURROW_ROOT_PAGES = ['chat', 'feedback', 'work', 'automations', 'vault', 'log'];
/**
 * Your passkey's RP ID (Whombat docs/decisions/one-passkey.md): the own-address zone, whose
 * `/.well-known/apple-app-site-association` names this app under `webcredentials` only (no links). Every build, any UI.
 */
const PERSONAL_PASSKEY_RP_ID = 'whombat.app';
/**
 * The iPhone's ties to the hosted UI: Universal Links and passkeys for each `https` origin without a port; and
 * your passkey's, which opens every Whombat you're in.
 */
const APPLE_DOMAINS = [
  ...uiOrigins
    .filter((u) => u.protocol === 'https:' && !u.port)
    .flatMap((u) => [`applinks:${u.hostname}`, `webcredentials:${u.hostname}`]),
  `webcredentials:${PERSONAL_PASSKEY_RP_ID}`,
];
const BURROW_PAGES = [
  ...BURROW_SECTIONS.map((s) => ({ pathPrefix: `/${s}/` })),
  ...BURROW_ROOT_PAGES.map((s) => ({ path: `/${s}` })),
  // The old form every server writes (emails, pushes, `linkPath()`): `/<burrow>/chat`, `/<burrow>/runs/12` (AP-709).
  ...BURROW_SECTIONS.map((s) => ({ pathPattern: `/.*/${s}/.*` })),
  ...BURROW_ROOT_PAGES.map((s) => ({ pathPattern: `/.*/${s}` })),
];

// The hosted UI and Whombat keep one release number. Home advances separately.
const VERSION = home ? require('./home-version.json').version : require('../web/package.json').version;
function versionCodeOf(version) {
  const m = /^(\d{1,4})\.(\d{1,3})\.(\d{1,3})(?:[-+].*)?$/.exec(version);
  if (!m) throw new Error(`app.config: the app version ${version} isn't X.Y.Z`);
  return Number(m[1]) * 1_000_000 + Number(m[2]) * 1_000 + Number(m[3]);
}

/** tokens `themeColors.light.bg` / `themeColors.dark.bg` (checked by src/data/app-config.test.ts). */
const BG = { light: '#fbf9f5', dark: '#1c1815' };
/** Both launcher icons use burrow ink. Notification accents stay specific to each app. */
const BRAND = { tile: '#2b221d', accent: home ? '#a77748' : '#7d6353' };
// Each iPhone app needs its own provisioned group before its home-screen widget can share data.
// Whombat also uses its group for the Share Extension. Keep both off until Apple has registered them.
const IOS_APP_GROUP = `group.${appId}`;
const IOS_APP_GROUP_ENABLED = { whombat: false, home: false }[product];

const pages = home
  ? [
      { path: '/home/auth/verify' },
      { path: '/home/auth/phone' },
      { path: '/home/join' },
      { path: '/homebox' },
      { pathPrefix: '/homebox/' },
    ]
  : [
      { path: '/auth/verify' },
      { path: '/auth/phone' },
      { pathPrefix: '/appliances/' },
      { pathPrefix: '/connect/' },
      { path: '/invitations/accept' },
      { path: '/claim' },
      ...BURROW_PAGES,
    ];

/**
 * Small updates: the Android app's JavaScript and pictures without the native rest (docs/app/decisions/small-updates.md).
 * Only a published Android build has them: its scripts name the native part it is built from (android-runtime.mjs).
 * The app asks for one itself and only on “Update” (`NEVER`), and takes only what the key of this certificate signed.
 */
const ANDROID_RUNTIME = process.env.WHOMBAT_ANDROID_RUNTIME || null;
const CONTROL_URL = (process.env.EXPO_PUBLIC_WHOMBAT_CONTROL_URL || 'https://api.whombat.com').replace(
  /\/+$/,
  '',
);
const UPDATES = ANDROID_RUNTIME
  ? {
      enabled: true,
      url: `${CONTROL_URL}/v1/downloads/android-small?app=${product}`,
      checkAutomatically: 'NEVER',
      fallbackToCacheTimeout: 0,
      codeSigningCertificate: './certs/small-updates.pem',
      codeSigningMetadata: { keyid: 'main', alg: 'rsa-v1_5-sha256' },
    }
  : { enabled: false };

/** Starts the app's code for a location event while no screen is open (expo-modules-core's manifest names it). */
const HEADLESS_LOADER = 'expo.modules.adapters.react.apploader.RNHeadlessAppLoader';

module.exports = {
  name: home ? 'Whombat Home' : 'Whombat',
  slug: scheme,
  version: VERSION,
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  scheme,
  icon: asset('icon.png'),
  backgroundColor: BG.light,
  updates: UPDATES,
  android: {
    package: appId,
    ...(ANDROID_RUNTIME ? { runtimeVersion: ANDROID_RUNTIME } : {}),
    versionCode: versionCodeOf(VERSION),
    // Each paper symbol sits on ink. Android 13 themed icons use the symbol’s alpha.
    adaptiveIcon: {
      foregroundImage: asset('adaptive-icon.png'),
      monochromeImage: asset('adaptive-icon.png'),
      backgroundColor: BRAND.tile,
    },
    softwareKeyboardLayoutMode: 'resize',
    // Android 13+'s predictive back: the system's back gesture previews where it goes (the screen under this one, or
    // home from a tab's root); in-app back (stacks, sheets, BackHandler) runs through the same dispatcher.
    predictiveBackGestureEnabled: true,
    // A library's manifest can request permissions too. Keep them out of the merged manifest.
    blockedPermissions: home
      ? [
          'android.permission.POST_PROMOTED_NOTIFICATIONS',
          'android.permission.READ_EXTERNAL_STORAGE',
          'android.permission.WRITE_EXTERNAL_STORAGE',
        ]
      : [
          'android.permission.ACCESS_COARSE_LOCATION',
          'android.permission.ACCESS_FINE_LOCATION',
          'android.permission.ACCESS_BACKGROUND_LOCATION',
          'android.permission.FOREGROUND_SERVICE_LOCATION',
          'android.permission.CHANGE_WIFI_MULTICAST_STATE',
        ],
    // Android combines every scheme and host within a filter. Keep local test URLs separate from verified links.
    intentFilters: uiOrigins.map((u) => ({
      action: 'VIEW',
      autoVerify: u.protocol === 'https:',
      data: pages.map((page) => ({
        scheme: u.protocol.slice(0, -1),
        host: u.hostname,
        ...(u.port ? { port: u.port } : {}),
        ...page,
      })),
      category: ['BROWSABLE', 'DEFAULT'],
    })),
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
  },
  locales,
  ios: {
    bundleIdentifier: appId,
    buildNumber: String(versionCodeOf(VERSION)),
    supportsTablet: false,
    // The hosted UI's links open the app as Android's App Links do, and its passkeys work here (AP-6320, AP-6321); the
    // UI's /.well-known/apple-app-site-association says which paths and grants the passkeys.
    associatedDomains: APPLE_DOMAINS,
    infoPlist: {
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: allowCleartext, NSAllowsLocalNetworking: true },
      ...permissions,
      // iOS allows discovery only for the Bonjour services listed here.
      // The Home box, and the three kinds iOS's own Matter setup needs (modules/whombat-matter).
      ...(home
        ? { NSBonjourServices: ['_whombat-homebox._tcp', '_matter._tcp', '_matterc._udp', '_matterd._udp'] }
        : {}),
      CFBundleAllowMixedLocalizations: true,
      ITSAppUsesNonExemptEncryption: false,
    },
    // Declare App Group UserDefaults (`1C8F.1`) on the main app's own PrivacyInfo.xcprivacy when extensions are on,
    // which also registers `Whombat/PrivacyInfo.xcprivacy` before `pod install` so RN aggregates into the app's
    // manifest rather than picking up an extension's manifest.
    ...(IOS_APP_GROUP_ENABLED
      ? {
          privacyManifests: {
            NSPrivacyAccessedAPITypes: [
              {
                NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
                NSPrivacyAccessedAPITypeReasons: ['CA92.1', '1C8F.1'],
              },
            ],
          },
        }
      : {}),
  },
  plugins: [
    ['./plugins/with-product-modules.cjs', { product }],
    ['expo-secure-store', { faceIDPermission: false }],
    'expo-font',
    // Release builds shrink (android-slim.md): R8 drops unused code and resources (AP-892), and native libraries are
    // compressed in the APK (AP-893) — people download it from control and the app downloads every update itself.
    // iOS adopts the UIKit scene lifecycle (ios-build.md AP-5772): built with the iOS 27 SDK, an app without it stops at
    // launch. SDK 58's template has it, so the option goes then.
    [
      'expo-build-properties',
      {
        android: {
          enableMinifyInReleaseBuilds: true,
          enableShrinkResourcesInReleaseBuilds: true,
          useLegacyPackaging: true,
          // Expo names the class that starts the app without a screen only in its manifest, where R8 doesn't look, so
          // R8 removed it: the first location event after an update then ended Home (phone-resilience.md AP-9412).
          extraProguardRules: `-keep class ${HEADLESS_LOADER} { <init>(); }`,
        },
        ios: { enableSceneSupport: true },
      },
    ],
    // The logo on the theme's `bg`: ink on light, paper on dark (no light flash on a dark launch).
    [
      'expo-splash-screen',
      {
        backgroundColor: BG.light,
        image: asset('splash-icon.png'),
        imageWidth: 180,
        dark: { backgroundColor: BG.dark, image: asset('splash-icon-dark.png') },
      },
    ],
    ['./plugins/with-dark-window-background.cjs', { backgroundColor: BG.dark }],
    // The launcher icon: vectors under a name of their own, the product tile's background.
    ['./plugins/with-launcher-icon.cjs', { background: BRAND.tile, prefix }],
    // No white film over the area under the tab bar on the unfolded screen (AP-2751).
    './plugins/with-navigation-bar.cjs',
    './plugins/with-english-resources.cjs',
    // Plain WebSockets to the box's direct routes on its local network and Tailscale name (AP-5377).
    './plugins/with-direct-cleartext.cjs',
    // Libraries that come with others, at least at the version with their security fix.
    './plugins/with-secure-libraries.cjs',
    // Push notifications' status-bar icon: the small symbol, white on transparent.
    [
      'expo-notifications',
      {
        enableBackgroundRemoteNotifications: false,
        icon: asset('notification-icon.png'),
        color: BRAND.accent,
      },
    ],
    'expo-document-picker',
    // The picker takes a photo without audio. Setting microphonePermission to false would also block the voice recorder.
    [
      'expo-image-picker',
      {
        photosPermission: PHOTO_TEXT,
        cameraPermission: CAMERA_TEXT,
        microphonePermission: MICROPHONE_TEXT,
      },
    ],
    ...(!home
      ? [
          // Sharing into Whombat needs its App Group on iOS. Android delivers shares to the open activity.
          [
            'expo-share-intent',
            {
              disableIOS: !IOS_APP_GROUP_ENABLED,
              iosShareExtensionDisplayName: 'Whombat',
              iosActivationRules: {
                NSExtensionActivationSupportsText: true,
                NSExtensionActivationSupportsWebURLWithMaxCount: 1,
                NSExtensionActivationSupportsWebPageWithMaxCount: 1,
                NSExtensionActivationSupportsImageWithMaxCount: 10,
                NSExtensionActivationSupportsMovieWithMaxCount: 10,
                NSExtensionActivationSupportsFileWithMaxCount: 10,
              },
              androidIntentFilters: ['text/*', 'image/*', '*/*'],
              androidMultiIntentFilters: ['image/*', '*/*'],
              androidMainActivityAttributes: { 'android:launchMode': 'singleTask' },
            },
          ],
        ]
      : []),
    // Placed after expo-share-intent so the app-group entitlement deduplicates cleanly once `IOS_APP_GROUP_ENABLED` is true.
    [
      './modules/whombat-live/app.plugin.cjs',
      { product, iosStatusWidget: IOS_APP_GROUP_ENABLED, iosAppGroup: IOS_APP_GROUP },
    ],
    // Setting up a new Matter device with the phone: iOS runs that part in an extension of the app.
    ...(home ? ['./modules/whombat-matter/app.plugin.cjs'] : []),
    [
      'expo-camera',
      {
        cameraPermission: CAMERA_TEXT,
        microphonePermission: MICROPHONE_TEXT,
        recordAudioAndroid: false,
      },
    ],
    ...(home
      ? [
          // Both location choices can run in the background. Only live location starts the Android
          // foreground service and its ongoing notification. Expo includes the task manager plugin.
          [
            'expo-location',
            {
              locationWhenInUsePermission: LOCATION_TEXT,
              locationAlwaysAndWhenInUsePermission: LOCATION_ALWAYS_TEXT,
              locationAlwaysPermission: LOCATION_ALWAYS_TEXT,
              // Nothing reads motion, but the location library's code could, so Apple refuses the iPhone app without a motion
              // text: ours says it isn't read (rather than the plugin's stock text).
              motionUsagePermission: MOTION_TEXT,
              isIosBackgroundLocationEnabled: true,
              isAndroidBackgroundLocationEnabled: true,
              isAndroidForegroundServiceEnabled: true,
            },
          ],
        ]
      : []),
  ],
  extra: {
    allowCleartext,
  },
};
