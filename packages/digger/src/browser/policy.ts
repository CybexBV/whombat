/**
 * Fail-closed tool policy evaluation and keyed asks (`browser.use`, `web.browse`) for Digger's
 * browser and web tools. Mirrors Whombat's policy semantics: first matching rule wins, fnmatch-style
 * tool patterns, short redacted ask detail, and immediate abort on Stop.
 */
import type { DiggerPolicyAction, DiggerToolAskKey, DiggerToolPolicy, KeyId } from '@whombat/core';
import type { DiggerAskReply, DiggerAskRequest } from '../runner.js';
import type { BrowserRedactor } from './redaction.js';

export const POLICY_REFUSED = 'Whombat’s tool policy doesn’t allow this.';
export const POLICY_NOT_ASKED = 'Nobody said yes to this, so it didn’t happen.';
export const POLICY_NOBODY_ASKED = 'Nobody could be asked about this here, so it didn’t happen.';
export const POLICY_CANCELLED = 'Cancelled.';

const ASK_DETAIL_MAX = 300;
const DETAIL_ARG_NAMES = ['url', 'urls', 'query', 'q', 'search_query', 'site', 'prompt', 'handle'] as const;
/** Tools whose input text/keys may be sensitive and must never appear in an approval card detail. */
const PRIVATE_INPUT_TOOLS = new Set(['browser_type', 'browser_press']);

export interface PolicyDecision {
  readonly action: DiggerPolicyAction;
  readonly message: string;
  readonly key?: KeyId;
}

/** Converts an fnmatch-style wildcard pattern (`*`, `?`, `[abc]`, `[!abc]`) into a strict RegExp. */
export function matchesToolPattern(toolName: string, pattern: string): boolean {
  if (!pattern) return false;
  if (pattern === '*') return true;
  if (!/[*?[\]]/.test(pattern)) return toolName === pattern;
  let re = '^';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i] as string;
    if (ch === '*') {
      re += '.*';
    } else if (ch === '?') {
      re += '.';
    } else if (ch === '[') {
      let j = i + 1;
      if (j < pattern.length && (pattern[j] === '!' || pattern[j] === '^')) j++;
      if (j < pattern.length && pattern[j] === ']') j++;
      while (j < pattern.length && pattern[j] !== ']') j++;
      if (j >= pattern.length) {
        re += '\\[';
      } else {
        let body = pattern.slice(i + 1, j);
        if (body.startsWith('!')) body = `^${body.slice(1)}`;
        body = body.replace(/\\/g, '\\\\');
        re += `[${body}]`;
        i = j;
      }
    } else if (/[\\^$+?.()|{}]/.test(ch)) {
      re += `\\${ch}`;
    } else {
      re += ch;
    }
  }
  re += '$';
  try {
    return new RegExp(re).test(toolName);
  } catch {
    return false;
  }
}

/** Evaluates `policy` for `toolName`; first matching rule decides, falling back to `policy.default`. */
export function decideToolPolicy(policy: DiggerToolPolicy, toolName: string): PolicyDecision {
  for (const rule of policy.rules) {
    if (rule.paths && rule.paths.length > 0) continue;
    if (rule.tools.some((p) => matchesToolPattern(toolName, p))) {
      return {
        action: rule.action,
        message: rule.message ?? '',
        ...(rule.key ? { key: rule.key } : {}),
      };
    }
  }
  return { action: policy.default, message: '' };
}

/**
 * Extracts a concise, redacted description of what the tool call targets (URL, query, site),
 * capped at 300 characters. Never includes typed text or pressed keys.
 */
export function extractAskDetail(
  toolName: string,
  input: Record<string, unknown>,
  redactor?: BrowserRedactor,
): string {
  if (PRIVATE_INPUT_TOOLS.has(toolName)) return '';
  for (const name of DETAIL_ARG_NAMES) {
    const value = input[name];
    let text = '';
    if (Array.isArray(value)) {
      text = value
        .filter((v): v is string | number => typeof v === 'string' || typeof v === 'number')
        .map(String)
        .join(' ');
    } else if (typeof value === 'string' || typeof value === 'number') {
      text = String(value);
    }
    const compact = text.replace(/\s+/g, ' ').trim();
    if (compact) {
      const scrubbed = redactor ? redactor.redactText(compact) : compact;
      return scrubbed.slice(0, ASK_DETAIL_MAX);
    }
  }
  return '';
}

function isToolAskKey(key: KeyId | undefined): key is DiggerToolAskKey {
  return key === 'browser.use' || key === 'web.browse';
}

function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new Error(POLICY_CANCELLED));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error(POLICY_CANCELLED));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (err: unknown) => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      },
    );
  });
}

export type ToolAuthorization =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly message: string; readonly cancelled?: boolean };

export interface AuthorizeKeyedToolOptions {
  readonly policy?: DiggerToolPolicy;
  readonly ask?: (request: DiggerAskRequest) => Promise<DiggerAskReply>;
  readonly signal: AbortSignal;
  readonly toolCallId?: string;
  readonly redactor?: BrowserRedactor;
}

/**
 * Checks the turn's tool policy and, when the matching rule says `approve` for `browser.use` or
 * `web.browse`, asks the person through `ask`. Fails closed on any missing callback, error, or
 * unknown action, and aborts immediately when `signal` fires.
 */
export async function authorizeKeyedTool(
  toolName: string,
  input: Record<string, unknown>,
  options: AuthorizeKeyedToolOptions,
): Promise<ToolAuthorization> {
  if (options.signal.aborted) {
    return { allowed: false, message: POLICY_CANCELLED, cancelled: true };
  }
  if (!options.policy) {
    return { allowed: true };
  }

  let decision: PolicyDecision;
  try {
    decision = decideToolPolicy(options.policy, toolName);
  } catch {
    return { allowed: false, message: POLICY_REFUSED };
  }

  if (decision.action === 'allow') {
    return { allowed: true };
  }
  if (decision.action === 'block') {
    return { allowed: false, message: decision.message || POLICY_REFUSED };
  }
  if (decision.action !== 'approve') {
    return { allowed: false, message: POLICY_REFUSED };
  }

  if (!isToolAskKey(decision.key)) {
    return { allowed: false, message: decision.message || POLICY_NOT_ASKED };
  }
  if (!options.ask) {
    return { allowed: false, message: POLICY_NOBODY_ASKED };
  }

  const request: DiggerAskRequest = {
    keyId: decision.key,
    tool: toolName,
    detail: extractAskDetail(toolName, input, options.redactor),
    ...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
  };

  let reply: DiggerAskReply;
  try {
    reply = await raceWithAbort(options.ask(request), options.signal);
  } catch {
    if (options.signal.aborted) {
      return { allowed: false, message: POLICY_CANCELLED, cancelled: true };
    }
    return { allowed: false, message: POLICY_NOT_ASKED };
  }

  if (options.signal.aborted) {
    return { allowed: false, message: POLICY_CANCELLED, cancelled: true };
  }
  if (reply.allow) {
    return { allowed: true };
  }
  return { allowed: false, message: reply.message?.trim() || POLICY_NOT_ASKED };
}
