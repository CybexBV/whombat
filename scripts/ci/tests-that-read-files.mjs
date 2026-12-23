#!/usr/bin/env node
/**
 * Runs the unit tests that read files of the repository from disk (an audit of every screen's source, of the art or
 * the native code) and may see the changed files. `vitest related` follows imports, so it never picks such a test for
 * the file it reads: a change broke one and only the nightly full check noticed.
 *
 * A test counts when it reads files (`fs`) at a place it takes from its own address or the working directory. It runs
 * when its own app or package changed, or when it names the folder of one that did (`'../../mobile/assets/…'`).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PARENTS = ['apps', 'packages', 'tools'];
const READS = /\b(?:readFileSync|readFile|readdirSync|readdir|globSync)\s*\(|import\.meta\.glob|\bls-files\b/;
const FROM_THE_TREE = /import\.meta\.(?:url|dirname|filename)|\b__dirname\b|process\.cwd\(\)/;

/** Whether a test's text says it reads files of the repository itself. */
export const readsTheTree = (text) => READS.test(text) && FROM_THE_TREE.test(text);

/** `apps/mobile` of `apps/mobile/src/x.tsx`; null for a file outside the apps, packages and tools. */
function workspaceOf(path) {
  const [parent, name, rest] = path.replace(/^\.\//, '').split('/');
  return parent && name && rest && PARENTS.includes(parent) ? `${parent}/${name}` : null;
}

/** Of the tests (path and text), those that read files and may see one of the changed files. */
export function selectReaders(tests, changed) {
  const touched = [...new Set(changed.map(workspaceOf).filter((w) => w !== null))];
  const names = touched.map((w) => {
    const folder = w.split('/')[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // As a folder in a path: `../mobile/…`, `apps/mobile` or `'mobile'` handed to `join`; never `@whombat/mobile`.
    return new RegExp(`(?:^|(?<!@whombat)/|['"\`])${folder}(?:[/'"\`]|$)`, 'm');
  });
  return tests
    .filter(({ path, text }) => {
      if (!readsTheTree(text)) return false;
      const own = workspaceOf(path);
      return (own !== null && touched.includes(own)) || names.some((n) => n.test(text));
    })
    .map((t) => t.path)
    .sort();
}

/** Every unit test of the apps, packages and tools (integration tests have their own steps). */
export function unitTests(root) {
  const out = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '--', ...PARENTS],
    { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  );
  return [...new Set(out.split('\n'))]
    .filter((p) => /\.test\.tsx?$/.test(p) && !/\.int\.test\.ts$/.test(p) && existsSync(join(root, p)))
    .map((path) => ({ path, text: readFileSync(join(root, path), 'utf8') }));
}

function main(argv) {
  const printOnly = argv[0] === '--print';
  const picked = selectReaders(unitTests(ROOT), printOnly ? argv.slice(1) : argv);
  if (printOnly || picked.length === 0) {
    console.log(picked.join('\n') || 'No test reads these files from disk.');
    return 0;
  }
  const res = spawnSync('pnpm', ['exec', 'vitest', 'run', ...picked], { cwd: ROOT, stdio: 'inherit' });
  if (res.error) {
    console.error(res.error);
    return 2;
  }
  return res.status ?? 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
