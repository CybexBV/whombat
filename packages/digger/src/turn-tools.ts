/**
 * Per-turn tool assembly for `DiggerTurnRunner`, matching what Hermes offers a turn under Whombat:
 * built-in file & command tools, browser tools over direct CDP, Brave web search, memory, read &
 * write skills, vision, session-scoped todo list, cross-engine session search, sandboxed
 * `execute_code`, and `delegate_task` — each gated by turn posture (`outside`, `assessment`,
 * `disabledToolsets`, browser access, Brave key, commands launcher) and filtered fail-closed by
 * `ToolRegistry`'s policy and sandbox.
 */
import { join } from 'node:path';
import type { DiggerTurnStart } from '@whombat/core';
import {
  type BrowserDriver,
  BrowserSession,
  type BrowserTurnAccess,
  createBrowserTools,
  type HostResolver,
} from './browser/index.js';
import type { MemoryStore } from './memory/index.js';
import { createMemoryTool } from './memory/index.js';
import type { ModelEffort, ModelTransport } from './model/types.js';
import {
  createSkillManageTool,
  createSkillsListTool,
  createSkillViewTool,
  type SkillCatalog,
  type SkillManager,
} from './skills/index.js';
import { adaptBrowserTool, adaptSimpleTool } from './tool-adapter.js';
import {
  type CommandLauncher,
  createCommandTool,
  createDelegateDiggerTool,
  createExecuteCodeTool,
  createFileTools,
  createSessionSearchTool,
  createTodoTool,
  createTurnRegistry,
  createVisionTool,
  type GrepWorkerPool,
  resolveCommandLauncher,
  type TodoStore,
  type ToolRegistry,
  type VisionRepeatTracker,
  type WebSearchToolOptions,
  webSearchToolsForTurn,
} from './tools/index.js';
import type { DiggerTool } from './tools/types.js';
import { routeSupportsNativeVision } from './transport.js';
import type { WriteRecordStore } from './writes/index.js';

export interface BuildTurnToolsParams {
  readonly start: DiggerTurnStart;
  readonly profileDir: string;
  readonly turnEnv: Readonly<NodeJS.ProcessEnv>;
  readonly signal: AbortSignal;
  readonly transport: ModelTransport;
  readonly writeStore: WriteRecordStore;
  readonly model: string;
  readonly effort?: ModelEffort;
  readonly memoryStore: MemoryStore | null;
  readonly skillCatalog: SkillCatalog | null;
  readonly skillManager: SkillManager | null;
  readonly todoStore: TodoStore | null;
  readonly visionRepeats: VisionRepeatTracker;
  readonly nativeTurnImages: ReadonlySet<string>;
  readonly getSessionId: () => string | null;
  readonly mcpTools: readonly DiggerTool[];
  readonly extraFromSeam: readonly DiggerTool[];
  readonly browserDriver?: BrowserDriver | ((access: BrowserTurnAccess) => BrowserDriver);
  readonly browserResolveHost?: HostResolver;
  readonly webSearchOptions?: Omit<WebSearchToolOptions, 'braveApiKey'>;
  readonly executeCodeLauncher?: CommandLauncher | null;
  readonly grepPool?: GrepWorkerPool;
  readonly now: () => number;
  /** The engine's log. */
  readonly log?: (message: string) => void;
}

export interface BuiltTurnTools {
  readonly registry: ToolRegistry;
  readonly browserSession: BrowserSession | null;
  readonly disabledToolsets: ReadonlySet<string>;
  close(): Promise<void>;
}

function collectTurnSecrets(start: DiggerTurnStart): string[] {
  const secrets: string[] = [];
  if (start.mcp.token) secrets.push(start.mcp.token);
  if (start.braveApiKey) secrets.push(start.braveApiKey);
  for (const server of start.vaultMcpServers ?? []) {
    for (const h of server.headers) {
      if (h.value) secrets.push(h.value);
    }
  }
  return secrets;
}

function mergeWithOverride(base: readonly DiggerTool[], overrides: readonly DiggerTool[]): DiggerTool[] {
  if (overrides.length === 0) return [...base];
  const overrideNames = new Set(overrides.map((t) => t.name));
  return [...base.filter((t) => !overrideNames.has(t.name)), ...overrides];
}

/**
 * Builds the turn's policy-filtered `ToolRegistry` and optional `BrowserSession`.
 * Linking `signal` to `BrowserSession.close()` guarantees Stop immediately aborts in-flight CDP calls.
 */
