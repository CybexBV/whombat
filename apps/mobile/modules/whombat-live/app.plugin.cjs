// Config plugin for whombat-live. One Expo project builds two apps (`product`: 'whombat' or 'home'; without it
// EXPO_PUBLIC_WHOMBAT_PRODUCT=home builds Whombat Home and anything else Whombat), and each registers only its own
// extensions:
//
// - Whombat: live activities (runs and approvals) and the home-screen status widget.
// - Whombat Home: the Home widget (favourites, All lights off) and a home's alerts.
//
// Android (`expo prebuild --platform android`): the module's own manifest brings what both apps need (the FCM service,
// POST_NOTIFICATIONS). This plugin adds the product to the app's manifest (`com.whombat.live.product`, which the native
// code reads for its scheme, channels and widgets) and that product's widget receiver; Whombat also gets Live Updates
// (POST_PROMOTED_NOTIFICATIONS and the query for their settings page), which Whombat Home removes.
//
// iOS (`expo prebuild --platform ios`): `WhombatLiveProduct` in the app's Info.plist. Whombat turns Live Activities on
// (NSSupportsLiveActivities, frequent updates) and gets the "WhombatLiveWidget" app-extension target (ios/widget's
// sources, copied to ios/WhombatLiveWidget/). Whombat Home has no live activities: its "WhombatHomeWidgets" extension
// holds the Home widget, which reads the App Group, so it comes only with `iosStatusWidget`.
//
// `iosStatusWidget: true` (switched on once Apple has registered the product's App Group, `group.com.whombat.mobile` or
// `group.com.whombat.home`) adds the App Group entitlement to the app and its widget extension, the App Group's widget
// (Whombat's status widget, Whombat Home's Home widget) and its privacy manifest, writes `WhombatStatusWidgetAppGroup` to
// both Info.plists and, for Whombat, defines `WHOMBAT_STATUS_WIDGET` on the widget target. With it off (default), neither
// app needs an App Group to sign and build.
//
// The links a widget or notification opens use the app's own scheme (`whombat://`, `whombat-home://`), so app.config's
// `scheme` must be the product's, and an app never carries the other's identity: both are checked as the native project
// is made. Idempotent while the options stay; changing `iosStatusWidget` or the product on an existing `ios/` project
// requires a clean prebuild (`expo prebuild --platform ios --clean`). Build and sign on macOS: apps/mobile/README.md "iOS".
const fs = require('node:fs');
const path = require('node:path');
const {
  AndroidConfig,
  withAndroidManifest,
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require('expo/config-plugins');

const PRODUCT_ENV = 'EXPO_PUBLIC_WHOMBAT_PRODUCT';
/** The manifest's `<meta-data>` and the Info.plist key that name the product to the native code. */
const ANDROID_PRODUCT_META = 'com.whombat.live.product';
const PRODUCT_INFO_KEY = 'WhombatLiveProduct';
const APP_GROUP_INFO_KEY = 'WhombatStatusWidgetAppGroup';
const DEPLOYMENT_TARGET = '16.4';
const PRIVACY_MANIFEST = 'PrivacyInfo.xcprivacy';
const PROMOTED_PERMISSION = 'android.permission.POST_PROMOTED_NOTIFICATIONS';
const PROMOTION_SETTINGS = 'android.settings.APP_NOTIFICATION_PROMOTION_SETTINGS';

const STATUS_RECEIVER = 'com.whombat.live.WhombatStatusWidgetProvider';
const HOME_RECEIVER = 'com.whombat.live.WhombatHomeWidgetProvider';

/** A Swift source of the widget extension: its file name and the folder under ios/ it comes from. */
const src = (file, dir = 'widget') => ({ file, dir });
const SHARED_SOURCES = [src('WhombatLiveShared.swift', ''), src('WidgetDesign.swift')];

/**
 * What each app is. `appIds` are the store identities (Android package, iOS bundle id) the other app must never take:
 * one app built with the other's would install over it.
 */
const PRODUCTS = {
  whombat: {
    name: 'Whombat',
    scheme: 'whombat',
    appIds: ['com.whombat.mobile'],
    appGroup: 'group.com.whombat.mobile',
    liveActivities: true,
    receiver: {
      name: STATUS_RECEIVER,
      label: '@string/whombat_widget_label',
      info: '@xml/whombat_status_widget_info',
      // Redrawn at midnight and when the clock, time zone or app changes (“as of” is worded as it draws).
      actions: [
        'android.appwidget.action.APPWIDGET_UPDATE',
        'android.intent.action.DATE_CHANGED',
        'android.intent.action.TIME_SET',
        'android.intent.action.TIMEZONE_CHANGED',
        'android.intent.action.MY_PACKAGE_REPLACED',
      ],
    },
    widget: {
      target: 'WhombatLiveWidget',
      displayName: 'Whombat Live',
      // Live activities need no App Group; the status widget does.
      sources: [src('WhombatLiveWidget.swift'), src('WhombatLiveAttributes.swift', ''), ...SHARED_SOURCES],
      groupSources: [src('WhombatStatusWidget.swift')],
      groupFlag: 'WHOMBAT_STATUS_WIDGET',
    },
  },
  home: {
    name: 'Whombat Home',
    scheme: 'whombat-home',
    appIds: ['com.whombat.home'],
    appGroup: 'group.com.whombat.home',
    liveActivities: false,
    receiver: {
      name: HOME_RECEIVER,
      label: '@string/whombat_home_widget_label',
      info: '@xml/whombat_home_widget_info',
      actions: [
        'android.appwidget.action.APPWIDGET_UPDATE',
        'android.intent.action.TIME_SET',
        'android.intent.action.MY_PACKAGE_REPLACED',
      ],
    },
    widget: {
      target: 'WhombatHomeWidgets',
      displayName: 'Whombat Home',
      // The Home widget reads the App Group, so without it there is no extension at all.
      sources: null,
      groupSources: [src('WhombatHomeWidgetBundle.swift'), src('WhombatHomeWidget.swift'), ...SHARED_SOURCES],
      groupFlag: null,
    },
  },
};

const otherProduct = (product) => (product === 'home' ? 'whombat' : 'home');

/** 'home' or 'whombat': the option when given (anything else is refused), else EXPO_PUBLIC_WHOMBAT_PRODUCT. */
function productOf(props = {}, env = process.env) {
  const given = props.product;
  if (given !== undefined && given !== null) {
    if (given === 'home' || given === 'whombat') return given;
    throw new Error(`whombat-live: product is 'home' or 'whombat', not ${JSON.stringify(given)}.`);
  }
  return String(env[PRODUCT_ENV] ?? '').trim() === 'home' ? 'home' : 'whombat';
}

function normalizeOptions(props = {}, env = process.env) {
  const product = productOf(props, env);
  const iosStatusWidget = props.iosStatusWidget === true;
  const iosAppGroup =
    typeof props.iosAppGroup === 'string' && props.iosAppGroup.trim()
      ? props.iosAppGroup.trim()
      : PRODUCTS[product].appGroup;
  if (iosStatusWidget && iosAppGroup === PRODUCTS[otherProduct(product)].appGroup) {
    throw new Error(
      `whombat-live: ${PRODUCTS[product].name} can't share ${PRODUCTS[otherProduct(product)].name}'s App Group ` +
        `${iosAppGroup}: each app keeps its own storage. Use ${PRODUCTS[product].appGroup}.`,
    );
  }
  return { product, iosStatusWidget, iosAppGroup };
}

function schemesOf(config) {
  const scheme = config.scheme;
  return (Array.isArray(scheme) ? scheme : scheme ? [scheme] : []).map(String);
}

/**
 * The app's links and identity are its own: app.config's `scheme` names the product's scheme and not the other app's,
 * and the package or bundle id isn't the other app's.
 */
function checkProductIdentity(config, product, appId) {
  const own = PRODUCTS[product];
  const other = PRODUCTS[otherProduct(product)];
  const schemes = schemesOf(config);
  if (!schemes.includes(own.scheme)) {
    throw new Error(
      `whombat-live: ${own.name}'s widgets and notifications open ${own.scheme}:// links, but app.config's scheme is ` +
        `${JSON.stringify(config.scheme ?? null)}. Set scheme: '${own.scheme}'.`,
    );
  }
  if (schemes.includes(other.scheme)) {
    throw new Error(
      `whombat-live: ${own.name} must not open ${other.name}'s ${other.scheme}:// links; take it out of app.config's scheme.`,
    );
  }
  if (appId && other.appIds.includes(appId)) {
    throw new Error(
      `whombat-live: ${own.name} is built with ${other.name}'s identity ${appId}, which would install over ` +
        `${other.name}. Give it its own (${own.appIds.join(', ')}).`,
    );
  }
}

// ── Android ─────────────────────────────────────────────────────────────────────────────────────────────────────────

function receiverXml(receiver) {
  return {
    $: { 'android:name': receiver.name, 'android:label': receiver.label, 'android:exported': 'true' },
    'intent-filter': [{ action: receiver.actions.map((name) => ({ $: { 'android:name': name } })) }],
    'meta-data': [{ $: { 'android:name': 'android.appwidget.provider', 'android:resource': receiver.info } }],
  };
}

const isPromotionQuery = (intent) =>
  (intent.action ?? []).some((a) => a.$?.['android:name'] === PROMOTION_SETTINGS);

/**
 * The app's manifest for `product`: the product named for the native code, only its own widget receiver, and Live
 * Updates (their permission and settings-page query) for Whombat only, removed from Whombat Home's final manifest.
 */
function setLiveManifest(manifest, product) {
  const own = PRODUCTS[product];
  AndroidConfig.Manifest.ensureToolsAvailable(manifest);
  const app = AndroidConfig.Manifest.getMainApplicationOrThrow(manifest);
  AndroidConfig.Manifest.addMetaDataItemToMainApplication(app, ANDROID_PRODUCT_META, product);

  const widgetReceivers = [STATUS_RECEIVER, HOME_RECEIVER];
  app.receiver = [
    ...(app.receiver ?? []).filter((r) => !widgetReceivers.includes(r.$?.['android:name'])),
    receiverXml(own.receiver),
  ];

  const root = manifest.manifest;
  const permissions = (root['uses-permission'] ?? []).filter(
    (p) => p.$?.['android:name'] !== PROMOTED_PERMISSION,
  );
  permissions.push(
    own.liveActivities
      ? { $: { 'android:name': PROMOTED_PERMISSION } }
      : { $: { 'android:name': PROMOTED_PERMISSION, 'tools:node': 'remove' } },
  );
  root['uses-permission'] = permissions;

  const queries = [];
  for (const q of root.queries ?? []) {
    const intent = (q.intent ?? []).filter((i) => !isPromotionQuery(i));
    const rest = Object.fromEntries(Object.entries(q).filter(([key]) => key !== 'intent'));
    const kept = intent.length ? { ...rest, intent } : rest;
    if (Object.keys(kept).length) queries.push(kept);
  }
  if (own.liveActivities) {
    // Whether this phone has a Live Updates settings page for the app (Settings → Notifications names it only then).
    const intent = { action: [{ $: { 'android:name': PROMOTION_SETTINGS } }] };
    if (queries.length) queries[0] = { ...queries[0], intent: [...(queries[0].intent ?? []), intent] };
    else queries.push({ intent: [intent] });
  }
  if (queries.length) root.queries = queries;
  else delete root.queries;
  return manifest;
}

function withLiveAndroid(config, opts) {
  return withAndroidManifest(config, (c) => {
    checkProductIdentity(c, opts.product, c.android?.package);
    c.modResults = setLiveManifest(c.modResults, opts.product);
    return c;
  });
}

// ── iOS ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

function escapeXml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function widgetEntitlementsXml(appGroup) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>com.apple.security.application-groups</key>
  <array>
    <string>${escapeXml(appGroup)}</string>
  </array>
</dict>
</plist>
`;
}

/** The extension's Info.plist from ios/widget/Info.plist: its display name and extra string keys. */
function widgetInfoPlist(plistXml, { displayName, entries }) {
  const named = plistXml.replace(
    /(<key>CFBundleDisplayName<\/key>\s*<string>)[^<]*(<\/string>)/,
    `$1${escapeXml(displayName)}$2`,
  );
  const added = Object.entries(entries)
    .map(([key, value]) => `  <key>${escapeXml(key)}</key>\n  <string>${escapeXml(value)}</string>\n`)
    .join('');
  return named.replace(/<\/dict>\s*<\/plist>/, `${added}</dict>\n</plist>`);
}

function widgetInfoPlistWithGroup(plistXml, appGroup) {
  const entry = `  <key>${APP_GROUP_INFO_KEY}</key>\n  <string>${escapeXml(appGroup)}</string>\n</dict>`;
  return plistXml.replace(/<\/dict>\s*<\/plist>/, `${entry}\n</plist>`);
}

/** The widget extension this app gets, or null for none: its target, sources, resources and build wiring. */
function widgetPlan(opts) {
  const { widget } = PRODUCTS[opts.product];
  if (!widget.sources && !opts.iosStatusWidget) return null;
  const sources = [...(widget.sources ?? []), ...(opts.iosStatusWidget ? widget.groupSources : [])];
  const entitlements = `${widget.target}.entitlements`;
  return {
    target: widget.target,
    displayName: widget.displayName,
    sources,
    resources: opts.iosStatusWidget ? [PRIVACY_MANIFEST] : [],
    entitlements: opts.iosStatusWidget ? entitlements : null,
    flag: opts.iosStatusWidget ? widget.groupFlag : null,
  };
}

function withLiveInfoPlist(config, opts) {
  return withInfoPlist(config, (c) => {
    checkProductIdentity(c, opts.product, c.ios?.bundleIdentifier);
    c.modResults[PRODUCT_INFO_KEY] = opts.product;
    if (PRODUCTS[opts.product].liveActivities) {
      c.modResults.NSSupportsLiveActivities = true;
      c.modResults.NSSupportsLiveActivitiesFrequentUpdates = true;
    } else {
      delete c.modResults.NSSupportsLiveActivities;
      delete c.modResults.NSSupportsLiveActivitiesFrequentUpdates;
    }
    if (opts.iosStatusWidget) {
      c.modResults[APP_GROUP_INFO_KEY] = opts.iosAppGroup;
    } else {
      delete c.modResults[APP_GROUP_INFO_KEY];
    }
    return c;
  });
}

function withAppGroupEntitlement(config, opts) {
  if (!opts.iosStatusWidget) return config;
  return withEntitlementsPlist(config, (c) => {
    const existing = Array.isArray(c.modResults['com.apple.security.application-groups'])
      ? c.modResults['com.apple.security.application-groups']
      : [];
    // Deduplicate in case the share extension plugin also added the same group.
    c.modResults['com.apple.security.application-groups'] = [...new Set([...existing, opts.iosAppGroup])];
    return c;
  });
}

function withWidgetSources(config, opts) {
  const plan = widgetPlan(opts);
  if (!plan) return config;
  return withDangerousMod(config, [
    'ios',
    async (c) => {
      const from = path.join(__dirname, 'ios');
      const to = path.join(c.modRequest.platformProjectRoot, plan.target);
      fs.mkdirSync(to, { recursive: true });
      for (const s of plan.sources) fs.copyFileSync(path.join(from, s.dir, s.file), path.join(to, s.file));
      const entries = { [PRODUCT_INFO_KEY]: opts.product };
      if (opts.iosStatusWidget) entries[APP_GROUP_INFO_KEY] = opts.iosAppGroup;
      const rawPlist = fs.readFileSync(path.join(from, 'widget', 'Info.plist'), 'utf8');
      fs.writeFileSync(
        path.join(to, 'Info.plist'),
        widgetInfoPlist(rawPlist, { displayName: plan.displayName, entries }),
      );
      for (const r of plan.resources) fs.copyFileSync(path.join(from, 'widget', r), path.join(to, r));
      if (plan.entitlements) {
        fs.writeFileSync(path.join(to, plan.entitlements), widgetEntitlementsXml(opts.iosAppGroup));
      }
      return c;
    },
  ]);
}

/** How the existing target is wired for the App Group: entitlements (and the product's flag) on every configuration. */
function targetGroupWiring(project, target, plan, flagName) {
  const listId = target.buildConfigurationList;
  const list = listId ? project.pbxXCConfigurationList()?.[listId] : null;
  const configurations = project.pbxXCBuildConfigurationSection() ?? {};
  const buildConfigs = list?.buildConfigurations ?? [];
  const expectedEntitlements = `${plan.target}/${plan.target}.entitlements`;
  let wiredCount = 0;
  let anyWired = false;
  for (const { value } of buildConfigs) {
    const settings = configurations[value]?.buildSettings;
    if (!settings) continue;
    const entitlements = String(settings.CODE_SIGN_ENTITLEMENTS ?? '').replaceAll('"', '');
    const flags = String(settings.SWIFT_ACTIVE_COMPILATION_CONDITIONS ?? '');
    const hasEntitlements = entitlements === expectedEntitlements;
    const hasFlag = flagName ? new RegExp(`\\b${flagName}\\b`).test(flags) : hasEntitlements;
    if (hasEntitlements || hasFlag) anyWired = true;
    if (hasEntitlements && hasFlag) wiredCount++;
  }
  return { allWired: buildConfigs.length > 0 && wiredCount === buildConfigs.length, anyWired };
}

const CLEAN_PREBUILD =
  'Run `expo prebuild --clean` (for example, `npx expo prebuild --platform ios --clean`)';

function withWidgetTarget(config, opts) {
  return withXcodeProject(config, (c) => {
    const project = c.modResults;
    const plan = widgetPlan(opts);
    const own = PRODUCTS[opts.product];
    const other = PRODUCTS[otherProduct(opts.product)];
    if (project.pbxTargetByName(other.widget.target)) {
      throw new Error(
        `whombat-live: this iOS project has ${other.name}'s widget target ${other.widget.target}, but it is being ` +
          `made for ${own.name}. ${CLEAN_PREBUILD} after changing the product.`,
      );
    }
    const existing = project.pbxTargetByName(own.widget.target);
    if (!plan) {
      if (existing) {
        throw new Error(
          `whombat-live: Xcode target ${own.widget.target} exists, but ${own.name} has no widget extension while ` +
            `iosStatusWidget is off. ${CLEAN_PREBUILD} after changing IOS_APP_GROUP_ENABLED.`,
        );
      }
      return c;
    }
    if (existing) {
      const { allWired, anyWired } = targetGroupWiring(project, existing, plan, own.widget.groupFlag);
      if (opts.iosStatusWidget ? !allWired : anyWired) {
        throw new Error(
          `whombat-live: Xcode target ${plan.target} already exists ${anyWired ? 'with' : 'without'} the iOS App Group ` +
            `widget wired, but iosStatusWidget is now ${opts.iosStatusWidget}. ${CLEAN_PREBUILD} after changing ` +
            'IOS_APP_GROUP_ENABLED.',
        );
      }
      const missing =
        typeof project.hasFile === 'function'
          ? plan.sources.map((s) => `${plan.target}/${s.file}`).filter((f) => !project.hasFile(f))
          : [];
      if (missing.length) {
        throw new Error(
          `whombat-live: Xcode target ${plan.target} lacks ${missing.join(', ')}, made by an older version of this ` +
            `plugin. ${CLEAN_PREBUILD}.`,
        );
      }
      return c;
    }
    const bundleId = `${c.ios?.bundleIdentifier ?? own.appIds[0]}.${plan.target}`;
    const pref = (file) => `${plan.target}/${file}`;
    const sources = plan.sources.map((s) => pref(s.file));
    const resources = plan.resources.map(pref);
    const groupFiles = [
      ...plan.sources.map((s) => s.file),
      'Info.plist',
      ...plan.resources,
      ...(plan.entitlements ? [plan.entitlements] : []),
    ].map(pref);

    // `addTarget` makes the app depend on the extension only when these sections exist.
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const target = project.addTarget(plan.target, 'app_extension', plan.target, bundleId);

    // Use target-prefixed file paths on a pathless group so shared filenames (`PrivacyInfo.xcprivacy`,
    // `Info.plist`) never collide with another extension target (e.g. ShareExtension) in `xcode`'s path lookup.
    const group = project.addPbxGroup(groupFiles, plan.target, '""');
    if (group.pbxGroup) delete group.pbxGroup.path;
    const mainGroup = project.getFirstProject().firstProject.mainGroup;
    project.addToPbxGroup(group.uuid, mainGroup);

    project.addBuildPhase(sources, 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase(resources, 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    // SwiftUI, WidgetKit and ActivityKit are linked by Swift's auto-linking of the imports.
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);

    const lists = project.pbxXCConfigurationList();
    const list = lists[target.pbxNativeTarget.buildConfigurationList];
    const configurations = project.pbxXCBuildConfigurationSection();
    const appTeam = Object.values(configurations).find(
      (cfg) => cfg && typeof cfg === 'object' && cfg.buildSettings?.DEVELOPMENT_TEAM,
    )?.buildSettings.DEVELOPMENT_TEAM;
    for (const { value } of list.buildConfigurations) {
      Object.assign(configurations[value].buildSettings, {
        INFOPLIST_FILE: `${plan.target}/Info.plist`,
        PRODUCT_BUNDLE_IDENTIFIER: `"${bundleId}"`,
        PRODUCT_NAME: '"$(TARGET_NAME)"',
        IPHONEOS_DEPLOYMENT_TARGET: DEPLOYMENT_TARGET,
        SWIFT_VERSION: '5.0',
        TARGETED_DEVICE_FAMILY: c.ios?.supportsTablet ? '"1,2"' : '1',
        MARKETING_VERSION: c.version ?? '1.0.0',
        CURRENT_PROJECT_VERSION: c.ios?.buildNumber ?? '1',
        CODE_SIGN_STYLE: 'Automatic',
        GENERATE_INFOPLIST_FILE: 'NO',
        CLANG_ENABLE_MODULES: 'YES',
        SKIP_INSTALL: 'YES',
        ...(appTeam ? { DEVELOPMENT_TEAM: appTeam } : {}),
        ...(plan.entitlements ? { CODE_SIGN_ENTITLEMENTS: pref(plan.entitlements) } : {}),
        ...(plan.flag ? { SWIFT_ACTIVE_COMPILATION_CONDITIONS: `"$(inherited) ${plan.flag}"` } : {}),
      });
    }
    return c;
  });
}

function withWhombatLive(config, props) {
  const opts = normalizeOptions(props);
  const android = withLiveAndroid(config, opts);
  return withWidgetTarget(
    withWidgetSources(withAppGroupEntitlement(withLiveInfoPlist(android, opts), opts), opts),
    opts,
  );
}

module.exports = withWhombatLive;
module.exports.PRODUCTS = PRODUCTS;
module.exports.productOf = productOf;
module.exports.normalizeOptions = normalizeOptions;
module.exports.setLiveManifest = setLiveManifest;
module.exports.widgetPlan = widgetPlan;
module.exports.widgetInfoPlist = widgetInfoPlist;
module.exports.widgetEntitlementsXml = widgetEntitlementsXml;
module.exports.widgetInfoPlistWithGroup = widgetInfoPlistWithGroup;
module.exports.ANDROID_PRODUCT_META = ANDROID_PRODUCT_META;
module.exports.PRODUCT_INFO_KEY = PRODUCT_INFO_KEY;
module.exports.APP_GROUP_INFO_KEY = APP_GROUP_INFO_KEY;
module.exports.DEFAULT_APP_GROUP = PRODUCTS.whombat.appGroup;
