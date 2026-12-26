import assert from 'node:assert/strict';
import test from 'node:test';
import {
  analyzeMetroGraph,
  classifyMobileModule,
  compareMobileRuns,
  extractPackageName,
  findShortestPath,
} from '../apps/mobile/scripts/benchmark-separation.mjs';
import {
  compareBenchmarks,
  renderComparisonMarkdown,
  renderSnapshotMarkdown,
} from './benchmark-separation.mjs';
import { analyzeWebBuild, classifyWebModule, parseIndexHtml } from './benchmark-web-separation.mjs';

test('extractPackageName handles normal and pnpm virtual-store paths', () => {
  assert.equal(
    extractPackageName(
      'node_modules/.pnpm/expo-location@57.0.24_react@19.2.3/node_modules/expo-location/build/index.js',
    ),
    'expo-location',
  );
  assert.equal(
    extractPackageName(
      'node_modules/.pnpm/@tanstack+react-query@5.103.2/node_modules/@tanstack/react-query/build/index.js',
    ),
    '@tanstack/react-query',
  );
  assert.equal(extractPackageName('apps/mobile/src/App.tsx'), null);
});

test('classifyMobileModule separates Whombat Home from Whombat Burrow Home', () => {
  assert.equal(classifyMobileModule('apps/mobile/src/screens/home/OverviewParts.tsx'), 'workScreens');
  assert.equal(classifyMobileModule('packages/client/src/home/dustyCards.ts'), 'workPackages');
  assert.equal(classifyMobileModule('apps/mobile/src/screens/homeBox/HomeScreen.tsx'), 'homeScreens');
  assert.equal(classifyMobileModule('apps/mobile/src/homeBoxApp/HomeProductApp.tsx'), 'homeScreens');
  assert.equal(classifyMobileModule('apps/mobile/src/homePresence/tasks.ts'), 'homeApp');
  assert.equal(classifyMobileModule('apps/mobile/modules/whombat-lan/index.ts'), 'homeApp');
  assert.equal(classifyMobileModule('apps/mobile/modules/whombat-voice/index.ts'), 'mobileShared');
  assert.equal(classifyMobileModule('apps/mobile/src/voice/permissionPause.ts'), 'mobileShared');
  assert.equal(classifyMobileModule('apps/mobile/src/voice/homeRecorder.ts'), 'homeApp');
  assert.equal(classifyMobileModule('apps/mobile/src/voice/nativeRecorder.ts'), 'workApp');
  assert.equal(classifyMobileModule('packages/home-api/src/v2/calls.ts'), 'homePackages');
  assert.equal(classifyMobileModule('packages/client/src/i18n/messages/dashCharts.ts'), 'homePackages');
  assert.equal(classifyMobileModule('apps/mobile/src/fixtures/homeBoxApp.ts'), 'fixturesAndDemo');
});

test('analyzeMetroGraph traces shortest transitive chains to forbidden native modules and screens', () => {
  const graph = analyzeMetroGraph(
    {
      entryPoint: 'apps/mobile/index.ts',
      preModules: [{ path: 'metro/prelude.js', transformedBytes: 120 }],
      modules: [
        {
          path: 'apps/mobile/index.ts',
          transformedBytes: 500,
          types: ['js/module'],
          deps: ['apps/mobile/src/homePresence/tasks.ts', 'apps/mobile/src/App.tsx'],
        },
        {
          path: 'apps/mobile/src/homePresence/tasks.ts',
          transformedBytes: 400,
          types: ['js/module'],
          deps: ['node_modules/.pnpm/expo-task-manager@1/node_modules/expo-task-manager/index.js'],
        },
        {
          path: 'node_modules/.pnpm/expo-task-manager@1/node_modules/expo-task-manager/index.js',
          transformedBytes: 1200,
          types: ['js/module'],
          deps: [],
        },
        {
          path: 'apps/mobile/src/App.tsx',
          transformedBytes: 800,
          types: ['js/module'],
          deps: ['apps/mobile/src/screens/ChatScreen.tsx', 'apps/mobile/src/screens/homeBox/HomeScreen.tsx'],
        },
        {
          path: 'apps/mobile/src/screens/ChatScreen.tsx',
          transformedBytes: 3000,
          types: ['js/module'],
          deps: ['apps/mobile/modules/whombat-voice/index.ts'],
        },
        {
          path: 'apps/mobile/modules/whombat-voice/index.ts',
          transformedBytes: 700,
          types: ['js/module'],
          deps: [],
        },
        {
          path: 'apps/mobile/src/screens/homeBox/HomeScreen.tsx',
          transformedBytes: 4500,
          types: ['js/module'],
          deps: ['packages/home-api/src/v2/index.ts'],
        },
        {
          path: 'packages/home-api/src/v2/index.ts',
          transformedBytes: 2500,
          types: ['js/module'],
          deps: [],
        },
      ],
    },
    { product: 'whombat' },
  );

  assert.equal(graph.totals.moduleCount, 8);
  assert.equal(graph.productTotals.home.screens.moduleCount, 1);
  assert.equal(graph.productTotals.work.screens.moduleCount, 1);
  const taskMgr = graph.nativeModules.homeOnly.find((m) => m.name === 'expo-task-manager');
  assert.equal(taskMgr?.present, true);
  assert.deepEqual(taskMgr?.shortestChain, [
    'apps/mobile/index.ts',
    'apps/mobile/src/homePresence/tasks.ts',
    'npm:expo-task-manager/index.js',
  ]);
  assert.deepEqual(graph.forbiddenForProduct?.nativeModules, ['expo-task-manager']);
  assert.equal(graph.forbiddenForProduct?.crossProductScreenCount, 1);
});

