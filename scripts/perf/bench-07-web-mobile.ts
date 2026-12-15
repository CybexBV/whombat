/**
 * Integrated Web & Mobile React Chat Renderer benchmark for Path 07.
 *
 * Compares the exact pre-optimization baseline commit (`01390ac164`, loaded via `git show`) against the
 * actual integrated working-tree files (`packages/core/src/text/*`, `packages/client/src/react/parsedMessage.ts`,
 * `apps/web/src/features/messaging/RichText.tsx`, `apps/mobile/src/ui/rich.tsx`) across 5 randomized
 * palindromic ABBA/BAAB rounds (10 fresh Node 24 processes per variant, `NODE_ENV=production --expose-gc`).
 *
 * Measures ordinary (100 messages), large (40.7 KB), and 25-chunk streaming chat on BOTH:
 * - Web: real React 19 `react-dom/client` (`createRoot` + `flushSync`) into a `jsdom` DOM + `replyFoldLead`.
 * - Mobile: real React 19 `react-test-renderer` + mobile native stand-ins + `ThemeProvider` + `I18nProvider`
 *   + `largeEmojiSize` + `replyFoldLead`.
 *
 * Asserts identical SHA-256 digests of the rendered Web DOM (`innerHTML`) and Mobile element tree (`toJSON`)
 * between baseline and integrated builds on every workload.
 *
 * Usage:
 *   pnpm exec tsx scripts/perf/bench-07-web-mobile.ts [--rounds 5] [--quick] [--baseline-ref 01390ac164] [--out results.json]
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compareProcessMedians, quantile, type SampleStats } from './lib/harness.ts';
import { SeededRng } from './lib/prng.ts';
import { runWorkerProcess, type WorkerPayload } from './lib/runner-process.ts';

const REPO_ROOT = realpathSync(resolve(import.meta.dirname, '../..'));

const BASELINE_OVERRIDE_FILES = new Set([
  'packages/core/src/text/images.ts',
  'packages/core/src/text/html.ts',
  'packages/core/src/text/markdown.ts',
  'packages/core/src/text/fold.ts',
  'packages/core/src/text/emoji.ts',
  'packages/client/src/react/index.ts',
  'apps/web/src/features/messaging/RichText.tsx',
  'apps/mobile/src/ui/rich.tsx',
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

function makeWebPlugins(baselineRef: string | null) {
  return [
    makeBaselineOverridePlugin(baselineRef),
    {
      name: 'web-css-module-stub',
      setup(build: PluginBuild) {
        build.onResolve({ filter: /\?url$/ }, ({ path }) => ({ path, namespace: 'url-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'url-stub' }, ({ path }) => ({
          contents: `export default ${JSON.stringify(path)};`,
          loader: 'js',
        }));
        build.onResolve({ filter: /\.css$/ }, ({ path }) => ({ path, namespace: 'css-stub' }));
        build.onLoad({ filter: /.*/, namespace: 'css-stub' }, () => ({
          contents: 'export default new Proxy({}, { get: (_, prop) => String(prop) });',
          loader: 'js',
        }));
      },
    },
    {
      name: 'web-source-urls',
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
    },
  ];
}

