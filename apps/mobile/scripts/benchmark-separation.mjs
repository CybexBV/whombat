#!/usr/bin/env node
// Release Metro export + Hermes bytecode + module-graph benchmark for the Whombat / Whombat Home split.
//
// Runs non-publishing local Metro release exports (`expo export:embed --dev false --minify true`) using
// the target repo's own `apps/mobile/metro.config.cjs` wrapped via `EXPO_OVERRIDE_METRO_CONFIG` to capture
// the live Metro `ReadOnlyGraph` without modifying any repository files, then compiles the emitted JS
// bundle with the repo's pinned `hermesc -emit-binary -O`.
//
// Usage:
//   node apps/mobile/scripts/benchmark-separation.mjs [options]
//     --root <dir>              Target Whombat repo root (default: repo containing this script)
//     --product <name>          combined | whombat | home (repeatable; default: combined)
//     --platforms <list>        Comma-separated: android,ios (default: android,ios)
//     --ref <label>             Revision label stored in output metadata
//     --max-workers <n>         Metro worker count (default: min(cpus, 16))
//     --out <file>              Write compact JSON report to file
//     --compare <before.json>   Compare this run against an earlier JSON report
//     --check                   Exit non-zero if a split product includes forbidden native modules or screens
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { cpus, platform as hostPlatform, tmpdir } from 'node:os';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '../../..');

// Matches apps/mobile/plugins/with-product-modules.cjs (work-only vs home-only native modules).
export const WORK_ONLY_NATIVE = ['expo-share-intent', 'expo-image-picker', 'whombat-voice'];
export const HOME_ONLY_NATIVE = ['expo-location', 'expo-task-manager', 'whombat-lan', 'whombat-battery'];

const HERMES_MAGIC = Buffer.from([0xc6, 0x1f, 0xbc, 0x03, 0xc1, 0x03, 0x19, 0x1f]);

export function toPosix(filePath) {
  return filePath.replace(/\\/g, '/');
}

/** Extract the innermost npm package name from a normal or pnpm virtual-store path. */
export function extractPackageName(relPath) {
  const posix = toPosix(relPath);
  const marker = 'node_modules/';
  const idx = posix.lastIndexOf(marker);
  if (idx === -1) return null;
  const rest = posix.slice(idx + marker.length);
  if (!rest || rest.startsWith('.')) return null;
  const parts = rest.split('/');
  if (parts[0]?.startsWith('@') && parts.length >= 2) return `${parts[0]}/${parts[1]}`;
  return parts[0] ?? null;
}

/** Compact display label for import chains (shortens pnpm virtual store paths). */
export function displayModulePath(relPath) {
  const posix = toPosix(relPath);
  const marker = 'node_modules/';
  const idx = posix.lastIndexOf(marker);
  if (idx === -1) return posix;
  return `npm:${posix.slice(idx + marker.length)}`;
}

/** Extract workspace local native module name (`apps/mobile/modules/<name>/...`). */
export function extractLocalNativeModule(relPath) {
  const m = /^apps\/mobile\/modules\/([^/]+)\//.exec(toPosix(relPath));
  return m ? m[1] : null;
}

/** Match a normalized path against a work-only or home-only native module name. */
export function matchesNativeModule(relPath, moduleName) {
  if (moduleName.startsWith('whombat-')) {
    return extractLocalNativeModule(relPath) === moduleName || extractPackageName(relPath) === moduleName;
  }
  return extractPackageName(relPath) === moduleName;
}

const HOME_APP_PATHS = [
  /^apps\/mobile\/src\/homeBoxApp\//,
  /^apps\/mobile\/src\/homePresence\//,
  /^apps\/mobile\/src\/live\/[Hh]omeWidget/,
  /^apps\/mobile\/src\/managed\/(HomeOnly|homeLinkOpen|homeStart|homeAppUpdate|ManageWhombatsHomes|useHomeBox)/,
  /^apps\/mobile\/src\/navigation\/homeLinks/,
  /^apps\/mobile\/modules\/(whombat-lan|whombat-battery)\//,
];

const HOME_SCREEN_PATHS = [
  /^apps\/mobile\/src\/screens\/homeBox\//,
  /^apps\/mobile\/src\/homeBoxApp\/(HomeOnlyRoot|HomeProductApp|dashboardScreens|screens|.*(?:Page|Screen))\.[jt]sx?$/,
];

