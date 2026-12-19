/**
 * Digger's wire protocol (docs/digger/plan.md): Zod-checked, data-only JSON lines sent over the person's pod socket
 * between the runner (`DiggerProvider`) and the warm Digger engine process inside the pod.
 *
 * `TurnInput` itself cannot cross the socket because it holds live callbacks and streams (`askPerson`, `steering`,
 * `host.spawn`, `pod`). Instead, each connection starts with a versioned `hello` / `ready` handshake, then carries
 * data-only turn messages (`turn.start`, `turn.steer`, `turn.cancel`, `turn.ask_answer`), session eviction
 * (`session.forget`), and Digger's stream of turn events, keyed asks, steer acknowledgements and completion.
 */
import { z } from 'zod';
import { AgentProvider } from '../domain/agent-provider.js';
import { DIGGER_SESSION_PREFIX, DiggerRouteStage } from '../domain/engine.js';
import { GatewayKind, GatewayProvider, GatewayRefusalCode } from '../domain/gateway.js';
import { AgentEffort, FastSkippedReason, ModelContextWindow, ModelId } from '../domain/models.js';
import { KeyId } from '../keys/ids.js';
import { utf8ByteLength } from '../text/utf8.js';
import { ProbeUsage } from './runner-signin.js';

export { DiggerRouteStage };

/** Current wire protocol version negotiated in `hello` / `ready`. */
export const DIGGER_PROTOCOL_VERSION = 1 as const;

/** Maximum byte length of one JSON line in either direction (16 MiB). */
export const DIGGER_LINE_MAX = 16 * 1024 * 1024;

export const DIGGER_ID_MAX = 200;
export const DIGGER_VERSION_MAX = 64;
export const DIGGER_PATH_MAX = 4096;
export const DIGGER_URL_MAX = 2048;
export const DIGGER_TOKEN_MAX = 4096;
export const DIGGER_PROMPT_MAX = 4 * 1024 * 1024;
export const DIGGER_TEXT_DELTA_MAX = 256 * 1024;
export const DIGGER_PERSONA_MAX = 64 * 1024;
export const DIGGER_TOOL_NAME_MAX = 160;
export const DIGGER_TOOL_INPUT_MAX = 512 * 1024;
export const DIGGER_TOOL_OUTPUT_MAX = 16_384;
export const DIGGER_STRUCTURED_MAX = 65_536;
export const DIGGER_REASON_MAX = 2000;
export const DIGGER_MESSAGE_MAX = 4000;
export const DIGGER_ASK_DETAIL_MAX = 300;
export const DIGGER_TARGET_MAX = 1000;
export const DIGGER_ATTACHMENTS_MAX = 64;
export const DIGGER_SKILLS_MAX = 512;
export const DIGGER_POLICY_RULES_MAX = 256;
export const DIGGER_POLICY_PATTERNS_MAX = 256;
export const DIGGER_POLICY_PATHS_MAX = 64;
export const DIGGER_VAULT_SERVERS_MAX = 32;
export const DIGGER_HEADERS_MAX = 32;
export const DIGGER_ENV_MAX = 64;
export const DIGGER_ENV_KEY_MAX = 128;
export const DIGGER_ENV_VALUE_MAX = 2048;
export const DIGGER_PATHS_MAX = 256;
export const DIGGER_DISABLED_TOOLSETS_MAX = 64;
export const DIGGER_BROWSER_SITES_MAX = 256;
export const DIGGER_BROWSER_LOGINS_MAX = 128;

const TokenCount = z.number().int().min(0).max(1_000_000_000);

function fitsJsonBytes(value: unknown, maxBytes: number): boolean {
  if (value === undefined) return true;
  try {
    const encoded = JSON.stringify(value);
    return typeof encoded === 'string' && utf8ByteLength(encoded) <= maxBytes;
  } catch {
    return false;
  }
}

const BoundedToolInput = z.unknown().refine((v) => fitsJsonBytes(v, DIGGER_TOOL_INPUT_MAX), {
  message: `Tool input must serialize to at most ${DIGGER_TOOL_INPUT_MAX} UTF-8 bytes.`,
});

