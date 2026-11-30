/**
 * Real `TurnRunner` implementation (`DiggerTurnRunner`) wired into the warm Digger engine process.
 *
 * Per `turn.start`: resolves the model transport (with a chooser seam for future routes), opens the
 * turn's Whombat and Vault MCP clients, assembles the cached system prompt from `SOUL.md`, persona,
 * reply language, frozen memory snapshot and skills index, builds the policy-checked tool registry
 * (built-ins + memory + skills + MCP + extra-tools seam), bridges keyed asks to `turn.ask` and write
 * hooks to `WriteRecordStore`, and runs `runDiggerLoop` with steering, Stop, compression seam, and
 * unified usage & failure mapping.
 */
import { join } from 'node:path';
import type { AgentEffort, DiggerTurnEvent, DiggerTurnStart } from '@whombat/core';
import { buildSystemPrompt, loadSoulMd } from './context/index.js';
import {
  type BeforeModelCallHook,
  LoopMessageQueue,
  type LoopTurnEvent,
  runDiggerLoop,
} from './loop/index.js';
import { createMemoryTool, MemoryStore } from './memory/index.js';
import {
  type ModelContentBlock,
  type ModelEffort,
  type ModelTextBlock,
  type ModelTransport,
  ModelTransportError,
} from './model/types.js';
import type { TurnContext, TurnResult, TurnRunner } from './runner.js';
import { SessionStore } from './session/index.js';
import {
  createSkillsListTool,
  createSkillViewTool,
  defaultWhombatSkillsDir,
  renderSkillsIndex,
  SkillCatalog,
} from './skills/index.js';
import { adaptRegistryToLoopTools, adaptSimpleTool, createWriteRecorderBridge } from './tool-adapter.js';
import {
  connectTurnMcp,
  createTurnAsker,
  createTurnRegistry,
  mcpToolsFromClient,
  type TurnMcpClient,
} from './tools/index.js';
import type { DiggerTool, PermissionEvent } from './tools/types.js';
import { chooseModelTransport, DEFAULT_DIGGER_MODEL, type TransportChooser } from './transport.js';
import { mapModelErrorInfo } from './usage/index.js';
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

/** Seam for plugging additional turn tools (browser, web search, todo, session_search, delegate_task). */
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
  /** Optional injectable `SessionStore` (defaults to `new SessionStore(profileDir)`). */
  sessionStore?: SessionStore;
  /** Optional injectable `WriteRecordStore` (defaults to `new WriteRecordStore(profileDir)`). */
  writeStore?: WriteRecordStore;
  /** Seam for choosing model transports beyond the Claude pilot (for example API keys, ChatGPT, local models). */
  resolveTransport?: TransportChooser;
  /** Seam for supplying additional tools per turn (browser, web search, todo, session_search, delegate_task). */
  extraTools?: ExtraToolsProvider;
  /** Seam invoked before each model call (for example context compression). */
  beforeModelCall?: BeforeModelCallHook;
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

function systemBlocksOf(stablePrefix: string, sessionSuffix: string): readonly ModelTextBlock[] | undefined {
  const blocks: ModelTextBlock[] = [];
  if (stablePrefix.trim()) blocks.push({ type: 'text', text: stablePrefix });
  if (sessionSuffix.trim()) blocks.push({ type: 'text', text: sessionSuffix });
  return blocks.length > 0 ? blocks : undefined;
}

function turnPromptWithLateBlock(prompt: string, lateBlock: string): string | readonly ModelContentBlock[] {
  const trimmed = lateBlock.trim();
  if (!trimmed) return prompt;
  return [
    { type: 'text', text: prompt },
    { type: 'text', text: trimmed },
  ];
}

function toWireEvent(event: LoopTurnEvent): DiggerTurnEvent | null {
  if (event.type === 'steered') return null;
  return event;
}

/**
 * Full Phase 1 `TurnRunner` backing the warm Digger engine process.
 * Keeps `SessionStore`, `WriteRecordStore`, and per-session frozen memory snapshots warm across
 * turns, and tears down per-turn MCP connections, steering listeners and transports when each turn ends.
 */
