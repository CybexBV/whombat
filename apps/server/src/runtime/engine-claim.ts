/**
 * Digger claim rule (pilot and parity boundaries), route enforcement, fallback to Hermes and unrunnable checks.
 *
 * The server decides `Dispatch.engine` at claim time using explicit allowlists (anything unnamed stays on Hermes):
 * - Under `burrows.digger_new_chats` alone (pilot): only the owner's own turns in their private Chat (mode `reply`,
 *   provider `claude` on their own plan or the AI gateway, trigger in `DIGGER_PILOT_TRIGGERS`) on a thread that
 *   started on Digger.
 * - Under `burrows.digger_all_turns` (parity): new threads of every kind (private Chat, channels with members) that
 *   started on Digger, plus runs, automations, schedules, Feedback assessments, Looks ahead, update notes, search
 *   answers and Looks, on every provider (`claude`, `codex`, `local`) and route (own plan, AI gateway with
 *   cross-provider fallback, API keys, local models). Existing Hermes threads stay on Hermes.
 *
 * When a Digger thread moves to a route Digger lacks, the setting is turned off, or no connected runner runs Digger,
 * the turn falls back to Hermes on a fresh Hermes session with the full conversation window.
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
import { and, eq, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm';
import { chatRoomOf } from '../chats/rooms';
import { clientJustInstalled } from '../clients/service';
import type { Db, Tx } from '../db/client';
import { burrows, chatThreadEngines, conversations, dispatches, principals } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import {
  type GatewayRoute,
  gatewayRoute,
  ownSignIns,
  recordGatewayRoute,
  sessionOnOtherRoute,
} from '../gateway/claim';
import { switchedGateway } from '../gateway/store';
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

/** Pure boundary check: true only when every requirement for the active Digger stage (parity or pilot) holds. */
export function diggerEligible(input: DiggerEligibilityInput): boolean {
  if (input.diggerAllTurns) {
    if (!DIGGER_PARITY_MODES.has(input.mode)) return false;
    if (!DIGGER_PARITY_TRIGGERS.has(input.trigger)) return false;
    if (!DIGGER_PARITY_PROVIDERS.has(input.provider)) return false;
    if (isParityStandaloneTurn(input)) return true;
    return input.threadEngine === 'digger';
  }
  if (!input.diggerNewChats) return false;
  if (input.threadEngine !== 'digger') return false;
  if (input.mode !== 'reply') return false;
  if (!DIGGER_PILOT_TRIGGERS.has(input.trigger)) return false;
  if (input.runId !== null) return false;
  if (input.search !== null && input.search !== undefined) return false;
  if (input.scheduleId !== null) return false;
  if (input.capped) return false;
  if (input.provider !== 'claude') return false;
  if (!input.claudeRouteAllowed) return false;
  if (!input.onBehalfOfAccountId || !input.ownerPrincipalId || !input.ownerAccountId) return false;
  if (input.onBehalfOfAccountId !== input.ownerAccountId) return false;
  if (input.askedById !== null && input.askedById !== input.ownerPrincipalId) return false;
  if (input.conversationRoom !== 'chat') return false;
  if (input.conversationDmPersonId !== input.ownerPrincipalId) return false;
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

/** SQL filter applied only for a Digger-only runner so queued Hermes turns cannot starve its claim window. */
export function diggerCandidateSql() {
  const pilot = and(
    eq(dispatches.mode, 'reply'),
    isNull(dispatches.runId),
    isNull(dispatches.search),
    isNull(dispatches.scheduleId),
    isNotNull(dispatches.onBehalfOfAccountId),
    eq(dispatches.capped, false),
    eq(turnProviderSql, 'claude'),
    eq(burrows.diggerNewChats, true),
    eq(chatThreadEngines.engine, 'digger'),
  );
  const parity = and(
    eq(burrows.diggerAllTurns, true),
    inArray(dispatches.mode, [...DIGGER_PARITY_MODES]),
    inArray(dispatches.trigger, [...DIGGER_PARITY_TRIGGERS]),
    inArray(turnProviderSql, [...DIGGER_PARITY_PROVIDERS]),
    or(
      eq(dispatches.mode, 'run'),
      eq(dispatches.mode, 'answer'),
      isNotNull(dispatches.runId),
      isNotNull(dispatches.search),
      isNotNull(dispatches.scheduleId),
      inArray(dispatches.trigger, [...DIGGER_PARITY_STANDALONE_TRIGGERS]),
      eq(chatThreadEngines.engine, 'digger'),
    ),
  );
  return or(pilot, parity);
}

/** Whether any burrow currently has `diggerNewChats` enabled (avoids extra sign-in lookups when off everywhere). */
export async function anyBurrowDiggerOn(db: Db): Promise<boolean> {
  const [row] = await db
    .select({ id: burrows.id })
    .from(burrows)
    .where(and(eq(burrows.diggerNewChats, true), eq(burrows.diggerAllTurns, false)))
    .limit(1);
  return !!row;
}

/** Evaluates `diggerEligible` for a candidate row inside a claim or unrunnable check. */
export async function candidateDiggerEligible(
  db: Db | Tx,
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
  if (args.diggerAllTurns) {
    return diggerEligible({
      diggerNewChats: args.diggerNewChats,
      diggerAllTurns: true,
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
  // Fast exit before extra DB reads when any cheap column already rules pilot Digger out.
  if (
    !args.diggerNewChats ||
    args.threadEngine !== 'digger' ||
    args.provider !== 'claude' ||
    args.d.mode !== 'reply' ||
    args.d.runId !== null ||
    args.d.search !== null ||
    args.d.scheduleId !== null ||
    args.capped ||
    !args.d.onBehalfOfAccountId ||
    !DIGGER_PILOT_TRIGGERS.has(args.d.trigger)
  ) {
    return false;
  }
  const [[conv], owner] = await Promise.all([
    db
      .select({
        kind: conversations.kind,
        taskKey: conversations.taskKey,
        dmAgentId: conversations.dmAgentId,
        dmPersonId: conversations.dmPersonId,
      })
      .from(conversations)
      .where(eq(conversations.id, args.d.conversationId)),
    thePerson(db, args.d.burrowId),
  ]);
  const claudeRouteAllowed =
    claudeAuthModeAllowedForDigger(args.claudeOwnAuthMode) ||
    (await switchedGateway(db, args.d.burrowId, 'claude')) !== null;
  return diggerEligible({
    diggerNewChats: args.diggerNewChats,
    diggerAllTurns: false,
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
    conversationRoom: conv ? chatRoomOf(conv) : null,
    conversationDmPersonId: conv?.dmPersonId ?? null,
    ownerPrincipalId: owner?.id ?? null,
    ownerAccountId: owner?.accountId ?? null,
    claudeRouteAllowed,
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
 * Resolves the AI gateway route for a claimed dispatch and enforces Digger's active route boundary:
 * - In pilot mode (`diggerAllTurns` off): a Digger turn never falls back from the gateway to another provider
 *   (`codex`), and an own Claude sign-in with an unsupported auth mode (e.g. `api_key`) downgrades to Hermes on a
 *   fresh session when the claiming runner supports Hermes, or refuses if the runner is Digger-only.
 * - In parity mode (`diggerAllTurns` on): every provider and route is allowed, including the AI gateway's
 *   cross-provider fallback onto the person's own subscription as the server decides it, with `diggerStage: 'parity'`.
 */
export async function resolveClaimRouteAndEngine(
  services: Services,
  row: DispatchRow,
  providers: readonly AgentProvider[],
  claimingEngines: readonly AgentEngine[],
): Promise<ClaimRouteOutcome> {
  let parity = false;
  if (row.engine === 'digger') {
    const [burrow] = await services.db
      .select({ diggerAllTurns: burrows.diggerAllTurns })
      .from(burrows)
      .where(eq(burrows.id, row.burrowId));
    parity = burrow?.diggerAllTurns === true;
  }
  // In pilot mode, restrict gateway fallback to Claude so a pilot Digger thread never falls back to another provider.
  const claimable = row.engine === 'digger' && !parity ? providers.filter((p) => p === 'claude') : providers;
  const route: GatewayRoute = await gatewayRoute(services, services.db, row, claimable);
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

  let downgradedToHermes = false;
  if (row.engine === 'digger' && !parity && route.kind !== 'gateway') {
    const signIns = await ownSignIns(services);
    const nonClaude = fallback !== null && fallback.provider !== 'claude';
    const unsupportedAuth = !claudeAuthModeAllowedForDigger(signIns.claude?.authMode);
    if (nonClaude || unsupportedAuth) {
      if (claimingEngines.includes('hermes')) {
        downgradedToHermes = true;
      } else {
        return {
          kind: 'refused',
          code: fallback?.code ?? 'gateway.unreachable',
          text: 'Digger can’t run on this Claude sign-in, and no Hermes runner is available.',
        };
      }
    }
  }

  if (gateway || fallback || row.gatewayProvider || downgradedToHermes) {
    const runtime: ChatRuntime | undefined =
      fallback && fallback.provider !== fallback.from ? { provider: fallback.provider } : undefined;
    const provider =
      runtime?.provider ??
      gateway?.provider ??
      turnProvider((await loadPrincipalRow(services.db, row.agentId))?.runtime, row);
    const fresh =
      downgradedToHermes ||
      (row.attempts > 1 && (row.gatewayProvider ?? null) !== (gateway?.provider ?? null)) ||
      (await sessionOnOtherRoute(services.db, row, {
        provider,
        gatewayProvider: gateway?.provider ?? null,
      }));
    await recordGatewayRoute(services, row.id, gateway?.provider ?? null, {
      fresh,
      runtime,
      ...(downgradedToHermes ? { engine: 'hermes' as const } : {}),
    });
    if (fresh) row.providerSessionId = null;
    if (runtime) row.runtime = runtime;
    if (downgradedToHermes) row.engine = 'hermes';
    row.gatewayProvider = gateway?.provider ?? null;
  }

  return {
    kind: 'ok',
    gateway,
    gatewayFallback,
    ...(row.engine === 'digger' ? { diggerStage: parity ? ('parity' as const) : ('pilot' as const) } : {}),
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
  const diggerOn = await anyBurrowDiggerOn(services.db);
  const claudeOwnAuthMode = diggerOn ? (await ownSignIns(services)).claude?.authMode : undefined;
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
      claudeOwnAuthMode,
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
