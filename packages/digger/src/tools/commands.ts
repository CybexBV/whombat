/**
 * Command execution tool for Digger: invokes every command through Whombat's commands launcher
 * (`WHOMBAT_COMMANDS_NODE` + `WHOMBAT_COMMANDS_LAUNCHER`, i.e. `whombat-command.mjs`), so the
 * runner's command guard, sandbox wrapper, commands network and Vault key delivery apply unchanged.
 *
 * Streams stdout/stderr into a bounded tail buffer and terminates the launcher and its command
 * cgroup cleanly on Stop (`AbortSignal`) or timeout.
 */
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, constants, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  descendantsOf,
  killProcessTreeSync,
  liveTreePids,
  readProcessTable,
} from '../claude/process-tree.js';
import { commandEnv } from './env';
import { COMMAND_OUTPUT_MAX, makeToolResult, TailBuffer } from './output';
import { checkToolPath, type PathGuardConfig, PathGuardError } from './paths';
import type { DiggerTool, ToolContext, ToolResult } from './types';

export const COMMANDS_NODE_ENV = 'WHOMBAT_COMMANDS_NODE';
export const COMMANDS_LAUNCHER_ENV = 'WHOMBAT_COMMANDS_LAUNCHER';
export const COMMANDS_HOME_ENV = 'WHOMBAT_COMMANDS_HOME';
export const COMMANDS_CGROUP_ENV = 'WHOMBAT_COMMANDS_CGROUP';
export const COMMAND_ID_ENV = 'WHOMBAT_COMMAND_ID';
export const TURN_SESSION_ENV = 'WHOMBAT_TURN_SESSION';

/** Unset for the launcher process: it talks only to Unix sockets and avoids loading Node's HTTP proxy stack. */
const NODE_ENV_PROXY = 'NODE_USE_ENV_PROXY';

const DEFAULT_TIMEOUT_S = 180;
const MAX_TIMEOUT_S = 600;
const DEFAULT_KILL_GRACE_MS = 3000;

export interface CommandLauncher {
  node: string;
  script: string;
}

export interface CommandToolOptions {
  /** Override launcher discovery (for tests); defaults to `WHOMBAT_COMMANDS_NODE` + `WHOMBAT_COMMANDS_LAUNCHER`. */
  launcher?: CommandLauncher | null;
  /** Maximum characters retained while streaming command output (default 64,000). */
  maxOutputChars?: number;
  /** Default timeout in seconds when the call omits `timeout` (default 180). */
  defaultTimeoutSeconds?: number;
  /** Maximum allowed timeout in seconds (default 600). */
  maxTimeoutSeconds?: number;
  /** Grace period after SIGTERM before writing `cgroup.kill` and sending SIGKILL (default 3000 ms). */
  killGraceMs?: number;
}

/**
 * Resolves the commands launcher `[node, whombat-command.mjs]` from environment variables,
 * verifying that `node` is executable and `script` is an existing file. Returns null when unavailable.
 */
export function resolveCommandLauncher(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): CommandLauncher | null {
  const node = env[COMMANDS_NODE_ENV]?.trim();
  const script = env[COMMANDS_LAUNCHER_ENV]?.trim();
  if (!node || !script) return null;
  try {
    accessSync(node, constants.X_OK);
    if (!statSync(script).isFile()) return null;
    return { node, script };
  } catch {
    return null;
  }
}

/**
 * Builds the environment passed to `whombat-command.mjs`: strips all credentials, Node's env-proxy
 * flag, and any ambient session variable, then attaches the turn's own routing session and a fresh command id.
 */
export function buildLauncherEnv(
  baseEnv: Readonly<NodeJS.ProcessEnv>,
  options: { turnSession?: string; commandId: string },
): Record<string, string> {
  const env = commandEnv(baseEnv);
  delete env[TURN_SESSION_ENV];
  delete env[NODE_ENV_PROXY];
  if (options.turnSession?.trim()) {
    env[TURN_SESSION_ENV] = options.turnSession.trim();
  }
  env[COMMAND_ID_ENV] = options.commandId;
  return env;
}

function signalProcessGroup(pid: number | undefined, sig: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, sig);
  } catch {
    try {
      process.kill(pid, sig);
    } catch {
      // Process already exited.
    }
  }
}

function killCommandCgroup(cgroupRoot: string | undefined, commandId: string): void {
  const root = cgroupRoot?.trim();
  if (!root || !commandId) return;
  try {
    writeFileSync(join(root, `c-${commandId}`, 'cgroup.kill'), '1');
  } catch {
    // Cgroup absent or already cleaned up.
  }
}