export class DiggerTurnRunner implements TurnRunner {
  readonly #profileDir: string;
  readonly #whombatSkillsDir: string;
  readonly #baseEnv: Readonly<NodeJS.ProcessEnv>;
  readonly #allowScriptedFake: boolean;
  readonly #sessionStore: SessionStore;
  readonly #writeStore: WriteRecordStore;
  readonly #sessionMemories = new Map<string, MemoryStore>();
  readonly #resolveTransport?: TransportChooser;
  readonly #extraTools?: ExtraToolsProvider;
  readonly #beforeModelCall?: BeforeModelCallHook;
  readonly #connectMcp: typeof connectTurnMcp;
  readonly #maxModelCalls?: number;
  readonly #cacheTtl?: '5m' | '1h';
  readonly #now: () => number;
  readonly #log: (message: string) => void;

  constructor(options: DiggerTurnRunnerOptions) {
    this.#profileDir = options.profileDir;
    this.#baseEnv = options.env ?? process.env;
    this.#whombatSkillsDir = options.whombatSkillsDir ?? defaultWhombatSkillsDir(this.#baseEnv);
    this.#allowScriptedFake = options.allowScriptedFake === true;
    this.#sessionStore = options.sessionStore ?? new SessionStore(options.profileDir);
    this.#writeStore = options.writeStore ?? new WriteRecordStore(options.profileDir);
    if (options.resolveTransport) this.#resolveTransport = options.resolveTransport;
    if (options.extraTools) this.#extraTools = options.extraTools;
    if (options.beforeModelCall) this.#beforeModelCall = options.beforeModelCall;
    this.#connectMcp = options.connectMcp ?? connectTurnMcp;
    if (options.maxModelCalls !== undefined) this.#maxModelCalls = options.maxModelCalls;
    if (options.cacheTtl !== undefined) this.#cacheTtl = options.cacheTtl;
    this.#now = options.now ?? Date.now;
    this.#log = options.log ?? (() => {});
  }

  get sessionStore(): SessionStore {
    return this.#sessionStore;
  }

  get writeStore(): WriteRecordStore {
    return this.#writeStore;
  }

  /** Drops a session's warm & on-disk history and its cached memory snapshot. */
  async forgetSession(sessionId: string): Promise<boolean> {
    const hadMemory = this.#sessionMemories.delete(sessionId);
    const hadWarm = this.#sessionStore.hasWarm(sessionId);
    const ids = hadWarm ? [] : await this.#sessionStore.listIds().catch(() => [] as string[]);
    const hadDisk = ids.includes(sessionId);
    await this.#sessionStore.forget(sessionId);
    return hadMemory || hadWarm || hadDisk;
  }

