/**
 * Checks on what the model offers as its answer, ported from Hermes, so the job the person asked for gets done: a
 * reply that only announces what it will do, an empty reply and a reply cut off at the output limit each get the
 * model going again with a runtime note. The notes go to the model only, never into the posted reply.
 */
import { coreTranslator } from '@whombat/core/i18n';
import type { LoopTextKey } from './types.js';

/** Wraps an instruction for the model so it reads as a note from the runtime, not as the person's words. */
export function runtimeNote(text: string): string {
  return `[System note: ${text}]`;
}

/** Nudges per turn for a reply that announced an action without taking it. */
export const MAX_ACT_NUDGES = 2;
/** Tries after an empty reply before the turn falls back to the text it already has. */
export const MAX_EMPTY_RETRIES = 3;
/** Requests to carry on after a reply was cut off at the output limit. */
export const MAX_CONTINUATIONS = 4;
/** Tries with a larger output limit after a tool call was cut off at it. */
export const MAX_CUT_OFF_TOOL_RETRIES = 4;
/** Recoveries per turn from a conversation that no longer fits the model's context window. */
export const MAX_OVERFLOW_RECOVERIES = 2;

export const ACT_NOW_NOTE = runtimeNote(
  'You said what you would do next but did not do it. Carry on now: make the tool calls the task needs, and only answer once it is done.',
);
export const EMPTY_REPLY_NOTE = runtimeNote(
  'Your last reply was empty. Answer the person now, or make the tool call you were planning.',
);
export const EMPTY_AFTER_TOOLS_NOTE = runtimeNote(
  'You ran tools but then sent an empty reply. Read the tool results above and carry on with the task.',
);
export const CONTINUE_NOTE = runtimeNote(
  'Your last reply was cut off at the output limit. Carry on exactly where it stopped, without repeating anything.',
);

export type WrapUpReason = 'step_limit' | 'stuck';

/** The note for the last call, without tools, that ends a turn which ran out of steps or kept repeating itself. */
export function wrapUpNote(reason: WrapUpReason): string {
  const why =
    reason === 'step_limit'
      ? 'This turn has reached its limit of steps.'
      : 'You kept repeating a step that was blocked, so this turn stops here.';
  return runtimeNote(
    `${why} Do not call any tools. Tell the person, in a few sentences, what you did, what you found, and what is left to do, so they can ask you to carry on.`,
  );
}

/**
 * Words the loop itself shows the person, in the turn's reply language. The notes above go to the model, which
 * answers in the person's language by itself; these reach the person as they are, so they come from the shared
 * catalog (English when the language is missing or not one Whombat speaks).
 */
export function loopText(key: LoopTextKey, language?: string | null): string {
  return coreTranslator(language ?? null).t(key);
}

/** What the person reads when even the summary call gave nothing. */
export function wrapUpFallbackText(reason: WrapUpReason, language?: string | null): string {
  return loopText(reason === 'step_limit' ? 'turn.stepLimit' : 'turn.stuckRepeating', language);
}

/** Short replies only: a long answer that mentions a next step is still an answer. */
const ANNOUNCE_MAX_CHARS = 400;

/**
 * The last sentence starts with a first-person plan to act now ("Let me check…", "I'll update…", "Now I'll run…") and
 * names an action. "Let me know…" and "I'll be here…" are not actions, and a question is never a stall.
 */
const ANNOUNCED_ACTION_RE =
  /(?:^|[.!:\n…—–]\s*)(?:(?:ok(?:ay)?|alright|sure|great|got it|right)[,!.]?\s+)?(?:let me|let['’]s|i['’]ll|i will|i['’]m going to|i am going to|(?:now|next|first|then)[,:]?\s+i['’]ll|(?:now|next|first|then)[,:]?\s+i will|(?:now|next|first|then)[,:]?\s+let me)\s+(?:now\s+|first\s+|quickly\s+|also\s+|then\s+|go\s+(?:and\s+)?|start\s+(?:by\s+)?)?(?:check|look|take a look|search|find|read|open|run|re-?run|try|retry|fix|update|edit|change|write|create|add|remove|delete|install|start|restart|stop|test|verify|inspect|investigate|dig|fetch|pull|grab|review|examine|explore|set up|configure|build|deploy|draft|compile|figure|see|do|make|implement|apply|patch|rewrite|move|rename|send|post|call|query|list|scan|debug|trace|compare|confirm|clone|commit|push|merge|go through|work on)\b[^.!?\n]{0,160}[.:…]*\s*$/i;

/** The same in Dutch, where the action comes last: "Ik ga nu de logs bekijken.", "Laat me dat even controleren." */
const ANNOUNCED_ACTION_NL_RE =
  /(?:^|[.!:\n…—–]\s*)(?:(?:oké|ok|goed|prima|top)[,!.]?\s+)?(?:laat me|ik ga|ik zal|(?:nu|eerst|dan)\s+(?:ga|zal)\s+ik)\s+[^.!?\n]{0,160}\b(?:bekijken|controleren|checken|zoeken|opzoeken|nakijken|aanpassen|bijwerken|fixen|oplossen|draaien|uitvoeren|proberen|testen|lezen|openen|toevoegen|verwijderen|installeren|herstarten|starten|schrijven|uitzoeken|nagaan|ophalen|maken|regelen)\b[^.!?\n]{0,40}[.:…]*\s*$/i;

/** A plan that waits on the person ("I'll update it if you want") is a fair answer, not a stall. */
const CONDITIONAL_RE = /\b(?:if|once|when|after|unless|whenever|als|zodra|wanneer|nadat|tenzij)\b/i;

/** True when a short reply ends by announcing an action it did not take (Hermes's stall guard). */
export function announcesActionWithoutDoingIt(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > ANNOUNCE_MAX_CHARS || trimmed.includes('?')) return false;
  const tail = trimmed.slice(-240);
  const lastSentence =
    tail
      .split(/[.!:\n…—–]\s+/)
      .filter((part) => part.trim())
      .at(-1) ?? tail;
  if (CONDITIONAL_RE.test(lastSentence)) return false;
  return ANNOUNCED_ACTION_RE.test(tail) || ANNOUNCED_ACTION_NL_RE.test(tail);
}

/** All of an answer's texts, as Whombat shows Hermes's reply when its last message is empty. */
export function joinAnswerTexts(texts: readonly string[]): string {
  return texts
    .map((text) => text.trim())
    .filter(Boolean)
    .join('\n\n');
}

/**
 * A larger output limit for retry `n` (1-based) of a tool call cut off at `cap`: doubling, at most
 * `max(32768, 2 × cap)`. Returns the cap unchanged when doubling can't grow it any further.
 */
export function boostedOutputLimit(cap: number, n: number): number {
  return Math.min(cap * 2 ** n, Math.max(32_768, cap * 2));
}
