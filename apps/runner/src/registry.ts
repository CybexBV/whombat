/**
 * The provider registry checks Digger, Hermes and their provider dependencies independently.
 * Readiness is reported with each heartbeat. A claim can offer only engines that can run every
 * advertised provider, because the server can pair any engine with any provider in that claim.
 *
 * - Claude Code (`cliAvailability`): installed → `RunnerStatus.providers`, what Settings → AI shows; the readiness is the
 *   installed client's (`availability`): the person's sign-in is checked per turn. ChatGPT runs no client of its
 *   own: it is ready with Hermes, or with Digger alone, whose ChatGPT sign-ins are Whombat's own steps (they need
 *   util-linux's `flock` for the sign-in's lock).
 * - The models each offers (Whombat model-effort.md ME-04): Claude Code's from the CLI itself once per version — its own
 *   list, without a sign-in, in a throwaway home — ChatGPT's from Hermes's catalog once per Hermes version (the plugin's
 *   `models` step), or Whombat's own copy of it without Hermes; in the background, after a failure again at most every
 *   `modelsRetryMs`. Reported with each check (`ProviderCheck.models`) and kept for the turns.
 *
 * The scripted Hermes runs without a CLI. The server decides whether those turns may run
 * without a sign-in (`WHOMBAT_ALLOW_SCRIPTED`).
 */
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type AgentProvider,
  type Availability,
  type CliKind,
  checkDiggerReadiness,
  checkHermes,
  cliAvailability,
  DIGGER_LABEL,
  DiggerProvider,
  type DiggerProviderOptions,
  type DiggerReadiness,
  defaultDiggerEngineFiles,
  HermesProvider,
  type HermesProviderOptions,
  hermesBin,
  hermesPythonBeside,
  hermesRoot,
  isScriptedHermes,
  listCliModels,
  onPath,
  resolveDiggerPodConfig,
  unavailableKind,
} from '@whombat/agent-runtime';
import { chatgptModels, chatgptStepsOrOwn } from '@whombat/agent-runtime/providers';
import {
  type AgentEngine,
  type AgentProvider as AgentProviderKind,
  AiGatewaySwitches,
  DEFAULT_AGENT_ENGINE,
  type DiggerCheck,
  type HermesCheck,
  type ProviderCheck,
  type ProviderModel,
  type RunnerStatus,
} from '@whombat/core';

/** The subscription providers: Claude and ChatGPT (`codex`). */
export const LIVE_PROVIDERS = ['claude', 'codex'] as const;
type LiveProvider = (typeof LIVE_PROVIDERS)[number];
/** The CLIs checked one each: Claude Code alone (ChatGPT runs no client of its own, HN-04). */
const CLIS: readonly CliKind[] = ['claude'];

export interface ProviderRegistry {
  /** Providers this runner claims dispatches for (the claim body's `providers`); empty while no engine is ready. */
  claims(): AgentProviderKind[];
  /**
   * Agent engines this runner can claim dispatches for (the claim body's `engines`).
   * A claim may include an engine only if it can run every provider in that claim.
   */
  engines?(): AgentEngine[];
  /**
   * The provider that runs an agent configured for `configured`, or null when this runner can't run it now. A turn
   * through the AI gateway (`gateway`) keeps its route even when the switch went off since its claim; `engine` picks
   * between Hermes (default) and Digger.
   */
  for(
    configured: AgentProviderKind,
    options?: { gateway?: boolean; engine?: AgentEngine },
  ): AgentProvider | null;
  /**
   * The burrow's AI gateway switches from the latest heartbeat (AIG-16; null: none, or a server without them). Returns
   * whether what this runner claims for changed, so a waiting claim can end (SUB-53).
   */
  setGateway?(switches: GatewaySwitches | null): boolean;
  /** What was found at startup, for the log. */
  report(): string[];
  /**
   * Hermes here is the scripted stand-in (HE-46): it runs no CLI, so a turn needs no installed client and, when the
   * server sends none, no sign-in.
   */
  hermesScripted?(): boolean;
  /** What the host has, for the heartbeat (docs/decisions/agent-setup.md). */
  status?(): RunnerStatus;
  /**
   * Checks Hermes and the CLIs again: all of them with `force`, else those due — one that isn't ready
   * every `retryMs`, a ready one every `refreshMs`. Returns the lines that changed.
   */
  recheck?(options?: { force?: boolean }): Promise<string[]>;
  /** The models a CLI offers, as it listed them itself (ME-04); null while not known. */
  models?(kind: AgentProviderKind): ProviderModel[] | null;
  /** Resolves once no model list is being read (tests, the startup log). */
  modelsSettled?(): Promise<void>;
}