const BoundedStructured = z
  .record(z.string().min(1).max(200), z.unknown())
  .refine((r) => Object.keys(r).length <= 128 && fitsJsonBytes(r, DIGGER_STRUCTURED_MAX), {
    message: `Structured tool output must have at most 128 keys and ${DIGGER_STRUCTURED_MAX} UTF-8 bytes.`,
  });

const BoundedEnv = z
  .record(z.string().min(1).max(DIGGER_ENV_KEY_MAX), z.string().max(DIGGER_ENV_VALUE_MAX))
  .refine((r) => Object.keys(r).length <= DIGGER_ENV_MAX, {
    message: `Turn environment may carry at most ${DIGGER_ENV_MAX} entries.`,
  });

/* Shared data shapes ----------------------------------------------------------------------------------------------- */

export const DiggerSandbox = z.enum(['read-only', 'workspace-write']);
export type DiggerSandbox = z.infer<typeof DiggerSandbox>;

export const DiggerAttachment = z.object({
  id: z.string().min(1).max(DIGGER_ID_MAX),
  name: z.string().min(1).max(512),
  mediaType: z.string().min(1).max(200),
  size: z
    .number()
    .int()
    .min(0)
    .max(512 * 1024 * 1024),
  kind: z.enum(['image', 'text', 'document', 'file']),
  /** Absolute path to the runner-owned attachment copy inside the pod. */
  path: z.string().min(1).max(DIGGER_PATH_MAX),
});
export type DiggerAttachment = z.infer<typeof DiggerAttachment>;

export const DiggerMcp = z.object({
  url: z.string().min(1).max(DIGGER_URL_MAX),
  token: z.string().min(1).max(DIGGER_TOKEN_MAX),
});
export type DiggerMcp = z.infer<typeof DiggerMcp>;

export const DiggerVaultMcpServer = z.object({
  name: z.string().min(1).max(DIGGER_TOOL_NAME_MAX),
  url: z.string().min(1).max(DIGGER_URL_MAX),
  headers: z
    .array(
      z.object({
        name: z.string().min(1).max(160),
        value: z.string().max(DIGGER_TOKEN_MAX),
      }),
    )
    .max(DIGGER_HEADERS_MAX),
  tools: z.array(z.string().min(1).max(DIGGER_TOOL_NAME_MAX)).max(256),
});
export type DiggerVaultMcpServer = z.infer<typeof DiggerVaultMcpServer>;

export const DiggerBrowserLogin = z.object({
  entryId: z.string().min(1).max(DIGGER_ID_MAX),
  name: z.string().min(1).max(200),
  origin: z.string().min(1).max(DIGGER_URL_MAX),
  username: z.string().max(512),
  otp: z.boolean(),
});
export type DiggerBrowserLogin = z.infer<typeof DiggerBrowserLogin>;

export const DiggerBrowserAccess = z.object({
  cdpUrl: z.string().min(1).max(DIGGER_URL_MAX),
  sites: z.array(z.string().min(1).max(512)).max(DIGGER_BROWSER_SITES_MAX).nullable(),
  logins: z.array(DiggerBrowserLogin).max(DIGGER_BROWSER_LOGINS_MAX).optional(),
});
export type DiggerBrowserAccess = z.infer<typeof DiggerBrowserAccess>;

export const DiggerPolicyAction = z.enum(['allow', 'approve', 'block']);
export type DiggerPolicyAction = z.infer<typeof DiggerPolicyAction>;

export const DiggerPolicyRule = z.object({
  tools: z.array(z.string().min(1).max(DIGGER_TOOL_NAME_MAX)).min(1).max(DIGGER_POLICY_PATTERNS_MAX),
  action: DiggerPolicyAction,
  message: z.string().max(DIGGER_MESSAGE_MAX).optional(),
  key: KeyId.optional(),
  paths: z.array(z.string().min(1).max(DIGGER_PATH_MAX)).max(DIGGER_POLICY_PATHS_MAX).optional(),
});
export type DiggerPolicyRule = z.infer<typeof DiggerPolicyRule>;