const HOME_PACKAGE_PATHS = [
  /^packages\/home-api\//,
  /^packages\/client\/src\/(homeBox|homeBoxApp)\//,
  /^packages\/client\/src\/i18n\/messages\/(home|dash)/,
];

const WORK_APP_PATHS = [
  /^apps\/mobile\/src\/all\//,
  /^apps\/mobile\/src\/voice\//,
  /^apps\/mobile\/src\/live\/(LiveActivity|StatusWidget|statusWidget)/,
  /^apps\/mobile\/src\/navigation\/ShareIntentBridge/,
  /^apps\/mobile\/src\/data\/shareInbox/,
  /^apps\/mobile\/modules\/whombat-voice\//,
];

const WORK_PACKAGE_PATHS = [
  /^packages\/canvas-schema\//,
  /^packages\/client\/src\/(finance|hosts|voice|chat|connections|home|skillLibrary)\//,
  /^packages\/client\/src\/(pullRequests|runs|schedules|digger|automation|teamReports|trackerItem|vault|delegationAi|codeTokens|mermaid)/,
  /^packages\/client\/src\/i18n\/messages\/(chatWork|connectionsHosts|finance|github|vault|allWhombats|desk)/,
];

const FIXTURE_PATHS = [
  /^packages\/fixtures\//,
  /^apps\/mobile\/src\/fixtures\//,
  /^apps\/mobile\/src\/demo\//,
];

/**
 * Mutually-exclusive classification of a normalized module path for mobile separation accounting.
 * Note: `apps/mobile/src/screens/home/` and `packages/client/src/home/` are Whombat (work) Burrow overview.
 */