  async #memoryStoreFor(resumeSessionId: string | null | undefined): Promise<{
    store: MemoryStore;
    bindToSession: (sessionId: string) => void;
  }> {
    if (resumeSessionId) {
      const existing = this.#sessionMemories.get(resumeSessionId);
      if (existing) {
        existing.resetConsolidationFailures();
        return { store: existing, bindToSession: () => {} };
      }
    }
    const store = new MemoryStore({ profileDir: this.#profileDir });
    await store.loadFromDisk();
    return {
      store,
      bindToSession: (sessionId) => {
        if (!this.#sessionMemories.has(sessionId)) {
          this.#sessionMemories.set(sessionId, store);
        }
      },
    };
  }

  async run(start: DiggerTurnStart, ctx: TurnContext): Promise<TurnResult> {
    if (ctx.signal.aborted) {
      return { stopReason: 'cancelled' };
    }

    const turnEnv: NodeJS.ProcessEnv = {
      ...this.#baseEnv,
      ...(start.env ?? {}),
      HERMES_HOME: this.#profileDir,
    };
    const model = start.model?.trim() || DEFAULT_DIGGER_MODEL;

    // 1. Choose the model transport for this turn's route (own_plan, gateway, custom seam, or dev scripted fake).
    let transport: ModelTransport;
    try {
      transport = await chooseModelTransport(
        {
          route: start.route,
          start,
          profileDir: this.#profileDir,
          env: turnEnv,
          allowScriptedFake: this.#allowScriptedFake,
        },
        this.#resolveTransport,
      );
    } catch (err) {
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

    const closers: (() => Promise<void> | void)[] = [];
    const closeAll = async () => {
      for (let i = closers.length - 1; i >= 0; i -= 1) {
        try {
          await closers[i]?.();
        } catch {
          // Best-effort cleanup on turn teardown.
        }
      }
    };

    if (transport.close) {
      closers.push(() => transport.close?.());
    }

    try {
      // 2. Connect per-turn MCP client(s): Whombat's `/mcp` and any turn-scoped Vault MCP servers.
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

      if (ctx.signal.aborted) {
        return { stopReason: 'cancelled' };
      }

      // 3. Load profile context: SOUL.md, frozen memory snapshot, and skills catalog.
      const skillCatalog = new SkillCatalog({
        whombatSkillsDir: this.#whombatSkillsDir,
        profileSkillsDir: join(this.#profileDir, 'skills'),
        disabledSkills: start.disabledSkills,
      });
      const [diskSoul, memoryHandle, skillEntries] = await Promise.all([
        loadSoulMd(this.#profileDir).catch(() => null),
        this.#memoryStoreFor(start.resumeSessionId),
        skillCatalog.list().catch(() => []),
      ]);

      if (ctx.signal.aborted) {
        return { stopReason: 'cancelled' };
      }

      const memoryStore = memoryHandle.store;
      const profileTools: DiggerTool[] = [
        adaptSimpleTool(createMemoryTool(memoryStore), { category: 'other' }),
        adaptSimpleTool(createSkillsListTool(skillCatalog), { category: 'read', parallelSafe: true }),
        adaptSimpleTool(createSkillViewTool(skillCatalog), { category: 'read', parallelSafe: true }),
      ];

      // Optional extra tools seam (browser, web search, todo, session_search, delegate_task).
      const extraFromSeam: DiggerTool[] = [];
      if (this.#extraTools) {
        const provided = await this.#extraTools({
          start,
          profileDir: this.#profileDir,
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

      // 4. Build the per-turn tool registry filtered by policy and sandbox.
      const registry = createTurnRegistry({
        policy: start.policy,
        sandbox: start.sandbox,
        mcp: mcpTools,
        extra: [...profileTools, ...extraFromSeam],
        env: turnEnv,
        hermesHome: this.#profileDir,
      });

      // 5. Assemble the cached system prompt (`stablePrefix` + `sessionSuffix`) and per-turn `lateBlock`.
      const availableToolNames = registry.availableTools().map((t) => t.name);
      const skillsIndex = renderSkillsIndex(skillEntries, { availableTools: availableToolNames });
      const memoryBlock = memoryStore.formatForSystemPrompt('memory');
      const userBlock = memoryStore.formatForSystemPrompt('user');

      const builtPrompt = buildSystemPrompt({
        soul: diskSoul?.content ?? start.persona.soul,
        persona: start.persona.whombat,
        notes: start.persona.notes ?? null,
        replyLanguage: start.replyLanguage ?? null,
        tools: availableToolNames,
        skillsIndex,
        memorySnapshot: { memory: memoryBlock, user: userBlock },
        model,
        steeringEnabled: true,
        turnContext: {
          cwd: start.cwd,
        },
      });

      const systemBlocks = systemBlocksOf(builtPrompt.stablePrefix, builtPrompt.sessionSuffix);
      const turnPrompt = turnPromptWithLateBlock(start.prompt, builtPrompt.lateBlock);

      // 6. Bridge keyed asks (`turn.ask` / `turn.ask_answer`) and durable write recording (`WriteRecordStore`).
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

      const recordWrite = createWriteRecorderBridge(this.#writeStore);
      const commandsHome = turnEnv.WHOMBAT_COMMANDS_HOME?.trim() || undefined;
      const allowedRoots = [start.cwd, ...(commandsHome ? [commandsHome] : [])];
      const readOnlyRoots = [join(this.#profileDir, 'skills'), this.#whombatSkillsDir];
      const forbiddenPaths = [
        ...(start.route.kind === 'own_plan' ? [start.route.credentialHome] : []),
        ...(start.route.kind === 'gateway' ? [start.route.home] : []),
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
          hermesHome: this.#profileDir,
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

      // 7. Wire steering queue (`turn.steer` → `LoopMessageQueue` → `turn.steered`) and run the loop.
      const queue = new LoopMessageQueue();
      const unsubSteer = ctx.onSteer((steer) => {
        queue.steer({ id: steer.id, content: steer.prompt });
      });
      closers.push(() => {
        unsubSteer();
        queue.close();
      });

      const effort = toModelEffort(start.effort);
      const loopResult = await runDiggerLoop({
        transport,
        sessionStore: this.#sessionStore,
        writeStore: this.#writeStore,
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
        ...(this.#beforeModelCall ? { beforeModelCall: this.#beforeModelCall } : {}),
        signal: ctx.signal,
        now: this.#now,
        emit: (ev) => {
          if (ev.type === 'session') {
            memoryHandle.bindToSession(ev.sessionId);
          }
          if (ev.type === 'steered') {
            ctx.steered(ev.id);
            return;
          }
          const wire = toWireEvent(ev);
          if (wire) ctx.emit(wire);
        },
      });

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
