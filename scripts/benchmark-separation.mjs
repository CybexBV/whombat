#!/usr/bin/env node
// Unified before/after benchmark runner and comparator for the Whombat / Whombat Home split.
//
// Combines the mobile release Metro/Hermes benchmark (`apps/mobile/scripts/benchmark-separation.mjs`)
// and the hosted web Vite/Rolldown benchmark (`scripts/benchmark-web-separation.mjs`) into one compact
// JSON + Markdown report, and compares a BEFORE baseline JSON against an AFTER split JSON.
//
// Usage:
//   Measure current tree (or extracted git archive via --root):
//     node scripts/benchmark-separation.mjs [--root <dir>] [--ref <label>]
//       [--product combined|whombat|home]... [--platforms android,ios]
//       [--only mobile|web|all] [--max-workers <n>] [--out-dir <dir>] [--out <file.json>]
//
//   Compare BEFORE and AFTER JSON reports:
//     node scripts/benchmark-separation.mjs --compare <before.json> <after.json> [--out <delta.json>] [--md <delta.md>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compareMobileRuns, runMobileExportBenchmark } from '../apps/mobile/scripts/benchmark-separation.mjs';
import { compareWebReports, runWebHostedBenchmark } from './benchmark-web-separation.mjs';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = resolve(SCRIPT_DIR, '..');

