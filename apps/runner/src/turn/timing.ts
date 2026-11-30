/**
 * Per-turn timing and pod-memory measurement (`turn.timing`): records every turn's phases as offsets from
 * Send (`DispatchContext.trigger.createdAt`) and from Claim, combines runner-observed events with
 * engine-reported `timing` events (first and further model requests), samples pod cgroup memory while the
 * turn runs, and logs one structured `turn.timing` line when the turn ends.
 */
import { type SandboxSession, TIMING_PHASES, type TurnEvent, type TurnUsage } from '@whombat/agent-runtime';
import {
  type AgentEngine,
  DEFAULT_AGENT_ENGINE,
  type DispatchContext,
  engineOfSessionId,
  MCP_POSTING_TOOLS,
  type McpToolName,
  type RunnerLease,
} from '@whombat/core';
import type { PodTurn } from '../pods';
import type { ProviderRegistry } from '../registry';
import type { TurnDeps } from './deps';
import type { TurnOutcome } from './finish';
import { type MemorySummary, PodMemorySampler } from './memory';
import type { ReadyTurn } from './prepare';

/** Log message tag for the structured per-turn timing line (matches `reply.shape`). */
export const TURN_TIMING_EVENT = 'turn.timing';

export type TurnRouteForm = 'subscription' | 'gateway' | 'api_key' | 'local' | 'scripted';
export type TurnPodMode = 'warm' | 'opened' | 'none';

export interface PhaseOffsets {
  claim: number | null;
  ready: number | null;
  firstModelRequest: number | null;
  firstVisibleText: number | null;
  final: number | null;
}

export interface ModelCallTiming {
  startFromSendMs: number | null;
  startFromClaimMs: number;
  endFromSendMs: number | null;
  endFromClaimMs: number | null;
  /**
   * Engine overhead before this model call (ms): null for the first call (covered by
   * `fromClaim.firstModelRequest`); for further calls, time from the previous round's last tool result
   * (or previous model response when no tools ran) to this call's request start.
   */
  overheadMs: number | null;
  /** True when this call used a prewarmed spare `claude` process, false when spawned fresh; omitted for Hermes and other routes. */
  usedSpare?: boolean;
}

export interface ToolTiming {
  name: string;
  id?: string;
  startFromSendMs: number | null;
  startFromClaimMs: number;
  endFromSendMs: number | null;
  endFromClaimMs: number | null;
  durationMs: number | null;
  ok: boolean | null;
}

export interface UsageTiming {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  /** Fraction of `inputTokens` read from the prompt cache, or null when not reported / zero input. */
  cacheReadRatio: number | null;
  costUsd?: number;
}

export interface TurnTimingRecord {
  v: 1;
  dispatchId: string;
  trigger: string;
  outcome: TurnOutcome['outcome'];
  engine: AgentEngine;
  provider: string;
  route: TurnRouteForm;
  model: string | null;
  pod: TurnPodMode;
  /** True when the turn waited behind another turn, pod boot, restart, quiesce, or per-pod setup lock. */
  waited: boolean;
  attempt: number;
  resumed: boolean;
  sendAtMs: number | null;
  claimAtMs: number;
  fromSend: PhaseOffsets;
  fromClaim: PhaseOffsets;
  modelCalls: ModelCallTiming[];
  tools: ToolTiming[];
  memory: MemorySummary | null;
  usage: UsageTiming | null;
}

interface RawToolCall {
  name: string;
  id?: string;
  startAtMs: number;
  endAtMs: number | null;
  ok: boolean | null;
}

interface RawModelCall {
  startAtMs: number;
  endAtMs: number | null;
  usedSpare?: boolean;
}

function offsetFrom(atMs: number | null, baseMs: number | null): number | null {
  if (atMs === null || baseMs === null) return null;
  return Math.round(atMs - baseMs);
}

function parseSendAtMs(ctx: DispatchContext): number | null {
  const createdAt = ctx.trigger?.createdAt;
  if (!createdAt) return null;
  const parsed = Date.parse(createdAt);
  return Number.isFinite(parsed) ? parsed : null;
}

function defaultRouteForm(ctx: DispatchContext): TurnRouteForm {
  if (ctx.agent.runtime.provider === 'local') return 'local';
  if (ctx.gateway) return 'gateway';
  if (ctx.credential?.authMode === 'api_key') return 'api_key';
  return 'subscription';
}

