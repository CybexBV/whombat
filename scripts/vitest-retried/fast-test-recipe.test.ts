import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));

interface RecipeStep {
  name: string;
  when?: string[];
  include?: string[];
  unless?: string[];
  coveredBy?: string[];
  where?: string;
  inFull?: boolean;
  first?: boolean;
  run: string;
}

interface Recipe {
  steps: RecipeStep[];
  wide?: string[];
  wideUnless?: string[];
  wideIfDeleted?: string[];
  full?: string;
}

function globToRegex(pattern: string): RegExp {
  const p = pattern.replace(/^\/+/, '');
  const anchored = p.replace(/\/+$/, '').includes('/');
  const translate = (s: string): string => {
    let out = '';
    for (let i = 0; i < s.length; ) {
      if (s.startsWith('**/', i)) {
        out += '(?:.*/)?';
        i += 3;
      } else if (s.startsWith('**', i)) {
        out += '.*';
        i += 2;
      } else if (s[i] === '*') {
        out += '[^/]*';
        i += 1;
      } else if (s[i] === '?') {
        out += '[^/]';
        i += 1;
      } else if (s[i] === '{' && s.indexOf('}', i) !== -1) {
        const j = s.indexOf('}', i);
        out += `(?:${s
          .slice(i + 1, j)
          .split(',')
          .map(translate)
          .join('|')})`;
        i = j + 1;
      } else {
        out += s[i]?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') ?? '';
        i += 1;
      }
    }
    return out;
  };
  const body = translate(p.replace(/\/+$/, '')) + (p.endsWith('/') ? '/.*' : '');
  return new RegExp(`^${anchored ? '' : '(?:.*/)?'}${body}$`);
}

function matchesAny(globs: string[] | undefined, path: string): boolean {
  return (globs ?? []).some((g) => globToRegex(g).test(path));
}

function planSteps(recipe: Recipe, changes: Array<[string, string]>) {
  const paths = changes.map(([, p]) => p);
  const wideHit =
    paths.find((p) => matchesAny(recipe.wide, p) && !matchesAny(recipe.wideUnless, p)) ??
    changes.find(([st, p]) => st === 'D' && matchesAny(recipe.wideIfDeleted, p))?.[1] ??
    null;

  const chosen: Array<{ name: string; where: string; coveredBy: string[] }> = [];
  if (wideHit && recipe.full) {
    chosen.push({ name: 'full', where: 'beast', coveredBy: [] });
  }
  for (const s of recipe.steps) {
    const where = s.where ?? 'here';
    const covered = s.inFull === true || (where === 'beast' && s.inFull !== false);
    if (covered && wideHit && recipe.full) continue;
    const triggered = paths.filter(
      (p) => (!s.when?.length || matchesAny(s.when, p)) && !matchesAny(s.unless, p),
    );
    if (triggered.length === 0) continue;
    chosen.push({ name: s.name, where, coveredBy: s.coveredBy ?? [] });
  }
  const active = new Set(chosen.map((s) => s.name));
  return chosen
    .filter((s) => !s.coveredBy.some((c) => active.has(c)))
    .map((s) => ({ name: s.name, where: s.where }));
}

const recipe = JSON.parse(readFileSync(join(ROOT, '.fast-test.json'), 'utf8')) as Recipe;
// A one-off run adds the command running this very test to its temporary recipe. The runner reserves
// that name. Keep checking every repository step, including any new one without a path filter.
recipe.steps = recipe.steps.filter(
  (step) => step.name !== 'one-off' || !step.run.includes('fast-test: the one-off command did not start'),
);