function makeMobilePlugins(baselineRef: string | null) {
  const standIn = (file: string) => join(REPO_ROOT, 'apps/mobile/src/test/native', file);
  const mobileReact = join(REPO_ROOT, 'apps/mobile/node_modules/react');
  const mobileRenderer = join(REPO_ROOT, 'apps/mobile/node_modules/react-test-renderer');
  return [
    makeBaselineOverridePlugin(baselineRef),
    {
      name: 'mobile-native-standins',
      setup(build: PluginBuild) {
        // Force a single React instance matching react-test-renderer.
        build.onResolve({ filter: /^react$/ }, () => ({ path: join(mobileReact, 'index.js') }));
        build.onResolve({ filter: /^react\/jsx-runtime$/ }, () => ({
          path: join(mobileReact, 'jsx-runtime.js'),
        }));
        build.onResolve({ filter: /^react\/jsx-dev-runtime$/ }, () => ({
          path: join(mobileReact, 'jsx-dev-runtime.js'),
        }));
        build.onResolve({ filter: /^react-test-renderer$/ }, () => ({
          path: join(mobileRenderer, 'index.js'),
        }));
        build.onResolve({ filter: /^react-native$/ }, () => ({ path: standIn('react-native.ts') }));
        build.onResolve({ filter: /^react-native-svg$/ }, () => ({ path: standIn('svg.ts') }));
        build.onResolve(
          {
            filter:
              /^(expo|expo-clipboard|expo-image|expo-system-ui|expo-file-system|react-native-safe-area-context)$/,
          },
          () => ({ path: standIn('expo.ts') }),
        );
        build.onResolve({ filter: /^lucide-react-native\/icons\/.+$/ }, () => ({ path: standIn('expo.ts') }));
        build.onResolve(
          {
            filter:
              /^(@bsky\.app\/react-native-uitextview|react-native-gesture-handler|react-native-webview|mermaid\/dist\/mermaid\.min\.js|@whombat\/client\/pages\/pages-runtime\.js)$/,
          },
          ({ path }) => ({ path, namespace: 'mobile-stub' }),
        );
        build.onResolve({ filter: /^\.\.\/navigation\/hooks$/ }, ({ importer }) =>
          importer.includes('/apps/mobile/src/')
            ? { path: 'mobile-nav-hooks', namespace: 'mobile-stub' }
            : undefined,
        );
        build.onResolve({ filter: /^\.\/haptics$/ }, ({ importer }) =>
          importer.includes('/apps/mobile/src/')
            ? { path: 'mobile-haptics', namespace: 'mobile-stub' }
            : undefined,
        );
        build.onLoad({ filter: /.*/, namespace: 'mobile-stub' }, ({ path }) => {
          if (path === '@bsky.app/react-native-uitextview') {
            return {
              contents:
                "import { createElement } from 'react'; export const UITextView = ({ children, ...p }) => createElement('Text', p, children);",
              loader: 'js',
            };
          }
          if (path === 'react-native-gesture-handler') {
            return {
              contents:
                'export const Gesture = { Native: () => ({}) }; export const GestureDetector = ({ children }) => children ?? null;',
              loader: 'js',
            };
          }
          if (path === 'react-native-webview') {
            return {
              contents:
                "import { createElement } from 'react'; export const WebView = (p) => createElement('WebView', p);",
              loader: 'js',
            };
          }
          if (path === 'mermaid/dist/mermaid.min.js' || path === '@whombat/client/pages/pages-runtime.js') {
            return { contents: "export default '';", loader: 'js' };
          }
          if (path === 'mobile-nav-hooks') {
            return { contents: 'const noop = () => {}; export const useOpenUrl = () => noop;', loader: 'js' };
          }
          if (path === 'mobile-haptics') {
            return { contents: 'export const haptic = () => {};', loader: 'js' };
          }
          return { contents: 'export default {};', loader: 'js' };
        });
      },
    },
  ];
}

