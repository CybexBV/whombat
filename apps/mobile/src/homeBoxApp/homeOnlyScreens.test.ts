/**
 * Every page a Home box's own pages open is one the Home-only navigator has (`HomeOnlyRoot`): the managed app opens a
 * Home box there, in a navigator of its own, so a page only `RootNavigator` has (a dashboard's, once) is a button that
 * does nothing. A static guard over the Home pages' `navigation.push|navigate|replace('…')` and the pages a link
 * starts them at (`homeOnlyRoutes`).
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const SRC = fileURLToPath(new URL('../', import.meta.url));

/** A Whombat's own pages: only ever opened inside a Whombat, or where nothing is under the page to go back to. */
const WHOMBAT_ONLY = new Set(['Home', 'Chat', 'Thread']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe('the Home-only navigator', () => {
  const root = readFileSync(join(SRC, 'homeBoxApp/HomeOnlyRoot.tsx'), 'utf8');
  const registered = new Set([...root.matchAll(/<Stack\.Screen\s+name="([A-Za-z]+)"/g)].map((m) => m[1]));

  it('has every page a Home box’s own pages open', () => {
    const opened = new Set<string>();
    for (const file of [...sources(join(SRC, 'screens/homeBox')), ...sources(join(SRC, 'homeBoxApp'))]) {
      for (const m of readFileSync(file, 'utf8').matchAll(
        /navigation\.(?:push|navigate|replace)\(\s*'([A-Za-z]+)'/g,
      ))
        if (m[1]) opened.add(m[1]);
    }
    const missing = [...opened].filter((name) => !registered.has(name) && !WHOMBAT_ONLY.has(name)).sort();
    expect(opened.size).toBeGreaterThan(10);
    expect(missing).toEqual([]);
  });

  it('has every page a link starts the Home-only pages at', () => {
    const starts = readFileSync(join(SRC, 'homeBoxApp/homeOnly.ts'), 'utf8');
    const named = new Set([...starts.matchAll(/\bname: '([A-Za-z]+)'/g)].map((m) => m[1]));
    expect(named.size).toBeGreaterThan(10);
    expect([...named].filter((name) => !registered.has(name)).sort()).toEqual([]);
  });

  it('has the dashboards’ pages', () => {
    for (const name of ['HomeBoxDashboards', 'HomeBoxDashboard', 'HomeBoxDashboardEdit'])
      expect(registered.has(name), name).toBe(true);
  });
});