async function resolveWorkdir(rawWorkdir: unknown, ctx: ToolContext): Promise<string> {
  if (typeof rawWorkdir !== 'string' || !rawWorkdir.trim()) {
    return ctx.cwd;
  }
  const env = ctx.env ?? process.env;
  const commandsHome = ctx.commandsHome ?? env[COMMANDS_HOME_ENV]?.trim();
  const guardConfig: PathGuardConfig = {
    cwd: ctx.cwd,
    ...(ctx.allowedRoots ? { allowedRoots: ctx.allowedRoots } : {}),
    ...(ctx.readOnlyRoots ? { readOnlyRoots: ctx.readOnlyRoots } : {}),
    ...(ctx.forbiddenPaths ? { forbiddenPaths: ctx.forbiddenPaths } : {}),
    ...(ctx.hermesHome ? { hermesHome: ctx.hermesHome } : {}),
    ...(commandsHome ? { commandsHome } : {}),
    env,
  };
  const checked = await checkToolPath(rawWorkdir.trim(), 'read', guardConfig);
  return checked.resolved;
}

/** Runs a single shell command through the given launcher with bounded output streaming and Stop/timeout kill. */
export async function runLaunchedCommand(params: {
  launcher: CommandLauncher;
  command: string;
  workdir: string;
  timeoutMs: number;
  maxOutputChars: number;
  killGraceMs: number;
  ctx: ToolContext;
}): Promise<ToolResult> {
  const { launcher, command, workdir, timeoutMs, maxOutputChars, killGraceMs, ctx } = params;
  if (ctx.signal.aborted) {
    return makeToolResult({ ok: false, output: 'Command cancelled.', error: 'cancelled' });
  }

  const baseEnv = ctx.env ?? process.env;
  const commandId = randomBytes(8).toString('hex');
  const env = buildLauncherEnv(baseEnv, {
    ...(ctx.turnSession ? { turnSession: ctx.turnSession } : {}),
    commandId,
  });
  const cgroupRoot = baseEnv[COMMANDS_CGROUP_ENV]?.trim();

  const buffer = new TailBuffer(maxOutputChars);
  let child: ReturnType<typeof spawn>;
  try {
    child = spawn(launcher.node, [launcher.script, 'bash', '-c', command], {
      cwd: workdir,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return makeToolResult({ ok: false, output: `Could not start command launcher: ${msg}`, error: 'error' });
  }

  let cancelled = false;
  let timedOut = false;
  let killing = false;
  let exited = false;
  let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  const knownDescendants = new Set<number>();

  const snapshotDescendants = () => {
    const pid = child.pid;
    if (!pid) return;
    const table = readProcessTable();
    for (const d of descendantsOf(pid, table)) knownDescendants.add(d);
    for (const [p, info] of table) {
      if (info.pgid === pid && p !== process.pid && p !== pid) knownDescendants.add(p);
    }
  };

  const stopChild = () => {
    if (killing || exited) return;
    killing = true;
    // Snapshot descendants before SIGTERM so grandchildren that called setsid are still tracked after reparenting.
    snapshotDescendants();
    signalProcessGroup(child.pid, 'SIGTERM');
    for (const d of knownDescendants) {
      if (d !== process.pid) signalProcessGroup(d, 'SIGTERM');
    }
    forceKillTimer = setTimeout(() => {
      if (exited) return;
      snapshotDescendants();
      killCommandCgroup(cgroupRoot, commandId);
      signalProcessGroup(child.pid, 'SIGKILL');
      killProcessTreeSync(child, knownDescendants);
    }, killGraceMs);
    forceKillTimer.unref?.();
  };

  const onAbort = () => {
    cancelled = true;
    stopChild();
  };
  ctx.signal.addEventListener('abort', onAbort, { once: true });

  if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
    timeoutTimer = setTimeout(() => {
      timedOut = true;
      stopChild();
    }, timeoutMs);
    timeoutTimer.unref?.();
  }

  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');
  child.stdout?.on('data', (chunk: string) => {
    buffer.append(chunk);
    ctx.onOutput?.(chunk, 'stdout');
  });
  child.stderr?.on('data', (chunk: string) => {
    buffer.append(chunk);
    ctx.onOutput?.(chunk, 'stderr');
  });

  const outcome = await new Promise<{ code: number | null; signal: NodeJS.Signals | null; spawnErr?: Error }>(
    (resolveExit) => {
      let settled = false;
      const done = (result: { code: number | null; signal: NodeJS.Signals | null; spawnErr?: Error }) => {
        if (settled) return;
        settled = true;
        exited = true;
        if (timeoutTimer) clearTimeout(timeoutTimer);
        if (forceKillTimer) clearTimeout(forceKillTimer);
        ctx.signal.removeEventListener('abort', onAbort);
        resolveExit(result);
      };
      child.once('error', (err) => done({ code: null, signal: null, spawnErr: err }));
      child.once('close', (code, signal) => done({ code, signal }));
    },
  );

  if (outcome.spawnErr) {
    return makeToolResult({
      ok: false,
      output: `Could not start command launcher: ${outcome.spawnErr.message}`,
      error: 'error',
      maxModelChars: maxOutputChars,
    });
  }

  // Reap any detached/setsid grandchildren left alive after the shell exited on Stop or timeout.
  if ((cancelled || timedOut || ctx.signal.aborted) && child.pid) {
    snapshotDescendants();
    const stillAlive = () =>
      liveTreePids(child.pid as number, knownDescendants).filter((p) => p !== process.pid);
    if (stillAlive().length > 0) {
      killCommandCgroup(cgroupRoot, commandId);
      killProcessTreeSync(child, knownDescendants);
      const deadline = Date.now() + 1000;
      while (stillAlive().length > 0 && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 15));
      }
    }
  }

  const text = buffer.toString();
  if (cancelled || ctx.signal.aborted) {
    const msg = text ? `${text}\n\n[Command stopped.]` : '[Command stopped.]';
    return makeToolResult({
      ok: false,
      output: msg,
      error: 'cancelled',
      ...(outcome.code !== null ? { exitCode: outcome.code } : {}),
      maxModelChars: maxOutputChars,
    });
  }

  if (timedOut) {
    const secs = Math.max(1, Math.round(timeoutMs / 1000));
    const suffix = `[Command timed out after ${secs}s and was stopped.]`;
    const msg = text ? `${text}\n\n${suffix}` : suffix;
    return makeToolResult({
      ok: false,
      output: msg,
      error: 'error',
      ...(outcome.code !== null ? { exitCode: outcome.code } : {}),
      maxModelChars: maxOutputChars,
    });
  }

  const exitCode = outcome.code ?? (outcome.signal ? 128 : 1);
  if (exitCode === 0) {
    return makeToolResult({
      ok: true,
      output: text || '(no output)',
      exitCode: 0,
      maxModelChars: maxOutputChars,
    });
  }

  const suffix = `[Exit code ${exitCode}]`;
  const msg = text ? `${text}\n${suffix}` : suffix;
  return makeToolResult({
    ok: false,
    output: msg,
    error: 'error',
    exitCode,
    maxModelChars: maxOutputChars,
  });
}

