#!/usr/bin/env node
/**
 * Runs `vitest related` scoped to the Vitest projects that can actually be affected by the changed files, instead of
 * asking Vitest to crawl the import graph of all ~36 workspace projects (~45 s startup overhead before the first test).
 *
 * How it stays sound:
 * - Reads workspace dependencies from every `package.json` under `packages/*`, `apps/*`, and `tools/*`.
 * - Scans relative cross-workspace imports (`../`) via `git grep` so undeclared test imports (e.g. digger -> agent-runtime)
 *   are always included in the reverse-dependency graph.
 * - Always includes every non-workspace Vitest project listed in root `vitest.config.ts` (`scripts/*`, `contracts/conformance`,
 *   `apps/web/css-modules`), which are small and often import shared packages by relative path.
 * - Reads each project's real Vitest `name` from its `vitest.config.*` (e.g. `apps/mobile` -> `whombat-pictures`).
 * - Falls back to unscoped `vitest related` (all projects) if any file falls outside known workspace packages or if
 *   anything cannot be read cleanly.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, normalize, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const WORKSPACE_PARENTS = ['packages', 'apps', 'tools'];
const VITEST_CONFIG_RE = /^vitest\.config\.(?:ts|mts|cts|js|mjs|cjs)$/;
const RELATIVE_IMPORT_RE = /(?:from|import)\s*\(?\s*['"](\.\.[^'"]+)['"]/g;

function readIfExists(path) {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}

function findVitestConfig(dirAbs) {
  if (!existsSync(dirAbs)) return null;
  const match = readdirSync(dirAbs).find((entry) => VITEST_CONFIG_RE.test(entry));
  return match ? join(dirAbs, match) : null;
}

function vitestProjectName(configAbs) {
  const text = readIfExists(configAbs);
  if (!text) return null;
  const match = /\bname\s*:\s*['"]([^'"]+)['"]/.exec(text);
  return match?.[1] ?? null;
}

function parseRootVitestProjects(root) {
  const raw = readIfExists(join(root, 'vitest.config.ts'));
  if (!raw) return null;
  const block = /projects\s*:\s*\[([\s\S]*?)\]/.exec(raw)?.[1];
  if (!block) return null;
  const patterns = [...block.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]);
  if (patterns.length === 0) return null;
  const dirs = [];
  for (const pattern of patterns) {
    if (pattern.endsWith('/*')) {
      const parent = pattern.slice(0, -2);
      const parentAbs = join(root, parent);
      if (!existsSync(parentAbs)) continue;
      for (const entry of readdirSync(parentAbs, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const rel = `${parent}/${entry.name}`;
        if (findVitestConfig(join(root, rel))) dirs.push(rel);
      }
    } else if (findVitestConfig(join(root, pattern))) {
      dirs.push(pattern);
    }
  }
  return [...new Set(dirs)].sort();
}

function workspacePackages(root) {
  const dirToPkg = new Map();
  const pkgToDir = new Map();
  const directDeps = new Map();
  for (const parent of WORKSPACE_PARENTS) {
    const parentAbs = join(root, parent);
    if (!existsSync(parentAbs)) continue;
    for (const entry of readdirSync(parentAbs, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const rel = `${parent}/${entry.name}`;
      const raw = readIfExists(join(root, rel, 'package.json'));
      if (!raw) continue;
      let pkg;
      try {
        pkg = JSON.parse(raw);
      } catch {
        return null;
      }
      if (typeof pkg.name !== 'string' || !pkg.name) continue;
      dirToPkg.set(rel, pkg.name);
      pkgToDir.set(pkg.name, rel);
      const deps = new Set();
      for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies']) {
        const group = pkg[field];
        if (group && typeof group === 'object') {
          for (const dep of Object.keys(group)) deps.add(dep);
        }
      }
      directDeps.set(pkg.name, deps);
    }
  }
  return { dirToPkg, pkgToDir, directDeps };
}

function relativeCrossPackageEdges(root, dirToPkg) {
  let stdout;
  try {
    stdout = execFileSync(
      'git',
      [
        'grep',
        '-I',
        '--untracked',
        '-E',
        '(from|import)[[:space:]]*\\(?[[:space:]]*[\'"]\\.\\./',
        '--',
        ...WORKSPACE_PARENTS,
      ],
      { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 },
    );
  } catch (err) {
    // git grep exits 1 when nothing matches; any other error fails safe so we run all projects.
    if (err && typeof err === 'object' && 'status' in err && err.status === 1) return [];
    return null;
  }
  const edges = [];
  for (const line of stdout.split('\n')) {
    const sep = line.indexOf(':');
    if (sep <= 0) continue;
    const fileRel = line.slice(0, sep);
    const code = line.slice(sep + 1);
    const parts = fileRel.split('/');
    const fromDir = parts.length >= 2 ? `${parts[0]}/${parts[1]}` : null;
    const fromPkg = fromDir ? dirToPkg.get(fromDir) : null;
    if (!fromPkg) continue;
    RELATIVE_IMPORT_RE.lastIndex = 0;
    for (const match of code.matchAll(RELATIVE_IMPORT_RE)) {
      const targetAbs = resolve(root, dirname(fileRel), match[1]);
      const targetRel = normalize(relative(root, targetAbs)).replaceAll('\\', '/');
      const targetParts = targetRel.split('/');
      const toDir = targetParts.length >= 2 ? `${targetParts[0]}/${targetParts[1]}` : null;
      const toPkg = toDir ? dirToPkg.get(toDir) : null;
      if (toPkg && toPkg !== fromPkg) edges.push([fromPkg, toPkg]);
    }
  }
  return edges;
}

/**
 * Returns the sorted Vitest `--project` names that can be affected by `files`, or `null` to run all projects unscoped.
 */