describe('.fast-test.json routing', () => {
  it('avoids full when protocol source and generated contract vectors/conformance change together', () => {
    const steps = planSteps(recipe, [
      ['M', 'packages/protocol/src/session/version.ts'],
      ['M', 'contracts/conformance/src/session-cases.ts'],
      ['M', 'contracts/vectors/session.json'],
      ['M', 'contracts/go/testdata/vectors/session.json'],
    ]);
    const names = steps.map((s) => s.name);
    expect(names).not.toContain('full');
    expect(names).toContain('contracts');
    expect(names).toContain('contracts-conformance');
    expect(names).toContain('dependents-typecheck');
    expect(names).toContain('dependents');
    expect(names).toContain('unit-packages');
  });

  it('runs the seconds-long checks first, also when a wide change sends everything to the build server', () => {
    const names = planSteps(recipe, [
      ['M', 'pnpm-lock.yaml'],
      ['M', 'packages/screen/src/i18n/catalog.ts'],
    ]).map((s) => s.name);
    expect(names).toContain('full');
    const first = recipe.steps.filter((s) => s.first).map((s) => s.name);
    expect(first).toEqual(expect.arrayContaining(['biome', 'decision-ids', 'i18n']));
    expect(names).toEqual(expect.arrayContaining(first));
  });

  it('keeps Go contract source edits wide so appliance builds against contracts/go', () => {
    const steps = planSteps(recipe, [['M', 'contracts/go/protocol/frame.go']]);
    expect(steps.map((s) => s.name)).toContain('full');
    expect(steps.map((s) => s.name)).toContain('contracts');
  });

  it('routes cross-cutting server changes to server-int-all on Beast, and other server edits locally', () => {
    const steps = planSteps(recipe, [['M', 'apps/server/src/db/schema/managed.ts']]);
    const byName = Object.fromEntries(steps.map((s) => [s.name, s.where]));
    expect(byName.full).toBeUndefined();
    expect(byName['server-int-all']).toBe('beast');
    expect(byName['server-dependents-typecheck']).toBe('here');
    expect(byName['cli-int']).toBe('here');
    expect(byName['server-int']).toBeUndefined();

    // An integration test or an ordinary feature edit stays local on Dragon.
    const intOnly = planSteps(recipe, [['M', 'apps/server/src/managed/local-ipc.int.test.ts']]);
    expect(intOnly.every((s) => s.where === 'here')).toBe(true);
    expect(intOnly.map((s) => s.name)).toContain('server-int');
    expect(intOnly.map((s) => s.name)).not.toContain('server-int-all');
    expect(intOnly.map((s) => s.name)).not.toContain('full');

    const featureEdit = planSteps(recipe, [['M', 'apps/server/src/members/service.ts']]);
    expect(featureEdit.every((s) => s.where === 'here')).toBe(true);
    expect(featureEdit.map((s) => s.name)).toContain('server-int');
    expect(featureEdit.map((s) => s.name)).toContain('unit');
  });

  it('routes mobile and web test-helper edits to their own app suites instead of full', () => {
    const mobile = planSteps(recipe, [['M', 'apps/mobile/src/test/render.tsx']]);
    expect(mobile.map((s) => s.name)).toContain('mobile-unit-all');
    expect(mobile.map((s) => s.name)).not.toContain('full');
    expect(mobile.every((s) => s.where === 'here')).toBe(true);

    const mobileTest = planSteps(recipe, [['M', 'apps/mobile/src/test/touch-targets.test.ts']]);
    expect(mobileTest.map((s) => s.name)).not.toContain('mobile-unit-all');
    expect(mobileTest.map((s) => s.name)).toContain('unit');

    const web = planSteps(recipe, [['M', 'apps/web/src/test/renderApp.tsx']]);
    const webByName = Object.fromEntries(web.map((s) => [s.name, s.where]));
    expect(webByName['web-unit-all']).toBe('beast');
    expect(webByName.full).toBeUndefined();
  });

  it('runs the tests that read files from disk for any app or package, whatever else covers its unit tests', () => {
    for (const path of [
      'apps/mobile/src/screens/ChatView.tsx',
      'packages/core/src/ids.ts',
      'packages/brand/src/homeIcon.ts',
    ])
      expect(planSteps(recipe, [['M', path]]).map((s) => s.name)).toContain('tests-that-read-files');
  });

  it('skips inFull local steps when a real wide change triggers full', () => {
    const wide = planSteps(recipe, [
      ['M', 'package.json'],
      ['M', 'apps/server/src/members/service.ts'],
      ['M', 'contracts/vectors/session.json'],
    ]);
    const names = wide.map((s) => s.name);
    expect(names).toContain('full');
    expect(names).toContain('contracts');
    expect(names).not.toContain('server-int');
    expect(names).not.toContain('contracts-conformance');
    expect(names).not.toContain('server-dependents-typecheck');
  });
});
