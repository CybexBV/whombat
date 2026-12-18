/**
 * Each app's sign-in loads only its own parts. A build leaves the other app's native modules out
 * (`plugins/with-product-modules.cjs`), so a module that imports one, however far down, fails the moment it runs; and
 * the Whombat app opens no home, so its sign-in never loads Home's. A static walk over the app's own imports, `import`
 * and `require` alike, that follows only this app's side of a `EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home' ? … : …` gate,
 * as the bundler keeps only that side.
 */
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AppProduct } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const GATE = /process\.env\.EXPO_PUBLIC_WHOMBAT_PRODUCT\s*===\s*'home'\s*\?/g;

/** The native modules only the other app's build has, as `plugins/with-product-modules.cjs` names them. */
function otherAppModules(product: AppProduct): string[] {
  const plugin = readFileSync(join(APP, 'plugins/with-product-modules.cjs'), 'utf8');
  const list = new RegExp(`const ${product === 'home' ? 'workOnly' : 'homeOnly'} = \\[([^\\]]*)\\]`).exec(
    plugin,
  )?.[1];
  return [...(list ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1] ?? '');
}

/** The end of the expression that starts at `from`: the first `:` (or `stop`) outside brackets and strings. */
function branchEnd(source: string, from: string | number, stops: string): number {
  let depth = 0;
  for (let i = Number(from); i < source.length; i++) {
    const c = source[i] as string;
    if (c === "'" || c === '"' || c === '`') {
      for (i++; i < source.length && source[i] !== c; i++) if (source[i] === '\\') i++;
    } else if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      if (depth === 0) return i;
      depth--;
    } else if (depth === 0 && stops.includes(c)) return i;
  }
  return source.length;
}

/** The source as `product`'s bundle keeps it: the other side of each product gate taken out. */
function keptFor(source: string, product: AppProduct): string {
  let out = source;
  for (let m = GATE.exec(out); m; m = GATE.exec(out)) {
    const thenStart = m.index + m[0].length;
    const thenEnd = branchEnd(out, thenStart, ':');
    const elseEnd = branchEnd(out, thenEnd + 1, ';,');
    const kept = product === 'home' ? out.slice(thenStart, thenEnd) : out.slice(thenEnd + 1, elseEnd);
    out = `${out.slice(0, m.index)}(${kept.trim()})${out.slice(elseEnd)}`;
    GATE.lastIndex = m.index + 1;
  }
  GATE.lastIndex = 0;
  return out;
}

function resolveLocal(from: string, spec: string): string | null {
  if (!spec.startsWith('.')) return null;
  const base = resolve(dirname(from), spec);
  for (const file of [base, `${base}.ts`, `${base}.tsx`, join(base, 'index.ts'), join(base, 'index.tsx')])
    if (existsSync(file) && statSync(file).isFile()) return file;
  return null;
}