const SHARED_WORKLOAD_SNIPPET = `
function buildTypicalMessages(rng, count) {
  const templates = [
    (i) => \`Checked **service-\${i}** on \\\`10.100.0.\${(i % 200) + 10}\\\`. Latency is _normal_ and logs are clean.\`,
    (i) => \`Hey @Alice, can you review https://status.example.com/runs/\${1000 + i}? The deploy finished in 14s.\`,
    (i) => \`### Summary \${i}\\n\\n| Host | CPU | Mem |\\n| :--- | ---: | ---: |\\n| node-\${i} | 12% | 48% |\\n| node-\${i + 1} | 19% | 51% |\\n\\nAll checks passed.\`,
    (i) => \`- [x] Rotate key for \\\`app-\${i}\\\`\\n- [ ] Verify backup on \\\`storage-\${i}.example.com\\\`\\n  - Nested check for shard \${i % 4}\`,
    () => '👍 🎉',
    () => 'Step 1\\uFE0F\\u20E3 done, moving to 2\\uFE0F\\u20E3 #️⃣ *️⃣ with 🚀 and 👩‍💻!',
    (i) => \`> Note from run #\${i}: "don't retry" until the queue drains.\\n\\n\\\`\\\`\\\`ts\\nexport const id = \${i};\\nconsole.log("ok");\\n\\\`\\\`\\\`\`,
    (i) => \`De nachtelijke controle verwerkte \${100 + i} facturen zonder fouten. "Alles klopt" — volgende controle om 02:00 UTC.\`,
  ];
  const msgs = [];
  for (let i = 0; i < count; i++) {
    msgs.push(templates[rng.int(0, templates.length - 1)](i));
  }
  return msgs;
}

function buildLargeReply() {
  const sections = [];
  for (let s = 1; s <= 56; s++) {
    sections.push(
      \`## Section \${s}: Cluster Diagnostics\\n\\n\` +
      \`This section summarizes **node group \${s}** across \\\`10.100.\${s}.0/24\\\`. \` +
      \`Review [dashboard \${s}](https://metrics.example.com/g/\${s}) or ping @Ops if alerts spike. \` +
      \`Here's a quick check: "quoted text" with _italic_ and ~~stale~~ metrics.\\n\\n\` +
      \`| Metric | Baseline | Current | Status |\\n\` +
      \`| :--- | ---: | ---: | :---: |\\n\` +
      \`| p50 latency | 12 ms | 11 ms | ok |\\n\` +
      \`| p95 latency | 48 ms | 42 ms | ok |\\n\` +
      \`| Queue depth | 4 | 3 | ok |\\n\` +
      \`| Error rate | 0.01% | 0.00% | ok |\\n\\n\` +
      \`- [x] Verified replica lag on \\\`db-\${s}.example.com\\\`\\n\` +
      \`- [x] Confirmed disk headroom above 40%\\n\` +
      \`  - Partition \\\`/var/lib/data\\\` at 51%\\n\` +
      \`- [ ] Archive diagnostic bundle \${s}\\n\\n\` +
      \`\\\`\\\`\\\`json\\n{"group": \${s}, "healthy": true, "endpoint": "https://api.example.com/v1/g/\${s}"}\\n\\\`\\\`\\\`\\n\`,
    );
  }
  const text = sections.join('\\n');
  return text.length > 44_000 ? text.slice(0, 44_000) : text;
}

function splitIntoChunks(text, chunkCount) {
  const chunks = [];
  const step = Math.ceil(text.length / chunkCount);
  for (let i = 0; i < text.length; i += step) chunks.push(text.slice(i, i + step));
  return chunks;
}
`;

