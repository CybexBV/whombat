/**
 * Rolldown chunk-splitting rules and short chunk names for `apps/web/vite.config.ts`.
 * Kept in its own pure module (like `boot-preload.ts` and `fixture-chunks.ts`) so unit tests
 * can verify chunk boundaries and naming without evaluating Node-only `vite.config.ts` paths.
 */

const NODE_MODULES = (names: string) => new RegExp(`[\\\\/]node_modules[\\\\/](?:${names})[\\\\/]`);

/**
 * Chunks (docs/decisions/web-efficiency.md). The libraries change only when a dependency or the contracts move, so
 * each is a chunk of its own the browser keeps across app releases: React, the router, the query cache, zod, the
 * contracts (`@whombat/core`, `@whombat/protocol`) and the canvas editor's (canvases only).
 *
 * Boot, Demo/Fixtures, Whombat Work, and Whombat Home code are partitioned into disjoint, non-recursive groups:
 * - `app` holds only genuine `apps/web/src/` boot files so workspace barrels never bloat boot before tree-shaking.
 * - `boot-pkg` holds boot-shared workspace package modules while excluding non-boot Home/Work barrel targets.
 * - `demo` isolates on-demand mock-world / fixture modules so threshold merging never pulls fixtures or fake Home
 *   data into `ApplianceApp` or `HomeOnlyApp`.
 * - `home-screens` / `home-pkg` and `work-screens` / `work-pkg` stay strictly disjoint so threshold merging only
 *   combines chunks within the same product.
 */
