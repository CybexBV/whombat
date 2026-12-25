// What an Android build consists of below its JavaScript, as one short name: `whombat-<hash>`. The app sends it when it
// asks for a small update and only gets one made for exactly this name (docs/app/decisions/small-updates.md). Every
// native library, plugin, icon and native setting counts; the app's version and its own JavaScript don't.
//
//   node scripts/android-runtime.mjs            the name for this checkout
//   node scripts/android-runtime.mjs --sources  what it is made of, one line each
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { product } from './product.mjs';

const mobile = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const sha = (data) => createHash('sha256').update(data).digest('hex');

/** Where pnpm keeps a package says who else is installed; only which package it is matters. */
const plain = (text) =>
  text.replace(/[^"'\s]*\/node_modules\/(?=(?:@[^/"'\s]+\/)?[^/"'\s]+)/g, 'node_modules/');

/** Made while building, for another platform, or never part of an app. */
const LEFT_OUT = new Set([
  'node_modules',
  'build',
  '.cxx',
  '.gradle',
  'ios',
  'apple',
  '__tests__',
  'test',
  'androidTest',
]);

function folderLines(folder, at = '') {
  const lines = [];
  for (const entry of readdirSync(join(folder, at), { withFileTypes: true })) {
    const name = join(at, entry.name);
    if (entry.isDirectory()) {
      if (!LEFT_OUT.has(entry.name)) lines.push(...folderLines(folder, name));
    } else if (entry.isFile()) lines.push(`${name} ${sha(readFileSync(join(folder, name)))}`);
  }
  return lines.sort();
}

/** The app's version is all the first two are read for. The folders are made from the rest, and only after a build. */
const NOT_PART = ['../web/package.json', 'home-version.json', 'android', 'ios'];

/** The name, and the lines it is made of, for the build settings `env` (release-env.mjs). */
export async function androidRuntime(env) {
  const { createFingerprintAsync, SourceSkips } = require('expo/fingerprint');
  const before = { ...process.env };
  let sources;
  try {
    // app.config.cjs reads these. The name is one of its settings too, so it is left out while it is made.
    Object.assign(process.env, env);
    delete process.env.WHOMBAT_ANDROID_RUNTIME;
    // Expo knows which files and packages take part. It skips the contents of packages in a pnpm workspace, so
    // everything it lists is read here.
    ({ sources } = await createFingerprintAsync(mobile, {
      platforms: ['android'],
      sourceSkips: SourceSkips.ExpoConfigVersions | SourceSkips.PackageJsonScriptsAll | SourceSkips.GitIgnore,
      silent: true,
    }));
  } finally {
    for (const key of Object.keys(process.env)) if (!(key in before)) delete process.env[key];
    Object.assign(process.env, before);
  }
  const firebase = env.GOOGLE_SERVICES_JSON;
  const lines = [`product ${product.id}`, `hermes ${sha(hermes())}`];
  for (const source of sources) {
    if (source.type === 'contents') {
      const text = plain(String(source.contents));
      lines.push(`${source.id} ${sha(firebase ? text.replaceAll(firebase, 'firebase') : text)}`);
      continue;
    }
    if (NOT_PART.includes(source.filePath)) continue;
    const path = resolve(mobile, source.filePath);
    if (source.type === 'dir') {
      const inside = folderLines(realpathSync(path));
      if (!inside.length) throw new Error(`nothing to read in ${path}: the name would miss a change there`);
      lines.push(`${plain(source.filePath)} ${sha(inside.join('\n'))}`);
    } else
      lines.push(`${path === firebase ? 'firebase' : plain(source.filePath)} ${sha(readFileSync(path))}`);
  }
  // Read by plugins, which Expo doesn't look into.
  const prefix = product.id === 'home' ? 'home-' : '';
  for (const file of [`locales/${prefix}nl.json`, `assets/${prefix}notification-icon.png`, CERTIFICATE])
    if (existsSync(join(mobile, file))) lines.push(`${file} ${sha(readFileSync(join(mobile, file)))}`);
  const all = [...new Set(lines)].sort();
  return { name: `${product.slug}-${sha(all.join('\n')).slice(0, 32)}`, lines: all };
}

/** The certificate of the key small updates are signed with: part of the app, so an app only trusts its own. */
export const CERTIFICATE = 'certs/small-updates.pem';

/** The bundle is compiled for one version of the engine, and another one may not read it. */
function hermes() {
  const reactNative = dirname(require.resolve('react-native/package.json'));
  return readFileSync(join(reactNative, 'sdks/hermes-engine/version.properties'), 'utf8');
}

if (basename(process.argv[1] ?? '') === 'android-runtime.mjs') {
  const { releaseEnv } = await import('./release-env.mjs');
  const { name, lines } = await androidRuntime(releaseEnv());
  console.log(process.argv.includes('--sources') ? [...lines, name].join('\n') : name);
}