export function classifyMobileModule(relPath) {
  const p = toPosix(relPath);
  if (extractPackageName(p) !== null) return 'nodeModules';
  if (FIXTURE_PATHS.some((re) => re.test(p))) return 'fixturesAndDemo';
  if (HOME_SCREEN_PATHS.some((re) => re.test(p))) return 'homeScreens';
  if (HOME_APP_PATHS.some((re) => re.test(p))) return 'homeApp';
  if (HOME_PACKAGE_PATHS.some((re) => re.test(p))) return 'homePackages';
  if (/^apps\/mobile\/src\/screens\//.test(p)) return 'workScreens';
  if (WORK_APP_PATHS.some((re) => re.test(p))) return 'workApp';
  if (WORK_PACKAGE_PATHS.some((re) => re.test(p))) return 'workPackages';
  if (/^apps\/mobile\//.test(p)) return 'mobileShared';
  if (/^packages\//.test(p)) return 'workspaceShared';
  return 'other';
}

/** Breadth-first shortest path from `start` to any node matching `predicate` in an adjacency map. */
export function findShortestPath(adjacency, start, predicate) {
  if (!start || !adjacency.has(start)) return null;
  if (predicate(start)) return [start];
  const parent = new Map([[start, null]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i += 1) {
    const cur = queue[i];
    const nextList = adjacency.get(cur) ?? [];
    for (const next of nextList) {
      if (parent.has(next)) continue;
      parent.set(next, cur);
      if (predicate(next)) {
        const path = [];
        let node = next;
        while (node !== null) {
          path.push(node);
          node = parent.get(node) ?? null;
        }
        return path.reverse();
      }
      queue.push(next);
    }
  }
  return null;
}

function makePathNormalizer(repoRoot) {
  const realRoot = toPosix(realpathSync(repoRoot));
  const rawRoot = toPosix(resolve(repoRoot));
  const cache = new Map();
  return (input) => {
    if (!input || typeof input !== 'string') return '';
    const cached = cache.get(input);
    if (cached !== undefined) return cached;
    let resolved = input;
    if (input.startsWith('/') || /^[A-Za-z]:[\\/]/.test(input)) {
      try {
        resolved = realpathSync(input);
      } catch {
        resolved = resolve(input);
      }
    }
    const posix = toPosix(resolved);
    let out = posix;
    if (posix.startsWith(`${realRoot}/`)) out = posix.slice(realRoot.length + 1);
    else if (posix.startsWith(`${rawRoot}/`)) out = posix.slice(rawRoot.length + 1);
    cache.set(input, out);
    return out;
  };
}

function bucketSummaryInit() {
  return { moduleCount: 0, transformedBytes: 0 };
}

function topEntries(map, limit, keyField = 'id') {
  return [...map.entries()]
    .sort((a, b) => b[1].transformedBytes - a[1].transformedBytes || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([key, v]) => ({ [keyField]: key, ...v }));
}

function topModulesFromList(modules, limit) {
  return [...modules]
    .sort((a, b) => b.transformedBytes - a.transformedBytes || a.path.localeCompare(b.path))
    .slice(0, limit)
    .map((m) => ({ path: displayModulePath(m.path), transformedBytes: m.transformedBytes }));
}

/**
 * Analyze a raw Metro graph snapshot `{ entryPoint, preModules, modules }`.
 * Pure over the snapshot object (paths already normalized or normalized with `repoRoot`).
 */
export function analyzeMetroGraph(rawGraph, { product = 'combined', repoRoot = null } = {}) {
  const norm = repoRoot ? makePathNormalizer(repoRoot) : (p) => toPosix(p);
  const entryPoint = norm(rawGraph.entryPoint);

  // Deduplicate modules by normalized path in case symlinks caused multiple keys.
  const moduleMap = new Map();
  for (const mod of rawGraph.modules ?? []) {
    const path = norm(mod.path);
    if (!path) continue;
    const deps = [];
    for (const dep of mod.deps ?? []) {
      const target = norm(typeof dep === 'string' ? dep : dep.path);
      if (target) deps.push(target);
    }
    const existing = moduleMap.get(path);
    if (existing) {
      existing.transformedBytes = Math.max(existing.transformedBytes, mod.transformedBytes ?? 0);
      for (const d of deps) existing.depsSet.add(d);
    } else {
      moduleMap.set(path, {
        path,
        transformedBytes: mod.transformedBytes ?? 0,
        types: mod.types ?? [],
        depsSet: new Set(deps),
      });
    }
  }

  const adjacency = new Map();
  const reverseAdj = new Map();
  for (const [path, info] of moduleMap) {
    const sortedDeps = [...info.depsSet].sort();
    adjacency.set(path, sortedDeps);
    if (!reverseAdj.has(path)) reverseAdj.set(path, []);
    for (const dep of sortedDeps) {
      let arr = reverseAdj.get(dep);
      if (!arr) {
        arr = [];
        reverseAdj.set(dep, arr);
      }
      arr.push(path);
    }
  }
  for (const arr of reverseAdj.values()) arr.sort();

  const buckets = {
    homeScreens: bucketSummaryInit(),
    homeApp: bucketSummaryInit(),
    homePackages: bucketSummaryInit(),
    workScreens: bucketSummaryInit(),
    workApp: bucketSummaryInit(),
    workPackages: bucketSummaryInit(),
    fixturesAndDemo: bucketSummaryInit(),
    mobileShared: bucketSummaryInit(),
    workspaceShared: bucketSummaryInit(),
    nodeModules: bucketSummaryInit(),
    other: bucketSummaryInit(),
  };
  const bucketModules = Object.fromEntries(Object.keys(buckets).map((k) => [k, []]));

  const npmPackages = new Map();
  const localNativeModules = new Map();
  const expoAndRnPackages = new Map();
  const workspaceDirs = new Map();
  let assetModuleCount = 0;
  let jsModuleCount = 0;
  let totalTransformedBytes = 0;

  for (const info of moduleMap.values()) {
    const cat = classifyMobileModule(info.path);
    buckets[cat].moduleCount += 1;
    buckets[cat].transformedBytes += info.transformedBytes;
    bucketModules[cat].push(info);
    totalTransformedBytes += info.transformedBytes;

    if (info.types.some((t) => t.includes('asset'))) assetModuleCount += 1;
    else jsModuleCount += 1;

    const pkg = extractPackageName(info.path);
    if (pkg) {
      const prev = npmPackages.get(pkg) ?? { moduleCount: 0, transformedBytes: 0 };
      prev.moduleCount += 1;
      prev.transformedBytes += info.transformedBytes;
      npmPackages.set(pkg, prev);

      if (
        pkg === 'expo' ||
        pkg.startsWith('expo-') ||
        pkg.startsWith('@expo/') ||
        pkg === 'react-native' ||
        pkg.startsWith('react-native-') ||
        pkg.startsWith('@react-native')
      ) {
        const prevNative = expoAndRnPackages.get(pkg) ?? { moduleCount: 0, transformedBytes: 0 };
        prevNative.moduleCount += 1;
        prevNative.transformedBytes += info.transformedBytes;
        expoAndRnPackages.set(pkg, prevNative);
      }
    } else {
      const localMod = extractLocalNativeModule(info.path);
      if (localMod) {
        const prev = localNativeModules.get(localMod) ?? {
          moduleCount: 0,
          transformedBytes: 0,
          directImporters: new Set(),
        };
        prev.moduleCount += 1;
        prev.transformedBytes += info.transformedBytes;
        for (const imp of reverseAdj.get(info.path) ?? []) {
          if (extractLocalNativeModule(imp) !== localMod) prev.directImporters.add(displayModulePath(imp));
        }
        localNativeModules.set(localMod, prev);
      }
      const parts = info.path.split('/');
      const dirKey = parts.length >= 4 ? parts.slice(0, 4).join('/') : parts.slice(0, -1).join('/') || '.';
      const prevDir = workspaceDirs.get(dirKey) ?? { moduleCount: 0, transformedBytes: 0 };
      prevDir.moduleCount += 1;
      prevDir.transformedBytes += info.transformedBytes;
      workspaceDirs.set(dirKey, prevDir);
    }
  }

  const inspectNativeList = (names) =>
    names.map((name) => {
      const matched = [...moduleMap.values()].filter((m) => matchesNativeModule(m.path, name));
      const directImporters = new Set();
      for (const m of matched) {
        for (const imp of reverseAdj.get(m.path) ?? []) {
          if (!matchesNativeModule(imp, name)) directImporters.add(displayModulePath(imp));
        }
      }
      const chain = matched.length
        ? findShortestPath(adjacency, entryPoint, (p) => matchesNativeModule(p, name))
        : null;
      return {
        name,
        present: matched.length > 0,
        moduleCount: matched.length,
        transformedBytes: matched.reduce((sum, m) => sum + m.transformedBytes, 0),
        directImporters: [...directImporters].sort(),
        shortestChain: chain ? chain.map(displayModulePath) : null,
      };
    });

  const workOnlyNative = inspectNativeList(WORK_ONLY_NATIVE);
  const homeOnlyNative = inspectNativeList(HOME_ONLY_NATIVE);

  const inspectGroupSeams = (groupNames, limit = 15) => {
    const inGroup = new Set();
    for (const g of groupNames) {
      for (const m of bucketModules[g]) inGroup.add(m.path);
    }
    const seams = [];
    const seen = new Set();
    for (const target of inGroup) {
      for (const imp of reverseAdj.get(target) ?? []) {
        if (inGroup.has(imp)) continue;
        const key = `${imp} -> ${target}`;
        if (seen.has(key)) continue;
        seen.add(key);
        seams.push({ from: displayModulePath(imp), to: displayModulePath(target) });
      }
    }
    seams.sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
    const chain = inGroup.size ? findShortestPath(adjacency, entryPoint, (p) => inGroup.has(p)) : null;
    return {
      totalSeams: seams.length,
      sampleSeams: seams.slice(0, limit),
      shortestChain: chain ? chain.map(displayModulePath) : null,
    };
  };

  const homeTotal = {
    moduleCount:
      buckets.homeScreens.moduleCount + buckets.homeApp.moduleCount + buckets.homePackages.moduleCount,
    transformedBytes:
      buckets.homeScreens.transformedBytes +
      buckets.homeApp.transformedBytes +
      buckets.homePackages.transformedBytes,
  };
  const workTotal = {
    moduleCount:
      buckets.workScreens.moduleCount + buckets.workApp.moduleCount + buckets.workPackages.moduleCount,
    transformedBytes:
      buckets.workScreens.transformedBytes +
      buckets.workApp.transformedBytes +
      buckets.workPackages.transformedBytes,
  };

  const forbiddenForProduct =
    product === 'whombat'
      ? {
          nativeModules: homeOnlyNative.filter((x) => x.present).map((x) => x.name),
          crossProductScreenCount: buckets.homeScreens.moduleCount,
          crossProductTotalModules: homeTotal.moduleCount,
          crossProductTotalBytes: homeTotal.transformedBytes,
        }
      : product === 'home'
        ? {
            nativeModules: workOnlyNative.filter((x) => x.present).map((x) => x.name),
            crossProductScreenCount: buckets.workScreens.moduleCount,
            crossProductTotalModules: workTotal.moduleCount,
            crossProductTotalBytes: workTotal.transformedBytes,
          }
        : null;

  const preModules = (rawGraph.preModules ?? []).map((p) => ({
    path: displayModulePath(norm(p.path)),
    transformedBytes: p.transformedBytes ?? 0,
  }));

  return {
    entryPoint: displayModulePath(entryPoint),
    totals: {
      moduleCount: moduleMap.size,
      jsModuleCount,
      assetModuleCount,
      preModuleCount: preModules.length,
      preModuleBytes: preModules.reduce((s, p) => s + p.transformedBytes, 0),
      transformedBytes: totalTransformedBytes,
    },
    buckets,
    productTotals: {
      home: {
        ...homeTotal,
        screens: buckets.homeScreens,
        app: buckets.homeApp,
        packages: buckets.homePackages,
        seams: inspectGroupSeams(['homeScreens', 'homeApp', 'homePackages']),
        topScreens: topModulesFromList(bucketModules.homeScreens, 10),
      },
      work: {
        ...workTotal,
        screens: buckets.workScreens,
        app: buckets.workApp,
        packages: buckets.workPackages,
        seams: inspectGroupSeams(['workScreens', 'workApp', 'workPackages']),
        topScreens: topModulesFromList(bucketModules.workScreens, 10),
      },
      fixturesAndDemo: {
        ...buckets.fixturesAndDemo,
        seams: inspectGroupSeams(['fixturesAndDemo'], 10),
        topModules: topModulesFromList(bucketModules.fixturesAndDemo, 10),
      },
    },
    nativeModules: {
      workOnly: workOnlyNative,
      homeOnly: homeOnlyNative,
      localWorkspaceModules: [...localNativeModules.entries()]
        .sort((a, b) => b[1].transformedBytes - a[1].transformedBytes || a[0].localeCompare(b[0]))
        .map(([name, v]) => ({
          name,
          moduleCount: v.moduleCount,
          transformedBytes: v.transformedBytes,
          directImporters: [...v.directImporters].sort(),
        })),
      expoAndReactNativePackages: topEntries(expoAndRnPackages, 40, 'package'),
    },
    forbiddenForProduct,
    topNpmPackages: topEntries(npmPackages, 20, 'package'),
    topWorkspaceDirs: topEntries(workspaceDirs, 20, 'dir'),
    topWorkspaceModules: topModulesFromList(
      [...moduleMap.values()].filter((m) => extractPackageName(m.path) === null),
      20,
    ),
  };
}

function resolveHermesc(mobileDir) {
  const override = process.env.REACT_NATIVE_OVERRIDE_HERMES_DIR;
  const plat = hostPlatform();
  const platformExec =
    plat === 'darwin'
      ? 'osx-bin/hermesc'
      : plat === 'linux'
        ? 'linux64-bin/hermesc'
        : plat === 'win32'
          ? 'win64-bin/hermesc.exe'
          : null;
  if (!platformExec) throw new Error(`Unsupported host platform for hermesc: ${plat}`);

  const mobileRequire = createRequire(join(mobileDir, 'package.json'));
  const rnRoot = dirname(mobileRequire.resolve('react-native/package.json'));
  const rnRequire = createRequire(join(rnRoot, 'package.json'));

  const candidates = [];
  if (override) candidates.push(join(override, 'build/bin/hermesc'));
  candidates.push(join(rnRoot, 'ReactAndroid/hermes-engine/build/hermes/bin/hermesc'));
  try {
    const hcRoot = dirname(rnRequire.resolve('hermes-compiler/package.json'));
    candidates.push(join(hcRoot, 'hermesc', platformExec));
  } catch {
    // Older RN places hermesc under react-native/sdks/hermesc.
  }
  candidates.push(join(rnRoot, 'sdks/hermesc', platformExec));

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  throw new Error(`Could not locate hermesc from ${mobileDir}. Checked: ${candidates.join(', ')}`);
}

function measureBuffer(buf) {
  const gzipBytes = gzipSync(buf, { level: 9 }).byteLength;
  const brotliBytes = brotliCompressSync(buf, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
  }).byteLength;
  const sha256 = createHash('sha256').update(buf).digest('hex').slice(0, 16);
  return { bytes: buf.byteLength, gzipBytes, brotliBytes, sha256 };
}

function readHermesBytecodeVersion(hbcBuf) {
  if (hbcBuf.byteLength < 12) return null;
  if (!hbcBuf.subarray(0, 8).equals(HERMES_MAGIC)) return null;
  return hbcBuf.readUInt32LE(8);
}

function collectAssetStats(assetsDir) {
  if (!existsSync(assetsDir)) return { fileCount: 0, totalBytes: 0, byExtension: {}, topFiles: [] };
  const files = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const size = statSync(full).size;
        files.push({ path: toPosix(relative(assetsDir, full)), bytes: size });
      }
    }
  };
  walk(assetsDir);
  const byExtension = {};
  let totalBytes = 0;
  for (const f of files) {
    totalBytes += f.bytes;
    const ext = extname(f.path).toLowerCase() || '(none)';
    const cur = byExtension[ext] ?? { count: 0, bytes: 0 };
    cur.count += 1;
    cur.bytes += f.bytes;
    byExtension[ext] = cur;
  }
  files.sort((a, b) => b.bytes - a.bytes || a.path.localeCompare(b.path));
  return {
    fileCount: files.length,
    totalBytes,
    byExtension,
    topFiles: files.slice(0, 10),
  };
}