const WEB_WORKER_SOURCE = `
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
const { JSDOM } = createRequire(${JSON.stringify(join(REPO_ROOT, 'apps/web/package.json'))})('jsdom');
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { foldLead } from '@whombat/core/text';
import { RichText } from './apps/web/src/features/messaging/RichText.tsx';
import { measureSyncWorkload } from './scripts/perf/lib/harness.ts';
import { SeededRng } from './scripts/perf/lib/prng.ts';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost/',
});
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  HTMLElement: dom.window.HTMLElement,
  Node: dom.window.Node,
  Element: dom.window.Element,
});
Object.defineProperty(globalThis, 'navigator', { value: dom.window.navigator, configurable: true });

${SHARED_WORKLOAD_SNIPPET}

function parseArgs(argv) {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--variant' && argv[i + 1]) variant = argv[++i];
    else if (argv[i] === '--quick') quick = true;
  }
  return { variant, quick };
}

function sha256(str) {
  return createHash('sha256').update(str).digest('hex').slice(0, 16);
}

async function main() {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const rng = new SeededRng(0x07c4a701);
  const msgs = buildTypicalMessages(rng, 100);
  const largeReply = buildLargeReply();
  const streamText = largeReply.slice(0, 20_000);
  const streamChunks = splitIntoChunks(streamText, 25);

  const opts = quick
    ? { warmupRuns: 2, minSamples: 6, maxSamples: 16, minWallMs: 120, maxWallMs: 2000 }
    : { warmupRuns: 5, minSamples: 20, maxSamples: 80, minWallMs: 500, maxWallMs: 5000 };

  const container = document.getElementById('root');
  const payloads = [];

  // 1. Ordinary 100 chat messages on Web (fold + RichText mount in DOM)
  let ordinaryHtml = '';
  const ordStats = await measureSyncWorkload(() => {
    const root = createRoot(container);
    let foldSum = 0;
    const children = [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      const lead = foldLead(m);
      if (lead) foldSum += lead.length;
      children.push(createElement(RichText, { key: i, text: lead ?? m }));
    }
    flushSync(() => { root.render(createElement('div', null, children)); });
    const len = container.innerHTML.length;
    if (!ordinaryHtml) ordinaryHtml = container.innerHTML;
    flushSync(() => { root.unmount(); });
    return len + foldSum;
  }, { ...opts, targetSampleMs: 10, unitsPerCall: msgs.length, unitName: 'messages' });
  payloads.push({
    variant,
    workload: 'web_ordinary_100_msgs',
    stats: ordStats,
    extra: { outputSha256: sha256(ordinaryHtml), htmlChars: ordinaryHtml.length },
  });

  // 2. Large contract-valid reply (40.7 KB) on Web
  let largeHtml = '';
  const largeStats = await measureSyncWorkload(() => {
    const root = createRoot(container);
    const lead = foldLead(largeReply);
    flushSync(() => { root.render(createElement(RichText, { text: largeReply })); });
    const len = container.innerHTML.length;
    if (!largeHtml) largeHtml = container.innerHTML;
    flushSync(() => { root.unmount(); });
    return len + (lead ? lead.length : 0);
  }, { ...opts, targetSampleMs: 10, unitsPerCall: 1, unitName: 'replies' });
  payloads.push({
    variant,
    workload: 'web_large_reply',
    stats: largeStats,
    extra: { outputSha256: sha256(largeHtml), htmlChars: largeHtml.length },
  });

  // 3. 25-chunk streaming reply on ONE mounted Web RichText in DOM
  let streamHtml = '';
  const streamStats = await measureSyncWorkload(() => {
    const root = createRoot(container);
    let buf = '';
    let acc = 0;
    for (let i = 0; i < streamChunks.length; i++) {
      buf += streamChunks[i];
      flushSync(() => { root.render(createElement(RichText, { text: buf })); });
      acc += container.childNodes.length;
    }
    if (!streamHtml) streamHtml = container.innerHTML;
    flushSync(() => { root.unmount(); });
    return acc + streamHtml.length;
  }, { ...opts, targetSampleMs: 10, unitsPerCall: streamChunks.length, unitName: 'chunks' });
  payloads.push({
    variant,
    workload: 'web_streaming_25_chunks',
    stats: streamStats,
    extra: { outputSha256: sha256(streamHtml), htmlChars: streamHtml.length },
  });

  process.stdout.write('__PERF_JSON__' + JSON.stringify(payloads) + '\\n');
}

await main();
`;

