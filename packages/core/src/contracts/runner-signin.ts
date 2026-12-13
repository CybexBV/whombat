/**
 * Runner sign-in executor schemas and endpoints: the server relays provider sign-in steps to the runner, which runs
 * provider CLIs in the person's own credential homes (one per provider). `submitSecret` requests carry a secret and
 * must never be logged.
 */
import { z } from 'zod';
import { Timestamp } from '../domain/common.js';
import {
  ConsoleCols,
  ConsoleInputText,
  ConsoleOffset,
  ConsoleOutputData,
  ConsoleRows,
  ProviderConsoleId,
} from '../domain/signins.js';
import {
  USAGE_ERROR_MAX,
  USAGE_PLAN_MAX,
  USAGE_WINDOWS_MAX,
  UsageCredentialKind,
  UsageProvider,
  UsageWindow,
} from '../domain/usage.js';
import { endpoint, RUNNER_PREFIX } from './endpoint.js';

export const CredentialProviderName = z.enum(['claude', 'codex', 'github']);

const SignInTarget = z.object({
  loginId: z.string().regex(/^plg_[A-Za-z0-9_-]{8,40}$/),
  provider: CredentialProviderName,
  authMode: z
    .string()
    .min(1)
    .max(32)
    .regex(/^[a-z][a-z0-9_]*$/),
});

const SignInFailure = z.object({
  ok: z.literal(false),
  code: z.string().max(64),
  message: z.string().max(500),
});

/**
 * What a usage probe read: the runner asks the unmodified CLI in the person's own credential home without reading
 * credential files directly. `error` is set when the probe ran but usage could not be read.
 */
export const ProbeUsage = z.object({
  provider: UsageProvider,
  kind: UsageCredentialKind,
  plan: z.string().max(USAGE_PLAN_MAX).nullable(),
  windows: z.array(UsageWindow).max(USAGE_WINDOWS_MAX),
  observedAt: Timestamp,
  error: z.string().max(USAGE_ERROR_MAX).nullable(),
});
export type ProbeUsage = z.infer<typeof ProbeUsage>;

/** One stored sign-in's metadata (no secret). */
export const CredentialMeta = z.object({
  v: z.literal(1),
  provider: CredentialProviderName,
  authMode: z.string().max(32),
  createdAt: Timestamp,
  expiresAt: Timestamp.nullable(),
  verified: z.enum(['valid', 'unverified']),
  verifiedAt: Timestamp.nullable(),
  /** The person confirmed they created this token (Codex access tokens). */
  creatorAttested: z.boolean(),
  /** GitHub: the login the sign-in belongs to, when gh said. */
  login: z.string().max(100).nullable(),
  /**
   * The last run's signal about this sign-in, until it clears (a good run clears it): `until` is when a quota resets
   * or when to look at an outage again (null: until the next good run).
   */
  signal: z
    .object({
      state: z.enum(['quota_exhausted', 'auth_expired', 'auth_revoked', 'outage']),
      at: Timestamp,
      until: Timestamp.nullable(),
    })
    .nullable(),
});

/**
 * The requests the server queues for the runner (`signin.poll`) and the result each method answers with
 * (`signin.answer`): method → params and result schemas.
 */
export const SIGNIN_METHODS = {
  submitSecret: {
    params: SignInTarget.extend({
      secret: z.string().min(8).max(4_096),
      expiresAt: Timestamp.nullable(),
      creatorAttested: z.boolean(),
    }),
    result: z.union([
      z.object({
        ok: z.literal(true),
        verified: z.enum(['valid', 'unverified']),
        login: z.string().max(100).nullable(),
      }),
      SignInFailure,
    ]),
  },
  startDevice: {
    params: SignInTarget,
    result: z.union([
      z.object({
        ok: z.literal(true),
        device: z.object({
          verificationUri: z.url().max(500),
          userCode: z.string().max(40),
          expiresAt: Timestamp,
        }),
      }),
      SignInFailure,
    ]),
  },
  cancel: { params: z.object({ loginId: SignInTarget.shape.loginId }), result: z.null() },
  logout: {
    params: z.object({ provider: CredentialProviderName }),
    result: z.object({ removed: z.boolean(), authMode: z.string().max(32).nullable() }),
  },
  /** The sign-ins in the credential homes, one per provider at most. */
  list: {
    params: z.object({}),
    result: z.array(z.object({ provider: CredentialProviderName, meta: CredentialMeta })).max(3),
  },
  /** The person's GitHub token for one git operation or API call (null: none). */
  githubToken: { params: z.object({}), result: z.string().max(1_024).nullable() },
  /**
   * Start the fixed login command in a PTY with the provider's credential home, sized `cols`×`rows`. The runner then
   * reports output and the exit through `signin.console`, and stops the process by itself after the TTL.
   */
  consoleStart: {
    params: z.object({
      consoleId: ProviderConsoleId,
      provider: z.literal('claude'),
      authMode: z.literal('subscription_cli'),
      cols: ConsoleCols,
      rows: ConsoleRows,
      /** When the runner stops it on its own (the server's `expiresAt`). */
      expiresAt: Timestamp,
    }),
    result: z.union([z.object({ ok: z.literal(true) }), SignInFailure]),
  },
  /** Keystrokes for a running console, in order (the server applies `seq` before relaying). Never logged. */
  consoleInput: {
    params: z.object({ consoleId: ProviderConsoleId, data: ConsoleInputText }),
    result: z.union([z.object({ ok: z.literal(true) }), SignInFailure]),
  },
  consoleResize: {
    params: z.object({ consoleId: ProviderConsoleId, cols: ConsoleCols, rows: ConsoleRows }),
    result: z.union([z.object({ ok: z.literal(true) }), SignInFailure]),
  },
  /** Stop a console (cancelled or expired); the runner still reports its exit. */
  consoleStop: {
    params: z.object({ consoleId: ProviderConsoleId, reason: z.enum(['cancelled', 'expired']) }),
    result: z.null(),
  },
  /** Read the person's subscription usage for one provider on the probe schedule or on demand (`usage.refresh`). */
  usageProbe: {
    params: z.object({ provider: UsageProvider }),
    result: z.union([z.object({ ok: z.literal(true), usage: ProbeUsage }), SignInFailure]),
  },
} as const;
export type SignInMethod = keyof typeof SIGNIN_METHODS;
export const SignInMethodName = z.enum(Object.keys(SIGNIN_METHODS) as [SignInMethod, ...SignInMethod[]]);