/** Creates Digger's built-in `Bash` command tool backed by Whombat's commands launcher. */
export function createCommandTool(options: CommandToolOptions = {}): DiggerTool {
  const maxOutputChars = options.maxOutputChars ?? COMMAND_OUTPUT_MAX;
  const defaultTimeoutS = options.defaultTimeoutSeconds ?? DEFAULT_TIMEOUT_S;
  const maxTimeoutS = options.maxTimeoutSeconds ?? MAX_TIMEOUT_S;
  const killGraceMs = options.killGraceMs ?? DEFAULT_KILL_GRACE_MS;

  return {
    name: 'Bash',
    description:
      'Run a shell command in this turn’s sandboxed command environment. Output is capped and Stop cancels the command.',
    category: 'command',
    readOnly: false,
    parallelSafe: false,
    abortGraceMs: killGraceMs + 1000,
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to run via bash -c.' },
        workdir: { type: 'string', description: 'Optional working directory (defaults to cwd).' },
        timeout: {
          type: 'integer',
          description: `Optional timeout in seconds (default ${defaultTimeoutS}, max ${maxTimeoutS}).`,
          minimum: 1,
          maximum: maxTimeoutS,
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
    async run(input, ctx) {
      if (ctx.signal.aborted) {
        return makeToolResult({ ok: false, output: 'Command cancelled.', error: 'cancelled' });
      }
      const args =
        typeof input === 'object' && input !== null && !Array.isArray(input)
          ? (input as Record<string, unknown>)
          : {};
      if (typeof args.command !== 'string' || !args.command.trim()) {
        return makeToolResult({ ok: false, output: 'Bash requires a non-empty command.', error: 'error' });
      }

      const env = ctx.env ?? process.env;
      const launcher = options.launcher !== undefined ? options.launcher : resolveCommandLauncher(env);
      if (!launcher) {
        return makeToolResult({
          ok: false,
          output: 'Commands are not available here (the commands launcher is not configured).',
          error: 'error',
        });
      }

      let workdir: string;
      try {
        workdir = await resolveWorkdir(args.workdir, ctx);
      } catch (err) {
        return makeToolResult({
          ok: false,
          output: err instanceof Error ? err.message : String(err),
          error: err instanceof PathGuardError && err.code !== 'invalid' ? 'denied' : 'error',
        });
      }

      const rawTimeout =
        typeof args.timeout === 'number' && Number.isFinite(args.timeout) ? args.timeout : defaultTimeoutS;
      const clampedTimeoutS = Math.max(1, Math.min(maxTimeoutS, Math.floor(rawTimeout)));

      return runLaunchedCommand({
        launcher,
        command: args.command,
        workdir,
        timeoutMs: clampedTimeoutS * 1000,
        maxOutputChars,
        killGraceMs,
        ctx,
      });
    },
  };
}
