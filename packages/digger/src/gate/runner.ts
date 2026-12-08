/**
 * Live Claude gate verification and timing benchmark run in the owner's pod on a Claude route.
 * Checks the four gate conditions (history replay with tool calls, one call per request,
 * Stop kills the entire process tree, fail-closed extra-usage refusal) and measures fresh
 * `claude -p` calls against the spare-`claude` experiment (dropped if it saves under 100 ms).
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AdmissionRelay,
  applyConfigDir,
  applyTrafficPolicy,
  buildRequestBody,
  type ClaudeCallMetrics,
  ClaudeModelTransport,
  cliEnv,
  configDirForEnv,
  conversationSessionId,
  createGatewayConfigDir,
  dropApiCredentials,
  ExtraUsageStore,
  GatewayConfigError,
  killProcessTree,
  liveTreePids,
  nativeModel,
  prepareHistory,
  probeClaudeUsage,
  QUIET_TRAFFIC,
  resolveClaudeBinary,
  spawnProcessGroup,
  stableWorkdir,
  validateGatewayOptions,
  withLoginIdentity,
} from '../claude/index.js';
import {
  collectCompletion,
  type ModelEffort,
  type ModelRequest,
  ModelTransportError,
} from '../model/index.js';

export const SPARE_DROP_THRESHOLD_MS = 100;

export interface GateOptions {
  route: 'subscription' | 'gateway';
  model?: string;
  effort?: ModelEffort;
  /** Number of measured samples for fresh and spare runs (default 3). */
  runs?: number;
  /** Milliseconds the spare `claude` sits prewarmed before the turn arrives (default 500). */
  prewarmWaitMs?: number;
  /** Per-request timeout in milliseconds (default 60_000). */
  timeoutMs?: number;
  /** Override Claude executable or argv (defaults to Whombat's pinned binary / PATH). */
  command?: string | readonly string[];
  /** Base environment (defaults to `process.env`). */
  env?: Readonly<Record<string, string | undefined>>;
  /** Pass `env` unfiltered (for isolated tests). */
  rawEnv?: boolean;
  /** Subscription route: explicit `CLAUDE_CONFIG_DIR`. */
  claudeConfigDir?: string;
  /** Subscription route: optional upstream URL override (for offline tests). */
  upstreamUrl?: string;
  /** Gateway route: loopback Whombat relay URL (default `http://127.0.0.1:47104/ai-gateway/claude`). */
  gatewayBaseUrl?: string;
  /** Gateway route: turn token (default `WHOMBAT_MCP_TOKEN` or `'whombat-pod'`). */
  gatewayToken?: string;
  /** Allow non-`/ai-gateway/claude` loopback paths in isolated tests. */
  allowCustomGatewayPath?: boolean;
  /** Skip the spare-`claude` experiment when only checking gate conditions and fresh timing. */
  skipSpare?: boolean;
  /** Override temp root for scratch files. */
  tmpRoot?: string;
}

export interface GateConditionResult {
  passed: boolean;
  detail: string;
  evidence?: Record<string, unknown>;
}

export interface MetricSummary {
  count: number;
  minMs: number | null;
  medianMs: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  meanMs: number | null;
}

export interface CallTimingSample {
  run: number;
  ok: boolean;
  error?: string;
  toFirstRequestMs: number | null;
  toFirstTokenMs: number | null;
  toFirstTextMs: number | null;
  totalMs: number | null;
  inputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  outputTokens?: number;
}

export interface TimingSuiteResult {
  runs: CallTimingSample[];
  summary: {
    toFirstRequestMs: MetricSummary;
    toFirstTokenMs: MetricSummary;
    toFirstTextMs: MetricSummary;
    totalMs: MetricSummary;
  };
}

export interface SpareExperimentResult {
  skipped: boolean;
  compatible: boolean;
  heldNoLoginUntilUsed: boolean;
  maxSparesPerPod: 1;
  prewarmWaitMs: number;
  runs: CallTimingSample[];
  summary: TimingSuiteResult['summary'];
  savingFirstRequestMs: number | null;
  savingFirstTokenMs: number | null;
  savingFirstTextMs: number | null;
  dropThresholdMs: number;
  keepSpare: boolean;
  recommendation: 'keep' | 'drop' | 'skipped';
  note: string;
}

