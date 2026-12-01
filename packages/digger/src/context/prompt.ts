/**
 * Pure system-prompt assembly for Digger, in the order Hermes builds it for Whombat's chats (`agent/system_prompt.py`):
 * - `stablePrefix`: SOUL.md (or default identity) and Hermes's operational guidance — byte-stable across turns,
 *   sessions and calls within a turn.
 * - `sessionSuffix`: session-frozen context (caller systemMessage, project/workspace context, skills index, frozen
 *   memory snapshot, then Whombat's persona text `whombat.md` and the person's notes, session start date, runtime
 *   hints).
 * - `lateBlock`: changing per-turn context (`<turn-context>` carrying reply language, clock/tz, cwd, turn budget,
 *   and Whombat's per-turn preface) so moving details never churn the cached prefix.
 */
import {
  buildCodingGuidance,
  buildMemoryGuidance,
  buildReplyLanguageLines,
  DEFAULT_AGENT_IDENTITY,
  EXECUTION_GUIDANCE_MODELS,
  executionGuidanceText,
  GOOGLE_MODEL_OPERATIONAL_GUIDANCE,
  PARALLEL_TOOL_CALL_GUIDANCE,
  SESSION_SEARCH_GUIDANCE,
  SKILLS_GUIDANCE,
  STEER_CHANNEL_NOTE,
  TASK_COMPLETION_GUIDANCE,
  TOOL_USE_ENFORCEMENT_GUIDANCE,
  TOOL_USE_ENFORCEMENT_MODELS,
  TURN_CONTEXT_SYSTEM_NOTE,
} from './guidance.ts';

export type ModelGuidanceGate = 'auto' | boolean | readonly string[];

export interface MemorySnapshotInput {
  /** Pre-formatted MEMORY.md block from `MemoryStore.formatForSystemPrompt('memory')`. */
  memory?: string | null;
  /** Pre-formatted USER.md block from `MemoryStore.formatForSystemPrompt('user')`. */
  user?: string | null;
}

export interface TurnContextInput {
  /** Current clock string for this turn (e.g. `2026-11-30 18:25 UTC`). */
  now?: string | null;
  /** Current IANA timezone label (e.g. `Europe/Amsterdam`). */
  timeZone?: string | null;
  /** Current working directory for this turn. */
  cwd?: string | null;
  /** Autonomous model calls already spent in this turn (used with `maxTurns`). */
  turnsTaken?: number;
  /** Max autonomous model calls allowed in this turn. */
  maxTurns?: number;
  /** Whombat's per-turn preface (who asks, where, what is connected, quiet hours, trigger). */
  preface?: string | null;
  /** Extra turn-scoped notes appended inside `<turn-context>`. */
  extra?: readonly string[];
}

export interface SystemPromptInput {
  /** Contents of `<profile>/SOUL.md` (replaces default identity when non-empty). */
  soul?: string | null;
  /** Whombat's stable persona text (`whombat.md`, sent in `turn.start`). */
  persona?: string | null;
  /** Person-written notes for the assistant (`whombat-notes.md`). */
  notes?: string | null;
  /** Language to reply in for this turn (`en`, `nl`, etc.). Placed in the late block so switching never busts cache. */
  replyLanguage?: string | null;
  /** The person's configured locale (used to explain when they wrote in a different language). */
  userLocale?: string | null;
  /** Tool names exposed on this request. Omit when calling without tool gating; pass `[]` for tool-less turns. */
  tools?: readonly string[] | ReadonlySet<string>;
  /** Whether the `MEMORY.md` store is enabled (default true when `memory` tool or memory snapshot is present). */
  memoryEnabled?: boolean;
  /** Whether the `USER.md` profile store is enabled (default true when `memory` tool or user snapshot is present). */
  userProfileEnabled?: boolean;
  /** Whether mid-turn user steering is active (default true when tools are present). */
  steeringEnabled?: boolean;
  /** Active model id for model-gated guidance (tool-use enforcement, execution discipline, coding edit format). */
  model?: string | null;
  /** Gate for `TOOL_USE_ENFORCEMENT_GUIDANCE` (default `'auto'`). */
  toolUseEnforcement?: ModelGuidanceGate;
  /** Gate for `OPENAI_MODEL_EXECUTION_GUIDANCE` (default `'auto'`). */
  executionGuidance?: ModelGuidanceGate;
  /** Include universal task-completion guidance when tools exist (default true). */
  taskCompletionGuidance?: boolean;
  /** Include universal parallel-tool-call guidance when tools exist (default true). */
  parallelToolCallGuidance?: boolean;
  /** Include Hermes's coding-agent brief in the stable prefix (default false). */
  codingContext?: boolean;
  /** Include `# Turn Context` note explaining `<turn-context>` (default true when `lateBlock` is non-empty). */
  turnContextNote?: boolean;
  /** Extra caller-provided system instructions (placed at the start of `sessionSuffix`). */
  systemMessage?: string | null;
  /** Project context files (e.g. `AGENTS.md`) frozen for the session. */
  projectContext?: string | null;
  /** Frozen git/workspace snapshot for the session. */
  workspaceSnapshot?: string | null;
  /** Pre-rendered `## Skills` index block from `renderSkillsIndex(...)`. */
  skillsIndex?: string | null;
  /** Frozen memory snapshot from session start (`{ memory, user }` or pre-formatted string). */
  memorySnapshot?: MemorySnapshotInput | string | null;
  /** Date-only session start line (e.g. `Monday, November 30, 2026 (Europe/Amsterdam, CET, UTC+01:00)`). */
  sessionStartedDate?: string | null;
  /** Optional runtime environment hints block. */
  environmentHints?: string | null;
  /** Changing per-turn operational context rendered into `lateBlock`. */
  turnContext?: TurnContextInput | null;
}

