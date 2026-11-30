/**
 * Process-group spawning and full process-tree termination on Linux.
 * Subprocesses run in their own session (`detached: true`) so cancellation kills the Claude binary
 * together with its MCP helper and any grandchildren, including ones that called `setsid`.
 */
import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';

export interface SpawnGroupOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
}

/** Spawns `command` as the leader of a new session and process group with piped stdio. */
export function spawnProcessGroup(
  command: string,
  args: readonly string[],
  options: SpawnGroupOptions = {},
): ChildProcessWithoutNullStreams {
  return spawn(command, [...args], {
    cwd: options.cwd,
    env: options.env,
    detached: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Zombie-safe liveness check for a PID: returns false once the process has exited even if its
 * parent has not yet reaped the zombie (state `Z` or `X` in `/proc/<pid>/stat` on Linux).
 */
export function isPidAlive(pid: number): boolean {
  if (!isAlive(pid)) return false;
  if (process.platform !== 'linux') return true;
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const closeParen = stat.lastIndexOf(')');
    if (closeParen === -1) return false;
    const state = stat.slice(closeParen + 2, closeParen + 3);
    return state !== 'Z' && state !== 'X';
  } catch {
    return false;
  }
}

function sendSignal(target: number, sig: NodeJS.Signals): void {
  try {
    process.kill(target, sig);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== 'ESRCH' && code !== 'EPERM') throw error;
  }
}

interface ProcEntry {
  ppid: number;
  pgid: number;
}

/** Reads `pid -> { ppid, pgid }` for live non-zombie processes from Linux `/proc`. */
export function readProcessTable(): Map<number, ProcEntry> {
  const table = new Map<number, ProcEntry>();
  if (process.platform !== 'linux') return table;
  let entries: string[];
  try {
    entries = readdirSync('/proc');
  } catch {
    return table;
  }
  for (const entry of entries) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, 'utf8');
      const closeParen = stat.lastIndexOf(')');
      if (closeParen === -1) continue;
      const fields = stat.slice(closeParen + 2).split(' ');
      if (fields[0] === 'Z' || fields[0] === 'X') continue;
      table.set(Number(entry), { ppid: Number(fields[1]), pgid: Number(fields[2]) });
    } catch {
      // Process exited while scanning.
    }
  }
  return table;
}

/** Returns all live descendant PIDs of `root` (excluding `root` itself) via `/proc`. */
export function descendantsOf(root: number, table: Map<number, ProcEntry> = readProcessTable()): number[] {
  const children = new Map<number, number[]>();
  for (const [pid, { ppid }] of table) {
    const list = children.get(ppid);
    if (list) list.push(pid);
    else children.set(ppid, [pid]);
  }
  const out: number[] = [];
  const visited = new Set<number>([root]);
  const stack = [...(children.get(root) ?? [])];
  while (stack.length > 0) {
    const pid = stack.pop() as number;
    if (visited.has(pid)) continue;
    visited.add(pid);
    out.push(pid);
    for (const child of children.get(pid) ?? []) stack.push(child);
  }
  return out;
}

/** Returns all live PIDs currently in `leaderPid`'s process group or descended from it. */
export function liveTreePids(leaderPid: number, trackedDescendants?: ReadonlySet<number>): number[] {
  const table = readProcessTable();
  if (table.size === 0) return isAlive(leaderPid) ? [leaderPid] : [];
  const currentDescendants = new Set(descendantsOf(leaderPid, table));
  const out: number[] = [];
  for (const [pid, info] of table) {
    if (
      pid === leaderPid ||
      info.pgid === leaderPid ||
      currentDescendants.has(pid) ||
      trackedDescendants?.has(pid)
    ) {
      out.push(pid);
    }
  }
  return out;
}

