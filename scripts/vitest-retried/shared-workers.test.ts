import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { TestSpecification } from 'vitest/node';
import { withModuleCache, withSharedWorkers } from '../vitest-project.js';
import { LongestFirst } from '../vitest-sequencer.js';

interface SplitConfig {
  test: {
    name?: string;
    isolate?: boolean;
    include?: string[];
    exclude?: string[];
    setupFiles?: string[];
    projects?: Array<{
      extends?: boolean;
      test: {
        name?: string;
        isolate?: boolean;
        sequence?: { groupOrder?: number };
        include?: string[];
        exclude?: string[];
        setupFiles?: string[];
      };
    }>;
  };
}

const workspaces: string[] = [];
afterEach(() => {
  for (const dir of workspaces.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function makeWorkspace(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'shared-workers-'));
  workspaces.push(dir);
  for (const [rel, body] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(join(abs, '..'), { recursive: true });
    writeFileSync(abs, body);
  }
  return pathToFileURL(join(dir, 'vitest.config.ts')).href;
}

describe('withSharedWorkers', () => {
  it('enables isolate: false directly when no test calls module mocks', () => {
    const configUrl = makeWorkspace({
      'src/a.test.ts': 'export const a = 1;\n',
      'src/b.test.ts': 'export const b = 2;\n',
    });
    const out = withSharedWorkers(
      configUrl,
      withModuleCache({
        test: {
          name: '@whombat/example',
          include: ['src/**/*.test.ts'],
          setupFiles: ['./src/setup.ts'],
        },
      }),
    ) as unknown as SplitConfig;

    expect(out.test.name).toBe('@whombat/example');
    expect(out.test.isolate).toBe(false);
    expect(out.test.projects).toBeUndefined();
    expect(out.test.setupFiles?.[0]).toBe('./src/setup.ts');
    expect(out.test.setupFiles?.[1]).toMatch(/vitest-shared-cleanup\.ts$/);
  });

  it('splits vi.mock / vi.doMock / vi.unmock / vi.resetModules files into an isolated sibling project', () => {
    const configUrl = makeWorkspace({
      'src/clean.test.ts': 'import { vi } from "vitest"; vi.fn();\n',
      'src/mocked.test.ts': 'import { vi } from "vitest"; vi.mock("./dep");\n',
      'src/domock.test.ts': 'import { vi } from "vitest"; vi.doMock("./dep");\n',
      'src/reset.test.ts': 'import { vi } from "vitest"; vi.resetModules();\n',
      'src/pinned.test.ts': 'export const ok = true;\n',
      'src/skip.int.test.ts': 'import { vi } from "vitest"; vi.mock("./dep");\n',
    });
    const out = withSharedWorkers(
      configUrl,
      withModuleCache({
        test: {
          name: '@whombat/example',
          include: ['src/**/*.test.ts'],
          exclude: ['src/**/*.int.test.ts'],
          setupFiles: ['./src/setup.ts'],
        },
      }),
      { extraIsolated: ['src/pinned.test.ts'] },
    ) as unknown as SplitConfig;

    expect(out.test.name).toBe('@whombat/example');
    expect(out.test.include).toBeUndefined();
    expect(out.test.setupFiles).toBeUndefined();
    expect(out.test.projects).toHaveLength(2);

    const [shared, isolated] = out.test.projects ?? [];
    expect(shared?.extends).toBe(true);
    expect(shared?.test.name).toBe('shared');
    expect(shared?.test.isolate).toBe(false);
    expect(shared?.test.sequence?.groupOrder).toBe(0);
    expect(shared?.test.include).toEqual(['src/**/*.test.ts']);
    expect(shared?.test.exclude).toContain('src/**/*.int.test.ts');
    expect(shared?.test.exclude).toContain('src/mocked.test.ts');
    expect(shared?.test.exclude).toContain('src/domock.test.ts');
    expect(shared?.test.exclude).toContain('src/reset.test.ts');
    expect(shared?.test.exclude).toContain('src/pinned.test.ts');
    expect(shared?.test.exclude).not.toContain('src/clean.test.ts');
    expect(shared?.test.setupFiles?.[0]).toBe('./src/setup.ts');
    expect(shared?.test.setupFiles?.[1]).toMatch(/vitest-shared-cleanup\.ts$/);

    expect(isolated?.extends).toBe(true);
    expect(isolated?.test.name).toBe('isolated');
    expect(isolated?.test.isolate).toBe(true);
    expect(isolated?.test.sequence?.groupOrder).toBe(1);
    expect(isolated?.test.include).toEqual([
      'src/domock.test.ts',
      'src/mocked.test.ts',
      'src/pinned.test.ts',
      'src/reset.test.ts',
    ]);
    expect(isolated?.test.setupFiles).toEqual(['./src/setup.ts']);
  });
});

describe('LongestFirst sequencer', () => {
  function spec(
    name: string,
    file: string,
    isolate: boolean,
    groupOrder = isolate ? 1 : 0,
  ): TestSpecification {
    return {
      moduleId: `/repo/${file}`,
      project: {
        name,
        config: { isolate, sequence: { groupOrder } },
      },
    } as unknown as TestSpecification;
  }

  it('keeps shared projects contiguous, heaviest-first, ahead of isolated files', async () => {
    const durations: Record<string, { duration: number; failed: boolean }> = {
      'light:a.ts': { duration: 500, failed: false },
      'light:b.ts': { duration: 100, failed: false },
      'heavy:c.ts': { duration: 400, failed: false },
      'heavy:d.ts': { duration: 900, failed: false },
      'iso-a:e.ts': { duration: 200, failed: false },
      'iso-b:f.ts': { duration: 800, failed: false },
    };
    const ctx = {
      config: { root: '/repo' },
      cache: {
        getFileTestResults: (k: string) => durations[k],
        getFileStats: () => undefined,
      },
    };
    const sequencer = new LongestFirst(ctx as never);
    const ordered = await sequencer.sort([
      spec('iso-a', 'e.ts', true),
      spec('light', 'b.ts', false),
      spec('heavy', 'c.ts', false),
      spec('iso-b', 'f.ts', true),
      spec('light', 'a.ts', false),
      spec('heavy', 'd.ts', false),
    ]);

    expect(ordered.map((s) => `${s.project.name}:${s.moduleId.slice(6)}`)).toEqual([
      'heavy:d.ts',
      'heavy:c.ts',
      'light:a.ts',
      'light:b.ts',
      'iso-b:f.ts',
      'iso-a:e.ts',
    ]);
  });

  it('keeps the files of one environment together, so a worker keeps the modules it loaded', async () => {
    const root = mkdtempSync(join(tmpdir(), 'sequencer-'));
    const file = (name: string, environment?: string) => {
      const comment = environment ? `/** @vitest-environment ${environment} */\n` : '';
      writeFileSync(join(root, name), `${comment}export {};\n`);
      return {
        moduleId: join(root, name),
        project: {
          name: 'client',
          config: { isolate: false, environment: 'node', sequence: { groupOrder: 0 } },
        },
      } as unknown as TestSpecification;
    };
    // Without an earlier run's times, as in public CI: the size decides.
    const sizes: Record<string, number> = {
      'a.ts': 9000,
      'b.ts': 8000,
      'c.ts': 7000,
      'd.ts': 6000,
      'e.ts': 5000,
    };
    const sequencer = new LongestFirst({
      config: { root },
      cache: {
        getFileTestResults: () => undefined,
        getFileStats: (key: string) => ({ size: sizes[key.slice('client:'.length)] ?? 0 }),
      },
    } as never);
    try {
      const ordered = await sequencer.sort([
        file('e.ts'),
        file('d.ts', 'jsdom'),
        file('c.ts'),
        file('b.ts', 'jsdom'),
        file('a.ts'),
      ]);
      expect(ordered.map((s) => s.moduleId.slice(root.length + 1))).toEqual([
        'a.ts',
        'c.ts',
        'e.ts',
        'b.ts',
        'd.ts',
      ]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
