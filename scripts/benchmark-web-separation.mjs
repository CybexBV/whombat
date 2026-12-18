#!/usr/bin/env node
// Hosted web (`VITE_WHOMBAT_TARGET=hosted`) Vite/Rolldown bundle + module-graph benchmark for the
// Whombat / Whombat Home split.
//
// Runs a non-publishing production build using the target repo's own `apps/web/vite.config.ts` with a
// read-only observer plugin to capture the exact Rolldown module graph, chunk graph, initial `index.html`
// boot preloads, and cross-product Home/Whombat reachability without changing any repository files.
//
// Usage:
//   node scripts/benchmark-web-separation.mjs [options]
//     --root <dir>              Target Whombat repo root (default: repo containing this script)
//     --ref <label>             Revision label stored in output metadata
//     --out <file>              Write compact JSON report to file
//     --compare <before.json>   Compare this run against an earlier JSON report
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { brotliCompressSync, gzipSync, constants as zlibConstants } from 'node:zlib';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');

const HEAVY_WORK_VENDORS = [
  '@tiptap/',
  'prosemirror-',
  'yjs',
  '@xterm/',
  '@novnc/',
  'pdfjs-dist',
  'highlight.js',
  'mermaid',
  '@yume-chan/',
];

export function toPosix(filePath) {
  return filePath.replace(/\\/g, '/');
}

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

export function displayModuleId(id) {
  if (id.startsWith('\0')) return `virtual:${id.slice(1)}`;
  const posix = toPosix(id);
  const marker = 'node_modules/';
  const idx = posix.lastIndexOf(marker);
  if (idx === -1) return posix;
  return `npm:${posix.slice(idx + marker.length)}`;
}

const HOME_WEB_PATHS = [
  /^apps\/web\/src\/features\/(homeBox|homeBoxApp|homeDashboards)\//,
  /^apps\/web\/src\/managed\/(HomeOnlyFramed|HomeOpenButton|YourHomes|manageHomeReach|HomeProduct|HomeRoot)/,
];

const HOME_PACKAGE_PATHS = [
  /^packages\/home-api\//,
  /^packages\/client\/src\/(homeBox|homeBoxApp)\//,
  /^packages\/client\/src\/i18n\/messages\/(home|dash)/,
];

const WORK_WEB_PATHS = [
  /^apps\/web\/src\/features\/(?!homeBox\/|homeBoxApp\/|homeDashboards\/|unified\/|mobile\/|whatsNew\/)/,
  /^apps\/web\/src\/i18n\/(?:en|nl)-(finance|servers|vault|chat-work)/,
];

const WORK_PACKAGE_PATHS = [
  /^packages\/canvas-schema\//,
  /^packages\/client\/src\/(finance|hosts|voice|chat|connections|home|skillLibrary)\//,
  /^packages\/client\/src\/(pullRequests|runs|schedules|digger|automation|teamReports|trackerItem|vault|delegationAi|codeTokens|mermaid)/,
  /^packages\/client\/src\/i18n\/messages\/(chatWork|connectionsHosts|finance|github|vault|allWhombats|desk)/,
];

const FIXTURE_PATHS = [
  /^packages\/fixtures\//,
  /^apps\/web\/src\/app\/(?:.*Fixtures?|fixture(?:Mode|World|Fetch))\.[jt]sx?$/,
  /^apps\/web\/src\/managed\/(DemoWorld|fake\/)/,
];

