/**
 * Real `TurnRunner` implementation (`DiggerTurnRunner`) wired into the warm Digger engine process.
 *
 * Per `turn.start`: resolves the model transport from `turn.start.route` (Claude subscription,
 * Claude & ChatGPT AI gateway, Anthropic & OpenAI API keys, ChatGPT subscription with `auth.lock`,
 * local Chat Completions, or dev scripted fake), connects Whombat and Vault MCP clients, prepares
 * prompt & steer attachments, assembles the cached system prompt and full parity toolset (built-ins,
 * browser over CDP, Brave web search, memory, read & write skills, vision, session-scoped todo list,
 * cross-engine session search, sandboxed `execute_code`, and `delegate_task`), runs `runDiggerLoop`
 * with in-turn context compaction and Stop cancellation, and starts non-blocking post-answer review
 * and between-turn background compression after `answered`.
 */
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import type { AgentEffort, DiggerRoute, DiggerTurnEvent, DiggerTurnStart } from '@whombat/core';
import { buildSteerUserMessage, buildTurnUserMessage, capabilitiesForRoute } from './attachments/index.js';
import type { BrowserDriver, BrowserTurnAccess, HostResolver } from './browser/index.js';
import { ALIASES, ClaudeModelTransport, ClaudeSparePool, isClaudeSpareEnabled } from './claude/index.js';
import { BackgroundCompressor, isCompactionSummaryMessage } from './compress/index.js';
import {
  buildSystemPrompt,
  loadSoulMd,
  SKILLS_CHANGED_TAG,
  skillIndexRows,
  skillsChange,
  skillsChangeNote,
} from './context/index.js';
import {
  type BeforeModelCallHook,
  LoopMessageQueue,
  type LoopTurnEvent,
  runDiggerLoop,
} from './loop/index.js';
import { MemoryStore } from './memory/index.js';
import {
  type ModelContentBlock,
  type ModelEffort,
  type ModelEvent,
  type ModelMessage,
  type ModelRequest,
  type ModelTextBlock,
  type ModelToolDefinition,
  type ModelTransport,
  ModelTransportError,
} from './model/types.js';
import {
  createTurnStores,
  isOutsideProfilePath,
  OutsiderProfileError,
  type ResolvedTurnProfile,
  resolveTurnProfile,
  type TurnProfileOptions,
} from './profile.js';
import {
  createPostTurnReviewer,
  type PostTurnReviewer,
  type ReviewCoordinatorOptions,
  type ReviewUsageReport,
} from './review/index.js';
import { DEFAULT_OPENAI_BASE_URL, trimTrailingSlashes } from './routes/index.js';
import type { TurnContext, TurnResult, TurnRunner } from './runner.js';
import { SessionStore } from './session/index.js';
import { defaultWhombatSkillsDir, renderSkillsIndex, SkillCatalog, SkillManager } from './skills/index.js';
import { adaptRegistryToLoopTools, createWriteRecorderBridge } from './tool-adapter.js';
import {
  type CommandLauncher,
  connectTurnMcp,
  createTurnAsker,
  GrepWorkerPool,
  mcpToolsFromClient,
  TodoStore,
  type TurnMcpClient,
  VisionRepeatTracker,
  type WebSearchToolOptions,
} from './tools/index.js';
import type { DiggerTool, PermissionEvent } from './tools/types.js';
import {
  chooseModelTransport,
  defaultModelForRoute,
  MODEL_NOT_NAMED_ERROR_CODE,
  type TransportChooser,
} from './transport.js';
import {
  createCompactionBeforeModelCall,
  scheduleSessionBackgroundCompression,
  type TurnCompressionOptions,
} from './turn-compression.js';
import { buildTurnTools } from './turn-tools.js';
import { CONTEXT_OVERFLOW_ERROR_CODE, mapModelErrorInfo } from './usage/index.js';
import { WriteRecordStore } from './writes/index.js';

export interface ExtraToolsContext {
  readonly start: DiggerTurnStart;
  readonly profileDir: string;
  readonly env: Readonly<NodeJS.ProcessEnv>;
  readonly signal: AbortSignal;
}

export interface ExtraToolsBundle {
  readonly tools: readonly DiggerTool[];
  close?(): Promise<void> | void;
}

/** Seam for plugging or overriding turn tools in tests or custom hosts. */
export type ExtraToolsProvider = (
  ctx: ExtraToolsContext,
) => Promise<readonly DiggerTool[] | ExtraToolsBundle> | readonly DiggerTool[] | ExtraToolsBundle;

export interface DiggerTurnRunnerOptions {
  /** Person's profile folder (`HERMES_HOME`); holds `digger/sessions`, `digger/writes`, `MEMORY.md`, `USER.md`, `SOUL.md`, `skills/`. */
  profileDir: string;
  /** Optional override for Whombat's built-in skills directory. */
  whombatSkillsDir?: string;
  /** Base environment snapshot (defaults to `process.env`). */
  env?: Readonly<NodeJS.ProcessEnv>;
  /** Development-only opt-in to run `route: { kind: 'none' }` on the scripted fake model (ignored in production). */
  allowScriptedFake?: boolean;
  /** Keep one credential-free prewarmed spare `claude` per pod on Claude routes (default true; `WHOMBAT_DIGGER_CLAUDE_SPARE=0` disables). */
  claudeSpare?: boolean;
  /** Idle timeout in milliseconds for the pod's prewarmed Claude spare (default 5 minutes). */
  claudeSpareIdleMs?: number;
  /** Maximum warm background workers in the owner profile's `Grep` pool (default `min(4, CPUs)`, `1..8`). */
  grepPoolSize?: number;
  /** Idle timeout in milliseconds before unused `Grep` workers are closed (default 1 minute). */
  grepPoolIdleMs?: number;
  /** Optional injectable `SessionStore` (defaults to `new SessionStore(profileDir)`). */
  sessionStore?: SessionStore;
  /** Optional injectable `WriteRecordStore` (defaults to `new WriteRecordStore(profileDir)`). */
  writeStore?: WriteRecordStore;
  /** Seam for overriding model transport selection (tests or custom hosts). */
  resolveTransport?: TransportChooser;
  /** Optional HTTP fetch override forwarded to built-in HTTP parity routes (tests). */
  routeFetch?: typeof globalThis.fetch;
  /** Seam for supplying additional tools or overriding wired tools per turn. */
  extraTools?: ExtraToolsProvider;
  /** Optional browser driver override for browser tools (tests without live Chromium). */
  browserDriver?: BrowserDriver | ((access: BrowserTurnAccess) => BrowserDriver);
  /** Optional DNS resolver override for browser URL safety checks (offline tests). */
  browserResolveHost?: HostResolver;
  /** Optional Brave web-search overrides (endpoint/fetchImpl for tests). */
  webSearch?: Omit<WebSearchToolOptions, 'braveApiKey'>;
  /** Optional commands launcher override for `execute_code` (tests). */
  executeCodeLauncher?: CommandLauncher | null;
  /** Optional directory allowlist for attachment file reads (defaults to runner-prepared paths). */
  attachmentAllowedRoots?: readonly string[];
  /** Seam invoked before each model call (chained after built-in context compaction). */
  beforeModelCall?: BeforeModelCallHook;
  /** Context compression settings (in-turn `compactIfNeeded` and between-turn `BackgroundCompressor`). */
  compression?: TurnCompressionOptions;
  /** Post-answer memory/skill review settings (`createPostTurnReviewer`). */
  review?: Omit<ReviewCoordinatorOptions, 'profileDir' | 'signal' | 'log'>;
  /** Observer called whenever a post-answer review consumes tokens (in addition to `review.onUsage`). */
  onReviewUsage?: (report: ReviewUsageReport) => void | Promise<void>;
  /** Optional MCP connector override (for tests). */
  connectMcp?: typeof connectTurnMcp;
  /** Maximum model calls per turn (defaults to loop default). */
  maxModelCalls?: number;
  /** Prompt-cache TTL passed to the unified cache planner (default `'5m'`). */
  cacheTtl?: '5m' | '1h';
  /** Injectable epoch-ms clock (default `Date.now`). */
  now?: () => number;
  /** Diagnostic logger (stderr in the pod). */
  log?: (message: string) => void;
}

