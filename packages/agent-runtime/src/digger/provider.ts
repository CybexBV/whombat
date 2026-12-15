/**
 * `DiggerProvider` (docs/digger/plan.md): implements `AgentProvider` over the JSON-lines connection to the warm
 * Digger engine inside the person's pod.
 *
 * Maps `TurnInput` into data-only `turn.start` wire messages, negotiates `hello` / `ready`, streams `turn.event`
 * messages back as `TurnEvent`s, wires `input.steering` to `turn.steer`, `signal` to `turn.cancel`, and `turn.ask`
 * to `input.askPerson` → `turn.ask_answer`. Always closes the connection on exit so the pod immediately revokes the
 * attempt's commands, logins and AI-gateway bindings.
 */
import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { lstat, rm, writeFile } from 'node:fs/promises';
import { connect } from 'node:net';
import { dirname, join } from 'node:path';
import {
  DIGGER_ENV_KEY_MAX,
  DIGGER_ENV_MAX,
  DIGGER_ENV_VALUE_MAX,
  DIGGER_PROTOCOL_VERSION,
  type DiggerBrowserAccess,
  type DiggerRoute,
  type DiggerRouteStage,
  type DiggerServerMessage,
  type DiggerTurnStart,
  isDiggerSessionId,
  parseDiggerServerLine,
} from '@whombat/core';
import { agentEnv } from '../access';
import { commandInstall, resolveCommand } from '../access/managed/sandbox';
import type {
  AgentProvider,
  Availability,
  PodDiggerConnection,
  PodNeeds,
  ProviderCapabilities,
  SandboxNeeds,
  ToolAsk,
  ToolAskAnswer,
  TurnBrowserAccess,
  TurnEvent,
  TurnInput,
  TurnSteer,
} from '../contract';
import { HERMES_PROFILE_BUSY } from '../failures';
import { HERMES_TOOLSETS } from '../hermes/assessment';
import { clearHermesLogins } from '../hermes/config';
import { HERMES_MCP_BRIDGE, personPodNeeds } from '../hermes/pod-needs';
import { cappedTurn, financeTurn, hermesPolicy } from '../hermes/policy';
import {
  clearLentLogin,
  emptyFinanceProfile,
  HERMES_PRIVATE_DIRS,
  hermesFeedbackProfile,
  hermesFinanceProfile,
  hermesPersonProfile,
  hermesRoot,
  lockHermesProfile,
  prepareHermesProfile,
  realCommand,
} from '../hermes/profile';
import {
  CHATGPT_LEND_RETRY,
  CHATGPT_LEND_UNAVAILABLE,
  CHATGPT_SIGN_IN_AGAIN,
  LEND_MIN_MS,
  LOCAL_MODEL_KEY_FILE,
  turnSearchKey,
} from '../hermes/provider';
import { disabledSkills, hermesSkillsDir } from '../hermes/skills';
import type { ProviderKind } from '../index';
import { turnEffortOf } from '../models/effort';
import { claudeApiModel } from '../models/list';
import { isFinanceReadTurn, runsApart } from '../outside';
import { languageLines, notesMd, soulMd, whombatMd } from '../persona/prompt';
import { replyLanguageOf } from '../persona/voices';
import { CLAUDE_KEY_FILE } from '../providers/credential-home';
import { providerExecutable } from '../providers/drift';
import { type ChatgptSteps, chatgptLend } from '../providers/login/chatgpt';
import { CHATGPT_STAGING_DIR } from '../providers/signin-executor';
import { AsyncQueue } from '../support/async-queue';
import { listedProviderEnv, managedPassEnv } from '../support/env';
import { errorMessage, trimMessage } from '../support/errors';
import { resolveDiggerPodConfig } from './entry';
import { attachDiggerLineReader, sendDiggerClientMessage } from './framing';

export const DIGGER_LABEL = 'Digger';
const NOBODY_ASKED = 'Nobody could be asked about this here, so it didn’t happen.';
const EPHEMERAL_SOCKET_NAME = '.dg.sock';
const STARTUP_LINE_MAX = 64 * 1024;