/** Mutually-exclusive product classification of a normalized web module path. */
export function classifyWebModule(relId) {
  if (!relId || relId.startsWith('\0')) return 'virtual';
  const clean = toPosix(relId.split('?')[0] ?? relId);
  if (extractPackageName(clean) !== null) return 'nodeModules';
  if (FIXTURE_PATHS.some((re) => re.test(clean))) return 'fixtures';
  if (HOME_WEB_PATHS.some((re) => re.test(clean))) return 'homeWeb';
  if (HOME_PACKAGE_PATHS.some((re) => re.test(clean))) return 'homePackages';
  if (WORK_WEB_PATHS.some((re) => re.test(clean))) return 'workWeb';
  if (WORK_PACKAGE_PATHS.some((re) => re.test(clean))) return 'workPackages';
  if (/^apps\/web\//.test(clean)) return 'webShared';
  if (/^packages\//.test(clean)) return 'workspaceShared';
  return 'other';
}

function isHomeBucket(bucket) {
  return bucket === 'homeWeb' || bucket === 'homePackages';
}

function isWorkBucket(bucket) {
  return bucket === 'workWeb' || bucket === 'workPackages';
}

function matchesHeavyWorkVendor(pkg) {
  if (!pkg) return false;
  return HEAVY_WORK_VENDORS.some((prefix) =>
    prefix.endsWith('/') || prefix.endsWith('-') ? pkg.startsWith(prefix) : pkg === prefix,
  );
}

/** Extract initial script, modulepreload, stylesheet, and font hrefs from built `index.html`. */
export function parseIndexHtml(html) {
  const scripts = [];
  const modulepreloads = [];
  const stylesheets = [];
  const preloadedStyles = [];
  const preloadedFonts = [];

  const stripLeadingSlash = (href) => href.replace(/^\/+/, '');
  for (const m of html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"[^>]*>/g)) {
    scripts.push(stripLeadingSlash(m[1]));
  }
  for (const m of html.matchAll(/<link\b([^>]+)>/g)) {
    const attrs = m[1];
    const rel = /\brel="([^"]+)"/.exec(attrs)?.[1];
    const href = /\bhref="([^"]+)"/.exec(attrs)?.[1];
    const asAttr = /\bas="([^"]+)"/.exec(attrs)?.[1];
    if (!rel || !href) continue;
    const file = stripLeadingSlash(href);
    if (rel === 'modulepreload') modulepreloads.push(file);
    else if (rel === 'stylesheet') stylesheets.push(file);
    else if (rel === 'preload' && asAttr === 'style') preloadedStyles.push(file);
    else if (rel === 'preload' && asAttr === 'font') preloadedFonts.push(file);
  }
  return { scripts, modulepreloads, stylesheets, preloadedStyles, preloadedFonts };
}