function toModelEffort(effort: AgentEffort | null | undefined): ModelEffort | undefined {
  if (!effort) return undefined;
  if (effort === 'ultra') return 'max';
  return effort;
}

/**
 * Resolves the optional fast summary model for a turn's route so compaction avoids stalling on slow reasoning models.
 * Custom OpenAI-compatible endpoints and local servers keep the turn's own model; Anthropic API keys expand short
 * Claude aliases (such as `haiku`) to their canonical model ID.
 */
function resolveTurnSummaryModel(
  requested: string | null | undefined,
  mainModel: string,
  route: DiggerRoute,
): string | undefined {
  const trimmed = requested?.trim();
  if (!trimmed) return undefined;
  if (route.kind === 'local' || route.kind === 'none') return undefined;
  if (route.kind === 'api_key' && route.provider === 'codex') {
    const customBase = route.baseUrl?.trim();
    if (customBase && trimTrailingSlashes(customBase) !== DEFAULT_OPENAI_BASE_URL) return undefined;
  }
  const isAnthropicApi =
    (route.kind === 'api_key' && route.provider === 'claude') ||
    (route.kind === 'own_plan' && (route.provider ?? 'claude') === 'claude' && route.authMode === 'api_key');
  const normalized = isAnthropicApi
    ? (ALIASES[trimmed.replace(/\[1m\]$/, '')] ?? trimmed.replace(/\[1m\]$/, ''))
    : trimmed;
  return normalized === mainModel ? undefined : normalized;
}

function systemBlocksOf(stablePrefix: string, sessionSuffix: string): readonly ModelTextBlock[] | undefined {
  const blocks: ModelTextBlock[] = [];
  if (stablePrefix.trim()) blocks.push({ type: 'text', text: stablePrefix });
  if (sessionSuffix.trim()) blocks.push({ type: 'text', text: sessionSuffix });
  return blocks.length > 0 ? blocks : undefined;
}

/**
 * The turn's user message: the late `<turn-context>` block first, then the prompt and its attachments as built. The
 * runner ends the prompt with how long the reply may be, meant as the last thing the model reads before answering, so
 * the late block goes in front of it rather than after.
 */
export function combinePromptAndLateBlock(
  builtBlocks: readonly ModelContentBlock[],
  plainPrompt: string,
  lateBlock: string,
): string | readonly ModelContentBlock[] {
  const trimmed = lateBlock.trim();
  const isSinglePlainText =
    builtBlocks.length === 1 && builtBlocks[0]?.type === 'text' && builtBlocks[0].text === plainPrompt;
  if (isSinglePlainText && !trimmed) return plainPrompt;
  if (!trimmed) return builtBlocks;
  return [{ type: 'text', text: trimmed }, ...builtBlocks];
}

/**
 * Which compaction a session's history comes after: a short digest of its compaction summary, '' before any. The
 * summary is kept verbatim in the session log, so a warm and a cold resume read the same mark.
 */
export function compactionMarkOf(messages: readonly ModelMessage[]): string {
  const summary = messages.find((m) => isCompactionSummaryMessage(m));
  if (!summary) return '';
  return createHash('sha256').update(JSON.stringify(summary.content)).digest('hex').slice(0, 16);
}

/**
 * Where this turn starts in the session after it ran, for the post-answer review's counts. Without a compaction during
 * the turn that is where the session ended before it; a compaction reshuffles the history, so the turn then starts at
 * its own prompt, or, when that was summarised too, right after the summary (all that is left is this turn's).
 */
export function turnStartIndex(
  before: readonly ModelMessage[],
  after: readonly ModelMessage[],
  prompt: ModelMessage['content'],
): number {
  if (compactionMarkOf(before) === compactionMarkOf(after) && before.length <= after.length)
    return before.length;
  const asked = JSON.stringify(prompt);
  for (let i = after.length - 1; i >= 0; i -= 1) {
    const message = after[i];
    if (message?.role === 'user' && JSON.stringify(message.content) === asked) return i;
  }
  for (let i = after.length - 1; i >= 0; i -= 1) {
    if (isCompactionSummaryMessage(after[i] as ModelMessage)) return i + 1;
  }
  return Math.min(before.length, after.length);
}

/** What a rebuilt skills context says it has told while its "accurate again" note isn't saved yet. */
const SKILLS_RESET_UNTOLD = 'reset-untold';

/** Whether a user message in `messages` carries an earlier skills-change note. */
function historyHasSkillsNote(messages: readonly ModelMessage[]): boolean {
  const open = `<${SKILLS_CHANGED_TAG}>`;
  return messages.some(
    (m) =>
      m.role === 'user' &&
      (typeof m.content === 'string'
        ? m.content.includes(open)
        : m.content.some((b) => b.type === 'text' && b.text.includes(open))),
  );
}

/**
 * The transport as the loop sees it, noting the model each completed call says answered (a plan's `default` resolves
 * to a real model only there). Every other part of a call passes through unchanged.
 */
function observeAnsweringModel(transport: ModelTransport, onModel: (model: string) => void): ModelTransport {
  return {
    name: transport.name,
    stream(request: ModelRequest): AsyncIterable<ModelEvent> {
      const inner = transport.stream(request);
      return {
        [Symbol.asyncIterator](): AsyncIterator<ModelEvent> {
          const it = inner[Symbol.asyncIterator]();
          return {
            next: async (...args) => {
              const step = await it.next(...args);
              if (!step.done && step.value.type === 'message_complete' && step.value.model) {
                onModel(step.value.model);
              }
              return step;
            },
            ...(it.return
              ? { return: (value?: unknown) => (it.return as NonNullable<typeof it.return>)(value) }
              : {}),
            ...(it.throw
              ? { throw: (err?: unknown) => (it.throw as NonNullable<typeof it.throw>)(err) }
              : {}),
          };
        },
      };
    },
  };
}

/** The skills index a warm session keeps in its system prompt, and what it was last told changed since. */
interface FrozenSessionContext {
  /** The index frozen into the prompt ('' when it had none; a skill added later is then all new). */
  readonly index: string;
  readonly rows: ReadonlyMap<string, string>;
  /** Which compaction the prompt was built after (`compactionMarkOf`). */
  readonly compaction: string;
  /** The difference the latest note told the model ('' for none). */
  told: string;
}

