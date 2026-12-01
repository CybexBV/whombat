/**
 * Fail-closed tool policy engine for Digger.
 *
 * Evaluates Whombat's turn policy rules (the same JSON shape written for Hermes) before every tool
 * call: first matching rule decides `allow`, `approve` (a keyed ask to the person for `web.browse`
 * or `browser.use`), or `block`. Anything unnamed defaults to `block`, and any malformed policy,
 * unset environment variable in a path rule, or evaluation error fails closed (`block`).
 */
import { dirname, isAbsolute } from 'node:path';
import { z } from 'zod';
import { canonicalizeExistingPrefixSync, isInsideDir, resolveWithSymlinks } from './paths';
import type {
  CompiledToolPolicy,
  PolicyDecision,
  PolicyEvalContext,
  ToolAskKeyId,
  ToolPolicyAction,
  ToolPolicyInput,
} from './types';

export const POLICY_UNREADABLE = 'Tools are paused: Whombat’s tool policy can’t be read.';
export const POLICY_REFUSED = 'Whombat’s tool policy doesn’t allow this.';
export const POLICY_ASK = 'Whombat asks a person before this runs.';
export const NOT_ASKED = 'Nobody said yes to this, so it didn’t happen.';
export const NOBODY_ASKED = 'Nobody could be asked about this here, so it didn’t happen.';

const DETAIL_MAX = 300;
const DETAIL_ARGS = ['url', 'urls', 'query', 'q', 'search_query', 'prompt', 'text'] as const;
const PATH_ARGS = ['file_path', 'path', 'notebook_path', 'workdir'] as const;
const ENV_VAR_RE = /\$(\w+)|\$\{(\w+)\}/g;
const V4A_PATH_RE = /^\*\*\* (?:(?:Update|Add|Delete) File|Move to):\s*(.+?)\s*$/gm;
const SEARCH_DEFAULT_CWD_TOOLS = new Set(['search_files', 'Glob', 'Grep']);

const VALID_ASK_KEYS: ReadonlySet<string> = new Set<ToolAskKeyId>(['web.browse', 'browser.use']);

export function isToolAskKeyId(value: unknown): value is ToolAskKeyId {
  return typeof value === 'string' && VALID_ASK_KEYS.has(value);
}

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyError';
  }
}

export const ToolPolicyActionSchema = z.enum(['allow', 'approve', 'block']);

export const ToolPolicyRuleSchema = z.object({
  tools: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
  action: ToolPolicyActionSchema,
  message: z.string().optional(),
  key: z.string().optional(),
  paths: z.array(z.string().min(1)).optional(),
});

export const ToolPolicySchema = z.object({
  rules: z.array(ToolPolicyRuleSchema),
  /** Policies are always fail-closed: anything unmatched by a rule is refused. */
  default: z.literal('block').default('block'),
  review: z.boolean().optional(),
  privateTools: z
    .object({
      tools: z.array(z.string().min(1)).min(1),
      message: z.string().min(1),
      allow: z.array(z.string().min(1)).optional(),
      refused: z.string().min(1).optional(),
    })
    .refine((p) => !p.allow?.length || p.refused !== undefined, 'a short list needs its refusal')
    .optional(),
});

/** The tools that write to the profile's memory and skills. */
const MEMORY_WRITE_TOOLS: ReadonlySet<string> = new Set(['memory', 'skill_manage']);
/** The file tools that write a file: under the profile's skills they change a skill as `skill_manage` does. */
const SKILL_FILE_WRITE_TOOLS: ReadonlySet<string> = new Set(['write_file', 'patch']);

/**
 * Whether a call writes to memory or skills: `memory`, `skill_manage`, or a file write with any path under the
 * profile's skills (`skillsRoot`; unknown, or a path that can't be resolved, counts).
 */
async function writesMemory(
  toolName: string,
  input: unknown,
  evalCtx: PolicyEvalContext,
  skillsRoot: string | null,
): Promise<boolean> {
  if (MEMORY_WRITE_TOOLS.has(toolName)) return true;
  if (!SKILL_FILE_WRITE_TOOLS.has(toolName)) return false;
  if (!skillsRoot) return true;
  try {
    for (const raw of extractRawCallPaths(toolName, input)) {
      const { resolved } = await resolveWithSymlinks(raw, evalCtx.cwd, evalCtx.commandsHome);
      if (isInsideDir(resolved, skillsRoot)) return true;
    }
    return false;
  } catch {
    return true;
  }
}

