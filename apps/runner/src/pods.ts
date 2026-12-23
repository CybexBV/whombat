/**
 * One Hermes for the person (hermes-native.md HN-09, HN-W01…HN-W16; one-person.md OP-08): the runner's `PodManager`
 * keeps one long-lived managed sandbox — the pod — on the person's Hermes profile, whose payload `pod-init` runs
 * Hermes's own gateway and hands each turn a pre-started `hermes acp`. Turns outsiders' input starts never come here
 * (OP-17: a task sandbox of their own on the outsiders' profile).
 *
 * - The pod holds nothing of a turn (HN-W03): its mounts, environment and credential home are fixed when it starts
 *   (`PodShape`); a turn whose shape differs waits until the pod is idle, which restarts it.
 * - What is a turn's own is routed by the Hermes session its tool calls run in (HN-W04…HN-W08): the turn registers its
 *   commands, logins and AI-gateway token when it is admitted and names its session once Hermes gave it one
 *   (`PodTurn.bind`); the pod's commands service, logins and gateway hand a request only to that session's live turn.
 * - The agent's commands run in the pod beside Hermes, each in a wrapper of its own (one-person.md OP-07, `commands/`):
 *   the pod holds the agent's home and the workspaces at their own paths, the commands' folder, the commands' proxy
 *   and cgroup; `pod-init` starts their holder. The person's Chromium is one per pod (HN-W05, OP-S113), in the
 *   commands' network, started for Hermes's first CDP connection. The websites the agent keeps signed in (kept-sites.md,
 *   `PodKeptSites`) go into each fresh Chromium before Hermes gets it, and are renewed after a turn and at the stop.
 * - Up to `cap` live turns at once (HN-W10, HN-W20); more wait for a slot, never fail.
 * - Lifecycle (HN-W11): started by the first turn; stopped after `idleMs` with no live turn, or once idle past
 *   `maxAgeMs`; quiesced for the Hermes-home steps (`quiesce`: no new turn is admitted, running turns end, the pod
 *   stops, the step runs under the profile lock); retired on a new sign-in (`retire`, or a credential home made again:
 *   its stamp), so it restarts once idle; a pod whose `pod-init` died is gone and the next turn starts a new one. The
 *   pod holds the profile's lock while it lives; it dies with the runner (`--die-with-parent`, the generation's
 *   cgroups).
 * - Egress is the pod's (HN-W15): what every turn may reach, plus the grants of its live turns, updated as turns come
 *   and go.
 */

import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import type { Socket } from 'node:net';
import { dirname, join } from 'node:path';
import {
  type EgressPolicy,
  forgetDiggerSessionOnPod,
  HERMES_REVIEW_DIR,
  joinPolicies,
  lockHermesProfile,
  POD_INIT_PATH,
  type PodDiggerConfig,
  type PodDiggerConnection,
  podAcpProcess,
  podDiggerConnect,
  podRequest,
  type SandboxSession,
  type SandboxTask,
} from '@whombat/agent-runtime';
import { type AgentEngine, DEFAULT_AGENT_ENGINE, TURN_REVIEW_WINDOW_MS } from '@whombat/core';
import type { RunnerApi } from './api';
import { Browser, type BrowserHost } from './browser';
import type { BrowserWatchTimings } from './browser-watch';
import { browserHost } from './commands/own';
import { type CommandsBox, CommandsPlace } from './commands/place';
import type { TurnCommands } from './commands/turn';
import { GatewayForwarder } from './gateway';
import { type KeptSitesBrowser, PodKeptSites, type TurnKeptSites } from './kept-sites';
import { type LoginsRoute, PodLogins } from './logins';
import type { TaskSandboxes } from './managed';

type Log = (level: 'error' | 'warn' | 'info' | 'debug', msg: string, extra?: Record<string, unknown>) => void;

/** What fixes a pod's sandbox for its life (HN-W03): two turns with the same shape share a pod. */
export interface PodShape {
  /** The person's profile (`HERMES_HOME`): the pod's only writable state. */
  profile: string;
  /** `hermes` (absolute, inside one of `installs`). */
  bin: string;
  /** Hermes, its Python, the plugin and what they read (read-only). */
  installs: readonly string[];
  readable: readonly string[];
  /** Folders first on the pod's `PATH` (agent-browser beside `hermes`). */
  path: readonly string[];
  /** The pod's environment (HN-W03): never a token, a Vault value or a turn's path. */
  env: Readonly<Record<string, string>>;
  /**
   * The sign-in the pod's model clients use (HN-W03), fixed for its life: Claude's config home (read-write) and its
   * variables, or the person's API key file (read-only). Null: the turn needs none (ChatGPT's login is in the profile,
   * the AI gateway's token comes through the forwarder) and fits any pod; another one waits for an idle restart.
   */
  credential: PodCredential | null;
  /** Paths never visible, even inside a mounted one. */
  denied: readonly string[];
  /** Whombat's MCP endpoint (each session's MCP bridge reaches it through the pod's MCP bridge). */
  mcpUrl: string;
  /** What every turn of the person may reach; the live turns' own grants are added while they run (HN-W15). */
  egress: EgressPolicy;
}

export interface PodCredential {
  home: string | null;
  files: readonly string[];
  env: Readonly<Record<string, string>>;
}

/** Prefix on every per-connection attempt reference issued to Digger turns in a pod. */
export const DIGGER_ATTEMPT_REF_PREFIX = 'digger-att-';
/** Default live Digger turns per pod (mirrors Hermes's 4-thread pod cap). */
export const DEFAULT_DIGGER_POD_TURNS = 4;
/** Maximum live Digger turns per pod (mirrors `WHOMBAT_POD_TURNS`). */
export const MAX_DIGGER_POD_TURNS = 16;

/** What a turn brings to the pod: routed by Hermes session or by a Digger connection's attempt reference. */
export interface PodTurnRoutes {
  dispatchId: string;
  /** The dispatch attempt number (1-based), carried for per-attempt binding diagnostics. */
  attempt?: number;
  /** The turn's part of its commands (`commands/turn.ts`): the pod's commands service routes its session's there. */
  commands: TurnCommands | null;
  logins: Pick<LoginsRoute, 'entries' | 'fetchSecret' | 'ask'> | null;
  /** The agent's kept sites in this turn (kept-sites.md: a person's turn with the pod's browser); none: refused. */
  keptSites?: TurnKeptSites | null;
  /** The agent token, for a turn through the AI gateway. */
  gatewayToken: string | null;
  /** What the turn's model, keys and web access need to reach. */
  egress: EgressPolicy;
}