/**
 * A loop event as the runner gets it. Once the owner's books are in view (`booksInView`: from the turn's start, or since
 * a Finance call or an answer that showed them, a helper's included), every tool result says so, whichever part of the
 * turn made it: a tool's own answer, or the loop's refusal of a call it never ran (an unknown tool, bad arguments, a
 * repeat). The runner's activity keeps such a turn to kind and state from the first one it sees.
 */
function toWireEvent(event: LoopTurnEvent, booksInView: boolean): DiggerTurnEvent | null {
  if (event.type === 'steered') return null;
  if (booksInView && event.type === 'tool_result') {
    return { ...event, outcome: { ...event.outcome, financeTurn: true } };
  }
  return event;
}

function forbiddenPathsForRoute(route: DiggerRoute): string[] {
  switch (route.kind) {
    case 'own_plan':
      return [route.credentialHome];
    case 'gateway':
      return [route.home];
    case 'api_key':
      return [route.apiKeyFile, dirname(route.apiKeyFile)];
    case 'chatgpt':
      return [join(route.profileDir, 'auth.json'), join(route.profileDir, 'auth.lock')];
    case 'local':
      return route.apiKeyFile ? [route.apiKeyFile] : [];
    default:
      return [];
  }
}

/**
 * Full parity `TurnRunner` backing the warm Digger engine process.
 * Keeps `SessionStore`, `WriteRecordStore`, per-session frozen memory and todo snapshots,
 * `PostTurnReviewer`, and `BackgroundCompressor` warm across turns while tearing down per-turn MCP
 * connections, browser sessions, steering listeners, and idle transports cleanly.
 */
export class DiggerTurnRunner implements TurnRunner {
  readonly #profileDir: string;
  readonly #whombatSkillsDir: string;
  readonly #baseEnv: Readonly<NodeJS.ProcessEnv>;
  readonly #allowScriptedFake: boolean;
  readonly #claudeSpareEnabled: boolean;
  readonly #claudeSparePool: ClaudeSparePool;
  readonly #grepPool: GrepWorkerPool;
  readonly #sessionStore: SessionStore;
  readonly #writeStore: WriteRecordStore;
  readonly #sessionMemories = new Map<string, MemoryStore>();
  readonly #sessionTodos = new Map<string, TodoStore>();
  readonly #sessionContexts = new Map<string, FrozenSessionContext>();
  readonly #visionRepeats = new VisionRepeatTracker();
  readonly #engineAbort = new AbortController();
  readonly #reviewer: PostTurnReviewer;
  readonly #backgroundCompressor: BackgroundCompressor;
  readonly #resolveTransport?: TransportChooser;
  readonly #routeFetch?: typeof globalThis.fetch;
  readonly #extraTools?: ExtraToolsProvider;
  readonly #browserDriver?: BrowserDriver | ((access: BrowserTurnAccess) => BrowserDriver);
  readonly #browserResolveHost?: HostResolver;
  readonly #webSearchOptions?: Omit<WebSearchToolOptions, 'braveApiKey'>;
  readonly #executeCodeLauncher?: CommandLauncher | null;
  readonly #attachmentAllowedRoots?: readonly string[];
  readonly #beforeModelCall?: BeforeModelCallHook;
  readonly #compressionOptions?: TurnCompressionOptions;
  readonly #connectMcp: typeof connectTurnMcp;
  readonly #maxModelCalls?: number;
  readonly #cacheTtl?: '5m' | '1h';
  readonly #now: () => number;
  readonly #log: (message: string) => void;
  #closing: Promise<void> | null = null;
  readonly #stopFollowingEvictions: () => void;