const MOBILE_WORKER_SOURCE = `
import { createHash } from 'node:crypto';
import { createElement, useState } from 'react';
import { create } from 'react-test-renderer';
Object.assign(globalThis, { IS_REACT_NATIVE_TEST_ENVIRONMENT: true });
import { I18nProvider } from '@whombat/client/i18n/react';
import { foldLead } from '@whombat/core/text';
import { largeEmojiSize } from './apps/mobile/src/data/emojiText.ts';
import { memoryStore } from './apps/mobile/src/lib/kv.ts';
import { ThemeProvider } from './apps/mobile/src/theme/theme.tsx';
import { RichText } from './apps/mobile/src/ui/rich.tsx';
import { measureSyncWorkload } from './scripts/perf/lib/harness.ts';
import { SeededRng } from './scripts/perf/lib/prng.ts';

${SHARED_WORKLOAD_SNIPPET}

function parseArgs(argv) {
  let variant = 'baseline';
  let quick = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--variant' && argv[i + 1]) variant = argv[++i];
    else if (argv[i] === '--quick') quick = true;
  }
  return { variant, quick };
}

function sha256(str) {
  return createHash('sha256').update(str).digest('hex').slice(0, 16);
}

const store = memoryStore();
function wrap(child) {
  return createElement(I18nProvider, { locale: 'en' },
    createElement(ThemeProvider, { store }, child),
  );
}

async function main() {
  const { variant, quick } = parseArgs(process.argv.slice(2));
  const rng = new SeededRng(0x07c4a701);
  const msgs = buildTypicalMessages(rng, 100);
  const largeReply = buildLargeReply();
  const streamText = largeReply.slice(0, 20_000);
  const streamChunks = splitIntoChunks(streamText, 25);

  const opts = quick
    ? { warmupRuns: 2, minSamples: 6, maxSamples: 16, minWallMs: 120, maxWallMs: 2000 }
    : { warmupRuns: 5, minSamples: 20, maxSamples: 80, minWallMs: 500, maxWallMs: 5000 };

  const payloads = [];

  // 1. Ordinary 100 chat messages on Mobile (fold + largeEmojiSize + RichText)
  let ordJson = '';
  const ordStats = await measureSyncWorkload(() => {
    let foldSum = 0;
    const children = [];
    for (let i = 0; i < msgs.length; i++) {
      const m = msgs[i];
      const lead = foldLead(m);
      if (lead) foldSum += lead.length;
      const shown = lead ?? m;
      const emoji = largeEmojiSize(shown);
      children.push(createElement(RichText, {
        key: i,
        text: shown,
        color: '#111',
        accentColor: '#2563eb',
        codeBackground: '#eee',
        ...(emoji ?? {}),
      }));
    }
    const r = create(null);
    r.unstable_flushSync(() => {
      r.update(wrap(createElement('View', null, children)));
    });
    const tree = r.toJSON();
    if (!ordJson) {
      ordJson = JSON.stringify(tree);
      if (ordJson.length < 10_000) throw new Error('mobile_ordinary_100_msgs rendered too small: ' + ordJson.length);
    }
    r.unstable_flushSync(() => { r.unmount(); });
    return (tree ? 1 : 0) + foldSum + ordJson.length;
  }, { ...opts, targetSampleMs: 10, unitsPerCall: msgs.length, unitName: 'messages' });
  payloads.push({
    variant,
    workload: 'mobile_ordinary_100_msgs',
    stats: ordStats,
    extra: { outputSha256: sha256(ordJson), treeJsonChars: ordJson.length },
  });

  // 2. Large contract-valid reply (40.7 KB) on Mobile
  let largeJson = '';
  const largeStats = await measureSyncWorkload(() => {
    const lead = foldLead(largeReply);
    const emoji = largeEmojiSize(largeReply);
    const r = create(null);
    r.unstable_flushSync(() => {
      r.update(wrap(createElement(RichText, {
        text: largeReply,
        color: '#111',
        accentColor: '#2563eb',
        codeBackground: '#eee',
        ...(emoji ?? {}),
      })));
    });
    const tree = r.toJSON();
    if (!largeJson) {
      largeJson = JSON.stringify(tree);
      if (largeJson.length < 10_000) throw new Error('mobile_large_reply rendered too small: ' + largeJson.length);
    }
    r.unstable_flushSync(() => { r.unmount(); });
    return (lead ? lead.length : 0) + largeJson.length;
  }, { ...opts, targetSampleMs: 10, unitsPerCall: 1, unitName: 'replies' });
  payloads.push({
    variant,
    workload: 'mobile_large_reply',
    stats: largeStats,
    extra: { outputSha256: sha256(largeJson), treeJsonChars: largeJson.length },
  });

  // 3. 25-chunk streaming reply on ONE mounted Mobile RichText inside persistent app providers
  let streamJson = '';
  const streamStats = await measureSyncWorkload(() => {
    let setText = null;
    function StreamHost() {
      const [text, updateText] = useState('');
      setText = updateText;
      const emoji = largeEmojiSize(text);
      return createElement(RichText, {
        text,
        color: '#111',
        accentColor: '#2563eb',
        codeBackground: '#eee',
        ...(emoji ?? {}),
      });
    }
    const r = create(null);
    r.unstable_flushSync(() => {
      r.update(wrap(createElement(StreamHost)));
    });
    let buf = '';
    let acc = 0;
    for (let i = 0; i < streamChunks.length; i++) {
      buf += streamChunks[i];
      r.unstable_flushSync(() => {
        setText(buf);
      });
      acc += buf.length;
    }
    if (!streamJson) {
      streamJson = JSON.stringify(r.toJSON());
      if (streamJson.length < 10_000) throw new Error('mobile_streaming_25_chunks rendered too small: ' + streamJson.length);
    }
    r.unstable_flushSync(() => { r.unmount(); });
    return acc + streamJson.length;
  }, { ...opts, targetSampleMs: 10, unitsPerCall: streamChunks.length, unitName: 'chunks' });
  payloads.push({
    variant,
    workload: 'mobile_streaming_25_chunks',
    stats: streamStats,
    extra: { outputSha256: sha256(streamJson), treeJsonChars: streamJson.length },
  });

  process.stdout.write('__PERF_JSON__' + JSON.stringify(payloads) + '\\n');
}

await main();
`;