/** A turn admitted to the pod. */
export interface PodTurn {
  readonly profile: string;
  /** Whombat's MCP endpoint as processes inside the pod reach it. */
  readonly mcpUrl: string | undefined;
  /** The pod's spare `hermes acp`, its session's folder (`cwd`) made as a placeholder. */
  spawnAcp(cwd: string): ChildProcessWithoutNullStreams;
  /**
   * Opens one JSON-lines connection to the pod's warm Digger engine, starting Digger lazily if needed.
   * Binds commands, logins and gateway credential routing to a fresh attempt reference that is revoked as soon as
   * the connection closes.
   */
  connect(cwd: string, signal?: AbortSignal): Promise<PodDiggerConnection>;
  /** The Hermes session the turn runs in: from now on its tool calls reach this turn's things. */
  bind(session: string): void;
  /** Where the pod's commands are (a turn's own folder for its sockets, the browser's host); null without commands. */
  readonly commands: CommandsPlace | null;
  /** The person's browser (`browser_preview` drives it too); null without one. */
  readonly browser: Browser | null;
  /** True when this turn started or restarted the pod; false when it joined a warm running pod. */
  readonly opened: boolean;
  /** True when this turn waited behind another turn, pod boot, restart, or quiesce before entering. */
  readonly waited: boolean;
  /** The pod's cgroup directory on the host, for memory sampling; null when unavailable. */
  readonly cgroupPath: string | null;
  /** The turn ended: its session and attempt references reach nothing of it any more, and its slot is free. */
  release(): Promise<void>;
}

export interface PodManagerDeps {
  sandboxes: TaskSandboxes;
  /**
   * How Hermes's gateway and viewer start (`hermes <args>`), asked at each pod's start: `gateway` null for the scripted
   * Hermes, which has none.
   */
  hermes: () => { gateway: readonly string[] | null; acp: readonly string[] };
  /** How the pod's Digger engine starts and what paths it reads; null when Digger isn't available here. */
  digger?: () => PodDiggerConfig | null;
  /** The runner's private folder for the pods' control files (`<runner tmp>/pods`). */
  stateDir: string;
  /** Hermes's root (`WHOMBAT_HERMES_ROOT`): the profile lock. */
  hermesRoot: string;
  /** Roots where turn folders live (the workspaces): at their own paths in the pod and the commands' holder. */
  roots: () => readonly string[];
  /**
   * The box's side of the agent's commands: with it the pod runs them; without (tests on an unwalled sandbox)
   * Hermes's terminal is off.
   */
  commands?: CommandsBox;
  /** Whether a Chromium is where the commands run (the person's browser). */
  chromium?: boolean;
  /**
   * The server's kept sites for the pod's browser: restore into each fresh Chromium, renew a used site.
   * None: nothing is restored or renewed, and no turn keeps a site.
   */
  keptSites?: Required<Pick<RunnerApi, 'keptSiteRestore' | 'keptSiteRenew'>> | null;
  /** Where the pod's browser runs (default: its commands' wrapper, `browserHost`); tests give a stand-in Chromium. */
  browserHost?: (place: CommandsPlace, ownSocket: string) => BrowserHost;
  /** The browser watchdog's timings (default `BROWSER_WATCH`); tests make them short. */
  browserWatch?: BrowserWatchTimings;
  /** The server's origin, for the pod's AI-gateway forwarder. */
  serverUrl: string;
  log: Log;
  /** Live turns at once across the pod (default 4). */
  cap?: number;
  /** Live Digger turns at once per pod (default 4, configurable up to `MAX_DIGGER_POD_TURNS` = 16). */
  diggerCap?: number;
  /** Keep one prewarmed credential-free spare `claude` per pod in Digger (default true). */
  diggerClaudeSpare?: boolean;
  /** How long an ended turn's egress and gateway token stay for Hermes's review after its answer (default 2 min). */
  lingerMs?: number;
  /** Stop a pod after this long with no live turn (default 15 minutes). */
  idleMs?: number;
  /** Stop a pod once idle past this age (default 12 hours). */
  maxAgeMs?: number;
  /** How long `pod-init` may take to serve (default 60 s). */
  startMs?: number;
  /** How long a stop may take before the cgroup is killed (default 10 s). */
  stopMs?: number;
  /** How long a pod waits for its profile's lock (a Hermes-home step running; default 10 minutes). */
  lockWaitMs?: number;
  /** The pod's sandbox limits (`WHOMBAT_POD_MEMORY_MB`). */
  limits?: SandboxTask['limits'];
  /**
   * How long a stop waits for Hermes's memory and skill review of an ended turn (HN-W13: its marker in the profile,
   * HN-08) before the pod goes (default 2 minutes); an idle stop or a Hermes-home step never cuts one short sooner.
   */
  reviewWaitMs?: number;
  /** How often that wait looks at the marker again (default 250 ms; tests shorten it). */
  reviewPollMs?: number;
  now?: () => number;
}

const SOCKET_PATH_MAX = 100;
/** A line the engine wrote about its work, as `pod-init` passes it on (`digger 19: digger: review …`). */
const ENGINE_LINE = /^digger \d+: digger: /;
/** How long a stop waits for the kept sites' renewal before the pod goes. */
const KEPT_RENEW_STOP_MS = 30_000;

/** The pod's name for a profile: short (socket paths), stable. */
export function podName(profile: string): string {
  return `pod_${createHash('sha256').update(profile).digest('hex').slice(0, 16)}`;
}

const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sortedEntries = (o: object) =>
  Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));

/**
 * Two shapes can share a pod when everything but the egress (which follows the turns) and the credential (`fits`) is the
 * same.
 */
export function shapeKey(shape: PodShape): string {
  const { egress: _egress, credential: _credential, ...fixed } = shape;
  return digest(sortedEntries({ ...fixed, env: sortedEntries(fixed.env) }));
}

function credentialKey(c: PodCredential | null): string | null {
  return c ? digest({ home: c.home, files: [...c.files].sort(), env: sortedEntries(c.env) }) : null;
}