function formatUsage(usage: TurnUsage | undefined): UsageTiming | null {
  if (!usage) return null;
  const whole = (n: number | undefined): number | null =>
    typeof n === 'number' && Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
  const inputTokens = whole(usage.inputTokens) ?? 0;
  const outputTokens = whole(usage.outputTokens) ?? 0;
  const cacheReadTokens = whole(usage.cacheReadTokens);
  const cacheWriteTokens = whole(usage.cacheWriteTokens);
  const cacheReadRatio =
    cacheReadTokens !== null && inputTokens > 0
      ? Math.round((cacheReadTokens / inputTokens) * 10_000) / 10_000
      : null;
  return {
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    cacheReadRatio,
    ...(typeof usage.costUsd === 'number' && Number.isFinite(usage.costUsd) && usage.costUsd >= 0
      ? { costUsd: usage.costUsd }
      : {}),
  };
}

export interface TurnTimingOptions {
  lease?: RunnerLease;
  now?: () => number;
  log?: TurnDeps['log'];
  memorySampleMs?: number;
}

export class TurnTiming {
  readonly #ctx: DispatchContext;
  readonly #now: () => number;
  readonly #log: TurnDeps['log'] | undefined;
  readonly #memorySampleMs: number | undefined;
  readonly #sendAtMs: number | null;
  readonly #claimAtMs: number;
  readonly #attempt: number;
  #engine: AgentEngine;
  #route: TurnRouteForm;
  #model: string | null;
  #pod: TurnPodMode = 'none';
  #waited = false;
  #resumed = false;
  #readyAtMs: number | null = null;
  #readyFromEngine = false;
  #firstModelRequestAtMs: number | null = null;
  #firstVisibleTextAtMs: number | null = null;
  #finalAtMs: number | null = null;
  #usage: TurnUsage | undefined;
  readonly #modelCalls: RawModelCall[] = [];
  readonly #tools: RawToolCall[] = [];
  #sampler: PodMemorySampler | null = null;
  #memory: MemorySummary | null = null;
  #logged = false;

  constructor(ctx: DispatchContext, options: TurnTimingOptions = {}) {
    this.#ctx = ctx;
    this.#now = options.now ?? Date.now;
    this.#log = options.log;
    this.#memorySampleMs = options.memorySampleMs;
    this.#sendAtMs = parseSendAtMs(ctx);
    this.#claimAtMs = this.#now();
    this.#attempt = options.lease?.attempt ?? Math.max(1, ctx.dispatch.attempts ?? 1);
    this.#engine =
      ctx.dispatch.engine ?? engineOfSessionId(ctx.dispatch.providerSessionId) ?? DEFAULT_AGENT_ENGINE;
    this.#route = defaultRouteForm(ctx);
    this.#model = ctx.agent.runtime.model ?? null;
  }

  /** Records pod warm/opened/waited state and begins sampling the pod's cgroup memory. */
  attachPod(pod: Pick<PodTurn, 'opened' | 'waited' | 'cgroupPath'>): void {
    this.#pod = pod.opened ? 'opened' : 'warm';
    if (pod.waited) this.#waited = true;
    this.#startMemory(pod.cgroupPath, pod.opened);
  }

  /** Begins sampling a non-pod task sandbox's cgroup memory when available. */
  attachSandbox(sandbox: Pick<SandboxSession, 'cgroupPath'>): void {
    this.#startMemory(sandbox.cgroupPath(), true);
  }