async function buildAppBundle(
  kind: 'web' | 'mobile',
  baselineRef: string | null,
  outfile: string,
): Promise<void> {
  const esbuild = loadEsbuild();
  const nodePaths =
    kind === 'web'
      ? [
          join(REPO_ROOT, 'apps/web/node_modules'),
          join(REPO_ROOT, 'packages/client/node_modules'),
          join(REPO_ROOT, 'packages/core/node_modules'),
          join(REPO_ROOT, 'node_modules'),
        ]
      : [
          join(REPO_ROOT, 'apps/mobile/node_modules'),
          join(REPO_ROOT, 'packages/client/node_modules'),
          join(REPO_ROOT, 'packages/core/node_modules'),
          join(REPO_ROOT, 'node_modules'),
        ];

  await esbuild.build({
    stdin: {
      contents: kind === 'web' ? WEB_WORKER_SOURCE : MOBILE_WORKER_SOURCE,
      resolveDir: REPO_ROOT,
      loader: 'ts',
    },
    outfile,
    bundle: true,
    platform: 'node',
    target: 'node24',
    format: 'esm',
    jsx: 'automatic',
    nodePaths,
    banner: { js: BANNER },
    define: {
      __filename: '__pfModuleFile',
      __dirname: '__pfModuleDir',
      'process.env.NODE_ENV': '"production"',
    },
    external: ['canvas', 'jsdom'],
    plugins: kind === 'web' ? makeWebPlugins(baselineRef) : makeMobilePlugins(baselineRef),
    logLevel: 'error',
  });
}

function mergeStats(runs: readonly SampleStats[]): SampleStats {
  const pooled: number[] = [];
  let totalOps = 0;
  let totalTimedMs = 0;
  let gcCount = 0;
  let gcDurationMs = 0;
  let peakRssBytes = 0;
  let maxRssBytes = 0;
  let retainedSum = 0;
  let coldSum = 0;
  for (const r of runs) {
    for (const s of r.samplesMs) pooled.push(s);
    totalOps += r.totalOps;
    totalTimedMs += r.totalTimedMs;
    gcCount += r.gc.count;
    gcDurationMs += r.gc.durationMs;
    if (r.peakRssBytes > peakRssBytes) peakRssBytes = r.peakRssBytes;
    if (r.processMaxRssBytes > maxRssBytes) maxRssBytes = r.processMaxRssBytes;
    retainedSum += r.retainedHeapDeltaBytes;
    coldSum += r.coldFirstMs;
  }
  const sorted = [...pooled].sort((a, b) => a - b);
  const med = quantile(sorted, 0.5);
  const p95 = quantile(sorted, 0.95);
  const p99 = quantile(sorted, 0.99);
  const first = runs[0] as SampleStats;
  return {
    ...first,
    count: sorted.length,
    totalOps,
    totalTimedMs,
    coldFirstMs: coldSum / runs.length,
    minMs: sorted[0] ?? 0,
    medianMs: med,
    meanMs: sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length),
    p95Ms: p95,
    p99Ms: p99,
    p99Valid: sorted.length >= 100,
    maxMs: sorted[sorted.length - 1] ?? 0,
    opsPerSec: totalTimedMs > 0 ? (totalOps * 1000) / totalTimedMs : Number.POSITIVE_INFINITY,
    samplesMs: pooled,
    gc: { count: gcCount, durationMs: gcDurationMs },
    retainedHeapDeltaBytes: Math.round(retainedSum / runs.length),
    peakRssBytes,
    processMaxRssBytes: maxRssBytes,
  };
}

