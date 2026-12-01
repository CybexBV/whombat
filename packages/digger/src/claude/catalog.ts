/**
 * Pinned Claude Code model routes, context windows, and thinking capabilities.
 * Behind a local admission relay Claude Code needs explicit `[1m]` selection for 1M-window models.
 */

export const CONTEXT_WINDOWS: Readonly<Record<string, number>> = {
  'claude-sonnet-5-5': 1_000_000,
  'claude-sonnet-5': 1_000_000,
  'claude-haiku-5-5': 1_000_000,
  'claude-haiku-4-5-20251001': 200_000,
  'claude-opus-5-5': 1_000_000,
  'claude-opus-5': 1_000_000,
  'claude-opus-4-8': 1_000_000,
  'claude-fable-5-2': 1_000_000,
  'claude-fable-5-1': 1_000_000,
  'claude-mythos-5-2': 1_000_000,
  'claude-mythos-5-1': 1_000_000,
};

/** Organization-gated models kept out of static fallback pickers unless advertised by the account. */
export const ACCESS_GATED: ReadonlySet<string> = new Set(['claude-mythos-5-1', 'claude-mythos-5-2']);

/** Model families that return HTTP 400 on `thinking: { type: 'disabled' }`. */
export const MANDATORY_THINKING: readonly string[] = [
  'claude-fable',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-haiku-5-5',
  'claude-mythos',
];

/** Short aliases resolved to canonical Anthropic model IDs. */
export const ALIASES: Readonly<Record<string, string>> = {
  sonnet: 'claude-sonnet-5-5',
  haiku: 'claude-haiku-5-5',
  'claude-haiku-4-5': 'claude-haiku-4-5-20251001',
  opus: 'claude-opus-5-5',
  fable: 'claude-fable-5-2',
};

/** Routes that reject `thinking: { type: 'adaptive' }` with HTTP 400. */
export const NO_ADAPTIVE_THINKING: ReadonlySet<string> = new Set(['claude-haiku-4-5-20251001']);

/**
 * Claude Code's own name for the signed-in account's default model. A turn that names no model sends `--model default`,
 * as Hermes does, so the plan's own choice answers (Opus on a Max plan) instead of a model Digger picked for it.
 */
export const CLAUDE_DEFAULT_MODEL = 'default';

/** True for `default` (any case, with or without `[1m]`): the account picks the model, so Digger doesn't know it yet. */
export function isClaudeAccountDefault(model: string | null | undefined): boolean {
  if (typeof model !== 'string') return false;
  const stripped = model.trim().toLowerCase();
  return (stripped.endsWith('[1m]') ? stripped.slice(0, -4) : stripped) === CLAUDE_DEFAULT_MODEL;
}

/** Model names Claude Code reports back: ids like `claude-opus-5-5` or `claude-opus-5-5[1m]`, never `<synthetic>`. */
const ANSWERED_MODEL = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*(?:\[1m\])?$/;

/**
 * The model Claude Code says answered (`message.model` on an assistant message, `model` on its init line), cleaned for
 * reporting; null when it named none or named something that isn't a model id.
 */
export function answeredModelName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim();
  if (!name || name.length > 120 || !ANSWERED_MODEL.test(name)) return null;
  if (isClaudeAccountDefault(name)) return null;
  return name;
}

function routeBase(base: string): string {
  if (base in ALIASES || base in CONTEXT_WINDOWS) return base;
  const dotted = base.replace(/\./g, '-');
  if (dotted !== base) return routeBase(dotted);
  const slash = base.indexOf('/');
  if (slash !== -1) {
    const vendor = base.slice(0, slash);
    const short = base.slice(slash + 1);
    if ((vendor === 'anthropic' || vendor === 'openrouter') && short) return routeBase(short);
  }
  const withoutVendor = base.startsWith('claude-') ? base.slice('claude-'.length) : base;
  const prefixed = `claude-${withoutVendor}`;
  if (prefixed in CONTEXT_WINDOWS || prefixed in ALIASES) return prefixed;
  return base;
}

/**
 * Resolves a caller model string (alias, dotted form, vendor-prefixed form, or full ID)
 * to the exact `--model` argument Claude Code expects.
 */
export function nativeModel(model: string): string {
  const has1m = model.endsWith('[1m]');
  const stripped = has1m ? model.slice(0, -4) : model;
  const base = routeBase(stripped);
  const canonical = ALIASES[base] ?? base;
  const window = CONTEXT_WINDOWS[canonical];
  if (window === 1_000_000) return `${canonical}[1m]`;
  if (window === 200_000) {
    if (has1m) throw new Error('Haiku 4.5 does not support a 1M context window');
    return canonical;
  }
  return model;
}

/** Whether `model` accepts `thinking: { type: 'disabled' }`. */
export function acceptsThinkingDisable(model: string | undefined): boolean {
  if (typeof model !== 'string' || !model) return true;
  // The account's default is a current model, and every current family refuses the disable with a 400: asking for
  // the lowest effort instead is safe on all of them.
  if (isClaudeAccountDefault(model)) return false;
  const stripped = model.endsWith('[1m]') ? model.slice(0, -4) : model;
  const base = routeBase(stripped);
  const canonical = ALIASES[base] ?? base;
  return !MANDATORY_THINKING.some((prefix) => canonical.startsWith(prefix));
}

/** Whether `model` accepts `thinking: { type: 'adaptive', display: 'summarized' }`. */
export function supportsAdaptiveThinking(model: string | undefined): boolean {
  if (typeof model !== 'string' || !model) return true;
  const stripped = model.endsWith('[1m]') ? model.slice(0, -4) : model;
  const base = routeBase(stripped);
  const canonical = ALIASES[base] ?? base;
  return !NO_ADAPTIVE_THINKING.has(canonical);
}

/**
 * Known context window for a model ID, or null for an unpinned `[1m]` model. The account's `default` counts as 200K:
 * behind the admission relay Claude Code opens the 1M window only when `[1m]` is named, and compacting early is safe.
 */
export function modelContextLength(model: string): number | null {
  const route = nativeModel(model);
  const canonical = route.endsWith('[1m]') ? route.slice(0, -4) : route;
  const pinned = CONTEXT_WINDOWS[canonical];
  if (pinned !== undefined) return pinned;
  return route.endsWith('[1m]') ? null : 200_000;
}

export const MODEL_METADATA: Readonly<Record<string, { canonicalModel: string; contextWindow: number }>> =
  Object.fromEntries(
    Object.entries(CONTEXT_WINDOWS).map(([model, contextWindow]) => [
      nativeModel(model),
      { canonicalModel: model, contextWindow },
    ]),
  );

export const PICKER_ROUTES: readonly string[] = Object.entries(MODEL_METADATA)
  .filter(([, meta]) => !ACCESS_GATED.has(meta.canonicalModel))
  .map(([route]) => route);