/** Which providers' turns go through the burrow's AI gateway (the heartbeat response's `gateway`, AIG-16). */
export type GatewaySwitches = AiGatewaySwitches;

/**
 * The heartbeat response's `gateway` (contracts 0.76.0, CT-332), or null when it has none (an older server) or none that
 * reads as one: both off then.
 */
export function gatewaySwitchesOf(
  response: { gateway?: unknown } | null | undefined,
): GatewaySwitches | null {
  const parsed = AiGatewaySwitches.safeParse(response?.gateway);
  return parsed.success ? parsed.data : null;
}

/**
 * How a CLI's readiness is checked instead of `cliAvailability` (passed as `fallback`): a managed runner's installed
 * clients (`RunnerClients.availability`, SUB-49).
 */
export type AvailabilityCheck = (
  kind: CliKind,
  fallback: () => Promise<Availability>,
) => Promise<Availability>;

interface CliEntry {
  check: ProviderCheck;
  checkedAt: number;
}

/** One CLI check (or `availability`'s) as a `ProviderCheck`. */
async function checkCli(
  kind: CliKind,
  check: () => Promise<Availability>,
  availability?: AvailabilityCheck,
): Promise<ProviderCheck> {
  try {
    const r = availability ? await availability(kind, check) : await check();
    if (r.ok) return { provider: kind, state: 'ready', version: r.version.slice(0, 120), detail: null };
    return { provider: kind, state: unavailableKind(r), version: null, detail: r.reason.slice(0, 500) };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { provider: kind, state: 'error', version: null, detail: detail.slice(0, 500) };
  }
}

function describe(check: ProviderCheck): string {
  if (check.state === 'ready') return `${check.provider}: ${check.version}`;
  return `${check.provider}: unavailable (${check.detail ?? check.state})`;
}

function describeHermes(check: HermesCheck): string {
  if (check.ready) return `hermes: ${check.version}`;
  return `hermes: not ready (${check.problem}: ${check.detail ?? ''})`;
}

function describeDigger(check: DiggerCheck): string {
  if (check.ready) {
    const parts = [
      check.nodeVersion ? `node ${check.nodeVersion}` : null,
      check.claudeVersion ? `claude ${check.claudeVersion}` : null,
    ].filter(Boolean);
    return parts.length ? `digger: ready (${parts.join(', ')})` : 'digger: ready';
  }
  return `digger: not ready (${check.problem ?? 'missing_files'}: ${check.detail ?? ''})`;
}

function toDiggerCheck(readiness: DiggerReadiness): DiggerCheck {
  return {
    ready: readiness.ready,
    problem: readiness.problem,
    detail: readiness.reason ? readiness.reason.slice(0, 500) : null,
    nodeVersion: readiness.nodeVersion ? readiness.nodeVersion.slice(0, 120) : null,
    claudeVersion: readiness.claudeVersion ? readiness.claudeVersion.slice(0, 120) : null,
  };
}

