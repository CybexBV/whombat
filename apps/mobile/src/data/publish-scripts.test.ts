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
  // The fake APK is its own manifest. Keep the existing Gradle project between builds
  // so switching products must regenerate it, just as on a developer's machine.
  write(
    'apps/mobile/node_modules/expo/bin/cli',
    `
const fs = require('node:fs');
fs.mkdirSync('android', {recursive:true});
fs.writeFileSync('android/product', process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT);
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
cp product app/build/generated/sourcemaps/react/release/index.bundle.map`,
  );
  write('Android/Sdk/build-tools/36/aapt', '#!/bin/sh\ncat "$3"');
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

it.each([
  [undefined, 'Whombat', 'whombat', '4.2.3'],
  ['home', 'WhombatHome', 'whombat-home', '1.0.0'],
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
    expect(commands).toContain(`cd Code/${checkout}-publish && ${selector} node`);
    expect(commands).toContain('--upload-only');
    expect(commands).toContain(`${selector} node ${slug}-ios-build/finish/${version}-`);
    expect(commands).toContain(`--finish --env prod --version ${version}`);
    expect(commands).toContain('scripts/product.mjs');
  },
);

it('checks the Home archive before export and keeps its crash symbols under its own build number', () => {
  // Exercise the Mac half offline. The API only accepts reads for the Home app.
  write(
    'platform.mjs',
    `
Object.defineProperty(process, 'platform', { value: 'darwin' });
globalThis.fetch = async (url, { method }) => {
  const replies = {
    '/v1/apps?filter[bundleId]=com.whombat.home': [{ id: 'home' }],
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
  write('bin/pnpm', '#!/bin/sh\ntest "$EXPO_PUBLIC_WHOMBAT_PRODUCT" = home');
  write('bin/pod', '#!/bin/sh\nmkdir -p WhombatHome.xcworkspace');
  write('apps/mobile/ios/Podfile', '');
  write('scripts/scan-artifacts.sh', 'test "$WHOMBAT_GUARDS_REQUIRED" = 1 && test -d "$1"');
  write(
    'bin/xcodebuild',
    `#!/bin/sh
set -eu
test "$2" = WhombatHome.xcworkspace
test "$4" = WhombatHome
while [ "$1" != -archivePath ]; do shift; done
mkdir -p "$2/dSYMs"
echo symbol > "$2/dSYMs/Home"
echo map > "$SOURCEMAP_FILE"`,
  );
  const check = () => run('publish-ios.mjs', ['--check'], 'home');
  const archive = (bundle: string) =>
    write(
      'bin/plutil',
      `#!/bin/sh
echo '{"CFBundleIdentifier":"${bundle}","CFBundleShortVersionString":"1.0.0","CFBundleVersion":"1000000"}'`,
    );
  archive('com.whombat.mobile');
  expect(check().stderr).toContain('Archive does not match');
  archive('com.whombat.home');
  const result = check();
  expect(result.status, result.stderr).toBe(0);
  expect(read('whombat-home-ios-build/dsyms/1000000-local/Home').trim()).toBe('symbol');
  expect(read('whombat-home-ios-build/sourcemaps/1000000-local.map').trim()).toBe('map');
  expect(existsSync(join(root, 'whombat-ios-build'))).toBe(false);
});