/**
 * The turn's policy with its private tools (Finance's: `ToolPolicyInput.privateTools`): once a call to one is let
 * through, or Whombat's answer to any call says it holds private results (`markPrivate`: a conversation read that showed
 * the books), memory and skill writes (skill files included) are refused with its message for the rest of the turn, and
 * `review` turns false so the post-answer review doesn't read what it gave back. With a short list (`allow`: the owner's
 * books are open), every tool off it is refused too and no longer offered to the model. Delegated helpers share the
 * parent's policy, so a helper's call counts too, and a helper's calls keep to the list; from then on every result the
 * turn hands on says so (`privateInView`), the helper's own call included. A turn with the books open from its start
 * (`DiggerTurnStart.financeTurn`) is marked before its first call.
 */
function withPrivateTools(
  privateTools:
    | { tools: readonly string[]; message: string; allow?: readonly string[]; refused?: string }
    | undefined,
  skillsRoot: string | null,
  base: CompiledToolPolicy,
): CompiledToolPolicy {
  if (!privateTools) return base;
  let ran = false;
  const allow = privateTools.allow?.length ? privateTools.allow : null;
  const offList = (toolName: string) => ran && allow !== null && !allow.some((p) => fnmatch(toolName, p));
  return {
    valid: base.valid,
    get review() {
      return base.review && !ran;
    },
    defaultAction: base.defaultAction,
    async evaluate(toolName, input, evalCtx) {
      if (offList(toolName)) {
        const message = privateTools.refused ?? privateTools.message;
        return { action: 'block', reason: message, message, rule: 'whombat:private-list' };
      }
      if (ran && (await writesMemory(toolName, input, evalCtx, skillsRoot))) {
        const message = privateTools.message;
        return { action: 'block', reason: message, message, rule: 'whombat:private' };
      }
      const decision = await base.evaluate(toolName, input, evalCtx);
      if (decision.action !== 'block' && privateTools.tools.some((p) => fnmatch(toolName, p))) ran = true;
      return decision;
    },
    canAllowTool: (toolName) => !offList(toolName) && base.canAllowTool(toolName),
    ...(base.canAskTool
      ? { canAskTool: (toolName: string) => !offList(toolName) && (base.canAskTool?.(toolName) ?? false) }
      : {}),
    markPrivate() {
      ran = true;
    },
    get privateInView() {
      return ran;
    },
  };
}

/**
 * Case-sensitive POSIX fnmatch (`*`, `?`, `[abc]`, `[!abc]`, `[^abc]`, ranges like `[0-9a-f]`).
 * Matches the semantics used by Whombat's policy rules (including 8-hex patterns like `[0-9a-f]`).
 */
export function fnmatch(text: string, pattern: string): boolean {
  let regex = '^';
  let i = 0;
  const n = pattern.length;

  while (i < n) {
    const ch = pattern[i] as string;
    i += 1;
    if (ch === '*') {
      regex += '.*';
    } else if (ch === '?') {
      regex += '.';
    } else if (ch === '[') {
      let j = i;
      if (j < n && (pattern[j] === '!' || pattern[j] === '^')) j += 1;
      if (j < n && pattern[j] === ']') j += 1;
      while (j < n && pattern[j] !== ']') j += 1;
      if (j >= n) {
        regex += '\\[';
      } else {
        let stuff = pattern.slice(i, j).replace(/\\/g, '\\\\');
        if (stuff.startsWith('!')) stuff = `^${stuff.slice(1)}`;
        else if (stuff.startsWith('^')) stuff = `\\${stuff}`;
        regex += `[${stuff}]`;
        i = j + 1;
      }
    } else if (/[.+^${}()|\\]/.test(ch)) {
      regex += `\\${ch}`;
    } else {
      regex += ch;
    }
  }
  regex += '$';
  return new RegExp(regex, 's').test(text);
}

/** Extracts a short human-readable detail (URL, query, prompt) for keyed ask prompts, capped at 300 chars. */
export function extractCallDetail(input: unknown): string {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) return '';
  const args = input as Record<string, unknown>;
  for (const key of DETAIL_ARGS) {
    const raw = args[key];
    let text = '';
    if (Array.isArray(raw)) {
      text = raw
        .filter((v) => typeof v === 'string' || typeof v === 'number')
        .map(String)
        .join(' ');
    } else if (typeof raw === 'string' || typeof raw === 'number') {
      text = String(raw);
    }
    const compact = text.replace(/\s+/g, ' ').trim();
    if (compact) return compact.slice(0, DETAIL_MAX);
  }
  return '';
}

