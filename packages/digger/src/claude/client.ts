/**
 * Digger's Claude Code model client: a Linux TypeScript port of Nous DirectSDK supporting both
 * Whombat pilot routes — the owner's own plan (`subscription`) and the AI gateway (`gateway`).
 */
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ModelAssistantMessage,
  ModelErrorInfo,
  ModelEvent,
  ModelRequest,
  ModelStopReason,
  ModelToolCall,
  ModelTransport,
  ModelUsage,
  NativeReplayCarrier,
} from '../model/types.js';
import { AdmissionRelay } from './admission.js';
import type { ConnectProxyConfig } from './admission-transforms.js';
import { nativeModel } from './catalog.js';
import {
  DEFAULT_MAX_CONCURRENT,
  defaultSlotPool,
  type Slot,
  SlotCancelledError,
  type SlotPool,
  SlotTimeoutError,
} from './concurrency.js';
import {
  applyConfigDir,
  applyTrafficPolicy,
  cliEnv,
  configDirForEnv,
  createGatewayConfigDir,
  dropApiCredentials,
  findOwnPlanConflicts,
  GatewayConfigError,
  INSTALL_HINT,
  LOGGED_OUT_HINT,
  QUIET_TRAFFIC,
  reapOrphanedRefreshLock,
  resolveClaudeBinary,
  validateGatewayOptions,
  withLoginIdentity,
} from './env.js';
import {
  accountKey,
  ClaudeExtraUsageError,
  defaultExtraUsageStore,
  type ExtraUsageConfig,
  type ExtraUsageStore,
  probeClaudeUsage,
  type UsageProbeResult,
} from './extra-usage.js';
import {
  handOffToBackgroundDrain,
  isFastEligible,
  StdoutEventQueue,
  stderrTail,
  waitForExit,
  writeStdinWithTimeout,
} from './process-io.js';
import { killProcessTree, killProcessTreeSync, spawnProcessGroup } from './process-tree.js';
import {
  buildRequestBody,
  CARRIER_TYPE,
  conversationSessionId,
  INERT_MCP_SCRIPT,
  prepareHistory,
  projectionOf,
  RequestRejectedError,
} from './request.js';
import {
  classifyExtraUsageError,
  classifyNativeError,
  classifyUpstreamError,
  offeredToolName,
  parseRateLimitEvent,
  sanitizeRequestId,
  ToolStreamTracker,
} from './stream.js';
import { stableWorkdir } from './workdir.js';

type Obj = Record<string, unknown>;

export const DEFAULT_TIMEOUT_MS = 180_000;
export const DEFAULT_DRAIN_GRACE_MS = 10_000;
const BUFFER_TOOL_INPUT_MAX = 256;
const STDERR_TAIL_LIMIT = 40;

/** Timing milestones reported for one Claude Code model call (used by the gate benchmark tool). */
export interface ClaudeCallMetrics {
  spawnedAtMs: number;
  firstRequestAtMs: number | null;
  firstTokenAtMs: number | null;
  firstTextAtMs: number | null;
  completedAtMs: number | null;
  childPid: number | null;
  sessionId: string;
}

interface CommonClaudeOptions {
  /** Explicit executable or argv (`['/path/to/claude']`, `[node, fakeScript]`). Omit to resolve pinned binary. */
  command?: string | readonly string[];
  /** Explicit base environment (filtered through `cliEnv` unless `rawEnv` is true for controlled fixtures). */
  env?: Readonly<Record<string, string | undefined>>;
  /** When true, pass `env` as-is (for controlled tests) instead of filtering through `cliEnv`. */
  rawEnv?: boolean;
  /** Default idle/wall timeout per request in milliseconds (default 180s). */
  timeoutMs?: number;
  /** Background drain grace after fast return before killing a lingering child (default 10s). */
  drainGraceMs?: number;
  /** Maximum concurrent Claude Code processes in the slot pool (default 4). */
  maxConcurrent?: number;
  /** Injectable concurrency pool (defaults to the shared process-wide pool). */
  slotPool?: SlotPool;
  /** Tools stripped from the inventory before sending to Claude Code (default `['browser_cdp']`). */
  excludeTools?: readonly string[];
  /** Base directory for per-request temporary files (defaults to `os.tmpdir()`). */
  tmpRoot?: string;
  /** Optional stable cwd override (defaults to `stableWorkdir(tmpRoot)`). */
  workdir?: string;
  /** Optional per-call timing callback. */
  onMetrics?: (metrics: ClaudeCallMetrics) => void;
}

export interface ClaudeSubscriptionOptions extends CommonClaudeOptions {
  mode: 'subscription';
  /** Person's Claude sign-in directory (`CLAUDE_CONFIG_DIR`). */
  claudeConfigDir?: string;
  /** Keep Claude Code's reporting on as on any computer (default true). */
  telemetry?: boolean;
  /** Extra-usage policy (default `{ mode: 'stop' }`: never bill paid extra usage, fail closed). */
  extraUsage?: ExtraUsageConfig;
  /** Injectable extra-usage cache (defaults to the shared 15-minute process cache). */
  extraUsageStore?: ExtraUsageStore;
  /** Injectable usage probe function (defaults to `probeClaudeUsage`). */
  usageProbe?: (
    env: Readonly<Record<string, string>>,
    resolvedCommand: readonly string[],
  ) => Promise<UsageProbeResult>;
  /** Upstream URL override (default `https://api.anthropic.com`; loopback HTTP allowed for fixtures). */
  upstreamUrl?: string;
  /** Explicit HTTP CONNECT proxy override for upstream traffic. */
  upstreamProxy?: ConnectProxyConfig | null;
  /** Path to an additional PEM CA bundle for HTTPS upstream verification. */
  upstreamCaFile?: string;
}