export interface RegistryOptions {
  log?: (msg: string) => void;
  /**
   * Hermes's options (`HermesProviderOptions` but the provider kind): its executable (`bin`, default
   * `WHOMBAT_HERMES_BIN`), the profiles' root (`root`, default `WHOMBAT_HERMES_ROOT`), how long its upkeep may run after
   * an answer (`settleMs`), the environment its turns are built from (`env`).
   */
  hermes?: Partial<Omit<HermesProviderOptions, 'kind'>>;
  /**
   * Digger's options (`DiggerProviderOptions` minus `kind`), or `false` to disable Digger on this runner.
   * Enabled automatically when `checkDiggerReadiness` reports ready (or `connect` is provided in tests).
   */
  digger?: Partial<Omit<DiggerProviderOptions, 'kind'>> | false;
  /** How Hermes is checked instead of `checkHermes` (unit tests). */
  hermesCheck?: () => Promise<HermesCheck>;
  /** How Digger is checked instead of `checkDiggerReadiness` (unit tests). */
  diggerCheck?: () => Promise<DiggerReadiness>;
  /** How a CLI is checked instead of `cliAvailability` (unit tests). */
  cliCheck?: (kind: CliKind) => Promise<Availability>;
  /**
   * Readiness of the CLIs from somewhere else than `cliAvailability`: the installed clients of `WHOMBAT_CLIENTS_FILE`,
   * the image's pins only without one (SUB-49).
   */
  availability?: AvailabilityCheck;
  /**
   * What the CLIs' readiness depends on besides themselves (the clients file's identity): when it differs from the last
   * check's, every CLI is checked again at the next `recheck` (SUB-49).
   */
  watch?: () => string | null;
  /**
   * The executable a turn of `kind` would run, for listing its models (ME-04): the installed client
   * (`clientCommandSync`). Null: none to list with; absent: `providerExecutable`.
   */
  modelsExecutable?: (kind: CliKind) => string | null | undefined;
  /**
   * How a provider's models are listed instead of `listCliModels` and Hermes's `models` step (unit tests; ChatGPT's is
   * asked with no executable).
   */
  listModels?: (kind: LiveProvider, executable: string | undefined) => Promise<ProviderModel[] | null>;
  /** Read a model list that failed again after this long (default 10 min). */
  modelsRetryMs?: number;
  /** Where the throwaway homes of model listing are made (default the system's temporary directory). */
  modelsTmpRoot?: string;
  /** Re-check what isn't ready after this long (default 30 s). */
  retryMs?: number;
  /** Re-check what is ready after this long, to notice a logout (default 10 min). */
  refreshMs?: number;
  now?: () => number;
}