export function findShortestPath(adjacency, starts, predicate) {
  const startList = (Array.isArray(starts) ? starts : [starts]).filter((s) => s && adjacency.has(s));
  if (!startList.length) return null;
  for (const s of startList) {
    if (predicate(s)) return [s];
  }
  const parent = new Map();
  const queue = [];
  for (const s of startList) {
    parent.set(s, null);
    queue.push(s);
  }
  for (let i = 0; i < queue.length; i += 1) {
    const cur = queue[i];
    for (const next of adjacency.get(cur) ?? []) {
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

function makeNormalizer(repoRoot) {
  const realRoot = toPosix(realpathSync(repoRoot));
  const rawRoot = toPosix(resolve(repoRoot));
  const cache = new Map();
  return (id) => {
    if (!id || typeof id !== 'string') return '';
    if (id.startsWith('\0')) return id;
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const [base, query] = id.split('?');
    let resolved = base;
    if (base.startsWith('/') || /^[A-Za-z]:[\\/]/.test(base)) {
      try {
        resolved = realpathSync(base);
      } catch {
        resolved = resolve(base);
      }
    }
    const posix = toPosix(resolved);
    let out = posix;
    if (posix.startsWith(`${realRoot}/`)) out = posix.slice(realRoot.length + 1);
    else if (posix.startsWith(`${rawRoot}/`)) out = posix.slice(rawRoot.length + 1);
    const finalId = query ? `${out}?${query}` : out;
    cache.set(id, finalId);
    return finalId;
  };
}

function emptyBuckets() {
  return {
    homeWeb: { moduleCount: 0, renderedBytes: 0 },
    homePackages: { moduleCount: 0, renderedBytes: 0 },
    workWeb: { moduleCount: 0, renderedBytes: 0 },
    workPackages: { moduleCount: 0, renderedBytes: 0 },
    fixtures: { moduleCount: 0, renderedBytes: 0 },
    webShared: { moduleCount: 0, renderedBytes: 0 },
    workspaceShared: { moduleCount: 0, renderedBytes: 0 },
    nodeModules: { moduleCount: 0, renderedBytes: 0 },
    virtual: { moduleCount: 0, renderedBytes: 0 },
    other: { moduleCount: 0, renderedBytes: 0 },
  };
}

function sumSizes(items) {
  let bytes = 0;
  let gzipBytes = 0;
  let brotliBytes = 0;
  for (const item of items) {
    bytes += item.bytes;
    gzipBytes += item.gzipBytes;
    brotliBytes += item.brotliBytes;
  }
  return { count: items.length, bytes, gzipBytes, brotliBytes };
}

const ENTRYPOINT_PROBES = [
  {
    id: 'whombatManagedRoot',
    role: 'whombat',
    candidates: ['apps/web/src/managed/ManagedRoot.tsx'],
  },
  {
    id: 'whombatApplianceApp',
    role: 'whombat',
    candidates: ['apps/web/src/managed/ApplianceApp.tsx'],
  },
  {
    id: 'whombatUnifiedApp',
    role: 'whombat',
    candidates: ['apps/web/src/features/unified/UnifiedApp.tsx'],
  },
  {
    id: 'whombatChatScreen',
    role: 'whombat',
    candidates: ['apps/web/src/features/chats/ChatRoomScreen.tsx'],
  },
  {
    id: 'homeProductRoot',
    role: 'home',
    candidates: [
      'apps/web/src/managed/HomeProductRoot.tsx',
      'apps/web/src/managed/HomeRoot.tsx',
      'apps/web/src/features/homeBoxApp/HomeProductApp.tsx',
      'apps/web/src/features/homeBoxApp/HomeWebApp.tsx',
    ],
  },
  {
    id: 'homeOnlyApp',
    role: 'home',
    candidates: ['apps/web/src/features/homeBoxApp/HomeOnlyApp.tsx'],
  },
  {
    id: 'homeBoxShell',
    role: 'home',
    candidates: ['apps/web/src/features/homeBoxApp/HomeBoxShell.tsx'],
  },
  {
    id: 'homeSection',
    role: 'home',
    candidates: ['apps/web/src/features/homeBox/HomeSection.tsx'],
  },
  {
    id: 'homeDashboards',
    role: 'home',
    candidates: ['apps/web/src/features/homeDashboards/HomeDashboardsScreen.tsx'],
  },
];

/**
 * Pure graph analysis over a captured Vite/Rolldown hosted build snapshot:
 * `{ modules, chunks, assets, indexHtml }`.
 */
export function analyzeWebBuild(rawBuild, { repoRoot = null } = {}) {
  const norm = repoRoot ? makeNormalizer(repoRoot) : (id) => (id.startsWith('\0') ? id : toPosix(id));

  // Normalize module graph.
  const staticAdj = new Map();
  const dynamicAdj = new Map();
  for (const mod of rawBuild.modules ?? []) {
    const id = norm(mod.id);
    if (!id) continue;
    staticAdj.set(id, [...new Set((mod.importedIds ?? []).map(norm).filter(Boolean))].sort());
    dynamicAdj.set(id, [...new Set((mod.dynamicallyImportedIds ?? []).map(norm).filter(Boolean))].sort());
  }

  // Normalize chunks and map module -> owning chunk + rendered bytes.
  const chunkMap = new Map();
  const moduleRenderedBytes = new Map();
  const moduleToChunks = new Map();
  for (const rawChunk of rawBuild.chunks ?? []) {
    const modules = {};
    for (const [rawId, len] of Object.entries(rawChunk.modules ?? {})) {
      const id = norm(rawId);
      if (!id) continue;
      modules[id] = (modules[id] ?? 0) + len;
      moduleRenderedBytes.set(id, Math.max(moduleRenderedBytes.get(id) ?? 0, modules[id]));
      let owners = moduleToChunks.get(id);
      if (!owners) {
        owners = [];
        moduleToChunks.set(id, owners);
      }
      if (!owners.includes(rawChunk.fileName)) owners.push(rawChunk.fileName);
    }
    const chunk = {
      fileName: rawChunk.fileName,
      name: rawChunk.name,
      isEntry: Boolean(rawChunk.isEntry),
      isDynamicEntry: Boolean(rawChunk.isDynamicEntry),
      facadeModuleId: rawChunk.facadeModuleId ? norm(rawChunk.facadeModuleId) : null,
      bytes: rawChunk.bytes,
      gzipBytes: rawChunk.gzipBytes,
      brotliBytes: rawChunk.brotliBytes,
      sha256: rawChunk.sha256,
      imports: [...(rawChunk.imports ?? [])].sort(),
      dynamicImports: [...(rawChunk.dynamicImports ?? [])].sort(),
      importedCss: [...(rawChunk.importedCss ?? [])].sort(),
      modules,
    };
    chunkMap.set(chunk.fileName, chunk);
  }

  const assetMap = new Map();
  for (const asset of rawBuild.assets ?? []) {
    assetMap.set(asset.fileName, asset);
  }

  const allChunks = [...chunkMap.values()];
  const allAssets = [...assetMap.values()];
  const cssAssets = allAssets.filter((a) => a.fileName.endsWith('.css'));
  const otherAssets = allAssets.filter((a) => !a.fileName.endsWith('.css'));

  const chunkClosure = (startFiles, includeDynamic) => {
    const visited = new Set();
    const queue = [...startFiles].filter((f) => chunkMap.has(f));
    for (const f of queue) visited.add(f);
    for (let i = 0; i < queue.length; i += 1) {
      const ch = chunkMap.get(queue[i]);
      if (!ch) continue;
      const nextList = includeDynamic ? [...ch.imports, ...ch.dynamicImports] : ch.imports;
      for (const next of nextList) {
        if (!visited.has(next) && chunkMap.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return [...visited].sort();
  };

  const cssForChunks = (chunkFiles) => {
    const cssSet = new Set();
    for (const f of chunkFiles) {
      for (const css of chunkMap.get(f)?.importedCss ?? []) cssSet.add(css);
    }
    return [...cssSet].sort();
  };

  const summarizeChunkSet = (chunkFiles, extraScriptAssets = [], extraCssFiles = []) => {
    const chunks = chunkFiles.map((f) => chunkMap.get(f)).filter(Boolean);
    const scriptAssets = extraScriptAssets.map((f) => assetMap.get(f)).filter(Boolean);
    const cssNames = new Set([...cssForChunks(chunkFiles), ...extraCssFiles]);
    const cssList = [...cssNames].map((f) => assetMap.get(f)).filter(Boolean);
    const jsSum = sumSizes([...chunks, ...scriptAssets]);
    const cssSum = sumSizes(cssList);
    return {
      chunkCount: chunks.length,
      extraScriptCount: scriptAssets.length,
      jsBytes: jsSum.bytes,
      jsGzipBytes: jsSum.gzipBytes,
      jsBrotliBytes: jsSum.brotliBytes,
      cssCount: cssSum.count,
      cssBytes: cssSum.bytes,
      cssGzipBytes: cssSum.gzipBytes,
      cssBrotliBytes: cssSum.brotliBytes,
      totalBytes: jsSum.bytes + cssSum.bytes,
      totalGzipBytes: jsSum.gzipBytes + cssSum.gzipBytes,
      totalBrotliBytes: jsSum.brotliBytes + cssSum.brotliBytes,
    };
  };

  const bucketizeChunkFiles = (chunkFiles) => {
    const buckets = emptyBuckets();
    const seen = new Map();
    const heavyVendors = new Set();
    for (const f of chunkFiles) {
      const ch = chunkMap.get(f);
      if (!ch) continue;
      for (const [id, len] of Object.entries(ch.modules)) {
        seen.set(id, (seen.get(id) ?? 0) + len);
      }
    }
    for (const [id, len] of seen) {
      const b = classifyWebModule(id);
      buckets[b].moduleCount += 1;
      buckets[b].renderedBytes += len;
      if (!/[?&](?:url|raw)(?:&|$)/.test(id)) {
        const pkg = extractPackageName(id);
        if (matchesHeavyWorkVendor(pkg)) heavyVendors.add(pkg);
      }
    }
    return { buckets, modules: seen, heavyVendors: [...heavyVendors].sort() };
  };

  const staticModuleClosure = (startModules) => {
    const visited = new Set();
    const queue = startModules.filter((m) => staticAdj.has(m));
    for (const m of queue) visited.add(m);
    for (let i = 0; i < queue.length; i += 1) {
      for (const next of staticAdj.get(queue[i]) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    const buckets = emptyBuckets();
    for (const id of visited) {
      const b = classifyWebModule(id);
      buckets[b].moduleCount += 1;
      buckets[b].renderedBytes += moduleRenderedBytes.get(id) ?? 0;
    }
    return { visited, buckets };
  };

  const summarizeCrossBleed = (role, startModules, staticChunkInfo, staticModInfo) => {
    const isTarget = role === 'home' ? isWorkBucket : isHomeBucket;
    const staticDirect = [...staticModInfo.visited]
      .filter((id) => isTarget(classifyWebModule(id)))
      .map((id) => ({ id, renderedBytes: moduleRenderedBytes.get(id) ?? 0 }))
      .sort((a, b) => b.renderedBytes - a.renderedBytes || a.id.localeCompare(b.id));

    const chunkCobundled = [...staticChunkInfo.modules.entries()]
      .filter(([id]) => isTarget(classifyWebModule(id)))
      .map(([id, renderedBytes]) => ({ id, renderedBytes }))
      .sort((a, b) => b.renderedBytes - a.renderedBytes || a.id.localeCompare(b.id));

    const shortestStaticChain = staticDirect.length
      ? findShortestPath(staticAdj, startModules, (id) => isTarget(classifyWebModule(id)))
      : null;

    return {
      targetProduct: role === 'home' ? 'work' : 'home',
      staticImportedModules: staticDirect.length,
      staticImportedBytes: staticDirect.reduce((s, m) => s + m.renderedBytes, 0),
      shortestStaticChain: shortestStaticChain ? shortestStaticChain.map(displayModuleId) : null,
      topStaticImported: staticDirect
        .slice(0, 12)
        .map((m) => ({ path: displayModuleId(m.id), renderedBytes: m.renderedBytes })),
      cobundledInStaticChunksModules: chunkCobundled.length,
      cobundledInStaticChunksBytes: chunkCobundled.reduce((s, m) => s + m.renderedBytes, 0),
      topCobundledInStaticChunks: chunkCobundled
        .slice(0, 12)
        .map((m) => ({ path: displayModuleId(m.id), renderedBytes: m.renderedBytes })),
    };
  };

  // Initial hosted boot from index.html.
  const htmlRefs = parseIndexHtml(rawBuild.indexHtml ?? '');
  const htmlChunkStarts = [...htmlRefs.scripts, ...htmlRefs.modulepreloads].filter((f) => chunkMap.has(f));
  const htmlExtraScripts = htmlRefs.scripts.filter((f) => !chunkMap.has(f) && assetMap.has(f));
  const bootChunkFiles = chunkClosure(htmlChunkStarts, false);
  const bootCssExtra = [...htmlRefs.stylesheets, ...htmlRefs.preloadedStyles].filter((f) => assetMap.has(f));
  const bootSizes = summarizeChunkSet(bootChunkFiles, htmlExtraScripts, bootCssExtra);
  const bootChunkInfo = bucketizeChunkFiles(bootChunkFiles);

  const bootEntryModules = [
    ...new Set(
      [
        'apps/web/src/main.tsx',
        'apps/web/src/managed/ManagedRoot.tsx',
        'apps/web/src/managed/connect.ts',
        ...bootChunkFiles.map((f) => chunkMap.get(f)?.facadeModuleId).filter(Boolean),
      ].filter((id) => staticAdj.has(id)),
    ),
  ];
  const bootStaticMods = staticModuleClosure(bootEntryModules);

  const initialBoot = {
    ...bootSizes,
    chunks: bootChunkFiles,
    extraScripts: htmlExtraScripts,
    preloadedFonts: htmlRefs.preloadedFonts,
    chunkModuleBuckets: bootChunkInfo.buckets,
    staticModuleBuckets: bootStaticMods.buckets,
    heavyWorkVendors: bootChunkInfo.heavyVendors,
    homeBleedInBoot: summarizeCrossBleed('whombat', bootEntryModules, bootChunkInfo, bootStaticMods),
  };

  // Per-entrypoint graph profiles (Whombat and Home).
  const entrypoints = {};
  for (const probe of ENTRYPOINT_PROBES) {
    const foundId = probe.candidates.find((c) => staticAdj.has(c) || moduleToChunks.has(c));
    if (!foundId) {
      entrypoints[probe.id] = { present: false, role: probe.role, candidates: probe.candidates };
      continue;
    }
    const facadeChunk = allChunks.find((c) => c.facadeModuleId === foundId)?.fileName;
    const ownerChunks = facadeChunk ? [facadeChunk] : (moduleToChunks.get(foundId) ?? []);
    const staticFiles = chunkClosure(ownerChunks, false);
    const reachableFiles = chunkClosure(ownerChunks, true);
    const staticChunkInfo = bucketizeChunkFiles(staticFiles);
    const reachableChunkInfo = bucketizeChunkFiles(reachableFiles);
    const staticMods = staticModuleClosure([foundId]);

    entrypoints[probe.id] = {
      present: true,
      role: probe.role,
      moduleId: displayModuleId(foundId),
      entryChunks: ownerChunks,
      staticChunks: {
        ...summarizeChunkSet(staticFiles),
        files: staticFiles,
      },
      reachableChunks: summarizeChunkSet(reachableFiles),
      staticModuleBuckets: staticMods.buckets,
      staticChunkModuleBuckets: staticChunkInfo.buckets,
      heavyWorkVendorsStatic: staticChunkInfo.heavyVendors,
      heavyWorkVendorsReachable: reachableChunkInfo.heavyVendors,
      crossProductBleed: summarizeCrossBleed(probe.role, [foundId], staticChunkInfo, staticMods),
    };
  }

  // Whole-build bucket summary + top chunks.
  const allBuildBuckets = bucketizeChunkFiles(allChunks.map((c) => c.fileName));
  const chunkSummaries = allChunks
    .map((c) => {
      const b = bucketizeChunkFiles([c.fileName]).buckets;
      const homeBytes = b.homeWeb.renderedBytes + b.homePackages.renderedBytes;
      const workBytes = b.workWeb.renderedBytes + b.workPackages.renderedBytes;
      return {
        fileName: c.fileName,
        name: c.name,
        isEntry: c.isEntry,
        isDynamicEntry: c.isDynamicEntry,
        bytes: c.bytes,
        gzipBytes: c.gzipBytes,
        brotliBytes: c.brotliBytes,
        moduleCount: Object.keys(c.modules).length,
        homeRenderedBytes: homeBytes,
        workRenderedBytes: workBytes,
      };
    })
    .sort((a, b) => b.bytes - a.bytes || a.fileName.localeCompare(b.fileName));

  const coreChunkNames = new Set([
    'index',
    'app',
    'react',
    'router',
    'query',
    'zod',
    'crypto',
    'icons',
    'contracts',
    'contracts-more',
    'editor',
  ]);
  const namedCoreChunks = chunkSummaries.filter((c) => coreChunkNames.has(c.name));
  const topChunks = chunkSummaries.slice(0, 20);

  return {
    totals: {
      moduleCount: staticAdj.size,
      js: sumSizes(allChunks),
      css: sumSizes(cssAssets),
      otherAssets: sumSizes(otherAssets),
      buckets: allBuildBuckets.buckets,
    },
    initialBoot,
    entrypoints,
    namedCoreChunks,
    topChunks,
  };
}

function measureContent(content) {
  const buf = typeof content === 'string' ? Buffer.from(content, 'utf8') : Buffer.from(content);
  const gzipBytes = gzipSync(buf, { level: 9 }).byteLength;
  const brotliBytes = brotliCompressSync(buf, {
    params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
  }).byteLength;
  const sha256 = createHash('sha256').update(buf).digest('hex').slice(0, 16);
  return { bytes: buf.byteLength, gzipBytes, brotliBytes, sha256 };
}

/** Run one hosted production Vite build in an isolated temp outDir and return the analyzed report. */
export async function runWebHostedBenchmark({ repoRoot }) {
  const webDir = join(repoRoot, 'apps/web');
  const viteConfig = join(webDir, 'vite.config.ts');
  if (!existsSync(viteConfig)) throw new Error(`Missing Vite config at ${viteConfig}`);

  const webRequire = createRequire(join(webDir, 'package.json'));
  const viteEntry = webRequire.resolve('vite');
  const { build } = await import(pathToFileURL(viteEntry).href);

  const outDir = mkdtempSync(join(tmpdir(), 'whombat-web-bench-hosted-'));
  const prevCwd = process.cwd();
  const prevEnv = {
    NODE_ENV: process.env.NODE_ENV,
    VITE_WHOMBAT_TARGET: process.env.VITE_WHOMBAT_TARGET,
    VITE_FIXTURES: process.env.VITE_FIXTURES,
    VITE_WHOMBAT_FAKE: process.env.VITE_WHOMBAT_FAKE,
  };

  const captured = { modules: [], chunks: [], assets: [], indexHtml: '' };

  const observerPlugin = {
    name: 'whombat-separation-web-observer',
    apply: 'build',
    buildEnd() {
      captured.modules = [];
      for (const id of this.getModuleIds()) {
        const info = this.getModuleInfo(id);
        if (!info) continue;
        captured.modules.push({
          id,
          importedIds: [...info.importedIds],
          dynamicallyImportedIds: [...info.dynamicallyImportedIds],
        });
      }
    },
    generateBundle(_options, bundle) {
      captured.chunks = [];
      captured.assets = [];
      for (const output of Object.values(bundle)) {
        if (output.type === 'chunk') {
          const modules = {};
          for (const [modId, modInfo] of Object.entries(output.modules ?? {})) {
            modules[modId] = modInfo?.renderedLength ?? 0;
          }
          captured.chunks.push({
            fileName: output.fileName,
            name: output.name,
            isEntry: output.isEntry,
            isDynamicEntry: output.isDynamicEntry,
            facadeModuleId: output.facadeModuleId,
            imports: [...output.imports],
            dynamicImports: [...output.dynamicImports],
            importedCss: [...(output.viteMetadata?.importedCss ?? [])],
            modules,
            ...measureContent(output.code),
          });
        } else {
          captured.assets.push({
            fileName: output.fileName,
            ext: extname(output.fileName).toLowerCase() || '(none)',
            ...measureContent(output.source),
          });
        }
      }
    },
  };

  try {
    process.env.NODE_ENV = 'production';
    process.env.VITE_WHOMBAT_TARGET = 'hosted';
    process.env.VITE_FIXTURES = '';
    process.env.VITE_WHOMBAT_FAKE = '';
    process.chdir(webDir);

    const startMs = performance.now();
    await build({
      configFile: viteConfig,
      root: webDir,
      mode: 'production',
      logLevel: 'silent',
      plugins: [observerPlugin],
      build: {
        outDir,
        emptyOutDir: true,
      },
    });
    const buildMs = Math.round(performance.now() - startMs);

    const htmlPath = join(outDir, 'index.html');
    captured.indexHtml = existsSync(htmlPath) ? readFileSync(htmlPath, 'utf8') : '';

    return {
      target: 'hosted',
      buildMs,
      graph: analyzeWebBuild(captured, { repoRoot }),
    };
  } finally {
    process.chdir(prevCwd);
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    rmSync(outDir, { recursive: true, force: true });
  }
}

export function compareWebReports(beforeGraph, afterGraph) {
  const delta = (a, b) => ({
    before: a,
    after: b,
    diff: b - a,
    pct: a === 0 ? null : Number((((b - a) / a) * 100).toFixed(2)),
  });
  const entryDelta = (id) => {
    const a = beforeGraph.entrypoints?.[id];
    const b = afterGraph.entrypoints?.[id];
    if (!a?.present || !b?.present)
      return { beforePresent: Boolean(a?.present), afterPresent: Boolean(b?.present) };
    return {
      staticJsBytes: delta(a.staticChunks.jsBytes, b.staticChunks.jsBytes),
      staticJsGzipBytes: delta(a.staticChunks.jsGzipBytes, b.staticChunks.jsGzipBytes),
      staticJsBrotliBytes: delta(a.staticChunks.jsBrotliBytes, b.staticChunks.jsBrotliBytes),
      crossBleedStaticModules: delta(
        a.crossProductBleed.staticImportedModules,
        b.crossProductBleed.staticImportedModules,
      ),
      crossBleedCobundledModules: delta(
        a.crossProductBleed.cobundledInStaticChunksModules,
        b.crossProductBleed.cobundledInStaticChunksModules,
      ),
      crossBleedCobundledBytes: delta(
        a.crossProductBleed.cobundledInStaticChunksBytes,
        b.crossProductBleed.cobundledInStaticChunksBytes,
      ),
    };
  };
  return {
    totalJsBytes: delta(beforeGraph.totals.js.bytes, afterGraph.totals.js.bytes),
    totalJsGzipBytes: delta(beforeGraph.totals.js.gzipBytes, afterGraph.totals.js.gzipBytes),
    totalJsBrotliBytes: delta(beforeGraph.totals.js.brotliBytes, afterGraph.totals.js.brotliBytes),
    initialBootJsBytes: delta(beforeGraph.initialBoot.jsBytes, afterGraph.initialBoot.jsBytes),
    initialBootJsGzipBytes: delta(beforeGraph.initialBoot.jsGzipBytes, afterGraph.initialBoot.jsGzipBytes),
    initialBootJsBrotliBytes: delta(
      beforeGraph.initialBoot.jsBrotliBytes,
      afterGraph.initialBoot.jsBrotliBytes,
    ),
    homeInBootStaticModules: delta(
      beforeGraph.initialBoot.homeBleedInBoot.staticImportedModules,
      afterGraph.initialBoot.homeBleedInBoot.staticImportedModules,
    ),
    homeInBootCobundledBytes: delta(
      beforeGraph.initialBoot.homeBleedInBoot.cobundledInStaticChunksBytes,
      afterGraph.initialBoot.homeBleedInBoot.cobundledInStaticChunksBytes,
    ),
    entrypoints: {
      whombatManagedRoot: entryDelta('whombatManagedRoot'),
      whombatApplianceApp: entryDelta('whombatApplianceApp'),
      homeOnlyApp: entryDelta('homeOnlyApp'),
      homeSection: entryDelta('homeSection'),
      homeDashboards: entryDelta('homeDashboards'),
    },
  };
}

function parseCliArgs(argv) {
  const opts = { root: DEFAULT_REPO_ROOT, ref: null, out: null, compare: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root') opts.root = resolve(argv[++i]);
    else if (a === '--ref') opts.ref = argv[++i];
    else if (a === '--out') opts.out = resolve(argv[++i]);
    else if (a === '--compare') opts.compare = resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${a}`);
  }
  return opts;
}

function formatKb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = await runWebHostedBenchmark({ repoRoot: opts.root });
  const boot = result.graph.initialBoot;
  const homeOnly = result.graph.entrypoints.homeOnlyApp;
  console.error(
    `[web hosted] build ${result.buildMs}ms | total JS ${formatKb(result.graph.totals.js.bytes)} ` +
      `(br ${formatKb(result.graph.totals.js.brotliBytes)}) | ` +
      `boot JS ${formatKb(boot.jsBytes)} (gz ${formatKb(boot.jsGzipBytes)}, br ${formatKb(boot.jsBrotliBytes)}, ${boot.chunkCount} chunks) | ` +
      `home-in-boot ${boot.homeBleedInBoot.staticImportedModules} static / ${boot.homeBleedInBoot.cobundledInStaticChunksModules} cobundled` +
      (homeOnly?.present
        ? ` | HomeOnlyApp static ${formatKb(homeOnly.staticChunks.jsBytes)} (br ${formatKb(homeOnly.staticChunks.jsBrotliBytes)})`
        : ''),
  );

  const report = {
    schema: 'whombat-web-separation-benchmark/v1',
    generatedAt: new Date().toISOString(),
    ref: opts.ref,
    nodeVersion: process.version,
    ...result,
  };

  if (opts.compare) {
    const before = JSON.parse(readFileSync(opts.compare, 'utf8'));
    if (before.graph) report.comparison = compareWebReports(before.graph, result.graph);
  }

  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, json, 'utf8');
  } else {
    process.stdout.write(json);
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await main();
}
