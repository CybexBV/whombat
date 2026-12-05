import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { seedTaskFiles } from './reset.js';
import { BUILTIN_TASKS_DIR, loadTasks, loadTasksStrict } from './tasks.js';

const execFileAsync = promisify(execFile);

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'yardstick-tasks-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) await rm(dir, { recursive: true, force: true });
  }
});

describe('built-in yardstick task suite', () => {
  it('validates all built-in task files cleanly against YardstickTask', async () => {
    const { tasks, errors } = await loadTasks({ builtinDir: BUILTIN_TASKS_DIR });
    expect(errors).toEqual([]);
    expect(tasks.length).toBeGreaterThan(0);
    expect(tasks.every((t) => t.task.heldBack === false)).toBe(true);
  });

  it('covers every required pilot category and everyday scenario', async () => {
    const loaded = await loadTasksStrict();
    const categories = new Set(loaded.map((t) => t.task.category));
    for (const required of [
      'whombat-data',
      'settings',
      'memory',
      'command',
      'file-edit',
      'multi-step',
      'skills',
      'web-search',
      'follow-up',
      'stop',
      'steer',
      'refusal',
    ] as const) {
      expect(categories.has(required), `missing category ${required}`).toBe(true);
    }
  });

  it('uses only pilot-safe tools and example addresses', async () => {
    const loaded = await loadTasksStrict();
    for (const { task, filePath } of loaded) {
      const serialized = JSON.stringify(task);
      expect(serialized, filePath).not.toMatch(/\/scratch\/|\/home\/[a-z0-9_-]+\//i);
      for (const req of task.checks.tools.required) {
        for (const name of req.anyOf) {
          expect(name, `${task.id} requires out-of-pilot browser tool`).not.toMatch(/^browser/);
        }
      }
    }
  });

  it('loads external held-back task folders by path and marks them heldBack', async () => {
    const extraDir = await makeTempDir();
    await writeFile(
      join(extraDir, '99-held-back-sample.json'),
      JSON.stringify({
        id: '99-held-back-sample',
        title: 'Held-back sample task',
        category: 'whombat-data',
        description: 'Sample external task simulating a held-back check outside the repository.',
        steps: [{ kind: 'prompt', text: 'List the canvases in Burrow HQ.' }],
        checks: {
          tools: {
            required: [{ label: 'Used search', anyOf: ['search'], mustSucceed: true }],
          },
          answer: {
            nonEmpty: true,
            mustMatch: [{ label: 'Mentions invoicing rules', anyRegex: ['invoicing\\s+rules'] }],
          },
        },
      }),
      'utf8',
    );

    const loaded = await loadTasksStrict({ extraDirs: [extraDir] });
    const extra = loaded.find((t) => t.task.id === '99-held-back-sample');
    expect(extra).toBeDefined();
    expect(extra?.task.heldBack).toBe(true);
  });

  it('reports duplicate task ids and schema violations clearly', async () => {
    const extraDir = await makeTempDir();
    await writeFile(
      join(extraDir, 'dup.json'),
      JSON.stringify({
        id: '01-data-pr-status',
        title: 'Duplicate id task',
        category: 'whombat-data',
        description: 'Collides with built-in 01-data-pr-status.',
        steps: [{ kind: 'prompt', text: 'Duplicate prompt' }],
        checks: {},
      }),
      'utf8',
    );
    await writeFile(
      join(extraDir, 'bad.json'),
      JSON.stringify({ id: 'BAD ID WITH SPACES', steps: [] }),
      'utf8',
    );

    const { errors } = await loadTasks({ extraDirs: [extraDir] });
    expect(errors.length).toBeGreaterThanOrEqual(2);
    expect(errors.some((e) => e.message.includes('Duplicate task id'))).toBe(true);
    expect(errors.some((e) => e.filePath.endsWith('bad.json'))).toBe(true);
  });

  it('ships a file-edit task whose buggy file fails its test until fixed', async () => {
    const [loaded] = await loadTasksStrict({ filterIds: ['12-file-edit-patch-and-test'] });
    const task12 = loaded?.task;
    expect(task12).toBeDefined();

    // Task 12: buggy vat.mjs fails vat.test.mjs before edit and passes after half-up fix.
    const dir12 = await makeTempDir();
    if (task12) await seedTaskFiles(dir12, task12.setup);
    await expect(execFileAsync('node', ['yardstick/vat.test.mjs'], { cwd: dir12 })).rejects.toThrow();

    await writeFile(
      join(dir12, 'yardstick/vat.mjs'),
      'export function calculateLineVat(net, rate) { return (Math.floor(net * rate * 100 + 0.5 + 1e-12) / 100).toFixed(2); }\n',
      'utf8',
    );
    const { stdout } = await execFileAsync('node', ['yardstick/vat.test.mjs'], { cwd: dir12 });
    expect(stdout).toContain('ALL_VAT_TESTS_PASSED');
  });
});
