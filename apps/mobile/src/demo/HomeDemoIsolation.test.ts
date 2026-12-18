/**
 * Whombat Home's demo build stays apart from the app people use (docs/decisions/product-apps.md). Its start is a
 * condition on `EXPO_PUBLIC_WHOMBAT_MODE` written where it is used in `boot/home.tsx`, which Expo turns into a constant
 * that leaves a release bundle without the demo; in a demo build the phone's who's-home tasks and reports never start.
 * Nothing else loads the demo's files, and they load none of the phone's own Home, account, Control, notifications,
 * widget, location or tasks. The demo's homes open in the Home-only navigator itself, so a page added there shows here
 * too; what that navigator does with the phone stays out for the demo's device (`HomeDemoRoot.render.test.tsx`). A
 * static read of the sources, as `boot/products.test.ts` reads them.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(join(APP, file), 'utf8');

/** The condition, as Expo inlines it: written in the file that uses it, never through a constant of another module. */
const FIXTURES = "process.env.EXPO_PUBLIC_WHOMBAT_MODE === 'fixtures'";

/** The end of the expression that starts at `from`: the first of `stops` outside brackets and strings. */
function branchEnd(source: string, from: number, stops: string): number {
  let depth = 0;
  for (let i = from; i < source.length; i++) {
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

/** The source as a build that isn't a demo keeps it: each `FIXTURES ? demo : app` keeps its `app` side. */
function keptOutsideDemo(source: string): string {
  let out = source;
  for (let at = out.indexOf(FIXTURES); at >= 0; at = out.indexOf(FIXTURES, at + 1)) {
    const ask = /^\s*\?/.exec(out.slice(at + FIXTURES.length));
    if (!ask) continue;
    const thenStart = at + FIXTURES.length + ask[0].length;
    const thenEnd = branchEnd(out, thenStart, ':');
    const elseEnd = branchEnd(out, thenEnd + 1, ';,');
    out = `${out.slice(0, at)}(${out.slice(thenEnd + 1, elseEnd).trim()})${out.slice(elseEnd)}`;
  }
  return out;
}

/** Every module a source names: imported (types too), required or imported when it runs. */
function specifiers(source: string): string[] {
  const code = source.replace(/^\s*(?:\/\/|\/?\*).*$/gm, '');
  return [
    ...[...code.matchAll(/\bfrom\s*['"]([^'"]+)['"]/g)].map((m) => m[1] ?? ''),
    // `typeof import(…)` names a type only.
    ...[...code.matchAll(/(?<![\w$.]|typeof\s)(?:require|import)\(\s*['"]([^'"]+)['"]\s*\)/g)].map(
      (m) => m[1] ?? '',
    ),
  ];
}

/** The body of a function declared in `source`, from its name to its closing brace. */
function bodyOf(source: string, name: string): string {
  const start = source.indexOf(`function ${name}(`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  const open = source.indexOf('{', source.indexOf(')', start));
  return source.slice(open, branchEnd(source, open + 1, '') + 1);
}

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

/** The demo's own files (its tests aside). */
const DEMO_FILES = readdirSync(join(APP, 'src/demo'))
  .filter((name) => /^HomeDemo.*\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
  .map((name) => `src/demo/${name}`);

/**
 * What the phone's own Home is: its key and list, the real app and its first screen, the account and its page, Control,
 * the home used last, notifications and the shade, the widget, who's home and the phone's location, the stores, the
 * phone's own modules, and Whombat's demo world.
 */
const REAL = [
  /\/homeBoxApp\/(?:native|HomeProductApp|HomeAccountRoot|HomeWelcome|phoneHomes)$/,
  /\/managed\/(?:HomeOnlyPages|env|cloudSession|secureStore|usePush|nativePush|watchAppUpdates|AppUpdatePrompt)$/,
  /\/managed\/(?:AccountScreen|lastBox)$/,
  /\/push\//,
  /\/live\//,
  /\/homePresence\//,
  /\/lib\/storage$/,
  /\/modules\//,
  /^expo-(?:notifications|location|task-manager)$/,
  /(?:^|\/)(?:DemoRoot|session)$/,
];

describe('Whombat Home’s demo build', () => {
  const boot = read('src/boot/home.tsx');

  it('starts only in a demo build, by the condition written where Expo inlines it', () => {
    const start = bodyOf(boot, 'startHome');
    const pick = start.indexOf(`${FIXTURES}\n      ? (require('../demo/HomeDemoRoot')`);
    expect(pick).toBeGreaterThan(0);
    // The demo goes before anything of the real app is loaded.
    expect(start.indexOf("require('../homeBoxApp/HomeProductApp')")).toBeGreaterThan(pick);
    expect(specifiers(start).filter((s) => s.includes('/demo/'))).toEqual(['../demo/HomeDemoRoot']);
    // A build that isn't a demo keeps no demo and no made-up home.
    expect(specifiers(keptOutsideDemo(boot)).filter((s) => /\/(?:demo|fixtures)\//.test(s))).toEqual([]);
  });

  it('starts no who’s-home task or report in a demo build', () => {
    const body = bodyOf(boot, 'bootHome');
    const stop = body.indexOf(`if (${FIXTURES}) return;`);
    expect(stop).toBeGreaterThan(0);
    expect(body.indexOf('require(')).toBeGreaterThan(stop);
  });

  it('is loaded by nothing but the demo build’s start', () => {
    const loaders: string[] = [];
    for (const file of [join(APP, 'index.ts'), ...sources(join(APP, 'src'))]) {
      const name = relative(APP, file);
      if (DEMO_FILES.includes(name)) continue;
      if (specifiers(readFileSync(file, 'utf8')).some((s) => /(?:^|\/)demo\/HomeDemo/.test(s)))
        loaders.push(name);
    }
    expect(loaders).toEqual(['src/boot/home.tsx']);
  });

  it('loads none of the phone’s own Home, account, notifications, widget, location or tasks itself', () => {
    expect(DEMO_FILES).toEqual(
      expect.arrayContaining(['src/demo/HomeDemoRoot.tsx', 'src/demo/HomeDemoHomes.ts']),
    );
    const found = DEMO_FILES.flatMap((file) =>
      specifiers(read(file))
        .filter((s) => REAL.some((r) => r.test(s)))
        .map((s) => `${file} → ${s}`),
    );
    expect(found).toEqual([]);
  });

  it('opens its homes in Home’s own navigator, with no copy of it', () => {
    expect(specifiers(read('src/demo/HomeDemoRoot.tsx'))).toContain('../homeBoxApp/HomeOnlyRoot');
    const copies = DEMO_FILES.filter((file) =>
      /createNativeStackNavigator|<Stack\.Screen\b/.test(read(file)),
    );
    expect(copies).toEqual([]);
  });
});