test('findShortestPath returns null when unreachable', () => {
  const adj = new Map([
    ['a', ['b']],
    ['b', []],
    ['c', []],
  ]);
  assert.deepEqual(
    findShortestPath(adj, 'a', (n) => n === 'b'),
    ['a', 'b'],
  );
  assert.equal(
    findShortestPath(adj, 'a', (n) => n === 'c'),
    null,
  );
});

test('parseIndexHtml and analyzeWebBuild report boot preloads and cross-product bleed', () => {
  assert.equal(classifyWebModule('apps/web/src/features/home/DoneScreen.tsx'), 'workWeb');
  assert.equal(classifyWebModule('apps/web/src/features/homeBoxApp/HomeOnlyApp.tsx'), 'homeWeb');
  assert.equal(classifyWebModule('apps/web/src/features/homeDashboards/HomeDashboardsScreen.tsx'), 'homeWeb');

  const html = `
    <script src="/assets/theme-init-abc.js"></script>
    <link rel="modulepreload" href="/assets/app-123.js" crossorigin>
    <link rel="preload" as="style" href="/assets/app-123.css" crossorigin>
    <link rel="preload" as="font" href="/assets/font.woff2" crossorigin>
    <script type="module" src="/assets/index-123.js"></script>
  `;
  const parsed = parseIndexHtml(html);
  assert.deepEqual(parsed.scripts, ['assets/theme-init-abc.js', 'assets/index-123.js']);
  assert.deepEqual(parsed.modulepreloads, ['assets/app-123.js']);
  assert.deepEqual(parsed.preloadedStyles, ['assets/app-123.css']);
  assert.deepEqual(parsed.preloadedFonts, ['assets/font.woff2']);

  const analysis = analyzeWebBuild({
    indexHtml: html,
    modules: [
      {
        id: 'apps/web/src/main.tsx',
        importedIds: [],
        dynamicallyImportedIds: ['apps/web/src/managed/ManagedRoot.tsx'],
      },
      {
        id: 'apps/web/src/managed/ManagedRoot.tsx',
        importedIds: [
          'apps/web/src/features/homeBoxApp/homeOnlyPath.ts',
          'node_modules/.pnpm/mermaid@11/node_modules/mermaid/dist/mermaid.min.js?url',
        ],
        dynamicallyImportedIds: ['apps/web/src/features/homeBoxApp/HomeOnlyApp.tsx'],
      },
      {
        id: 'node_modules/.pnpm/mermaid@11/node_modules/mermaid/dist/mermaid.min.js?url',
        importedIds: [],
        dynamicallyImportedIds: [],
      },
      { id: 'apps/web/src/features/homeBoxApp/homeOnlyPath.ts', importedIds: [], dynamicallyImportedIds: [] },
      {
        id: 'apps/web/src/features/homeBoxApp/HomeOnlyApp.tsx',
        importedIds: ['apps/web/src/features/chats/ChatRoomScreen.tsx'],
        dynamicallyImportedIds: [],
      },
      { id: 'apps/web/src/features/chats/ChatRoomScreen.tsx', importedIds: [], dynamicallyImportedIds: [] },
    ],
    chunks: [
      {
        fileName: 'assets/index-123.js',
        name: 'index',
        isEntry: true,
        isDynamicEntry: false,
        facadeModuleId: 'apps/web/src/main.tsx',
        imports: [],
        dynamicImports: ['assets/app-123.js'],
        importedCss: [],
        bytes: 1000,
        gzipBytes: 500,
        brotliBytes: 400,
        sha256: '1111',
        modules: { 'apps/web/src/main.tsx': 900 },
      },
      {
        fileName: 'assets/app-123.js',
        name: 'app',
        isEntry: false,
        isDynamicEntry: true,
        facadeModuleId: 'apps/web/src/managed/ManagedRoot.tsx',
        imports: [],
        dynamicImports: ['assets/HomeOnlyApp-123.js'],
        importedCss: ['assets/app-123.css'],
        bytes: 5000,
        gzipBytes: 2000,
        brotliBytes: 1700,
        sha256: '2222',
        modules: {
          'apps/web/src/managed/ManagedRoot.tsx': 3500,
          'apps/web/src/features/homeBoxApp/homeOnlyPath.ts': 400,
          'node_modules/.pnpm/mermaid@11/node_modules/mermaid/dist/mermaid.min.js?url': 60,
        },
      },
      {
        fileName: 'assets/HomeOnlyApp-123.js',
        name: 'HomeOnlyApp',
        isEntry: false,
        isDynamicEntry: true,
        facadeModuleId: 'apps/web/src/features/homeBoxApp/HomeOnlyApp.tsx',
        imports: ['assets/shared-1.js'],
        dynamicImports: [],
        importedCss: [],
        bytes: 4000,
        gzipBytes: 1500,
        brotliBytes: 1300,
        sha256: '3333',
        modules: { 'apps/web/src/features/homeBoxApp/HomeOnlyApp.tsx': 3200 },
      },
      {
        fileName: 'assets/shared-1.js',
        name: 'shared',
        isEntry: false,
        isDynamicEntry: false,
        facadeModuleId: null,
        imports: [],
        dynamicImports: [],
        importedCss: [],
        bytes: 2000,
        gzipBytes: 900,
        brotliBytes: 800,
        sha256: '4444',
        modules: { 'apps/web/src/features/chats/ChatRoomScreen.tsx': 1800 },
      },
    ],
    assets: [
      {
        fileName: 'assets/theme-init-abc.js',
        ext: '.js',
        bytes: 200,
        gzipBytes: 120,
        brotliBytes: 100,
        sha256: 'a',
      },
      {
        fileName: 'assets/app-123.css',
        ext: '.css',
        bytes: 800,
        gzipBytes: 300,
        brotliBytes: 250,
        sha256: 'b',
      },
    ],
  });

  assert.equal(analysis.initialBoot.jsBytes, 6200);
  assert.deepEqual(analysis.initialBoot.heavyWorkVendors, []);
  assert.equal(analysis.initialBoot.homeBleedInBoot.staticImportedModules, 1);
  assert.deepEqual(analysis.initialBoot.homeBleedInBoot.shortestStaticChain, [
    'apps/web/src/managed/ManagedRoot.tsx',
    'apps/web/src/features/homeBoxApp/homeOnlyPath.ts',
  ]);
  assert.equal(analysis.entrypoints.homeOnlyApp.present, true);
  assert.equal(analysis.entrypoints.homeOnlyApp.crossProductBleed.cobundledInStaticChunksModules, 1);
  assert.equal(analysis.entrypoints.homeOnlyApp.crossProductBleed.cobundledInStaticChunksBytes, 1800);
});