/** Every file `product`'s bundle loads from `entries`, the packages it loads, and the way to each. */
function reach(entries: readonly string[], product: AppProduct) {
  const from = new Map<string, string | null>(entries.map((e) => [join(APP, e), null]));
  const packages = new Map<string, string>();
  const queue = [...from.keys()];
  for (let file = queue.shift(); file; file = queue.shift()) {
    // Types load nothing: `import type`, `export type` and `typeof import(…)`.
    const source = keptFor(readFileSync(file, 'utf8'), product)
      .replace(/^\s*(?:import|export) type [\s\S]*?from\s+['"][^'"]+['"];?/gm, '')
      .replace(/typeof import\(\s*['"][^'"]+['"]\s*\)/g, '');
    for (const m of source.matchAll(
      /(?:\bfrom\s+|\bimport\s*\(\s*|\brequire\s*\(\s*|^\s*import\s+)['"]([^'"]+)['"]/gm,
    )) {
      const spec = m[1] ?? '';
      const local = resolveLocal(file, spec);
      const loaded = spec.startsWith('.') ? relative(APP, local ?? resolve(dirname(file), spec)) : spec;
      if (!packages.has(loaded)) packages.set(loaded, file);
      if (!local || from.has(local)) continue;
      from.set(local, file);
      queue.push(local);
    }
  }
  const way = (file: string | null | undefined): string => {
    const out: string[] = [];
    for (let at = file; at; at = from.get(at)) out.push(relative(APP, at));
    return out.join(' ← ');
  };
  const files = [...from.keys()].map((f) => relative(APP, f));
  return { files, packages, way, wayTo: (file: string) => way(join(APP, file)) };
}

function nativeFound(graph: ReturnType<typeof reach>, banned: readonly string[]): string[] {
  return [...graph.packages]
    .filter(([spec]) =>
      banned.some(
        (name) => spec === name || spec.startsWith(`${name}/`) || spec.startsWith(`modules/${name}`),
      ),
    )
    .map(([spec, file]) => `${spec} ← ${graph.way(file)}`);
}

/** The Home app's sign-in: its links, email and QR code, the passkey touch, and the Account screen. */
const HOME_SIGN_IN = [
  'src/managed/incomingHome.ts',
  'src/managed/signInProduct.ts',
  'src/managed/phoneSignIn.ts',
  'src/managed/PhoneSignInScreens.tsx',
  'src/managed/yourPasskeyHome.ts',
  'src/managed/YourPasskeySignInHome.tsx',
  'src/managed/AccountScreen.tsx',
  'src/homeBoxApp/personalSignIn.ts',
];

/** The Whombat app's sign-in: links, the passkey touch and card, the move to your passkey, and the Account screen. */
const WHOMBAT_SIGN_IN = [
  'src/managed/incoming.ts',
  'src/managed/signInProduct.ts',
  'src/managed/PhoneSignInScreens.tsx',
  'src/managed/YourPasskey.tsx',
  'src/managed/YourPasskeySignIn.tsx',
  'src/managed/MobilePersonalSignIn.ts',
  'src/managed/phonePasskeySignIn.ts',
  'src/managed/migration/useMobilePasskeyMigration.ts',
  'src/managed/AccountScreen.tsx',
];

/** Whombat's own sign-in, which the Home app never loads. */
const WHOMBAT_ONLY = [
  'src/managed/YourPasskey.tsx',
  'src/managed/YourPasskeySignIn.tsx',
  'src/managed/MobilePersonalSignIn.ts',
  'src/managed/phonePasskeySignIn.ts',
  'src/managed/migration/useMobilePasskeyMigration.ts',
];

/** Home's sign-in at a home, which the Whombat app never loads: it opens no home. */
const HOME_ONLY = [
  'src/homeBoxApp/personalSignIn.ts',
  'src/homeBoxApp/AccountPasskeyPart.tsx',
  'src/managed/yourPasskeyHome.ts',
  'src/managed/YourPasskeySignInHome.tsx',
];

describe('the product gate', () => {
  it('keeps only the side of the build it is for', () => {
    const source = `const A = process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home' ? (require('./a'), f({ x: 1 })) : g(':'); next();`;
    expect(keptFor(source, 'home')).toContain("require('./a')");
    expect(keptFor(source, 'home')).not.toContain('g(');
    expect(keptFor(source, 'whombat')).not.toContain("require('./a')");
    expect(keptFor(source, 'whombat')).toContain("(g(':')); next();");
  });
});

describe('the Home app’s sign-in', () => {
  const graph = reach(HOME_SIGN_IN, 'home');

  it('reaches Home’s passkey card through the Account screen', () => {
    expect(graph.files).toContain('src/homeBoxApp/AccountPasskeyPart.tsx');
  });

  it('loads none of Whombat’s sign-in', () => {
    expect(WHOMBAT_ONLY.filter((f) => graph.files.includes(f)).map(graph.wayTo)).toEqual([]);
  });

  it('loads no native module only Whombat’s build has, but the photo picker of Settings', () => {
    // Settings' profile photo reaches the picker from the Account screen until it is split off for Home.
    const found = nativeFound(graph, otherAppModules('home')).filter(
      (way) => !(way.startsWith('expo-image-picker ') && way.includes('src/settings/')),
    );
    expect(found).toEqual([]);
  });
});

describe('the Whombat app’s sign-in', () => {
  const graph = reach(WHOMBAT_SIGN_IN, 'whombat');

  it('reaches Whombat’s passkey card through the Account screen', () => {
    expect(graph.files).toContain('src/managed/YourPasskey.tsx');
  });

  it('loads none of Home’s sign-in at a home', () => {
    expect(HOME_ONLY.filter((f) => graph.files.includes(f)).map(graph.wayTo)).toEqual([]);
  });

  it('loads no native module only Home’s build has', () => {
    expect(nativeFound(graph, otherAppModules('whombat'))).toEqual([]);
  });
});
