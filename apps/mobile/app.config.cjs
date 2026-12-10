// Expo app config. Android first (DECISIONS D-08); the iPhone gets the same links, passkeys and share sheet
// (docs/app/decisions/ios-parity.md).
// Android allows plain sockets for the Whombat's direct routes (plugins/with-direct-cleartext.cjs, AP-5377); on iOS,
// release builds allow plain HTTP only when built with EXPO_PUBLIC_ALLOW_INSECURE_HTTP=1.
// Icons and splash: the Whombat logo, written by `pnpm --filter @whombat/brand export-icons` (docs/decisions/brand.md).
// Push and live activities: expo-notifications (permission, device token) and modules/whombat-live (the
// Android Live Update notifications and FCM service, the iOS ActivityKit widget); see README.md.
const allowCleartext = process.env.EXPO_PUBLIC_ALLOW_INSECURE_HTTP === '1';
// Magic links of the hosted UI open the app (AP-27)
// (`<ui>/auth/verify#token=…`, Android App Links verified by the UI's assetlinks.json; plain http only for a local
// UI), and so does the computer's sign-in QR code (`<ui>/auth/phone#…`, AP-531) when the phone's camera app reads it.
// The app's own camera scans that code, the QR code on the Whombat's page and the claim card's — asked for only when someone taps “Scan the QR code” — and
// takes a photo for a message (“Take photo” under the paperclip, AP-714), asked for on first use.
const uiOrigins = (process.env.EXPO_PUBLIC_WHOMBAT_UI_URL || 'https://app.whombat.com')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)
  .map((o) => new URL(o));
const permissions = require('./locales/en.json').ios;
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

/**
 * The release version (`apps/web/package.json`, the app's one version, what `app-vX.Y.Z` tags) and its build number, AP-259: `versionCode` is
 * `major × 1 000 000 + minor × 1 000 + patch` (0.12.0 → 12000), the same number the hosted web carries
 * (`buildNumberOfVersion` in `@whombat/client/managed`; src/data/app-config.test.ts checks they agree). It was a fixed 1
 * before 0.12.0, so any Android client floor above 1 would have locked every build out.
 */
const VERSION = require('../web/package.json').version;
function versionCodeOf(version) {
  const m = /^(\d{1,4})\.(\d{1,3})\.(\d{1,3})(?:[-+].*)?$/.exec(version);
  if (!m) throw new Error(`app.config: the app version ${version} (apps/web/package.json) isn't X.Y.Z`);
  return Number(m[1]) * 1_000_000 + Number(m[2]) * 1_000 + Number(m[3]);
}

/** tokens `themeColors.light.bg` / `themeColors.dark.bg` (checked by src/data/app-config.test.ts). */
const BG = { light: '#fbf9f5', dark: '#1c1815' };
/** tokens `brandColors`: the Ink icon tile, and cocoa for the notification accent. */
const BRAND = { ink: '#2b221d', cocoa: '#7d6353' };
/**
 * App Group shared by the iPhone app, the Share Extension and the home-screen status widget. Apple signs those
 * extensions only once this group is registered on developer.apple.com (Identifiers → App Groups) and ticked on the
 * App IDs (`com.whombat.mobile`, `com.whombat.mobile.share-extension`, `com.whombat.mobile.WhombatLiveWidget`); no
 * API registers one. Switch `IOS_APP_GROUP_ENABLED` to `true` once the group exists to turn both on together, then run
 * a clean iOS prebuild (`npx expo prebuild --platform ios --clean`) — incremental prebuilds refuse when the existing
 * `WhombatLiveWidget` target's App Group wiring does not match this flag.
 */
const IOS_APP_GROUP = 'group.com.whombat.mobile';
const IOS_APP_GROUP_ENABLED = false;