/** Synchronously kills a child's process group and every tracked or discoverable descendant with SIGKILL. */
export function killProcessTreeSync(child: ChildProcess, knownDescendants?: ReadonlySet<number>): void {
  const pid = child.pid;
  if (pid === undefined) return;
  const table = readProcessTable();
  const targets = new Set<number>(knownDescendants ?? []);
  for (const d of descendantsOf(pid, table)) targets.add(d);
  for (const [p, info] of table) {
    if (info.pgid === pid && p !== process.pid) targets.add(p);
  }
  // Kill the group first, then any individual descendants (including ones that called setsid).
  sendSignal(-pid, 'SIGKILL');
  sendSignal(pid, 'SIGKILL');
  for (const d of targets) {
    if (d === process.pid) continue;
    const info = table.get(d);
    if (info && info.pgid === d) sendSignal(-d, 'SIGKILL');
    sendSignal(d, 'SIGKILL');
  }
}

export interface KillTreeOptions {
  /** Milliseconds to wait after SIGTERM before escalating to SIGKILL (0 = immediate SIGKILL). */
  graceMs?: number;
  /** Maximum milliseconds to wait for all tree members to vanish after SIGKILL. */
  hardWaitMs?: number;
}

/**
 * Kills the entire process tree rooted at `child`, including grandchildren that started their own
 * session. Safe to call repeatedly and after the leader already exited.
 */
export async function killProcessTree(child: ChildProcess, options: KillTreeOptions = {}): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  const graceMs = options.graceMs ?? 0;
  const hardWaitMs = options.hardWaitMs ?? 2000;

  // Snapshot descendants before signalling: once the leader dies, children reparent to PID 1.
  const escaped = new Set<number>();
  const collect = () => {
    const table = readProcessTable();
    for (const d of descendantsOf(pid, table)) escaped.add(d);
    for (const [p, info] of table) {
      if (info.pgid === pid && p !== process.pid) escaped.add(p);
    }
    return table;
  };

  const signalAll = (sig: NodeJS.Signals) => {
    const table = collect();
    sendSignal(-pid, sig);
    sendSignal(pid, sig);
    for (const d of escaped) {
      if (d === process.pid) continue;
      const info = table.get(d);
      if (info && info.pgid === d) sendSignal(-d, sig);
      sendSignal(d, sig);
    }
  };

  const waitUntilDead = async (deadline: number): Promise<boolean> => {
    while (Date.now() < deadline) {
      collect();
      const remaining = liveTreePids(pid, escaped).filter((p) => p !== process.pid);
      if (remaining.length === 0) return true;
      await new Promise((r) => setTimeout(r, 15));
    }
    return liveTreePids(pid, escaped).filter((p) => p !== process.pid).length === 0;
  };

  const waitForReap = async (deadline: number): Promise<void> => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const rem = Math.max(1, deadline - Date.now());
    await new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        child.off('exit', finish);
        child.off('close', finish);
        resolve();
      };
      const timer = setTimeout(finish, rem);
      timer.unref?.();
      child.once('exit', finish);
      child.once('close', finish);
    });
  };

  if (graceMs > 0) {
    signalAll('SIGTERM');
    const graceDeadline = Date.now() + graceMs;
    if (await waitUntilDead(graceDeadline)) {
      await waitForReap(graceDeadline);
      return;
    }
  }

  signalAll('SIGKILL');
  const hardDeadline = Date.now() + hardWaitMs;
  await waitUntilDead(hardDeadline);
  await waitForReap(hardDeadline);
}

/** Processes handed off to background drain after a fast return, killed on Node exit. */
const draining = new Set<ChildProcess>();
let exitHookRegistered = false;

export function registerDrainingProcess(child: ChildProcess): void {
  draining.add(child);
  if (!exitHookRegistered) {
    exitHookRegistered = true;
    process.once('exit', () => {
      for (const proc of draining) killProcessTreeSync(proc);
    });
  }
}

export function unregisterDrainingProcess(child: ChildProcess): void {
  draining.delete(child);
}

export function drainingProcessCount(): number {
  return draining.size;
}