export function buildTurnTools(params: BuildTurnToolsParams): BuiltTurnTools {
  const { start, profileDir, turnEnv, signal } = params;
  const outside = Boolean(start.outside);
  const assessment = Boolean(start.assessment);
  const disabledToolsets = new Set(
    (start.disabledToolsets ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
  );
  const disabled = (name: string): boolean => disabledToolsets.has(name);

  const builtins: DiggerTool[] = [];
  if (!disabled('file')) {
    builtins.push(...createFileTools(params.grepPool ? { grepPool: params.grepPool } : undefined));
  }
  if (!disabled('terminal')) {
    builtins.push(createCommandTool());
  }

  const wiredTools: DiggerTool[] = [];

  // 1. Memory (`memory`) — disabled for outsiders and Feedback assessments.
  if (!outside && !assessment && !disabled('memory') && params.memoryStore) {
    wiredTools.push(adaptSimpleTool(createMemoryTool(params.memoryStore), { category: 'other' }));
  }

  // 2. Skills (`skills_list`, `skill_view`, and `skill_manage` for owner non-assessment turns).
  if (!disabled('skills') && params.skillCatalog) {
    wiredTools.push(
      adaptSimpleTool(createSkillsListTool(params.skillCatalog), { category: 'read', parallelSafe: true }),
      adaptSimpleTool(createSkillViewTool(params.skillCatalog, { getSessionId: params.getSessionId }), {
        category: 'read',
        parallelSafe: true,
      }),
    );
    if (!outside && !assessment && params.skillManager) {
      wiredTools.push(
        adaptSimpleTool(
          createSkillManageTool(params.skillManager, {
            origin: 'foreground',
            ...(params.log ? { log: params.log } : {}),
          }),
          { category: 'other' },
        ),
      );
    }
  }

  // 3. Browser (`browser_*`) — created per turn when browser access is granted and not disabled.
  let browserSession: BrowserSession | null = null;
  let unlinkBrowserAbort: (() => void) | null = null;
  if (start.browser && !disabled('browser')) {
    const access: BrowserTurnAccess = {
      cdpUrl: start.browser.cdpUrl,
      sites: start.browser.sites,
      ...(start.browser.logins?.length ? { logins: start.browser.logins } : {}),
      allowPrivateUrls: start.browser.sites === null,
      screenshotDir: join(profileDir, 'cache', 'whombat-browser'),
    };
    const turnSecrets = collectTurnSecrets(start);
    const driver =
      typeof params.browserDriver === 'function' ? params.browserDriver(access) : params.browserDriver;
    browserSession = new BrowserSession({
      access,
      ...(driver ? { driver } : {}),
      ...(params.browserResolveHost ? { resolveHost: params.browserResolveHost } : {}),
      ...(start.attemptRef ? { attemptRef: start.attemptRef } : {}),
      turnSecrets,
      env: turnEnv,
    });
    const sessionRef = browserSession;
    const onAbort = () => {
      void sessionRef.close();
    };
    if (signal.aborted) {
      void sessionRef.close();
    } else {
      signal.addEventListener('abort', onAbort, { once: true });
      unlinkBrowserAbort = () => signal.removeEventListener('abort', onAbort);
    }
    const browserTools = createBrowserTools(browserSession).filter((tool) => {
      if (outside && tool.name === 'browser_keep_site') return false;
      if (outside && !assessment && tool.name === 'browser_vault') return false;
      return true;
    });
    for (const tool of browserTools) {
      wiredTools.push(
        adaptBrowserTool(tool, browserSession, {
          access,
          ...(start.attemptRef ? { attemptRef: start.attemptRef } : {}),
          turnSecrets,
        }),
      );
    }
  }

  // 4. Web search (`web_search`) — only when a valid Brave key is present and not an outsider/assessment turn.
  if (!outside && !assessment && !disabled('web') && !disabled('search')) {
    wiredTools.push(
      ...webSearchToolsForTurn({
        ...params.webSearchOptions,
        braveApiKey: start.braveApiKey,
      }),
    );
  }

  // 5. Vision (`vision_analyze`) — native embed on vision-capable routes, browser screenshot cache allowed.
  if (!disabled('vision')) {
    wiredTools.push(
      createVisionTool({
        nativeVision: routeSupportsNativeVision(start.route),
        sessionId: start.resumeSessionId ?? start.dispatchId,
        repeatTracker: params.visionRepeats,
        nativeTurnImages: () => params.nativeTurnImages,
        mediaCacheDirs: [join(profileDir, 'cache', 'whombat-browser')],
      }),
    );
  }

  // 6. Session-scoped task list (`todo_list`) — re-injected after compaction.
  if (!disabled('todo') && params.todoStore) {
    wiredTools.push(createTodoTool({ store: params.todoStore }));
  }

  // 7. Cross-engine session search (`session_search`) — disabled on outsider and assessment turns.
  if (!outside && !assessment && !disabled('session_search')) {
    wiredTools.push(
      createSessionSearchTool({
        profileDir,
        currentSessionId: params.getSessionId,
        outside,
        now: () => new Date(params.now()),
      }),
    );
  }

  // Late-bound registry ref so `execute_code` and `delegate_task` observe the finalized turn registry.
  const registryRef: { current: ToolRegistry | null } = { current: null };

  // 8. Programmatic tool calling (`execute_code`) — only where a commands launcher is available.
  const launcher =
    params.executeCodeLauncher !== undefined ? params.executeCodeLauncher : resolveCommandLauncher(turnEnv);
  if (!disabled('code_execution') && launcher) {
    wiredTools.push(
      createExecuteCodeTool({
        launcher,
        registry: () => registryRef.current,
      }),
    );
  }

  // 9. Subagent delegation (`delegate_task`) — isolated children under the same policy, rolling up usage.
  if (!disabled('delegation')) {
    wiredTools.push(
      createDelegateDiggerTool({
        transport: params.transport,
        writeStore: params.writeStore,
        model: params.model,
        parentTools: () => registryRef.current?.availableTools() ?? [],
        ...(params.effort ? { effort: params.effort } : {}),
        maxDepth: 1,
        depth: 0,
        now: params.now,
      }),
    );
  }

  const allExtra = mergeWithOverride(wiredTools, params.extraFromSeam);
  const registry = createTurnRegistry({
    policy: start.policy,
    sandbox: start.sandbox,
    builtins,
    mcp: params.mcpTools,
    extra: allExtra,
    env: turnEnv,
    hermesHome: profileDir,
  });
  // A turn with the owner's books open from its start counts them in view before its first call, not only from its
  // first Finance call: a local read that comes first is already one of the books' turn.
  if (start.financeTurn) registry.policy.markPrivate?.();
  registryRef.current = registry;

  return {
    registry,
    browserSession,
    disabledToolsets,
    async close() {
      unlinkBrowserAbort?.();
      unlinkBrowserAbort = null;
      if (browserSession) {
        await browserSession.close();
      }
    },
  };
}
