// aapt dump xmltree indents each element (E) and its attributes (A). Keep their parents:
// a permission definition isn't a request, and a query isn't a registered share target.
function elements(tree) {
  const result = [];
  const stack = [];
  for (const line of tree.split('\n')) {
    const element = /^(\s*)E: (\S+)/.exec(line);
    if (element) {
      const depth = element[1].length;
      while (stack.at(-1)?.depth >= depth) stack.pop();
      const node = { depth, tag: element[2], parent: stack.at(-1) };
      stack.push(node);
      result.push(node);
    }
    const attribute = /^\s*A: android:(name|value)\(0x[\da-f]+\)="([^"]*)"/i.exec(line);
    if (attribute && stack.length) stack.at(-1)[attribute[1]] = attribute[2];
    // aapt prints false as a typed boolean. Missing or unreadable flags do not count as private.
    if (/^\s*A: android:exported\(0x[\da-f]+\)=\(type 0x12\)0x0+\s*$/i.test(line) && stack.length)
      stack.at(-1).private = true;
  }
  return result;
}

const common = [
  'CAMERA',
  'RECORD_AUDIO',
  'INTERNET',
  'ACCESS_NETWORK_STATE',
  'ACCESS_WIFI_STATE', // NetInfo reads Wi-Fi state in both apps. Only Home takes a multicast lock.
  'POST_NOTIFICATIONS',
  'RECEIVE_BOOT_COMPLETED',
  'REQUEST_INSTALL_PACKAGES',
  'VIBRATE',
];
const presence = [
  'ACCESS_COARSE_LOCATION',
  'ACCESS_FINE_LOCATION',
  'ACCESS_BACKGROUND_LOCATION',
  'FOREGROUND_SERVICE_LOCATION',
  'CHANGE_WIFI_MULTICAST_STATE',
];
const work = ['POST_PROMOTED_NOTIFICATIONS', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE'];

export function verifyAndroidManifest(tree, product) {
  const home = product === 'home';
  const nodes = elements(tree);
  const permissions = new Set();
  for (const { tag, name } of nodes) {
    // Includes uses-permission-sdk-23, even when a library limits it to older phones.
    if (!tag.startsWith('uses-permission')) continue;
    if (!name) throw new Error('Unreadable APK permission');
    permissions.add(name);
  }
  for (const key of [...common, ...(home ? presence : work)]) {
    if (!permissions.has(`android.permission.${key}`)) throw new Error(`${product} APK lacks ${key}`);
  }
  // Only Home uses a location service. Neither app needs broad media access.
  if (home && !permissions.has('android.permission.FOREGROUND_SERVICE'))
    throw new Error('home APK lacks FOREGROUND_SERVICE');
  for (const key of [
    ...(home ? work : presence),
    'FOREGROUND_SERVICE_MICROPHONE',
    'READ_MEDIA_IMAGES',
    'READ_MEDIA_VIDEO',
    'READ_MEDIA_AUDIO',
    'MANAGE_EXTERNAL_STORAGE',
  ]) {
    if (permissions.has(`android.permission.${key}`)) throw new Error(`${product} APK requests ${key}`);
  }

  const markers = nodes.filter(
    (n) => n.tag === 'meta-data' && n.parent?.tag === 'application' && n.name === 'com.whombat.live.product',
  );
  if (markers.length !== 1 || markers[0].value !== product)
    throw new Error(`Wrong APK widget product for ${product}`);
  const provider = home ? 'WhombatHomeWidgetProvider' : 'WhombatStatusWidgetProvider';
  const widgets = nodes.filter((n) => n.tag === 'meta-data' && n.name === 'android.appwidget.provider');
  const receiver = widgets[0]?.parent;
  const actions = nodes.filter((n) => n.tag === 'action' && n.parent?.tag === 'intent-filter');
  const updates = actions.filter((a) => a.name === 'android.appwidget.action.APPWIDGET_UPDATE');
  if (
    widgets.length !== 1 ||
    receiver?.tag !== 'receiver' ||
    receiver.name !== `com.whombat.live.${provider}` ||
    updates.length !== 1 ||
    updates[0].parent.parent !== receiver
  )
    throw new Error(`Expected only ${provider} in the APK`);

  for (const action of ['android.intent.action.SEND', 'android.intent.action.SEND_MULTIPLE']) {
    if (actions.some((a) => a.name === action) === home)
      throw new Error(`Wrong ${action} registration for ${product}`);
  }
  // Home uses the system picker for portraits. Its crop activities and file providers
  // must be present and private. Other picker components still need review.
  const picker = new Map([
    ['expo.modules.imagepicker.ExpoCropImageActivity', 'activity'],
    ['com.canhub.cropper.CropImageActivity', 'activity'],
    ['com.canhub.cropper.CropFileProvider', 'provider'],
    ['expo.modules.imagepicker.fileprovider.ImagePickerFileProvider', 'provider'],
  ]);
  for (const node of nodes) {
    const { tag, name } = node;
    if (!['receiver', 'service', 'provider', 'activity', 'activity-alias'].includes(tag)) continue;
    if (home && /^(expo\.modules\.imagepicker|com\.canhub\.cropper)\./.test(name)) {
      if (picker.get(name) !== tag || !node.private)
        throw new Error(`home APK registers unexpected or exposed ${name}`);
      picker.delete(name);
    }
    if (!home && /^expo\.modules\.(location|taskManager)\./.test(name))
      throw new Error(`${product} APK registers ${name}`);
  }
  if (home && picker.size) throw new Error(`home APK lacks ${[...picker.keys()].join(', ')}`);
  // Google Play services hands a new Matter device to this service, so Home's has to be open to it.
  const matter = nodes.filter((n) => n.name === 'com.whombat.matter.WhombatMatterService');
  if (matter.length !== (home ? 1 : 0) || matter.some((n) => n.tag !== 'service' || n.private))
    throw new Error(`Wrong Matter service in the ${product} APK`);
}

/**
 * The app takes small updates for its own native part only, from our server, signed with our key, and never by itself:
 * a published app with any of these wrong could not be put right with a small update. `resources` is what
 * `aapt dump --values resources` prints; the name of the native part is a text in it.
 */
export function verifySmallUpdates(tree, resources, { runtime, url, certificate }) {
  const values = new Map();
  for (const { tag, parent, name, value } of elements(tree))
    if (tag === 'meta-data' && parent?.tag === 'application') values.set(name, value);
  const setting = (key) => values.get(`expo.modules.updates.${key}`);
  if (setting('EXPO_UPDATE_URL') !== url) throw new Error('The APK asks another server for small updates');
  if (setting('EXPO_UPDATES_CHECK_ON_LAUNCH') !== 'NEVER')
    throw new Error('The APK would take small updates by itself');
  if (values.has('expo.modules.updates.CODE_SIGNING_ALLOW_UNSIGNED_MANIFESTS'))
    throw new Error('The APK would take unsigned small updates');
  // aapt prints the text's line ends as they are, or escaped.
  const flat = (text) => text?.replace(/\\r|\\n|\s/g, '');
  const start = tree.indexOf('expo.modules.updates.CODE_SIGNING_CERTIFICATE');
  if (start < 0 || !flat(tree.slice(start, start + 8000)).includes(flat(certificate)))
    throw new Error('The APK trusts another key for small updates');
  const name = /:string\/expo_runtime_version: t=0x03[^\n]*\n\s*\(string8?\) "([^"]*)"/.exec(resources)?.[1];
  if (name !== runtime) throw new Error(`The APK names its native part ${name ?? 'nothing'}, not ${runtime}`);
}

/**
 * Expo's app loader starts the app's code without a screen (a location event after an update). Only the manifest names
 * its class, so R8 can remove it from the code: `dex` is the APK's classes, which must still hold it by that name.
 */
export function verifyAppLoader(tree, dex) {
  const loaders = elements(tree).filter(
    (n) => n.tag === 'meta-data' && n.name?.startsWith('org.unimodules.core.AppLoader#'),
  );
  if (!loaders.length) throw new Error('The APK names no app loader');
  for (const { value } of loaders) {
    if (!value || !dex.includes(`L${value.replaceAll('.', '/')};`))
      throw new Error(`The APK lacks its app loader ${value}`);
  }
}