/**
 * Whether a turn of `shape` may run in `pod`: the same shape, its sign-in the pod's (or none needed) and that sign-in's
 * home the one the pod mounted (`stamp`, the home's inode now), the pod not retired by a sign-in change.
 */
function fits(pod: Pod, shape: PodShape, stamp: string | null): boolean {
  if (pod.retiring || pod.key !== shapeKey(shape)) return false;
  const want = credentialKey(shape.credential);
  if (want === null) return true;
  return want === credentialKey(pod.shape.credential) && stamp === pod.credentialStamp;
}

/**
 * A credential home's identity on disk (device, inode and birth time: an inode number may come back for a directory made
 * again at once), or null when there is none.
 */
async function credentialStamp(credential: PodCredential | null): Promise<string | null> {
  if (!credential?.home) return null;
  const st = await stat(credential.home, { bigint: true }).catch(() => null);
  return st ? `${st.dev}:${st.ino}:${st.birthtimeNs}` : null;
}

interface AttemptBinding {
  readonly ref: string;
  readonly turn: LiveTurn;
  revoked: boolean;
}

interface LiveTurn {
  routes: PodTurnRoutes;
  engine: AgentEngine;
  session: string | null;
  admitted: number;
  /** Its thread (one turn per thread). */
  threads: readonly string[];
  /** Active per-connection attempt bindings for Digger turns, revoked immediately on close or release. */
  readonly bindings: Set<AttemptBinding>;
  /** Open Digger connections for this turn, closed on release if still open. */
  readonly connections: Set<PodDiggerConnection>;
}

/** A closed Digger attempt's gateway token, kept for its review after the answer (model calls only), for a while. */
interface LingeringAttempt {
  token: string;
  until: number;
}

/** What a turn leaves for the review after its answer: its egress and (Hermes's) gateway token, for a while. */
interface Lingering {
  egress: EgressPolicy;
  gatewayToken: string | null;
  until: number;
}

type PodState = 'starting' | 'running' | 'stopping' | 'stopped';

class Pod {
  readonly name: string;
  readonly key: string;
  readonly shape: PodShape;
  state: PodState = 'starting';
  startedAt = 0;
  readonly turns = new Set<LiveTurn>();
  readonly sessions = new Map<string, LiveTurn>();
  /** Per-connection Digger attempt bindings, removed immediately when the connection closes. */
  readonly attemptBindings = new Map<string, AttemptBinding>();
  /** Closed attempts' gateway tokens, by attempt reference, until their review after the answer has had its time. */
  readonly lingeringAttempts = new Map<string, LingeringAttempt>();
  lingering: Lingering[] = [];
  /** A sign-in of the person changed (`retire`): no new turn here, the pod stops once idle. */
  retiring = false;
  /** Its credential home as it was mounted (inode): a sign-in that made the home again leaves the mount stale. */
  credentialStamp: string | null = null;
  session: SandboxSession | null = null;
  /** `pod-init`'s exit (the stop waits for it before the cgroup goes). */
  exited: Promise<void> | null = null;
  socket = '';
  ready: Promise<void> | null = null;
  /** The start itself, settled (never rejects): a stop runs the closers only after it, so none is pushed too late. */
  booted: Promise<void> | null = null;
  /** Aborted by a stop: a start still running gives up at its next step. */
  readonly halt = new AbortController();
  stopped: Promise<void> | null = null;
  idleTimer: NodeJS.Timeout | null = null;
  readonly closers: (() => Promise<void>)[] = [];
  /** The agent's commands here, and the person's browser. */
  commands: CommandsPlace | null = null;
  browser: Browser | null = null;
  /** The sites its browser keeps signed in, with the browser; and the renewal running now. */
  kept: PodKeptSites | null = null;
  keptWork: Promise<void> = Promise.resolve();
  /** The last lines of its log (journal on a failure). */
  readonly tail: string[] = [];

  constructor(shape: PodShape) {
    this.shape = shape;
    this.name = podName(shape.profile);
    this.key = shapeKey(shape);
  }

  /**
   * Resolves the gateway agent token for a pod request:
   * - A Digger attempt reference (`digger-att-*`) resolves strictly to that attempt: live, or closed while its review
   *   after the answer may still run. It never falls back to another turn's token.
   * - Otherwise (Hermes's placeholder key), returns the newest live Hermes turn's token or a lingering Hermes turn's.
   */
  gatewayToken(now: number, presented: string | null = null): string | null {
    if (presented?.startsWith(DIGGER_ATTEMPT_REF_PREFIX)) {
      const binding = this.attemptBindings.get(presented);
      if (binding && !binding.revoked) return binding.turn.routes.gatewayToken;
      const left = this.lingeringAttempts.get(presented);
      return left && left.until > now ? left.token : null;
    }
    let best: LiveTurn | null = null;
    for (const t of this.turns) {
      if (t.engine === 'digger') continue;
      if (t.routes.gatewayToken && (!best || t.admitted >= best.admitted)) best = t;
    }
    if (best?.routes.gatewayToken) return best.routes.gatewayToken;
    const left = this.lingering.filter((l) => l.until > now && l.gatewayToken);
    return left.at(-1)?.gatewayToken ?? null;
  }

  /** Resolves a `PodLogins` session key to its live turn (supports both Hermes session ids and Digger attempt refs). */
  turnForRoute(session: string): LiveTurn | undefined {
    if (session.startsWith(DIGGER_ATTEMPT_REF_PREFIX)) {
      const binding = this.attemptBindings.get(session);
      return binding && !binding.revoked ? binding.turn : undefined;
    }
    return this.sessions.get(session);
  }

  /** The person's egress, the live turns' grants and those of turns whose review may still run. */
  egress(now: number): EgressPolicy {
    return joinPolicies([
      this.shape.egress,
      ...[...this.turns].map((t) => t.routes.egress),
      ...this.lingering.filter((l) => l.until > now).map((l) => l.egress),
    ]);
  }
}

/** Active `PodManager` instances that currently hold a running pod, used by standalone `forgetDiggerSession`. */
const activePodManagers = new Set<PodManager>();

/**
 * Runner-side hook to drop a Digger session's warm in-memory copy from whichever active pod matches `podKey`
 * (the person's profile directory path, `podName(profile)`, or `'person'`). Never starts a stopped pod or a cold
 * Digger engine; returns true if a running Digger evicted a warm copy.
 */
