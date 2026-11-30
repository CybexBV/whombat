/**
 * `DiggerProvider` (docs/digger/plan.md): implements `AgentProvider` over the JSON-lines connection to the warm
 * Digger engine inside the person's pod.
 *
 * Maps `TurnInput` into data-only `turn.start` wire messages, negotiates `hello` / `ready`, streams `turn.event`
 * messages back as `TurnEvent`s, wires `input.steering` to `turn.steer`, `signal` to `turn.cancel`, and `turn.ask`
 * to `input.askPerson` → `turn.ask_answer`. Always closes the connection on exit so the pod immediately revokes the
 * attempt's commands, logins and AI-gateway bindings.
 */
import {
  DIGGER_ENV_KEY_MAX,
  DIGGER_ENV_MAX,
  DIGGER_ENV_VALUE_MAX,
  DIGGER_PROTOCOL_VERSION,
  type DiggerRoute,
  type DiggerServerMessage,
  type DiggerTurnStart,
  isDiggerSessionId,
  parseDiggerServerLine,
} from '@whombat/core';
import type {
  AgentProvider,
  Availability,
  PodDiggerConnection,
  PodNeeds,
  ProviderCapabilities,
  ToolAsk,
  ToolAskAnswer,
  TurnEvent,
  TurnInput,
  TurnSteer,
} from '../contract';
import { personPodNeeds } from '../hermes/pod-needs';
import { hermesPolicy } from '../hermes/policy';
import { hermesBin, hermesPersonProfile, hermesRoot } from '../hermes/profile';
import { turnSearchKey } from '../hermes/provider';
import { disabledSkills, hermesSkillsDir } from '../hermes/skills';
import type { ProviderKind } from '../index';
import { turnEffortOf } from '../models/effort';
import { isOutsideTurn } from '../outside';
import { notesMd, soulMd, whombatMd } from '../persona/prompt';
import { replyLanguageOf } from '../persona/voices';
import { AsyncQueue } from '../support/async-queue';
import { errorMessage } from '../support/errors';
import { resolveDiggerPodConfig } from './entry';
import { attachDiggerLineReader, sendDiggerClientMessage } from './framing';

export const DIGGER_LABEL = 'Digger';
const NOBODY_ASKED = 'Nobody could be asked about this here, so it didn’t happen.';

export interface DiggerProviderOptions {
  kind: ProviderKind;
  env?: NodeJS.ProcessEnv;
  /** Hermes executable path so `podNeeds` matches `HermesProvider`'s pod shape exactly. */
  hermesBin?: string;
  /** Profile root (`WHOMBAT_HERMES_ROOT`), shared with `HermesProvider`. */
  root?: string;
  /** Direct connection override for tests running against `DiggerServer` in-process. */
  connect?: (cwd: string, signal?: AbortSignal) => Promise<PodDiggerConnection>;
  /** Maximum time to wait for `ready` after sending `hello` (default 15 s). */
  handshakeTimeoutMs?: number;
  /** Maximum time to wait for `turn.done` after sending `turn.cancel` before closing the socket (default 5 s). */
  cancelGraceMs?: number;
  log?: (message: string) => void;
}

function boundedTurnEnv(raw: Record<string, string> | undefined): Record<string, string> | undefined {
  if (!raw) return undefined;
  const out: Record<string, string> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw)) {
    if (!key || key.length > DIGGER_ENV_KEY_MAX || typeof value !== 'string') continue;
    out[key] = value.slice(0, DIGGER_ENV_VALUE_MAX);
    count += 1;
    if (count >= DIGGER_ENV_MAX) break;
  }
  return count > 0 ? out : undefined;
}

function diggerRouteOf(input: TurnInput, attemptRef: string): DiggerRoute {
  if (input.gateway) {
    return {
      kind: 'gateway',
      name: input.gateway.name,
      baseUrl: input.gateway.baseUrl,
      home: input.gateway.home,
      credentialRef: attemptRef,
    };
  }
  const home =
    input.credential?.env?.CLAUDE_CONFIG_DIR ?? input.credential?.home ?? input.host?.credentialHome;
  if (home) {
    const mode = input.credential?.authMode;
    return {
      kind: 'own_plan',
      credentialHome: home,
      ...(mode === 'subscription_cli' || mode === 'api_key' ? { authMode: mode } : {}),
    };
  }
  return { kind: 'none' };
}

