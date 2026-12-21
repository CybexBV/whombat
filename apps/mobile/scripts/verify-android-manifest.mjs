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
  }
  return result;
}

const common = [
  'CAMERA',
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
const work = [
  'RECORD_AUDIO',
  'POST_PROMOTED_NOTIFICATIONS',
  'READ_EXTERNAL_STORAGE',
  'WRITE_EXTERNAL_STORAGE',
];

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
  const excluded = home ? /^expo\.modules\.imagepicker\./ : /^expo\.modules\.(location|taskManager)\./;
  for (const { tag, name } of nodes) {
    if (!['receiver', 'service', 'provider', 'activity'].includes(tag)) continue;
    if (excluded.test(name)) throw new Error(`${product} APK registers ${name}`);
  }
}