export const DiggerToolPolicy = z.object({
  rules: z.array(DiggerPolicyRule).max(DIGGER_POLICY_RULES_MAX),
  default: DiggerPolicyAction,
  review: z.boolean().optional(),
  /**
   * Tools whose results stay out of memory (Whombat's Finance tools): once one runs in the turn, or Whombat's answer
   * says the books came into view, `memory` and `skill_manage` are refused with `message` and the post-answer review
   * doesn't run. With `allow` (Finance's short list), every tool none of its patterns matches is refused with `refused`
   * from then on too. Absent: none.
   */
  privateTools: z
    .object({
      tools: z.array(z.string().min(1).max(DIGGER_TOOL_NAME_MAX)).min(1).max(DIGGER_POLICY_PATTERNS_MAX),
      message: z.string().min(1).max(DIGGER_MESSAGE_MAX),
      allow: z.array(z.string().min(1).max(DIGGER_TOOL_NAME_MAX)).max(DIGGER_POLICY_PATTERNS_MAX).optional(),
      refused: z.string().min(1).max(DIGGER_MESSAGE_MAX).optional(),
    })
    .optional(),
});
export type DiggerToolPolicy = z.infer<typeof DiggerToolPolicy>;

/** The agent's identity, house rules and owner notes rendered as plain Markdown text. */
export const DiggerPersona = z.object({
  soul: z.string().max(DIGGER_PERSONA_MAX),
  whombat: z.string().max(DIGGER_PERSONA_MAX),
  notes: z.string().max(DIGGER_PERSONA_MAX).optional(),
});
export type DiggerPersona = z.infer<typeof DiggerPersona>;

/**
 * Server-decided AI gateway fallback metadata carried in `turn.start.route` when the server moved a gateway turn onto
 * the person's own subscription.
 */
export const DiggerGatewayFallback = z.object({
  from: GatewayProvider,
  code: GatewayRefusalCode.optional(),
  name: z.string().min(1).max(200).optional(),
});
export type DiggerGatewayFallback = z.infer<typeof DiggerGatewayFallback>;

/**
 * How Digger's model client authenticates and routes this turn:
 * - `gateway`: the AI gateway (Fusebox or compatible) form with its sandbox bridge URL, empty config folder and
 *   credential reference (in a pod, the per-attempt ref swapped by the forwarder; in a task sandbox, the agent token);
 * - `own_plan`: the owner's own Claude plan credential home (`CLAUDE_CONFIG_DIR`);
 * - `chatgpt`: the ChatGPT subscription route reading `auth.json` from the turn's profile folder (the person's own, or
 *   the lent access token in `_feedback` for outsiders' turns);
 * - `api_key`: an Anthropic or OpenAI API key stored in a mounted 0600 file;
 * - `local`: a custom or local OpenAI-compatible Chat Completions model on the network;
 * - `none`: development / test turns without a sign-in.
 *
 * `stage` (`'pilot' | 'parity'`) tells Digger's route chooser whether pilot-only restrictions or full parity routes
 * (and cross-provider gateway fallback) apply.
 */
export const DiggerRoute = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('gateway'),
    stage: DiggerRouteStage.optional(),
    provider: GatewayProvider.optional(),
    name: z.string().min(1).max(200),
    gatewayKind: GatewayKind.optional(),
    baseUrl: z.string().min(1).max(DIGGER_URL_MAX),
    home: z.string().min(1).max(DIGGER_PATH_MAX),
    credentialRef: z.string().min(1).max(DIGGER_TOKEN_MAX),
  }),
  z.object({
    kind: z.literal('own_plan'),
    stage: DiggerRouteStage.optional(),
    provider: z.enum(['claude', 'codex']).optional(),
    credentialHome: z.string().min(1).max(DIGGER_PATH_MAX),
    authMode: z.enum(['subscription_cli', 'api_key']).optional(),
    gatewayFallback: DiggerGatewayFallback.optional(),
  }),
  z.object({
    kind: z.literal('chatgpt'),
    stage: DiggerRouteStage.optional(),
    profileDir: z.string().min(1).max(DIGGER_PATH_MAX),
    authMode: z.enum(['chatgpt', 'access_token']).optional(),
    gatewayFallback: DiggerGatewayFallback.optional(),
  }),
  z.object({
    kind: z.literal('api_key'),
    stage: DiggerRouteStage.optional(),
    provider: z.enum(['claude', 'codex']),
    apiKeyFile: z.string().min(1).max(DIGGER_PATH_MAX),
    baseUrl: z.string().min(1).max(DIGGER_URL_MAX).optional(),
  }),
  z.object({
    kind: z.literal('local'),
    stage: DiggerRouteStage.optional(),
    baseUrl: z.string().min(1).max(DIGGER_URL_MAX),
    model: z.string().min(1).max(200),
    apiKeyFile: z.string().min(1).max(DIGGER_PATH_MAX).optional(),
  }),
  z.object({
    kind: z.literal('none'),
    stage: DiggerRouteStage.optional(),
    provider: AgentProvider.optional(),
  }),
]);
export type DiggerRoute = z.infer<typeof DiggerRoute>;

