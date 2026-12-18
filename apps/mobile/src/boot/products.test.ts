/**
 * Each app loads only its own code (docs/decisions/product-apps.md). A Whombat build leaves Whombat Home's native modules
 * out of the app and a Home build Whombat's (plugins/with-product-modules.cjs), so code that reaches one of those in the
 * other app ends that app. A static walk over the app's imports and `require`s, from each app's start: the switch in
 * index.ts and App.tsx loads neither, Whombat's start reaches none of Home's modules, pages or key, and Home's none of
 * Whombat's.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../', import.meta.url));

/** The native modules each build leaves out, as the build plugin names them. */
function leftOut(name: 'homeOnly' | 'workOnly'): string[] {
  const plugin = readFileSync(join(APP, 'plugins/with-product-modules.cjs'), 'utf8');
  const list = new RegExp(`const ${name} = \\[([^\\]]*)\\]`).exec(plugin)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
}

/** Whombat Home's own start, pages, phone services and key: never in Whombat. */
const HOME_CODE = [
  'src/boot/home.tsx',
  'src/homeBoxApp/HomeProductApp.tsx',
  'src/homeBoxApp/HomeOnlyRoot.tsx',
  'src/homeBoxApp/native.ts',
  'src/homePresence/',
  'src/live/HomeWidgetTaps.tsx',
  'src/managed/HomeOnlyPages.tsx',
  'src/screens/homeBox/HomeScreen.tsx',
];
/** Whombat's own start, its managed app, navigator, demo world and share capture: never in Whombat Home. */
const WHOMBAT_CODE = [
  'src/boot/whombat.tsx',
  'src/managed/ManagedApp.tsx',
  'src/managed/ApplianceRoot.tsx',
  'src/navigation/RootNavigator.tsx',
  'src/navigation/ShareIntentBridge.tsx',
  'src/demo/DemoRoot.tsx',
];

/**
 * Whombat's files that still reach Home's code while the separation goes on in their own changes (Manage your boxes,
 * the name menu and the first screen; passkeys and the Account screen; the Inbox's homes; Ask Whombat). The walk stops
 * at them, and each must still reach Home's code, so this list only gets shorter.
 */
const WHOMBAT_SEPARATING = new Set<string>([
  'src/all/homes.tsx',
  'src/managed/AccountScreen.tsx',
  'src/managed/CommunityApp.tsx',
  'src/managed/ManageWhombats.tsx',
  'src/managed/MobilePersonalSignIn.ts',
  'src/managed/YourPasskey.tsx',
  'src/managed/YourPasskeyAccountRow.tsx',
  'src/managed/YourPasskeySignIn.tsx',
  'src/managed/migration/useMobilePasskeyMigration.ts',
  'src/screens/ThreadScreen.tsx',
  'src/settings/WhombatsSheet.tsx',
  'src/ui/whombatButton.tsx',
]);
/**
 * The same for Whombat Home's files that still reach Whombat's code: the profile photo's picker, which Home's Account
 * screen reaches through the settings pages and a Home build leaves out.
 */
const HOME_SEPARATING = new Set<string>(['src/settings/photo.ts']);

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
function loads(file: string): string[] {
  // Comment lines go first: a comment that names a module loads nothing.
  const code = readFileSync(file, 'utf8').replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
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

/** The app's own files and the modules they load, from `entries`, not going past `stops` or any file `skip` names. */
function walk(entries: string[], stops: Set<string>, skip: (spec: string) => boolean = () => false): Walk {
  const files = new Map<string, string | null>();
  const modules = new Map<string, string>();
  const queue = entries.map((e) => join(APP, e)).filter((f) => existsSync(f));
  for (const f of queue) files.set(relative(APP, f), null);
  while (queue.length > 0) {
    const file = queue.shift() as string;
    const here = relative(APP, file);
    if (stops.has(here)) continue;
    for (const spec of loads(file)) {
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
    expect(workOnly).toEqual(
      expect.arrayContaining(['expo-share-intent', 'expo-image-picker', 'whombat-voice']),
    );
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
    const shared = walk(['index.ts', 'src/App.tsx'], new Set(), boots);
    expect(reached(shared, [...HOME_CODE, ...WHOMBAT_CODE], [...homeOnly, ...workOnly])).toEqual([]);
  });

  it('starts Whombat without Whombat Home’s modules, pages or key', () => {
    const w = walk(['src/boot/whombat.tsx'], WHOMBAT_SEPARATING);
    expect(w.files.size).toBeGreaterThan(100);
    expect(reached(w, HOME_CODE, homeOnly)).toEqual([]);
  });

  it('starts Whombat Home without Whombat’s modules or pages', () => {
    const w = walk(['src/boot/home.tsx'], HOME_SEPARATING);
    expect(w.files.has('src/homePresence/tasks.ts')).toBe(true);
    expect(reached(w, WHOMBAT_CODE, workOnly)).toEqual([]);
  });

  it('keeps only files that still reach the other app on the lists of those being separated', () => {
    const stale = (list: Set<string>, code: string[], natives: string[]) =>
      [...list].filter((file) => reached(walk([file], new Set()), code, natives).length === 0);
    expect(stale(WHOMBAT_SEPARATING, HOME_CODE, homeOnly)).toEqual([]);
    expect(stale(HOME_SEPARATING, WHOMBAT_CODE, workOnly)).toEqual([]);
  });
});