export function selectProjects(root, files) {
  if (!Array.isArray(files) || files.length === 0) return null;
  const projectDirs = parseRootVitestProjects(root);
  if (!projectDirs || projectDirs.length === 0) return null;
  const ws = workspacePackages(root);
  if (!ws) return null;
  const { dirToPkg, pkgToDir, directDeps } = ws;

  const allVitestNames = new Set();
  const pkgToVitestName = new Map();
  const alwaysInclude = new Set();

  for (const dir of projectDirs) {
    const configAbs = findVitestConfig(join(root, dir));
    const vName = configAbs ? vitestProjectName(configAbs) : null;
    if (!vName) return null;
    allVitestNames.add(vName);
    const pkgName = dirToPkg.get(dir);
    if (pkgName) {
      pkgToVitestName.set(pkgName, vName);
    } else {
      alwaysInclude.add(vName);
    }
  }

  // Build reverse dependency graph across all workspace packages (both package.json deps and relative imports).
  const revDeps = new Map();
  const addEdge = (fromPkg, toPkg) => {
    if (!pkgToDir.has(fromPkg) || !pkgToDir.has(toPkg) || fromPkg === toPkg) return;
    let set = revDeps.get(toPkg);
    if (!set) {
      set = new Set();
      revDeps.set(toPkg, set);
    }
    set.add(fromPkg);
  };
  for (const [fromPkg, deps] of directDeps) {
    for (const toPkg of deps) addEdge(fromPkg, toPkg);
  }
  const relEdges = relativeCrossPackageEdges(root, dirToPkg);
  if (relEdges === null) return null;
  for (const [fromPkg, toPkg] of relEdges) addEdge(fromPkg, toPkg);

  // Map every changed file to its owning workspace package; fall back to all projects if any file is outside them.
  const sortedDirs = [...dirToPkg.keys()].sort((a, b) => b.length - a.length);
  const touchedPkgs = new Set();
  for (const rawFile of files) {
    const clean = rawFile.replace(/^\.\//, '').replaceAll('\\', '/');
    const ownerDir = sortedDirs.find((dir) => clean === dir || clean.startsWith(`${dir}/`));
    if (!ownerDir) return null;
    touchedPkgs.add(dirToPkg.get(ownerDir));
  }

  // Transitive reverse-dependency closure.
  const affectedPkgs = new Set(touchedPkgs);
  const queue = [...touchedPkgs];
  while (queue.length > 0) {
    const cur = queue.pop();
    for (const dep of revDeps.get(cur) ?? []) {
      if (!affectedPkgs.has(dep)) {
        affectedPkgs.add(dep);
        queue.push(dep);
      }
    }
  }

  const selected = new Set(alwaysInclude);
  for (const pkg of affectedPkgs) {
    const vName = pkgToVitestName.get(pkg);
    if (vName) selected.add(vName);
  }
  if (selected.size === 0 || selected.size >= allVitestNames.size) return null;
  return [...selected].sort();
}

function main(argv) {
  const printOnly = argv[0] === '--print';
  const files = printOnly ? argv.slice(1) : argv;
  if (files.length === 0) process.exit(0);
  const projects = selectProjects(ROOT, files);
  if (printOnly) {
    console.log(projects ? projects.join('\n') : '(all projects)');
    process.exit(0);
  }
  const args = ['exec', 'vitest', 'related', '--run', '--passWithNoTests'];
  if (projects) {
    for (const p of projects) args.push('--project', p);
  }
  args.push(...files);
  const res = spawnSync('pnpm', args, { cwd: ROOT, stdio: 'inherit' });
  if (res.error) {
    console.error(res.error);
    process.exit(2);
  }
  process.exit(res.status ?? 1);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2));
}
