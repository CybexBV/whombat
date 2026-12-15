/**
 * Integrated before/after ABBA/BAAB benchmark for Step 3:
 * - Path 12a + immutable `mergeLogLines` (Web `node-v8-web` and Mobile `node-v8-rn-harness` profiled separately;
 *   Mobile numbers reflect the Node V8 React Native data harness and are NOT extrapolated to on-device Hermes).
 * - Path 02 `2b` + `2c` (`home.overview` E2E on isolated PG17 `fsync=on`, `NODE_ENV=production`, comparing
 *   English and Dutch warm and cold loads, single-flight concurrent misses, wire hits, and 304 notModified).
 *
 * Compares the exact pre-optimization baseline commit (`d2a0de3b8f`, loaded via `git show`) against the
 * actual integrated working-tree files across randomized ABBA/BAAB rounds (2 fresh processes per variant
 * per round, `NODE_ENV=production --expose-gc`), asserting identical SHA-256 outputs on every workload.
 *
 * Usage:
 *   pnpm exec tsx scripts/perf/bench-02-12-integrated.ts [--rounds 5] [--quick] [--skip-pg] [--baseline-ref d2a0de3b8f] [--out results.json]
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareProcessMedians, quantile, type SampleStats } from './lib/harness.ts';
import { SeededRng } from './lib/prng.ts';
import { runWorkerProcess } from './lib/runner-process.ts';

const REPO_ROOT = realpathSync(resolve(import.meta.dirname, '../..'));

const BASELINE_OVERRIDE_FILES = new Set([
  'packages/client/src/i18n/tree.ts',
  'packages/client/src/home/time.ts',
  'packages/client/src/home/changes.ts',
  'packages/client/src/chat/inbox.ts',
  'packages/client/src/query/reducers.ts',
  'apps/server/src/i18n/phrases.ts',
  'apps/server/src/services.ts',
  'apps/server/src/managed/read-cache.ts',
  'apps/server/src/managed/dispatcher.ts',
  'apps/server/src/managed/session/connection.ts',
  'scripts/perf/paths/02-e2e-home-overview.ts',
]);

interface EsbuildLike {
  build(options: Record<string, unknown>): Promise<unknown>;
}

interface PluginBuild {
  onResolve(options: { filter: RegExp }, cb: (args: { path: string; importer: string }) => unknown): void;
  onLoad(options: { filter: RegExp; namespace?: string }, cb: (args: { path: string }) => unknown): void;
}

function loadEsbuild(): EsbuildLike {
  const fromHere = createRequire(import.meta.url);
  return createRequire(fromHere.resolve('tsx'))('esbuild') as EsbuildLike;
}

const BANNER = [
  "import { createRequire as __pfCreateRequire } from 'node:module';",
  "import { fileURLToPath as __pfFileURLToPath } from 'node:url';",
  "import { dirname as __pfDirname } from 'node:path';",
  'const require = __pfCreateRequire(import.meta.url);',
  'const __pfModuleFile = __pfFileURLToPath(import.meta.url);',
  'const __pfModuleDir = __pfDirname(__pfModuleFile);',
].join('\n');

const LOADERS: Record<string, string> = {
  '.ts': 'ts',
  '.mts': 'ts',
  '.tsx': 'tsx',
  '.js': 'js',
  '.mjs': 'js',
};

function makeBaselineOverridePlugin(baselineRef: string | null) {
  const cache = new Map<string, string>();
  return {
    name: 'baseline-git-override',
    setup(build: PluginBuild) {
      if (!baselineRef) return;
      build.onLoad({ filter: /\.(ts|tsx)$/ }, ({ path }) => {
        let real = path;
        try {
          real = realpathSync(path);
        } catch {
          return undefined;
        }
        if (!real.startsWith(`${REPO_ROOT}/`)) return undefined;
        const rel = real.slice(REPO_ROOT.length + 1).replace(/\\/g, '/');
        if (!BASELINE_OVERRIDE_FILES.has(rel)) return undefined;
        let text = cache.get(rel);
        if (text === undefined) {
          text = execFileSync('git', ['show', `${baselineRef}:${rel}`], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            maxBuffer: 16 * 1024 * 1024,
          });
          cache.set(rel, text);
        }
        return { contents: text, loader: LOADERS[extname(path)] ?? 'ts' };
      });
    },
  };
}

function makeSourceUrlPlugin(baselineRef: string | null) {
  return {
    name: 'source-urls',
    setup(build: PluginBuild) {
      build.onLoad({ filter: /\.(m?ts|tsx|m?js)$/ }, ({ path }) => {
        if (path.includes('/node_modules/') || !path.startsWith(`${REPO_ROOT}/`)) return undefined;
        const rel = path.slice(REPO_ROOT.length + 1).replace(/\\/g, '/');
        if (baselineRef && BASELINE_OVERRIDE_FILES.has(rel)) return undefined;
        const text = readFileSync(path, 'utf8');
        if (
          !text.includes('import.meta.url') &&
          !text.includes('import.meta.dirname') &&
          !text.includes('import.meta.filename')
        ) {
          return undefined;
        }
        const dir = resolve(path, '..');
        return {
          contents: text
            .replaceAll('import.meta.url', JSON.stringify(pathToFileURL(path).href))
            .replaceAll('import.meta.dirname', JSON.stringify(dir))
            .replaceAll('import.meta.filename', JSON.stringify(path)),
          loader: LOADERS[extname(path)] ?? 'ts',
        };
      });
    },
  };
}

const SHARED_INBOX_FIXTURE = `
function buildInboxFixture(rng, threadCount, nowMs, locale) {
  const me = 'usr_owner_1';
  const agentId = 'agt_dusty_1';
  const threads = [];
  const unread = new Map();
  const handoffs = [];

  for (let i = 0; i < threadCount; i++) {
    let ageMs;
    if (i < threadCount * 0.4) ageMs = rng.int(60_000, 8 * 3600_000);
    else if (i < threadCount * 0.75) ageMs = rng.int(1, 6) * 86_400_000 + rng.int(0, 43_200_000);
    else ageMs = rng.int(8, 90) * 86_400_000;

    const lastAt = new Date(nowMs - ageMs).toISOString();
    const createdAt = new Date(nowMs - ageMs - 1_800_000).toISOString();
    const rootId = 'msg_root_' + String(i).padStart(4, '0');
    const lastIsAgent = i % 3 !== 0;
    const authorIsMe = i % 5 !== 0;

    threads.push({
      conversationId: 'conv_chat_main',
      room: 'chat',
      rootId,
      authorId: authorIsMe ? me : 'usr_other_2',
      text: 'Check https://status.example.com/svc-' + i + ' latency and backup status',
      createdAt,
      replyCount: i % 8,
      lastAt,
      working: i % 17 === 0,
      waiting: i % 23 === 0,
      handedOver: i % 29 === 0,
      last:
        i % 11 === 0
          ? undefined
          : {
              authorId: lastIsAgent ? agentId : me,
              text: lastIsAgent
                ? 'Completed check on https://node-' + (i % 10) + '.example.com — all healthy.'
                : 'Thanks, please archive the report.',
              at: lastAt,
            },
      repo:
        i % 4 === 0 ? { fullName: 'org/whombat-' + (i % 6), name: 'whombat-' + (i % 6), iconUrl: null } : null,
      title: i % 3 === 0 ? { text: 'Cluster check ' + i + ' · whombat-' + (i % 6), by: 'person' } : null,
      job: i % 7 === 0 ? { outcome: 'completed', endedAt: lastAt } : null,
    });

    if (i % 6 === 0) unread.set(rootId, (i % 4) + 1);
    if (i % 13 === 0) {
      handoffs.push({
        id: 'h_' + i,
        rootId,
        state: i % 26 === 0 ? 'needs_ok' : 'working',
        since: lastAt,
        asks: i % 26 === 0 ? 'Approve restart?' : null,
        steps: [{ text: 'Running checks', state: 'working' }],
        outcome: null,
        endedAt: null,
      });
    }
  }

  return {
    threads,
    unread,
    options: {
      me,
      agentId,
      agentName: 'Dusty',
      nameOf: (id) => (id === 'usr_other_2' ? 'Sam' : null),
      now: nowMs,
      timeZone: 'Europe/Amsterdam',
      openRootId: threads[0]?.rootId ?? null,
      locale,
      handoffs,
    },
  };
}

function buildLogFixture(baseCount, incCount) {
  const baseMs = Date.UTC(2026, 6, 15, 10, 0, 0);
  const baseLines = Array.from({ length: baseCount }, (_, i) => ({
    seq: i + 1,
    at: new Date(baseMs + i * 200).toISOString(),
    text: '$ step ' + (i + 1) + ': running check on 10.100.0.' + ((i % 200) + 1),
  }));
  const incomingBatch = Array.from({ length: incCount }, (_, i) => ({
    seq: baseCount + 1 + i,
    at: new Date(baseMs + (baseCount + i) * 200).toISOString(),
    text: '✓ check ' + (baseCount + 1 + i) + ' passed in 12ms',
  }));
  return { baseLines, incomingBatch };
}
`;

const WEB_WORKER_SOURCE = `
import { createHash } from 'node:crypto';
import { inboxCounts, inboxFiltered, inboxRows } from './packages/client/src/chat/inbox.ts';
import { mergeLogLines } from './packages/client/src/query/reducers.ts';
import { measureSyncWorkload } from './scripts/perf/lib/harness.ts';
import { SeededRng } from './scripts/perf/lib/prng.ts';

${SHARED_INBOX_FIXTURE}

function parseArgs(argv) {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--mode' && argv[i + 1]) variant = argv[++i];
    else if (argv[i] === '--quick') quick = true;
  }
  return { variant, quick };
}

function sha256(obj) {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);
}

async function main() {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const nowMs = Date.UTC(2026, 6, 15, 14, 30, 0);
  const opts = quick
    ? { warmupRuns: 2, minSamples: 8, maxSamples: 24, minWallMs: 60, maxWallMs: 1000 }
    : { warmupRuns: 6, minSamples: 25, maxSamples: 120, minWallMs: 300, maxWallMs: 3500 };

  const payloads = [];
  for (const [count, locale, wl] of [
    [25, 'en', 'web_inbox_25_en'],
    [25, 'nl', 'web_inbox_25_nl'],
    [200, 'en', 'web_inbox_200_en'],
    [200, 'nl', 'web_inbox_200_nl'],
  ]) {
    const fix = buildInboxFixture(new SeededRng(0x12c11e01 + count), count, nowMs, locale);
    let sampleOut = null;
    const stats = await measureSyncWorkload(() => {
      const rows = inboxRows(fix.threads, fix.unread, fix.options);
      const counts = inboxCounts(rows);
      const shown = inboxFiltered(rows, 'all');
      if (!sampleOut) sampleOut = { rows, counts };
      return shown.length + counts.unread + counts.waiting;
    }, { ...opts, unitsPerCall: count, unitName: 'rows' });
    payloads.push({
      variant,
      workload: wl,
      stats,
      extra: { platform: 'node-v8-web', locale, rows: count, outputSha256: sha256(sampleOut) },
    });
  }

  for (const [baseN, incN, cap, wl] of [
    [495, 12, 500, 'web_merge_log_500'],
    [1950, 100, 2000, 'web_merge_log_2000'],
  ]) {
    const logFix = buildLogFixture(baseN, incN);
    let sampleOut = null;
    const stats = await measureSyncWorkload(() => {
      const merged = mergeLogLines(logFix.baseLines, logFix.incomingBatch, cap);
      if (!sampleOut) sampleOut = merged;
      return merged.length;
    }, { ...opts, unitsPerCall: incN, unitName: 'lines' });
    payloads.push({
      variant,
      workload: wl,
      stats,
      extra: { platform: 'node-v8-web', cap, outputSha256: sha256(sampleOut) },
    });
  }

  process.stdout.write('__PERF_JSON__' + JSON.stringify(payloads) + '\\n');
}

await main();
`;

const MOBILE_WORKER_SOURCE = `
import { createHash } from 'node:crypto';
import { inboxRows } from './packages/client/src/chat/inbox.ts';
import { mergeLogLines } from './packages/client/src/query/reducers.ts';
import { inboxActions, inboxRowLabel, inboxSwipe } from './apps/mobile/src/data/chatInbox.ts';
import { measureSyncWorkload } from './scripts/perf/lib/harness.ts';
import { SeededRng } from './scripts/perf/lib/prng.ts';

${SHARED_INBOX_FIXTURE}

function parseArgs(argv) {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--mode' && argv[i + 1]) variant = argv[++i];
    else if (argv[i] === '--quick') quick = true;
  }
  return { variant, quick };
}

function sha256(obj) {
  return createHash('sha256').update(JSON.stringify(obj)).digest('hex').slice(0, 16);
}

async function main() {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const nowMs = Date.UTC(2026, 6, 15, 14, 30, 0);
  const opts = quick
    ? { warmupRuns: 2, minSamples: 8, maxSamples: 24, minWallMs: 60, maxWallMs: 1000 }
    : { warmupRuns: 6, minSamples: 25, maxSamples: 120, minWallMs: 300, maxWallMs: 3500 };

  const payloads = [];
  for (const [count, locale, wl] of [
    [25, 'en', 'mobile_inbox_25_en'],
    [25, 'nl', 'mobile_inbox_25_nl'],
    [200, 'en', 'mobile_inbox_200_en'],
    [200, 'nl', 'mobile_inbox_200_nl'],
  ]) {
    const fix = buildInboxFixture(new SeededRng(0x12c11e01 + count), count, nowMs, locale);
    let sampleOut = null;
    const stats = await measureSyncWorkload(() => {
      const rows = inboxRows(fix.threads, fix.unread, fix.options);
      const rendered = new Array(rows.length);
      let acc = 0;
      for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const label = inboxRowLabel(row, locale);
        const swipe = inboxSwipe(row);
        const actions = inboxActions(swipe, { link: true, share: true, titles: true }, locale);
        rendered[i] = { rootId: row.rootId, when: row.when, label, actions };
        acc += label.length + actions.length;
      }
      if (!sampleOut) sampleOut = rendered;
      return acc;
    }, { ...opts, unitsPerCall: count, unitName: 'rows' });
    payloads.push({
      variant,
      workload: wl,
      stats,
      extra: {
        platform: 'node-v8-rn-harness',
        hermesExtrapolated: false,
        locale,
        rows: count,
        outputSha256: sha256(sampleOut),
      },
    });
  }

  const logFix = buildLogFixture(495, 12);
  let sampleLog = null;
  const logStats = await measureSyncWorkload(() => {
    const merged = mergeLogLines(logFix.baseLines, logFix.incomingBatch, 500);
    if (!sampleLog) sampleLog = merged;
    return merged.length;
  }, { ...opts, unitsPerCall: 12, unitName: 'lines' });
  payloads.push({
    variant,
    workload: 'mobile_merge_log_500',
    stats: logStats,
    extra: {
      platform: 'node-v8-rn-harness',
      hermesExtrapolated: false,
      cap: 500,
      outputSha256: sha256(sampleLog),
    },
  });

  process.stdout.write('__PERF_JSON__' + JSON.stringify(payloads) + '\\n');
}

await main();
`;

const HOME_WORKER_SOURCE = `
import { createHash } from 'node:crypto';
import { SESSION_MAX_DECOMPRESSED_CONTROL_BYTES, SESSION_PROTOCOL } from '@whombat/protocol';
import { decodeApplianceMessage, encodeSessionMessage } from '@whombat/protocol/session';
import { homeOverview } from './apps/server/src/home/overview.ts';
import * as phrasesMod from './apps/server/src/i18n/phrases.ts';
import * as readCacheMod from './apps/server/src/managed/read-cache.ts';
import { compressControlPayload } from './apps/server/src/managed/wire-compression.ts';
import { measureWorkload } from './scripts/perf/lib/harness.ts';
import { createPerfDb } from './scripts/perf/lib/pg-lease.ts';
import { SeededRng } from './scripts/perf/lib/prng.ts';
import { buildLivedInHome, ownerPrincipal } from './scripts/perf/paths/02-e2e-home-overview.ts';

function parseArgs(argv) {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--mode' && argv[i + 1]) variant = argv[++i];
    else if (argv[i] === '--quick') quick = true;
  }
  return { variant, quick };
}

function normalizeDynamicHomeFields(value) {
  if (typeof value === 'string') {
    return value
      .replace(/\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d+)?Z/g, '<ISO>')
      .replace(/(?:msg|evt|thr)_[A-Za-z0-9_-]{8,}/g, '<ID>');
  }
  if (Array.isArray(value)) return value.map(normalizeDynamicHomeFields);
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = k === 'generatedAt' ? '<ISO>' : normalizeDynamicHomeFields(v);
    }
    return out;
  }
  return value;
}

function stableDigest(payload) {
  const decoded = decodeApplianceMessage(payload, SESSION_MAX_DECOMPRESSED_CONTROL_BYTES);
  if (!decoded.ok || decoded.message.t !== 'result') throw new Error('failed to decode result payload');
  const etag = decoded.message.etag ?? null;
  if (etag !== null && !/^r1:[0-9a-f]{16}$/.test(etag)) {
    throw new Error('unexpected etag format: ' + etag);
  }
  const stable = normalizeDynamicHomeFields(decoded.message.output);
  return {
    hasEtag: etag !== null,
    notModified: decoded.message.notModified ?? false,
    sha256: createHash('sha256').update(JSON.stringify(stable)).digest('hex').slice(0, 16),
  };
}

async function main() {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const asyncOpts = quick
    ? { warmupRuns: 1, minSamples: 4, maxSamples: 8, minWallMs: 30, maxWallMs: 2500 }
    : { warmupRuns: 2, minSamples: 10, maxSamples: 30, minWallMs: 200, maxWallMs: 4000 };

  const handle = await createPerfDb('whombat_perf_step3_home', 10);
  let home = null;
  try {
    home = await buildLivedInHome(handle, new SeededRng(0x02020202));
    const h = home;
    const services = h.services;
    const minor = { protocolMinor: SESSION_PROTOCOL.minor };
    const overview = () => homeOverview(services, h.viewer, minor);
    const memo = new readCacheMod.ReadMemoCache(services.bus);
    const hasIntegrated = typeof memo.read === 'function' && typeof readCacheMod.spliceResult === 'function';
    const clearMemo = () => {
      if (typeof phrasesMod.clearPhraseMemo === 'function') phrasesMod.clearPhraseMemo();
    };

    let req = 0;
    const nextId = () => 'request-' + (req++).toString(36).padStart(10, '0');

    const runWire = async (memoKey, clientEtag) => {
      const id = nextId();
      if (hasIntegrated) {
        const outcome = await memo.read(memoKey, overview);
        const entry = outcome.kind === 'cached' ? outcome.entry : outcome.entry;
        if (!entry) throw new Error('integrated ReadMemoCache returned null entry');
        const out = readCacheMod.spliceResult(id, entry, clientEtag);
        return { payload: out.payload, compressed: out.compressed, etag: entry.etag };
      }
      const nowMs = Date.now();
      let output;
      let etag;
      let bytes;
      const hit = memo.get(memoKey, nowMs);
      if (hit) {
        output = hit.output;
        etag = hit.etag;
        bytes = hit.bytes;
      } else {
        const busRev = services.bus.globalRevision();
        output = await overview();
        ({ etag, bytes } = memo.set(memoKey, output, busRev, nowMs));
      }
      const emitEtag = bytes >= readCacheMod.ETAG_MIN_BYTES;
      if (emitEtag && clientEtag === etag) {
        const payload = encodeSessionMessage(
          { t: 'result', id, kind: 'ok', output: null, etag, notModified: true },
          SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
        );
        return { payload, compressed: null, etag };
      }
      const payload = encodeSessionMessage(
        { t: 'result', id, kind: 'ok', output: output ?? null, ...(emitEtag ? { etag } : {}) },
        SESSION_MAX_DECOMPRESSED_CONTROL_BYTES,
      );
      return { payload, compressed: compressControlPayload(payload), etag: emitEtag ? etag : undefined };
    };

    const bump = () => services.bus.bumpRevision();
    const payloads = [];

    // English cold miss and warm hit
    await h.setOwnerLocale(null);
    const enKey = memo.key(ownerPrincipal(h, null), 'home.overview', {}, '');
    bump();
    const enSample = await runWire(enKey);
    const enDigest = stableDigest(enSample.payload);
    payloads.push({
      variant,
      workload: 'home_en_cold_miss',
      stats: await measureWorkload(() => runWire(enKey), { ...asyncOpts, beforeSample: () => { clearMemo(); bump(); } }),
      extra: { locale: 'en', outputSha256: enDigest.sha256, hasEtag: enDigest.hasEtag },
    });
    await runWire(enKey);
    payloads.push({
      variant,
      workload: 'home_en_warm_hit',
      stats: await measureWorkload(() => runWire(enKey), asyncOpts),
      extra: { locale: 'en', outputSha256: enDigest.sha256, hasEtag: enDigest.hasEtag },
    });

    // Dutch cold miss (cold phrase memo), warm miss (warm phrase memo), warm hit, 8 concurrent misses, and 304 notModified
    await h.setOwnerLocale('nl-NL');
    const nlKey = memo.key(ownerPrincipal(h, 'nl-NL'), 'home.overview', {}, 'nl-NL');
    clearMemo();
    bump();
    const nlSample = await runWire(nlKey);
    const nlDigest = stableDigest(nlSample.payload);
    payloads.push({
      variant,
      workload: 'home_nl_cold_miss',
      stats: await measureWorkload(() => runWire(nlKey), { ...asyncOpts, beforeSample: () => { clearMemo(); bump(); } }),
      extra: { locale: 'nl-NL', outputSha256: nlDigest.sha256, hasEtag: nlDigest.hasEtag },
    });
    // Warm phrase memo once, then invalidate only ReadMemoCache before each sample
    await runWire(nlKey);
    payloads.push({
      variant,
      workload: 'home_nl_warm_miss',
      stats: await measureWorkload(() => runWire(nlKey), { ...asyncOpts, beforeSample: bump }),
      extra: { locale: 'nl-NL', outputSha256: nlDigest.sha256, hasEtag: nlDigest.hasEtag },
    });
    await runWire(nlKey);
    payloads.push({
      variant,
      workload: 'home_nl_warm_hit',
      stats: await measureWorkload(() => runWire(nlKey), asyncOpts),
      extra: { locale: 'nl-NL', outputSha256: nlDigest.sha256, hasEtag: nlDigest.hasEtag },
    });
    payloads.push({
      variant,
      workload: 'home_nl_concurrent8_miss',
      stats: await measureWorkload(
        () => Promise.all(Array.from({ length: 8 }, () => runWire(nlKey))),
        { ...asyncOpts, beforeSample: bump, unitsPerCall: 8, unitName: 'requests' },
      ),
      extra: { locale: 'nl-NL', outputSha256: nlDigest.sha256, hasEtag: nlDigest.hasEtag },
    });
    const etag = (await runWire(nlKey)).etag;
    const nmSample = await runWire(nlKey, etag);
    const nmDigest = stableDigest(nmSample.payload);
    payloads.push({
      variant,
      workload: 'home_nl_not_modified',
      stats: await measureWorkload(() => runWire(nlKey, etag), asyncOpts),
      extra: { locale: 'nl-NL', outputSha256: nmDigest.sha256, hasEtag: nmDigest.hasEtag, notModified: nmDigest.notModified },
    });

    memo.close();
    process.stdout.write('__PERF_JSON__' + JSON.stringify(payloads) + '\\n');
  } finally {
    await home?.close();
    await handle.drop();
  }
}

await main();
`;

interface ComparisonRow {
  target: 'web' | 'mobile' | 'home';
  workload: string;
  baselineMedianMs: number;
  baselineP95Ms: number;
  candidateMedianMs: number;
  candidateP95Ms: number;
  speedupMedian: number;
  ci95Low: number;
  ci95High: number;
  noiseFloorRatio: number;
  status: 'PASS' | 'NOISE' | 'REGRESSION';
  outputParity: boolean;
  extra: Record<string, unknown>;
}

const WORKSPACE_NODE_PATHS = [
  join(REPO_ROOT, 'apps/server/node_modules'),
  join(REPO_ROOT, 'apps/mobile/node_modules'),
  join(REPO_ROOT, 'packages/client/node_modules'),
  join(REPO_ROOT, 'packages/protocol/node_modules'),
  join(REPO_ROOT, 'packages/secure-channel/node_modules'),
  join(REPO_ROOT, 'packages/digger/node_modules'),
  join(REPO_ROOT, 'packages/core/node_modules'),
  join(REPO_ROOT, 'apps/agent-net/node_modules'),
  join(REPO_ROOT, 'node_modules'),
];

async function bundleTarget(
  esbuild: EsbuildLike,
  workDir: string,
  name: string,
  source: string,
  baselineRef: string | null,
): Promise<string> {
  const outPath = join(workDir, `${name}.mjs`);
  await esbuild.build({
    stdin: {
      contents: source,
      resolveDir: REPO_ROOT,
      loader: 'ts',
      sourcefile: `${name}-entry.ts`,
    },
    outfile: outPath,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node24',
    minify: false,
    logLevel: 'silent',
    absWorkingDir: REPO_ROOT,
    nodePaths: WORKSPACE_NODE_PATHS,
    banner: { js: BANNER },
    define: {
      __filename: '__pfModuleFile',
      __dirname: '__pfModuleDir',
      'process.env.NODE_ENV': '"production"',
    },
    plugins: [makeBaselineOverridePlugin(baselineRef), makeSourceUrlPlugin(baselineRef)],
    external: ['pg-native', 'node-pty', '@1password/sdk', '@1password/sdk-core', '@anthropic-ai/claude-code'],
  });
  return outPath;
}

async function runAbbaTarget(
  target: 'web' | 'mobile' | 'home',
  baselineBundle: string,
  integratedBundle: string,
  rounds: number,
  quick: boolean,
): Promise<ComparisonRow[]> {
  const rng = new SeededRng(target === 'web' ? 0x1201 : target === 'mobile' ? 0x1202 : 0x0203);
  const baseByWl = new Map<string, SampleStats[][]>();
  const candByWl = new Map<string, SampleStats[][]>();
  const baseExtra = new Map<string, Record<string, unknown>>();
  const candExtra = new Map<string, Record<string, unknown>>();

  const commonArgs = quick ? ['--quick'] : [];
  for (let r = 0; r < rounds; r++) {
    const abba = rng.next() < 0.5;
    const schedule: readonly ('base' | 'cand')[] = abba
      ? ['base', 'cand', 'cand', 'base']
      : ['cand', 'base', 'base', 'cand'];
    const roundBase = new Map<string, SampleStats[]>();
    const roundCand = new Map<string, SampleStats[]>();

    for (const which of schedule) {
      const bundle = which === 'base' ? baselineBundle : integratedBundle;
      const variant = which === 'base' ? 'baseline' : 'integrated';
      const payloads = await runWorkerProcess(bundle, ['--mode', variant, ...commonArgs], {}, 300_000);
      for (const p of payloads) {
        const bucket = which === 'base' ? roundBase : roundCand;
        const arr = bucket.get(p.workload) ?? [];
        arr.push(p.stats);
        bucket.set(p.workload, arr);
        if (which === 'base') baseExtra.set(p.workload, p.extra ?? {});
        else candExtra.set(p.workload, p.extra ?? {});
      }
    }
    for (const [wl, arr] of roundBase) {
      const list = baseByWl.get(wl) ?? [];
      list.push(arr);
      baseByWl.set(wl, list);
    }
    for (const [wl, arr] of roundCand) {
      const list = candByWl.get(wl) ?? [];
      list.push(arr);
      candByWl.set(wl, list);
    }
  }

  const rows: ComparisonRow[] = [];
  for (const [wl, baseRounds] of baseByWl) {
    const candRounds = candByWl.get(wl) ?? [];
    const baseRoundMeds = baseRounds.map((arr) =>
      quantile(
        arr.map((s) => s.medianMs),
        0.5,
      ),
    );
    const candRoundMeds = candRounds.map((arr) =>
      quantile(
        arr.map((s) => s.medianMs),
        0.5,
      ),
    );
    const baseP95 = quantile(
      baseRounds.flat().map((s) => s.p95Ms),
      0.5,
    );
    const candP95 = quantile(
      candRounds.flat().map((s) => s.p95Ms),
      0.5,
    );
    const aVsA = baseRounds.map((arr) => {
      const a = arr[0]?.medianMs ?? 1;
      const b = arr[1]?.medianMs ?? 1;
      return Math.max(a, b) / Math.min(a, b);
    });
    const aaSorted = [...aVsA].sort((a, b) => a - b);
    const noiseFloorRatio = Math.max(1.03, aaSorted.length > 0 ? quantile(aaSorted, 0.95) : 1.05);
    const cmp = compareProcessMedians(baseRoundMeds, candRoundMeds, baseP95, candP95, noiseFloorRatio);
    const bEx = baseExtra.get(wl) ?? {};
    const cEx = candExtra.get(wl) ?? {};
    const parity =
      bEx.outputSha256 !== undefined &&
      bEx.outputSha256 === cEx.outputSha256 &&
      (bEx.hasEtag === undefined || bEx.hasEtag === cEx.hasEtag) &&
      (bEx.notModified === undefined || bEx.notModified === cEx.notModified);
    if (!parity) {
      throw new Error(
        `Output mismatch on ${target}/${wl}: baseline=${JSON.stringify(bEx)} vs integrated=${JSON.stringify(cEx)}`,
      );
    }
    const status: ComparisonRow['status'] =
      cmp.speedupCi95Low > cmp.noiseFloorRatio
        ? 'PASS'
        : cmp.speedupCi95High < 1 / cmp.noiseFloorRatio
          ? 'REGRESSION'
          : 'NOISE';
    rows.push({
      target,
      workload: wl,
      baselineMedianMs: cmp.baselineMedianMs,
      baselineP95Ms: baseP95,
      candidateMedianMs: cmp.candidateMedianMs,
      candidateP95Ms: candP95,
      speedupMedian: cmp.speedupMedian,
      ci95Low: cmp.speedupCi95Low,
      ci95High: cmp.speedupCi95High,
      noiseFloorRatio: cmp.noiseFloorRatio,
      status,
      outputParity: parity,
      extra: cEx,
    });
  }
  return rows;
}

function fmtMs(ms: number): string {
  if (ms < 0.01) return `${(ms * 1_000_000).toFixed(0)} ns`;
  if (ms < 1) return `${(ms * 1_000).toFixed(1)} µs`;
  return `${ms.toFixed(2)} ms`;
}

function parseCli(argv: readonly string[]) {
  let rounds = 5;
  let quick = false;
  let skipPg = false;
  let baselineRef = 'd2a0de3b8f';
  let outPath: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rounds' && argv[i + 1]) rounds = Math.max(1, Number.parseInt(argv[++i] as string, 10));
    else if (a === '--quick') quick = true;
    else if (a === '--skip-pg') skipPg = true;
    else if (a === '--baseline-ref' && argv[i + 1]) baselineRef = argv[++i] as string;
    else if (a === '--out' && argv[i + 1]) outPath = resolve(argv[++i] as string);
  }
  return { rounds, quick, skipPg, baselineRef, outPath };
}

async function main(): Promise<void> {
  const { rounds, quick, skipPg, baselineRef, outPath } = parseCli(process.argv.slice(2));
  const esbuild = loadEsbuild();
  const workDir = mkdtempSync(join(tmpdir(), 'whombat-bench-02-12-'));
  try {
    const allRows: ComparisonRow[] = [];

    const webBase = await bundleTarget(esbuild, workDir, 'web-base', WEB_WORKER_SOURCE, baselineRef);
    const webInt = await bundleTarget(esbuild, workDir, 'web-int', WEB_WORKER_SOURCE, null);
    allRows.push(...(await runAbbaTarget('web', webBase, webInt, rounds, quick)));

    const mobBase = await bundleTarget(esbuild, workDir, 'mobile-base', MOBILE_WORKER_SOURCE, baselineRef);
    const mobInt = await bundleTarget(esbuild, workDir, 'mobile-int', MOBILE_WORKER_SOURCE, null);
    allRows.push(...(await runAbbaTarget('mobile', mobBase, mobInt, rounds, quick)));

    if (!skipPg) {
      if (!process.env.PERF_DATABASE_URL) {
        throw new Error('PERF_DATABASE_URL is required unless --skip-pg is passed');
      }
      const homeBase = await bundleTarget(esbuild, workDir, 'home-base', HOME_WORKER_SOURCE, baselineRef);
      const homeInt = await bundleTarget(esbuild, workDir, 'home-int', HOME_WORKER_SOURCE, null);
      allRows.push(...(await runAbbaTarget('home', homeBase, homeInt, rounds, quick)));
    }

    console.log(
      '\n| Target | Workload | Baseline Med (p95) | Integrated Med (p95) | Speedup [95% CI] | Noise | Status | Parity |',
    );
    console.log('|---|---|---:|---:|---:|---:|---|---|');
    for (const r of allRows) {
      console.log(
        `| ${r.target} | ${r.workload} | ${fmtMs(r.baselineMedianMs)} (${fmtMs(r.baselineP95Ms)}) | ${fmtMs(r.candidateMedianMs)} (${fmtMs(r.candidateP95Ms)}) | **${r.speedupMedian.toFixed(2)}×** [${r.ci95Low.toFixed(2)}, ${r.ci95High.toFixed(2)}] | ${r.noiseFloorRatio.toFixed(2)}× | ${r.status} | ${r.outputParity ? 'OK' : 'DIFF'} |`,
      );
    }

    if (outPath) {
      mkdirSync(dirname(outPath), { recursive: true });
      writeFileSync(outPath, JSON.stringify({ baselineRef, rounds, quick, rows: allRows }, null, 2), 'utf8');
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

await main();