export interface BuiltSystemPrompt {
  /** Byte-stable prefix shared across turns (identity/SOUL, operational guidance). */
  stablePrefix: string;
  /** Session-frozen tail (caller systemMessage, project context, skills index, memory snapshot, persona, notes, date). */
  sessionSuffix: string;
  /** Combined cached system prompt (`stablePrefix` + `\n\n` + `sessionSuffix`, omitting empty parts). */
  sessionPrompt: string;
  /** Changing per-turn `<turn-context>` block (reply language, clock, cwd, turn budget, preface). Empty when unused. */
  lateBlock: string;
  /** Convenience concatenation of `sessionPrompt` and `lateBlock` for single-string callers. */
  fullPrompt: string;
}

function joinBlocks(blocks: readonly (string | null | undefined)[]): string {
  const cleaned: string[] = [];
  for (const block of blocks) {
    const trimmed = block?.trim();
    if (trimmed) cleaned.push(trimmed);
  }
  return cleaned.join('\n\n');
}

function resolveModelGate(
  gate: ModelGuidanceGate | undefined,
  model: string | null | undefined,
  defaultModels: readonly string[],
): boolean {
  if (typeof gate === 'boolean') return gate;
  const lowered = (model ?? '').toLowerCase();
  if (!lowered) return false;
  if (Array.isArray(gate)) {
    return gate.some((needle) => needle && lowered.includes(needle.toLowerCase()));
  }
  return defaultModels.some((needle) => lowered.includes(needle));
}

function toToolSet(tools: SystemPromptInput['tools']): ReadonlySet<string> | null {
  if (!tools) return null;
  return tools instanceof Set ? tools : new Set(tools);
}

/**
 * Pure renderer for the late `<turn-context>` block carrying changing per-turn state
 * (reply language, current time, working directory, turn budget, and Whombat's per-turn preface).
 * Returns `""` when no per-turn context was supplied.
 */
export function buildTurnContextBlock(input: {
  replyLanguage?: string | null;
  userLocale?: string | null;
  turnContext?: TurnContextInput | null;
}): string {
  const tc = input.turnContext ?? null;
  const lines: string[] = [];

  if (tc?.now?.trim()) {
    const nowText = tc.now.trim();
    const tz = tc.timeZone?.trim();
    const withTz = tz && !nowText.includes(tz) ? `${nowText} (${tz})` : nowText;
    lines.push(`<current-time>${withTz}</current-time>`);
  } else if (tc?.timeZone?.trim()) {
    lines.push(`<timezone>${tc.timeZone.trim()}</timezone>`);
  }

  if (tc?.cwd?.trim()) {
    lines.push(`<working-directory>${tc.cwd.trim()}</working-directory>`);
  }

  if (
    typeof tc?.turnsTaken === 'number' &&
    typeof tc?.maxTurns === 'number' &&
    Number.isFinite(tc.turnsTaken) &&
    Number.isFinite(tc.maxTurns) &&
    tc.maxTurns > 0
  ) {
    const remaining = Math.max(0, tc.maxTurns - tc.turnsTaken);
    lines.push(
      `<turn-budget>Turns taken: ${tc.turnsTaken} / ${tc.maxTurns} (${remaining} remaining)</turn-budget>`,
    );
  }

  const languageLines = buildReplyLanguageLines({
    replyLanguage: input.replyLanguage,
    userLocale: input.userLocale,
  });
  if (languageLines.length > 0) {
    lines.push(`<reply-language>\n${languageLines.join('\n')}\n</reply-language>`);
  }

  if (tc?.preface?.trim()) {
    lines.push(`<turn-preface>\n${tc.preface.trim()}\n</turn-preface>`);
  }

  if (tc?.extra) {
    for (const item of tc.extra) {
      const trimmed = item.trim();
      if (trimmed) lines.push(trimmed);
    }
  }

  if (lines.length === 0) return '';
  return `<turn-context>\n${lines.join('\n')}\n</turn-context>`;
}