export async function forgetDiggerSession(
  podKey: string,
  sessionId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  let dropped = false;
  for (const manager of [...activePodManagers]) {
    if (await manager.forgetDiggerSession(podKey, sessionId, signal)) dropped = true;
  }
  return dropped;
}

/** A folder for unix sockets: `want`, or a short private one under /tmp when a socket there would be too long. */
async function socketDir(want: string, remove: string[]): Promise<string> {
  if (Buffer.byteLength(join(want, 'logins.sock')) <= SOCKET_PATH_MAX) {
    await mkdir(want, { recursive: true, mode: 0o700 });
    return want;
  }
  const dir = await mkdtemp(join('/tmp', 'wbpod-'));
  remove.push(dir);
  return dir;
}

export class PodManager {
  readonly #deps: PodManagerDeps;
  /** The pod, while one runs (or starts, or stops). */
  #pod: Pod | null = null;
  /** Hermes-home steps quiescing the pod (HN-W11): no turn is admitted meanwhile. */
  #draining = 0;
  /** Whoever waits for a change (a slot, a stop, a drain lifted). */
  #waiters: (() => void)[] = [];
  #closed = false;

  constructor(deps: PodManagerDeps) {
    this.#deps = deps;
  }

  get cap(): number {
    return Math.max(1, this.#deps.cap ?? 4);
  }

  /** Maximum live Digger turns per pod (defaults to `cap`, clamped to `1..min(cap, MAX_DIGGER_POD_TURNS)`). */
  get diggerCap(): number {
    const raw = this.#deps.diggerCap;
    const configured =
      typeof raw === 'number' && Number.isFinite(raw)
        ? Math.floor(raw)
        : Math.min(this.cap, MAX_DIGGER_POD_TURNS);
    return Math.min(this.cap, MAX_DIGGER_POD_TURNS, Math.max(1, configured));
  }

  /** Whether Digger inside the pod keeps a prewarmed credential-free spare `claude` process (default true). */
  get diggerClaudeSpare(): boolean {
    return this.#deps.diggerClaudeSpare ?? true;
  }

  #now(): number {
    return (this.#deps.now ?? Date.now)();
  }

  #changed(): void {
    for (const wake of this.#waiters.splice(0)) wake();
  }

  /** Resolves on the next change; rejects when `signal` aborts. */
  #change(signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'));
      const wake = () => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      };
      const onAbort = () => {
        this.#waiters = this.#waiters.filter((w) => w !== wake);
        reject(signal?.reason ?? new Error('aborted'));
      };
      this.#waiters.push(wake);
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  /** The pod now, if any (status, tests). */
  pods(): { profile: string; state: PodState; turns: number; sessions: string[] }[] {
    const p = this.#pod;
    return p
      ? [{ profile: p.shape.profile, state: p.state, turns: p.turns.size, sessions: [...p.sessions.keys()] }]
      : [];
  }