function makeMetroOverrideSource() {
  return `'use strict';
const fs = require('node:fs');
const baseConfig = require(process.env.WHOMBAT_BENCH_BASE_METRO_CONFIG);
const prev = baseConfig.serializer && baseConfig.serializer.customSerializer;
if (typeof prev !== 'function') {
  throw new Error('Expected Expo default customSerializer on apps/mobile/metro.config.cjs');
}
function bytesOfOutput(outputs) {
  let total = 0;
  for (const out of outputs || []) {
    if (out && out.data && typeof out.data.code === 'string') {
      total += Buffer.byteLength(out.data.code, 'utf8');
    }
  }
  return total;
}
async function benchSerializer(entryPoint, preModules, graph, options) {
  const modules = [];
  for (const [modPath, mod] of graph.dependencies.entries()) {
    const deps = [];
    if (mod && mod.dependencies && typeof mod.dependencies.values === 'function') {
      for (const dep of mod.dependencies.values()) {
        if (dep && dep.absolutePath) {
          deps.push({
            path: dep.absolutePath,
            name: dep.data && dep.data.name ? dep.data.name : null,
            isAsync: Boolean(dep.data && dep.data.data && dep.data.data.isAsync),
          });
        }
      }
    }
    modules.push({
      path: modPath,
      transformedBytes: bytesOfOutput(mod && mod.output),
      types: (mod && mod.output ? mod.output : []).map((o) => o && o.type).filter(Boolean),
      deps,
    });
  }
  const snapshot = {
    entryPoint,
    transformOptions: {
      platform: graph.transformOptions && graph.transformOptions.platform,
      dev: graph.transformOptions && graph.transformOptions.dev,
      minify: graph.transformOptions && graph.transformOptions.minify,
      unstable_transformProfile:
        graph.transformOptions && graph.transformOptions.unstable_transformProfile,
    },
    preModules: (preModules || []).map((m) => ({
      path: m && m.path ? m.path : '',
      transformedBytes: bytesOfOutput(m && m.output),
    })),
    modules,
  };
  fs.writeFileSync(process.env.WHOMBAT_BENCH_GRAPH_OUT, JSON.stringify(snapshot));
  return prev(entryPoint, preModules, graph, options);
}
Object.assign(benchSerializer, prev);
baseConfig.serializer = { ...baseConfig.serializer, customSerializer: benchSerializer };
module.exports = baseConfig;
`;
}