export function codeSplitting(isBoot: (id: string) => boolean) {
  const webSource = /[\\/]apps[\\/]web[\\/]src[\\/]/;
  const contracts = /[\\/]packages[\\/](?:core|protocol)[\\/]src[\\/]/;
  const demoOnly =
    /[\\/](?:packages[\\/]fixtures[\\/]|apps[\\/]web[\\/]src[\\/](?:managed[\\/](?:DemoWorld\.tsx$|fake[\\/])|app[\\/](?:fixtureWorld|FixtureScreenMode|[a-zA-Z]+Fixtures)\.tsx?$)|packages[\\/]client[\\/]src[\\/](?:fixtures[\\/]|[^\\/]+[\\/](?:fake[^\\/]*|fixtures[^\\/]*)\.ts$|[^\\/]+Fake\.ts$)|packages[\\/]home-api[\\/]src[\\/](?:v2[\\/])?examples\.ts$)/;
  const homeWebScreens =
    /[\\/]apps[\\/]web[\\/]src[\\/]features[\\/](?:homeBox|homeBoxApp|homeDashboards)[\\/]/;
  const homeWebBridge =
    /[\\/]apps[\\/]web[\\/]src[\\/]features[\\/](?:homeBox[\\/]search|homeBoxApp[\\/](?:homeOnlyPath|ownHomesPeek|startCacheWipe|homePushPeek|homeHubContext|lazyHub|frameAccount|routes|HomeMigrateSearch))\.tsx?$/;
  const homePackages =
    /[\\/]packages[\\/](?:home-api[\\/]src|client[\\/]src[\\/](?:homeBox|homeBoxApp|i18n[\\/]messages[\\/](?:homeBox|homeBoxApp|homeMove|homeEntities|homeHousehold|homeRules|homeSetup|homeQuick|homeOperation|homeFlows|homeGroups|homeQuestion|homeDashboard|homeNotify|homeRecovery|dash)))[\\/.]/;
  // Home-package modules legitimately referenced by cross-product code (`personal-passkeys.ts`, `boxMenu.ts`,
  // `unified/homeRows.ts`, `unified/homeWatch.ts`, `manage-home-reach.ts`); keeping them out of `home-pkg`
  // prevents threshold merges from pulling `homeBoxApp/index.ts` and Home-only packages into boot or Work.
  const homePackageShared =
    /[\\/]packages[\\/](?:home-api[\\/]src[\\/](?:v2[\\/](?:app-session|errors|fast-start|people|tunnel|dashboards|favourites|mode|overview|presence)|pairing|common|version|base64|envelope|live|sizes|control)|client[\\/]src[\\/](?:homeBox[\\/](?:api|format|health|when|v2[\\/](?:passkey|whombat))|homeBoxApp[\\/](?:api|menu|words)|i18n[\\/]messages[\\/](?:homeBox|homeBoxApp|homeHealth|homeNotify|homeRecovery)))\.ts$/;
  // Workspace package modules re-exported by `@whombat/client/managed` or `@whombat/client/unified` barrels that
  // hosted boot (`ManagedRoot`) does not use, but which statically import Home-only or Work-only packages.
  const nonBootPkgBarrels =
    /[\\/]packages[\\/]client[\\/]src[\\/](?:managed[\\/](?:react|manageHomes|manage-home-reach|passkey-migration)|unified[\\/](?:boxMenu|homeRows|homeWatch|merge))\.ts$/;
  // Work-only screens and shell; explicitly excludes shared browser utilities like `features/screens/wakeLock.ts`.
  const workWebOnly =
    /[\\/]apps[\\/]web[\\/]src[\\/](?:features[\\/](?!(?:homeBox|homeBoxApp|homeDashboards|mobile|whatsNew)[\\/]|screens[\\/]wakeLock\.ts$|unified[\\/](?:WhombatMark|WhombatPill|allContext|unified\.module))|app[\\/](?:App|router|services|providers|shell[\\/](?:BurrowShell|AssistantSidebar\.tsx$|ShellLayout\.tsx$|firstReads|hosts|hooks|keyboard|shellState|channelsSidebar|threadOrigin|assistantSidebarModel|AgentsBlockedNotice))|managed[\\/](?:ApplianceApp|browserCache\.ts|BoxRoot))/;
  const workPackages =
    /[\\/]packages[\\/]client[\\/]src[\\/](?:hosts|finance|desk|voice|query|react|connections|i18n[\\/]messages[\\/](?:chatWork|connectionsHosts|finance|deskScreens))[\\/.]/;

  const isDemo = (id: string) => demoOnly.test(id);
  const isHomeScreen = (id: string) => !isDemo(id) && homeWebScreens.test(id) && !homeWebBridge.test(id);
  const isHomePkgOnly = (id: string) => !isDemo(id) && homePackages.test(id) && !homePackageShared.test(id);
  const isWorkScreen = (id: string) => !isBoot(id) && !isDemo(id) && workWebOnly.test(id);
  const isWorkPkgOnly = (id: string) => !isBoot(id) && !isDemo(id) && workPackages.test(id);
  const lucideIcons = NODE_MODULES('lucide-react');

  return {
    groups: [
      { name: 'react', test: NODE_MODULES('react|react-dom|scheduler'), priority: 40 },
      {
        name: 'router',
        test: NODE_MODULES('@tanstack[\\\\/](?:react-router|router-core|history|react-store|store)'),
        priority: 40,
      },
      { name: 'query', test: NODE_MODULES('@tanstack[\\\\/](?:query-core|react-query)'), priority: 40 },
      { name: 'zod', test: NODE_MODULES('zod'), priority: 40 },
      // Stable crypto/transport and icon libraries rarely change across releases; keep them separately cached.
      {
        name: 'crypto',
        test: NODE_MODULES(
          '@noble|@libp2p|@chainsafe|multiformats|uint8arrays|fflate|it-[a-z-]+|cborg|protons-runtime|@scure',
        ),
        priority: 38,
      },
      // Partition icons by actual entry usage so boot loads only the icons it renders and lazy screens load theirs on demand.
      {
        name: 'icons',
        test: lucideIcons,
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 20_000,
        priority: 38,
      },
      // Boot contract modules consolidate into one compact chunk without entry-aware fragmentation.
      {
        name: 'contracts',
        test: (id: string) => contracts.test(id) && isBoot(id),
        includeDependenciesRecursively: false,
        priority: 30,
      },
      {
        name: 'contracts-more',
        test: (id: string) => contracts.test(id) && !isBoot(id),
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 20_000,
        priority: 30,
      },
      // The canvas editor's libraries (Tiptap, ProseMirror, Yjs, Hocuspocus): only canvases load them.
      {
        name: 'editor',
        test: NODE_MODULES('@tiptap|prosemirror-[a-z-]+|yjs|y-protocols|lib0'),
        priority: 30,
      },
      // Genuine boot app files stay in one compact `app` chunk without capturing workspace package barrels.
      {
        name: 'app',
        test: (id: string) => isBoot(id) && webSource.test(id) && !isDemo(id) && !isHomeScreen(id),
        includeDependenciesRecursively: false,
        priority: 28,
      },
      // Boot-walked workspace package modules stay in one compact chunk, excluding non-boot Home/Work barrel targets.
      {
        name: 'boot-pkg',
        test: (id: string) =>
          isBoot(id) &&
          !webSource.test(id) &&
          !contracts.test(id) &&
          !isDemo(id) &&
          !isHomePkgOnly(id) &&
          !nonBootPkgBarrels.test(id),
        includeDependenciesRecursively: false,
        priority: 27,
      },
      // On-demand mock world & fixture helpers stay isolated from Work and Home product chunks.
      {
        name: 'demo',
        test: isDemo,
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 20_000,
        priority: 26,
      },
      // Keep `manage-home-reach.ts` out of the `shared` catch-all so `@whombat/client/managed/react`
      // never co-bundles it with `Home.tsx` (which imports the full Home hub and `@whombat/client/home-box-app`).
      {
        name: 'manage-home-reach',
        test: /[\\/]packages[\\/]client[\\/]src[\\/]managed[\\/]manage-home-reach\.ts$/,
        includeDependenciesRecursively: false,
        priority: 26,
      },
      // Home-only screens and Home-only packages stay in disjoint non-recursive groups.
      {
        name: 'home-screens',
        test: isHomeScreen,
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 0,
        priority: 25,
      },
      {
        name: 'home-pkg',
        test: isHomePkgOnly,
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 0,
        priority: 24,
      },
      // Work-only screens and Work-only packages stay in disjoint non-recursive groups.
      {
        name: 'work-screens',
        test: isWorkScreen,
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 20_000,
        priority: 23,
      },
      {
        name: 'work-pkg',
        test: isWorkPkgOnly,
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 20_000,
        priority: 22,
      },
      // Remaining shared non-boot code (neither Home-only nor Work-only) never merges across unrelated entries.
      {
        name: 'shared',
        test: (id: string) => !isBoot(id),
        minShareCount: 2,
        includeDependenciesRecursively: false,
        entriesAware: true,
        entriesAwareMergeThreshold: 0,
        priority: 10,
      },
    ],
  };
}

/** Shortens Rolldown's `entriesAware` chunk names (`group~EntryA~EntryB…`) to `group` so tar paths stay short. */
export const splitChunkName = (name: string | undefined): string | null => {
  if (!name) return null;
  const tilde = name.indexOf('~');
  return tilde > 0 ? name.slice(0, tilde) : null;
};