export interface GateReport {
  passed: boolean;
  route: 'subscription' | 'gateway';
  model: string;
  resolvedModel: string;
  effort: ModelEffort;
  claudeCommand: string;
  claudeVersion: string | null;
  measuredAt: string;
  conditions: {
    historyReplay: GateConditionResult;
    oneCallPerRequest: GateConditionResult;
    stopKillsTree: GateConditionResult;
    extraUsageRefusal: GateConditionResult;
  };
  fresh: TimingSuiteResult;
  spare: SpareExperimentResult;
}

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function summarizeMs(values: readonly (number | null)[]): MetricSummary {
  const nums = values
    .filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    .sort((a, b) => a - b);
  if (nums.length === 0) {
    return { count: 0, minMs: null, medianMs: null, p95Ms: null, maxMs: null, meanMs: null };
  }
  const mid = Math.floor(nums.length / 2);
  const median =
    nums.length % 2 === 1 ? (nums[mid] as number) : ((nums[mid - 1] as number) + (nums[mid] as number)) / 2;
  const p95Idx = Math.min(nums.length - 1, Math.ceil(nums.length * 0.95) - 1);
  const mean = nums.reduce((a, b) => a + b, 0) / nums.length;
  return {
    count: nums.length,
    minMs: round1(nums[0] as number),
    medianMs: round1(median),
    p95Ms: round1(nums[p95Idx] as number),
    maxMs: round1(nums[nums.length - 1] as number),
    meanMs: round1(mean),
  };
}

function summarizeSuite(runs: readonly CallTimingSample[]): TimingSuiteResult['summary'] {
  const ok = runs.filter((r) => r.ok);
  return {
    toFirstRequestMs: summarizeMs(ok.map((r) => r.toFirstRequestMs)),
    toFirstTokenMs: summarizeMs(ok.map((r) => r.toFirstTokenMs)),
    toFirstTextMs: summarizeMs(ok.map((r) => r.toFirstTextMs)),
    totalMs: summarizeMs(ok.map((r) => r.totalMs)),
  };
}