export async function createRegistry(options: RegistryOptions = {}): Promise<ProviderRegistry> {
  const now = options.now ?? Date.now;
  const retryMs = options.retryMs ?? 30_000;
  const refreshMs = options.refreshMs ?? 600_000;
  const env = options.hermes?.env ?? process.env;
  const bin = options.hermes?.bin ?? hermesBin(env);
  const notes: string[] = [];
  // A ChatGPT turn naming no model runs on the default of the runner's list, on either engine; the scripted Hermes
  // takes any name.
  const defaultModelOf = (kind: AgentProviderKind) => (): string | null =>
    kind !== 'codex'
      ? null
      : (modelLists.get('codex')?.models?.find((m) => m.isDefault)?.id ?? (scripted() ? 'codex' : null));
  const asyncDefaultModelOf = (kind: AgentProviderKind) => async (): Promise<string | null> => {
    if (kind !== 'codex') return null;
    const immediate = modelLists.get('codex')?.models?.find((m) => m.isDefault)?.id;
    if (immediate) return immediate;
    if (scripted()) return 'codex';
    let entry = modelLists.get('codex');
    if (!entry?.reading) {
      refreshModels('codex', chatgptCheck(), { force: true });
      entry = modelLists.get('codex');
    }
    if (entry?.reading) await entry.reading;
    return modelLists.get('codex')?.models?.find((m) => m.isDefault)?.id ?? null;
  };
  const providers = new Map<AgentProviderKind, HermesProvider>(
    (['claude', 'codex', 'local'] as const).map((kind) => [
      kind,
      new HermesProvider({
        ...options.hermes,
        kind,
        defaultModel: defaultModelOf(kind),
      }),
    ]),
  );
  const root = options.hermes?.root ?? hermesRoot(env);
  const diggerOptions = options.digger === false ? null : (options.digger ?? {});
  const diggerProviders = diggerOptions
    ? new Map<AgentProviderKind, DiggerProvider>(
        (['claude', 'codex', 'local'] as const).map((kind) => [
          kind,
          new DiggerProvider({
            ...(options.hermes?.node !== undefined ? { node: options.hermes.node } : {}),
            ...(options.hermes?.chatgptSteps !== undefined
              ? { chatgptSteps: options.hermes.chatgptSteps }
              : {}),
            defaultModel: asyncDefaultModelOf(kind),
            ...diggerOptions,
            kind,
            env,
            hermesBin: bin,
            root,
            allowScriptedFake: () =>
              process.env.NODE_ENV !== 'production' &&
              env.NODE_ENV !== 'production' &&
              isScriptedHermes(hermes.version),
            ...(options.hermes?.log ? { log: options.hermes.log } : {}),
          }),
        ]),
      )
    : null;
  const clis = new Map<CliKind, CliEntry>();
  let hermes: HermesCheck = { ready: false, version: null, problem: 'broken', detail: 'Not checked yet.' };
  let hermesAt = 0;
  let digger: DiggerCheck | null = diggerOptions
    ? {
        ready: false,
        problem: 'missing_files',
        detail: 'Not checked yet.',
        nodeVersion: null,
        claudeVersion: null,
      }
    : null;
  let diggerAt = 0;
  let checkedAt = new Date(now()).toISOString();
  let watched = options.watch?.() ?? null;

  /** Each provider's model list (ME-04): for which version, when it was read, and a read in progress. */
  const modelLists = new Map<
    LiveProvider,
    { key: string; models: ProviderModel[] | null; at: number; reading: Promise<void> | null }
  >();
  const modelsRetryMs = options.modelsRetryMs ?? 600_000;

  /**
   * Lists a provider's models: Claude Code's from the CLI, ChatGPT's from Hermes's catalog (the plugin's step) while
   * Hermes is ready, else from Whombat's own copy of it.
   */
  function listModels(kind: LiveProvider, executable: string | undefined): Promise<ProviderModel[] | null> {
    if (options.listModels) return options.listModels(kind, executable);
    if (kind === 'codex') {
      const steps = chatgptStepsOrOwn(hermes.ready ? hermesPythonBeside(bin, env) : null, env);
      return chatgptModels(steps, options.modelsTmpRoot ?? tmpdir());
    }
    return listCliModels(kind, {
      env,
      ...(executable ? { executable } : {}),
      ...(options.modelsTmpRoot ? { tmpRoot: options.modelsTmpRoot } : {}),
    });
  }

  /**
   * Reads a provider's models in the background when what lists them is ready and its list for this version isn't known
   * yet (or failed `modelsRetryMs` ago). One that isn't ready keeps its last list.
   */
  function refreshModels(kind: LiveProvider, check: ProviderCheck, opts: { force?: boolean } = {}): void {
    if (check.state !== 'ready' && check.state !== 'logged_out') return;
    const key = check.version ?? 'installed';
    const current = modelLists.get(kind);
    if (current?.reading) return;
    if (
      !opts.force &&
      current &&
      current.key === key &&
      (current.models || now() - current.at < modelsRetryMs)
    )
      return;
    const executable = kind === 'claude' ? options.modelsExecutable?.(kind) : undefined;
    if (executable === null) return;
    const next = {
      key,
      // Another version's list isn't this one's.
      models: current?.key === key ? current.models : null,
      at: now(),
      reading: null as Promise<void> | null,
    };
    modelLists.set(kind, next);
    next.reading = (async () => {
      const models = await listModels(kind, executable).catch(() => null);
      next.at = now();
      if (models) next.models = models;
      options.log?.(
        models
          ? `${kind}: ${models.length} models (default ${models.find((m) => m.isDefault)?.label ?? 'not said'})`
          : `${kind}: couldn’t list its models; trying again in ${Math.round(modelsRetryMs / 60_000)} min`,
      );
    })().finally(() => {
      next.reading = null;
    });
  }

  async function check(kind: CliKind, entry: CliEntry): Promise<string | null> {
    const own = () =>
      options.cliCheck ? options.cliCheck(kind) : cliAvailability(kind, { env, managed: true });
    const next = await checkCli(kind, own, options.availability);
    const before = entry.check;
    entry.check = next;
    entry.checkedAt = now();
    refreshModels(kind, next);
    const changed = before.state !== next.state || before.version !== next.version;
    return changed ? describe(next) : null;
  }

  /** Whombat's own ChatGPT steps take the sign-in's lock with util-linux's `flock`, which doesn't come and go. */
  const flockFound = Boolean(onPath('flock'));
  /**
   * ChatGPT's readiness: Hermes's own while Hermes is ready; else Digger's, whose sign-ins, lending and model list
   * are Whombat's own steps.
   */
  const chatgptCheck = (): ProviderCheck => {
    if (hermes.ready)
      return { provider: 'codex', state: 'ready', version: `Hermes ${hermes.version}`, detail: null };
    if (diggerProviders && digger?.ready && flockFound)
      return { provider: 'codex', state: 'ready', version: DIGGER_LABEL, detail: null };
    return {
      provider: 'codex',
      state: 'missing',
      version: null,
      detail:
        diggerProviders && digger?.ready
          ? 'ChatGPT on Digger needs flock (util-linux), which isn’t on this Whombat.'
          : 'ChatGPT runs on Hermes or Digger, and neither is ready on this Whombat.',
    };
  };

  async function checkEngine(): Promise<string | null> {
    const next = await (
      options.hermesCheck ??
      (() =>
        checkHermes({
          bin,
          root,
          env,
        }))
    )().catch(
      (err: unknown): HermesCheck => ({
        ready: false,
        version: null,
        problem: 'broken',
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 500),
      }),
    );
    const before = hermes;
    hermes = next;
    hermesAt = now();
    refreshModels('codex', chatgptCheck());
    const changed = before.ready !== next.ready || before.version !== next.version;
    return changed ? describeHermes(next) : null;
  }

  async function checkDiggerEngine(): Promise<string | null> {
    if (!diggerOptions) return null;
    const next = await (async (): Promise<DiggerCheck> => {
      if (options.diggerCheck) {
        return toDiggerCheck(await options.diggerCheck());
      }
      const cfg = diggerOptions.connect ? null : resolveDiggerPodConfig(env);
      if (!diggerOptions.connect && !cfg) {
        return {
          ready: false,
          problem: 'missing_files',
          detail: 'Digger isn’t installed on this Whombat.',
          nodeVersion: process.versions.node,
          claudeVersion: null,
        };
      }
      const engineFiles = diggerOptions.connect
        ? []
        : cfg?.bundled
          ? (cfg.engineFiles ?? [cfg.entry])
          : [...new Set([...(cfg ? [cfg.entry] : []), ...defaultDiggerEngineFiles({ env })])];
      // Digger runs every provider (ChatGPT, API keys, local models and Claude), so a missing or updating Claude Code
      // binary must not stop Digger from claiming non-Claude turns; Claude turns are gated separately by `installed`.
      const readiness = await checkDiggerReadiness({
        profileDir: join(root, 'check'),
        engineFiles,
        env,
        requireClaude: false,
      });
      const claudeState = clis.get('claude')?.check;
      const claudeVersion =
        claudeState && (claudeState.state === 'ready' || claudeState.state === 'logged_out')
          ? claudeState.version
          : null;
      return toDiggerCheck({ ...readiness, claudeVersion });
    })().catch(
      (err: unknown): DiggerCheck => ({
        ready: false,
        problem: 'missing_files',
        detail: (err instanceof Error ? err.message : String(err)).slice(0, 500),
        nodeVersion: process.versions.node,
        claudeVersion: null,
      }),
    );
    const before = digger;
    digger = next;
    diggerAt = now();
    refreshModels('codex', chatgptCheck());
    const changed =
      !before ||
      before.ready !== next.ready ||
      before.problem !== next.problem ||
      before.detail !== next.detail;
    return changed ? describeDigger(next) : null;
  }

  await checkEngine();
  notes.push(describeHermes(hermes));
  for (const kind of CLIS) {
    const entry: CliEntry = {
      check: { provider: kind, state: 'error', version: null, detail: null },
      checkedAt: 0,
    };
    clis.set(kind, entry);
    await check(kind, entry);
    notes.push(describe(entry.check));
  }
  notes.push(describe(chatgptCheck()));
  if (diggerOptions) {
    await checkDiggerEngine();
    if (digger) notes.push(describeDigger(digger));
  }
  for (const n of notes) options.log?.(n);

  /** Ready to run here, signed in or not (a turn signs in with the person's sign-in, or goes another way). */
  const installed = (kind: LiveProvider) => {
    if (kind === 'codex') return chatgptCheck().state === 'ready';
    const state = clis.get(kind)?.check.state;
    return state === 'ready' || state === 'logged_out';
  };
  /** The AI gateway's switches, from the heartbeats. */
  let gateway: GatewaySwitches = { claude: false, codex: false };
  const scripted = () => hermes.ready && isScriptedHermes(hermes.version);
  const diggerIsReady = () => Boolean(diggerProviders && digger?.ready);
  /**
   * Whether `engine` can execute `configured` on this host (`viaGateway` for an AI-gateway route).
   * - Hermes requires `hermes.ready`; Claude needs the CLI, gateway or scripted stand-in; ChatGPT and local run with Hermes.
   * - Digger runs independently of Hermes:
   *   - `local` runs over HTTP with no CLI or Hermes dependency.
   *   - `claude` (own plan and Claude gateway) runs through Claude Code, so it requires the Claude CLI (or scripted).
   *   - `codex` runs with ChatGPT ready (`chatgptCheck`: Hermes's steps, or Whombat's own without Hermes), or over the
   *     AI gateway's HTTP route.
   */
  const engineCanRun = (engine: AgentEngine, configured: AgentProviderKind, viaGateway: boolean): boolean => {
    if (engine === 'hermes') {
      if (!hermes.ready) return false;
      if (configured === 'local') return true;
      return installed(configured) || viaGateway || scripted();
    }
    if (!diggerIsReady()) return false;
    if (configured === 'local') return true;
    if (configured === 'claude') return installed('claude') || scripted();
    return installed('codex') || viaGateway || scripted();
  };
  let reportedClaudeFallback = false;
  const engines = (): AgentEngine[] => {
    // Without Claude Code only Hermes can handle the Claude gateway. The two lists in a
    // claim are independent, so offering Digger too would let the server choose it for Claude.
    const claudeFallback =
      hermes.ready && gateway.claude && diggerIsReady() && !engineCanRun('digger', 'claude', true);
    if (claudeFallback && !reportedClaudeFallback)
      options.log?.('Claiming only Hermes while the Claude gateway is on and Claude Code is unavailable.');
    reportedClaudeFallback = claudeFallback;
    if (claudeFallback) return ['hermes'];
    const ready: AgentEngine[] = [];
    if (hermes.ready) ready.push('hermes');
    if (diggerIsReady()) ready.push('digger');
    return ready;
  };
  const claims = (): AgentProviderKind[] => {
    const readyEngines = engines();
    if (readyEngines.length === 0) return [];
    return (['claude', 'codex', 'local'] as const).filter((kind) =>
      readyEngines.every((engine) => engineCanRun(engine, kind, kind !== 'local' && gateway[kind])),
    );
  };
  return {
    claims,
    engines,
    for(configured, route) {
      const engine: AgentEngine = route?.engine ?? DEFAULT_AGENT_ENGINE;
      if (!engineCanRun(engine, configured, Boolean(route?.gateway))) return null;
      const map = engine === 'digger' ? diggerProviders : providers;
      return map?.get(configured) ?? null;
    },
    setGateway(switches) {
      const before = claims().join(',');
      gateway = { claude: switches?.claude === true, codex: switches?.codex === true };
      return claims().join(',') !== before;
    },
    report: () => [...notes],
    hermesScripted: () => hermes.ready && scripted(),
    status() {
      const withModels = (kind: LiveProvider, c: ProviderCheck): ProviderCheck => {
        const models = modelLists.get(kind)?.models;
        return { ...c, ...(models ? { models } : {}) };
      };
      return {
        hermes,
        ...(digger ? { digger } : {}),
        // With the models each lists (ME-04).
        providers: [
          ...[...clis.entries()].map(([kind, e]) => withModels(kind, e.check)),
          withModels('codex', chatgptCheck()),
        ],
        checkedAt,
      };
    },
    models(kind) {
      if (kind !== 'claude' && kind !== 'codex') return null;
      return modelLists.get(kind)?.models ?? null;
    },
    async modelsSettled() {
      await Promise.all([...modelLists.values()].map((m) => m.reading));
    },
    async recheck({ force = false } = {}) {
      const isDue = (ready: boolean, at: number) => force || now() - at >= (ready ? refreshMs : retryMs);
      // The clients file changed (an install, an update, a removal): every CLI now (SUB-49).
      const stamp = options.watch?.() ?? null;
      const changedInputs = stamp !== watched;
      watched = stamp;
      const due = [...clis.entries()].filter(
        ([, e]) => changedInputs || isDue(e.check.state === 'ready', e.checkedAt),
      );
      const engineDue = isDue(hermes.ready, hermesAt);
      const diggerDue = digger !== null && (changedInputs || due.length > 0 || isDue(digger.ready, diggerAt));
      if (due.length === 0 && !engineDue && !diggerDue) return [];
      const changed = [
        ...(engineDue ? [await checkEngine()] : []),
        ...(await Promise.all(due.map(([kind, e]) => check(kind, e)))),
      ];
      if (diggerDue) changed.push(await checkDiggerEngine());
      checkedAt = new Date(now()).toISOString();
      const lines = changed.filter((l): l is string => l !== null);
      for (const l of lines) options.log?.(l);
      return lines;
    },
  };
}
