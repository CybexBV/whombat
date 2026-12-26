/**
 * Whombat Home's own app loads none of Whombat's native parts and none of Whombat's screens. A Home build leaves the
 * work-only native modules out (`plugins/with-product-modules.cjs`), so a module that imports one, however far down,
 * fails the moment it runs. A static walk over the app's own imports from its entry, `import` and `require` alike.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const ENTRY = join(APP, 'src/homeBoxApp/HomeProductApp.tsx');

/** The native modules only Whombat's build has, as `plugins/with-product-modules.cjs` names them. */
function workOnlyModules(): string[] {
  const plugin = readFileSync(join(APP, 'plugins/with-product-modules.cjs'), 'utf8');
  const list = /const workOnly = \[([^\]]*)\]/.exec(plugin)?.[1] ?? '';
  return [...list.matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
}

/** Whombat's own app: its root, a Whombat's tabs, the joined Whombats and its demo world. */
const WHOMBAT_SCREENS = [
  'src/managed/ManagedApp.tsx',
  'src/managed/ApplianceRoot.tsx',
  'src/managed/CommunityApp.tsx',
  'src/navigation/RootNavigator.tsx',
  'src/voice/nativeRecorder.ts',
  'src/demo/DemoRoot.tsx',
];

function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  for (const file of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')])
    if (existsSync(file) && statSync(file).isFile()) return file;
  return null;
}

/** Every file the entry reaches, and the way to it; type-only imports don't load anything. */
function reach(entry: string) {
  const from = new Map<string, string | null>([[entry, null]]);
  const packages = new Map<string, string>();
  const queue = [entry];
  for (let file = queue.shift(); file; file = queue.shift()) {
    const source = readFileSync(file, 'utf8').replace(
      /^\s*import type [\s\S]*?from\s+['"][^'"]+['"];?/gm,
      '',
    );
    for (const m of source.matchAll(
      /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm,
    )) {
      const spec = m[1] ?? '';
      const local = resolveLocal(file, spec);
      // A package by its name, the app's own native modules (`modules/<name>`) by their folder.
      const loaded = spec.startsWith('.') ? relative(APP, local ?? resolve(dirname(file), spec)) : spec;
      if (!packages.has(loaded)) packages.set(loaded, file);
      if (!local) continue;
      if (from.has(local)) continue;
      from.set(local, file);
      queue.push(local);
    }
  }
  const way = (file: string | null | undefined): string[] => {
    const out: string[] = [];
    for (let at = file; at; at = from.get(at)) out.unshift(relative(APP, at));
    return out;
  };
  return { files: [...from.keys()], packages, way };
}

describe('Whombat Home’s own app', () => {
  const graph = reach(ENTRY);

  it('reaches the Home pages from its entry', () => {
    expect(graph.files.map((f) => relative(APP, f))).toContain('src/homeBoxApp/HomeOnlyRoot.tsx');
    expect(workOnlyModules()).toContain('expo-share-intent');
    expect(workOnlyModules()).not.toContain('whombat-voice');
    expect(workOnlyModules()).not.toContain('expo-image-picker');
    expect(graph.packages.has('expo-image-picker')).toBe(true);
    expect(graph.packages.has('modules/whombat-voice/index.ts')).toBe(true);
    expect(graph.packages.has('@whombat/client/voice')).toBe(false);
  });

  it('loads no native module only Whombat’s build has', () => {
    const banned = workOnlyModules();
    const found = [...graph.packages]
      .filter(([spec]) =>
        banned.some(
          (name) => spec === name || spec.startsWith(`${name}/`) || spec.startsWith(`modules/${name}`),
        ),
      )
      .map(([spec, file]) => `${spec} ← ${graph.way(file).reverse().join(' ← ')}`);
    expect(found).toEqual([]);
  });

  it('loads none of Whombat’s own screens', () => {
    const found = WHOMBAT_SCREENS.map((file) => join(APP, file))
      .filter((file) => graph.files.includes(file))
      .map((file) => graph.way(file).reverse().join(' ← '));
    expect(found).toEqual([]);
  });
});
