/**
 * Digger claim rule, route resolution, fallback to dormant Hermes and unrunnable checks.
 *
 * Digger is the default engine for every Whombat turn on the explicit parity allowlists (every mode, trigger and
 * provider: private Chat, channels with members, existing Hermes threads, runs, automations, schedules, Feedback
 * assessments, Looks ahead, update notes, search answers and Looks, across Claude, ChatGPT, API keys, AI gateway and
 * local models). When a thread previously ran on Hermes, its next turn silently starts a fresh Digger session with
 * the conversation window.
 *
 * When no connected runner advertises Digger (for example an older runner, a runner with Digger disabled, or a
 * not-ready Digger), the server falls back to dormant Hermes on a fresh Hermes session automatically.
 */
import { isScriptedHermes } from '@whombat/agent-runtime';
import {
  type AgentEngine,
  type AgentProvider,
  type ChatRuntime,
  DEFAULT_AGENT_ENGINE,
  type DiggerRouteStage,
  type DispatchMode,
  type DispatchTrigger,
  engineProblem,
  type GatewayDispatchContext,
  type GatewayFallbackContext,
  type GatewayRefusalCode,
  type HermesProblem,
  type RunnerStatus,
  type UnrunnableCause,
} from '@whombat/core';
import { and, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';
import { clientJustInstalled, gatewayClientInstalling } from '../clients/service';
import { burrows, dispatches, principals } from '../db/schema/index';
import { type GatewayRoute, gatewayRoute, recordGatewayRoute, sessionOnOtherRoute } from '../gateway/claim';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import type { DispatchRow } from './context';
import { turnProvider, turnProviderSql } from './turn-runtime';

/** Triggers that belong to the owner's own private Chat conversation and may run on Digger in the pilot. */
export const DIGGER_PILOT_TRIGGERS: ReadonlySet<DispatchTrigger> = new Set([
  'dm',
  'mention',
  'expand',
  'retry',
  'approval_granted',
  'approval_declined',
  'undo_requested',
  'notify',
  'task_finished',
  't3_thread',
  'council',
  'delegation',
  'project',
  'look_fix',
]);

/**
 * Non-conversational / standalone triggers that run on Digger whenever `diggerAllTurns` is on, regardless of whether
 * a thread root was recorded on Digger: runs, automations, schedules, Feedback assessments, Looks ahead, update notes,
 * thread titles, readings of landed changes, search answers and Looks.
 */
export const DIGGER_PARITY_STANDALONE_TRIGGERS: ReadonlySet<DispatchTrigger> = new Set([
  'run_control',
  'automation',
  'schedule',
  'feedback',
  'ahead',
  'update_note',
  'finance_read',
  'thread_title',
  'code_kinds',
  'search',
  'look',
]);

/** Explicit trigger allowlist for `diggerAllTurns` (anything not named stays on Hermes). */
export const DIGGER_PARITY_TRIGGERS: ReadonlySet<DispatchTrigger> = new Set([
  ...DIGGER_PILOT_TRIGGERS,
  ...DIGGER_PARITY_STANDALONE_TRIGGERS,
]);

/** Explicit mode allowlist for `diggerAllTurns`. */
export const DIGGER_PARITY_MODES: ReadonlySet<DispatchMode> = new Set(['reply', 'run', 'answer']);

/** Explicit provider allowlist for `diggerAllTurns`. */
export const DIGGER_PARITY_PROVIDERS: ReadonlySet<AgentProvider> = new Set(['claude', 'codex', 'local']);

/** Normalizes a runner's advertised engines (absent means Hermes only, matching older runners). */
export function runnerEnginesOf(engines?: readonly AgentEngine[] | null): AgentEngine[] {
  return engines && engines.length > 0 ? [...new Set(engines)] : [DEFAULT_AGENT_ENGINE];
}

export interface DiggerEligibilityInput {
  mode: DispatchMode;
  trigger: DispatchTrigger;
  provider: AgentProvider;
}

/** Pure eligibility check: true for every mode, trigger and provider on Digger's explicit allowlists. */
export function diggerEligible(input: DiggerEligibilityInput): boolean {
  if (!DIGGER_PARITY_MODES.has(input.mode)) return false;
  if (!DIGGER_PARITY_TRIGGERS.has(input.trigger)) return false;
  if (!DIGGER_PARITY_PROVIDERS.has(input.provider)) return false;
  return true;
}

export interface RunnerCapability {
  status?: RunnerStatus | null;
  providers: readonly AgentProvider[];
  engines: readonly AgentEngine[];
}

/**
 * Picks the engine for a candidate dispatch being considered by a claiming runner, or null to skip it:
 * - Non-Digger turns run only on a runner that includes `hermes`.
 * - Digger-eligible turns run on `digger` if the claiming runner includes `digger`.
 * - If the claiming runner lacks `digger` (Hermes-only), it leaves the turn for any connected runner that offers
 *   both the provider and `digger`; when no such runner is connected, it falls back to `hermes`.
 */
export function decideClaimEngine(input: {
  eligible: boolean;
  provider: AgentProvider;
  claimingEngines: readonly AgentEngine[];
  connectedRunners: readonly RunnerCapability[];
}): AgentEngine | null {
  if (!input.eligible) return input.claimingEngines.includes('hermes') ? 'hermes' : null;
  if (input.claimingEngines.includes('digger')) return 'digger';
  const diggerRunnerConnected = input.connectedRunners.some(
    (r) => r.providers.includes(input.provider) && r.engines.includes('digger'),
  );
  if (diggerRunnerConnected) return null;
  return input.claimingEngines.includes('hermes') ? 'hermes' : null;
}

/**
 * Pure unrunnable check for a queued dispatch given connected runners and whether the dispatch is Digger-eligible.
 * `engineDown`: why no engine is ready on any runner that reported (`engineProblem`), null while one is.
 * Returns null when a connected runner can run it (or its client was just installed); otherwise the cause.
 */
export function unrunnableEngineCause(input: {
  runners: readonly RunnerCapability[];
  provider: AgentProvider;
  eligible: boolean;
  engineDown: HermesProblem | null;
  clientInstalling: boolean;
}): UnrunnableCause | null {
  const { runners, provider, eligible, engineDown, clientInstalling } = input;
  const canRunOnHermes = runners.some((r) => r.providers.includes(provider) && r.engines.includes('hermes'));
  const canRunOnDigger =
    eligible && runners.some((r) => r.providers.includes(provider) && r.engines.includes('digger'));
  if (canRunOnHermes || canRunOnDigger) return null;
  if (runners.length === 0) return { kind: 'no_runner' };
  const anyHermesEngine = runners.some((r) => r.engines.includes('hermes'));
  if (!eligible && !anyHermesEngine) return { kind: 'engine', problem: engineDown ?? 'missing' };
  if (engineDown) return { kind: 'engine', problem: engineDown };
  if (clientInstalling) return null;
  if (provider === 'claude' || provider === 'codex') return { kind: 'provider', provider };
  if (provider === 'local') return { kind: 'local' };
  return { kind: 'no_provider' };
}

// A switch anywhere on a box can make the runner advertise a gateway-only provider.
// A personal ChatGPT login needs Hermes, or a Digger whose runner says its own ChatGPT steps are ready (an older
// runner without Hermes says ChatGPT is missing). A personal Claude login needs Claude Code.
// Older runners without CLI status still make their own decision.
export function ownSignInProviders(runner: RunnerCapability): readonly AgentProvider[] {
  const { status, providers, engines } = runner;
  const claude = status?.providers.find((p) => p.provider === 'claude');
  const chatgpt = status?.providers.find((p) => p.provider === 'codex');
  const scripted = status?.hermes.ready && isScriptedHermes(status.hermes.version);
  return providers.filter((p) => {
    if (p === 'codex')
      return engines.includes('hermes') || (engines.includes('digger') && chatgpt?.state === 'ready');
    if (p === 'claude' && claude && !scripted)
      return claude.state === 'ready' || claude.state === 'logged_out';
    return true;
  });
}

export function runnersForRoute(
  runners: readonly RunnerCapability[],
  provider: string,
  switches: { claude: boolean; codex: boolean } | null,
) {
  if ((provider !== 'claude' && provider !== 'codex') || switches?.[provider]) return runners;
  return runners.map((runner) => ({ ...runner, providers: ownSignInProviders(runner) }));
}

/** SQL filter applied only for a Digger-only runner so unsupported turns cannot starve its claim window. */
export function diggerCandidateSql() {
  return and(
    inArray(dispatches.mode, [...DIGGER_PARITY_MODES]),
    inArray(dispatches.trigger, [...DIGGER_PARITY_TRIGGERS]),
    inArray(turnProviderSql, [...DIGGER_PARITY_PROVIDERS]),
  );
}

/**
 * SQL filters for the providers a runner advertises only for the AI gateway (`own`: what it runs on a person's
 * sign-in), so their other turns stay queued for a runner that can take them instead of filling its claim window.
 */
export function gatewayOnlySql(providers: readonly AgentProvider[], own: readonly AgentProvider[]) {
  const onlyGateway = (p: AgentProvider) => providers.includes(p) && !own.includes(p);
  return [
    ...(onlyGateway('claude')
      ? [sql`(${turnProviderSql} <> 'claude' OR ${burrows.aiGateway}->>'claude' = 'true')`]
      : []),
    ...(onlyGateway('codex')
      ? [sql`(${turnProviderSql} <> 'codex' OR ${burrows.aiGateway}->>'codex' = 'true')`]
      : []),
  ];
}

export type ClaimRouteOutcome =
  | {
      kind: 'ok';
      gateway: GatewayDispatchContext | null;
      gatewayFallback: GatewayFallbackContext | null;
      diggerStage?: DiggerRouteStage;
    }
  | { kind: 'requeue' }
  | { kind: 'refused'; code: GatewayRefusalCode; text: string };

/**
 * Resolves the AI gateway route for a claimed dispatch. Digger runs in full parity mode for every provider and route,
 * including the AI gateway's cross-provider fallback onto the person's own subscription as the server decides it.
 */
export async function resolveClaimRouteAndEngine(
  services: Services,
  row: DispatchRow,
  providers: readonly AgentProvider[],
  claimingEngines: readonly AgentEngine[],
  status?: RunnerStatus | null,
): Promise<ClaimRouteOutcome> {
  const ownProviders = ownSignInProviders({ providers, engines: claimingEngines, status });
  const route: GatewayRoute = await gatewayRoute(services, services.db, row, ownProviders);
  if (route.kind === 'requeue') return route;
  if (route.kind === 'refused') return route;

  const gateway = route.kind === 'gateway' ? route.context : null;
  const fallback = route.kind === 'fallback' ? route : null;
  const gatewayFallback: GatewayFallbackContext | null = fallback
    ? { from: fallback.from, code: fallback.code, name: fallback.name }
    : null;
  if (fallback)
    services.log.info(
      { dispatchId: row.id, from: fallback.from, to: fallback.provider, code: fallback.code },
      'ai gateway: it can’t take this turn, so it runs on the person’s own sign-in',
    );

  if (gateway || fallback || row.gatewayProvider) {
    const runtime: ChatRuntime | undefined =
      fallback && fallback.provider !== fallback.from ? { provider: fallback.provider } : undefined;
    const provider =
      runtime?.provider ??
      gateway?.provider ??
      turnProvider((await loadPrincipalRow(services.db, row.agentId))?.runtime, row);
    const fresh =
      (row.attempts > 1 && (row.gatewayProvider ?? null) !== (gateway?.provider ?? null)) ||
      (await sessionOnOtherRoute(services.db, row, {
        provider,
        gatewayProvider: gateway?.provider ?? null,
      }));
    await recordGatewayRoute(services, row.id, gateway?.provider ?? null, {
      fresh,
      runtime,
    });
    if (fresh) row.providerSessionId = null;
    if (runtime) row.runtime = runtime;
    row.gatewayProvider = gateway?.provider ?? null;
  }

  return {
    kind: 'ok',
    gateway,
    gatewayFallback,
    ...(row.engine === 'digger' ? { diggerStage: 'parity' as const } : {}),
  };
}

/**
 * Why no engine is ready on any runner that reported, or null while one is: Hermes missing doesn't stop a runner
 * whose Digger is ready.
 */
export function engineDownOf(runners: readonly RunnerCapability[]): HermesProblem | null {
  const problems = runners.flatMap((r) => (r.status ? [engineProblem(r.status)] : []));
  return problems.every((p) => p !== null) ? (problems[0] ?? null) : null;
}

/** Finds queued dispatches past `cutoff` that no connected runner can execute, with the cause for each. */
export async function findUnrunnableDispatches(
  services: Services,
  args: {
    runners: readonly (RunnerCapability & { status: RunnerStatus | null })[];
    now: Date;
    cutoff: Date;
  },
): Promise<{ id: string; cause: UnrunnableCause }[]> {
  const { runners, now, cutoff } = args;
  const engineDown = engineDownOf(runners);
  const rows = await services.db
    .select({
      d: dispatches,
      provider: turnProviderSql,
      aiGateway: burrows.aiGateway,
    })
    .from(dispatches)
    .innerJoin(burrows, eq(burrows.id, dispatches.burrowId))
    .innerJoin(principals, eq(principals.id, dispatches.agentId))
    .where(
      and(
        eq(dispatches.state, 'queued'),
        or(isNull(dispatches.notBefore), lte(dispatches.notBefore, now)),
        lte(dispatches.createdAt, cutoff),
      ),
    )
    .limit(50);
  const out: { id: string; cause: UnrunnableCause }[] = [];
  for (const row of rows) {
    const provider = row.provider as AgentProvider;
    const eligible = diggerEligible({ mode: row.d.mode, trigger: row.d.trigger, provider });
    const cause = unrunnableEngineCause({
      runners: runnersForRoute(runners, provider, row.aiGateway),
      provider,
      eligible,
      engineDown,
      clientInstalling:
        runners.length > 0 &&
        !engineDown &&
        (clientJustInstalled(services, provider) ||
          (provider === 'claude' && row.aiGateway?.claude === true && gatewayClientInstalling(services))),
    });
    if (cause) out.push({ id: row.d.id, cause });
  }
  return out;
}