export interface ClaudeGatewayOptions extends CommonClaudeOptions {
  mode: 'gateway';
  /** Loopback Whombat relay URL (e.g. `http://127.0.0.1:47104/ai-gateway/claude`). */
  gatewayBaseUrl: string;
  /** Per-turn relay token (or `'whombat-pod'` inside a pod). */
  gatewayToken: string;
  /** Forbidden in gateway mode; rejected if set so a personal login never mixes with the gateway. */
  claudeConfigDir?: string;
  /** Allow non-`/ai-gateway/claude` loopback paths in isolated tests only. */
  allowCustomGatewayPath?: boolean;
}

export type ClaudeClientOptions = ClaudeSubscriptionOptions | ClaudeGatewayOptions;

function isObj(value: unknown): value is Obj {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Bounded LRU set of conversation session IDs whose streamed tool JSON came back invalid. */
const bufferedToolInputSessions = new Set<string>();

function markBufferedToolInput(sessionId: string): void {
  bufferedToolInputSessions.delete(sessionId);
  bufferedToolInputSessions.add(sessionId);
  while (bufferedToolInputSessions.size > BUFFER_TOOL_INPUT_MAX) {
    const oldest = bufferedToolInputSessions.values().next().value;
    if (oldest !== undefined) bufferedToolInputSessions.delete(oldest);
    else break;
  }
}

/** Clears the buffered-tool-input session cache (tests only). */
export function resetBufferedToolInputSessions(): void {
  bufferedToolInputSessions.clear();
}

interface ActiveCall {
  cancel(): void;
}

/**
 * TypeScript port of DirectSDK's Claude Code model client implementing `ModelTransport`.
 * Supports both personal-plan (`mode: 'subscription'`) and AI gateway (`mode: 'gateway'`) routes.
 */
export class ClaudeModelTransport implements ModelTransport {
  readonly name: string;
  readonly mode: 'subscription' | 'gateway';
  readonly #options: ClaudeClientOptions;
  readonly #gatewayValidated: { baseUrl: string; token: string } | null;
  readonly #slotPool: SlotPool;
  readonly #extraUsageStore: ExtraUsageStore;
  readonly #activeCalls = new Set<ActiveCall>();

  constructor(options: ClaudeClientOptions) {
    this.#options = options;
    this.mode = options.mode;
    this.name = options.mode === 'gateway' ? 'whombat-claude-gateway' : 'claude-subscription-directsdk';
    this.#slotPool = options.slotPool ?? defaultSlotPool;
    this.#extraUsageStore =
      options.mode === 'subscription' && options.extraUsageStore
        ? options.extraUsageStore
        : defaultExtraUsageStore;

    if (options.mode === 'gateway') {
      this.#gatewayValidated = validateGatewayOptions({
        gatewayBaseUrl: options.gatewayBaseUrl,
        gatewayToken: options.gatewayToken,
        claudeConfigDir: options.claudeConfigDir,
        allowCustomPath: options.allowCustomGatewayPath,
      });
    } else {
      this.#gatewayValidated = null;
    }
  }

  /** Cancels every currently running request and kills its subprocess tree immediately. */
  cancelAll(): void {
    for (const call of [...this.#activeCalls]) call.cancel();
  }

  /**
   * Non-destructive close matching DirectSDK's contract: in-flight requests own and reap their own
   * subprocesses; use each request's `AbortSignal` (or `cancelAll()`) to interrupt active calls.
   */
  close(): void {
    return;
  }

  async *stream(request: ModelRequest): AsyncIterable<ModelEvent> {
    const excludeTools = this.#options.excludeTools ?? ['browser_cdp'];
    const timeoutMs = request.timeoutMs ?? this.#options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
      yield {
        type: 'error',
        error: {
          message: 'timeout must be positive milliseconds',
          code: 'request_rejected',
          retryable: false,
        },
      };
      return;
    }

    let built: ReturnType<typeof buildRequestBody>;
    let history: ReturnType<typeof prepareHistory>;
    let resolvedNativeModel: string;
    try {
      built = buildRequestBody(request, { excludeTools });
      history = prepareHistory(request.system, request.messages, built.names);
      resolvedNativeModel = nativeModel(request.model);
    } catch (err) {
      yield {
        type: 'error',
        error: {
          message: err instanceof Error ? err.message : String(err),
          code: 'request_rejected',
          retryable: false,
        },
      };
      return;
    }

    if (request.signal?.aborted) {
      yield {
        type: 'error',
        error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
      };
      return;
    }

    // Track local cancellation alongside the caller's AbortSignal.
    const localAbort = new AbortController();
    const onOuterAbort = () => localAbort.abort();
    request.signal?.addEventListener('abort', onOuterAbort, { once: true });

    let relay: AdmissionRelay | null = null;
    let child: ChildProcessWithoutNullStreams | null = null;
    let slot: Slot | null = null;
    let handedOff = false;
    let reqTmpDir: string | null = null;
    let gatewayConfigCleanup: (() => void) | null = null;

    const activeCall: ActiveCall = {
      cancel: () => {
        localAbort.abort();
        relay?.abort();
        if (child) killProcessTreeSync(child);
      },
    };
    this.#activeCalls.add(activeCall);

    const onLocalAbort = () => {
      relay?.abort();
      if (child) killProcessTreeSync(child);
    };
    localAbort.signal.addEventListener('abort', onLocalAbort, { once: true });

    const cleanupReqDir = () => {
      if (reqTmpDir) {
        const d = reqTmpDir;
        reqTmpDir = null;
        try {
          rmSync(d, { recursive: true, force: true });
        } catch {
          // ignore
        }
      }
    };

    const cleanupGatewayDir = () => {
      if (gatewayConfigCleanup) {
        const fn = gatewayConfigCleanup;
        gatewayConfigCleanup = null;
        fn();
      }
    };

    try {
      const preparedEnv = this.#buildChildEnv();
      if ('error' in preparedEnv) {
        yield { type: 'error', error: preparedEnv.error };
        return;
      }
      const { env, exportedEnv, upstreamUrl, proxy, ca, cleanupGateway } = preparedEnv;
      gatewayConfigCleanup = cleanupGateway;

      // Look for the program in the engine's own environment: the child's is filtered down to what Claude Code may
      // see, and that drops the variables that say where Whombat installed it.
      const resolvedCmd = resolveClaudeBinary(this.#options.command, exportedEnv);
      if (!resolvedCmd) {
        yield {
          type: 'error',
          error: {
            message: INSTALL_HINT,
            code: 'cli_missing',
            statusCode: 503,
            retryable: false,
            credentialState: 'outage',
          },
        };
        return;
      }

      // Acquire concurrency slot before running extra-usage check or spawning Claude Code.
      const maxConcurrent = this.#options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
      const slotGen = this.#slotPool.acquire({
        limit: maxConcurrent,
        signal: localAbort.signal,
        timeoutMs,
      });
      while (true) {
        const step = await slotGen.next();
        if (step.done) {
          slot = step.value;
          break;
        }
        yield { type: 'progress' };
      }

      if (localAbort.signal.aborted) {
        yield {
          type: 'error',
          error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
        };
        return;
      }

      // Own-plan form: check extra usage (15-min cache, fail closed). Gateway form: never check.
      let acctKey: string | null = null;
      if (this.#options.mode === 'subscription') {
        const subOptions = this.#options;
        reapOrphanedRefreshLock(env);
        acctKey = accountKey(env);
        const extraConfig: ExtraUsageConfig = subOptions.extraUsage ?? { mode: 'stop' };
        const telemetry = subOptions.telemetry ?? true;
        const customProbe = subOptions.usageProbe;
        const probeFn = customProbe
          ? () => customProbe(env, resolvedCmd)
          : () =>
              probeClaudeUsage({
                command: resolvedCmd,
                env,
                exportedEnv,
                upstreamUrl,
                telemetry,
                signal: localAbort.signal,
                tmpRoot: subOptions.tmpRoot,
              });
        try {
          await this.#extraUsageStore.admit(acctKey, extraConfig, probeFn);
        } catch (err) {
          if (err instanceof ClaudeExtraUsageError) {
            yield { type: 'error', error: classifyExtraUsageError(err) };
            return;
          }
          throw err;
        }
      }

      if (localAbort.signal.aborted) {
        yield {
          type: 'error',
          error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
        };
        return;
      }

      // Apply runtime switches and traffic policy after extra-usage probe.
      delete env.CLAUDE_CODE_EXTRA_BODY;
      delete env.CLAUDE_CODE_EFFORT_LEVEL;
      env.ENABLE_TOOL_SEARCH = 'false';
      env.CLAUDE_CODE_MAX_RETRIES = '0';
      env.DISABLE_AUTO_COMPACT = '1';
      env.DISABLE_COMPACT = '1';
      env.CLAUDE_CODE_TOTAL_TOKENS_REMINDER = 'off';
      env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
      env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = '1';

      if (this.#options.mode === 'gateway') {
        applyTrafficPolicy(env, { telemetry: false });
        Object.assign(env, QUIET_TRAFFIC);
      } else {
        applyTrafficPolicy(env, { telemetry: this.#options.telemetry ?? true });
      }

      if (request.cache?.ttl === '5m' && !env.CLAUDE_CODE_PROMPT_CACHE_TTL) {
        env.CLAUDE_CODE_PROMPT_CACHE_TTL = '5m';
      }

      if (typeof built.body.max_tokens === 'number') {
        env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(built.body.max_tokens);
      }

      const sessionId = conversationSessionId(history.system, history.frames);
      const queried = history.frames[history.frames.length - 1]?.message.content ?? null;
      const oneShot =
        Boolean(request.cache?.oneShot) && built.manifest.length === 0 && history.frames.length === 1;

      const metrics: ClaudeCallMetrics = {
        spawnedAtMs: 0,
        firstRequestAtMs: null,
        firstTokenAtMs: null,
        firstTextAtMs: null,
        completedAtMs: null,
        childPid: null,
        sessionId,
      };

      relay = await AdmissionRelay.start({
        upstreamUrl,
        timeoutMs,
        queried,
        proxy,
        ca,
        oneShot,
        eager: !bufferedToolInputSessions.has(sessionId),
        env,
        onFirstRequest: () => {
          if (metrics.firstRequestAtMs === null) metrics.firstRequestAtMs = performance.now();
        },
      });
      env.ANTHROPIC_BASE_URL = relay.url;

      // Write per-request files (system prompt, extra-body settings, and inert MCP helper when tools exist).
      reqTmpDir = mkdtempSync(join(this.#options.tmpRoot ?? tmpdir(), 'digger-claude-req-'));
      const systemPath = join(reqTmpDir, 'system.md');
      const settingsPath = join(reqTmpDir, 'settings.json');
      writeFileSync(systemPath, history.system, 'utf8');
      writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_EXTRA_BODY: built.encoded } }), 'utf8');

      let mcpConfig: Obj = { mcpServers: {} };
      if (built.manifest.length > 0) {
        const toolsPath = join(reqTmpDir, 'tools.json');
        const inertPath = join(reqTmpDir, 'inert-mcp.mjs');
        writeFileSync(toolsPath, JSON.stringify(built.manifest), 'utf8');
        writeFileSync(inertPath, INERT_MCP_SCRIPT, 'utf8');
        mcpConfig = {
          mcpServers: {
            digger: { command: process.execPath, args: [inertPath, toolsPath] },
          },
        };
      }

      const cliArgs = [
        ...resolvedCmd.slice(1),
        '-p',
        '--model',
        resolvedNativeModel,
        '--input-format',
        'stream-json',
        '--output-format',
        'stream-json',
        '--verbose',
        '--include-partial-messages',
        '--tools',
        '',
        '--system-prompt-file',
        systemPath,
        '--settings',
        settingsPath,
        '--setting-sources',
        '',
        '--strict-mcp-config',
        '--disable-slash-commands',
        '--max-turns',
        '1',
        '--permission-mode',
        'dontAsk',
        '--no-session-persistence',
        '--mcp-config',
        JSON.stringify(mcpConfig),
        ...(built.effort ? ['--effort', built.effort] : []),
        '--session-id',
        sessionId,
      ];

      if (localAbort.signal.aborted) {
        yield {
          type: 'error',
          error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
        };
        return;
      }

      const cwd = this.#options.workdir ?? stableWorkdir(this.#options.tmpRoot);
      metrics.spawnedAtMs = performance.now();
      child = spawnProcessGroup(resolvedCmd[0] as string, cliArgs, { cwd, env });
      metrics.childPid = child.pid ?? null;

      const proc = child;
      const stderrLines: string[] = [];
      proc.stderr.setEncoding('utf8');
      let stderrBuf = '';
      proc.stderr.on('data', (chunk: string) => {
        stderrBuf += chunk;
        let nl = stderrBuf.indexOf('\n');
        while (nl !== -1) {
          const line = stderrBuf.slice(0, nl);
          stderrBuf = stderrBuf.slice(nl + 1);
          stderrLines.push(line);
          if (stderrLines.length > STDERR_TAIL_LIMIT) stderrLines.shift();
          nl = stderrBuf.indexOf('\n');
        }
      });
      proc.stderr.on('end', () => {
        if (stderrBuf) {
          stderrLines.push(stderrBuf);
          if (stderrLines.length > STDERR_TAIL_LIMIT) stderrLines.shift();
          stderrBuf = '';
        }
      });

      const spawnErrorPromise = new Promise<Error | null>((resolve) => {
        proc.once('error', (err) => resolve(err));
        proc.once('spawn', () => resolve(null));
      });
      const spawnErr = await spawnErrorPromise;
      if (spawnErr) {
        yield {
          type: 'error',
          error: {
            message: `Failed to start Claude Code: ${spawnErr.message}`,
            code: 'cli_missing',
            statusCode: 503,
            retryable: false,
            credentialState: 'outage',
          },
        };
        return;
      }

      const queue = new StdoutEventQueue();
      queue.attach(proc);

      let deadline = performance.now() + timeoutMs;
      const receive = async (): Promise<
        { ok: true; event: Obj | null } | { ok: false; error: ModelErrorInfo }
      > => {
        if (localAbort.signal.aborted) {
          return {
            ok: false,
            error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
          };
        }
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          return {
            ok: false,
            error: { message: 'Claude request timed out', code: 'timeout', retryable: true },
          };
        }
        const item = await queue.next(remaining, localAbort.signal);
        if (item === 'aborted' || localAbort.signal.aborted) {
          return {
            ok: false,
            error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
          };
        }
        if (item === 'timeout') {
          return {
            ok: false,
            error: { message: 'Claude request timed out', code: 'timeout', retryable: true },
          };
        }
        if (item.kind === 'parse_error') {
          return {
            ok: false,
            error: {
              message: `Invalid native stream-json output: ${JSON.stringify(item.error?.message ?? '')}${stderrTail(stderrLines)}`,
              code: 'native_error',
              retryable: false,
            },
          };
        }
        deadline = performance.now() + timeoutMs;
        return { ok: true, event: item.kind === 'eof' ? null : (item.event ?? null) };
      };

      // Replay history frames to stdin, waiting for zero-turn acks on non-final user frames.
      for (let i = 0; i < history.frames.length; i++) {
        const frame = structuredClone(history.frames[i] as (typeof history.frames)[number]);
        const isReplayUser = frame.type === 'user' && i < history.frames.length - 1;
        if (isReplayUser) frame.shouldQuery = false;

        const writeStatus = await writeStdinWithTimeout(
          proc,
          `${JSON.stringify(frame)}\n`,
          timeoutMs,
          localAbort.signal,
          () => activeCall.cancel(),
        );
        if (writeStatus === 'aborted') {
          yield {
            type: 'error',
            error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
          };
          return;
        }
        if (writeStatus === 'timeout') {
          yield {
            type: 'error',
            error: { message: 'Claude request timed out', code: 'timeout', retryable: true },
          };
          return;
        }

        if (isReplayUser) {
          while (true) {
            const ack = await receive();
            if (!ack.ok) {
              yield { type: 'error', error: ack.error };
              return;
            }
            if (ack.event === null) {
              if (localAbort.signal.aborted) {
                yield {
                  type: 'error',
                  error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
                };
                return;
              }
              const exitCode = await waitForExit(proc, 1000);
              yield {
                type: 'error',
                error: {
                  message: `Native exited before replay acknowledgment (exit=${String(exitCode)})${stderrTail(stderrLines)}`,
                  code: 'native_error',
                  retryable: false,
                },
              };
              return;
            }
            if (ack.event.type === 'result') {
              if (ack.event.num_turns !== 0 || ack.event.is_error) {
                yield {
                  type: 'error',
                  error: {
                    message: `Native history replay not supported: expected zero-turn acknowledgment${stderrTail(stderrLines)}`,
                    code: 'native_error',
                    retryable: false,
                  },
                };
                return;
              }
              break;
            }
          }
        }
      }

      const endStatus = await writeStdinWithTimeout(proc, null, timeoutMs, localAbort.signal, () =>
        activeCall.cancel(),
      );
      if (endStatus === 'aborted') {
        yield {
          type: 'error',
          error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
        };
        return;
      }
      if (endStatus === 'timeout') {
        yield {
          type: 'error',
          error: { message: 'Claude request timed out', code: 'timeout', retryable: true },
        };
        return;
      }

      // Stream stdout events until result (fast return) or EOF.
      let assistants: Obj[] = [];
      const results: Obj[] = [];
      let stopped = false;
      let emittedText = '';
      const toolStream = new ToolStreamTracker(built.reverseNames);
      let nativeError: string | null = null;
      let nativeErrorCode: string | null = null;
      let fast = false;

      while (true) {
        const next = await receive();
        if (!next.ok) {
          yield { type: 'error', error: next.error };
          return;
        }
        const event = next.event;
        if (event === null) break;

        const kind = event.type;
        if (kind === 'assistant') {
          const msg = isObj(event.message) ? event.message : null;
          if (event.error || msg?.error) {
            const content = Array.isArray(msg?.content) ? msg.content : [];
            const detail = content
              .filter((b): b is Obj => isObj(b) && b.type === 'text' && typeof b.text === 'string')
              .map((b) => b.text as string)
              .join('\n');
            nativeError = detail;
            nativeErrorCode = typeof event.error === 'string' ? event.error : null;
          } else if (msg) {
            assistants.push(msg);
          }
        } else if (kind === 'result') {
          results.push(event);
          if (isFastEligible(event, relay, stopped, nativeError)) {
            fast = true;
            break;
          }
        } else if (kind === 'rate_limit_event') {
          const parsed = parseRateLimitEvent(event);
          if (parsed) {
            if (this.#options.mode === 'subscription' && acctKey !== null) {
              this.#extraUsageStore.observeRateLimit(
                acctKey,
                {
                  usingOverage: parsed.reading.usingOverage,
                  overageStatus: parsed.reading.overageStatus,
                  resetsAt: parsed.resetsAtEpochSec,
                  utilization: parsed.reading.utilization,
                },
                this.#options.extraUsage ?? { mode: 'stop' },
              );
            }
            yield { type: 'rate_limit', reading: parsed.reading };
          }
        } else if (kind === 'stream_event' && isObj(event.event)) {
          const nativeEv = event.event;
          if (metrics.firstTokenAtMs === null && nativeEv.type !== 'ping') {
            metrics.firstTokenAtMs = performance.now();
          }
          if (nativeEv.type === 'message_stop') {
            stopped = true;
          }
          const delta = isObj(nativeEv.delta) ? nativeEv.delta : null;
          const toolEvents = toolStream.eventsFor(nativeEv);
          if (toolEvents !== null) {
            if (toolEvents.length > 0) {
              for (const ev of toolEvents) yield ev;
            } else {
              yield { type: 'progress' };
            }
          } else if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
            if (metrics.firstTextAtMs === null && delta.text.length > 0) {
              metrics.firstTextAtMs = performance.now();
            }
            emittedText += delta.text;
            yield { type: 'text_delta', text: delta.text };
          } else if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
            yield { type: 'thinking_delta', text: delta.thinking };
          } else if (nativeEv.type !== 'message_stop' && nativeEv.type !== 'ping') {
            yield { type: 'progress' };
          }
        }
      }

      const admission = relay;
      let procExitCode: number | null = null;
      if (fast) {
        const drainGrace = this.#options.drainGraceMs ?? DEFAULT_DRAIN_GRACE_MS;
        const handedSlot = slot as Slot;
        const handedRelay = relay;
        const handedProc = proc;
        const dirs = [cleanupReqDir, cleanupGatewayDir];
        child = null;
        relay = null;
        slot = null;
        handedOff = true;
        handOffToBackgroundDrain(handedProc, handedRelay, handedSlot, drainGrace, dirs);
      } else {
        procExitCode = await waitForExit(proc, Math.max(100, deadline - performance.now()));
        if (procExitCode === null && proc.exitCode === null && proc.signalCode === null) {
          await killProcessTree(proc, { graceMs: 0, hardWaitMs: 2000 });
          procExitCode = proc.exitCode;
        }
      }

      if (localAbort.signal.aborted) {
        yield {
          type: 'error',
          error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
        };
        return;
      }

      // First upstream attempt owns authority over usage, errors, and assistant blocks.
      if (admission.used) {
        if (admission.status !== 200 || !admission.capture.complete) {
          let first =
            `first upstream attempt: status ${String(admission.status)}, capture ` +
            `${admission.capture.complete ? 'complete' : 'incomplete'}` +
            `${admission.failure ? `, relay failure ${admission.failure}` : ''}` +
            `, native retries denied: ${admission.denied}`;
          const errText = admission.errorText();
          if (errText) first += `, upstream said: ${errText.slice(0, 500)}`;
          const status =
            typeof admission.status === 'number' && admission.status >= 400 ? admission.status : null;
          const message = `Incomplete upstream response (${first})${nativeError ? `: ${nativeError}` : ''}`;
          yield {
            type: 'error',
            error: classifyUpstreamError({
              message,
              statusCode: status,
              requestId: admission.requestId,
              resetAtEpochSec: admission.resetAt,
              retryAfterMs: admission.retryAfterMs,
              failure: admission.failure,
            }),
          };
          return;
        }
        assistants = [admission.capture.message as Obj];
        stopped = true;
      }

      const nativeFailureHandled =
        admission.denied > 0 || (admission.used && assistants[0]?.stop_reason === 'refusal');
      if (nativeError !== null && !nativeFailureHandled) {
        if (nativeErrorCode === 'authentication_failed' && !admission.used) {
          const loginDir = configDirForEnv(env);
          yield {
            type: 'error',
            error: {
              message: `${LOGGED_OUT_HINT} (native: ${nativeError}; cli: ${resolvedCmd[0]}; login: ${loginDir})${stderrTail(stderrLines)}`,
              code: 'logged_out',
              statusCode: 401,
              retryable: false,
              credentialState: 'auth_revoked',
            },
          };
          return;
        }
        yield { type: 'error', error: classifyNativeError(nativeError, nativeErrorCode) };
        return;
      }

      if (results.length !== 1 || assistants.length === 0 || !stopped) {
        yield {
          type: 'error',
          error: {
            message: 'Incomplete native response: assistant, message_stop and one result required',
            code: 'upstream_incomplete',
            retryable: true,
          },
        };
        return;
      }

      const finalResult = results[0] as Obj;
      const blocks: Obj[] = [];
      for (const a of assistants) {
        if (Array.isArray(a.content)) {
          for (const b of a.content) {
            if (isObj(b)) blocks.push(b);
          }
        }
      }

      const calls: ModelToolCall[] = [];
      for (const block of blocks) {
        if (block.type === 'tool_use') {
          const [wireName, callerName] = offeredToolName(
            typeof block.name === 'string' ? block.name : '',
            built.reverseNames,
          );
          block.name = wireName;
          const input = isObj(block.input) ? block.input : {};
          calls.push({
            id: typeof block.id === 'string' ? block.id : '',
            name: callerName,
            input,
          });
        }
      }

      const refused = assistants.some((a) => a.stop_reason === 'refusal');
      const parsedCalls = [...calls];
      const unparsed = !refused && admission.used ? admission.capture.unparsedCalls : [];
      for (const u of unparsed) {
        const [, callerName] = offeredToolName(u.nativeName, built.reverseNames);
        calls.push({
          id: u.id,
          name: callerName,
          input: {},
          rawArguments: u.rawArguments,
          unparsed: true,
        });
      }
      if (unparsed.length > 0 && !assistants.some((a) => a.stop_reason === 'max_tokens')) {
        markBufferedToolInput(sessionId);
      }

      const turnWithCalls = calls.length > 0 || admission.capture.unparsedIndices.length > 0;
      const boundary =
        turnWithCalls && finalResult.subtype === 'error_max_turns' && (fast || procExitCode === 1);
      if (
        !boundary &&
        !nativeFailureHandled &&
        ((!fast && procExitCode !== 0) || Boolean(finalResult.is_error) || finalResult.subtype !== 'success')
      ) {
        yield {
          type: 'error',
          error: {
            message: `Native request failed: ${String(finalResult.subtype)}${stderrTail(stderrLines)}`,
            code: 'native_error',
            retryable: false,
          },
        };
        return;
      }

      const rawUsage = admission.used ? assistants[0]?.usage : finalResult.usage;
      if (
        !isObj(rawUsage) ||
        typeof rawUsage.input_tokens !== 'number' ||
        typeof rawUsage.output_tokens !== 'number'
      ) {
        yield {
          type: 'error',
          error: {
            message: 'Native result missing complete token usage',
            code: 'upstream_incomplete',
            retryable: true,
          },
        };
        return;
      }

      const text = blocks
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text as string)
        .join('');
      if (emittedText !== text) {
        if (text.startsWith(emittedText)) {
          const tail = text.slice(emittedText.length);
          if (metrics.firstTextAtMs === null && tail.length > 0) metrics.firstTextAtMs = performance.now();
          yield { type: 'text_delta', text: tail };
        } else {
          yield {
            type: 'error',
            error: {
              message: 'Native final text differs from incremental stream',
              code: 'upstream_incomplete',
              retryable: true,
            },
          };
          return;
        }
      }

      const thinking =
        blocks
          .filter((b) => b.type === 'thinking' && typeof b.thinking === 'string')
          .map((b) => b.thinking as string)
          .join('') || null;

      let refusalText: string | null = null;
      const cleanReqId = sanitizeRequestId(admission.requestId);
      if (refused) {
        const details = assistants.find((a) => isObj(a.stop_details))?.stop_details as Obj | undefined;
        const explanation =
          typeof details?.explanation === 'string' && details.explanation.trim()
            ? details.explanation.trim()
            : null;
        const category = typeof details?.category === 'string' && details.category ? details.category : null;
        const reason = explanation ?? (category ? `provider refusal category: ${category}` : null);
        refusalText = cleanReqId ? `${reason ?? 'provider refusal'} (request_id=${cleanReqId})` : reason;
      }

      const visibleCalls = refused ? [] : calls;
      const carrier: NativeReplayCarrier = {
        type: CARRIER_TYPE,
        version: 1,
        projection: projectionOf({ content: text || null, toolCalls: parsedCalls }),
        messages: structuredClone(assistants),
      };

      // A thinking-only turn (no text, no tool calls) keeps its signed thinking in the replay carrier
      // while clearing visible `thinking` so the agent loop can recover instead of ending early.
      const assistantMessage: ModelAssistantMessage = {
        role: 'assistant',
        content: text || null,
        ...(visibleCalls.length > 0 ? { toolCalls: visibleCalls } : {}),
        thinking: text || visibleCalls.length > 0 ? thinking : null,
        ...(refused ? { refusal: refusalText } : {}),
        replayCarrier: carrier,
      };

      const uncachedInputTokens = rawUsage.input_tokens;
      const cacheReadTokens =
        typeof rawUsage.cache_read_input_tokens === 'number' ? rawUsage.cache_read_input_tokens : 0;
      const cacheWriteTokens =
        typeof rawUsage.cache_creation_input_tokens === 'number' ? rawUsage.cache_creation_input_tokens : 0;
      const outDetails = isObj(rawUsage.output_tokens_details) ? rawUsage.output_tokens_details : null;
      const reasoningTokens =
        typeof outDetails?.thinking_tokens === 'number' ? outDetails.thinking_tokens : undefined;
      const costUsd = typeof finalResult.total_cost_usd === 'number' ? finalResult.total_cost_usd : null;

      const usage: ModelUsage = {
        inputTokens: uncachedInputTokens + cacheReadTokens + cacheWriteTokens,
        uncachedInputTokens,
        outputTokens: rawUsage.output_tokens,
        cacheReadTokens,
        cacheWriteTokens,
        ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
        costUsd,
        admission: {
          upstreamRequests: admission.used ? 1 : 0,
          blockedRequests: admission.denied,
          requestId: cleanReqId,
          ...(admission.unrestored ? { unrestored: admission.unrestored } : {}),
        },
      };

      const stopReason: ModelStopReason = refused
        ? 'refusal'
        : unparsed.length > 0
          ? 'max_tokens'
          : visibleCalls.length > 0
            ? 'tool_use'
            : assistants.some(
                  (a) => a.stop_reason === 'max_tokens' || a.stop_reason === 'model_context_window_exceeded',
                )
              ? 'max_tokens'
              : assistants.some((a) => a.stop_reason === 'stop_sequence')
                ? 'stop_sequence'
                : 'end_turn';

      if (refused) {
        for (const ev of toolStream.closeRefused()) yield ev;
      } else {
        for (const call of visibleCalls) {
          yield { type: 'tool_call', call };
        }
      }

      metrics.completedAtMs = performance.now();
      this.#options.onMetrics?.(metrics);

      yield {
        type: 'message_complete',
        message: assistantMessage,
        stopReason,
        usage,
        ...(refused ? { refusal: refusalText } : {}),
        requestId: cleanReqId,
      };
    } catch (err) {
      if (err instanceof SlotCancelledError || localAbort.signal.aborted) {
        yield {
          type: 'error',
          error: { message: 'Claude request cancelled', code: 'cancelled', retryable: false },
        };
        return;
      }
      if (err instanceof SlotTimeoutError) {
        yield {
          type: 'error',
          error: { message: err.message, code: 'timeout', retryable: true },
        };
        return;
      }
      if (err instanceof RequestRejectedError) {
        yield {
          type: 'error',
          error: { message: err.message, code: 'request_rejected', retryable: false },
        };
        return;
      }
      if (err instanceof GatewayConfigError) {
        yield {
          type: 'error',
          error: { message: err.message, code: 'gateway_config', retryable: false },
        };
        return;
      }
      yield {
        type: 'error',
        error: {
          message: err instanceof Error ? err.message : String(err),
          code: 'native_error',
          retryable: false,
        },
      };
    } finally {
      this.#activeCalls.delete(activeCall);
      request.signal?.removeEventListener('abort', onOuterAbort);
      localAbort.signal.removeEventListener('abort', onLocalAbort);
      if (!handedOff) {
        if (child) {
          await killProcessTree(child, { graceMs: 0, hardWaitMs: 2000 });
          try {
            child.stdin.destroy();
            child.stdout.destroy();
            child.stderr.destroy();
          } catch {
            // ignore
          }
        }
        if (relay) {
          await relay.close();
        }
        cleanupReqDir();
        cleanupGatewayDir();
        slot?.release();
      }
    }
  }

  #buildChildEnv():
    | {
        env: Record<string, string>;
        exportedEnv: Record<string, string | undefined>;
        upstreamUrl: string;
        proxy: ConnectProxyConfig | null | undefined;
        ca: Buffer | undefined;
        cleanupGateway: (() => void) | null;
      }
    | { error: ModelErrorInfo } {
    const rawBase = this.#options.env ?? process.env;
    const exportedEnv: Record<string, string | undefined> = {};
    for (const [k, v] of Object.entries(rawBase)) exportedEnv[k] = v;

    let env: Record<string, string>;
    if (this.#options.rawEnv) {
      env = {};
      for (const [k, v] of Object.entries(rawBase)) {
        if (typeof v === 'string') env[k] = v;
      }
    } else {
      env = cliEnv(rawBase);
    }
    withLoginIdentity(env, rawBase);

    if (this.#options.mode === 'gateway') {
      const gw = this.#gatewayValidated;
      if (!gw) {
        return {
          error: {
            message: 'Claude Code’s AI gateway route requires Whombat’s relay configuration',
            code: 'gateway_config',
            retryable: false,
          },
        };
      }
      dropApiCredentials(env);
      delete env.CLAUDE_CODE_OAUTH_TOKEN;
      const privateHome = createGatewayConfigDir(this.#options.tmpRoot);
      env.CLAUDE_CONFIG_DIR = privateHome.path;
      env.ANTHROPIC_BASE_URL = gw.baseUrl;
      env.ANTHROPIC_AUTH_TOKEN = gw.token;
      Object.assign(env, QUIET_TRAFFIC);
      return {
        env,
        exportedEnv,
        upstreamUrl: gw.baseUrl,
        proxy: null,
        ca: undefined,
        cleanupGateway: privateHome.cleanup,
      };
    }

    // Own-plan subscription form: strip API keys and check for conflicting backend overrides.
    if (!this.#options.rawEnv) {
      dropApiCredentials(env);
      const conflicts = findOwnPlanConflicts(
        rawBase as Record<string, string>,
        Boolean(this.#options.upstreamUrl),
      );
      if (conflicts.length > 0) {
        return {
          error: {
            message: `OAuth provider refuses conflicting native auth/backend overrides: ${conflicts.join(', ')}`,
            code: 'request_rejected',
            retryable: false,
          },
        };
      }
    }

    applyConfigDir(env, this.#options.claudeConfigDir);
    const upstreamUrl =
      this.#options.upstreamUrl ||
      (this.#options.rawEnv && env.ANTHROPIC_BASE_URL) ||
      'https://api.anthropic.com';

    let ca: Buffer | undefined;
    if (this.#options.upstreamCaFile) {
      try {
        ca = readFileSync(this.#options.upstreamCaFile);
        env.NODE_EXTRA_CA_CERTS = this.#options.upstreamCaFile;
      } catch (err) {
        return {
          error: {
            message: `upstream_ca_file '${this.#options.upstreamCaFile}' is not readable (${err instanceof Error ? err.message : String(err)})`,
            code: 'request_rejected',
            retryable: false,
          },
        };
      }
    }

    return {
      env,
      exportedEnv,
      upstreamUrl,
      proxy: this.#options.upstreamProxy,
      ca,
      cleanupGateway: null,
    };
  }
}