module.exports = {
  name: 'Whombat',
  slug: 'whombat',
  version: VERSION,
  orientation: 'portrait',
  userInterfaceStyle: 'automatic',
  scheme: 'whombat',
  icon: './assets/icon.png',
  backgroundColor: BG.light,
  android: {
    package: 'com.whombat.mobile',
    versionCode: versionCodeOf(VERSION),
    // The Ink tile: the paper face on burrow ink; Android 13 themed icons use the face's alpha.
    adaptiveIcon: {
      foregroundImage: './assets/adaptive-icon.png',
      monochromeImage: './assets/adaptive-icon.png',
      backgroundColor: BRAND.ink,
    },
    softwareKeyboardLayoutMode: 'resize',
    // Android 13+'s predictive back: the system's back gesture previews where it goes (the screen under this one, or
    // home from a tab's root); in-app back (stacks, sheets, BackHandler) runs through the same dispatcher.
    predictiveBackGestureEnabled: true,
    intentFilters: [
      {
        action: 'VIEW',
        autoVerify: uiOrigins.every((u) => u.protocol === 'https:'),
        // Magic links, owners' links and appliance links (the secrets are in the fragment).
        data: uiOrigins.flatMap((u) => [
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            path: '/auth/verify',
          },
          // The computer's sign-in QR code (CT-190, AP-531), read by the phone's camera app.
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            path: '/auth/phone',
          },
          // An owner's links (get back in, join) and links that name an appliance (MR-45).
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            pathPrefix: '/appliances/',
          },
          // A provider's answer to a sign-in the phone started (phone-connect.md PC-05, AP-2905): Google's,
          // Microsoft's and a catalog entry's `/connect/<id>?code=…&state=…`, finished over the app's session. The
          // hosted UI serves nothing else under `/connect/`.
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            pathPrefix: '/connect/',
          },
          // Control's invitation to an organization (G-01).
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            path: '/invitations/accept',
          },
          // Claiming (AP-48): what the Whombat's screen names, and the card's QR code (card in the fragment).
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            path: '/claim',
          },
          // A Whombat Home invite (the code and the Home box's address are in the fragment) and a Home box's pages: they
          // open the phone's Home pages, with or without a Whombat.
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            path: '/home/join',
          },
          {
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            pathPrefix: '/homebox/',
          },
          ...BURROW_PAGES.map((page) => ({
            scheme: u.protocol.replace(':', ''),
            host: u.hostname,
            ...(u.port ? { port: u.port } : {}),
            ...page,
          })),
        ]),
        category: ['BROWSABLE', 'DEFAULT'],
      },
    ],
    ...(process.env.GOOGLE_SERVICES_JSON ? { googleServicesFile: process.env.GOOGLE_SERVICES_JSON } : {}),
  },
  locales: { en: './locales/en.json', nl: './locales/nl.json' },
  ios: {
    bundleIdentifier: 'com.whombat.mobile',
    buildNumber: String(versionCodeOf(VERSION)),
    supportsTablet: false,
    // The hosted UI's links open the app as Android's App Links do, and its passkeys work here (AP-6320, AP-6321); the
    // UI's /.well-known/apple-app-site-association says which paths and grants the passkeys.
    associatedDomains: APPLE_DOMAINS,
    infoPlist: {
      NSAppTransportSecurity: { NSAllowsArbitraryLoads: allowCleartext, NSAllowsLocalNetworking: true },
      ...permissions,
      // The Bonjour types the app may browse for: iOS lets an app look only for the types it lists here. A Whombat Home
      // box announces this one on the Wi-Fi (modules/whombat-lan), so a person without a Whombat can add theirs.
      NSBonjourServices: ['_whombat-homebox._tcp'],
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
        },
        ios: { enableSceneSupport: true },
      },
    ],
    // The logo on the theme's `bg`: ink on light, paper on dark (no light flash on a dark launch).
    [
      'expo-splash-screen',
      {
        backgroundColor: BG.light,
        image: './assets/splash-icon.png',
        imageWidth: 180,
        dark: { backgroundColor: BG.dark, image: './assets/splash-icon-dark.png' },
      },
    ],
    ['./plugins/with-dark-window-background.cjs', { backgroundColor: BG.dark }],
    // The launcher icon: vectors under a name of their own, the Ink tile's background.
    ['./plugins/with-launcher-icon.cjs', { background: BRAND.ink }],
    // No white film over the area under the tab bar on the unfolded screen (AP-2751).
    './plugins/with-navigation-bar.cjs',
    './plugins/with-english-resources.cjs',
    // Plain WebSockets to the box's direct routes on its local network and Tailscale name (AP-5377).
    './plugins/with-direct-cleartext.cjs',
    // Push notifications' status-bar icon: the small symbol, white on transparent.
    [
      'expo-notifications',
      {
        enableBackgroundRemoteNotifications: false,
        icon: './assets/notification-icon.png',
        color: BRAND.cocoa,
      },
    ],
    // Attachments (docs/decisions/bp-attachments.md): photos from the system picker (no library permission), the camera
    // for “Take photo” (AP-714); iOS asks with these texts. Documents through the system file picker. The microphone is
    // voice typing's: `false` here would remove its text on iOS and block RECORD_AUDIO on Android.
    [
      'expo-image-picker',
      {
        photosPermission: PHOTO_TEXT,
        // Photos for messages (AP-714); the QR scanner uses the same permission.
        cameraPermission: CAMERA_TEXT,
        microphonePermission: MICROPHONE_TEXT,
      },
    ],
    'expo-document-picker',
    // Share to Whombat (AP-715, AP-6322): the share sheet offers the app for text, links, photos and any file, one or
    // several. On Android the activity stays singleTask, so a share while the app runs reaches it as a new intent; on
    // iPhone a share extension keeps the share in the app group (`IOS_APP_GROUP`) and opens the app. Waits on
    // `IOS_APP_GROUP_ENABLED` together with the iPhone home-screen widget below.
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
    // Placed after expo-share-intent so the app-group entitlement deduplicates cleanly once `IOS_APP_GROUP_ENABLED` is true.
    [
      './modules/whombat-live/app.plugin.cjs',
      { iosStatusWidget: IOS_APP_GROUP_ENABLED, iosAppGroup: IOS_APP_GROUP },
    ],
    [
      'expo-camera',
      { cameraPermission: CAMERA_TEXT, microphonePermission: MICROPHONE_TEXT, recordAudioAndroid: false },
    ],
    // Who's home on a Whombat Home (src/homePresence/): when the person turns on “Use this phone's location”, the phone
    // watches the home's circle with the system's geofences, asked “While using” first and then “Always”, with these
    // texts. iOS gets the `location` background mode so a crossing can wake the app; Android gets background location
    // and no foreground service (geofences need none). The older “Always” key carries the same words. Expo applies
    // expo-task-manager's plugin by itself.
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
        isAndroidForegroundServiceEnabled: false,
      },
    ],
  ],
  extra: {
    allowCleartext,
  },
};
