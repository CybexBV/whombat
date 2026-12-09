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
import {
  type AgentEngine,
  type AgentProvider,
  type ChatRoom,
  type ChatRuntime,
  DEFAULT_AGENT_ENGINE,
  type DiggerRouteStage,
  type DispatchMode,
  type DispatchTrigger,
  type GatewayDispatchContext,
  type GatewayFallbackContext,
  type GatewayRefusalCode,
  type RunnerStatus,
  type UnrunnableCause,
} from '@whombat/core';
import { and, eq, inArray, isNull, lte, or } from 'drizzle-orm';
import { clientJustInstalled } from '../clients/service';
import type { Db, Tx } from '../db/client';
import { burrows, chatThreadEngines, dispatches, principals } from '../db/schema/index';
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
 * search answers and Looks.
 */
export const DIGGER_PARITY_STANDALONE_TRIGGERS: ReadonlySet<DispatchTrigger> = new Set([
  'run_control',
  'automation',
  'schedule',
  'feedback',
  'ahead',
  'update_note',
  'finance_read',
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

/** Claude own-plan sign-in modes supported by the Digger pilot (API key and cloud modes stay on Hermes). */
const DIGGER_CLAUDE_AUTH_MODES: ReadonlySet<string> = new Set(['subscription_cli', 'subscription_sdk']);

/** Normalizes a runner's advertised engines (absent means Hermes only, matching older runners). */
export function runnerEnginesOf(engines?: readonly AgentEngine[] | null): AgentEngine[] {
  return engines && engines.length > 0 ? [...new Set(engines)] : [DEFAULT_AGENT_ENGINE];
}

/**
 * Whether a Claude own sign-in auth mode is allowed on Digger. When no sign-in record is readable (scripted or
 * development runners), returns true so Digger runs on the runner's configured Claude login or reports missing login.
 */
export function claudeAuthModeAllowedForDigger(authMode: string | null | undefined): boolean {
  if (authMode == null) return true;
  return DIGGER_CLAUDE_AUTH_MODES.has(authMode);
}

export interface DiggerEligibilityInput {
  diggerNewChats: boolean;
  /** Parity switch (`burrows.digger_all_turns`): when true, widens Digger beyond the pilot boundary. */
  diggerAllTurns?: boolean;
  threadEngine: AgentEngine;
  mode: DispatchMode;
  trigger: DispatchTrigger;
  runId: string | null;
  search: unknown;
  scheduleId: string | null;
  capped: boolean;
  provider: AgentProvider;
  onBehalfOfAccountId: string | null;
  askedById: string | null;
  conversationRoom: ChatRoom | null;
  conversationDmPersonId: string | null;
  ownerPrincipalId: string | null;
  ownerAccountId: string | null;
  claudeRouteAllowed: boolean;
}

/**
 * Whether a parity turn runs on Digger regardless of a thread's starting engine: runs, automations, schedules,
 * Feedback assessments, Looks ahead, update notes, search answers and Looks.
 */
export function isParityStandaloneTurn(
  input: Pick<DiggerEligibilityInput, 'mode' | 'trigger' | 'runId' | 'search' | 'scheduleId'>,
): boolean {
  return (
    input.mode === 'run' ||
    input.mode === 'answer' ||
    input.runId !== null ||
    (input.search !== null && input.search !== undefined) ||
    input.scheduleId !== null ||
    DIGGER_PARITY_STANDALONE_TRIGGERS.has(input.trigger)
  );
}

/** Pure eligibility check: true for every mode, trigger and provider on Digger's explicit allowlists. */
export function diggerEligible(input: DiggerEligibilityInput): boolean {
  if (!DIGGER_PARITY_MODES.has(input.mode)) return false;
  if (!DIGGER_PARITY_TRIGGERS.has(input.trigger)) return false;
  if (!DIGGER_PARITY_PROVIDERS.has(input.provider)) return false;
  return true;
}

export interface RunnerCapability {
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
 * Returns null when a connected runner can run it (or its client was just installed); otherwise the cause.
 */
export function unrunnableEngineCause(input: {
  runners: readonly RunnerCapability[];
  provider: AgentProvider;
  eligible: boolean;
  hermesProblem: RunnerStatus['hermes'] | null;
  clientInstalling: boolean;
}): UnrunnableCause | null {
  const { runners, provider, eligible, hermesProblem, clientInstalling } = input;
  const canRunOnHermes = runners.some((r) => r.providers.includes(provider) && r.engines.includes('hermes'));
  const canRunOnDigger =
    eligible && runners.some((r) => r.providers.includes(provider) && r.engines.includes('digger'));
  if (canRunOnHermes || canRunOnDigger) return null;
  if (runners.length === 0) return { kind: 'no_runner' };
  const anyHermesEngine = runners.some((r) => r.engines.includes('hermes'));
  if (!eligible && !anyHermesEngine) return { kind: 'engine', problem: hermesProblem?.problem ?? 'missing' };
  if (hermesProblem && !canRunOnDigger) return { kind: 'engine', problem: hermesProblem.problem ?? 'broken' };
  if (clientInstalling) return null;
  if (provider === 'claude' || provider === 'codex') return { kind: 'provider', provider };
  if (provider === 'local') return { kind: 'local' };
  return { kind: 'no_provider' };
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
 * Pilot-only sign-in prefetch check: Digger now runs in full parity mode by default, so no extra Claude sign-in
 * lookup is needed at claim time.
 */
export async function anyBurrowDiggerOn(_db: Db): Promise<boolean> {
  return false;
}

/** Evaluates `diggerEligible` for a candidate row inside a claim or unrunnable check. */
export async function candidateDiggerEligible(
  _db: Db | Tx,
  args: {
    d: Pick<
      DispatchRow,
      | 'burrowId'
      | 'conversationId'
      | 'mode'
      | 'trigger'
      | 'runId'
      | 'search'
      | 'scheduleId'
      | 'onBehalfOfAccountId'
      | 'askedById'
    >;
    capped: boolean;
    provider: AgentProvider;
    diggerNewChats: boolean;
    diggerAllTurns?: boolean;
    threadEngine: AgentEngine;
    claudeOwnAuthMode: string | null | undefined;
  },
): Promise<boolean> {
  return diggerEligible({
    diggerNewChats: args.diggerNewChats,
    diggerAllTurns: args.diggerAllTurns ?? true,
    threadEngine: args.threadEngine,
    mode: args.d.mode,
    trigger: args.d.trigger,
    runId: args.d.runId,
    search: args.d.search,
    scheduleId: args.d.scheduleId,
    capped: args.capped,
    provider: args.provider,
    onBehalfOfAccountId: args.d.onBehalfOfAccountId,
    askedById: args.d.askedById,
    conversationRoom: null,
    conversationDmPersonId: null,
    ownerPrincipalId: null,
    ownerAccountId: null,
    claudeRouteAllowed: true,
  });
}

export type ClaimRouteOutcome =
  | {
      kind: 'ok';
      gateway: GatewayDispatchContext | null;
      gatewayFallback: GatewayFallbackContext | null;
      diggerStage?: DiggerRouteStage;
    }
  | { kind: 'refused'; code: GatewayRefusalCode; text: string };

/**
 * Resolves the AI gateway route for a claimed dispatch. Digger runs in full parity mode for every provider and route,
 * including the AI gateway's cross-provider fallback onto the person's own subscription as the server decides it.
 */
export async function resolveClaimRouteAndEngine(
  services: Services,
  row: DispatchRow,
  providers: readonly AgentProvider[],
  _claimingEngines: readonly AgentEngine[],
): Promise<ClaimRouteOutcome> {
  const route: GatewayRoute = await gatewayRoute(services, services.db, row, providers);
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
  const reported = runners.flatMap((r) => (r.status ? [r.status.hermes] : []));
  const hermesProblem = reported.length && !reported.some((h) => h.ready) ? (reported[0] ?? null) : null;
  const rows = await services.db
    .select({
      d: dispatches,
      provider: turnProviderSql,
      diggerNewChats: burrows.diggerNewChats,
      diggerAllTurns: burrows.diggerAllTurns,
      threadEngine: chatThreadEngines.engine,
    })
    .from(dispatches)
    .innerJoin(principals, eq(principals.id, dispatches.agentId))
    .innerJoin(burrows, eq(burrows.id, dispatches.burrowId))
    .leftJoin(chatThreadEngines, eq(chatThreadEngines.rootId, dispatches.threadRootId))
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
    const eligible = await candidateDiggerEligible(services.db, {
      d: row.d,
      capped: row.d.capped,
      provider,
      diggerNewChats: row.diggerNewChats,
      diggerAllTurns: row.diggerAllTurns,
      threadEngine: row.threadEngine ?? DEFAULT_AGENT_ENGINE,
      claudeOwnAuthMode: undefined,
    });
    const cause = unrunnableEngineCause({
      runners,
      provider,
      eligible,
      hermesProblem,
      clientInstalling: runners.length > 0 && !hermesProblem && clientJustInstalled(services, provider),
    });
    if (cause) out.push({ id: row.d.id, cause });
  }
  return out;
}