/* TurnEvent mirror (packages/agent-runtime/src/contract.ts + timing phase) ----------------------------------------- */

export const DiggerToolCategory = z.enum([
  'read',
  'edit',
  'command',
  'search',
  'web',
  'delegate',
  'mcp',
  'other',
]);
export type DiggerToolCategory = z.infer<typeof DiggerToolCategory>;

export const DiggerToolOutcome = z.object({
  exitCode: z.number().int().min(-1000).max(1000).optional(),
  error: z.enum(['error', 'denied', 'cancelled']).optional(),
  output: z.string().max(DIGGER_TOOL_OUTPUT_MAX).optional(),
  structured: BoundedStructured.optional(),
  /** Whombat's tool said the owner's books are in view from this answer on (`FINANCE_TURN_META`). */
  financeTurn: z.literal(true).optional(),
});
export type DiggerToolOutcome = z.infer<typeof DiggerToolOutcome>;

export const DiggerTurnUsage = z.object({
  inputTokens: TokenCount,
  outputTokens: TokenCount,
  cacheReadTokens: TokenCount.optional(),
  cacheWriteTokens: TokenCount.optional(),
  largestCallInputTokens: TokenCount.optional(),
  costUsd: z.number().min(0).max(1_000_000).optional(),
});
export type DiggerTurnUsage = z.infer<typeof DiggerTurnUsage>;

export const DiggerRunSignalState = z.enum(['quota_exhausted', 'auth_expired', 'auth_revoked', 'outage']);
export type DiggerRunSignalState = z.infer<typeof DiggerRunSignalState>;

const ToolIdsShape = {
  id: z.string().min(1).max(DIGGER_ID_MAX).optional(),
  parentId: z.string().min(1).max(DIGGER_ID_MAX).optional(),
};

export const DiggerTurnEvent = z.discriminatedUnion('type', [
  z.object({ type: z.literal('session'), sessionId: z.string().min(1).max(DIGGER_ID_MAX) }),
  z.object({ type: z.literal('thinking') }),
  z.object({ type: z.literal('text_delta'), text: z.string().max(DIGGER_TEXT_DELTA_MAX) }),
  z.object({
    type: z.literal('tool_call'),
    name: z.string().min(1).max(DIGGER_TOOL_NAME_MAX),
    input: BoundedToolInput,
    category: DiggerToolCategory.optional(),
    paths: z.array(z.string().min(1).max(DIGGER_PATH_MAX)).max(DIGGER_PATHS_MAX).optional(),
    ...ToolIdsShape,
  }),
  z.object({
    type: z.literal('tool_result'),
    name: z.string().min(1).max(DIGGER_TOOL_NAME_MAX),
    ok: z.boolean(),
    outcome: DiggerToolOutcome.optional(),
    ...ToolIdsShape,
  }),
  z.object({
    type: z.literal('permission'),
    tool: z.string().min(1).max(DIGGER_TOOL_NAME_MAX),
    allowed: z.boolean(),
    reason: z.string().max(DIGGER_REASON_MAX).optional(),
    target: z.string().max(DIGGER_TARGET_MAX).optional(),
    ...ToolIdsShape,
  }),
  z.object({
    type: z.literal('rate_limits'),
    usage: ProbeUsage,
  }),
  z.object({
    type: z.literal('speed'),
    fast: z.boolean(),
    skipped: FastSkippedReason.optional(),
  }),
  z.object({
    type: z.literal('final'),
    text: z.string().max(DIGGER_PROMPT_MAX),
    usage: DiggerTurnUsage.optional(),
    /** The model the provider says answered (what the account's default resolved to when no model was named). */
    model: ModelId.optional(),
  }),
  z.object({ type: z.literal('answered') }),
  z.object({ type: z.literal('steered'), id: z.string().min(1).max(DIGGER_ID_MAX) }),
  z.object({
    type: z.literal('error'),
    message: z.string().min(1).max(DIGGER_MESSAGE_MAX),
    retryable: z.boolean(),
    credentialState: DiggerRunSignalState.optional(),
    credentialUntil: z.string().min(1).max(64).optional(),
    code: z.string().min(1).max(120).optional(),
  }),
  z.object({
    type: z.literal('timing'),
    phase: z.string().min(1).max(64),
    atMs: z.number().min(0),
    /** Optional per-call indicator of whether Digger's Claude client used a prewarmed spare process. */
    usedSpare: z.boolean().optional(),
  }),
]);
export type DiggerTurnEvent = z.infer<typeof DiggerTurnEvent>;