/**
 * Pure builder assembling Digger's system prompt into cache-friendly tiers (`stablePrefix`, `sessionSuffix`,
 * `lateBlock`) so changing per-turn facts never invalidate the prompt cache.
 */
export function buildSystemPrompt(input: SystemPromptInput): BuiltSystemPrompt {
  const toolSet = toToolSet(input.tools);
  const hasTools = toolSet !== null && toolSet.size > 0;
  const hasTool = (name: string): boolean => (toolSet ? toolSet.has(name) : false);

  const lateBlock = buildTurnContextBlock({
    replyLanguage: input.replyLanguage,
    userLocale: input.userLocale,
    turnContext: input.turnContext,
  });

  // ── 1. Stable prefix (shared across turns and calls) ─────────────────────
  const stableParts: Array<string | null | undefined> = [];

  const soul = input.soul?.trim();
  stableParts.push(soul || DEFAULT_AGENT_IDENTITY);

  if (hasTools) {
    if (input.taskCompletionGuidance !== false) {
      stableParts.push(TASK_COMPLETION_GUIDANCE);
    }
    if (input.parallelToolCallGuidance !== false) {
      stableParts.push(PARALLEL_TOOL_CALL_GUIDANCE);
    }
  }

  const memorySnapshotBlocks: string[] = [];
  if (typeof input.memorySnapshot === 'string') {
    if (input.memorySnapshot.trim()) memorySnapshotBlocks.push(input.memorySnapshot.trim());
  } else if (input.memorySnapshot) {
    if (input.memorySnapshot.memory?.trim()) memorySnapshotBlocks.push(input.memorySnapshot.memory.trim());
    if (input.memorySnapshot.user?.trim()) memorySnapshotBlocks.push(input.memorySnapshot.user.trim());
  }

  const memoryToolActive = hasTool('memory');
  const memoryEnabled = input.memoryEnabled ?? memoryToolActive;
  const userProfileEnabled = input.userProfileEnabled ?? memoryToolActive;
  if (memoryToolActive && (memoryEnabled || userProfileEnabled)) {
    stableParts.push(
      buildMemoryGuidance({
        memoryEnabled,
        userProfileEnabled,
        skillManageAvailable: hasTool('skill_manage'),
      }),
    );
  }

  if (hasTool('session_search')) {
    stableParts.push(SESSION_SEARCH_GUIDANCE);
  }

  if (hasTool('skill_manage')) {
    stableParts.push(SKILLS_GUIDANCE);
  }

  if (hasTools && input.steeringEnabled !== false) {
    stableParts.push(STEER_CHANNEL_NOTE);
  }

  if (hasTools) {
    if (resolveModelGate(input.toolUseEnforcement ?? 'auto', input.model, TOOL_USE_ENFORCEMENT_MODELS)) {
      stableParts.push(TOOL_USE_ENFORCEMENT_GUIDANCE);
      const lowered = (input.model ?? '').toLowerCase();
      if (lowered.includes('gemini') || lowered.includes('gemma')) {
        stableParts.push(GOOGLE_MODEL_OPERATIONAL_GUIDANCE);
      }
    }
    if (resolveModelGate(input.executionGuidance ?? 'auto', input.model, EXECUTION_GUIDANCE_MODELS)) {
      stableParts.push(executionGuidanceText(toolSet));
    }
  }

  if (input.codingContext) {
    stableParts.push(buildCodingGuidance({ model: input.model, validToolNames: toolSet }));
  }

  const includeTurnContextNote = input.turnContextNote ?? lateBlock.length > 0;
  if (includeTurnContextNote) {
    stableParts.push(TURN_CONTEXT_SYSTEM_NOTE);
  }

  // ── 2. Session suffix (frozen for the session; separate cache tier) ──────
  // Whombat's persona and the person's notes come after the skills index and memory, where Hermes's plugin places them
  // (its sections after memory): they are the last word on how to talk, read after the general guidance, and a change
  // to them re-sends only this session part, never the stable prefix every session shares.
  const sessionParts: Array<string | null | undefined> = [
    input.systemMessage,
    input.projectContext,
    input.workspaceSnapshot,
    input.skillsIndex,
    ...memorySnapshotBlocks,
    input.persona,
    input.notes,
  ];

  if (input.sessionStartedDate?.trim()) {
    const rawDate = input.sessionStartedDate.trim();
    sessionParts.push(
      rawDate.startsWith('Conversation started:') ? rawDate : `Conversation started: ${rawDate}`,
    );
  }

  if (input.environmentHints?.trim()) {
    sessionParts.push(input.environmentHints);
  }

  const stablePrefix = joinBlocks(stableParts);
  const sessionSuffix = joinBlocks(sessionParts);
  const sessionPrompt = joinBlocks([stablePrefix, sessionSuffix]);
  const fullPrompt = joinBlocks([sessionPrompt, lateBlock]);

  return {
    stablePrefix,
    sessionSuffix,
    sessionPrompt,
    lateBlock,
    fullPrompt,
  };
}
