// Config plugin for whombat-matter, in Whombat Home's builds only.
//
// iOS (`expo prebuild --platform ios`): the "WhombatHomeMatter" app-extension target iOS calls while it sets up a
// Matter device (ios/extension's sources and the shared WhombatMatterMailbox.swift, copied to ios/WhombatHomeMatter/),
// and the Keychain group the app and that extension share. A Keychain group carries the team's own prefix, so unlike an
// App Group it needs no registration; Xcode's automatic signing makes the extension's own profile.
//
// Android needs nothing here: the module's own manifest has the service Google Play services calls.
//
// Changing it requires a clean prebuild (`expo prebuild --platform ios --clean`), as every publish does.
const fs = require('node:fs');
const path = require('node:path');
const {
  withDangerousMod,
  withEntitlementsPlist,
  withInfoPlist,
  withXcodeProject,
} = require('expo/config-plugins');

const TARGET = 'WhombatHomeMatter';
const APP_ID = 'com.whombat.home';
/** With the team's prefix, which Xcode fills in as it signs. */
const PREFIX = '$(AppIdentifierPrefix)';
const KEYCHAIN_GROUP = `${PREFIX}${APP_ID}.matter`;
/** The Info.plist key the Swift code reads the group from (WhombatMatterMailbox.groupKey). */
const GROUP_KEY = 'WhombatMatterKeychainGroup';
const DEPLOYMENT_TARGET = '16.4';
const SOURCES = [
  { file: 'WhombatMatterRequestHandler.swift', from: 'extension' },
  { file: 'WhombatMatterMailbox.swift', from: '' },
];
const ENTITLEMENTS = `${TARGET}.entitlements`;

function entitlementsXml() {
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>keychain-access-groups</key>
  <array>
    <string>${KEYCHAIN_GROUP}</string>
  </array>
</dict>
</plist>
`;
}

function withMatterInfoPlist(config) {
  return withInfoPlist(config, (c) => {
    c.modResults[GROUP_KEY] = KEYCHAIN_GROUP;
    return c;
  });
}

/**
 * The app's own group stays first: iOS saves into the first one unless told otherwise, and everything the app keeps
 * (its sign-in and keys) must stay where it is, out of the extension's reach.
 */
function withMatterKeychainGroup(config) {
  return withEntitlementsPlist(config, (c) => {
    const own = `${PREFIX}${c.ios?.bundleIdentifier ?? APP_ID}`;
    const before = c.modResults['keychain-access-groups'];
    const others = (Array.isArray(before) ? before : []).filter((g) => g !== own && g !== KEYCHAIN_GROUP);
    c.modResults['keychain-access-groups'] = [own, ...others, KEYCHAIN_GROUP];
    return c;
  });
}

function withMatterSources(config) {
  return withDangerousMod(config, [
    'ios',
    async (c) => {
      const from = path.join(__dirname, 'ios');
      const to = path.join(c.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(to, { recursive: true });
      for (const s of SOURCES) fs.copyFileSync(path.join(from, s.from, s.file), path.join(to, s.file));
      fs.copyFileSync(path.join(from, 'extension/Info.plist'), path.join(to, 'Info.plist'));
      fs.writeFileSync(path.join(to, ENTITLEMENTS), entitlementsXml());
      return c;
    },
  ]);
}

function withMatterTarget(config) {
  return withXcodeProject(config, (c) => {
    const project = c.modResults;
    // Its sources are copied again at every prebuild; the target itself stays as it was made.
    // The library keeps the quotes `addTarget` puts around a name.
    if (project.pbxTargetByName(TARGET) || project.pbxTargetByName(`"${TARGET}"`)) return c;
    const bundleId = `${c.ios?.bundleIdentifier ?? APP_ID}.${TARGET}`;
    const at = (file) => `${TARGET}/${file}`;
    const sources = SOURCES.map((s) => at(s.file));

    // `addTarget` makes the app depend on the extension only when these sections exist.
    const objects = project.hash.project.objects;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};
    const target = project.addTarget(TARGET, 'app_extension', TARGET, bundleId);

    // Paths with the target's name on a group without one, so `Info.plist` never collides with another extension's.
    const group = project.addPbxGroup([...sources, at('Info.plist'), at(ENTITLEMENTS)], TARGET, '""');
    if (group.pbxGroup) delete group.pbxGroup.path;
    project.addToPbxGroup(group.uuid, project.getFirstProject().firstProject.mainGroup);

    project.addBuildPhase(sources, 'PBXSourcesBuildPhase', 'Sources', target.uuid);
    project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', target.uuid);
    // MatterSupport is linked by Swift's auto-linking of the import.
    project.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);

    const configurations = project.pbxXCBuildConfigurationSection();
    const list = project.pbxXCConfigurationList()[target.pbxNativeTarget.buildConfigurationList];
    const team = Object.values(configurations).find((cfg) => cfg?.buildSettings?.DEVELOPMENT_TEAM)
      ?.buildSettings.DEVELOPMENT_TEAM;
    for (const { value } of list.buildConfigurations) {
      Object.assign(configurations[value].buildSettings, {
        INFOPLIST_FILE: at('Info.plist'),
        PRODUCT_BUNDLE_IDENTIFIER: `"${bundleId}"`,
        PRODUCT_NAME: '"$(TARGET_NAME)"',
        IPHONEOS_DEPLOYMENT_TARGET: DEPLOYMENT_TARGET,
        SWIFT_VERSION: '5.0',
        TARGETED_DEVICE_FAMILY: c.ios?.supportsTablet ? '"1,2"' : '1',
        MARKETING_VERSION: c.version ?? '1.0.0',
        CURRENT_PROJECT_VERSION: c.ios?.buildNumber ?? '1',
        CODE_SIGN_STYLE: 'Automatic',
        CODE_SIGN_ENTITLEMENTS: at(ENTITLEMENTS),
        GENERATE_INFOPLIST_FILE: 'NO',
        CLANG_ENABLE_MODULES: 'YES',
        APPLICATION_EXTENSION_API_ONLY: 'YES',
        SKIP_INSTALL: 'YES',
        ...(team ? { DEVELOPMENT_TEAM: team } : {}),
      });
    }
    return c;
  });
}

module.exports = function withWhombatMatter(config) {
  return withMatterTarget(withMatterSources(withMatterKeychainGroup(withMatterInfoPlist(config))));
};
Object.assign(module.exports, { TARGET, KEYCHAIN_GROUP, GROUP_KEY });