test('before/after comparison computes deltas and renders markdown', () => {
  const mkRun = (product, jsBytes, hermesBytes, homeMods, workMods) => ({
    product,
    platform: 'android',
    js: { bytes: jsBytes, gzipBytes: jsBytes / 4 },
    hermes: { bytes: hermesBytes, gzipBytes: hermesBytes / 3 },
    assets: { fileCount: 10, totalBytes: 10000 },
    graph: {
      totals: { moduleCount: homeMods + workMods + 100 },
      productTotals: {
        home: {
          moduleCount: homeMods,
          transformedBytes: homeMods * 1000,
          screens: { moduleCount: homeMods / 2 },
        },
        work: {
          moduleCount: workMods,
          transformedBytes: workMods * 1000,
          screens: { moduleCount: workMods / 2 },
        },
      },
      nativeModules: { workOnly: [], homeOnly: [] },
      forbiddenForProduct: product === 'whombat' ? { nativeModules: [], crossProductScreenCount: 0 } : null,
    },
  });

  const before = {
    ref: '2b92db8e5e',
    generatedAt: '2026-12-18T00:00:00Z',
    nodeVersion: 'v24.0.0',
    mobile: { runs: [mkRun('combined', 1000000, 2000000, 200, 300)] },
    web: null,
  };
  const after = {
    ref: 'after-split',
    generatedAt: '2026-12-19T00:00:00Z',
    nodeVersion: 'v24.0.0',
    mobile: { runs: [mkRun('whombat', 600000, 1200000, 0, 300)] },
    web: null,
  };

  const single = compareMobileRuns(before.mobile.runs[0], after.mobile.runs[0]);
  assert.equal(single.hermesBytes.diff, -800000);
  assert.equal(single.hermesBytes.pct, -40);

  const cmp = compareBenchmarks(before, after);
  const md = renderComparisonMarkdown(cmp);
  assert.match(md, /combined -> whombat \(android\)/);
  assert.match(md, /-40%/);

  const snapMd = renderSnapshotMarkdown(before);
  assert.match(snapMd, /2b92db8e5e/);
});