export interface DiggerProviderOptions {
  kind: ProviderKind;
  env?: NodeJS.ProcessEnv;
  /** Hermes executable path so `podNeeds` matches `HermesProvider`'s pod shape exactly. */
  hermesBin?: string;
  /** Profile root (`WHOMBAT_HERMES_ROOT`), shared with `HermesProvider`. */
  root?: string;
  /** Node binary used to launch ephemeral task-sandbox Digger processes (defaults to current Node). */
  node?: string;
  /**
   * ChatGPT sign-in steps used to lend the owner's access token to isolated outsider turns (default Whombat's own); null: none.
   */
  chatgptSteps?: ChatgptSteps | null;
  /** Direct connection override for tests running against `DiggerServer` in-process. */
  connect?: (cwd: string, signal?: AbortSignal) => Promise<PodDiggerConnection>;
  /** Maximum time to wait for `ready` after sending `hello` (default 15 s). */
  handshakeTimeoutMs?: number;
  /** Maximum time to wait for an ephemeral task-sandbox Digger process to start listening (default 15 s). */
  startTimeoutMs?: number;
  /** Maximum time to wait for `turn.done` after sending `turn.cancel` before closing the socket (default 5 s). */
  cancelGraceMs?: number;
  /** How long a task-sandbox turn waits for the outsider profile lock (default 10 min). */
  lockWaitMs?: number;
  /** Turn time budget used to ensure a lent ChatGPT access token covers the turn (default 8 h). */
  turnTimeoutMs?: number;
  /**
   * Whether an engine this provider starts itself (outsiders' turns) may use the development fake model: only beside
   * the scripted Hermes, never in production. The pod's Digger gets the same answer through the pod's environment.
   */
  allowScriptedFake?: () => boolean;
  /**
   * The model a ChatGPT plan turn that names none runs on: the default of the runner's list, as Hermes's turns take it.
   * Digger can't ask the ChatGPT backend for a default, and its own fallback is a Claude name.
   */
  defaultModel?: () => string | null | Promise<string | null>;
  log?: (message: string) => void;
}

async function hasChatgptLogin(profile: string): Promise<boolean> {
  const info = await lstat(join(profile, 'auth.json')).catch(() => null);
  return Boolean(info?.isFile());
}

async function stopChild(child: ChildProcessWithoutNullStreams, detached: boolean): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise<void>((resolve) => {
    child.once('exit', () => resolve());
  });
  const send = (sig: NodeJS.Signals) => {
    try {
      if (detached && child.pid) process.kill(-child.pid, sig);
      else child.kill(sig);
    } catch {}
  };
  send('SIGTERM');
  const timer = setTimeout(() => send('SIGKILL'), 2_000);
  timer.unref?.();
  await exited;
  clearTimeout(timer);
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

function diggerBrowserOf(
  browser: TurnBrowserAccess | undefined,
  includeLogins: boolean,
): DiggerBrowserAccess | undefined {
  if (!browser) return undefined;
  const logins =
    includeLogins && browser.logins?.length
      ? browser.logins.map((l) => ({
          entryId: l.entryId,
          name: l.name,
          origin: l.origin,
          username: l.username,
          otp: l.otp,
        }))
      : undefined;
  return {
    cdpUrl: browser.cdpUrl,
    sites: browser.sites ? [...browser.sites] : null,
    ...(logins ? { logins } : {}),
  };
}