/* Runner → Digger messages ----------------------------------------------------------------------------------------- */

export const DiggerHello = z.object({
  type: z.literal('hello'),
  v: z.literal(DIGGER_PROTOCOL_VERSION),
});
export type DiggerHello = z.infer<typeof DiggerHello>;

export const DiggerTurnStart = z.object({
  type: z.literal('turn.start'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  attempt: z.number().int().min(1).max(1_000_000),
  resumeSessionId: z.string().min(1).max(DIGGER_ID_MAX).nullable().optional(),
  freshIfSessionGone: z.boolean().optional(),
  replyOnly: z.boolean().optional(),
  /**
   * The turn has the owner's books open from its start (`DispatchContext.financeTurn`): Digger's policy counts them as
   * in view before its first call, so every tool result of the turn says so. Absent: they come into view during the
   * turn, if at all.
   */
  financeTurn: z.literal(true).optional(),
  prompt: z.string().max(DIGGER_PROMPT_MAX),
  attachments: z.array(DiggerAttachment).max(DIGGER_ATTACHMENTS_MAX),
  model: z.string().min(1).max(200).nullable().optional(),
  /** Known context window in tokens from the provider or gateway catalog; absent falls back to Digger's own table. */
  contextWindow: ModelContextWindow.nullable().optional(),
  /** Fast small model on the same route for context compaction summaries; absent uses the turn's own model. */
  summaryModel: z.string().min(1).max(200).nullable().optional(),
  effort: AgentEffort.nullable().optional(),
  fast: z.boolean().nullable().optional(),
  cwd: z.string().min(1).max(DIGGER_PATH_MAX),
  sandbox: DiggerSandbox,
  network: z.boolean(),
  mcp: DiggerMcp,
  vaultMcpServers: z.array(DiggerVaultMcpServer).max(DIGGER_VAULT_SERVERS_MAX).optional(),
  policy: DiggerToolPolicy,
  persona: DiggerPersona,
  replyLanguage: z.string().min(1).max(32).nullable().optional(),
  /** The prompt already says which language to reply in: Digger leaves its own language lines out of the turn. */
  languageInPrompt: z.boolean().optional(),
  braveApiKey: z.string().min(1).max(DIGGER_TOKEN_MAX).nullable().optional(),
  /** Optional browser relay and Vault login descriptors for this turn (absent/null: browser tools off). */
  browser: DiggerBrowserAccess.nullable().optional(),
  disabledSkills: z.array(z.string().min(1).max(200)).max(DIGGER_SKILLS_MAX),
  /** Toolsets turned off for this turn (for example Feedback assessments keeping only MCP + optional browser). */
  disabledToolsets: z.array(z.string().min(1).max(64)).max(DIGGER_DISABLED_TOOLSETS_MAX).optional(),
  route: DiggerRoute,
  /**
   * True when outsiders' input started this turn (Feedback assessments, tracker customer reports, incoming mail).
   * Digger disables memory reading/writing, post-answer review, owner skills and session search, and keeps all
   * session and write records inside `profileDir` (never the owner's profile).
   */
  outside: z.boolean().optional(),
  /** True for a Feedback assessment turn (keeps only MCP tools plus optional restricted browser). */
  assessment: z.boolean().optional(),
  /**
   * Profile folder Digger uses for `digger/sessions/`, `digger/writes/` and `memories/`: the owner's profile for the
   * person's turns, or the outsiders' profile (`profiles/_feedback`) for outsiders' turns.
   */
  profileDir: z.string().min(1).max(DIGGER_PATH_MAX).optional(),
  /** Per-attempt token Digger passes to pod-routed commands and logins; revoked when this connection closes. */
  attemptRef: z.string().min(1).max(DIGGER_ID_MAX).optional(),
  /** Non-secret per-turn environment variables (such as git author identity). */
  env: BoundedEnv.optional(),
});
export type DiggerTurnStart = z.infer<typeof DiggerTurnStart>;

export const DiggerTurnSteer = z.object({
  type: z.literal('turn.steer'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  id: z.string().min(1).max(DIGGER_ID_MAX),
  prompt: z.string().min(1).max(DIGGER_PROMPT_MAX),
  attachments: z.array(DiggerAttachment).max(DIGGER_ATTACHMENTS_MAX).optional(),
});
export type DiggerTurnSteer = z.infer<typeof DiggerTurnSteer>;

export const DiggerTurnCancel = z.object({
  type: z.literal('turn.cancel'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  reason: z.string().max(DIGGER_REASON_MAX).optional(),
});
export type DiggerTurnCancel = z.infer<typeof DiggerTurnCancel>;

export const DiggerTurnAskAnswer = z.object({
  type: z.literal('turn.ask_answer'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  askId: z.string().min(1).max(DIGGER_ID_MAX),
  allow: z.boolean(),
  reason: z.string().max(DIGGER_REASON_MAX),
  message: z.string().max(DIGGER_MESSAGE_MAX).optional(),
});
export type DiggerTurnAskAnswer = z.infer<typeof DiggerTurnAskAnswer>;

export const DiggerSessionForget = z.object({
  type: z.literal('session.forget'),
  sessionId: z.string().min(1).max(DIGGER_ID_MAX),
});
export type DiggerSessionForget = z.infer<typeof DiggerSessionForget>;

export const DiggerClientMessage = z.discriminatedUnion('type', [
  DiggerHello,
  DiggerTurnStart,
  DiggerTurnSteer,
  DiggerTurnCancel,
  DiggerTurnAskAnswer,
  DiggerSessionForget,
]);
export type DiggerClientMessage = z.infer<typeof DiggerClientMessage>;

/* Digger → Runner messages ----------------------------------------------------------------------------------------- */

export const DiggerReady = z.object({
  type: z.literal('ready'),
  v: z.literal(DIGGER_PROTOCOL_VERSION),
  version: z.string().min(1).max(DIGGER_VERSION_MAX),
});
export type DiggerReady = z.infer<typeof DiggerReady>;

export const DiggerTurnEventMessage = z.object({
  type: z.literal('turn.event'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  event: DiggerTurnEvent,
});
export type DiggerTurnEventMessage = z.infer<typeof DiggerTurnEventMessage>;

export const DiggerToolAskKey = z.enum(['web.browse', 'browser.use']);
export type DiggerToolAskKey = z.infer<typeof DiggerToolAskKey>;

export const DiggerTurnAsk = z.object({
  type: z.literal('turn.ask'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  askId: z.string().min(1).max(DIGGER_ID_MAX),
  keyId: DiggerToolAskKey,
  tool: z.string().min(1).max(DIGGER_TOOL_NAME_MAX),
  detail: z.string().max(DIGGER_ASK_DETAIL_MAX),
  toolCallId: z.string().min(1).max(DIGGER_ID_MAX).optional(),
});
export type DiggerTurnAsk = z.infer<typeof DiggerTurnAsk>;

export const DiggerTurnSteered = z.object({
  type: z.literal('turn.steered'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  id: z.string().min(1).max(DIGGER_ID_MAX),
});
export type DiggerTurnSteered = z.infer<typeof DiggerTurnSteered>;

export const DiggerTurnStopReason = z.enum(['end_turn', 'cancelled', 'refusal', 'error']);
export type DiggerTurnStopReason = z.infer<typeof DiggerTurnStopReason>;

export const DiggerTurnDone = z.object({
  type: z.literal('turn.done'),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX),
  stopReason: DiggerTurnStopReason,
  error: z.string().max(DIGGER_MESSAGE_MAX).optional(),
});
export type DiggerTurnDone = z.infer<typeof DiggerTurnDone>;

export const DiggerSessionForgotten = z.object({
  type: z.literal('session.forgotten'),
  sessionId: z.string().min(1).max(DIGGER_ID_MAX),
  dropped: z.boolean(),
});
export type DiggerSessionForgotten = z.infer<typeof DiggerSessionForgotten>;

export const DiggerProtocolError = z.object({
  type: z.literal('protocol.error'),
  message: z.string().min(1).max(DIGGER_MESSAGE_MAX),
  dispatchId: z.string().min(1).max(DIGGER_ID_MAX).optional(),
});
export type DiggerProtocolError = z.infer<typeof DiggerProtocolError>;

export const DiggerServerMessage = z.discriminatedUnion('type', [
  DiggerReady,
  DiggerTurnEventMessage,
  DiggerTurnAsk,
  DiggerTurnSteered,
  DiggerTurnDone,
  DiggerSessionForgotten,
  DiggerProtocolError,
]);
export type DiggerServerMessage = z.infer<typeof DiggerServerMessage>;

/* Pure JSON-line framing helpers ----------------------------------------------------------------------------------- */

export type DiggerParseResult<T> = { ok: true; message: T } | { ok: false; error: string };

/** Strips `digger:` when present so warm maps and disk paths use the bare session id. */
export function stripDiggerSessionPrefix(id: string): string {
  return id.startsWith(DIGGER_SESSION_PREFIX) ? id.slice(DIGGER_SESSION_PREFIX.length) : id;
}

/** Formats a bare session id with the `digger:` prefix (idempotent). */
export function formatDiggerSessionId(id: string): string {
  return id.startsWith(DIGGER_SESSION_PREFIX) ? id : `${DIGGER_SESSION_PREFIX}${id}`;
}

/** Encodes a protocol message as a single newline-terminated JSON line, enforcing `DIGGER_LINE_MAX`. */
export function encodeDiggerLine(message: DiggerClientMessage | DiggerServerMessage): string {
  const json = JSON.stringify(message);
  if (utf8ByteLength(json) + 1 > DIGGER_LINE_MAX) {
    throw new Error(`Digger wire message exceeds ${DIGGER_LINE_MAX} bytes.`);
  }
  return `${json}\n`;
}

function parseLine<T>(line: string, schema: z.ZodType<T>, maxBytes = DIGGER_LINE_MAX): DiggerParseResult<T> {
  if (utf8ByteLength(line) > maxBytes) {
    return { ok: false, error: `Line exceeds ${maxBytes} bytes.` };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, error: 'Malformed JSON line.' };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue?.path.length ? `${issue.path.join('.')}: ` : '';
    return { ok: false, error: `Invalid protocol message (${path}${issue?.message ?? 'schema mismatch'}).` };
  }
  return { ok: true, message: parsed.data };
}

/** Parses and validates one JSON line sent from the runner to Digger. */
export function parseDiggerClientLine(
  line: string,
  maxBytes = DIGGER_LINE_MAX,
): DiggerParseResult<DiggerClientMessage> {
  return parseLine(line, DiggerClientMessage, maxBytes);
}

/** Parses and validates one JSON line sent from Digger to the runner. */
export function parseDiggerServerLine(
  line: string,
  maxBytes = DIGGER_LINE_MAX,
): DiggerParseResult<DiggerServerMessage> {
  return parseLine(line, DiggerServerMessage, maxBytes);
}

/* Hermes conversations Digger leaves out --------------------------------------------------------------------------- */

/**
 * Hermes conversations this Whombat was asked to delete while no Hermes here can take them out of Hermes's store
 * (`state.db`): the runner lists them in the person's profile at this path, and Digger's `session_search` leaves out
 * each one with every segment and helper conversation that grew from it. Hermes deletes them when it runs here again.
 */
export const FORGOTTEN_HERMES_SESSIONS_FILE = 'digger/forgotten-hermes-sessions.json';
export const FORGOTTEN_HERMES_SESSIONS_MAX = 50_000;
/** The most the file may be (the longest ids at the most entries, with room to spare). */
export const FORGOTTEN_HERMES_SESSIONS_BYTES_MAX = 8 * 1024 * 1024;

/** Hermes's own id of a conversation (Whombat's after `hermes:`): its first segment. */
export const ForgottenHermesId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/);

export const ForgottenHermesSessions = z.object({
  version: z.literal(1),
  ids: z.array(ForgottenHermesId).max(FORGOTTEN_HERMES_SESSIONS_MAX),
});
export type ForgottenHermesSessions = z.infer<typeof ForgottenHermesSessions>;
