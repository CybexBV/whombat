/**
 * Each app loads only its own code (docs/decisions/product-apps.md). A Whombat build leaves Whombat Home's native modules
 * out of the app and a Home build Whombat's (plugins/with-product-modules.cjs), so code that reaches one of those in the
 * other app ends that app. A static walk over the app's imports and `require`s, from each app's start: the switch in
 * index.ts and App.tsx loads neither, Whombat's start reaches none of Home's modules, pages or key, and Home's none of
 * Whombat's.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppProduct } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import { keptFor } from '../test/keptFor';

const APP = fileURLToPath(new URL('../../', import.meta.url));

/** The native modules each build leaves out, as the build plugin names them. */
function leftOut(name: 'homeOnly' | 'workOnly'): string[] {
  const plugin = readFileSync(join(APP, 'plugins/with-product-modules.cjs'), 'utf8');
  const list = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(plugin)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
}

/** Whombat Home's own start, pages, phone services, demo and key: never in Whombat. */
const HOME_CODE = [
  'src/boot/home.tsx',
  'src/voice/homeRecorder.ts',
  'src/demo/HomeDemoRoot.tsx',
  'src/demo/HomeDemoHomes.ts',
  'src/homeBoxApp/',
  'src/homePresence/',
  'src/live/HomeWidgetTaps.tsx',
  'src/managed/HomeOnlyPages.tsx',
  'src/screens/homeBox/',
];
/** Whombat's own start, its managed app, navigator, demo world, work areas and art: never in Whombat Home. */
const WHOMBAT_CODE = [
  'src/boot/whombat.tsx',
  'src/managed/ManagedApp.tsx',
  'src/managed/ApplianceRoot.tsx',
  'src/managed/usePush.ts',
  'src/navigation/RootNavigator.tsx',
  'src/navigation/ShareIntentBridge.tsx',
  'src/navigation/routes.ts',
  'src/navigation/hooks.ts',
  'src/settings/SettingsPages.tsx',
  'src/screens/feedback.ts',
  'src/all/',
  // Only the in-memory recorder and the permission helper belong in Home.
  ...readdirSync(join(APP, 'src/voice'), { recursive: true })
    .filter((name) => name !== 'homeRecorder.ts' && name !== 'permissionPause.ts')
    .map((name) => `src/voice/${name}`),
  'src/demo/DemoRoot.tsx',
  'src/demo/LookAround.tsx',
  'src/demo/CommunityDemo.tsx',
  'src/demo/session.ts',
  'src/avatars/dailyFiles.ts',
  'src/avatars/dustyFiles.ts',
  'src/avatars/figureFiles.ts',
  'src/avatars/files.ts',
  'src/avatars/lookFiles.ts',
  'src/data/shareInbox.ts',
  'src/data/dashboard.ts',
  'src/data/hostStatus.ts',
  'src/data/nativeMenu.ts',
  'src/managed/HostCharts.tsx',
  'src/managed/BackupsOverview.tsx',
  'src/ui/places.tsx',
];

const EXTENSIONS = [
  '.ts',
  '.tsx',
  '.native.ts',
  '.native.tsx',
  '.android.ts',
  '.android.tsx',
  '.ios.ts',
  '.ios.tsx',
];

/** Every file a relative import names, one per platform where there are several; none when it isn't there yet. */
function filesOf(from: string, spec: string): string[] {
  const base = resolve(dirname(from), spec);
  if (existsSync(base) && statSync(base).isFile()) return [base];
  const own = EXTENSIONS.map((e) => base + e).filter((f) => existsSync(f));
  if (own.length > 0) return own;
  return EXTENSIONS.map((e) => join(base, `index${e}`)).filter((f) => existsSync(f));
}