function readVersion(
  resolvedCmd: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string | null {
  try {
    const out = execFileSync(resolvedCmd[0] as string, [...resolvedCmd.slice(1), '--version'], {
      encoding: 'utf8',
      timeout: 5000,
      env: env as NodeJS.ProcessEnv,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\n')[0]?.trim() || null;
  } catch {
    return null;
  }
}

function createTransport(
  options: GateOptions,
  extras: {
    onMetrics?: (m: ClaudeCallMetrics) => void;
    extraUsageStore?: ExtraUsageStore;
    usageProbe?: (
      env: Readonly<Record<string, string>>,
      cmd: readonly string[],
    ) => Promise<{ limits: Record<string, unknown>; reason: null } | { limits: null; reason: string }>;
  } = {},
): ClaudeModelTransport {
  const common = {
    command: options.command,
    env: options.env,
    rawEnv: options.rawEnv,
    timeoutMs: options.timeoutMs ?? 60_000,
    tmpRoot: options.tmpRoot,
    spare: false,
    onMetrics: extras.onMetrics,
  };
  if (options.route === 'gateway') {
    const env = options.env ?? process.env;
    return new ClaudeModelTransport({
      ...common,
      mode: 'gateway',
      gatewayBaseUrl: options.gatewayBaseUrl ?? 'http://127.0.0.1:47104/ai-gateway/claude',
      gatewayToken: options.gatewayToken ?? env.WHOMBAT_MCP_TOKEN ?? 'whombat-pod',
      allowCustomGatewayPath: options.allowCustomGatewayPath,
    });
  }
  return new ClaudeModelTransport({
    ...common,
    mode: 'subscription',
    claudeConfigDir: options.claudeConfigDir,
    telemetry: true,
    extraUsage: { mode: 'stop' },
    extraUsageStore: extras.extraUsageStore,
    usageProbe: extras.usageProbe,
    upstreamUrl: options.upstreamUrl,
  });
}

async function checkHistoryReplay(
  options: GateOptions,
  model: string,
  effort: ModelEffort,
  sharedStore: ExtraUsageStore,
): Promise<{
  condition: GateConditionResult;
  upstreamRequests: number | null;
  blockedRequests: number | null;
}> {
  const nonce = `GATE_${randomBytes(4).toString('hex').toUpperCase()}`;
  const transport = createTransport(options, { extraUsageStore: sharedStore });
  const request: ModelRequest = {
    model,
    effort,
    maxTokens: 64,
    system: 'You are running a diagnostic check. Follow instructions literally and concisely.',
    tools: [
      {
        name: 'lookup_verification_code',
        description: 'Returns a verification code for a key.',
        inputSchema: {
          type: 'object',
          properties: { key: { type: 'string' } },
          required: ['key'],
        },
      },
    ],
    messages: [
      {
        role: 'user',
        content: 'Look up the verification code for key "gate" and reply with only that code.',
      },
      {
        role: 'assistant',
        content: 'Looking up the verification code.',
        toolCalls: [
          {
            id: 'toolu_gate_replay_01',
            name: 'lookup_verification_code',
            input: { key: 'gate' },
          },
        ],
      },
      {
        role: 'tool',
        toolCallId: 'toolu_gate_replay_01',
        content: JSON.stringify({ code: nonce }),
      },
    ],
  };

  try {
    const done = await collectCompletion(transport.stream(request));
    const sawNonce = done.text.includes(nonce);
    const upstreamRequests = done.usage.admission?.upstreamRequests ?? null;
    const blockedRequests = done.usage.admission?.blockedRequests ?? null;
    const passed = sawNonce && done.stopReason === 'end_turn' && upstreamRequests === 1;
    return {
      condition: {
        passed,
        detail: passed
          ? 'Replayed tool call and tool result cleanly; model answered with exact nonce.'
          : sawNonce
            ? `Model answered with nonce but unexpected completion state (stop=${done.stopReason}, upstreamRequests=${String(upstreamRequests)}).`
            : `Replayed nonce ${nonce} was not echoed in reply (${JSON.stringify(done.text.slice(0, 120))}).`,
        evidence: {
          nonce,
          sawNonce,
          stopReason: done.stopReason,
          upstreamRequests,
          blockedRequests,
          replyPreview: done.text.slice(0, 120),
        },
      },
      upstreamRequests,
      blockedRequests,
    };
  } catch (err) {
    return {
      condition: {
        passed: false,
        detail: err instanceof Error ? err.message : String(err),
      },
      upstreamRequests: null,
      blockedRequests: null,
    };
  }
}

async function checkOneCallPerRequest(
  replayUpstreamRequests: number | null,
  replayBlockedRequests: number | null,
): Promise<GateConditionResult> {
  // Also prove directly that AdmissionRelay blocks any second POST on the same gate with HTTP 400.
  let secondDeniedStatus: number | null = null;
  let relayUpstreamCount = 0;
  const httpMod = await import('node:http');
  const peer = httpMod.createServer((_req, res) => {
    relayUpstreamCount += 1;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise<void>((r) => peer.listen(0, '127.0.0.1', r));
  const peerPort = (peer.address() as { port: number }).port;
  const relay = await AdmissionRelay.start({
    upstreamUrl: `http://127.0.0.1:${peerPort}`,
    timeoutMs: 5000,
  });
  try {
    const target = `${relay.url}/v1/messages`;
    const first = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    await first.text();
    const second = await fetch(target, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    secondDeniedStatus = second.status;
    await second.text();
  } finally {
    await relay.close();
    await new Promise<void>((r) => peer.close(() => r()));
  }

  const passed =
    replayUpstreamRequests === 1 &&
    (replayBlockedRequests ?? 0) === 0 &&
    relayUpstreamCount === 1 &&
    secondDeniedStatus === 400;

  return {
    passed,
    detail: passed
      ? 'Live turn used exactly 1 upstream model call and admission relay blocked a second call with HTTP 400.'
      : `Expected 1 upstream call and 400 denial on second call (live=${String(replayUpstreamRequests)}, relayUpstream=${relayUpstreamCount}, secondStatus=${String(secondDeniedStatus)}).`,
    evidence: {
      liveUpstreamRequests: replayUpstreamRequests,
      liveBlockedRequests: replayBlockedRequests,
      relayProbeUpstreamCalls: relayUpstreamCount,
      relayProbeSecondStatus: secondDeniedStatus,
    },
  };
}

async function checkStopKillsTree(
  options: GateOptions,
  model: string,
  effort: ModelEffort,
  sharedStore: ExtraUsageStore,
): Promise<GateConditionResult> {
  let spawnedPid: number | null = null;
  const transport = createTransport(options, {
    extraUsageStore: sharedStore,
    onMetrics: (m) => {
      if (m.childPid !== null) spawnedPid = m.childPid;
    },
  });
  const ac = new AbortController();
  let sawCancelError = false;
  let cancelMs: number | null = null;

  // Include a tool so Claude Code also launches the inert MCP child process in the same tree.
  const request: ModelRequest = {
    model,
    effort,
    maxTokens: 256,
    system: 'Write a very long numbered list from 1 to 200.',
    tools: [
      {
        name: 'noop_check',
        description: 'Diagnostic tool.',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    messages: [{ role: 'user', content: 'Count slowly from 1 to 200, one number per line.' }],
    signal: ac.signal,
  };

  let abortAt = 0;
  // Abort as soon as the first event arrives, or after 150 ms if the process is still starting up.
  const fallbackTimer = setTimeout(() => {
    if (!ac.signal.aborted) {
      abortAt = performance.now();
      ac.abort();
    }
  }, 150);
  fallbackTimer.unref?.();

  try {
    for await (const ev of transport.stream(request)) {
      if (!ac.signal.aborted && ev.type !== 'error') {
        clearTimeout(fallbackTimer);
        abortAt = performance.now();
        ac.abort();
      }
      if (ev.type === 'error' && ev.error.code === 'cancelled') {
        sawCancelError = true;
      }
    }
  } finally {
    clearTimeout(fallbackTimer);
  }
  cancelMs = abortAt > 0 ? round1(performance.now() - abortAt) : null;

  const survivors = spawnedPid !== null ? liveTreePids(spawnedPid).filter((p) => p !== process.pid) : [];
  const passed = sawCancelError && survivors.length === 0;
  return {
    passed,
    detail: passed
      ? 'AbortSignal cancelled the call and left zero surviving child or grandchild processes.'
      : `Cancellation check failed (cancelled=${sawCancelError}, survivors=${JSON.stringify(survivors)}).`,
    evidence: {
      childPid: spawnedPid,
      sawCancelError,
      cancelMs,
      survivingPids: survivors,
    },
  };
}

async function checkExtraUsageRefusal(
  options: GateOptions,
  model: string,
  resolvedCmd: readonly string[],
): Promise<GateConditionResult> {
  if (options.route === 'gateway') {
    // Gateway form: verify no extra-usage check runs, and invalid/mixed config fails closed without fallback.
    let badUrlRefused = false;
    let mixedConfigRefused = false;
    let missingTokenRefused = false;
    try {
      validateGatewayOptions({ gatewayBaseUrl: 'https://api.anthropic.com', gatewayToken: 'tok' });
    } catch (err) {
      badUrlRefused = err instanceof GatewayConfigError;
    }
    try {
      validateGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: 'tok',
        claudeConfigDir: '/etc/nonexistent-personal-home',
      });
    } catch (err) {
      mixedConfigRefused = err instanceof GatewayConfigError;
    }
    try {
      validateGatewayOptions({
        gatewayBaseUrl: 'http://127.0.0.1:47104/ai-gateway/claude',
        gatewayToken: '',
      });
    } catch (err) {
      missingTokenRefused = err instanceof GatewayConfigError;
    }
    const passed = badUrlRefused && mixedConfigRefused && missingTokenRefused;
    return {
      passed,
      detail: passed
        ? 'Gateway route skips personal extra-usage probes and refuses invalid or mixed gateway config without fallback.'
        : 'Gateway fail-closed validation did not reject one or more invalid configurations.',
      evidence: { badUrlRefused, mixedConfigRefused, missingTokenRefused },
    };
  }

  // Subscription (own-plan) route: verify both unknown billing and spilling refuse before spawning.
  let unknownRefused = false;
  let unknownSpawned = false;
  let spillingRefused = false;
  let spillingSpawned = false;
  let spillingResetIso: string | null = null;

  const unknownStore = new ExtraUsageStore();
  const unknownClient = createTransport(options, {
    extraUsageStore: unknownStore,
    onMetrics: () => {
      unknownSpawned = true;
    },
    usageProbe: async () => ({ limits: null, reason: 'simulated unavailable usage check' }),
  });
  try {
    await collectCompletion(unknownClient.stream({ model, messages: [{ role: 'user', content: 'hi' }] }));
  } catch (err) {
    if (
      err instanceof ModelTransportError &&
      err.code === 'extra_usage_unknown' &&
      /could not check whether this Claude account is drawing paid extra usage/i.test(err.message)
    ) {
      unknownRefused = true;
    }
  }

  const futureReset = '2035-01-01T15:00:00Z';
  const spillingStore = new ExtraUsageStore();
  const spillingClient = createTransport(options, {
    extraUsageStore: spillingStore,
    onMetrics: () => {
      spillingSpawned = true;
    },
    usageProbe: async () => ({
      limits: {
        extra_usage: { is_enabled: true },
        limits: [{ kind: 'session', percent: 100, resets_at: futureReset }],
      },
      reason: null,
    }),
  });
  try {
    await collectCompletion(spillingClient.stream({ model, messages: [{ role: 'user', content: 'hi' }] }));
  } catch (err) {
    if (
      err instanceof ModelTransportError &&
      err.code === 'extra_usage_blocked' &&
      err.credentialState === 'quota_exhausted' &&
      err.credentialUntil === futureReset
    ) {
      spillingRefused = true;
      spillingResetIso = err.credentialUntil;
    }
  }

  // Also run a live zero-inference `get_usage` probe against the real subscription login.
  const rawBase = options.env ?? process.env;
  const probeEnv: Record<string, string> = options.rawEnv
    ? Object.fromEntries(
        Object.entries(rawBase).filter((e): e is [string, string] => typeof e[1] === 'string'),
      )
    : cliEnv(rawBase);
  withLoginIdentity(probeEnv, rawBase);
  if (!options.rawEnv) dropApiCredentials(probeEnv);
  applyConfigDir(probeEnv, options.claudeConfigDir);
  const liveProbe = await probeClaudeUsage({
    command: resolvedCmd,
    env: probeEnv,
    exportedEnv: rawBase,
    upstreamUrl: options.upstreamUrl,
    telemetry: true,
    timeoutMs: Math.min(options.timeoutMs ?? 60_000, 15_000),
    tmpRoot: options.tmpRoot,
  });

  const passed =
    unknownRefused && !unknownSpawned && spillingRefused && !spillingSpawned && liveProbe.limits !== null;

  return {
    passed,
    detail: passed
      ? 'Refused before spawn on both unknown billing and extra usage; live get_usage probe succeeded.'
      : `Extra-usage guard check incomplete (unknownRefused=${unknownRefused}, spillingRefused=${spillingRefused}, liveProbeOk=${liveProbe.limits !== null}${liveProbe.reason ? `: ${liveProbe.reason}` : ''}).`,
    evidence: {
      unknownRefused,
      unknownSpawned,
      spillingRefused,
      spillingSpawned,
      spillingResetIso,
      liveProbeOk: liveProbe.limits !== null,
      liveProbeReason: liveProbe.reason,
    },
  };
}

async function measureFreshRuns(
  options: GateOptions,
  model: string,
  effort: ModelEffort,
  runs: number,
  sharedStore: ExtraUsageStore,
): Promise<TimingSuiteResult> {
  const samples: CallTimingSample[] = [];
  for (let run = 1; run <= runs; run++) {
    let captured: ClaudeCallMetrics | null = null;
    const transport = createTransport(options, {
      extraUsageStore: sharedStore,
      onMetrics: (m) => {
        captured = m;
      },
    });
    const t0 = performance.now();
    try {
      const done = await collectCompletion(
        transport.stream({
          model,
          effort,
          maxTokens: 16,
          system: 'Reply concisely.',
          messages: [{ role: 'user', content: `Reply with OK-${run}.` }],
        }),
      );
      const tEnd = performance.now();
      const m = captured as ClaudeCallMetrics | null;
      const base = m?.spawnedAtMs ?? t0;
      samples.push({
        run,
        ok: true,
        toFirstRequestMs: m?.firstRequestAtMs != null ? round1(m.firstRequestAtMs - base) : null,
        toFirstTokenMs: m?.firstTokenAtMs != null ? round1(m.firstTokenAtMs - base) : null,
        toFirstTextMs: m?.firstTextAtMs != null ? round1(m.firstTextAtMs - base) : null,
        totalMs: round1((m?.completedAtMs ?? tEnd) - base),
        inputTokens: done.usage.inputTokens,
        cacheReadTokens: done.usage.cacheReadTokens,
        cacheWriteTokens: done.usage.cacheWriteTokens,
        outputTokens: done.usage.outputTokens,
      });
    } catch (err) {
      samples.push({
        run,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
        toFirstRequestMs: null,
        toFirstTokenMs: null,
        toFirstTextMs: null,
        totalMs: null,
      });
    }
  }
  return { runs: samples, summary: summarizeSuite(samples) };
}

/**
 * Runs one prewarmed spare `claude -p` holding no login state until the turn arrives:
 * - Gateway route: empty private `CLAUDE_CONFIG_DIR` + placeholder token; real turn token is bound
 *   on the local admission relay only when the turn starts.
 * - Subscription route: empty private `CLAUDE_CONFIG_DIR`; symlinks to the owner's sign-in files
 *   are placed into the staging dir (never reading or copying credentials) only when the turn starts.
 */
async function measureSingleSpareRun(
  run: number,
  options: GateOptions,
  resolvedCmd: readonly string[],
  model: string,
  effort: ModelEffort,
  prewarmWaitMs: number,
): Promise<CallTimingSample> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const req: ModelRequest = {
    model,
    effort,
    maxTokens: 16,
    system: 'Reply concisely.',
    messages: [{ role: 'user', content: `Reply with SPARE-${run}.` }],
  };
  const built = buildRequestBody(req);
  const history = prepareHistory(req.system, req.messages, built.names);
  const resolvedModel = nativeModel(model);
  const sessionId = conversationSessionId(history.system, history.frames);

  const rawBase = options.env ?? process.env;
  const env: Record<string, string> = options.rawEnv
    ? Object.fromEntries(
        Object.entries(rawBase).filter((e): e is [string, string] => typeof e[1] === 'string'),
      )
    : cliEnv(rawBase);
  withLoginIdentity(env, rawBase);
  dropApiCredentials(env);
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  delete env.CLAUDE_CODE_EXTRA_BODY;
  delete env.CLAUDE_CODE_EFFORT_LEVEL;

  const stagingConfig = createGatewayConfigDir(options.tmpRoot);
  const reqDir = mkdtempSync(join(options.tmpRoot ?? tmpdir(), 'digger-spare-req-'));

  let upstreamUrl: string;
  let boundGatewayToken: string | null = null;
  let realSubConfigDir: string | null = null;

  if (options.route === 'gateway') {
    const validated = validateGatewayOptions({
      gatewayBaseUrl: options.gatewayBaseUrl ?? 'http://127.0.0.1:47104/ai-gateway/claude',
      gatewayToken: options.gatewayToken ?? rawBase.WHOMBAT_MCP_TOKEN ?? 'whombat-pod',
      allowCustomPath: options.allowCustomGatewayPath,
    });
    upstreamUrl = validated.baseUrl;
    env.CLAUDE_CONFIG_DIR = stagingConfig.path;
    // Placeholder while idle: the real turn token is bound onto the relay only when the turn begins.
    env.ANTHROPIC_AUTH_TOKEN = 'spare-unbound-placeholder';
    applyTrafficPolicy(env, { telemetry: false });
    Object.assign(env, QUIET_TRAFFIC);
  } else {
    const subEnv = { ...env };
    applyConfigDir(subEnv, options.claudeConfigDir);
    realSubConfigDir = configDirForEnv(subEnv);
    upstreamUrl =
      options.upstreamUrl || (options.rawEnv && rawBase.ANTHROPIC_BASE_URL) || 'https://api.anthropic.com';
    // Spare starts with an empty config dir: zero login state while waiting idle.
    env.CLAUDE_CONFIG_DIR = stagingConfig.path;
    applyTrafficPolicy(env, { telemetry: true });
  }

  env.ENABLE_TOOL_SEARCH = 'false';
  env.CLAUDE_CODE_MAX_RETRIES = '0';
  env.DISABLE_AUTO_COMPACT = '1';
  env.DISABLE_COMPACT = '1';
  env.CLAUDE_CODE_TOTAL_TOKENS_REMINDER = 'off';
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = '1';
  env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = '1';
  if (typeof built.body.max_tokens === 'number') {
    env.CLAUDE_CODE_MAX_OUTPUT_TOKENS = String(built.body.max_tokens);
  }

  let firstRequestAt: number | null = null;
  const relay = await AdmissionRelay.start({
    upstreamUrl,
    timeoutMs,
    queried: history.frames[history.frames.length - 1]?.message.content ?? null,
    env,
    onFirstRequest: () => {
      if (firstRequestAt === null) firstRequestAt = performance.now();
    },
    overrideAuthToken: options.route === 'gateway' ? () => boundGatewayToken : undefined,
  });

  let child: ReturnType<typeof spawnProcessGroup> | null = null;
  try {
    env.ANTHROPIC_BASE_URL = relay.url;
    const systemPath = join(reqDir, 'system.md');
    const settingsPath = join(reqDir, 'settings.json');
    writeFileSync(systemPath, history.system, 'utf8');
    writeFileSync(settingsPath, JSON.stringify({ env: { CLAUDE_CODE_EXTRA_BODY: built.encoded } }), 'utf8');

    const args = [
      ...resolvedCmd.slice(1),
      '-p',
      '--model',
      resolvedModel,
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
      '{"mcpServers":{}}',
      ...(built.effort ? ['--effort', built.effort] : []),
      '--session-id',
      sessionId,
    ];

    const cwd = stableWorkdir(options.tmpRoot);
    child = spawnProcessGroup(resolvedCmd[0] as string, args, { cwd, env });
    const proc = child;

    // Wait while the spare warms up (holding no login state).
    await new Promise<void>((resolve) => {
      const t = setTimeout(resolve, prewarmWaitMs);
      t.unref?.();
    });

    if (proc.exitCode !== null || proc.signalCode !== null) {
      return {
        run,
        ok: false,
        error: `Prewarmed spare exited before use (exit=${String(proc.exitCode ?? proc.signalCode)})`,
        toFirstRequestMs: null,
        toFirstTokenMs: null,
        toFirstTextMs: null,
        totalMs: null,
      };
    }

    // Turn arrives: bind login/token right now and start the turn clock.
    const tTurnStart = performance.now();
    if (options.route === 'gateway') {
      boundGatewayToken = (options.gatewayToken ?? rawBase.WHOMBAT_MCP_TOKEN ?? 'whombat-pod').trim();
    } else if (realSubConfigDir && existsSync(realSubConfigDir)) {
      for (const entry of readdirSync(realSubConfigDir)) {
        const dest = join(stagingConfig.path, entry);
        if (!existsSync(dest)) {
          try {
            symlinkSync(join(realSubConfigDir, entry), dest);
          } catch {
            // Ignore race or unlinked entry.
          }
        }
      }
    }

    let firstTokenAt: number | null = null;
    let firstTextAt: number | null = null;
    let completedAt: number | null = null;
    let gotResult = false;
    let gotError: string | null = null;

    const donePromise = new Promise<void>((resolve) => {
      let buf = '';
      const timer = setTimeout(() => {
        gotError = 'Spare Claude timed out';
        resolve();
      }, timeoutMs);
      timer.unref?.();

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        buf += chunk;
        let nl = buf.indexOf('\n');
        while (nl !== -1) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (line.startsWith('{')) {
            try {
              const ev = JSON.parse(line) as Record<string, unknown>;
              if (ev.type === 'stream_event' && typeof ev.event === 'object' && ev.event !== null) {
                const inner = ev.event as Record<string, unknown>;
                if (firstTokenAt === null && inner.type !== 'ping') firstTokenAt = performance.now();
                const delta = inner.delta as Record<string, unknown> | undefined;
                if (
                  firstTextAt === null &&
                  delta?.type === 'text_delta' &&
                  typeof delta.text === 'string' &&
                  delta.text.length > 0
                ) {
                  firstTextAt = performance.now();
                }
              } else if (ev.type === 'assistant' && ev.error) {
                gotError = `Spare native error: ${String(ev.error)}`;
              } else if (ev.type === 'result') {
                gotResult = true;
                // Claude Code ends with a result even when it never reached the model ("Not logged in"…).
                if (ev.is_error === true && gotError === null) {
                  gotError = `Spare result error: ${String(ev.result ?? ev.subtype ?? 'unknown')}`;
                }
                completedAt = performance.now();
                clearTimeout(timer);
                resolve();
                return;
              }
            } catch {
              // Ignore non-JSON lines.
            }
          }
          nl = buf.indexOf('\n');
        }
      });
      proc.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
    });

    const frame = history.frames[0];
    proc.stdin.write(`${JSON.stringify(frame)}\n`);
    proc.stdin.end();
    await donePromise;

    // A spare run counts only when its request reached the model through the relay and came back whole.
    const ok = gotResult && gotError === null && relay.used && relay.status === 200 && relay.capture.complete;
    const rawUsage = (relay.used ? relay.capture.message?.usage : null) as Record<string, unknown> | null;
    const uncached = typeof rawUsage?.input_tokens === 'number' ? rawUsage.input_tokens : undefined;
    const cacheRead =
      typeof rawUsage?.cache_read_input_tokens === 'number' ? rawUsage.cache_read_input_tokens : undefined;
    const cacheWrite =
      typeof rawUsage?.cache_creation_input_tokens === 'number'
        ? rawUsage.cache_creation_input_tokens
        : undefined;
    const output = typeof rawUsage?.output_tokens === 'number' ? rawUsage.output_tokens : undefined;

    return {
      run,
      ok,
      ...(ok
        ? {}
        : {
            error:
              gotError ??
              (relay.status && relay.status !== 200
                ? `upstream status ${relay.status}`
                : 'Spare run did not complete cleanly'),
          }),
      toFirstRequestMs: firstRequestAt !== null ? round1(firstRequestAt - tTurnStart) : null,
      toFirstTokenMs: firstTokenAt !== null ? round1(firstTokenAt - tTurnStart) : null,
      toFirstTextMs: firstTextAt !== null ? round1(firstTextAt - tTurnStart) : null,
      totalMs: completedAt !== null ? round1(completedAt - tTurnStart) : null,
      ...(uncached !== undefined ? { inputTokens: uncached + (cacheRead ?? 0) + (cacheWrite ?? 0) } : {}),
      ...(cacheRead !== undefined ? { cacheReadTokens: cacheRead } : {}),
      ...(cacheWrite !== undefined ? { cacheWriteTokens: cacheWrite } : {}),
      ...(output !== undefined ? { outputTokens: output } : {}),
    };
  } finally {
    if (child) await killProcessTree(child, { graceMs: 0, hardWaitMs: 1500 });
    await relay.close();
    stagingConfig.cleanup();
    try {
      rmSync(reqDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

/** Runs all four gate checks, fresh per-call measurements, and the spare-`claude` experiment. */
export async function runClaudeGate(options: GateOptions): Promise<GateReport> {
  const model = options.model ?? 'sonnet';
  const effort: ModelEffort = options.effort ?? 'low';
  const runs = Math.max(1, options.runs ?? 3);
  const prewarmWaitMs = Math.max(0, options.prewarmWaitMs ?? 500);
  const env = options.env ?? process.env;
  const resolvedCmd = await resolveClaudeBinary(options.command, env);

  if (!resolvedCmd) {
    throw new Error('Claude Code binary not found; install it or pass --claude-bin / WHOMBAT_CLAUDE_PATH.');
  }

  const resolvedModel = nativeModel(model);
  const claudeVersion = readVersion(resolvedCmd, env);
  const sharedStore = new ExtraUsageStore();

  const replayResult = await checkHistoryReplay(options, model, effort, sharedStore);
  const oneCallResult = await checkOneCallPerRequest(
    replayResult.upstreamRequests,
    replayResult.blockedRequests,
  );
  const stopResult = await checkStopKillsTree(options, model, effort, sharedStore);
  const extraUsageResult = await checkExtraUsageRefusal(options, model, resolvedCmd);

  const fresh = await measureFreshRuns(options, model, effort, runs, sharedStore);

  let spare: SpareExperimentResult;
  if (options.skipSpare) {
    spare = {
      skipped: true,
      compatible: false,
      heldNoLoginUntilUsed: true,
      maxSparesPerPod: 1,
      prewarmWaitMs,
      runs: [],
      summary: summarizeSuite([]),
      savingFirstRequestMs: null,
      savingFirstTokenMs: null,
      savingFirstTextMs: null,
      dropThresholdMs: SPARE_DROP_THRESHOLD_MS,
      keepSpare: false,
      recommendation: 'skipped',
      note: 'Spare-claude experiment skipped via --skip-spare.',
    };
  } else {
    const spareRuns: CallTimingSample[] = [];
    for (let i = 1; i <= runs; i++) {
      spareRuns.push(await measureSingleSpareRun(i, options, resolvedCmd, model, effort, prewarmWaitMs));
    }
    const spareSummary = summarizeSuite(spareRuns);
    const compatible = spareRuns.some((r) => r.ok);
    const saving = (a: number | null, b: number | null): number | null =>
      a !== null && b !== null ? round1(a - b) : null;
    const savingFirstRequestMs = saving(
      fresh.summary.toFirstRequestMs.medianMs,
      spareSummary.toFirstRequestMs.medianMs,
    );
    const savingFirstTokenMs = saving(
      fresh.summary.toFirstTokenMs.medianMs,
      spareSummary.toFirstTokenMs.medianMs,
    );
    const savingFirstTextMs = saving(
      fresh.summary.toFirstTextMs.medianMs,
      spareSummary.toFirstTextMs.medianMs,
    );
    const keepSpare =
      compatible && savingFirstTextMs !== null && savingFirstTextMs >= SPARE_DROP_THRESHOLD_MS;

    spare = {
      skipped: false,
      compatible,
      heldNoLoginUntilUsed: true,
      maxSparesPerPod: 1,
      prewarmWaitMs,
      runs: spareRuns,
      summary: spareSummary,
      savingFirstRequestMs,
      savingFirstTokenMs,
      savingFirstTextMs,
      dropThresholdMs: SPARE_DROP_THRESHOLD_MS,
      keepSpare,
      recommendation: keepSpare ? 'keep' : 'drop',
      note: !compatible
        ? 'Prewarmed spare without login state at spawn did not complete cleanly; drop spare.'
        : keepSpare
          ? `Prewarmed spare saved ${savingFirstTextMs} ms median to first text (>= ${SPARE_DROP_THRESHOLD_MS} ms threshold). Note: Claude Code reads --system-prompt-file, --settings, --model, --effort, and --session-id at spawn, so a spare helps subsequent calls that share those flags.`
          : `Prewarmed spare saved ${String(savingFirstTextMs)} ms median to first text (under ${SPARE_DROP_THRESHOLD_MS} ms threshold); drop spare per plan.`,
    };
  }

  const passed =
    replayResult.condition.passed && oneCallResult.passed && stopResult.passed && extraUsageResult.passed;

  return {
    passed,
    route: options.route,
    model,
    resolvedModel,
    effort,
    claudeCommand: resolvedCmd.join(' '),
    claudeVersion,
    measuredAt: new Date().toISOString(),
    conditions: {
      historyReplay: replayResult.condition,
      oneCallPerRequest: oneCallResult,
      stopKillsTree: stopResult,
      extraUsageRefusal: extraUsageResult,
    },
    fresh,
    spare,
  };
}