export const SignInRequest = z.object({
  id: z.string().min(1).max(64),
  method: SignInMethodName,
  /** Validated against `SIGNIN_METHODS[method].params`. */
  params: z.unknown(),
});
export type SignInRequest = z.infer<typeof SignInRequest>;

/** A device sign-in finished (the runner reports it on its own after `startDevice`). */
export const DeviceSignInDone = z.discriminatedUnion('ok', [
  z.object({
    loginId: SignInTarget.shape.loginId,
    ok: z.literal(true),
    login: z.string().max(100).nullable(),
  }),
  z.object({
    loginId: SignInTarget.shape.loginId,
    ok: z.literal(false),
    state: z.enum(['expired', 'failed', 'cancelled']),
    code: z.string().max(64),
    message: z.string().max(500),
  }),
]);

/**
 * What a sign-in console did, reported by the runner as it happens: output bytes in order (`offset` is the byte offset
 * of the first one, so a repeated report is recognized), then one `exit`. After exit 0 the runner checks the CLI's own
 * auth status and reports `completed` only when signed in. Output may echo what the person typed: never logged.
 */
export const ConsoleSignInEvent = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('output'),
    consoleId: ProviderConsoleId,
    offset: ConsoleOffset,
    data: ConsoleOutputData,
  }),
  z.object({
    kind: z.literal('exit'),
    consoleId: ProviderConsoleId,
    /** Null when a signal stopped it. */
    exitCode: z.number().int().min(-255).max(255).nullable(),
    state: z.enum(['completed', 'failed', 'cancelled', 'expired']),
    /** `failed`/`expired`: the `provider.*` code and explanation. */
    error: z.object({ code: z.string().max(64), message: z.string().max(500) }).nullable(),
  }),
]);
export type ConsoleSignInEvent = z.infer<typeof ConsoleSignInEvent>;

export const signInEndpoints = {
  poll: endpoint({
    id: 'signin.poll',
    method: 'POST',
    path: '/signin/poll',
    base: RUNNER_PREFIX,
    auth: 'runner',
    summary: 'Long-poll for sign-in steps to run (managed appliances; loopback only).',
    body: z.object({ waitMs: z.number().int().min(0).max(30_000).optional() }),
    response: z.object({ requests: z.array(SignInRequest).max(64) }),
  }),
  answer: endpoint({
    id: 'signin.answer',
    method: 'POST',
    path: '/signin/answer',
    base: RUNNER_PREFIX,
    auth: 'runner',
    summary: 'The result of one sign-in step (`SIGNIN_METHODS[method].result`), or why it failed.',
    body: z.discriminatedUnion('ok', [
      z.object({ id: z.string().max(64), ok: z.literal(true), result: z.unknown() }),
      z.object({ id: z.string().max(64), ok: z.literal(false), error: z.string().max(1_000) }),
    ]),
    response: z.object({ ok: z.boolean() }),
  }),
  event: endpoint({
    id: 'signin.event',
    method: 'POST',
    path: '/signin/event',
    base: RUNNER_PREFIX,
    auth: 'runner',
    summary: 'A device sign-in finished.',
    body: z.object({ done: DeviceSignInDone }),
    response: z.object({ ok: z.literal(true) }),
  }),
  console: endpoint({
    id: 'signin.console',
    method: 'POST',
    path: '/signin/console',
    base: RUNNER_PREFIX,
    auth: 'runner',
    summary:
      'Sign-in console output and exits, in order. The answer names consoles the server no longer knows, which the runner stops.',
    body: z.object({ events: z.array(ConsoleSignInEvent).min(1).max(64) }),
    response: z.object({ ok: z.literal(true), unknown: z.array(ProviderConsoleId).max(64) }),
  }),
};