interface AppRow {
  app: 'web' | 'mobile';
  workload: string;
  outputSha256Match: boolean;
  baselineSha256: string;
  integratedSha256: string;
  baseline: SampleStats;
  integrated: SampleStats;
  speedupMedian: number;
  speedupP95: number;
  speedupCold: number;
  speedupCi95Low: number;
  speedupCi95High: number;
  noiseFloorRatio: number;
  exceedsNoiseFloor: boolean;
}

async function runAppAbba(
  app: 'web' | 'mobile',
  baselineBundle: string,
  integratedBundle: string,
  rounds: number,
  quick: boolean,
): Promise<AppRow[]> {
  const rng = new SeededRng(app === 'web' ? 0x07eb2026 : 0x07ab2026);
  const extraArgs = quick ? ['--quick'] : [];
  const slots = new Map<
    string,
    {
      aRuns: SampleStats[];
      bRuns: SampleStats[];
      aMed: number[];
      bMed: number[];
      aaRatios: number[];
      aSha: string;
      bSha: string;
    }
  >();

  for (let r = 0; r < rounds; r++) {
    const order = (rng.u32() & 1) === 1 ? ['B', 'A', 'A', 'B'] : ['A', 'B', 'B', 'A'];
    const roundA = new Map<string, WorkerPayload[]>();
    const roundB = new Map<string, WorkerPayload[]>();
    for (const which of order) {
      const bundle = which === 'A' ? baselineBundle : integratedBundle;
      const rows = await runWorkerProcess(
        bundle,
        ['--variant', which === 'A' ? 'baseline' : 'integrated', ...extraArgs],
        {},
        180_000,
      );
      const map = which === 'A' ? roundA : roundB;
      for (const row of rows) {
        const list = map.get(row.workload) ?? [];
        list.push(row);
        map.set(row.workload, list);
      }
    }
    for (const [wl, aList] of roundA) {
      const bList = roundB.get(wl);
      if (!bList || aList.length !== 2 || bList.length !== 2) {
        throw new Error(`Incomplete ABBA round for ${app}/${wl}`);
      }
      const a0 = aList[0] as WorkerPayload;
      const a1 = aList[1] as WorkerPayload;
      const b0 = bList[0] as WorkerPayload;
      const b1 = bList[1] as WorkerPayload;
      const slot = slots.get(wl) ?? {
        aRuns: [],
        bRuns: [],
        aMed: [],
        bMed: [],
        aaRatios: [],
        aSha: String(a0.extra?.outputSha256 ?? ''),
        bSha: String(b0.extra?.outputSha256 ?? ''),
      };
      slot.aRuns.push(a0.stats, a1.stats);
      slot.bRuns.push(b0.stats, b1.stats);
      slot.aMed.push((a0.stats.medianMs + a1.stats.medianMs) / 2);
      slot.bMed.push((b0.stats.medianMs + b1.stats.medianMs) / 2);
      slot.aaRatios.push(
        Math.max(a0.stats.medianMs / a1.stats.medianMs, a1.stats.medianMs / a0.stats.medianMs),
      );
      slots.set(wl, slot);
    }
  }

  const out: AppRow[] = [];
  for (const [workload, slot] of slots) {
    const aaSorted = [...slot.aaRatios].sort((a, b) => a - b);
    const noiseFloorRatio = Math.max(1.03, quantile(aaSorted, 0.95));
    const baseMerged = mergeStats(slot.aRuns);
    const intMerged = mergeStats(slot.bRuns);
    const cmp = compareProcessMedians(
      slot.aMed,
      slot.bMed,
      baseMerged.p95Ms,
      intMerged.p95Ms,
      noiseFloorRatio,
    );
    const outputSha256Match = slot.aSha.length > 0 && slot.aSha === slot.bSha;
    if (!outputSha256Match) {
      throw new Error(
        `Rendered output mismatch on ${app}/${workload}: baseline=${slot.aSha} vs integrated=${slot.bSha}`,
      );
    }
    out.push({
      app,
      workload,
      outputSha256Match,
      baselineSha256: slot.aSha,
      integratedSha256: slot.bSha,
      baseline: baseMerged,
      integrated: intMerged,
      speedupMedian: cmp.speedupMedian,
      speedupP95: cmp.speedupP95,
      speedupCold: intMerged.coldFirstMs > 0 ? baseMerged.coldFirstMs / intMerged.coldFirstMs : 1,
      speedupCi95Low: cmp.speedupCi95Low,
      speedupCi95High: cmp.speedupCi95High,
      noiseFloorRatio,
      exceedsNoiseFloor: cmp.exceedsNoiseFloor,
    });
  }
  return out;
}