  constructor(options: DiggerTurnRunnerOptions) {
    this.#profileDir = options.profileDir;
    this.#baseEnv = options.env ?? process.env;
    this.#whombatSkillsDir = options.whombatSkillsDir ?? defaultWhombatSkillsDir(this.#baseEnv);
    this.#allowScriptedFake = options.allowScriptedFake === true;
    this.#claudeSpareEnabled = isClaudeSpareEnabled(options.claudeSpare, this.#baseEnv);
    this.#claudeSparePool = new ClaudeSparePool({
      enabled: this.#claudeSpareEnabled,
      ...(options.claudeSpareIdleMs !== undefined ? { idleMs: options.claudeSpareIdleMs } : {}),
      ...(options.now ? { now: options.now } : {}),
    });
    this.#grepPool = new GrepWorkerPool({
      ...(options.grepPoolSize !== undefined ? { size: options.grepPoolSize } : {}),
      ...(options.grepPoolIdleMs !== undefined ? { idleMs: options.grepPoolIdleMs } : {}),
    });
    this.#sessionStore = options.sessionStore ?? new SessionStore(options.profileDir);
    this.#writeStore = options.writeStore ?? new WriteRecordStore(options.profileDir);
    // A session's memory and todo snapshots go when the session store lets go of its warm copy: kept for every session
    // ever run, they would grow without end. A later resume loads them again, as it does the session itself.
    this.#stopFollowingEvictions = this.#sessionStore.onEvicted((sessionId) => {
      this.#sessionMemories.delete(sessionId);
      this.#sessionTodos.delete(sessionId);
      // The skills index frozen with that memory goes too: a later resume builds both again, together.
      this.#sessionContexts.delete(sessionId);
    });
    if (options.resolveTransport) this.#resolveTransport = options.resolveTransport;
    if (options.routeFetch) this.#routeFetch = options.routeFetch;
    if (options.extraTools) this.#extraTools = options.extraTools;
    if (options.browserDriver) this.#browserDriver = options.browserDriver;
    if (options.browserResolveHost) this.#browserResolveHost = options.browserResolveHost;
    if (options.webSearch) this.#webSearchOptions = options.webSearch;
    if (options.executeCodeLauncher !== undefined) {
      this.#executeCodeLauncher = options.executeCodeLauncher;
    }
    if (options.attachmentAllowedRoots) this.#attachmentAllowedRoots = options.attachmentAllowedRoots;
    if (options.beforeModelCall) this.#beforeModelCall = options.beforeModelCall;
    if (options.compression) this.#compressionOptions = options.compression;
    this.#connectMcp = options.connectMcp ?? connectTurnMcp;
    if (options.maxModelCalls !== undefined) this.#maxModelCalls = options.maxModelCalls;
    if (options.cacheTtl !== undefined) this.#cacheTtl = options.cacheTtl;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? (() => {});

    const reviewOpts = options.review ?? {};
    const reviewOnUsage = async (report: ReviewUsageReport) => {
      this.#log(
        `review ${report.sessionId}: ${report.status}/${report.resultKind} (${report.modelCalls} calls, in=${report.usage.inputTokens}, out=${report.usage.outputTokens})`,
      );
      await this.#sessionStore
        .recordAuxUsage(report.sessionId, {
          task: 'background_review',
          model: report.model,
          usage: report.usage,
          ...(report.dispatchId ? { dispatchId: report.dispatchId } : {}),
          atMs: this.#now(),
        })
        .catch(() => {});
      await reviewOpts.onUsage?.(report);
      await options.onReviewUsage?.(report);
    };

    this.#reviewer = createPostTurnReviewer({
      ...reviewOpts,
      profileDir: this.#profileDir,
      signal: this.#engineAbort.signal,
      onUsage: reviewOnUsage,
      log: this.#log,
    });

    const comp = options.compression;
    this.#backgroundCompressor = new BackgroundCompressor({
      enabled: comp?.backgroundEnabled ?? true,
      ...(comp?.backgroundThresholdRatio !== undefined
        ? { thresholdRatio: comp.backgroundThresholdRatio }
        : {}),
      ...(comp?.reserveTokens !== undefined ? { reserveTokens: comp.reserveTokens } : {}),
      ...(comp?.keepRecentTokens !== undefined ? { keepRecentTokens: comp.keepRecentTokens } : {}),
      ...(comp?.summaryModel ? { summaryModel: comp.summaryModel } : {}),
      ...(comp?.summaryEffort ? { summaryEffort: comp.summaryEffort } : {}),
      ...(comp?.summaryMaxTokens !== undefined ? { summaryMaxTokens: comp.summaryMaxTokens } : {}),
      ...(comp?.timeoutMs !== undefined ? { timeoutMs: comp.timeoutMs } : {}),
      ...(comp?.backgroundMaxConcurrent !== undefined ? { maxConcurrent: comp.backgroundMaxConcurrent } : {}),
      ...(comp?.backgroundFailureCooldownMs !== undefined
        ? { failureCooldownMs: comp.backgroundFailureCooldownMs }
        : {}),
      now: this.#now,
      ...(comp?.onBackgroundResult ? { onResult: comp.onBackgroundResult } : {}),
    });
  }

  get sessionStore(): SessionStore {
    return this.#sessionStore;
  }

  get writeStore(): WriteRecordStore {
    return this.#writeStore;
  }

  get reviewer(): PostTurnReviewer {
    return this.#reviewer;
  }

  get backgroundCompressor(): BackgroundCompressor {
    return this.#backgroundCompressor;
  }

  get claudeSparePool(): ClaudeSparePool {
    return this.#claudeSparePool;
  }

  get grepPool(): GrepWorkerPool {
    return this.#grepPool;
  }

  /** Stops all running reviews, background compression passes, waiting Claude spares, and grep workers on shutdown. */
  close(): Promise<void> {
    this.#closing ??= (async () => {
      if (!this.#engineAbort.signal.aborted) {
        this.#engineAbort.abort('engine_stopped');
      }
      this.#stopFollowingEvictions();
      await Promise.allSettled([
        this.#reviewer.stop(),
        this.#backgroundCompressor.close(),
        this.#claudeSparePool.close(),
        this.#grepPool.close(),
      ]);
    })();
    return this.#closing;
  }

  /** Drops a session's warm & on-disk history, cached memory/todo state, and cancels background work. */
  async forgetSession(sessionId: string): Promise<boolean> {
    this.#grepPool.discardIdle();
    await Promise.allSettled([
      this.#reviewer.forgetSession(sessionId),
      this.#backgroundCompressor.forgetSession(sessionId),
      this.#claudeSparePool.discard('session_forgotten'),
    ]);
    const hadMemory = this.#sessionMemories.delete(sessionId);
    const hadTodos = this.#sessionTodos.delete(sessionId);
    this.#sessionContexts.delete(sessionId);
    const hadWarm = this.#sessionStore.hasWarm(sessionId);
    const ids = hadWarm ? [] : await this.#sessionStore.listIds().catch(() => [] as string[]);
    const hadDisk = ids.includes(sessionId);
    await this.#sessionStore.forget(sessionId);
    return hadMemory || hadTodos || hadWarm || hadDisk;
  }

  async #memoryStoreFor(
    resumeSessionId: string | null | undefined,
    profileDir: string,
    useWarmCache: boolean,
  ): Promise<{
    store: MemoryStore;
    bindToSession: (sessionId: string) => void;
  }> {
    if (useWarmCache && resumeSessionId) {
      const existing = this.#sessionMemories.get(resumeSessionId);
      if (existing) {
        existing.resetConsolidationFailures();
        return { store: existing, bindToSession: () => {} };
      }
    }
    const store = new MemoryStore({ profileDir });
    await store.loadFromDisk();
    return {
      store,
      bindToSession: (sessionId) => {
        if (useWarmCache && !this.#sessionMemories.has(sessionId)) {
          this.#sessionMemories.set(sessionId, store);
        }
      },
    };
  }

  async #todoStoreFor(
    resumeSessionId: string | null | undefined,
    sessionStore: SessionStore,
    useWarmCache: boolean,
  ): Promise<{
    store: TodoStore;
    bindToSession: (sessionId: string) => void;
  }> {
    if (resumeSessionId) {
      if (useWarmCache) {
        const existing = this.#sessionTodos.get(resumeSessionId);
        if (existing) {
          return { store: existing, bindToSession: () => {} };
        }
      }
      const store = new TodoStore();
      const resumed = await sessionStore.resume(resumeSessionId).catch(() => null);
      if (resumed) {
        const historyForTodos =
          resumed.entries.length > 0 ? resumed.entries.map((e) => e.message) : resumed.messages;
        store.hydrateFromMessages(historyForTodos);
        if (useWarmCache) {
          this.#sessionTodos.set(resumed.id, store);
        }
      }
      return {
        store,
        bindToSession: (sessionId) => {
          if (useWarmCache && !this.#sessionTodos.has(sessionId)) {
            this.#sessionTodos.set(sessionId, store);
          }
        },
      };
    }
    const store = new TodoStore();
    return {
      store,
      bindToSession: (sessionId) => {
        if (useWarmCache && !this.#sessionTodos.has(sessionId)) {
          this.#sessionTodos.set(sessionId, store);
        }
      },
    };
  }

  async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
    if (ctx.signal.aborted || this.#engineAbort.signal.aborted) {
      if (ctx.signal.aborted) await this.#claudeSparePool.discard('cancelled');
      return { stopReason: 'cancelled' };
    }

    // 0. Resolve per-turn profile and enforce outsider isolation (fail closed if an outsider turn targets the owner).
    const defaultProfileAbs = resolve(this.#profileDir);
    const ownerProfileDir = isOutsideProfilePath(defaultProfileAbs) ? undefined : defaultProfileAbs;
    const baseTurnEnv: NodeJS.ProcessEnv = {
      ...this.#baseEnv,
      ...(start.env ?? {}),
    };
    const profileOptions: TurnProfileOptions = {
      defaultProfileDir: defaultProfileAbs,
      ...(ownerProfileDir ? { ownerProfileDir } : {}),
      env: baseTurnEnv,
    };
    let resolvedProfile: ResolvedTurnProfile;
    try {
      resolvedProfile = resolveTurnProfile(start, profileOptions);
    } catch (err) {
      const message =
        err instanceof OutsiderProfileError
          ? err.message
          : `Could not resolve this turn’s profile: ${err instanceof Error ? err.message : String(err)}`;
      ctx.emit({ type: 'error', message, retryable: false, code: 'outsider_profile_refused' });
      return { stopReason: 'error', error: message };
    }

    const turnProfileDir = resolvedProfile.profileDir;
    const sameProfile = turnProfileDir === defaultProfileAbs;
    const outside = resolvedProfile.outside;
    // Never share a spare between people or profiles; only owner turns on the pod's profile use the pod pool.
    const useOwnerSpare = sameProfile && !outside && this.#claudeSpareEnabled;
    const isolatedStores = sameProfile ? null : createTurnStores(start, profileOptions);
    const turnSessionStore = isolatedStores?.sessions ?? this.#sessionStore;
    const turnWriteStore = isolatedStores?.writes ?? this.#writeStore;

    const turnEnv: NodeJS.ProcessEnv = {
      ...baseTurnEnv,
      HERMES_HOME: turnProfileDir,
    };
    // No model named: the account's own default on Claude Code, as Hermes sends it, or the local route's own model.
    const model = start.model?.trim() || defaultModelForRoute(start.route);
    if (!model) {
      // A provider without a default of its own would refuse any name Digger made up, and a retry can't fix that:
      // end the turn before any call rather than send a guess.
      if (useOwnerSpare) await this.#claudeSparePool.discard('route_error');
      const message =
        'No model was chosen for this turn, and this AI route needs one. Choose a model in Settings → AI and try again.';
      ctx.emit({ type: 'error', message, retryable: false, code: MODEL_NOT_NAMED_ERROR_CODE });
      return { stopReason: 'error', error: message };
    }

    // 1. Choose the model transport for this turn's route (all parity routes, custom seam, or dev scripted fake).
    let transport: ModelTransport;
    try {
      transport = await chooseModelTransport(
        {
          route: start.route,
          start,
          profileDir: turnProfileDir,
          env: turnEnv,
          allowScriptedFake: this.#allowScriptedFake,
          claudeSpare: useOwnerSpare,
          ...(useOwnerSpare ? { claudeSparePool: this.#claudeSparePool } : {}),
          ...(this.#routeFetch ? { fetch: this.#routeFetch } : {}),
          now: this.#now,
        },
        this.#resolveTransport,
      );
    } catch (err) {
      if (useOwnerSpare) await this.#claudeSparePool.discard('route_error');
      const info =
        err instanceof ModelTransportError
          ? err.toErrorInfo()
          : {
              message: err instanceof Error ? err.message : String(err),
              code: 'native_error' as const,
              retryable: false,
            };
      const mapped = mapModelErrorInfo(info, { model, now: new Date(this.#now()) });
      ctx.emit(mapped);
      return { stopReason: 'error', error: mapped.message };
    }

    // Leaving a Claude route immediately drops any waiting Claude spare so it never sits idle across routes.
    if (useOwnerSpare && !(transport instanceof ClaudeModelTransport)) {
      await this.#claudeSparePool.discard('route_changed');
    }

    // Ref-count transport closing so post-answer review & between-turn compression can finish safely
    // after `run()` returns without keeping the transport open when no background work runs.
    let transportRefs = 1;
    let transportClosed = false;
    const closeTransport = async () => {
      if (transportClosed) return;
      transportClosed = true;
      await transport.close?.();
    };
    const retainTransport = (): (() => void) => {
      transportRefs += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        transportRefs -= 1;
        if (transportRefs <= 0) {
          void closeTransport().catch(() => {});
        }
      };
    };

    const closers: (() => Promise<void> | void)[] = [];
    const onTurnAbort = () => {
      if (useOwnerSpare) void this.#claudeSparePool.discard('cancelled');
    };
    ctx.signal.addEventListener('abort', onTurnAbort, { once: true });
    closers.push(async () => {
      ctx.signal.removeEventListener('abort', onTurnAbort);
      if (useOwnerSpare && ctx.signal.aborted) {
        await this.#claudeSparePool.discard('cancelled');
      }
    });
    const closeAll = async () => {
      for (let i = closers.length - 1; i >= 0; i -= 1) {
        try {
          await closers[i]?.();
        } catch {
          // Best-effort cleanup on turn teardown.
        }
      }
      transportRefs -= 1;
      if (transportRefs <= 0) {
        try {
          await closeTransport();
        } catch {
          // Best-effort transport close.
        }
      }
    };

    // Track sessions whose background review & compression locks this turn holds (owner profile only).
    const acquiredSessions = new Set<string>();
    const bgTurnReleased = new Set<string>();
    const acquireSessionTurn = async (sessionId: string) => {
      if (!sameProfile || outside || !sessionId || acquiredSessions.has(sessionId)) return;
      acquiredSessions.add(sessionId);
      await Promise.all([
        this.#reviewer.beginTurn(sessionId, start.dispatchId),
        this.#backgroundCompressor.beginTurn(sessionId),
      ]);
    };
    closers.push(() => {
      for (const sid of acquiredSessions) {
        this.#reviewer.endTurn(sid, start.dispatchId);
        if (!bgTurnReleased.has(sid)) {
          bgTurnReleased.add(sid);
          this.#backgroundCompressor.endTurn(sid);
        }
      }
    });

    try {
      // 2. Cancel any running review or between-turn compression on the resumed session before starting.
      if (start.resumeSessionId) {
        await acquireSessionTurn(start.resumeSessionId);
      }
      if (ctx.signal.aborted) return { stopReason: 'cancelled' };

      // 3. Connect per-turn MCP client(s): Whombat's `/mcp` and (for non-outsider turns) Vault MCP servers.
      const assessment = Boolean(start.assessment);
      const disabledToolsets = new Set(
        (start.disabledToolsets ?? []).map((t) => t.trim().toLowerCase()).filter(Boolean),
      );
      let whombatMcp: TurnMcpClient | null = null;
      const mcpTools: DiggerTool[] = [];
      const isScriptedDevRoute = start.route.kind === 'none' && this.#allowScriptedFake;

      try {
        whombatMcp = await this.#connectMcp(
          {
            url: start.mcp.url,
            token: start.mcp.token,
            dispatchId: start.dispatchId,
            attempt: start.attempt,
          },
          { signal: ctx.signal },
        );
        closers.push(() => whombatMcp?.close());
        mcpTools.push(...mcpToolsFromClient(whombatMcp));
      } catch (err) {
        if (ctx.signal.aborted) {
          return { stopReason: 'cancelled' };
        }
        const detail = err instanceof Error ? err.message : String(err);
        if (isScriptedDevRoute) {
          this.#log(`turn ${start.dispatchId}: continuing without MCP in scripted dev mode (${detail})`);
        } else {
          const message = `Could not connect to Whombat’s tools for this turn: ${detail}`;
          ctx.emit({ type: 'error', message, retryable: true, code: 'mcp_connect_failed' });
          return { stopReason: 'error', error: message };
        }
      }

      if (!outside) {
        for (const vaultServer of start.vaultMcpServers ?? []) {
          if (ctx.signal.aborted) return { stopReason: 'cancelled' };
          try {
            const headers = Object.fromEntries(vaultServer.headers.map((h) => [h.name, h.value]));
            const vaultClient = await this.#connectMcp(
              {
                url: vaultServer.url,
                ...(Object.keys(headers).length > 0 ? { headers } : { token: start.mcp.token }),
                dispatchId: start.dispatchId,
                attempt: start.attempt,
              },
              {
                serverName: vaultServer.name,
                signal: ctx.signal,
              },
            );
            closers.push(() => vaultClient.close());
            const allowedSet = new Set(vaultServer.tools);
            const wrapped = mcpToolsFromClient(vaultClient, {
              namePrefix: `mcp__${vaultServer.name}__`,
              trustReadOnlyHints: false,
            }).filter((tool) => {
              const bare = tool.name.slice(`mcp__${vaultServer.name}__`.length);
              return allowedSet.size === 0 || allowedSet.has(bare);
            });
            mcpTools.push(...wrapped);
          } catch (err) {
            this.#log(
              `turn ${start.dispatchId}: Vault MCP server ${vaultServer.name} unavailable (${err instanceof Error ? err.message : String(err)})`,
            );
          }
        }
      }

      if (ctx.signal.aborted) {
        return { stopReason: 'cancelled' };
      }

      // 4. Load profile context, prepare turn attachments, and inspect prior message count for reviews.
      const attachmentCapabilities = capabilitiesForRoute(start.route);
      const attachmentOpts = {
        capabilities: attachmentCapabilities,
        ...(this.#attachmentAllowedRoots ? { allowedRoots: this.#attachmentAllowedRoots } : {}),
      };
      const skillsDisabled = !resolvedProfile.skillsEnabled || disabledToolsets.has('skills');
      const skillCatalog = skillsDisabled
        ? null
        : new SkillCatalog({
            whombatSkillsDir: this.#whombatSkillsDir,
            profileSkillsDir: join(turnProfileDir, 'skills'),
            disabledSkills: start.disabledSkills,
          });
      const skillManager =
        !resolvedProfile.skillsEnabled || outside || assessment || skillsDisabled
          ? null
          : new SkillManager({
              profileSkillsDir: join(turnProfileDir, 'skills'),
              whombatSkillsDir: this.#whombatSkillsDir,
              disabledSkills: start.disabledSkills,
              origin: 'foreground',
            });

      const memoryDisabled = !resolvedProfile.memoryEnabled || assessment || disabledToolsets.has('memory');
      const todoDisabled = disabledToolsets.has('todo');

      // The runner writes the voice and name into every turn; `SOUL.md` on disk is rewritten only by Hermes's turns, so it
      // is read only when the runner sent none.
      const runnerSoul = start.persona.soul.trim();
      const [diskSoul, memoryHandle, todoHandle, skillEntries, builtUserMessage, resumedBeforeTurn] =
        await Promise.all([
          outside || runnerSoul ? Promise.resolve(null) : loadSoulMd(turnProfileDir).catch(() => null),
          memoryDisabled
            ? Promise.resolve(null)
            : this.#memoryStoreFor(start.resumeSessionId, turnProfileDir, sameProfile),
          todoDisabled
            ? Promise.resolve(null)
            : this.#todoStoreFor(start.resumeSessionId, turnSessionStore, sameProfile && !outside),
          skillCatalog ? skillCatalog.list().catch(() => []) : Promise.resolve([]),
          buildTurnUserMessage(start, attachmentOpts),
          start.resumeSessionId
            ? turnSessionStore.resume(start.resumeSessionId).catch(() => null)
            : Promise.resolve(null),
        ]);

      if (ctx.signal.aborted) {
        return { stopReason: 'cancelled' };
      }

      const nativeTurnImages = new Set<string>(builtUserMessage.nativeImagePaths);
      const memoryStore = memoryHandle?.store ?? null;
      const todoStore = todoHandle?.store ?? null;

      // Optional caller-provided extra tools seam (additions or test overrides).
      const extraFromSeam: DiggerTool[] = [];
      if (this.#extraTools) {
        const provided = await this.#extraTools({
          start,
          profileDir: turnProfileDir,
          env: turnEnv,
          signal: ctx.signal,
        });
        if (Array.isArray(provided)) {
          extraFromSeam.push(...provided);
        } else {
          const bundle = provided as ExtraToolsBundle;
          extraFromSeam.push(...bundle.tools);
          if (bundle.close) closers.push(() => bundle.close?.());
        }
      }

      // 5. Assemble the full parity toolset filtered by turn posture, policy, and sandbox.
      let activeSessionId: string | null = start.resumeSessionId ?? null;
      const effort = toModelEffort(start.effort);
      const builtTools = buildTurnTools({
        start,
        profileDir: turnProfileDir,
        turnEnv,
        signal: ctx.signal,
        transport,
        writeStore: turnWriteStore,
        model,
        ...(effort ? { effort } : {}),
        memoryStore,
        skillCatalog,
        skillManager,
        todoStore,
        visionRepeats: this.#visionRepeats,
        nativeTurnImages,
        getSessionId: () => activeSessionId,
        mcpTools,
        extraFromSeam,
        ...(this.#browserDriver ? { browserDriver: this.#browserDriver } : {}),
        ...(this.#browserResolveHost ? { browserResolveHost: this.#browserResolveHost } : {}),
        ...(this.#webSearchOptions ? { webSearchOptions: this.#webSearchOptions } : {}),
        ...(this.#executeCodeLauncher !== undefined
          ? { executeCodeLauncher: this.#executeCodeLauncher }
          : {}),
        // Never share warm grep workers across profiles or with outsider turns.
        ...(sameProfile && !outside ? { grepPool: this.#grepPool } : {}),
        now: this.#now,
      });
      closers.push(() => builtTools.close());
      const { registry } = builtTools;

      // 6. Assemble the cached system prompt (`stablePrefix` + `sessionSuffix`) and per-turn `lateBlock`.
      const availableToolNames = registry.availableTools().map((t) => t.name);
      const currentSkillsIndex =
        skillCatalog && !skillsDisabled
          ? renderSkillsIndex(skillEntries, {
              availableTools: availableToolNames,
              skillManageAvailable: availableToolNames.includes('skill_manage'),
            })
          : null;

      // A warm session keeps the skills index and memory snapshot it started with, so a skill or memory change never
      // re-sends the conversation uncached; what changed in skills reaches the model as a note in this turn's late block.
      // Both are built again when the session starts cold and after a compaction, which rebuilds the cache anyway.
      // Kept under the same condition as the warm memory store, so a compaction refreshes both together.
      const useSessionContext = sameProfile;
      const resumedMessages = resumedBeforeTurn?.messages ?? [];
      const compaction = compactionMarkOf(resumedMessages);
      const kept =
        useSessionContext && resumedBeforeTurn ? this.#sessionContexts.get(resumedBeforeTurn.id) : undefined;
      let skillsIndex: string | null;
      let skillsNote: string | null = null;
      let frozenToBind: FrozenSessionContext | null = null;
      // Counted as told only once the turn saved its prompt, so a turn that fails before that tells it again.
      let toldOnceSaved: { context: FrozenSessionContext; key: string } | null = null;
      if (kept && kept.compaction === compaction) {
        skillsIndex = kept.index || null;
        const currentRows = skillIndexRows(currentSkillsIndex);
        const change = skillsChange(kept.rows, currentRows);
        if (change.key !== kept.told) {
          skillsNote = skillsChangeNote(change, currentRows);
          toldOnceSaved = { context: kept, key: change.key };
        }
      } else {
        skillsIndex = currentSkillsIndex;
        frozenToBind = {
          index: currentSkillsIndex ?? '',
          rows: skillIndexRows(currentSkillsIndex),
          compaction,
          told: '',
        };
        // Notes kept in the history described the old index; the rebuilt one is the whole truth again. Until this
        // turn saves its prompt, the kept context says that is still to tell, so a turn that fails first tells it again.
        if (resumedBeforeTurn && historyHasSkillsNote(resumedMessages)) {
          skillsNote = skillsChangeNote(
            skillsChange(frozenToBind.rows, frozenToBind.rows),
            frozenToBind.rows,
          );
          frozenToBind.told = SKILLS_RESET_UNTOLD;
          toldOnceSaved = { context: frozenToBind, key: '' };
        }
        if (
          kept &&
          memoryStore &&
          resumedBeforeTurn &&
          this.#sessionMemories.get(resumedBeforeTurn.id) === memoryStore
        ) {
          await memoryStore.loadFromDisk().catch(() => {});
        }
      }
      if (useSessionContext && frozenToBind && resumedBeforeTurn) {
        this.#sessionContexts.set(resumedBeforeTurn.id, frozenToBind);
        frozenToBind = null;
      }

      const memorySnapshot = memoryStore
        ? {
            memory: memoryStore.formatForSystemPrompt('memory'),
            user: memoryStore.formatForSystemPrompt('user'),
          }
        : null;

      const builtPrompt = buildSystemPrompt({
        soul: runnerSoul || diskSoul?.content || null,
        persona: start.persona.whombat,
        notes: start.persona.notes ?? null,
        // The runner's prompt says which language to reply in when it can; saying it twice adds nothing.
        replyLanguage: start.languageInPrompt ? null : (start.replyLanguage ?? null),
        tools: availableToolNames,
        skillsIndex,
        memorySnapshot,
        memoryEnabled: Boolean(memoryStore),
        userProfileEnabled: Boolean(memoryStore),
        model,
        steeringEnabled: true,
        turnContext: {
          cwd: start.cwd,
          ...(skillsNote ? { extra: [skillsNote] } : {}),
        },
      });

      const systemBlocks = systemBlocksOf(builtPrompt.stablePrefix, builtPrompt.sessionSuffix);
      const turnPrompt = combinePromptAndLateBlock(
        builtUserMessage.blocks,
        start.prompt,
        builtPrompt.lateBlock,
      );

      // 7. Bridge keyed asks (`turn.ask` / `turn.ask_answer`) and durable write recording (`WriteRecordStore`).
      const wireAskedCalls = new Set<string>();
      let activeAskCallId: string | undefined;
      const turnAsker = createTurnAsker(async (ask) => {
        const callId = activeAskCallId;
        if (callId) wireAskedCalls.add(callId);
        const reply = await ctx.ask({
          keyId: ask.keyId,
          tool: ask.tool,
          detail: ask.detail,
          ...(callId ? { toolCallId: callId } : {}),
        });
        return {
          allow: reply.allow,
          reason: reply.reason,
          ...(reply.message !== undefined ? { message: reply.message } : {}),
        };
      });

      const recordWrite = createWriteRecorderBridge(turnWriteStore);
      const commandsHome = turnEnv.WHOMBAT_COMMANDS_HOME?.trim() || undefined;
      const allowedRoots = [start.cwd, ...(commandsHome ? [commandsHome] : [])];
      const readOnlyRoots = outside ? [] : [join(turnProfileDir, 'skills'), this.#whombatSkillsDir];
      const forbiddenPaths = [
        ...forbiddenPathsForRoute(start.route),
        ...(outside && ownerProfileDir ? [ownerProfileDir] : []),
      ];

      const onPermissionEvent = (event: PermissionEvent): void => {
        // `DiggerProvider` already emits a `permission` event when answering `turn.ask` over the wire;
        // emit directly for policy blocks and turn-remembered ask decisions.
        if (event.id && wireAskedCalls.delete(event.id)) return;
        ctx.emit(event);
      };

      const loopTools = adaptRegistryToLoopTools(registry, {
        baseContext: {
          dispatchId: start.dispatchId,
          attempt: start.attempt,
          cwd: start.cwd,
          sandbox: start.sandbox,
          network: start.network,
          policy: registry.policy,
          recordWrite,
          turnSession: start.attemptRef,
          allowedRoots,
          readOnlyRoots,
          forbiddenPaths,
          hermesHome: turnProfileDir,
          ...(commandsHome ? { commandsHome } : {}),
          env: turnEnv,
          onEvent: onPermissionEvent,
          now: () => new Date(this.#now()),
        },
        askForCall: async (callId, ask, sig) => {
          activeAskCallId = callId;
          try {
            return await turnAsker.ask(ask, sig);
          } finally {
            if (activeAskCallId === callId) activeAskCallId = undefined;
          }
        },
      });

      const advertisedModelTools: readonly ModelToolDefinition[] = loopTools.map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema,
      }));

      // 8. Wire steering queue (`turn.steer` with optional attachments → `LoopMessageQueue` → `turn.steered`).
      const queue = new LoopMessageQueue();
      let pendingAttachmentSteers = 0;
      let steerChain: Promise<void> = Promise.resolve();
      const unsubSteer = ctx.onSteer((steer) => {
        const hasAttachments = Boolean(steer.attachments && steer.attachments.length > 0);
        if (!hasAttachments && pendingAttachmentSteers === 0) {
          queue.steer({ id: steer.id, content: steer.prompt });
          return;
        }
        pendingAttachmentSteers += 1;
        steerChain = steerChain
          .then(async () => {
            if (ctx.signal.aborted) return;
            if (!hasAttachments) {
              queue.steer({ id: steer.id, content: steer.prompt });
              return;
            }
            const built = await buildSteerUserMessage(steer, attachmentOpts);
            for (const p of built.nativeImagePaths) nativeTurnImages.add(p);
            if (!ctx.signal.aborted) {
              queue.steer({ id: steer.id, content: built.content });
            }
          })
          .catch(() => {
            if (!ctx.signal.aborted) {
              queue.steer({ id: steer.id, content: steer.prompt });
            }
          })
          .finally(() => {
            pendingAttachmentSteers = Math.max(0, pendingAttachmentSteers - 1);
          });
      });
      closers.push(() => {
        unsubSteer();
        queue.close();
      });

      // 9. Wire automatic in-turn context compression (`compactIfNeeded`) + optional caller `beforeModelCall`.
      const turnContextWindow = this.#compressionOptions?.contextWindow ?? start.contextWindow ?? undefined;
      const turnSummaryModel =
        this.#compressionOptions?.summaryModel ??
        resolveTurnSummaryModel(start.summaryModel, model, start.route);
      const turnCompressionOptions: TurnCompressionOptions | undefined =
        this.#compressionOptions || turnContextWindow !== undefined || turnSummaryModel
          ? {
              ...this.#compressionOptions,
              ...(turnContextWindow !== undefined ? { contextWindow: turnContextWindow } : {}),
              ...(turnSummaryModel ? { summaryModel: turnSummaryModel } : {}),
            }
          : undefined;
      const beforeModelCall = createCompactionBeforeModelCall({
        transport,
        dispatchId: start.dispatchId,
        todoStore,
        ...(turnCompressionOptions ? { options: turnCompressionOptions } : {}),
        ...(this.#cacheTtl ? { cacheTtl: this.#cacheTtl } : {}),
        ...(this.#beforeModelCall ? { callerHook: this.#beforeModelCall } : {}),
        now: this.#now,
        log: this.#log,
      });

      // The model that really answered (a plan's `default` resolves only in the reply), reported on `final`.
      let answeredModel: string | null = null;
      const loopTransport = observeAnsweringModel(transport, (m) => {
        answeredModel = m;
      });

      const loopResult = await runDiggerLoop({
        transport: loopTransport,
        sessionStore: turnSessionStore,
        writeStore: turnWriteStore,
        dispatchId: start.dispatchId,
        attempt: start.attempt,
        ...(start.resumeSessionId ? { resumeSessionId: start.resumeSessionId } : {}),
        ...(start.freshIfSessionGone !== undefined ? { freshIfSessionGone: start.freshIfSessionGone } : {}),
        model,
        ...(systemBlocks ? { system: systemBlocks } : {}),
        prompt: turnPrompt,
        tools: loopTools,
        ...(effort ? { effort } : {}),
        ...(this.#cacheTtl ? { cache: { ttl: this.#cacheTtl } } : {}),
        ...(this.#maxModelCalls !== undefined ? { maxModelCalls: this.#maxModelCalls } : {}),
        queue,
        // A person's question added while the turn works is answered at once, not only with its result (SX-19).
        answerSteersAtOnce: true,
        beforeModelCall,
        beforeToolCall: async (call, tool) => {
          if (tool) return { allow: true };
          const decision = await registry.policy.evaluate(call.name, call.input, {
            cwd: start.cwd,
            ...(commandsHome ? { commandsHome } : {}),
          });
          if (decision.action === 'block') {
            return {
              allow: false,
              reason: decision.message,
              errorKind: 'denied',
              ...(decision.target ? { target: decision.target } : {}),
            };
          }
          return { allow: true };
        },
        signal: ctx.signal,
        now: this.#now,
        // The loop's own words to the person (a chat grown too long, a turn out of steps) follow the reply language.
        replyLanguage: start.replyLanguage ?? null,
        emit: async (ev) => {
          if (ev.type === 'session') {
            activeSessionId = ev.sessionId;
            memoryHandle?.bindToSession(ev.sessionId);
            todoHandle?.bindToSession(ev.sessionId);
            if (useSessionContext && frozenToBind && !this.#sessionContexts.has(ev.sessionId)) {
              this.#sessionContexts.set(ev.sessionId, frozenToBind);
            }
            await acquireSessionTurn(ev.sessionId);
          }
          if (ev.type === 'steered') {
            ctx.steered(ev.id);
            return;
          }
          const wire = toWireEvent(ev, start.financeTurn === true || registry.policy.privateInView === true);
          if (wire?.type === 'final' && answeredModel) ctx.emit({ ...wire, model: answeredModel });
          else if (wire) ctx.emit(wire);
        },
      });
      // The skills note travels in this turn's prompt: it counts as told only when the loop saved that prompt.
      if (toldOnceSaved && loopResult.promptSaved) toldOnceSaved.context.told = toldOnceSaved.key;

      // 10. Post-answer review & between-turn background compression (owner profile only; never delays the answer).
      if (
        sameProfile &&
        !outside &&
        loopResult.status === 'done' &&
        !ctx.signal.aborted &&
        !this.#engineAbort.signal.aborted &&
        activeSessionId
      ) {
        const finishedSession = await turnSessionStore.resume(activeSessionId).catch(() => null);
        const sessionMessages = finishedSession?.messages ?? [];

        const scheduledReview = this.#reviewer({
          turnResult: loopResult,
          sessionId: activeSessionId,
          dispatchId: start.dispatchId,
          transport,
          model,
          messages: sessionMessages,
          turnMessageStartIndex: turnStartIndex(resumedMessages, sessionMessages, turnPrompt),
          ...(systemBlocks ? { systemPrompt: systemBlocks } : {}),
          advertisedTools: advertisedModelTools,
          memoryStore,
          skillCatalog,
          skillManager,
          policy: registry.policy,
          outside,
          skipBackgroundReview: !resolvedProfile.reviewEnabled || assessment || Boolean(start.replyOnly),
          cwd: start.cwd,
          ...(commandsHome ? { commandsHome } : {}),
          ...(effort ? { effort } : {}),
          ...(turnContextWindow !== undefined ? { contextWindow: turnContextWindow } : {}),
          ...(this.#cacheTtl ? { cacheTtl: this.#cacheTtl } : {}),
        });
        if (scheduledReview.scheduled) {
          const releaseReviewTransport = retainTransport();
          void scheduledReview.done.finally(releaseReviewTransport);
        }

        // Release the session's active turn lock on `BackgroundCompressor`, then schedule idle compaction.
        if (!bgTurnReleased.has(activeSessionId)) {
          bgTurnReleased.add(activeSessionId);
          this.#backgroundCompressor.endTurn(activeSessionId);
        }
        if ((this.#compressionOptions?.backgroundEnabled ?? true) && !this.#engineAbort.signal.aborted) {
          void scheduleSessionBackgroundCompression({
            compressor: this.#backgroundCompressor,
            sessionStore: turnSessionStore,
            sessionId: activeSessionId,
            dispatchId: start.dispatchId,
            transport,
            model,
            ...(systemBlocks ? { system: systemBlocks } : {}),
            tools: advertisedModelTools,
            ...(this.#cacheTtl ? { cacheTtl: this.#cacheTtl } : {}),
            ...(turnContextWindow !== undefined ? { contextWindow: turnContextWindow } : {}),
            ...(turnSummaryModel ? { summaryModel: turnSummaryModel } : {}),
            ...(this.#compressionOptions?.summaryMaxTokens !== undefined
              ? { summaryMaxTokens: this.#compressionOptions.summaryMaxTokens }
              : {}),
            todoStore,
            now: this.#now,
            log: this.#log,
            retainTransport,
          });
        }
      }

      switch (loopResult.status) {
        case 'done':
          return { stopReason: 'end_turn' };
        case 'cancelled':
          return { stopReason: 'cancelled' };
        case 'uncertain_write':
          return {
            stopReason: 'refusal',
            ...(loopResult.error?.message ? { error: loopResult.error.message } : {}),
          };
        case 'error':
          // A conversation still too long after shortening ends for good: another try would only overflow again.
          if (loopResult.error?.code !== CONTEXT_OVERFLOW_ERROR_CODE) {
            return {
              stopReason: 'error',
              ...(loopResult.error?.message ? { error: loopResult.error.message } : {}),
            };
          }
          return {
            stopReason: 'refusal',
            ...(loopResult.error?.message ? { error: loopResult.error.message } : {}),
          };
        default:
          return {
            stopReason: 'error',
            ...(loopResult.error?.message ? { error: loopResult.error.message } : {}),
          };
      }
    } finally {
      await closeAll();
    }
  }
}