/** What a file loads when it runs: imports that aren't types only, `export … from`, `require(…)` and `import(…)`. */
function loads(file: string, product?: AppProduct, release = false): string[] {
  // Comment lines go first: a comment that names a module loads nothing.
  const source = readFileSync(file, 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
  const code = product ? keptFor(source, product, { release }) : source;
  const specs: string[] = [];
  for (const m of code.matchAll(/^\s*(?:import|export)\s+(type\s+)?([^;]*?)\s*from\s*['"]([^'"]+)['"]/gms)) {
    const clause = (m[2] ?? '').trim();
    const named = /^\{([\s\S]*)\}$/.exec(clause)?.[1];
    const typesOnly = (named ?? 'value')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .every((s) => s.startsWith('type '));
    if (!m[1] && !typesOnly && m[3]) specs.push(m[3]);
  }
  for (const m of code.matchAll(/^\s*import\s+['"]([^'"]+)['"]/gm)) if (m[1]) specs.push(m[1]);
  for (const m of code.matchAll(/(?<![\w$.])require\(\s*['"]([^'"]+)['"]\s*\)/g)) if (m[1]) specs.push(m[1]);
  for (const m of code.matchAll(/(?<![\w$.]|typeof\s)import\(\s*['"]([^'"]+)['"]\s*\)/g))
    if (m[1]) specs.push(m[1]);
  return specs;
}

interface Walk {
  /** Each file reached (relative to apps/mobile), with the file that loaded it. */
  files: Map<string, string | null>;
  /** Each package or local native module reached, with the file that loaded it. */
  modules: Map<string, string>;
}

/** The app's own files and the modules they load, from `entries`, following this build’s side of each product switch. */
function walk(
  entries: string[],
  product?: AppProduct,
  skip: (spec: string) => boolean = () => false,
  release = false,
): Walk {
  const files = new Map<string, string | null>();
  const modules = new Map<string, string>();
  const queue = entries.map((e) => join(APP, e)).filter((f) => existsSync(f));
  for (const f of queue) files.set(relative(APP, f), null);
  while (queue.length > 0) {
    const file = queue.shift() as string;
    const here = relative(APP, file);
    for (const spec of loads(file, product, release)) {
      if (skip(spec)) continue;
      if (!spec.startsWith('.')) {
        if (!modules.has(spec)) modules.set(spec, here);
        continue;
      }
      for (const next of filesOf(file, spec)) {
        const name = relative(APP, next);
        if (name.startsWith('modules/')) {
          const local = name.split('/')[1] ?? name;
          if (!modules.has(local)) modules.set(local, here);
          continue;
        }
        if (files.has(name)) continue;
        files.set(name, here);
        queue.push(next);
      }
    }
  }
  return { files, modules };
}

/** How a file was reached, for a failure that says where to cut. */
function chain(w: Walk, file: string): string {
  const out = [file];
  for (let at = w.files.get(file); at; at = w.files.get(at)) out.unshift(at);
  return out.join(' → ');
}

/** What of `code` and `natives` the walk reached, each with the way it was reached. */
function reached(w: Walk, code: string[], natives: string[]): string[] {
  const found: string[] = [];
  for (const file of w.files.keys())
    if (code.some((c) => (c.endsWith('/') ? file.startsWith(c) : file === c))) found.push(chain(w, file));
  for (const [module, from] of w.modules)
    if (natives.some((n) => module === n || module.startsWith(`${n}/`)))
      found.push(`${chain(w, from)} → ${module}`);
  return found.sort();
}

describe('each app loads only its own code', () => {
  const homeOnly = leftOut('homeOnly');
  const workOnly = leftOut('workOnly');
  const boots = (spec: string) => /\/boot\/(?:home|whombat)$/.test(spec);

  it('reads both lists of left-out modules from the build plugin', () => {
    expect(homeOnly).toEqual(expect.arrayContaining(['expo-location', 'expo-task-manager', 'whombat-lan']));
    expect([...homeOnly, ...workOnly]).not.toContain('expo-image-picker');
    expect([...homeOnly, ...workOnly]).not.toContain('whombat-voice');
    expect(workOnly).toContain('expo-share-intent');
  });

  it('picks the app in index.ts and App.tsx by the build’s product, loading neither app otherwise', () => {
    for (const file of ['index.ts', 'src/App.tsx']) {
      const code = readFileSync(join(APP, file), 'utf8');
      // Written where it is used, so Expo's value of it leaves a release bundle only the one branch.
      const pick = code.indexOf("process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home'");
      expect(pick, file).toBeGreaterThan(0);
      expect(code.indexOf("boot/home'"), file).toBeGreaterThan(pick);
      expect(code.indexOf("boot/whombat'"), file).toBeGreaterThan(code.indexOf("boot/home'"));
    }
    const shared = walk(['index.ts', 'src/App.tsx'], undefined, boots);
    expect(reached(shared, [...HOME_CODE, ...WHOMBAT_CODE], [...homeOnly, ...workOnly])).toEqual([]);
  });

  it('starts Whombat without Whombat Home’s modules, pages or key', () => {
    const w = walk(['src/boot/whombat.tsx'], 'whombat');
    expect(w.files.size).toBeGreaterThan(100);
    expect(w.files.has('src/voice/nativeRecorder.ts')).toBe(true);
    expect(w.modules.has('whombat-voice')).toBe(true);
    expect(reached(w, HOME_CODE, homeOnly)).toEqual([]);
  });

  it('starts Whombat Home without Whombat’s modules or pages', () => {
    const w = walk(['src/boot/home.tsx'], 'home');
    expect(w.files.has('src/homePresence/tasks.ts')).toBe(true);
    expect(w.files.has('src/voice/homeRecorder.ts')).toBe(true);
    expect(w.modules.has('whombat-voice')).toBe(true);
    expect(reached(w, WHOMBAT_CODE, workOnly)).toEqual([]);
  });

  it('keeps fixture and demo modules out of the release Home product entry', () => {
    const entry = walk(['src/homeBoxApp/HomeProductApp.tsx'], 'home', undefined, true);
    expect(reached(entry, ['src/fixtures/', 'src/demo/'], workOnly)).toEqual([]);
    const boot = walk(['src/boot/home.tsx'], 'home', undefined, true);
    expect(reached(boot, ['src/fixtures/', 'src/demo/'], workOnly)).toEqual([]);
  });
});