function diggerRouteOf(
  kind: ProviderKind,
  input: TurnInput,
  profile: string,
  attemptRef: string,
  useAttemptRef: boolean,
  localKeyFile?: string,
): DiggerRoute {
  const ctx = input.context;
  const stage: DiggerRouteStage = ctx.diggerStage ?? 'pilot';
  const fallback = ctx.gatewayFallback;
  const gatewayFallback = fallback
    ? {
        from: fallback.from,
        ...(fallback.code ? { code: fallback.code } : {}),
        ...(fallback.name ? { name: fallback.name } : {}),
      }
    : undefined;

  if (input.gateway) {
    const provider = ctx.gateway?.provider ?? (kind === 'codex' ? 'codex' : 'claude');
    return {
      kind: 'gateway',
      stage,
      provider,
      name: input.gateway.name,
      baseUrl: input.gateway.baseUrl,
      home: input.gateway.home,
      // Inside a pod the forwarder resolves `digger-att-*` to the live attempt token; in a task sandbox it forwards
      // the dispatch token directly.
      credentialRef: useAttemptRef ? attemptRef : input.mcp.token,
      ...(ctx.gateway?.kind ? { gatewayKind: ctx.gateway.kind } : {}),
    };
  }

  if (kind === 'local') {
    const local = ctx.localModel;
    if (!local) return { kind: 'none', stage, provider: 'local' };
    const model = input.model?.trim() || local.defaultModel?.trim() || local.model;
    return {
      kind: 'local',
      stage,
      baseUrl: input.modelEndpoint ?? local.baseUrl,
      model,
      ...(local.apiKey ? { apiKeyFile: localKeyFile ?? join(profile, LOCAL_MODEL_KEY_FILE) } : {}),
    };
  }

  if (input.credential?.authMode === 'api_key') {
    return {
      kind: 'api_key',
      stage,
      provider: kind === 'codex' ? 'codex' : 'claude',
      apiKeyFile: join(input.credential.home, CLAUDE_KEY_FILE),
    };
  }

  if (kind === 'codex') {
    const mode = input.credential?.authMode;
    return {
      kind: 'chatgpt',
      stage,
      profileDir: profile,
      ...(mode === 'chatgpt' || mode === 'access_token' ? { authMode: mode } : {}),
      ...(gatewayFallback ? { gatewayFallback } : {}),
    };
  }

  const home =
    input.credential?.env?.CLAUDE_CONFIG_DIR ?? input.credential?.home ?? input.host?.credentialHome;
  if (home) {
    const mode = input.credential?.authMode;
    return {
      kind: 'own_plan',
      stage,
      provider: 'claude',
      credentialHome: home,
      ...(mode === 'subscription_cli' || mode === 'api_key' ? { authMode: mode } : {}),
      ...(gatewayFallback ? { gatewayFallback } : {}),
    };
  }

  return { kind: 'none', stage, provider: kind };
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
    return this.#options.hermesBin ?? '';
  }

  capabilities(): ProviderCapabilities {
    return {
      images: true,
      documents: this.kind === 'claude',
      sessionResume: true,
      cancel: true,
      usage: true,
      steering: true,
      answersFollowUpsAtOnce: true,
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

  /**
   * Profile folder (`HERMES_HOME`) for a turn: the person's own profile, the isolated outsiders' profile
   * (`profiles/_feedback`) for turns started by outside input, or the emptied Finance reads' (`profiles/_finance`).
   */
  profileOf(input: Pick<TurnInput, 'context'>): string {
    if (isFinanceReadTurn(input.context)) return hermesFinanceProfile(this.#root());
    return runsApart(input.context) ? hermesFeedbackProfile(this.#root()) : hermesPersonProfile(this.#root());
  }

  #privateDirs(profile: string): string[] {
    return profile === hermesPersonProfile(this.#root())
      ? HERMES_PRIVATE_DIRS.map((d) => join(profile, d))
      : [];
  }

  #cli(): string | null {
    if (this.kind !== 'claude') return null;
    const env = this.#env();
    const cmd = providerExecutable('claude', env);
    return resolveCommand(cmd, env.PATH) ? realCommand(cmd, env) : null;
  }

  /**
   * The model the turn names, as its route reads it. An organisation key reaches the Anthropic API, which knows Claude's
   * API ids but not Claude Code's aliases (`sonnet`); Claude Code reads its own aliases. A ChatGPT plan turn that names
   * none takes the default of the runner's list. Null: the route's own default (Claude Code's `default`).
   */
  async #turnModel(input: TurnInput): Promise<string | null> {
    const named = input.model?.trim();
    const viaKey = !input.gateway && input.credential?.authMode === 'api_key';
    if (named) return this.kind === 'claude' && viaKey ? claudeApiModel(named) : named;
    if (this.kind === 'codex' && !input.gateway && !viaKey) {
      const resolved = await this.#options.defaultModel?.();
      return resolved?.trim() || null;
    }
    return null;
  }

  #needsClaudeCli(input: TurnInput): boolean {
    return this.kind === 'claude' && input.credential?.authMode !== 'api_key';
  }

  #processEnv(input: TurnInput, profile: string): NodeJS.ProcessEnv {
    const base = this.#env();
    const cli = this.#needsClaudeCli(input) ? this.#cli() : null;
    const home =
      input.host?.credentialHome && !input.credential && this.kind === 'claude'
        ? { CLAUDE_CONFIG_DIR: input.host.credentialHome }
        : {};
    const env = agentEnv({
      env: base,
      login: () => false,
      pass: managedPassEnv(listedProviderEnv(base)),
      extra: { ...(input.host?.env ?? {}), ...home, ...(input.credential?.env ?? {}) },
      mcpToken: input.mcp.token,
    });
    return {
      ...env,
      HERMES_HOME: profile,
      ...(cli ? { CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND: cli } : {}),
      // Set on the engine itself, after the agent's allowlist: `WHOMBAT_` variables never reach an agent's commands.
      ...(this.#options.allowScriptedFake?.() ? { WHOMBAT_DIGGER_ALLOW_SCRIPTED: '1' } : {}),
    };
  }

  /**
   * Task-sandbox mounts for turns that run outside the person's pod (outsiders' turns in `profiles/_feedback`).
   * Never mounts the owner's profile into an outsider's task sandbox.
   */
  async sandboxNeeds(input: TurnInput): Promise<SandboxNeeds> {
    const profile = this.profileOf(input);
    await prepareHermesProfile(this.#root(), profile);
    const env = this.#env();
    const cfg = resolveDiggerPodConfig(env);
    const cli = this.#needsClaudeCli(input) ? this.#cli() : null;
    const node = this.#options.node ?? cfg?.node ?? process.execPath;
    return {
      stateDirs: [profile],
      denied: this.#privateDirs(profile),
      installs: [
        ...new Set([
          ...commandInstall(node, env.PATH),
          ...(cli ? commandInstall(cli, env.PATH) : []),
          ...(cfg?.installs ?? []),
        ]),
      ],
      readable: [...new Set([dirname(HERMES_MCP_BRIDGE), ...(cfg?.readable ?? [])])],
      env: {
        HERMES_HOME: profile,
        ...(cli ? { CLAUDE_SUBSCRIPTION_DIRECTSDK_COMMAND: cli } : {}),
      },
    };
  }

  /** Shares the exact same person pod shape as `HermesProvider` so switching engines never restarts the pod. */
  async podNeeds(input: TurnInput): Promise<PodNeeds | null> {
    return personPodNeeds({ root: this.#root(), bin: this.#hermesBin(), env: this.#env() }, input);
  }

  /** Builds the data-only `turn.start` wire payload from a runner `TurnInput`. */
  async buildTurnStart(
    input: TurnInput,
    attemptRef: string,
    localKeyFile?: string,
  ): Promise<DiggerTurnStart> {
    const ctx = input.context;
    const outside = runsApart(ctx);
    // A Finance document read: no tool but Whombat's report tool, no persona, no notes, no memory or skills.
    const reading = isFinanceReadTurn(ctx);
    // A thread's title, or a reading of landed changes, reads only what it is given: no persona, notes, skills or tools
    // of the engine's either.
    const bare = reading || ctx.dispatch.trigger === 'thread_title' || ctx.dispatch.trigger === 'code_kinds';
    const assessment = ctx.dispatch.trigger === 'feedback';
    const profile = this.profileOf(input);
    const ownerProfile = hermesPersonProfile(this.#root());
    const vaultServers = outside || cappedTurn(ctx) ? [] : (input.vaultMcpServers ?? []);
    const privateDirs = [
      ...(input.credential?.home ? [input.credential.home] : []),
      ...(input.host?.credentialHome ? [input.host.credentialHome] : []),
      ...(input.gateway?.home ? [input.gateway.home] : []),
      // Defense in depth: an outsider turn's file tools can never touch the owner's profile path.
      ...(outside ? [ownerProfile] : []),
    ];
    const policy = hermesPolicy(ctx, {
      ...(input.replyOnly ? { replyOnly: true } : {}),
      ...(privateDirs.length ? { privateDirs } : {}),
      ...(assessment && input.browser
        ? { assessorBrowser: { logins: (input.browser.logins?.length ?? 0) > 0 } }
        : {}),
      ...(input.pod
        ? {
            pod: {
              browser: Boolean(input.browser),
              vault: vaultServers.map((s) => ({ name: s.name, tools: s.tools })),
            },
          }
        : {}),
    });
    const notes = bare ? '' : notesMd(ctx);
    // The runner's prompt carries the language lines on most turns; a prompt written for the turn alone (the answer
    // recovery) doesn't, and Digger then says it itself.
    const language = languageLines(ctx);
    const languageInPrompt = language.length > 0 && language.every((line) => input.prompt.includes(line));
    const disabled = outside
      ? []
      : await disabledSkills(hermesSkillsDir(profile)).catch(() => [] as string[]);
    const browser = bare ? undefined : diggerBrowserOf(input.browser, !outside || assessment);
    const disabledToolsets = bare
      ? [...HERMES_TOOLSETS]
      : assessment
        ? HERMES_TOOLSETS.filter((t) => !(Boolean(browser) && t === 'browser'))
        : undefined;
    const env = boundedTurnEnv(input.host?.env);
    const useAttemptRef = Boolean(input.pod || this.#options.connect);
    return {
      type: 'turn.start',
      dispatchId: ctx.dispatch.id,
      attempt: Math.max(1, ctx.dispatch.attempts ?? 1),
      resumeSessionId: isDiggerSessionId(input.resumeSessionId) ? input.resumeSessionId : null,
      ...(input.freshIfSessionGone !== undefined ? { freshIfSessionGone: input.freshIfSessionGone } : {}),
      ...(input.replyOnly !== undefined ? { replyOnly: input.replyOnly } : {}),
      ...(financeTurn(ctx) ? { financeTurn: true as const } : {}),
      ...(outside ? { outside: true } : {}),
      ...(assessment ? { assessment: true } : {}),
      profileDir: profile,
      prompt: input.prompt,
      attachments: (input.attachments ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        mediaType: a.mediaType,
        size: a.size,
        kind: a.kind,
        path: a.path,
      })),
      model: await this.#turnModel(input),
      ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
      ...(input.summaryModel ? { summaryModel: input.summaryModel } : {}),
      effort: turnEffortOf(input),
      fast: input.fast ?? null,
      cwd: input.cwd,
      sandbox: input.sandbox,
      network: input.network,
      mcp: { url: input.mcp.url, token: input.mcp.token },
      ...(vaultServers.length ? { vaultMcpServers: vaultServers } : {}),
      policy,
      persona: {
        soul: bare ? '' : soulMd(ctx),
        whombat: bare ? '' : whombatMd(ctx),
        ...(notes ? { notes } : {}),
      },
      replyLanguage: replyLanguageOf(ctx),
      ...(languageInPrompt ? { languageInPrompt: true } : {}),
      braveApiKey: turnSearchKey(input, { outside, pod: Boolean(input.pod) }),
      ...(browser ? { browser } : {}),
      disabledSkills: disabled,
      ...(disabledToolsets ? { disabledToolsets } : {}),
      route: diggerRouteOf(this.kind, input, profile, attemptRef, useAttemptRef, localKeyFile),
      attemptRef,
      ...(env ? { env } : {}),
    };
  }

  async #lendChatgpt(to: string, signal: AbortSignal): Promise<Extract<TurnEvent, { type: 'error' }> | null> {
    const steps = this.#options.chatgptSteps !== undefined ? this.#options.chatgptSteps : { own: {} };
    if (!steps) return { type: 'error', message: CHATGPT_LEND_UNAVAILABLE, retryable: false };
    const root = this.#root();
    const lent = await chatgptLend(steps, {
      profile: hermesPersonProfile(root),
      to,
      minSeconds: Math.max(LEND_MIN_MS, this.#options.turnTimeoutMs ?? 8 * 3_600_000) / 1000,
      scratchParent: join(root, CHATGPT_STAGING_DIR),
      signal,
    });
    if (lent.ok) {
      this.#options.log?.(
        `lent the ChatGPT access token to the outsiders' profile${lent.expiresAt ? ` until ${lent.expiresAt}` : ''}`,
      );
      return null;
    }
    this.#options.log?.(`no ChatGPT token lent (${lent.refusal}): ${lent.detail}`);
    if (lent.refusal === 'sign_in') {
      return {
        type: 'error',
        message: CHATGPT_SIGN_IN_AGAIN,
        retryable: false,
        credentialState: 'auth_revoked',
      };
    }
    if (lent.refusal === 'unavailable') {
      return { type: 'error', message: CHATGPT_LEND_UNAVAILABLE, retryable: false };
    }
    return { type: 'error', message: CHATGPT_LEND_RETRY, retryable: true };
  }

  /**
   * Starts a per-turn Digger process inside the turn's task sandbox (used for outsider turns so they never share the
   * person's pod or profile) and returns the connected socket plus an async cleanup handle.
   */
  async #openEphemeral(
    input: TurnInput,
    profile: string,
    signal: AbortSignal,
  ): Promise<{ conn: PodDiggerConnection; cleanup: () => Promise<void> }> {
    const cfg = resolveDiggerPodConfig(this.#env());
    if (!cfg) {
      throw new Error('Digger isn’t installed on this Whombat.');
    }
    const socketPath = join(profile, EPHEMERAL_SOCKET_NAME);
    await rm(socketPath, { force: true });
    const node = this.#options.node ?? cfg.node ?? process.execPath;
    const args = [...cfg.args, '--socket', socketPath];
    // Ephemeral task-sandbox Digger processes serve one turn and exit immediately, so never warm a spare.
    const env: NodeJS.ProcessEnv = {
      ...this.#processEnv(input, profile),
      WHOMBAT_DIGGER_CLAUDE_SPARE: '0',
    };
    const detached = !input.host?.spawn;
    const child = input.host?.spawn
      ? input.host.spawn(node, args, { cwd: input.cwd, env })
      : spawn(node, args, { cwd: input.cwd, env, stdio: ['pipe', 'pipe', 'pipe'], detached: true });
    child.stdin.on('error', () => {});
    child.stdout.on('error', () => {});
    const stderrLines: string[] = [];
    child.stderr.on('data', (chunk: Buffer | string) => {
      const text = chunk.toString('utf8').trim();
      if (!text) return;
      for (const line of text.split('\n')) {
        stderrLines.push(line);
        if (stderrLines.length > 20) stderrLines.shift();
      }
    });

    const cleanup = async () => {
      await stopChild(child, detached);
      await rm(socketPath, { force: true }).catch(() => {});
    };

    try {
      await new Promise<void>((resolve, reject) => {
        let buf = '';
        let settled = false;
        const finish = (err?: Error) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal.removeEventListener('abort', onAbort);
          child.stdout.off('data', onData);
          child.off('exit', onExit);
          child.off('error', onError);
          if (err) reject(err);
          else resolve();
        };
        const timer = setTimeout(() => {
          finish(new Error('Digger didn’t become ready in time'));
        }, this.#options.startTimeoutMs ?? 15_000);
        timer.unref?.();
        const onAbort = () => finish(new Error('Turn aborted while starting Digger'));
        if (signal.aborted) {
          onAbort();
          return;
        }
        signal.addEventListener('abort', onAbort, { once: true });
        const onData = (chunk: Buffer | string) => {
          buf += chunk.toString('utf8');
          const nl = buf.indexOf('\n');
          if (nl < 0) {
            if (buf.length > STARTUP_LINE_MAX) finish(new Error('Digger’s startup line was too long'));
            return;
          }
          const line = buf.slice(0, nl);
          if (!line.startsWith('{"ready":true')) {
            finish(new Error(`Digger said ${line.slice(0, 200)}`));
            return;
          }
          finish();
        };
        const onExit = (code: number | null, sig: NodeJS.Signals | null) => {
          const tail = stderrLines.slice(-2).join(' ');
          finish(new Error(`Digger exited before ready (${code ?? sig}${tail ? `: ${tail}` : ''})`));
        };
        const onError = (err: Error) => finish(new Error(`Digger couldn’t start (${err.message})`));
        child.stdout.on('data', onData);
        child.once('exit', onExit);
        child.once('error', onError);
      });

      const socket = connect(socketPath);
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve);
        socket.once('error', reject);
      });
      let closed = false;
      const attemptRef = `digger-att-${input.context.dispatch.id}-${Math.max(1, input.context.dispatch.attempts ?? 1)}`;
      return {
        conn: {
          socket,
          attemptRef,
          close: () => {
            if (closed) return;
            closed = true;
            socket.destroy();
          },
        },
        cleanup,
      };
    } catch (err) {
      await cleanup();
      throw err;
    }
  }

  async *runTurn(input: TurnInput, signal: AbortSignal): AsyncGenerator<TurnEvent> {
    if (signal.aborted) return;
    const outside = runsApart(input.context);
    const reading = isFinanceReadTurn(input.context);
    const profile = this.profileOf(input);

    if (this.kind === 'local' && !input.context.localModel) {
      yield {
        type: 'error',
        message:
          'I can’t reply yet: the custom AI model isn’t set up. Set it up in Settings → AI, then ask me again.',
        retryable: false,
      };
      return;
    }

    const chatgpt =
      this.kind === 'codex' &&
      !input.gateway &&
      (input.credential?.authMode === 'chatgpt' || input.credential?.authMode === 'access_token');
    const lend = chatgpt && outside;
    if (chatgpt && !lend && !(await hasChatgptLogin(profile))) {
      yield {
        type: 'error',
        message: CHATGPT_SIGN_IN_AGAIN,
        retryable: false,
        credentialState: 'auth_revoked',
      };
      return;
    }

    // Write a private per-attempt key file so concurrent local-model turns never overwrite each other's API key.
    const safeAttempt =
      `${input.context.dispatch.id}-${Math.max(1, input.context.dispatch.attempts ?? 1)}`.replace(
        /[^A-Za-z0-9._-]/g,
        '_',
      );
    const writeLocalKey = async (): Promise<string | undefined> => {
      if (this.kind !== 'local' || !input.context.localModel?.apiKey) return undefined;
      await prepareHermesProfile(this.#root(), profile);
      const keyPath = join(profile, `${LOCAL_MODEL_KEY_FILE}.${safeAttempt}`);
      await writeFile(keyPath, `${input.context.localModel.apiKey}\n`, {
        mode: 0o600,
      });
      return keyPath;
    };

    const podConnect = input.pod?.connect;
    const directConnect = podConnect
      ? (cwd: string, sig?: AbortSignal) => podConnect(cwd, sig)
      : this.#options.connect;

    // A Finance read never runs in the person's pod or a shared engine: only in an engine of its own, below.
    if (directConnect && !reading) {
      let localKeyFile: string | undefined;
      try {
        localKeyFile = await writeLocalKey();
      } catch (err) {
        yield { type: 'error', message: trimMessage(errorMessage(err)), retryable: false };
        return;
      }
      let conn: PodDiggerConnection | null = null;
      try {
        conn = await directConnect(input.cwd, signal);
      } catch (err) {
        if (localKeyFile) await rm(localKeyFile, { force: true }).catch(() => {});
        if (signal.aborted) return;
        yield {
          type: 'error',
          message: `Couldn’t connect to Digger (${errorMessage(err)}).`,
          retryable: true,
        };
        return;
      }
      try {
        yield* this.#runConnected(input, conn, signal, localKeyFile);
      } finally {
        if (localKeyFile) await rm(localKeyFile, { force: true }).catch(() => {});
      }
      return;
    }

    // No pod connection: run an ephemeral Digger engine inside the turn's own task sandbox (outsiders' turns).
    try {
      await prepareHermesProfile(this.#root(), profile);
    } catch (err) {
      yield { type: 'error', message: trimMessage(errorMessage(err)), retryable: false };
      return;
    }

    let lock: Awaited<ReturnType<typeof lockHermesProfile>>;
    try {
      lock = await lockHermesProfile(this.#root(), profile, {
        holder: input.context.dispatch.id,
        waitMs: this.#options.lockWaitMs ?? 10 * 60_000,
        signal,
      });
    } catch (err) {
      if (signal.aborted) return;
      this.#options.log?.(`profile busy: ${errorMessage(err)}`);
      yield { type: 'error', message: HERMES_PROFILE_BUSY, retryable: true };
      return;
    }

    let localKeyFile: string | undefined;
    let ephemeralCleanup: (() => Promise<void>) | null = null;
    try {
      // A Finance read starts from an empty profile: nothing an earlier turn left there is loaded.
      if (reading) await emptyFinanceProfile(this.#root());
      if (lend) {
        const refused = await this.#lendChatgpt(profile, signal);
        if (refused) {
          yield refused;
          return;
        }
      }
      localKeyFile = await writeLocalKey();
      let opened: { conn: PodDiggerConnection; cleanup: () => Promise<void> };
      try {
        opened = await this.#openEphemeral(input, profile, signal);
        ephemeralCleanup = opened.cleanup;
      } catch (err) {
        if (signal.aborted) return;
        const msg = errorMessage(err);
        yield {
          type: 'error',
          message: `Couldn’t start Digger (${msg}).`,
          retryable: !msg.includes('isn’t installed'),
        };
        return;
      }
      yield* this.#runConnected(input, opened.conn, signal, localKeyFile);
    } finally {
      await ephemeralCleanup?.();
      if (localKeyFile) await rm(localKeyFile, { force: true }).catch(() => {});
      await clearHermesLogins(profile).catch(() => {});
      if (lend) await clearLentLogin(this.#root()).catch(() => {});
      // …and leaves nothing behind: no session, no memory, no write record of what it read.
      if (reading) await emptyFinanceProfile(this.#root()).catch(() => {});
      await lock.release();
    }
  }

  async *#runConnected(
    input: TurnInput,
    activeConn: PodDiggerConnection,
    signal: AbortSignal,
    localKeyFile?: string,
  ): AsyncGenerator<TurnEvent> {
    const dispatchId = input.context.dispatch.id;
    const events = new AsyncQueue<TurnEvent>();
    const asking = new Set<AbortController>();
    let finished = false;
    let handshaken = false;
    let turnSent = false;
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

    const startPayload = await this.buildTurnStart(input, activeConn.attemptRef, localKeyFile).catch(
      (err: unknown) => {
        finish({
          type: 'error',
          message: `Couldn’t prepare Digger turn (${errorMessage(err)}).`,
          retryable: false,
        });
        return null;
      },
    );
    if (!startPayload) {
      activeConn.close();
      for await (const ev of events) yield ev;
      return;
    }
    if (signal.aborted) {
      activeConn.close();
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
      if (!turnSent) {
        activeConn.close();
        finish();
        return;
      }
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
          finish({
            type: 'error',
            message: `Digger protocol error: ${parsed.error}`,
            retryable: true,
          });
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
          if (signal.aborted || finished) {
            activeConn.close();
            finish();
            return;
          }
          this.#options.log?.(`digger ready (v${msg.version})`);
          try {
            turnSent = true;
            sendDiggerClientMessage(activeConn.socket, startPayload);
          } catch (err) {
            turnSent = false;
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
