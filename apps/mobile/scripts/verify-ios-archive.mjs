import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import config from '../app.config.cjs';
import { product } from './product.mjs';

const home = product.id === 'home';
const live = config.plugins.find(
  (plugin) => Array.isArray(plugin) && plugin[0] === './modules/whombat-live/app.plugin.cjs',
)[1];
const group = live.iosStatusWidget ? `group.${product.bundle}` : undefined;

function plist(file, input) {
  return JSON.parse(
    execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { input, encoding: 'utf8' }),
  );
}

function checkList(label, actual = [], expected = []) {
  if (
    !Array.isArray(actual) ||
    actual.length !== expected.length ||
    expected.some((s) => !actual.includes(s))
  )
    throw new Error(`${product.name}: expected ${label} [${expected}], found [${actual}]`);
}

// Check the signed entitlement as well as the group the native code will actually open.
function checkBundle(path, bundle, share = false) {
  const info = plist(join(path, 'Info.plist'));
  if (info.CFBundleIdentifier !== bundle) throw new Error(`Expected ${bundle} in ${path}`);
  if (!share && (info.WhombatLiveProduct !== product.id || info.WhombatStatusWidgetAppGroup !== group))
    throw new Error(`Wrong widget product or group in ${bundle}`);
  const shareGroup = share || (!home && bundle === product.bundle) ? group : undefined;
  if (info.AppGroupIdentifier !== shareGroup) throw new Error(`Wrong share group in ${bundle}`);
  const signed = execFileSync('codesign', ['-d', '--entitlements', '-', '--xml', path]);
  const entitlements = plist('-', signed);
  const groups = entitlements['com.apple.security.application-groups'];
  checkList(`${bundle} App Groups`, groups, group ? [group] : []);
  if (bundle === product.bundle) {
    // Xcode can sign an archive for development before App Store export re-signs it for production.
    if (!['development', 'production'].includes(entitlements['aps-environment']))
      throw new Error(`Missing push entitlement in ${bundle}`);
    checkList('associated domains', entitlements['com.apple.developer.associated-domains'], [
      'applinks:app.whombat.com',
      'webcredentials:app.whombat.com',
      'webcredentials:whombat.app',
    ]);
    const schemes = (info.CFBundleURLTypes ?? []).flatMap((type) => type.CFBundleURLSchemes ?? []);
    checkList('callback schemes', schemes, [product.slug, bundle]);
  }
  return info;
}

function checkPermissions(info, main) {
  const descriptions = (plist) => Object.keys(plist).filter((key) => key.endsWith('UsageDescription'));
  const keys = descriptions(info);
  checkList('usage descriptions', keys, main ? descriptions(config.ios.infoPlist) : []);
  for (const key of keys) {
    if (typeof info[key] !== 'string' || !info[key].trim()) throw new Error(`Empty ${key}`);
  }
  // Both apps ask for the microphone, but they describe different destinations for speech.
  if (main && info.NSMicrophoneUsageDescription !== config.ios.infoPlist.NSMicrophoneUsageDescription)
    throw new Error(`Wrong NSMicrophoneUsageDescription for ${product.name}`);
  checkList('NSBonjourServices', info.NSBonjourServices, main && home ? ['_whombat-homebox._tcp'] : []);
  checkList('UIBackgroundModes', info.UIBackgroundModes, main && home ? ['location', 'fetch'] : []);
  for (const key of ['NSSupportsLiveActivities', 'NSSupportsLiveActivitiesFrequentUpdates']) {
    if ((info[key] ?? false) !== (main && !home))
      throw new Error(`Wrong ${key} in ${info.CFBundleIdentifier}`);
  }
}

export function verifyIosArchive(archive, archived) {
  // ApplicationProperties is Xcode's summary. Permissions live in the built app's own Info.plist.
  if (!/^Applications\/[^/]+\.app$/.test(archived.ApplicationPath))
    throw new Error('Missing or invalid archive ApplicationPath');
  const app = join(archive, 'Products', archived.ApplicationPath);
  const info = checkBundle(app, product.bundle);
  if (
    info.CFBundleShortVersionString !== archived.CFBundleShortVersionString ||
    info.CFBundleVersion !== archived.CFBundleVersion
  )
    throw new Error(`Archived app version does not match ${product.bundle}`);
  checkPermissions(info, true);

  // Whombat always has Live Activities. Both home-screen widgets and sharing need a provisioned group.
  const widget = home ? 'WhombatHomeWidgets' : 'WhombatLiveWidget';
  const expected = [];
  if (!home || group) expected.push(`${widget}.appex`);
  if (!home && group) expected.push('ShareExtension.appex');
  const plugins = join(app, 'PlugIns');
  const extensions = existsSync(plugins)
    ? readdirSync(plugins).filter((name) => name.endsWith('.appex'))
    : [];
  checkList('app extensions', extensions, expected);
  for (const name of extensions) {
    const share = name === 'ShareExtension.appex';
    const id = `${product.bundle}.${share ? 'share-extension' : widget}`;
    const extension = checkBundle(join(plugins, name), id, share);
    const point = share ? 'com.apple.share-services' : 'com.apple.widgetkit-extension';
    if (extension.NSExtension?.NSExtensionPointIdentifier !== point)
      throw new Error(`Expected ${point} in ${id}`);
    checkPermissions(extension, false);
  }
}