/** Extracts raw path strings referenced by a tool call's arguments. */
export function extractRawCallPaths(toolName: string, input: unknown): string[] {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return SEARCH_DEFAULT_CWD_TOOLS.has(toolName) ? ['.'] : [];
  }
  const args = input as Record<string, unknown>;
  const found: string[] = [];
  for (const key of PATH_ARGS) {
    const val = args[key];
    if (typeof val === 'string' && val.trim()) found.push(val.trim());
  }
  if (
    toolName === 'Glob' &&
    typeof args.pattern === 'string' &&
    (args.pattern.startsWith('/') || args.pattern.startsWith('~'))
  ) {
    const fixed = args.pattern.split(/[*?[{]/, 1)[0] ?? '';
    if (fixed) {
      if (fixed === '~' || fixed.endsWith('/')) found.push(fixed);
      else found.push(dirname(fixed) || '/');
    }
  }
  if (toolName === 'patch' && typeof args.patch === 'string') {
    for (const match of args.patch.matchAll(V4A_PATH_RE)) {
      const p = match[1]?.trim();
      if (p) found.push(p);
    }
  }
  if (SEARCH_DEFAULT_CWD_TOOLS.has(toolName) && found.length === 0) {
    found.push('.');
  }
  return found;
}

function expandPolicyPath(rawPath: string, env: Readonly<NodeJS.ProcessEnv>, hermesHome?: string): string {
  const expanded = rawPath.replace(ENV_VAR_RE, (_full, g1?: string, g2?: string) => {
    const name = g1 || g2 || '';
    const value = name === 'HERMES_HOME' ? (hermesHome ?? env.HERMES_HOME) : env[name];
    if (!value?.trim()) {
      throw new PolicyError(`$${name} is not set`);
    }
    return value.trim();
  });
  if (!isAbsolute(expanded)) {
    throw new PolicyError(`A policy path must be absolute: '${rawPath}'`);
  }
  return canonicalizeExistingPrefixSync(expanded);
}

/** The profile's skills folder; null when the profile isn't known (then every file write counts as one). */
function skillsRootOf(env: Readonly<NodeJS.ProcessEnv>, hermesHome?: string): string | null {
  try {
    return expandPolicyPath('$HERMES_HOME/skills', env, hermesHome);
  } catch {
    return null;
  }
}

interface CompiledRule {
  index: number;
  patterns: readonly string[];
  action: ToolPolicyAction;
  message: string;
  key: string;
  paths: readonly string[];
}

export interface CompilePolicyOptions {
  env?: Readonly<NodeJS.ProcessEnv>;
  hermesHome?: string;
}

/** A fail-closed policy that blocks every tool call (used when the raw policy is missing or invalid). */
export function failClosedPolicy(reason = POLICY_UNREADABLE): CompiledToolPolicy {
  return {
    valid: false,
    review: false,
    defaultAction: 'block',
    async evaluate() {
      return {
        action: 'block',
        reason,
        message: reason,
        rule: 'whombat:unusable',
      };
    },
    canAllowTool() {
      return false;
    },
  };
}

/**
 * Parses and compiles a raw policy object. Throws `PolicyError` if malformed, if any `$VAR` in a
 * rule's `paths` is unset, or if any rule path is relative.
 */
export function parseToolPolicy(raw: unknown, options: CompilePolicyOptions = {}): CompiledToolPolicy {
  const parsed = ToolPolicySchema.safeParse(raw);
  if (!parsed.success) {
    throw new PolicyError(`Invalid tool policy: ${parsed.error.issues[0]?.message ?? 'malformed'}`);
  }
  const env = options.env ?? process.env;
  const data = parsed.data;
  const rules: CompiledRule[] = data.rules.map((rule, index) => {
    const patterns = typeof rule.tools === 'string' ? [rule.tools] : [...rule.tools];
    const paths = (rule.paths ?? []).map((p) => expandPolicyPath(p, env, options.hermesHome));
    return {
      index,
      patterns,
      action: rule.action,
      message: rule.message ?? '',
      key: rule.key ?? '',
      paths,
    };
  });
  const defaultAction: ToolPolicyAction = data.default;
  const review = data.review ?? true;

  return withPrivateTools(data.privateTools, skillsRootOf(env, options.hermesHome), {
    valid: true,
    review,
    defaultAction,
    async evaluate(toolName: string, input: unknown, evalCtx: PolicyEvalContext): Promise<PolicyDecision> {
      try {
        if (typeof toolName !== 'string' || !toolName.trim()) {
          return {
            action: 'block',
            reason: 'missing tool name',
            message: POLICY_REFUSED,
            rule: 'whombat:invalid-tool',
          };
        }

        let resolvedPathsCache: { ok: true; paths: string[] } | { ok: false; error: string } | null = null;
        const getResolvedPaths = async () => {
          if (resolvedPathsCache !== null) return resolvedPathsCache;
          const rawPaths = extractRawCallPaths(toolName, input);
          const resolved: string[] = [];
          try {
            for (const p of rawPaths) {
              const r = await resolveWithSymlinks(p, evalCtx.cwd, evalCtx.commandsHome);
              resolved.push(r.resolved);
            }
            resolvedPathsCache = { ok: true, paths: resolved };
          } catch (err) {
            resolvedPathsCache = { ok: false, error: err instanceof Error ? err.message : String(err) };
          }
          return resolvedPathsCache;
        };

        for (const rule of rules) {
          if (!rule.patterns.some((p) => fnmatch(toolName, p))) continue;

          if (rule.paths.length > 0) {
            const pathOutcome = await getResolvedPaths();
            if (!pathOutcome.ok) {
              // Fail closed on unresolvable paths: never satisfy an allow rule, always satisfy block/approve.
              if (rule.action === 'allow') continue;
            } else {
              const insideFlags = pathOutcome.paths.map((candidate) =>
                rule.paths.some((root) => isInsideDir(candidate, root)),
              );
              const matched =
                rule.action === 'allow'
                  ? insideFlags.length > 0 && insideFlags.every(Boolean)
                  : insideFlags.some(Boolean);
              if (!matched) continue;
            }
          }

          const ruleId = `whombat:${rule.index}:${rule.patterns.join(',')}`;
          if (rule.action === 'allow') {
            return { action: 'allow', rule: ruleId };
          }
          if (rule.action === 'approve') {
            if (!isToolAskKeyId(rule.key)) {
              return {
                action: 'block',
                reason: 'only a key’s Ask goes to a person',
                message: rule.message || POLICY_REFUSED,
                rule: ruleId,
              };
            }
            return {
              action: 'approve',
              keyId: rule.key,
              detail: extractCallDetail(input),
              rule: ruleId,
              message: rule.message || POLICY_ASK,
            };
          }
          const detail = extractCallDetail(input);
          const msg = rule.message || POLICY_REFUSED;
          return {
            action: 'block',
            reason: msg,
            message: msg,
            rule: ruleId,
            ...(detail ? { target: detail } : {}),
          };
        }

        // No rule matched: always fail closed (anything unnamed is refused).
        return {
          action: 'block',
          reason: POLICY_REFUSED,
          message: POLICY_REFUSED,
          rule: 'whombat:default',
        };
      } catch {
        return {
          action: 'block',
          reason: POLICY_UNREADABLE,
          message: POLICY_UNREADABLE,
          rule: 'whombat:error',
        };
      }
    },

    canAllowTool(toolName: string): boolean {
      if (typeof toolName !== 'string' || !toolName.trim()) return false;
      for (const rule of rules) {
        if (!rule.patterns.some((p) => fnmatch(toolName, p))) continue;
        if (rule.paths.length > 0) {
          // A path-scoped rule only applies to calls touching those paths.
          if (rule.action === 'allow') return true;
          if (rule.action === 'approve' && isToolAskKeyId(rule.key)) return true;
          continue;
        }
        if (rule.action === 'allow') return true;
        if (rule.action === 'approve') return isToolAskKeyId(rule.key);
        return false;
      }
      return false;
    },

    canAskTool(toolName: string): boolean {
      if (typeof toolName !== 'string' || !toolName.trim()) return false;
      for (const rule of rules) {
        if (!rule.patterns.some((p) => fnmatch(toolName, p))) continue;
        if (rule.paths.length > 0) {
          if (rule.action === 'approve' && isToolAskKeyId(rule.key)) return true;
          continue;
        }
        return rule.action === 'approve' && isToolAskKeyId(rule.key);
      }
      return false;
    },
  });
}

/**
 * Compiles a raw policy or passes through an already-compiled one, failing closed on missing or invalid input.
 */
export function compileToolPolicy(
  policy: CompiledToolPolicy | ToolPolicyInput | null | undefined,
  options: CompilePolicyOptions = {},
): CompiledToolPolicy {
  if (!policy) return failClosedPolicy();
  if (typeof (policy as CompiledToolPolicy).evaluate === 'function') {
    return policy as CompiledToolPolicy;
  }
  try {
    return parseToolPolicy(policy, options);
  } catch {
    return failClosedPolicy();
  }
}