export class DiggerProvider implements AgentProvider {
  readonly kind: ProviderKind;
  readonly label = DIGGER_LABEL;
  readonly engine = 'digger' as const;
  readonly #options: DiggerProviderOptions;

  constructor(options: DiggerProviderOptions) {
    this.#options = options;
    this.kind = options.kind;
  }

  #env(): NodeJS.ProcessEnv {
    return this.#options.env ?? process.env;
  }

  #root(): string {
    return this.#options.root ?? hermesRoot(this.#env());
  }

  #hermesBin(): string {
    return this.#options.hermesBin ?? hermesBin(this.#env());
  }

  capabilities(): ProviderCapabilities {
    return {
      images: false,
      documents: false,
      sessionResume: true,
      cancel: true,
      usage: true,
      steering: true,
    };
  }

  async available(): Promise<Availability> {
    if (this.#options.connect) return { ok: true, version: 'Digger (direct)' };
    const cfg = resolveDiggerPodConfig(this.#env());
    if (!cfg) {
      return { ok: false, kind: 'missing', reason: 'Digger isn’t installed on this Whombat.' };
    }
    return { ok: true, version: `Digger (${cfg.entry})` };
  }

  /** Shares the exact same person pod shape as `HermesProvider` so switching engines never restarts the pod. */
  async podNeeds(input: TurnInput): Promise<PodNeeds | null> {
    return personPodNeeds({ root: this.#root(), bin: this.#hermesBin(), env: this.#env() }, input);
  }

  /** Builds the data-only `turn.start` wire payload from a runner `TurnInput`. */
  async buildTurnStart(input: TurnInput, attemptRef: string): Promise<DiggerTurnStart> {
    const ctx = input.context;
    const outside = isOutsideTurn(ctx);
    const profile = hermesPersonProfile(this.#root());
    const vaultServers = outside ? [] : (input.vaultMcpServers ?? []);
    const privateDirs = [
      ...(input.credential?.home ? [input.credential.home] : []),
      ...(input.host?.credentialHome ? [input.host.credentialHome] : []),
      ...(input.gateway?.home ? [input.gateway.home] : []),
    ];
    const policy = hermesPolicy(ctx, {
      ...(input.replyOnly ? { replyOnly: true } : {}),
      ...(privateDirs.length ? { privateDirs } : {}),
      pod: {
        browser: Boolean(input.browser),
        vault: vaultServers.map((s) => ({ name: s.name, tools: s.tools })),
      },
    });
    const notes = notesMd(ctx);
    const disabled = await disabledSkills(hermesSkillsDir(profile)).catch(() => [] as string[]);
    const env = boundedTurnEnv(input.host?.env);
    return {
      type: 'turn.start',
      dispatchId: ctx.dispatch.id,
      attempt: Math.max(1, ctx.dispatch.attempts ?? 1),
      resumeSessionId: isDiggerSessionId(input.resumeSessionId) ? input.resumeSessionId : null,
      ...(input.freshIfSessionGone !== undefined ? { freshIfSessionGone: input.freshIfSessionGone } : {}),
      ...(input.replyOnly !== undefined ? { replyOnly: input.replyOnly } : {}),
      prompt: input.prompt,
      attachments: (input.attachments ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        mediaType: a.mediaType,
        size: a.size,
        kind: a.kind,
        path: a.path,
      })),
      model: input.model?.trim() || null,
      effort: turnEffortOf(input),
      fast: input.fast ?? null,
      cwd: input.cwd,
      sandbox: input.sandbox,
      network: input.network,
      mcp: { url: input.mcp.url, token: input.mcp.token },
      ...(vaultServers.length ? { vaultMcpServers: vaultServers } : {}),
      policy,
      persona: {
        soul: soulMd(ctx),
        whombat: whombatMd(ctx),
        ...(notes ? { notes } : {}),
      },
      replyLanguage: replyLanguageOf(ctx),
      braveApiKey: turnSearchKey(input, { outside, pod: Boolean(input.pod) }),
      disabledSkills: disabled,
      route: diggerRouteOf(input, attemptRef),
      attemptRef,
      ...(env ? { env } : {}),
    };
  }

  async *runTurn(input: TurnInput, signal: AbortSignal): AsyncGenerator<TurnEvent> {
    if (signal.aborted) return;
    const podConnect = input.pod?.connect;
    const connectFn = podConnect
      ? (cwd: string, sig?: AbortSignal) => podConnect(cwd, sig)
      : this.#options.connect;
    if (!connectFn) {
      yield {
        type: 'error',
        message: 'Digger needs a pod connection to run this turn.',
        retryable: false,
      };
      return;
    }

    let conn: PodDiggerConnection | null = null;
    try {
      conn = await connectFn(input.cwd, signal);
    } catch (err) {
      if (signal.aborted) return;
      yield {
        type: 'error',
        message: `Couldn’t connect to Digger (${errorMessage(err)}).`,
        retryable: true,
      };
      return;
    }

    const activeConn = conn;
    const dispatchId = input.context.dispatch.id;
    const events = new AsyncQueue<TurnEvent>();
    const asking = new Set<AbortController>();
    let finished = false;
    let handshaken = false;
    let sawErrorEvent = false;
    let cancelTimer: NodeJS.Timeout | null = null;
    let handshakeTimer: NodeJS.Timeout | null = null;
    let detach: (() => void) | null = null;

    const finish = (event?: TurnEvent) => {
      if (finished) return;
      finished = true;
      if (handshakeTimer) clearTimeout(handshakeTimer);
      if (cancelTimer) clearTimeout(cancelTimer);
      handshakeTimer = null;
      cancelTimer = null;
      for (const c of asking) c.abort();
      asking.clear();
      if (event) events.push(event);
      events.close();
    };

    const startPayload = await this.buildTurnStart(input, activeConn.attemptRef).catch((err: unknown) => {
      finish({
        type: 'error',
        message: `Couldn’t prepare Digger turn (${errorMessage(err)}).`,
        retryable: false,
      });
      return null;
    });
    if (!startPayload) {
      activeConn.close();
      for await (const ev of events) yield ev;
      return;
    }

    const handleAsk = async (msg: Extract<DiggerServerMessage, { type: 'turn.ask' }>) => {
      const ask: ToolAsk = {
        keyId: msg.keyId,
        tool: msg.tool,
        detail: msg.detail,
        id: msg.askId,
      };
      let answer: ToolAskAnswer;
      if (!input.askPerson) {
        answer = { allow: false, reason: 'nobody can be asked in this turn', message: NOBODY_ASKED };
      } else {
        const controller = new AbortController();
        asking.add(controller);
        try {
          answer = await input.askPerson(ask, controller.signal);
        } catch (err) {
          answer = { allow: false, reason: `the ask failed: ${errorMessage(err)}`, message: NOBODY_ASKED };
        } finally {
          asking.delete(controller);
        }
      }
      if (finished || signal.aborted) return;
      events.push({
        type: 'permission',
        tool: msg.tool,
        allowed: answer.allow,
        reason: answer.reason,
        id: msg.toolCallId ?? msg.askId,
        ...(msg.detail ? { target: msg.detail } : {}),
      });
      sendDiggerClientMessage(activeConn.socket, {
        type: 'turn.ask_answer',
        dispatchId,
        askId: msg.askId,
        allow: answer.allow,
        reason: answer.reason,
        ...(answer.message !== undefined ? { message: answer.message } : {}),
      });
    };

    const takeSteer = (steer: TurnSteer): boolean => {
      if (finished || signal.aborted || !handshaken) return false;
      try {
        return sendDiggerClientMessage(activeConn.socket, {
          type: 'turn.steer',
          dispatchId,
          id: steer.id,
          prompt: steer.prompt,
          ...(steer.attachments?.length
            ? {
                attachments: steer.attachments.map((a) => ({
                  id: a.id,
                  name: a.name,
                  mediaType: a.mediaType,
                  size: a.size,
                  kind: a.kind,
                  path: a.path,
                })),
              }
            : {}),
        });
      } catch {
        return false;
      }
    };

    const onAbort = () => {
      if (finished) return;
      for (const c of asking) c.abort();
      asking.clear();
      try {
        sendDiggerClientMessage(activeConn.socket, {
          type: 'turn.cancel',
          dispatchId,
          ...(typeof signal.reason === 'string' ? { reason: signal.reason.slice(0, 2000) } : {}),
        });
      } catch {}
      cancelTimer = setTimeout(() => {
        activeConn.close();
        finish();
      }, this.#options.cancelGraceMs ?? 5_000);
      cancelTimer.unref?.();
    };
    signal.addEventListener('abort', onAbort, { once: true });

    handshakeTimer = setTimeout(() => {
      finish({
        type: 'error',
        message: 'Digger didn’t answer the handshake in time.',
        retryable: true,
      });
      activeConn.close();
    }, this.#options.handshakeTimeoutMs ?? 15_000);
    handshakeTimer.unref?.();

    detach = attachDiggerLineReader(activeConn.socket, {
      onLine: (line) => {
        if (finished) return;
        const parsed = parseDiggerServerLine(line);
        if (!parsed.ok) {
          finish({ type: 'error', message: `Digger protocol error: ${parsed.error}`, retryable: true });
          activeConn.close();
          return;
        }
        const msg = parsed.message;
        if (!handshaken) {
          if (msg.type === 'protocol.error') {
            finish({ type: 'error', message: msg.message, retryable: true });
            activeConn.close();
            return;
          }
          if (msg.type !== 'ready') {
            finish({
              type: 'error',
              message: `Digger sent ${msg.type} before the ready handshake.`,
              retryable: true,
            });
            activeConn.close();
            return;
          }
          handshaken = true;
          if (handshakeTimer) clearTimeout(handshakeTimer);
          handshakeTimer = null;
          this.#options.log?.(`digger ready (v${msg.version})`);
          try {
            sendDiggerClientMessage(activeConn.socket, startPayload);
          } catch (err) {
            finish({
              type: 'error',
              message: `Couldn’t send turn to Digger (${errorMessage(err)}).`,
              retryable: true,
            });
            activeConn.close();
            return;
          }
          input.steering?.open(takeSteer);
          return;
        }

        switch (msg.type) {
          case 'turn.event':
            if (msg.dispatchId !== dispatchId) return;
            if (msg.event.type === 'error') sawErrorEvent = true;
            events.push(msg.event);
            return;
          case 'turn.steered':
            if (msg.dispatchId !== dispatchId) return;
            events.push({ type: 'steered', id: msg.id });
            return;
          case 'turn.ask':
            if (msg.dispatchId !== dispatchId) return;
            void handleAsk(msg);
            return;
          case 'turn.done':
            if (msg.dispatchId !== dispatchId) return;
            if (msg.stopReason === 'cancelled') {
              if (signal.aborted) finish();
              else
                finish({
                  type: 'error',
                  message: msg.error ?? 'Digger cancelled the turn on its own.',
                  retryable: true,
                });
            } else if (msg.stopReason === 'refusal') {
              finish(
                sawErrorEvent
                  ? undefined
                  : {
                      type: 'error',
                      message: msg.error ?? 'Digger refused to continue this turn.',
                      retryable: false,
                    },
              );
            } else if (msg.stopReason === 'error') {
              finish(
                sawErrorEvent
                  ? undefined
                  : {
                      type: 'error',
                      message: msg.error ?? 'Digger failed to complete this turn.',
                      retryable: true,
                    },
              );
            } else {
              finish();
            }
            return;
          case 'protocol.error':
            finish({ type: 'error', message: msg.message, retryable: true });
            activeConn.close();
            return;
          default:
            return;
        }
      },
      onOversized: (limit) => {
        finish({
          type: 'error',
          message: `Digger sent a message larger than ${limit} bytes.`,
          retryable: true,
        });
        activeConn.close();
      },
      onClose: () => {
        if (finished) return;
        if (signal.aborted) finish();
        else
          finish({
            type: 'error',
            message: 'Digger disconnected before the turn finished.',
            retryable: true,
          });
      },
    });

    try {
      sendDiggerClientMessage(activeConn.socket, { type: 'hello', v: DIGGER_PROTOCOL_VERSION });
    } catch (err) {
      finish({
        type: 'error',
        message: `Couldn’t start Digger handshake (${errorMessage(err)}).`,
        retryable: true,
      });
    }

    try {
      for await (const ev of events) {
        if (signal.aborted) break;
        yield ev;
      }
    } finally {
      input.steering?.close();
      signal.removeEventListener('abort', onAbort);
      detach?.();
      finish();
      activeConn.close();
    }
  }
}