  #startMemory(cgroupPath: string | null, opened: boolean): void {
    if (!cgroupPath || this.#sampler) return;
    this.#sampler = new PodMemorySampler(cgroupPath, {
      opened,
      ...(this.#memorySampleMs !== undefined ? { intervalMs: this.#memorySampleMs } : {}),
    });
    this.#sampler.start();
  }

  /** Takes one immediate memory sample when a sampler is active (useful for deterministic tests). */
  async sampleMemory(): Promise<void> {
    await this.#sampler?.sample();
  }

  /** Stops the cgroup memory sampler and captures the final reading before the pod/sandbox is released. */
  async stopMemory(): Promise<MemorySummary | null> {
    if (!this.#sampler) return this.#memory;
    const sampler = this.#sampler;
    this.#sampler = null;
    this.#memory = await sampler.stop();
    return this.#memory;
  }

  /** Records the resolved route form, model, engine, and resume state once `prepareTurn` finishes. */
  onPrepared(
    ready: Pick<ReadyTurn, 'provider' | 'input' | 'viaGateway' | 'credential'>,
    registry?: Pick<ProviderRegistry, 'hermesScripted'>,
  ): void {
    const providerEngine = (ready.provider as { engine?: AgentEngine }).engine;
    if (providerEngine && !this.#ctx.dispatch.engine) this.#engine = providerEngine;
    if (ready.provider.kind === 'local') this.#route = 'local';
    else if (ready.viaGateway || ready.input.gateway) this.#route = 'gateway';
    else if (ready.credential?.authMode === 'api_key') this.#route = 'api_key';
    else if (registry?.hermesScripted?.() && !ready.credential) this.#route = 'scripted';
    else this.#route = 'subscription';
    if (ready.input.model?.trim()) this.#model = ready.input.model.trim();
    this.#resumed = Boolean(ready.input.resumeSessionId);
  }

  /** Updates the effective model (for example after a refused-model fallback). */
  setModel(model: string | null): void {
    if (model?.trim()) this.#model = model.trim();
  }

  /** Marks the moment the first visible text reached the person (streaming chunk or visible post). */
  markVisibleText(atMs: number = this.#now()): void {
    if (this.#firstVisibleTextAtMs === null) this.#firstVisibleTextAtMs = atMs;
  }

  /** Observes one `TurnEvent` from either engine (Hermes or Digger). */
  observe(ev: TurnEvent): void {
    const at = this.#now();
    switch (ev.type) {
      case 'session': {
        const inferred = engineOfSessionId(ev.sessionId);
        if (inferred === 'digger' && !this.#ctx.dispatch.engine) this.#engine = 'digger';
        if (this.#readyAtMs === null) this.#readyAtMs = at;
        break;
      }
      case 'timing':
        this.#observeTiming(ev.phase, ev.atMs, ev.usedSpare);
        break;
      case 'text_delta':
        if (ev.text.trim().length > 0) this.markVisibleText(at);
        break;
      case 'tool_call':
        this.#tools.push({
          name: ev.name,
          ...(ev.id ? { id: ev.id } : {}),
          startAtMs: at,
          endAtMs: null,
          ok: null,
        });
        break;
      case 'tool_result': {
        const entry = this.#findOpenTool(ev.name, ev.id);
        if (entry) {
          entry.endAtMs = at;
          entry.ok = ev.ok;
        }
        const status = ev.outcome?.structured?.status;
        if (
          ev.ok &&
          MCP_POSTING_TOOLS.has(ev.name as McpToolName) &&
          (status === undefined || status === 'ok')
        ) {
          this.markVisibleText(at);
        }
        break;
      }
      case 'final':
        this.#finalAtMs = at;
        if (ev.usage) this.#usage = ev.usage;
        break;
      default:
        break;
    }
  }

  #observeTiming(phase: string, rawAtMs: number, usedSpare?: boolean): void {
    if (!Number.isFinite(rawAtMs)) return;
    const atMs = Math.round(rawAtMs);
    switch (phase) {
      case TIMING_PHASES.ready:
        if (!this.#readyFromEngine) {
          this.#readyAtMs = atMs;
          this.#readyFromEngine = true;
        }
        break;
      case TIMING_PHASES.firstModelRequest:
        if (this.#firstModelRequestAtMs === null || atMs < this.#firstModelRequestAtMs) {
          this.#firstModelRequestAtMs = atMs;
        }
        this.#modelCalls.push({
          startAtMs: atMs,
          endAtMs: null,
          ...(usedSpare !== undefined ? { usedSpare } : {}),
        });
        break;
      case TIMING_PHASES.modelRequest:
        if (this.#firstModelRequestAtMs === null || atMs < this.#firstModelRequestAtMs) {
          this.#firstModelRequestAtMs = atMs;
        }
        this.#modelCalls.push({
          startAtMs: atMs,
          endAtMs: null,
          ...(usedSpare !== undefined ? { usedSpare } : {}),
        });
        break;
      case TIMING_PHASES.modelResponse: {
        const open = this.#modelCalls.findLast((c) => c.endAtMs === null);
        if (open) {
          open.endAtMs = atMs;
          if (usedSpare !== undefined) open.usedSpare = usedSpare;
        }
        break;
      }
      case TIMING_PHASES.waitedSetup:
        this.#waited = true;
        break;
      default:
        break;
    }
  }

  #findOpenTool(name: string, id: string | undefined): RawToolCall | undefined {
    if (id) {
      const byId = this.#tools.find((t) => t.id === id && t.endAtMs === null);
      if (byId) return byId;
    }
    return this.#tools.find((t) => t.name === name && t.endAtMs === null);
  }

  /** Builds the complete structured timing record for the turn. */
  snapshot(
    outcome: TurnOutcome['outcome'],
    final: { usage?: TurnUsage; model?: string | null } = {},
  ): TurnTimingRecord {
    const finalAt = this.#finalAtMs ?? this.#now();
    const model = final.model?.trim() || this.#model;
    const send = this.#sendAtMs;
    const claim = this.#claimAtMs;
    const sortedCalls = [...this.#modelCalls].sort((a, b) => a.startAtMs - b.startAtMs);
    const modelCalls: ModelCallTiming[] = sortedCalls.map((call, index) => {
      let overheadMs: number | null = null;
      if (index > 0) {
        const prev = sortedCalls[index - 1] as RawModelCall;
        const roundToolEnds = this.#tools
          .filter((t) => t.startAtMs >= prev.startAtMs && t.startAtMs < call.startAtMs && t.endAtMs !== null)
          .map((t) => t.endAtMs as number);
        if (roundToolEnds.length > 0) {
          overheadMs = Math.max(0, Math.round(call.startAtMs - Math.max(...roundToolEnds)));
        } else if (prev.endAtMs !== null) {
          overheadMs = Math.max(0, Math.round(call.startAtMs - prev.endAtMs));
        }
      }
      return {
        startFromSendMs: offsetFrom(call.startAtMs, send),
        startFromClaimMs: Math.round(call.startAtMs - claim),
        endFromSendMs: offsetFrom(call.endAtMs, send),
        endFromClaimMs: offsetFrom(call.endAtMs, claim),
        overheadMs,
        ...(call.usedSpare !== undefined ? { usedSpare: call.usedSpare } : {}),
      };
    });
    const tools: ToolTiming[] = this.#tools.map((t) => ({
      name: t.name,
      ...(t.id ? { id: t.id } : {}),
      startFromSendMs: offsetFrom(t.startAtMs, send),
      startFromClaimMs: Math.round(t.startAtMs - claim),
      endFromSendMs: offsetFrom(t.endAtMs, send),
      endFromClaimMs: offsetFrom(t.endAtMs, claim),
      durationMs: t.endAtMs !== null ? Math.max(0, Math.round(t.endAtMs - t.startAtMs)) : null,
      ok: t.ok,
    }));
    const phases = (base: number | null): PhaseOffsets => ({
      claim: offsetFrom(claim, base),
      ready: offsetFrom(this.#readyAtMs, base),
      firstModelRequest: offsetFrom(this.#firstModelRequestAtMs, base),
      firstVisibleText: offsetFrom(this.#firstVisibleTextAtMs, base),
      final: offsetFrom(finalAt, base),
    });
    return {
      v: 1,
      dispatchId: this.#ctx.dispatch.id,
      trigger: this.#ctx.dispatch.trigger,
      outcome,
      engine: this.#engine,
      provider: this.#ctx.agent.runtime.provider,
      route: this.#route,
      model,
      pod: this.#pod,
      waited: this.#waited,
      attempt: this.#attempt,
      resumed: this.#resumed,
      sendAtMs: send,
      claimAtMs: claim,
      fromSend: phases(send),
      fromClaim: phases(claim),
      modelCalls,
      tools,
      memory: this.#memory,
      usage: formatUsage(final.usage ?? this.#usage),
    };
  }

  /** Emits the one structured `turn.timing` log line for this turn (idempotent). */
  log(
    outcome: TurnOutcome['outcome'],
    final: { usage?: TurnUsage; model?: string | null } = {},
  ): TurnTimingRecord {
    const record = this.snapshot(outcome, final);
    if (!this.#logged) {
      this.#logged = true;
      this.#log?.('info', TURN_TIMING_EVENT, record as unknown as Record<string, unknown>);
    }
    return record;
  }
}