function kb(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function mb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MiB`;
}

function signedKb(diffBytes, pct) {
  const sign = diffBytes > 0 ? '+' : '';
  const pctStr = pct === null || pct === undefined ? '' : ` (${sign}${pct}%)`;
  return `${sign}${(diffBytes / 1024).toFixed(1)} KiB${pctStr}`;
}

function signedCount(diff, pct) {
  const sign = diff > 0 ? '+' : '';
  const pctStr = pct === null || pct === undefined ? '' : ` (${sign}${pct}%)`;
  return `${sign}${diff}${pctStr}`;
}

/** Render a concise human-readable Markdown summary of a single benchmark snapshot. */
export function renderSnapshotMarkdown(report) {
  const lines = [];
  lines.push(`# Whombat / Home Separation Benchmark${report.ref ? ` (${report.ref})` : ''}`);
  lines.push('');
  lines.push(`- Generated: \`${report.generatedAt}\``);
  lines.push(`- Node: \`${report.nodeVersion}\``);
  lines.push('');

  if (report.mobile?.runs?.length) {
    lines.push('## Mobile release Metro export + Hermes');
    lines.push('');
    lines.push(
      '| Product | Platform | JS raw (gzip) | Hermes HBC raw (gzip) | Assets | Modules | Home mods (screens) | Work mods (screens) |',
    );
    lines.push('|---|---|---:|---:|---:|---:|---:|---:|');
    for (const run of report.mobile.runs) {
      const h = run.graph.productTotals.home;
      const w = run.graph.productTotals.work;
      lines.push(
        `| ${run.product} | ${run.platform} | ${mb(run.js.bytes)} (${mb(run.js.gzipBytes)}) | ` +
          `${mb(run.hermes.bytes)} (${mb(run.hermes.gzipBytes)}) | ` +
          `${run.assets.fileCount} (${kb(run.assets.totalBytes)}) | ${run.graph.totals.moduleCount} | ` +
          `${h.moduleCount} (${h.screens.moduleCount}) | ${w.moduleCount} (${w.screens.moduleCount}) |`,
      );
    }
    lines.push('');

    for (const run of report.mobile.runs) {
      lines.push(`### Mobile ${run.product}/${run.platform} — native modules & transitive chains`);
      lines.push('');
      lines.push(
        '| Native module | Exclusivity | Present | Modules | Transformed | Shortest chain from index.ts |',
      );
      lines.push('|---|---|---|---:|---:|---|');
      for (const [label, list] of [
        ['work-only', run.graph.nativeModules.workOnly],
        ['home-only', run.graph.nativeModules.homeOnly],
      ]) {
        for (const m of list) {
          const chain = m.shortestChain ? `\`${m.shortestChain.join(' -> ')}\`` : '—';
          lines.push(
            `| \`${m.name}\` | ${label} | ${m.present ? 'yes' : 'no'} | ${m.moduleCount} | ${kb(m.transformedBytes)} | ${chain} |`,
          );
        }
      }
      lines.push('');
    }
  }

  if (report.web?.graph) {
    const g = report.web.graph;
    const b = g.initialBoot;
    lines.push('## Hosted web (`VITE_WHOMBAT_TARGET=hosted`) Vite/Rolldown graph');
    lines.push('');
    lines.push(
      `- Total JS: ${mb(g.totals.js.bytes)} raw · ${mb(g.totals.js.gzipBytes)} gzip · ${mb(g.totals.js.brotliBytes)} br (${g.totals.js.count} chunks)`,
    );
    lines.push(
      `- Total CSS: ${kb(g.totals.css.bytes)} raw · ${kb(g.totals.css.gzipBytes)} gzip · ${kb(g.totals.css.brotliBytes)} br (${g.totals.css.count} files)`,
    );
    lines.push(
      `- Initial boot (\`index.html\` + modulepreloads): ${kb(b.jsBytes)} raw · ${kb(b.jsGzipBytes)} gzip · ${kb(b.jsBrotliBytes)} br JS (${b.chunkCount} chunks + ${b.extraScriptCount} script) + ${kb(b.cssBytes)} CSS`,
    );
    lines.push(
      `- Home modules in initial boot: ${b.homeBleedInBoot.staticImportedModules} static imported (${kb(b.homeBleedInBoot.staticImportedBytes)}), ${b.homeBleedInBoot.cobundledInStaticChunksModules} co-bundled in boot chunks (${kb(b.homeBleedInBoot.cobundledInStaticChunksBytes)})`,
    );
    if (b.homeBleedInBoot.shortestStaticChain) {
      lines.push(`  - Shortest static chain: \`${b.homeBleedInBoot.shortestStaticChain.join(' -> ')}\``);
    }
    lines.push('');
    lines.push(
      '| Entrypoint | Role | Static JS raw (br) | Reachable JS raw (br) | Cross-product static mods | Cross-product co-bundled (bytes) | Heavy work vendors (static) |',
    );
    lines.push('|---|---|---:|---:|---:|---:|---|');
    for (const [id, ep] of Object.entries(g.entrypoints)) {
      if (!ep.present) continue;
      const bleed = ep.crossProductBleed;
      lines.push(
        `| \`${id}\` | ${ep.role} | ${kb(ep.staticChunks.jsBytes)} (${kb(ep.staticChunks.jsBrotliBytes)}) | ` +
          `${kb(ep.reachableChunks.jsBytes)} (${kb(ep.reachableChunks.jsBrotliBytes)}) | ` +
          `${bleed.staticImportedModules} | ${bleed.cobundledInStaticChunksModules} (${kb(bleed.cobundledInStaticChunksBytes)}) | ` +
          `${ep.heavyWorkVendorsStatic.length ? ep.heavyWorkVendorsStatic.join(', ') : 'none'} |`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

/** Compare two combined benchmark JSON reports (before vs after). */
export function compareBenchmarks(before, after) {
  const mobileComparisons = [];
  for (const afterRun of after.mobile?.runs ?? []) {
    const beforeRun =
      before.mobile?.runs?.find((r) => r.platform === afterRun.platform && r.product === afterRun.product) ??
      before.mobile?.runs?.find((r) => r.platform === afterRun.platform && r.product === 'combined');
    if (beforeRun) mobileComparisons.push(compareMobileRuns(beforeRun, afterRun));
  }
  const webComparison =
    before.web?.graph && after.web?.graph ? compareWebReports(before.web.graph, after.web.graph) : null;

  return {
    schema: 'whombat-separation-comparison/v1',
    beforeRef: before.ref ?? null,
    afterRef: after.ref ?? null,
    mobile: mobileComparisons,
    web: webComparison,
  };
}

export function renderComparisonMarkdown(cmp) {
  const lines = [];
  lines.push(`# Separation Benchmark Delta (${cmp.beforeRef ?? 'before'} -> ${cmp.afterRef ?? 'after'})`);
  lines.push('');

  if (cmp.mobile.length) {
    lines.push('## Mobile');
    lines.push('');
    lines.push(
      '| Comparison | JS raw delta | Hermes HBC delta | HBC gzip delta | Modules delta | Home mods delta | Work mods delta | Forbidden native left |',
    );
    lines.push('|---|---:|---:|---:|---:|---:|---:|---|');
    for (const m of cmp.mobile) {
      const label = `${m.before.product} -> ${m.after.product} (${m.after.platform})`;
      const forb = m.forbiddenForProduct?.nativeModules?.length
        ? m.forbiddenForProduct.nativeModules.join(', ')
        : 'none';
      lines.push(
        `| ${label} | ${signedKb(m.jsBytes.diff, m.jsBytes.pct)} | ` +
          `${signedKb(m.hermesBytes.diff, m.hermesBytes.pct)} | ` +
          `${signedKb(m.hermesGzipBytes.diff, m.hermesGzipBytes.pct)} | ` +
          `${signedCount(m.moduleCount.diff, m.moduleCount.pct)} | ` +
          `${signedCount(m.homeModules.diff, m.homeModules.pct)} | ` +
          `${signedCount(m.workModules.diff, m.workModules.pct)} | ${forb} |`,
      );
    }
    lines.push('');
  }

  if (cmp.web) {
    const w = cmp.web;
    lines.push('## Hosted web');
    lines.push('');
    lines.push('| Metric | Before | After | Delta |');
    lines.push('|---|---:|---:|---:|');
    const row = (name, d, isBytes = true) => {
      if (!d) return;
      lines.push(
        `| ${name} | ${isBytes ? kb(d.before) : d.before} | ${isBytes ? kb(d.after) : d.after} | ` +
          `${isBytes ? signedKb(d.diff, d.pct) : signedCount(d.diff, d.pct)} |`,
      );
    };
    row('Total JS raw', w.totalJsBytes);
    row('Total JS brotli', w.totalJsBrotliBytes);
    row('Initial boot JS raw', w.initialBootJsBytes);
    row('Initial boot JS brotli', w.initialBootJsBrotliBytes);
    row('Home static modules in boot', w.homeInBootStaticModules, false);
    row('Home co-bundled bytes in boot', w.homeInBootCobundledBytes);
    for (const [id, ep] of Object.entries(w.entrypoints ?? {})) {
      if (!ep?.staticJsBytes) continue;
      row(`${id} static JS brotli`, ep.staticJsBrotliBytes);
      row(`${id} cross-product co-bundled bytes`, ep.crossBleedCobundledBytes);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}

function parseCliArgs(argv) {
  const opts = {
    root: DEFAULT_REPO_ROOT,
    ref: null,
    products: [],
    platforms: ['android', 'ios'],
    only: 'all',
    maxWorkers: Math.min(cpus().length, 16),
    outDir: null,
    out: null,
    md: null,
    compare: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root') opts.root = resolve(argv[++i]);
    else if (a === '--ref') opts.ref = argv[++i];
    else if (a === '--product') opts.products.push(argv[++i]);
    else if (a === '--platforms') opts.platforms = argv[++i].split(',').filter(Boolean);
    else if (a === '--only') opts.only = argv[++i];
    else if (a === '--max-workers') opts.maxWorkers = Number(argv[++i]);
    else if (a === '--out-dir') opts.outDir = resolve(argv[++i]);
    else if (a === '--out') opts.out = resolve(argv[++i]);
    else if (a === '--md') opts.md = resolve(argv[++i]);
    else if (a === '--compare') opts.compare = [resolve(argv[++i]), resolve(argv[++i])];
    else throw new Error(`Unknown argument: ${a}`);
  }
  if (!opts.products.length) opts.products = ['combined'];
  if (!['all', 'mobile', 'web'].includes(opts.only)) {
    throw new Error(`--only must be all, mobile, or web (got ${opts.only})`);
  }
  return opts;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.compare) {
    const before = JSON.parse(readFileSync(opts.compare[0], 'utf8'));
    const after = JSON.parse(readFileSync(opts.compare[1], 'utf8'));
    const cmp = compareBenchmarks(before, after);
    const md = renderComparisonMarkdown(cmp);
    if (opts.out) {
      mkdirSync(dirname(opts.out), { recursive: true });
      writeFileSync(opts.out, `${JSON.stringify(cmp, null, 2)}\n`, 'utf8');
    }
    if (opts.md) {
      mkdirSync(dirname(opts.md), { recursive: true });
      writeFileSync(opts.md, md, 'utf8');
    } else if (!opts.out) {
      process.stdout.write(md);
    }
    return;
  }

  const report = {
    schema: 'whombat-separation-benchmark/v1',
    generatedAt: new Date().toISOString(),
    ref: opts.ref,
    nodeVersion: process.version,
    mobile: null,
    web: null,
  };

  if (opts.only === 'all' || opts.only === 'mobile') {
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
        console.error(
          `[mobile ${product}/${platform}] JS ${mb(run.js.bytes)} (gz ${mb(run.js.gzipBytes)}) | ` +
            `HBC ${mb(run.hermes.bytes)} (gz ${mb(run.hermes.gzipBytes)}) | ` +
            `modules ${run.graph.totals.moduleCount} | metro ${run.metroMs}ms + hermes ${run.hermes.compileMs}ms`,
        );
      }
    }
    report.mobile = { runs };
  }

  if (opts.only === 'all' || opts.only === 'web') {
    report.web = await runWebHostedBenchmark({ repoRoot: opts.root });
    const g = report.web.graph;
    console.error(
      `[web hosted] total JS ${mb(g.totals.js.bytes)} (br ${mb(g.totals.js.brotliBytes)}) | ` +
        `boot JS ${kb(g.initialBoot.jsBytes)} (br ${kb(g.initialBoot.jsBrotliBytes)}) | build ${report.web.buildMs}ms`,
    );
  }

  const json = `${JSON.stringify(report, null, 2)}\n`;
  const md = renderSnapshotMarkdown(report);

  if (opts.outDir) {
    mkdirSync(opts.outDir, { recursive: true });
    writeFileSync(join(opts.outDir, 'benchmark.json'), json, 'utf8');
    writeFileSync(join(opts.outDir, 'summary.md'), md, 'utf8');
  }
  if (opts.out) {
    mkdirSync(dirname(opts.out), { recursive: true });
    writeFileSync(opts.out, json, 'utf8');
  }
  if (opts.md) {
    mkdirSync(dirname(opts.md), { recursive: true });
    writeFileSync(opts.md, md, 'utf8');
  }
  if (!opts.outDir && !opts.out && !opts.md) {
    process.stdout.write(json);
  }
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  await main();
}