function parseCli(argv: readonly string[]): {
  rounds: number;
  quick: boolean;
  baselineRef: string;
  outPath: string | null;
} {
  let rounds = 5;
  let quick = false;
  let baselineRef = '01390ac164';
  let outPath: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--rounds' && argv[i + 1]) rounds = Math.max(1, Number.parseInt(argv[++i] as string, 10));
    else if (a === '--quick') quick = true;
    else if (a === '--baseline-ref' && argv[i + 1]) baselineRef = argv[++i] as string;
    else if (a === '--out' && argv[i + 1]) outPath = resolve(argv[++i] as string);
  }
  return { rounds, quick, baselineRef, outPath };
}

async function main(): Promise<void> {
  const cli = parseCli(process.argv.slice(2));
  const dir = mkdtempSync(join(tmpdir(), 'wb-perf-07-apps-'));
  try {
    console.log(
      `[perf-07-apps] Building integrated Web & Mobile bundles (baseline=${cli.baselineRef} vs working tree, rounds=${cli.rounds}, quick=${cli.quick})...`,
    );
    const webBase = join(dir, 'web-baseline.mjs');
    const webInt = join(dir, 'web-integrated.mjs');
    const mobBase = join(dir, 'mobile-baseline.mjs');
    const mobInt = join(dir, 'mobile-integrated.mjs');

    await Promise.all([
      buildAppBundle('web', cli.baselineRef, webBase),
      buildAppBundle('web', null, webInt),
      buildAppBundle('mobile', cli.baselineRef, mobBase),
      buildAppBundle('mobile', null, mobInt),
    ]);

    const webRows = await runAppAbba('web', webBase, webInt, cli.rounds, cli.quick);
    const mobileRows = await runAppAbba('mobile', mobBase, mobInt, cli.rounds, cli.quick);
    const rows = [...webRows, ...mobileRows];

    for (const r of rows) {
      const bGc = (r.baseline.gc.durationMs * 1000) / Math.max(1, r.baseline.totalOps);
      const iGc = (r.integrated.gc.durationMs * 1000) / Math.max(1, r.integrated.totalOps);
      const bRss = r.baseline.processMaxRssBytes / 1048576;
      const iRss = r.integrated.processMaxRssBytes / 1048576;
      const flag = r.exceedsNoiseFloor ? 'PASS' : 'NOISE';
      console.log(
        `  [${r.app}] ${r.workload}: med ${r.baseline.medianMs.toFixed(2)} -> ${r.integrated.medianMs.toFixed(2)} ms (${r.speedupMedian.toFixed(2)}x [${r.speedupCi95Low.toFixed(2)}x, ${r.speedupCi95High.toFixed(2)}x]) | p95 ${r.baseline.p95Ms.toFixed(2)} -> ${r.integrated.p95Ms.toFixed(2)} ms (${r.speedupP95.toFixed(2)}x) | cold ${r.baseline.coldFirstMs.toFixed(2)} -> ${r.integrated.coldFirstMs.toFixed(2)} ms (${r.speedupCold.toFixed(2)}x) | GC ${bGc.toFixed(0)} -> ${iGc.toFixed(0)} µs/op | maxRSS ${bRss.toFixed(1)} -> ${iRss.toFixed(1)} MiB | sha=${r.integratedSha256} [${flag}]`,
      );
    }

    if (cli.outPath) {
      mkdirSync(dirname(cli.outPath), { recursive: true });
      writeFileSync(
        cli.outPath,
        `${JSON.stringify({ baselineRef: cli.baselineRef, rounds: cli.rounds, quick: cli.quick, rows }, null, 2)}\n`,
        'utf8',
      );
      console.log(`[perf-07-apps] Wrote results to ${cli.outPath}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

await main();
