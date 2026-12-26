import { spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

let root: string;
const mobile = 'apps/mobile';
const fingerprint = 'ab'.repeat(32);
const certificate = '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----\n';
const loader = 'expo.modules.adapters.react.apploader.RNHeadlessAppLoader';
const read = (file: string) => readFileSync(join(root, file), 'utf8');
function write(file: string, value: string) {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, value, { mode: 0o700 });
}
function run(script: string, args: string[], product?: string) {
  // Do not inherit the publisher's SDK, signing settings, SSH configuration or temp directory.
  return spawnSync(
    process.execPath,
    ['--import', './platform.mjs', join(root, mobile, 'scripts', script), ...args],
    {
      cwd: root,
      encoding: 'utf8',
      env: {
        NODE_ENV: 'test',
        HOME: root,
        TMPDIR: root,
        PATH: `${root}/bin:/usr/bin:/bin`,
        EXPO_PUBLIC_WHOMBAT_PRODUCT: product,
        WHOMBAT_IOS_MAC: 'mac.example.com',
      },
    },
  );
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'phone-publisher-'));
  cpSync(fileURLToPath(new URL('../../scripts', import.meta.url)), join(root, mobile, 'scripts'), {
    recursive: true,
  });
  write('platform.mjs', "Object.defineProperty(process, 'platform', { value: 'linux' });");
  write('apps/web/package.json', '{"version":"4.2.3"}');
  write('apps/mobile/home-version.json', '{"version":"1.0.0"}');
  write('scripts/scan-artifacts.sh', 'test "$WHOMBAT_GUARDS_REQUIRED" = 1 && test -f "$1"');
  write(
    'bin/git',
    `#!/bin/sh
case "$3" in
  rev-parse) echo '123abcdef' ;;
  archive) tar -cf - apps ;;
  show) cat "\${4#*:}" ;;
esac`,
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

// The fixture keeps aapt's indentation and resource IDs, including nested intent filters.
function manifest(product: 'home' | 'whombat') {
  const home = product === 'home';
  const permissions = [
    'INTERNET',
    'CAMERA',
    'RECORD_AUDIO',
    'VIBRATE',
    'POST_NOTIFICATIONS',
    'ACCESS_NETWORK_STATE',
    'ACCESS_WIFI_STATE',
    'REQUEST_INSTALL_PACKAGES',
    'RECEIVE_BOOT_COMPLETED',
    ...(home
      ? [
          'CHANGE_WIFI_MULTICAST_STATE',
          'ACCESS_FINE_LOCATION',
          'ACCESS_COARSE_LOCATION',
          'ACCESS_BACKGROUND_LOCATION',
          'FOREGROUND_SERVICE',
          'FOREGROUND_SERVICE_LOCATION',
        ]
      : ['POST_PROMOTED_NOTIFICATIONS', 'READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE']),
  ];
  return `  E: manifest (line=1)
${permissions
  .map(
    (key) => `    E: uses-permission (line=2)
      A: android:name(0x01010003)="android.permission.${key}"`,
  )
  .join('\n')}
    E: application (line=3)
      E: meta-data (line=4)
        A: android:name(0x01010003)="com.whombat.live.product"
        A: android:value(0x01010024)="${product}" (Raw: "${product}")
      E: meta-data (line=4)
        A: android:name(0x01010003)="org.unimodules.core.AppLoader#react-native-headless"
        A: android:value(0x01010024)="${loader}" (Raw: "${loader}")
      E: meta-data (line=4)
        A: android:name(0x01010003)="expo.modules.updates.EXPO_UPDATE_URL"
        A: android:value(0x01010024)="https://api.whombat.com/v1/downloads/android-small?app=${product}"
      E: meta-data (line=4)
        A: android:name(0x01010003)="expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH"
        A: android:value(0x01010024)="NEVER"
      E: meta-data (line=4)
        A: android:name(0x01010003)="expo.modules.updates.CODE_SIGNING_CERTIFICATE"
        A: android:value(0x01010024)="${certificate}"
      E: activity (line=4)
        A: android:name(0x01010003)="expo.modules.imagepicker.ExpoCropImageActivity"
        A: android:exported(0x01010010)=(type 0x12)0x0
      E: activity (line=4)
        A: android:name(0x01010003)="com.canhub.cropper.CropImageActivity"
        A: android:exported(0x01010010)=(type 0x12)0x0
      E: provider (line=4)
        A: android:name(0x01010003)="expo.modules.imagepicker.fileprovider.ImagePickerFileProvider"
        A: android:exported(0x01010010)=(type 0x12)0x0
      E: provider (line=4)
        A: android:name(0x01010003)="com.canhub.cropper.CropFileProvider"
        A: android:exported(0x01010010)=(type 0x12)0x0${
          home
            ? `
      E: service (line=4)
        A: android:name(0x01010003)="com.whombat.matter.WhombatMatterService"
        A: android:exported(0x01010010)=(type 0x12)0xffffffff`
            : ''
        }
      E: receiver (line=5)
        A: android:name(0x01010003)="com.whombat.live.Whombat${home ? 'Home' : 'Status'}WidgetProvider"
        E: intent-filter (line=6)
          E: action (line=7)
            A: android:name(0x01010003)="android.appwidget.action.APPWIDGET_UPDATE"
        E: meta-data (line=8)
          A: android:name(0x01010003)="android.appwidget.provider"
      E: activity (line=9)
        E: intent-filter (line=10)
${
  home
    ? ''
    : `          E: action (line=11)
            A: android:name(0x01010003)="android.intent.action.SEND"
          E: action (line=12)
            A: android:name(0x01010003)="android.intent.action.SEND_MULTIPLE"`
}`;
}

function android() {
  const packages = ['com.whombat.mobile', 'com.whombat.home'];
  write('.config/whombat/android/whombat-release.p12', '');
  write('.config/whombat/android/whombat-release.pass', '');
  write(
    '.config/whombat/firebase/google-services.json',
    JSON.stringify({
      client: packages.map((package_name) => ({ client_info: { android_client_info: { package_name } } })),
    }),
  );
  write(
    'apps/web/public/.well-known/assetlinks.json',
    JSON.stringify(
      packages.map((package_name) => ({
        target: { package_name, sha256_cert_fingerprints: [fingerprint] },
      })),
    ),
  );
  write('apps/mobile/app.config.cjs', '');
  write('apps/mobile/certs/small-updates.pem', certificate);
  // What Expo lists as an app's native part, and the engine's version.
  write('apps/mobile/native/library.kt', 'one');
  write(
    'apps/mobile/node_modules/expo/fingerprint.js',
    `module.exports = { SourceSkips: {}, createFingerprintAsync: async () => ({ sources: [
      { type: 'contents', id: 'expoConfig', contents: process.env.WHOMBAT_ANDROID_RUNTIME ?? 'settings' },
      { type: 'file', filePath: '../web/package.json' },
      { type: 'dir', filePath: 'native' },
    ] }) };`,
  );
  write('apps/mobile/node_modules/react-native/package.json', '{}');
  write('apps/mobile/node_modules/react-native/sdks/hermes-engine/version.properties', 'V=1');
  write('whombat.tree', manifest('whombat'));
  write('home.tree', manifest('home'));
  // The APK's classes, as R8 leaves them: the app loader under its own name.
  write('dex', `L${loader.replaceAll('.', '/')};`);
  write(
    'bin/unzip',
    '#!/bin/sh\ntest "$1" = -p && test -f "$2" && test "$3" = "classes*.dex" && cat "$HOME/dex"',
  );
  // The fake APK is its own manifest. Keep the existing Gradle project between builds
  // so switching products must regenerate it, just as on a developer's machine.
  write(
    'apps/mobile/node_modules/expo/bin/cli',
    `
const fs = require('node:fs');
fs.mkdirSync('android', {recursive:true});
fs.writeFileSync('android/product', process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT);
fs.writeFileSync('android/runtime', process.env.WHOMBAT_ANDROID_RUNTIME ?? '');
fs.copyFileSync('fake-gradle', 'android/gradlew');`,
  );
  write(
    'apps/mobile/fake-gradle',
    `#!/bin/sh
set -eu
mkdir -p app/build/outputs/apk/release app/build/generated/sourcemaps/react/release
case "$(cat product)" in
  home) info="name='com.whombat.home' versionCode='1000000' versionName='1.0.0'" ;;
  whombat) info="name='com.whombat.mobile' versionCode='4002003' versionName='4.2.3'" ;;
esac
echo "package: $info" > app/build/outputs/apk/release/app-release.apk
cat "$HOME/$(cat product).tree" >> app/build/outputs/apk/release/app-release.apk
cp product app/build/generated/sourcemaps/react/release/index.bundle.map`,
  );
  write(
    'Android/Sdk/build-tools/36/aapt',
    `#!/bin/sh
case "$2" in
  badging) head -1 "$3" ;;
  xmltree) test "$4" = AndroidManifest.xml && tail -n +2 "$3" ;;
  --values)
    echo "      resource 0x7f0f0063 $(head -1 "$4" | cut -d"'" -f2):string/expo_runtime_version: t=0x03 d=0x1"
    echo "        (string8) '$(cat "$HOME/runtime" 2>/dev/null || cat "$HOME/apps/mobile/android/runtime")'" | tr "'" '"' ;;
  *) exit 1 ;;
esac`,
  );
  write(
    'Android/Sdk/build-tools/36/apksigner',
    `#!/bin/sh\necho 'Signer #1 certificate SHA-256 digest: ${fingerprint}'`,
  );
}

it('builds both Android apps in one checkout and keeps their records and maps separate', () => {
  android();
  write('metro-cache/other', 'another build');
  for (const [product, slug, version, versionCode] of [
    [undefined, 'whombat', '4.2.3', 4002003],
    ['home', 'whombat-home', '1.0.0', 1000000],
  ] as const) {
    if (product === 'home')
      write(
        'Android/Sdk/build-tools/37/apksigner',
        `#!/bin/sh\necho 'V3.0 Signer: certificate SHA-256 digest: ${fingerprint}'`,
      );
    const result = run('publish-apk.mjs', ['--dir', slug], product);
    expect(result.status, result.stderr).toBe(0);
    const file = `${slug}-${version}.apk`;
    const apk = read(`${slug}/android/${file}`);
    expect(JSON.parse(read(`${slug}/android/latest.json`))).toMatchObject({
      version,
      versionCode,
      file,
      sha256: createHash('sha256').update(apk).digest('hex'),
      runtime: expect.stringMatching(new RegExp(`^${slug}-[0-9a-f]{32}$`)),
    });
    expect(read(`${slug}/sourcemaps/${versionCode}-123abcdef.map`)).toBe(product ?? 'whombat');
  }
  expect(read('metro-cache/other')).toBe('another build');
  const previous = read('whombat/android/latest.json');
  expect(run('publish-apk.mjs', ['--dir', 'whombat', '--skip-build'], 'home').stderr).toContain(
    'separate --dir',
  );
  expect(read('whombat/android/latest.json')).toBe(previous);
});

it('names the native part: a native change gives another name, a version doesn’t', () => {
  android();
  const name = () => run('android-runtime.mjs', []).stdout.trim();
  const first = name();
  expect(first).toMatch(/^whombat-[0-9a-f]{32}$/);
  write('apps/web/package.json', '{"version":"4.2.4"}');
  write('apps/mobile/native/build/made.txt', 'by a build');
  expect(name()).toBe(first);
  expect(run('android-runtime.mjs', [], 'home').stdout).toMatch(/^whombat-home-/);
  const changes: [string, string, string][] = [
    ['apps/mobile/native/library.kt', 'one', 'two'],
    ['apps/mobile/node_modules/react-native/sdks/hermes-engine/version.properties', 'V=1', 'V=2'],
    ['apps/mobile/certs/small-updates.pem', certificate, 'another'],
  ];
  for (const [file, was, now] of changes) {
    write(file, now);
    expect(name(), file).not.toBe(first);
    write(file, was);
  }
  // A list that names a folder with nothing in it would miss every change there.
  rmSync(join(root, 'apps/mobile/native/library.kt'));
  expect(run('android-runtime.mjs', []).stderr).toContain('nothing to read');
});

it('refuses another app, version or signer even when reusing an existing APK', () => {
  android();
  const publish = () => run('publish-apk.mjs', ['--dir', 'out', '--skip-build'], 'home');
  const apk = 'apps/mobile/build/whombat-home-release.apk';
  for (const [bundle, code] of [
    ['com.whombat.mobile', '1000000'],
    ['com.whombat.home', '999999'],
  ]) {
    write(apk, `package: name='${bundle}' versionCode='${code}' versionName='1.0.0'`);
    expect(publish().stderr).toContain('APK does not match');
  }
  write(apk, "package: name='com.whombat.home' versionCode='1000000' versionName='1.0.0'");
  write('apps/web/public/.well-known/assetlinks.json', '[]');
  expect(publish().stderr).toContain('Unrecognized release signer');
  expect(existsSync(join(root, 'out/android/latest.json'))).toBe(false);
});

it.each(['home', 'whombat'] as const)('checks the merged %s manifest on --skip-build', (product) => {
  android();
  const home = product === 'home';
  const slug = home ? 'whombat-home' : 'whombat';
  const header = home
    ? "package: name='com.whombat.home' versionCode='1000000' versionName='1.0.0'"
    : "package: name='com.whombat.mobile' versionCode='4002003' versionName='4.2.3'";
  const tree = manifest(product);
  write('runtime', run('android-runtime.mjs', [], product).stdout.trim());
  const forbidden = home ? 'READ_EXTERNAL_STORAGE' : 'ACCESS_FINE_LOCATION';
  const module = home
    ? 'expo.modules.imagepicker.ExpoCropImageActivity'
    : 'expo.modules.location.services.LocationTaskService';
  const request = (key: string) =>
    tree.replace(
      '    E: application',
      `    E: uses-permission-sdk-23 (line=3)
      A: android:name(0x01010003)="android.permission.${key}"
    E: application`,
    );
  for (const [invalid, error] of [
    [tree.replace('RECORD_AUDIO', 'OTHER'), 'RECORD_AUDIO'],
    [request('FOREGROUND_SERVICE_MICROPHONE'), 'FOREGROUND_SERVICE_MICROPHONE'],
    [request(forbidden), forbidden],
    [request('READ_MEDIA_IMAGES'), 'READ_MEDIA_IMAGES'],
    ...(home
      ? ([
          [tree.replace('ACCESS_BACKGROUND_LOCATION', 'OTHER'), 'ACCESS_BACKGROUND_LOCATION'],
          [tree.replace('(type 0x12)0x0', '(type 0x12)0xffffffff'), 'ExpoCropImageActivity'],
          [
            tree.replace(
              'expo.modules.imagepicker.ExpoCropImageActivity',
              'expo.modules.imagepicker.UnknownActivity',
            ),
            'UnknownActivity',
          ],
          [
            tree.replace('expo.modules.imagepicker.fileprovider.ImagePickerFileProvider', 'other'),
            'ImagePickerFileProvider',
          ],
        ] as const)
      : []),
    [
      home ? tree.replace('FOREGROUND_SERVICE_LOCATION', 'OTHER') : request('FOREGROUND_SERVICE_LOCATION'),
      'FOREGROUND_SERVICE_LOCATION',
    ],
    [
      `${tree}\n      E: ${home ? 'activity' : 'service'} (line=15)\n        A: android:name(0x01010003)="${module}"`,
      module,
    ],
    [tree.replace(/(Home|Status)WidgetProvider/, 'OtherWidgetProvider'), 'WidgetProvider'],
    [tree.replace('android.permission.CAMERA', 'android.permission.OTHER'), 'CAMERA'],
    [tree.replace('com.whombat.live.product', 'other'), 'widget product'],
    [tree.replace('https://api.whombat.com', 'https://example.com'), 'another server'],
    [tree.replace('"NEVER"', '"ALWAYS"'), 'by itself'],
    [tree.replace('MIIB', 'MIIC'), 'another key'],
    [
      tree.replace(
        'expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH"',
        `expo.modules.updates.EXPO_UPDATES_CHECK_ON_LAUNCH"
        A: android:value(0x01010024)="NEVER"
      E: meta-data (line=4)
        A: android:name(0x01010003)="expo.modules.updates.CODE_SIGNING_ALLOW_UNSIGNED_MANIFESTS"`,
      ),
      'unsigned',
    ],
  ] as const) {
    write(`apps/mobile/build/${slug}-release.apk`, `${header}\n${invalid}`);
    const result = run('publish-apk.mjs', ['--dir', 'out', '--skip-build'], product);
    expect(result.stderr).toContain(error);
    expect(existsSync(join(root, 'out/android/latest.json'))).toBe(false);
  }
  const name = read('runtime');
  write('runtime', `${slug}-other`);
  write(`apps/mobile/build/${slug}-release.apk`, `${header}\n${tree}`);
  expect(run('publish-apk.mjs', ['--dir', 'out', '--skip-build'], product).stderr).toContain('native part');
  write('runtime', name);
  // R8 removed or renamed the class only the manifest names (AP-9412).
  const publish = () => run('publish-apk.mjs', ['--dir', 'out', '--skip-build'], product);
  write(`apps/mobile/build/${slug}-release.apk`, `${header}\n${tree}`);
  write('dex', 'LB9/a;');
  expect(publish().stderr).toContain(`lacks its app loader ${loader}`);
  expect(existsSync(join(root, 'out/android/latest.json'))).toBe(false);
  write('dex', `L${loader.replaceAll('.', '/')};`);
  expect(publish().status).toBe(0);
});

it.each([
  [undefined, 'Code/Whombat-publish', 'whombat', '4.2.3'],
  ['home', 'whombat-home-ios-publish', 'whombat-home', '1.0.0'],
] as const)(
  'forwards the selected iOS app and version through upload and finish (%s)',
  (product, checkout, slug, version) => {
    write('scripts/guards.sh', 'echo fake-guards');
    write('bin/rsync', '#!/bin/sh\necho "$*" >> "$HOME/commands"');
    write('bin/ssh', '#!/bin/sh\necho "$*" >> "$HOME/commands"\ncase "$2" in pgrep*) exit 1 ;; esac');
    for (const phase of ['--upload-only', '--finish']) {
      const result = run('publish-ios.mjs', [phase], product);
      expect(result.status, result.stderr).toBe(0);
    }
    const commands = read('commands');
    const selector = `EXPO_PUBLIC_WHOMBAT_PRODUCT=${product ?? 'whombat'}`;
    expect(commands).toContain(`cd ${checkout} && ${selector} node`);
    expect(commands).toContain('--upload-only');
    expect(commands).toContain(`${selector} node ${slug}-ios-build/finish/${version}-`);
    expect(commands).toContain(`--finish --env prod --version ${version}`);
    expect(commands).toContain('scripts/product.mjs');
  },
);

it('sends a version to Apple’s review for the public testers once, with its notes', () => {
  write('bin/rsync', '#!/bin/sh\necho "$*" >> "$HOME/commands"');
  write('bin/ssh', '#!/bin/sh\necho "$*" >> "$HOME/commands"');
  write('notes.json', '{"en-US":"New things","nl-NL":"Nieuwe dingen"}');
  const sent = run('publish-ios.mjs', ['--public', '--notes', join(root, 'notes.json')]);
  expect(sent.status, sent.stderr).toBe(0);
  expect(read('commands')).toMatch(/--public --env prod --version 4\.2\.3 --notes \S+\/notes\.json/);

  // The Mac half, against an App Store Connect that remembers what was written to it.
  write(
    'platform.mjs',
    `
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
Object.defineProperty(process, 'platform', { value: 'darwin' });
const asked = () => existsSync('asked') ? readFileSync('asked', 'utf8') : '';
globalThis.fetch = async (url, { method, body }) => {
  const path = url.replace('https://api.appstoreconnect.apple.com', '').split('?')[0];
  if (method !== 'GET') appendFileSync('asked', method + ' ' + path + ' ' + body + '\\n');
  const state = (asked().includes('betaAppReviewSubmissions') ? 'WAITING_FOR_BETA_REVIEW' : 'READY_FOR_BETA_SUBMISSION');
  const data = {
    '/v1/apps': [{ id: 'app' }],
    '/v1/builds': [
      { id: 'newer', attributes: { version: '4002004', processingState: 'VALID' } },
      { id: 'processing', attributes: { version: '4002003', processingState: 'PROCESSING' } },
      { id: 'older', attributes: { version: '3999000', processingState: 'VALID' } },
      { id: 'build', attributes: { version: '4002001', processingState: 'VALID' } },
    ],
    '/v1/builds/build/buildBetaDetail': { attributes: { externalBuildState: state } },
    '/v1/apps/app/betaGroups': [{ id: 'group', attributes: { name: 'Public', isInternalGroup: false } }],
    '/v1/builds/build/betaBuildLocalizations': [{ id: 'english', attributes: { locale: 'en-US' } }],
  };
  return new Response(JSON.stringify({ data: data[path] ?? null }));
};`,
  );
  write('.config/whombat/ios/asc.json', '{"keyId":"fixture","issuerId":"fixture"}');
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  write(
    '.config/whombat/ios/AuthKey_fixture.p8',
    privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  );
  const ask = () => run('publish-ios.mjs', ['--public', '--version', '4.2.3', '--notes', 'notes.json']);
  const first = ask();
  expect(first.status, first.stderr).toBe(0);
  // 4.2.3 isn't ready yet and 4.2.4 is newer than what was asked for.
  expect(first.stdout).toContain('Whombat 4.2.1 (4002001) is sent to Apple');
  expect(first.stdout).toContain('WAITING_FOR_BETA_REVIEW');
  const asked = read('asked');
  expect(asked.match(/^\w+ \S+/gm)).toEqual([
    'POST /v1/betaGroups/group/relationships/builds',
    'PATCH /v1/betaBuildLocalizations/english',
    'POST /v1/betaBuildLocalizations',
    'POST /v1/betaAppReviewSubmissions',
  ]);
  expect(asked).toContain('Nieuwe dingen');
  expect(ask().status).toBe(0);
  expect(read('asked')).toBe(asked);
});

it.each(['home', 'whombat'] as const)(
  'checks the signed %s app and extensions before --check returns',
  (product) => {
    const home = product === 'home';
    const scheme = home ? 'WhombatHome' : 'Whombat';
    const bundle = home ? 'com.whombat.home' : 'com.whombat.mobile';
    const build = home ? '1000000' : '4002003';
    const dir = home ? 'whombat-home-ios-build' : 'whombat-ios-build';
    const source = fileURLToPath(new URL('../..', import.meta.url));
    for (const item of ['app.config.cjs', 'locales'])
      cpSync(join(source, item), join(root, mobile, item), { recursive: true });
    // Exercise the Mac half offline. The API only accepts reads for the selected app.
    write(
      'platform.mjs',
      `
Object.defineProperty(process, 'platform', { value: 'darwin' });
globalThis.fetch = async (url, { method }) => {
  const replies = {
    '/v1/apps?filter[bundleId]=${bundle}': [],
    '/v1/apps/home/betaGroups?limit=200': [{ id: 'group', attributes: { name: 'Whombat Home' } }],
    '/v1/betaGroups/group/betaTesters?limit=200': [],
    '/v1/users?limit=200': [],
  };
  const path = url.replace('https://api.appstoreconnect.apple.com', '');
  return new Response(JSON.stringify({data: replies[path]}), {
    status: method === 'GET' && replies[path] ? 200 : 400,
  });
};`,
    );
    const config = '.config/whombat/ios';
    write(`${config}/asc.json`, '{"keyId":"fixture","issuerId":"fixture"}');
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
    write(`${config}/AuthKey_fixture.p8`, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
    write(`${config}/identity.json`, '{"sha1":"fixture","expirationDate":"2099-01-01"}');
    write(`${config}/keychain.pass`, 'fixture');
    write('Library/Keychains/whombat-build.keychain-db', '');
    write('bin/security', '#!/bin/sh\necho fixture');
    write('bin/pnpm', `#!/bin/sh\ntest "$EXPO_PUBLIC_WHOMBAT_PRODUCT" = ${product}`);
    write('bin/pod', `#!/bin/sh\nmkdir -p ${scheme}.xcworkspace`);
    write('apps/mobile/ios/Podfile', '');
    write('scripts/scan-artifacts.sh', 'test "$WHOMBAT_GUARDS_REQUIRED" = 1 && test -d "$1"');
    write(
      'bin/xcodebuild',
      `#!/bin/sh
set -eu
test "$2" = ${scheme}.xcworkspace
test "$4" = ${scheme}
while [ "$1" != -archivePath ]; do shift; done
cp -R "$HOME/archive" "$2"
mkdir -p "$2/dSYMs"
echo symbol > "$2/dSYMs/Home"
echo map > "$SOURCEMAP_FILE"`,
    );
    write(
      'bin/plutil',
      `#!/bin/sh
case "$1" in
  -extract) cat "$6" ;;
  -convert) cat "$5" ;;
  *) exit 1 ;;
esac`,
    );
    write('bin/codesign', '#!/bin/sh\ntest "$4" = --xml && cat "$5/entitlements"');
    const check = () => run('publish-ios.mjs', ['--check'], product);
    const identity = {
      CFBundleIdentifier: bundle,
      CFBundleShortVersionString: home ? '1.0.0' : '4.2.3',
      CFBundleVersion: build,
    };
    const ApplicationPath = `Applications/${scheme}.app`;
    const app = `archive/Products/${ApplicationPath}`;
    const matterGroup = `TEAM.${bundle}.matter`;
    const info = {
      ...identity,
      CFBundleURLTypes: [{ CFBundleURLSchemes: [home ? 'whombat-home' : 'whombat', bundle] }],
      WhombatLiveProduct: product,
      ...JSON.parse(read(`apps/mobile/locales/${home ? 'home-' : ''}en.json`)).ios,
      ...(home
        ? {
            NSBonjourServices: ['_whombat-homebox._tcp', '_matter._tcp', '_matterc._udp', '_matterd._udp'],
            UIBackgroundModes: ['location', 'fetch'],
            WhombatMatterKeychainGroup: matterGroup,
          }
        : { NSSupportsLiveActivities: true, NSSupportsLiveActivitiesFrequentUpdates: true }),
    };
    const archive = (id: string) =>
      write('archive/Info.plist', JSON.stringify({ ...identity, ApplicationPath, CFBundleIdentifier: id }));
    const main = (overrides = {}) => write(`${app}/Info.plist`, JSON.stringify({ ...info, ...overrides }));
    archive('other');
    expect(check().stderr).toContain('Archive does not match');
    archive(bundle);
    const signed = {
      ...(home && {
        'com.apple.developer.team-identifier': 'TEAM',
        'keychain-access-groups': [`TEAM.${bundle}`, matterGroup],
      }),
      'aps-environment': 'development',
      'com.apple.developer.associated-domains': [
        'applinks:app.whombat.com',
        'webcredentials:app.whombat.com',
        'webcredentials:whombat.app',
      ],
    };
    main();
    write(`${app}/entitlements`, '{}');
    expect(check().stderr).toContain('Missing push entitlement');
    write(`${app}/entitlements`, JSON.stringify({ 'aps-environment': 'production' }));
    expect(check().stderr).toContain('associated domains');
    write(`${app}/entitlements`, JSON.stringify(signed));
    main({ CFBundleURLTypes: [{ CFBundleURLSchemes: [home ? 'whombat' : 'whombat-home', bundle] }] });
    expect(check().stderr).toContain('callback schemes');
    main(
      home ? { NSPhotoLibraryAddUsageDescription: 'unexpected' } : { NSMotionUsageDescription: 'unexpected' },
    );
    expect(check().stderr).toContain('usage descriptions');
    main({ NSMicrophoneUsageDescription: undefined });
    expect(check().stderr).toContain('NSMicrophoneUsageDescription');
    main({ NSMicrophoneUsageDescription: 'Another product' });
    expect(check().stderr).toContain('Wrong NSMicrophoneUsageDescription');
    main({ UIBackgroundModes: home ? ['location', 'fetch', 'audio'] : ['audio'] });
    expect(check().stderr).toContain('UIBackgroundModes');
    main({ NSCameraUsageDescription: undefined });
    expect(check().stderr).toContain('NSCameraUsageDescription');
    main({ NSBonjourServices: ['_other._tcp'] });
    expect(check().stderr).toContain('NSBonjourServices');
    main({ UIBackgroundModes: home ? ['fetch'] : ['location'] });
    expect(check().stderr).toContain('UIBackgroundModes');
    main();
    write(`${app}/entitlements`, '{"com.apple.security.application-groups":["group.other"]}');
    expect(check().stderr).toContain('App Groups');
    write(`${app}/entitlements`, JSON.stringify(signed));
    const widget = `${app}/PlugIns/WhombatLiveWidget.appex`;
    if (home) {
      expect(check().stderr).toContain('app extensions');
      const matter = `${app}/PlugIns/WhombatHomeMatter.appex`;
      write(
        `${matter}/Info.plist`,
        JSON.stringify({
          CFBundleIdentifier: `${bundle}.WhombatHomeMatter`,
          WhombatMatterKeychainGroup: matterGroup,
          NSExtension: { NSExtensionPointIdentifier: 'com.apple.matter.support.extension.device-setup' },
        }),
      );
      const reach = (groups: string[]) =>
        write(
          `${matter}/entitlements`,
          JSON.stringify({
            'com.apple.developer.team-identifier': 'TEAM',
            'keychain-access-groups': groups,
          }),
        );
      // The extension may read the shared group only, and the app must not save its own keys there.
      reach([`TEAM.${bundle}`, matterGroup]);
      expect(check().stderr).toContain('Keychain groups');
      reach([matterGroup]);
      write(
        `${app}/entitlements`,
        JSON.stringify({ ...signed, 'keychain-access-groups': [matterGroup, `TEAM.${bundle}`] }),
      );
      expect(check().stderr).toContain('comes first');
      write(`${app}/entitlements`, JSON.stringify(signed));
      write(`${widget}/Info.plist`, '{}');
      expect(check().stderr).toContain('app extensions');
      rmSync(join(root, widget), { recursive: true });
    } else {
      expect(check().stderr).toContain('app extensions');
      const extension = (id: string) =>
        write(
          `${widget}/Info.plist`,
          JSON.stringify({
            CFBundleIdentifier: id,
            WhombatLiveProduct: product,
            NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' },
          }),
        );
      write(`${widget}/entitlements`, '{}');
      extension('com.whombat.home.WhombatHomeWidgets');
      expect(check().stderr).toContain('com.whombat.mobile.WhombatLiveWidget');
      extension('com.whombat.mobile.WhombatLiveWidget');
    }
    const result = check();
    expect(result.status, result.stderr).toBe(0);
    expect(read(`${dir}/dsyms/${build}-local/Home`).trim()).toBe('symbol');
    expect(read(`${dir}/sourcemaps/${build}-local.map`).trim()).toBe('map');
    expect(existsSync(join(root, home ? 'whombat-ios-build' : 'whombat-home-ios-build'))).toBe(false);

    // Simulate provisioning in this fixture alone. Every signed target must have exactly its own group.
    const configFile = 'apps/mobile/app.config.cjs';
    write(
      configFile,
      `${read(configFile)}
module.exports.plugins.find(([name]) => name === './modules/whombat-live/app.plugin.cjs')[1].iosStatusWidget = true;`,
    );
    const group = `group.${bundle}`;
    const entitlements = JSON.stringify({ 'com.apple.security.application-groups': [group] });
    const target = home ? 'WhombatHomeWidgets' : 'WhombatLiveWidget';
    const enabled = `${app}/PlugIns/${target}.appex`;
    main({ WhombatStatusWidgetAppGroup: group, AppGroupIdentifier: home ? undefined : group });
    write(
      `${app}/entitlements`,
      JSON.stringify({ ...signed, 'com.apple.security.application-groups': [group] }),
    );
    write(
      `${enabled}/Info.plist`,
      JSON.stringify({
        CFBundleIdentifier: `${bundle}.${target}`,
        WhombatLiveProduct: product,
        WhombatStatusWidgetAppGroup: group,
        NSExtension: { NSExtensionPointIdentifier: 'com.apple.widgetkit-extension' },
      }),
    );
    if (!home) {
      const share = `${app}/PlugIns/ShareExtension.appex`;
      write(
        `${share}/Info.plist`,
        JSON.stringify({
          CFBundleIdentifier: `${bundle}.share-extension`,
          AppGroupIdentifier: group,
          NSExtension: { NSExtensionPointIdentifier: 'com.apple.share-services' },
        }),
      );
      write(`${share}/entitlements`, entitlements);
    }
    write(`${enabled}/entitlements`, '{}');
    expect(check().stderr).toContain(`${bundle}.${target} App Groups`);
    write(`${enabled}/entitlements`, entitlements);
    const provisioned = check();
    expect(provisioned.status, provisioned.stderr).toBe(0);
  },
);