/** Run one release Metro export + Hermes compile + graph analysis in an isolated temp dir. */
export function runMobileExportBenchmark({
  repoRoot,
  product = 'combined',
  platform = 'android',
  maxWorkers = Math.min(cpus().length, 16),
}) {
  const mobileDir = join(repoRoot, 'apps/mobile');
  const expoCli = join(mobileDir, 'node_modules/expo/bin/cli');
  const metroConfig = join(mobileDir, 'metro.config.cjs');
  if (!existsSync(expoCli)) throw new Error(`Missing Expo CLI at ${expoCli} (run pnpm install first)`);
  if (!existsSync(metroConfig)) throw new Error(`Missing Metro config at ${metroConfig}`);

  const hermesc = resolveHermesc(mobileDir);
  const hermescVersion = execFileSync(hermesc, ['--version'], { encoding: 'utf8' })
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(' | ');

  const workDir = mkdtempSync(join(tmpdir(), `whombat-mobile-bench-${product}-${platform}-`));
  try {
    const privateTmp = join(workDir, 'tmp');
    const assetsDir = join(workDir, 'assets');
    const bundlePath = join(workDir, `index.${platform}.js`);
    const hbcPath = join(workDir, `index.${platform}.hbc`);
    const graphPath = join(workDir, 'graph.json');
    const overrideConfigPath = join(workDir, 'metro-bench-config.cjs');
    mkdirSync(privateTmp, { recursive: true });
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(overrideConfigPath, makeMetroOverrideSource(), 'utf8');

    // Clean environment: strip inherited EXPO_PUBLIC_* and force CI=0 so Expo honors --reset-cache.
    const env = {};
    for (const [k, v] of Object.entries(process.env)) {
      if (k.startsWith('EXPO_PUBLIC_')) continue;
      env[k] = v;
    }
    env.NODE_ENV = 'production';
    env.EXPO_NO_TELEMETRY = '1';
    env.CI = '0';
    env.TMPDIR = privateTmp;
    env.WHOMBAT_BENCH_BASE_METRO_CONFIG = metroConfig;
    env.WHOMBAT_BENCH_GRAPH_OUT = graphPath;
    env.EXPO_OVERRIDE_METRO_CONFIG = overrideConfigPath;
    if (product !== 'combined') env.EXPO_PUBLIC_WHOMBAT_PRODUCT = product;

    const metroStart = performance.now();
    const res = spawnSync(
      process.execPath,
      [
        expoCli,
        'export:embed',
        '--platform',
        platform,
        '--dev',
        'false',
        '--minify',
        'true',
        '--unstable-transform-profile',
        'hermes-stable',
        '--reset-cache',
        '--max-workers',
        String(maxWorkers),
        '--bundle-output',
        bundlePath,
        '--assets-dest',
        assetsDir,
      ],
      { cwd: mobileDir, env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    const metroMs = Math.round(performance.now() - metroStart);
    if (res.error) throw res.error;
    if (res.status !== 0) {
      throw new Error(
        `expo export:embed (${product}/${platform}) failed (${res.status}):\n${res.stdout}\n${res.stderr}`,
      );
    }
    if (!existsSync(bundlePath)) throw new Error(`Metro did not emit bundle at ${bundlePath}`);
    if (!existsSync(graphPath)) throw new Error(`Metro override did not emit graph at ${graphPath}`);

    const jsBuf = readFileSync(bundlePath);
    const jsStats = measureBuffer(jsBuf);

    const hermesStart = performance.now();
    const hermesRes = spawnSync(hermesc, ['-emit-binary', '-O', '-out', hbcPath, bundlePath], {
      cwd: mobileDir,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 16 * 1024 * 1024,
    });
    if (hermesRes.error) throw hermesRes.error;
    if (hermesRes.status !== 0) {
      throw new Error(
        `hermesc (${product}/${platform}) failed (${hermesRes.status}):\n${hermesRes.stderr || hermesRes.stdout}`,
      );
    }
    const hermesMs = Math.round(performance.now() - hermesStart);
    const hbcBuf = readFileSync(hbcPath);
    const hbcStats = {
      ...measureBuffer(hbcBuf),
      bytecodeVersion: readHermesBytecodeVersion(hbcBuf),
      hermescVersion,
      compileMs: hermesMs,
    };

    const rawGraph = JSON.parse(readFileSync(graphPath, 'utf8'));
    const graph = analyzeMetroGraph(rawGraph, { product, repoRoot });
    const assets = collectAssetStats(assetsDir);

    return {
      product,
      platform,
      expoPublicProduct: product === 'combined' ? null : product,
      metroMs,
      js: jsStats,
      hermes: hbcStats,
      assets,
      graph,
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

export function compareMobileRuns(beforeRun, afterRun) {
  const delta = (a, b) => ({
    before: a,
    after: b,
    diff: b - a,
    pct: a === 0 ? null : Number((((b - a) / a) * 100).toFixed(2)),
  });
  return {
    before: { product: beforeRun.product, platform: beforeRun.platform },
    after: { product: afterRun.product, platform: afterRun.platform },
    jsBytes: delta(beforeRun.js.bytes, afterRun.js.bytes),
    jsGzipBytes: delta(beforeRun.js.gzipBytes, afterRun.js.gzipBytes),
    hermesBytes: delta(beforeRun.hermes.bytes, afterRun.hermes.bytes),
    hermesGzipBytes: delta(beforeRun.hermes.gzipBytes, afterRun.hermes.gzipBytes),
    assetsBytes: delta(beforeRun.assets.totalBytes, afterRun.assets.totalBytes),
    moduleCount: delta(beforeRun.graph.totals.moduleCount, afterRun.graph.totals.moduleCount),
    homeModules: delta(
      beforeRun.graph.productTotals.home.moduleCount,
      afterRun.graph.productTotals.home.moduleCount,
    ),
    homeBytes: delta(
      beforeRun.graph.productTotals.home.transformedBytes,
      afterRun.graph.productTotals.home.transformedBytes,
    ),
    workModules: delta(
      beforeRun.graph.productTotals.work.moduleCount,
      afterRun.graph.productTotals.work.moduleCount,
    ),
    workBytes: delta(
      beforeRun.graph.productTotals.work.transformedBytes,
      afterRun.graph.productTotals.work.transformedBytes,
    ),
    forbiddenForProduct: afterRun.graph.forbiddenForProduct,
  };
}

function parseCliArgs(argv) {
  const opts = {
    root: DEFAULT_REPO_ROOT,
    products: [],
    platforms: ['android', 'ios'],
    ref: null,
    maxWorkers: Math.min(cpus().length, 16),
    out: null,
    compare: null,
    check: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root') opts.root = resolve(argv[++i]);
    else if (a === '--product') opts.products.push(argv[++i]);
    else if (a === '--platforms') opts.platforms = argv[++i].split(',').filter(Boolean);
    else if (a === '--ref') opts.ref = argv[++i];
    else if (a === '--max-workers') opts.maxWorkers = Number(argv[++i]);
    else if (a === '--out') opts.out = resolve(argv[++i]);
    else if (a === '--compare') opts.compare = resolve(argv[++i]);
    else if (a === '--check') opts.check = true;
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!opts.products.length) opts.products = ['combined'];
  for (const p of opts.products) {
    if (!['combined', 'whombat', 'home'].includes(p)) {
      throw new Error(`--product must be combined, whombat, or home (got ${p})`);
    }
  }
  for (const pl of opts.platforms) {
    if (!['android', 'ios'].includes(pl)) {
      throw new Error(`--platforms entries must be android or ios (got ${pl})`);
    }
  }
  return opts;
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const runs = [];
  for (const product of opts.products) {
    for (const platform of opts.platforms) {
      const run = runMobileExportBenchmark({
        repoRoot: opts.root,
        product,
        platform,
        maxWorkers: opts.maxWorkers,
      });
      runs.push(run);
      const home = run.graph.productTotals.home;
      const work = run.graph.productTotals.work;
      console.error(
        `[mobile ${product}/${platform}] JS ${formatKb(run.js.bytes)} (gz ${formatKb(run.js.gzipBytes)}) | ` +
          `HBC ${formatKb(run.hermes.bytes)} (gz ${formatKb(run.hermes.gzipBytes)}) | ` +
          `assets ${run.assets.fileCount} (${formatKb(run.assets.totalBytes)}) | ` +
          `modules ${run.graph.totals.moduleCount} (home ${home.moduleCount}, work ${work.moduleCount})`,
      );
    }
  }

  const report = {
    schema: 'whombat-mobile-separation-benchmark/v1',
    generatedAt: new Date().toISOString(),
    ref: opts.ref,
    nodeVersion: process.version,
    runs,
  };

  if (opts.compare) {
    const beforeReport = JSON.parse(readFileSync(opts.compare, 'utf8'));
    report.comparison = runs.map((afterRun) => {
      const beforeRun =
        beforeReport.runs?.find((r) => r.platform === afterRun.platform && r.product === afterRun.product) ??
        beforeReport.runs?.find((r) => r.platform === afterRun.platform && r.product === 'combined');
      return beforeRun ? compareMobileRuns(beforeRun, afterRun) : null;
    });
  }

  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, json, 'utf8');
  } else {
    process.stdout.write(json);
  }

  if (opts.check) {
    const failures = [];
    for (const run of runs) {
      const f = run.graph.forbiddenForProduct;
      if (!f) continue;
      if (f.nativeModules.length > 0 || f.crossProductScreenCount > 0) {
        failures.push(
          `${run.product}/${run.platform}: forbidden native=[${f.nativeModules.join(', ')}], cross-product screens=${f.crossProductScreenCount}`,
        );
      }
    }
    if (failures.length > 0) {
      console.error(`Separation check failed:\n${failures.map((l) => `  - ${l}`).join('\n')}`);
      process.exitCode = 1;
    }
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  main();
}