  /**
   * A slot in the pod for a turn: the pod started when there is none, restarted when idle and of
   * another shape, with another sign-in or too old; waits while `cap` turns live, while a Digger turn is already
   * running (`diggerCap`), while the pod restarts, or while a Hermes-home step runs. Rejects when `signal` aborts or
   * the pod can't start.
   */
  async admit(
    shape: PodShape,
    routes: PodTurnRoutes,
    signal?: AbortSignal,
    options: { threads?: readonly string[]; engine?: AgentEngine } = {},
  ): Promise<PodTurn> {
    const threads = options.threads ?? [];
    const engine: AgentEngine = options.engine ?? DEFAULT_AGENT_ENGINE;
    const stamp = shape.credential?.home ? await credentialStamp(shape.credential) : null;
    let waited = false;
    let opened = false;
    for (;;) {
      if (this.#closed) throw new Error('the runner is stopping');
      if (signal?.aborted) throw signal.reason ?? new Error('aborted');
      if (this.#draining) {
        waited = true;
        await this.#change(signal);
        continue;
      }
      const pod = this.#pod;
      if (pod && (pod.state === 'stopping' || pod.state === 'stopped')) {
        waited = true;
        // A Stop while the pod stops ends the wait at once; the pod goes on stopping.
        await untilAborted(pod.stopped as Promise<void>, signal);
        continue;
      }
      const fitting = pod ? fits(pod, shape, stamp) : true;
      if (pod && pod.turns.size === 0 && (!fitting || this.#tooOld(pod))) {
        this.#deps.log('info', `pod ${pod.name}: restarting (${!fitting ? 'another shape' : 'its age'})`);
        await untilAborted(this.#stop(pod), signal);
        continue;
      }
      // One turn per thread, and at most `diggerCap` live Digger turns per pod.
      const sameThread = pod && [...pod.turns].some((t) => t.threads.some((x) => threads.includes(x)));
      const diggerTurns = pod ? [...pod.turns].filter((t) => t.engine === 'digger').length : 0;
      const atDiggerCap = engine === 'digger' && diggerTurns >= this.diggerCap;
      if (pod && (!fitting || pod.turns.size >= this.cap || atDiggerCap || sameThread)) {
        waited = true;
        await this.#change(signal);
        continue;
      }
      if (pod && pod.state === 'starting') waited = true;
      const startedHere = !pod;
      const target = pod ?? this.#start(shape, { lazyHermes: engine === 'digger' });
      if (startedHere) opened = true;
      const live: LiveTurn = {
        routes,
        engine,
        session: null,
        admitted: this.#now(),
        threads,
        bindings: new Set(),
        connections: new Set(),
      };
      target.turns.add(live);
      if (target.idleTimer) clearTimeout(target.idleTimer);
      target.idleTimer = null;
      target.session?.setEgress(target.egress(this.#now()));
      const ready = target.ready ?? Promise.resolve();
      try {
        // A Stop while the pod starts ends the wait at once; the pod goes on starting for the turns after.
        await untilAborted(ready, signal);
      } catch (err) {
        target.turns.delete(live);
        // The grants it opened above go with it.
        target.session?.setEgress(target.egress(this.#now()));
        this.#changed();
        // Left without a turn by a Stop: once it runs it stops after the idle time, like a pod whose turns ended.
        if (signal?.aborted)
          void ready.then(
            () => {
              if (target.turns.size === 0 && target.state === 'running' && !target.idleTimer)
                this.#idle(target);
            },
            () => {},
          );
        throw err;
      }
      if (target.state !== 'running') {
        // It died before this turn could use it: the next one starts. Its grants go, and whoever waited looks again.
        target.turns.delete(live);
        target.session?.setEgress(target.egress(this.#now()));
        this.#changed();
        continue;
      }
      target.session?.setEgress(target.egress(this.#now()));
      return this.#lease(target, live, { opened, waited });
    }
  }

  #tooOld(pod: Pod): boolean {
    return pod.state === 'running' && this.#now() - pod.startedAt >= (this.#deps.maxAgeMs ?? 12 * 3_600_000);
  }

  #lease(pod: Pod, live: LiveTurn, meta: { opened: boolean; waited: boolean }): PodTurn {
    let released = false;
    return {
      profile: pod.shape.profile,
      mcpUrl: pod.session?.mcpUrl,
      spawnAcp: (cwd) => podAcpProcess(pod.socket, cwd),
      connect: async (cwd, signal) => {
        if (released) throw new Error('this turn has already ended');
        const { socket } = await podDiggerConnect(pod.socket, { cwd, ...(signal ? { signal } : {}) });
        if (released || pod.state !== 'running') {
          socket.destroy();
          throw new Error('this turn has already ended');
        }
        const ref = `${DIGGER_ATTEMPT_REF_PREFIX}${randomBytes(18).toString('hex')}`;
        const binding: AttemptBinding = { ref, turn: live, revoked: false };
        pod.attemptBindings.set(ref, binding);
        live.bindings.add(binding);
        if (live.routes.commands) pod.commands?.bind(ref, live.routes.commands);
        const revoke = () => {
          if (binding.revoked) return;
          binding.revoked = true;
          pod.attemptBindings.delete(ref);
          this.#lingerAttempt(pod, binding);
          live.bindings.delete(binding);
          if (live.routes.commands) pod.commands?.unbind(ref, live.routes.commands);
          live.connections.delete(conn);
        };
        const conn: PodDiggerConnection = {
          socket,
          attemptRef: ref,
          close: () => {
            revoke();
            if (!socket.destroyed) socket.destroy();
          },
        };
        live.connections.add(conn);
        socket.once('close', revoke);
        return conn;
      },
      commands: pod.commands,
      browser: pod.browser,
      opened: meta.opened,
      waited: meta.waited,
      cgroupPath: pod.session?.cgroupPath() ?? null,
      bind: (session) => {
        if (released) return;
        if (live.session) pod.sessions.delete(live.session);
        const other = pod.sessions.get(session);
        // One live turn per session: a turn naming a session another live turn has takes nothing of it.
        if (other && other !== live) {
          this.#deps.log('warn', `pod ${pod.name}: session already bound to ${other.routes.dispatchId}`, {
            dispatchId: live.routes.dispatchId,
          });
          return;
        }
        live.session = session;
        pod.sessions.set(session, live);
        if (live.routes.commands) pod.commands?.bind(session, live.routes.commands);
      },
      release: async () => {
        if (released) return;
        released = true;
        // Close any still-open Digger connections and revoke every attempt binding before freeing the slot.
        for (const conn of [...live.connections]) conn.close();
        for (const binding of [...live.bindings]) {
          binding.revoked = true;
          pod.attemptBindings.delete(binding.ref);
          this.#lingerAttempt(pod, binding);
          if (live.routes.commands) pod.commands?.unbind(binding.ref, live.routes.commands);
        }
        live.bindings.clear();
        live.connections.clear();
        if (live.session && pod.sessions.get(live.session) === live) pod.sessions.delete(live.session);
        if (live.routes.commands) pod.commands?.release(live.routes.commands);
        pod.turns.delete(live);
        this.#linger(pod, live);
        // The turn's logins go with it (HE-S141); its policy stays for the review after the answer (HN-W13).
        if (live.session)
          await rm(join(pod.shape.profile, 'whombat-turns', live.session, 'logins.json'), {
            force: true,
          }).catch(() => {});
        if (pod.turns.size === 0 && pod.retiring && pod.state === 'running') void this.#stop(pod);
        if (pod.turns.size === 0) {
          // Hermes's own credential store goes when no turn runs (HE-S141).
          await rm(join(pod.shape.profile, 'vault'), { recursive: true, force: true }).catch(() => {});
          if (pod.state === 'running') {
            if (this.#tooOld(pod)) void this.#stop(pod);
            else this.#idle(pod);
          }
        }
        pod.session?.setEgress(pod.egress(this.#now()));
        this.#changed();
        // A kept site the turn used stays kept for its hours from now (in the background: the turn goes on ending).
        if (pod.state === 'running') void this.#renewKept(pod);
      },
    };
  }

  /**
   * Renews the pod's kept sites that have a page open (kept-sites.md), one renewal after another; in `browser`, the
   * pod's by default.
   */
  #renewKept(pod: Pod, browser: KeptSitesBrowser | null = pod.browser): Promise<void> {
    const kept = pod.kept;
    if (!kept || !browser) return pod.keptWork;
    pod.keptWork = pod.keptWork
      .then(() => kept.renew(browser))
      .catch((err: unknown) =>
        this.#deps.log(
          'warn',
          `kept sites ${pod.name}: couldn’t renew (${err instanceof Error ? err.message : String(err)})`,
        ),
      );
    return pod.keptWork;
  }

  /**
   * Keeps an ended turn's egress for the review after its answer, then drops it. Hermes's gateway token stays with it
   * (Hermes's review presents the placeholder key); Digger's lingers only behind its own attempt reference.
   */
  #linger(pod: Pod, live: LiveTurn): void {
    const ms = this.#deps.lingerMs ?? TURN_REVIEW_WINDOW_MS;
    if (ms <= 0) return;
    const until = this.#now() + ms;
    const gatewayToken = live.engine === 'digger' ? null : live.routes.gatewayToken;
    pod.lingering = pod.lingering.filter((l) => l.until > this.#now());
    pod.lingering.push({ egress: live.routes.egress, gatewayToken, until });
    const timer = setTimeout(() => {
      pod.lingering = pod.lingering.filter((l) => l.until > this.#now());
      if (pod.state === 'running') pod.session?.setEgress(pod.egress(this.#now()));
    }, ms + 1);
    timer.unref?.();
  }

  /**
   * Keeps a closed Digger attempt's gateway token for its review after the answer, and nothing else: its commands and
   * logins went with the connection. The review is capped well inside this time.
   */
  #lingerAttempt(pod: Pod, binding: AttemptBinding): void {
    const ms = this.#deps.lingerMs ?? TURN_REVIEW_WINDOW_MS;
    const token = binding.turn.routes.gatewayToken;
    if (ms <= 0 || !token) return;
    const until = this.#now() + ms;
    pod.lingeringAttempts.set(binding.ref, { token, until });
    const timer = setTimeout(() => {
      const left = pod.lingeringAttempts.get(binding.ref);
      if (left && left.until <= this.#now()) pod.lingeringAttempts.delete(binding.ref);
    }, ms + 1);
    timer.unref?.();
  }

  #idle(pod: Pod): void {
    if (pod.idleTimer) clearTimeout(pod.idleTimer);
    pod.idleTimer = setTimeout(
      () => {
        pod.idleTimer = null;
        if (pod.turns.size === 0 && pod.state === 'running') {
          this.#deps.log('info', `pod ${pod.name}: idle, stopping`);
          void this.#stop(pod);
        }
      },
      this.#deps.idleMs ?? 15 * 60_000,
    );
    pod.idleTimer.unref?.();
  }

  /**
   * Quiesces the pod for a Hermes-home step (HE-38, HN-W11): no turn is admitted until the returned function runs;
   * running turns end first, then the pod stops (its lock with it). Rejects when `signal` aborts (nothing held).
   */
  async quiesce(signal?: AbortSignal): Promise<() => void> {
    this.#draining++;
    let lifted = false;
    const lift = () => {
      if (lifted) return;
      lifted = true;
      this.#draining--;
      this.#changed();
    };
    try {
      for (;;) {
        const pod = this.#pod;
        if (!pod) break;
        // A stop may wait for a review (HN-W13): the step waits for it only as long as it waits at all.
        if (pod.state === 'stopping' || pod.state === 'stopped') {
          await untilAborted(pod.stopped as Promise<void>, signal);
          continue;
        }
        if (pod.turns.size === 0) {
          await untilAborted(this.#stop(pod), signal);
          continue;
        }
        await this.#change(signal);
      }
    } catch (err) {
      lift();
      throw err;
    }
    return lift;
  }

  /**
   * A sign-in changed (a sign-out, a new login: HN-W11): the pod takes no new turn and stops once its turns ended — at
   * once when idle — so the next turn starts one with the sign-in as it is now, and nothing of the old one lives on in
   * Hermes (the ChatGPT login's second removal then gets the profile, HN-C04).
   */
  retire(): void {
    const pod = this.#pod;
    if (!pod || pod.state === 'stopping' || pod.state === 'stopped') return;
    pod.retiring = true;
    this.#deps.log('info', `pod ${pod.name}: a sign-in changed, stopping once idle`);
    if (pod.turns.size === 0 && pod.state === 'running') void this.#stop(pod);
    this.#changed();
  }

  /** Whether the pod has a live turn (the Hermes-home steps' `polite` take waits then). */
  busy(): boolean {
    return (this.#pod?.turns.size ?? 0) > 0;
  }

  /**
   * Asks the running Digger engine in this pod (when `podKey` matches the profile path, `podName(profile)` or
   * `'person'`) to drop its warm copy of `sessionId`. Never starts a stopped pod or a cold Digger engine.
   */
  async forgetDiggerSession(podKey: string, sessionId: string, signal?: AbortSignal): Promise<boolean> {
    const pod = this.#pod;
    if (pod?.state !== 'running' || !pod.socket) return false;
    if (podKey !== pod.shape.profile && podKey !== pod.name && podKey !== 'person') return false;
    return forgetDiggerSessionOnPod(pod.socket, sessionId, { ...(signal ? { signal } : {}) });
  }

  /** The pod stops (runner shutdown). */
  async close(): Promise<void> {
    this.#closed = true;
    this.#changed();
    if (this.#pod) await this.#stop(this.#pod);
    activePodManagers.delete(this);
  }

  #start(shape: PodShape, options: { lazyHermes?: boolean } = {}): Pod {
    const pod = new Pod(shape);
    this.#pod = pod;
    activePodManagers.add(this);
    const boot = this.#boot(pod, options);
    pod.booted = boot.then(
      () => {},
      () => {},
    );
    pod.ready = boot.then(
      () => {
        if (pod.state !== 'starting') return;
        pod.state = 'running';
        pod.startedAt = this.#now();
        this.#deps.log('info', `pod ${pod.name}: running`);
        this.#changed();
      },
      async (err: unknown) => {
        // Stopped from outside while it started (a step, the runner's close): it gave up on purpose, and the turns
        // that waited for it see it gone and start the next pod, as after any stop.
        if (pod.halt.signal.aborted) return this.#stop(pod);
        this.#deps.log(
          'error',
          `pod ${pod.name}: couldn’t start (${String(err)}) ${pod.tail.slice(-3).join(' ')}`,
        );
        await this.#stop(pod);
        throw err;
      },
    );
    pod.ready.catch(() => {});
    return pod;
  }

  async #boot(pod: Pod, options: { lazyHermes?: boolean } = {}): Promise<void> {
    const deps = this.#deps;
    const { shape } = pod;
    const started = this.#now();
    const remove: string[] = [];
    // A stop can come while the pod starts (a Stop, a Hermes-home step, `pod-init` dying): after each step the start
    // gives up, and the stop, which waits for the start to end, runs every closer pushed so far.
    const going = () => {
      if (pod.state !== 'starting') throw new Error('the pod stopped while it started');
    };
    pod.closers.push(async () => {
      for (const d of remove) await rm(d, { recursive: true, force: true }).catch(() => {});
    });
    await mkdir(deps.stateDir, { recursive: true, mode: 0o700 });
    await chmod(deps.stateDir, 0o700).catch(() => {});
    going();
    const base = join(realpathSync(deps.stateDir), pod.name);
    await rm(base, { recursive: true, force: true });
    remove.push(base);
    const run = join(base, 'run');
    await mkdir(run, { recursive: true, mode: 0o700 });
    const ctl = await socketDir(join(base, 'ctl'), remove);
    going();
    // Hermes's rule (one process per profile): the pod holds the profile for its life (HN-W10).
    const lock = await lockHermesProfile(deps.hermesRoot, shape.profile, {
      holder: pod.name,
      waitMs: deps.lockWaitMs ?? 10 * 60_000,
      signal: pod.halt.signal,
    });
    pod.closers.push(() => lock.release());
    going();
    // No Hermes runs on the profile now: a review marker left here is a killed one's (HN-08).
    await rm(join(shape.profile, HERMES_REVIEW_DIR), { recursive: true, force: true });
    going();
    const node = deps.sandboxes.node;
    // The agent's commands and the person's browser (one-person.md OP-07, OP-S113).
    const commands = await this.#commands(pod, base, ctl);
    going();
    // The routers: Hermes sessions and Digger per-attempt references both route through here.
    const logins = await PodLogins.open(join(ctl, 'logins.sock'), deps.log, (session) => {
      const turn = pod.turnForRoute(session);
      if (!turn) return null;
      const { logins, keptSites } = turn.routes;
      // Kept sites need the pod's browser and the turn's say (a person's turn); logins aren't needed for them.
      const kept = keptSites && pod.kept && pod.browser ? pod.kept.route(pod.browser, keptSites) : undefined;
      if (!logins && !kept) return null;
      return {
        dispatchId: turn.routes.dispatchId,
        entries: logins?.entries ?? new Set<string>(),
        fetchSecret: logins?.fetchSecret ?? (() => Promise.reject(new Error('no logins this turn'))),
        ask: logins?.ask,
        kept,
      };
    });
    pod.closers.push(() => logins.close());
    going();
    const forwarder = await GatewayForwarder.open(
      {
        serverUrl: deps.serverUrl,
        tmpRoot: base,
        log: deps.log,
        authToken: (presented) => pod.gatewayToken(this.#now(), presented),
      },
      pod.name,
    );
    pod.closers.push(() => forwarder.close());
    going();
    const place = commands.place;
    const digger = deps.digger?.() ?? null;
    const task: SandboxTask = {
      id: pod.name,
      cwd: run,
      writeCwd: true,
      stateDirs: [shape.profile, ...(place?.stateDirs ?? [])],
      installs: [...new Set([...shape.installs, ...(digger?.installs ?? [])])],
      readable: [
        ...new Set([
          ...shape.readable,
          ...(shape.credential?.files ?? []),
          dirname(POD_INIT_PATH),
          ...(place?.readable ?? []),
          ...(digger?.readable ?? []),
        ]),
      ],
      denied: [...shape.denied],
      ...(shape.credential?.home ? { credentialHome: shape.credential.home } : {}),
      env: { ...shape.env, ...(shape.credential?.env ?? {}), ...(place?.env ?? {}), WHOMBAT_POD: '1' },
      path: [...shape.path],
      ...(place ? { commands: place.sandbox } : {}),
      ...(commands.browser ? { browser: { socket: commands.browser.socket } } : {}),
      logins: { socket: join(ctl, 'logins.sock') },
      gateway: { socket: forwarder.socket },
      egress: pod.egress(this.#now()),
      mcpUrl: shape.mcpUrl,
      pod: true,
      ...(deps.limits ? { limits: deps.limits } : {}),
    };
    pod.credentialStamp = await credentialStamp(shape.credential);
    going();
    const session = await deps.sandboxes.open(task);
    pod.session = session;
    pod.closers.push(() => session.close());
    going();
    pod.socket = join(run, 'pod.sock');
    const hermes = deps.hermes();
    const config = {
      socket: pod.socket,
      hermes: shape.bin,
      gateway: hermes.gateway,
      acp: hermes.acp,
      spares: 1,
      cwd: run,
      ...(options.lazyHermes ? { lazyHermes: true } : {}),
      ...(digger
        ? {
            digger: {
              node,
              args: [
                ...digger.args,
                '--max-turns',
                String(this.diggerCap),
                ...(this.diggerClaudeSpare ? [] : ['--no-claude-spare']),
              ],
              socket: join(run, 'dg.sock'),
            },
          }
        : {}),
      // The commands' holder and wrapper, once the sandbox made the commands' cgroup (a stand-in sandbox of
      // tests makes none: no holder there).
      ...(place && session.commandsCgroup() !== null
        ? {
            commands: place.hostConfig({
              bwrap: deps.sandboxes.config.bwrap,
              nsenter: deps.sandboxes.config.nsenter ?? 'nsenter',
              cgroup: session.commandsCgroup(),
            }),
          }
        : {}),
    };
    const init = session.spawn(node, [POD_INIT_PATH, JSON.stringify(config)], {
      cwd: run,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: process.env.LANG ?? 'C.UTF-8' },
    });
    init.stdin.end();
    pod.exited = new Promise<void>((r) => {
      init.once('exit', () => r());
      init.once('error', () => r());
    });
    init.stderr.setEncoding('utf8');
    init.stderr.on('data', (chunk: string) => {
      for (const line of chunk.split('\n')) {
        const text = line.trim();
        if (!text) continue;
        pod.tail.push(text.slice(0, 300));
        if (pod.tail.length > 20) pod.tail.shift();
        // The engine's own lines (what its review saved or why it failed, a refused skill, a compaction) are kept in
        // the journal; the rest of the pod's chatter only while debugging.
        deps.log(ENGINE_LINE.test(text) ? 'info' : 'debug', `pod ${pod.name}: ${text.slice(0, 500)}`);
      }
    });
    init.on('error', (err) => {
      if (pod.state !== 'running') return;
      deps.log('warn', `pod ${pod.name}: pod-init error (${err.message})`);
      void this.#stop(pod);
    });
    init.on('exit', (code, sig) => {
      // While the pod starts, the wait for its readiness below reports the exit and the start's failure stops it.
      if (pod.state !== 'running') return;
      deps.log('warn', `pod ${pod.name}: pod-init exited (${code ?? sig}) ${pod.tail.slice(-3).join(' ')}`);
      // Its turns' viewers are gone with it (their connections closed); the next turn starts a new pod.
      void this.#stop(pod);
    });
    await new Promise<void>((resolve, reject) => {
      let buf = '';
      let settled = false;
      const halt = pod.halt.signal;
      const settle = (err: Error | null) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        init.stdout.off('data', onData);
        init.off('exit', onExit);
        init.off('error', onError);
        halt.removeEventListener('abort', onHalt);
        init.stdout.resume();
        if (err) reject(err);
        else resolve();
      };
      const timer = setTimeout(
        () => settle(new Error('the pod didn’t start in time')),
        deps.startMs ?? 60_000,
      );
      timer.unref?.();
      const onData = (d: Buffer) => {
        buf += d.toString();
        if (!buf.includes('\n')) return;
        settle(buf.startsWith('{"ready":true}') ? null : new Error(`the pod said ${buf.slice(0, 200)}`));
      };
      const onExit = (code: number | null) => settle(new Error(`pod-init exited (${code})`));
      const onError = (err: Error) => settle(new Error(`pod-init couldn’t start (${err.message})`));
      // A stop while `pod-init` comes up ends the wait at once: the stop then ends it and its sandbox.
      const onHalt = () => settle(new Error('the pod stopped while it started'));
      init.stdout.on('data', onData);
      init.once('exit', onExit);
      init.once('error', onError);
      if (halt.aborted) onHalt();
      else halt.addEventListener('abort', onHalt, { once: true });
    });
    going();
    deps.log('info', `pod ${pod.name}: started in ${this.#now() - started} ms`);
  }

  /**
   * The agent's commands in the pod (one-person.md OP-07): their place (folders, sockets, the holder's plan) and the
   * person's browser in their network (OP-S113); none without the box's commands (tests on an unwalled sandbox).
   */
  async #commands(
    pod: Pod,
    base: string,
    ctl: string,
  ): Promise<{ place: CommandsPlace | null; browser: Browser | null }> {
    const box = this.#deps.commands;
    if (!box) return { place: null, browser: null };
    const place = await CommandsPlace.open(box, {
      kind: 'person',
      base,
      node: this.#deps.sandboxes.node,
      skills: join(pod.shape.profile, 'skills'),
      roots: this.#deps.roots(),
    });
    pod.commands = place;
    pod.closers.push(() => place.close());
    if (this.#deps.chromium === false) return { place, browser: null };
    const api = this.#deps.keptSites;
    const kept = api ? new PodKeptSites({ api, log: this.#deps.log, name: pod.name }) : null;
    pod.kept = kept;
    const browser = await Browser.open(
      {
        host: (this.#deps.browserHost ?? browserHost)(place, join(base, 'run', 'pod.sock')),
        socket: join(ctl, 'cdp.sock'),
        log: this.#deps.log,
        ...(this.#deps.browserWatch ? { watch: this.#deps.browserWatch } : {}),
        // Each fresh Chromium starts signed in to the sites the agent keeps (kept-sites.md); one the watchdog ends
        // renews them first, while it still runs, so the next one gets the cookies as they were.
        ...(kept
          ? {
              onStart: (connect: () => Socket) => kept.restore(connect),
              onStop: (connect: () => Socket) => this.#renewKept(pod, { devtools: async () => connect }),
            }
          : {}),
      },
      { name: pod.name, sites: null },
    );
    pod.browser = browser;
    pod.closers.push(() => browser.close());
    return { place, browser };
  }

  /** Waits while the plugin marks a review running in the pod's profile (HN-08), at most `reviewWaitMs`. */
  async #reviewsEnd(pod: Pod): Promise<void> {
    const until = this.#now() + (this.#deps.reviewWaitMs ?? 2 * 60_000);
    const dir = join(pod.shape.profile, HERMES_REVIEW_DIR);
    while (this.#now() < until && (await readdir(dir).catch(() => [] as string[])).length > 0)
      await new Promise((r) => setTimeout(r, this.#deps.reviewPollMs ?? 250).unref?.());
  }

  /** Stops a pod (idempotent): gracefully, then its cgroup; its routers, lock and folders go. */
  #stop(pod: Pod): Promise<void> {
    if (pod.stopped) return pod.stopped;
    const wasRunning = pod.state === 'running' || pod.state === 'starting';
    pod.state = 'stopping';
    if (pod.idleTimer) clearTimeout(pod.idleTimer);
    pod.idleTimer = null;
    pod.sessions.clear();
    for (const binding of pod.attemptBindings.values()) {
      binding.revoked = true;
      if (binding.turn.routes.commands) pod.commands?.unbind(binding.ref, binding.turn.routes.commands);
    }
    pod.attemptBindings.clear();
    pod.halt.abort();
    this.#changed();
    pod.stopped = (async () => {
      // A start still running gives up at its next step; only once it ended has it pushed every closer it will.
      await pod.booted;
      // A review of an ended turn runs on in the gateway (HN-W13): it gets its time before the pod goes.
      if (wasRunning) await this.#reviewsEnd(pod);
      // The kept sites with a page open are renewed while their Chromium still runs (kept-sites.md).
      if (wasRunning && pod.kept) {
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([
          this.#renewKept(pod),
          new Promise<void>((r) => {
            timer = setTimeout(r, KEPT_RENEW_STOP_MS);
            timer.unref?.();
          }),
        ]);
        clearTimeout(timer);
      }
      // Gracefully first (Hermes's gateway ends its sessions' work), then the cgroup.
      const stopMs = this.#deps.stopMs ?? 10_000;
      if (wasRunning && pod.socket && pod.exited) {
        const grace = new Promise<void>((r) => setTimeout(r, stopMs).unref?.());
        await podRequest(pod.socket, 'stop', stopMs).catch(() => {});
        await Promise.race([pod.exited, grace]);
      }
      for (const close of pod.closers.splice(0).reverse()) await close().catch(() => {});
      // What the pod's sessions had of their turns (policies, logins) goes with the pod.
      await rm(join(pod.shape.profile, 'whombat-turns'), { recursive: true, force: true }).catch(() => {});
      pod.state = 'stopped';
      if (this.#pod === pod) {
        this.#pod = null;
        activePodManagers.delete(this);
      }
      this.#deps.log('info', `pod ${pod.name}: stopped`);
      this.#changed();
    })();
    return pod.stopped;
  }
}

/** `p`, or a rejection with `signal`'s reason once it aborts first (`p` goes on). */
function untilAborted<T>(p: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error('aborted'));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener('abort', onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(e);
      },
    );
  });
}
