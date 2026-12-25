#!/usr/bin/env node
// A small update of the Android app: its JavaScript and pictures, for phones that have the native rest already
// (docs/app/decisions/small-updates.md). Writes what control hands out; `deploy.sh small-update` uploads it.
//
//   pnpm --filter @whombat/mobile publish:small --dir <dir>
//
// <dir> is where publish:apk writes. The update goes to <dir>/small: update.json (the signed list and its signature) and
// files/ (each named after its contents). Exit 3: no published app has this native part, so only a whole new app
// brings this version. EXPO_PUBLIC_WHOMBAT_PRODUCT=home makes one of Whombat Home, with a --dir of its own.
//
// The key: WHOMBAT_SMALL_UPDATES_KEY, else ~/.config/whombat/android/small-updates.key. Its certificate is in the app
// (certs/small-updates.pem). A lost key costs nothing but a new certificate and one whole app.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, constants } from 'node:zlib';
import { androidRuntime, CERTIFICATE } from './android-runtime.mjs';
import { product, versionCodeOf } from './product.mjs';
import { configFolder, releaseEnv, releaseTarget } from './release-env.mjs';
import { fileName, isSignedBy, signed, smallUpdate } from './small-update.mjs';

const NOT_POSSIBLE = 3;
const mobile = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repo = resolve(mobile, '../..');
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const flag = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith('--') ? args[i + 1] : fallback;
};
const started = Date.now();
const say = (text) => console.log(`${((Date.now() - started) / 1000).toFixed(0).padStart(3)}s ${text}`);

const envName = flag('env', 'prod');
const target = releaseTarget(envName);
const dirArg = flag('dir');
if (!dirArg) throw new Error('--dir <where publish:apk writes> is required');
const downloads = resolve(dirArg.replace(/^~(?=\/|$)/, homedir()));
const keyFile = process.env.WHOMBAT_SMALL_UPDATES_KEY || join(configFolder, 'small-updates.key');
if (!existsSync(keyFile)) throw new Error(`no key to sign small updates with (${keyFile})`);
const certificate = readFileSync(join(mobile, CERTIFICATE), 'utf8');

const version = JSON.parse(readFileSync(join(repo, product.versionFile), 'utf8')).version;
const versionCode = versionCodeOf(version);

const env = releaseEnv(envName);
const { name: runtime } = await androidRuntime(env);

/** The published apps with this native part and an older version: the phones that can take this update. */
function baseApps() {
  const records = [join(downloads, 'android/latest.json')];
  const archive = join(downloads, 'archive');
  if (existsSync(archive))
    for (const entry of readdirSync(archive)) if (entry.endsWith('.json')) records.push(join(archive, entry));
  return records
    .filter((file) => existsSync(file))
    .map((file) => ({ ...JSON.parse(readFileSync(file, 'utf8')), folder: dirname(file) }))
    .filter((app) => app.runtime === runtime && app.versionCode < versionCode)
    .sort((a, b) => b.versionCode - a.versionCode);
}
const [base] = baseApps();
if (!base) {
  say(
    `${product.name} ${version}: no published app has this native part (${runtime}); it needs a whole new app`,
  );
  process.exit(NOT_POSSIBLE);
}
say(`${product.name} ${version} for the native part of ${base.version} (${runtime})`);

// Metro keeps what it transformed here, so the next update takes seconds. It doesn't know about the build's settings or
// the installed packages: a change of either gets a folder of its own.
const settings = createHash('sha256').update(JSON.stringify({ ...env, runtime }));
for (const file of ['pnpm-lock.yaml', 'apps/mobile/metro.config.cjs', 'apps/mobile/metro-transformer.cjs'])
  settings.update(readFileSync(join(repo, file)));
const caches = join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'whombat-metro');
const cache = join(caches, settings.digest('hex').slice(0, 24));
mkdirSync(cache, { recursive: true });
writeFileSync(join(cache, 'used'), '');
const DAYS_KEPT = 7;
for (const entry of readdirSync(caches)) {
  const used = join(caches, entry, 'used');
  if (existsSync(used) && Date.now() - statSync(used).mtimeMs > DAYS_KEPT * 86_400_000)
    rmSync(join(caches, entry), { recursive: true, force: true });
}
Object.assign(process.env, env, {
  WHOMBAT_ANDROID_RUNTIME: runtime,
  NODE_ENV: 'production',
  EXPO_NO_TELEMETRY: '1',
  CI: '1',
  TMPDIR: cache,
});

function run(command, commandArgs) {
  const result = spawnSync(command, commandArgs, { cwd: mobile, stdio: ['ignore', 'ignore', 'inherit'] });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`);
}

// Bundled and compiled as Gradle does for the whole app (React Native's BundleHermesCTask), so both ways to get a
// version bring the same code.
const work = join(mobile, 'build/small');
rmSync(work, { recursive: true, force: true });
mkdirSync(join(work, 'res'), { recursive: true });
const script = join(work, 'index.android.bundle');
run(process.execPath, [
  join(mobile, 'node_modules/expo/bin/cli'),
  'export:embed',
  '--platform',
  'android',
  '--dev',
  'false',
  '--minify',
  'false',
  '--bytecode',
  'false',
  '--entry-file',
  'index.ts',
  '--bundle-output',
  script,
  '--assets-dest',
  join(work, 'res'),
  '--sourcemap-output',
  join(work, 'packager.map'),
]);
say('bundled');

const reactNative = dirname(require.resolve('react-native/package.json'));
const fromReactNative = createRequire(join(reactNative, 'package.json'));
const hermesc = join(
  dirname(fromReactNative.resolve('hermes-compiler/package.json')),
  'hermesc/linux64-bin/hermesc',
);
const compiled = join(work, 'index.android.hbc');
run(hermesc, [
  '-w',
  '-emit-binary',
  '-max-diagnostic-width=80',
  '-out',
  compiled,
  script,
  '-O',
  '-output-source-map',
]);
const bundle = readFileSync(compiled);
say(`compiled (${(bundle.length / 1e6).toFixed(1)} MB)`);

/** The file's mark and the version of the engine it is for, as the app on the phones has it. */
const engine = (bytes) => bytes.subarray(0, 12).toString('hex');
const apk = join(base.folder, base.file);
const shipped = spawnSync('sh', ['-c', 'unzip -p "$1" assets/index.android.bundle | head -c 12', 'sh', apk]);
if (engine(bundle) !== engine(shipped.stdout))
  throw new Error(`compiled for another JavaScript engine than ${base.file} has`);

/** The pictures and sounds, by the names the bundle asks for: the same list expo-updates writes into the whole app. */
async function bundleAssets() {
  const expo = require('expo/internal/unstable-expo-updates-cli-exports');
  const options = {
    platform: 'android',
    entryFile: join(mobile, 'index.ts'),
    minify: false,
    dev: false,
    sourcemapUseAbsolutePath: false,
    resetCache: false,
  };
  const { server, bundleRequest } = await expo.createMetroServerAndBundleRequestAsync(mobile, options);
  try {
    const list = await expo.exportEmbedAssetsAsync(server, bundleRequest, mobile, options);
    const byKey = new Map();
    for (const asset of list)
      for (const [i, file] of asset.files.entries())
        byKey.set(asset.fileHashes[i], {
          key: asset.fileHashes[i],
          type: asset.type,
          bytes: readFileSync(file),
        });
    return [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key));
  } finally {
    server.end();
  }
}
process.chdir(mobile);
const assets = await bundleAssets();
if (!assets.length) throw new Error('the bundle names no pictures: the list of them went wrong');

const { getConfig } = require('expo/config');
const { exp: config } = getConfig(mobile, { isPublicConfig: true, skipSDKVersionRequirement: true });
if (config.version !== version || config.android.versionCode !== versionCode)
  throw new Error(`the app's settings say ${config.version} (${config.android.versionCode}), not ${version}`);

const packed = brotliCompressSync(bundle, {
  params: {
    [constants.BROTLI_PARAM_QUALITY]: 5,
    [constants.BROTLI_PARAM_LGWIN]: 24,
    [constants.BROTLI_PARAM_SIZE_HINT]: bundle.length,
  },
});
const update = smallUpdate({
  app: product.id,
  version,
  versionCode,
  runtime,
  config,
  base: `${target.control}/v1/downloads/android-small`,
  bundle,
  size: packed.length,
  assets,
  now: new Date(),
});
const text = JSON.stringify(update);
const signature = signed(text, readFileSync(keyFile));
if (!isSignedBy(text, signature, certificate))
  throw new Error(`${keyFile} doesn't belong to the certificate in the app (${CERTIFICATE})`);

const out = join(downloads, 'small');
const next = join(downloads, '.small.partial');
rmSync(next, { recursive: true, force: true });
mkdirSync(join(next, 'files'), { recursive: true });
writeFileSync(join(next, 'files', `${fileName(bundle)}.br`), packed);
for (const { bytes } of assets) writeFileSync(join(next, 'files', fileName(bytes)), bytes);
const record = {
  app: product.id,
  version,
  versionCode,
  runtime,
  id: update.id,
  createdAt: update.createdAt,
  size: packed.length,
  signature,
  update: text,
};
writeFileSync(join(next, 'update.json'), `${JSON.stringify(record)}\n`);

// Nothing the repository must never hold again is in it, as for the whole app.
const scan = spawnSync('bash', [join(repo, 'scripts/scan-artifacts.sh'), compiled, next], {
  stdio: 'inherit',
  env: { ...process.env, WHOMBAT_GUARDS_REQUIRED: '1' },
});
if (scan.status !== 0) throw new Error('the update holds a forbidden text: not published');
rmSync(out, { recursive: true, force: true });
renameSync(next, out);

// The code is the whole app's of this version, position for position, so the map publish:apk keeps reads its errors too.
rmSync(work, { recursive: true, force: true });
say(
  `Published ${product.name} ${version} as a small update of ${(packed.length / 1e6).toFixed(1)} MB with ` +
    `${assets.length} pictures and sounds, for apps from ${baseApps().at(-1).version}, in ${out}`,
);
