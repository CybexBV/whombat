/**
 * Checks on what the model offers as its answer, ported from Hermes, so the job the person asked for gets done: a
 * reply that only announces what it will do, an empty reply and a reply cut off at the output limit each get the
 * model going again with a runtime note. The notes go to the model only, never into the posted reply.
 */
import { splitEndLines } from '@whombat/core';
import { createTranslator, type LocaleCatalogs } from '@whombat/core/i18n/engine';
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
/**
 * Replies in a row whose tool calls were cut off at the output limit and refused, after which the turn wraps up: a model
 * that keeps resending one huge call would otherwise spend the whole step limit on it.
 */
export const MAX_CUT_OFF_TOOL_REPLIES = 3;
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

/**
 * Asks for an answer at once to messages the person added while the turn works (steering.md SX-19). The model may not
 * use tools in that reply, and says nothing when the message needs the work first or the work is nearly done anyway.
 */
export const ANSWER_NOW_NOTE = runtimeNote(
  'The person added the message above while you are still working. If it asks something you can answer now (where things stand, a yes or no, a short fact or choice), answer just that now, in a sentence or two in their language: it is posted to them at once and your work goes on after. Don’t use tools in this reply and don’t give the rest of the work’s result. If it needs the work done first, changes what you are doing, isn’t meant for you, or your next message answers it anyway, reply with only NO_REPLY.',
);
/** After an answer given at once: back to the work, without saying that answer again. */
export const AFTER_ANSWER_NOW_NOTE = runtimeNote(
  'That answer has been posted to the person. Carry on with the work, taking their message into account; don’t repeat that answer in your final message.',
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

/** Local subset of turn-end strings so the standalone Digger bundle does not pull the full core i18n catalog. */
const LOOP_TEXTS: LocaleCatalogs<Record<LoopTextKey, string>> = {
  en: {
    'turn.tooLong':
      'This conversation has grown too long for me to take in, even after I shortened it. Start a fresh chat and I can carry on from there.',
    'turn.stepLimit':
      'I reached the limit of steps for one turn before finishing. Ask me to carry on and I’ll pick up where I left off.',
    'turn.stuckRepeating':
      'I got stuck repeating the same step, so I stopped. Tell me how you’d like me to go on, or ask me to try another way.',
  },
  nl: {
    'turn.tooLong':
      'Dit gesprek is te lang geworden om nog te overzien, ook nadat ik het heb ingekort. Begin een nieuwe chat, dan ga ik daar verder.',
    'turn.stepLimit':
      'Ik zat aan het maximum aantal stappen voor één beurt voordat ik klaar was. Vraag me om door te gaan, dan pak ik het op waar ik was.',
    'turn.stuckRepeating':
      'Ik bleef dezelfde stap herhalen, dus ben ik gestopt. Zeg hoe je wilt dat ik verder ga, of vraag me het anders te proberen.',
  },
};

/**
 * Words the loop itself shows the person, in the turn's reply language. The notes above go to the model, which
 * answers in the person's language by itself; these reach the person as they are (English when the language is missing
 * or not one Whombat speaks).
 */
export function loopText(key: LoopTextKey, language?: string | null): string {
  return createTranslator(LOOP_TEXTS, language ?? null).t(key);
}

/** What the person reads when even the summary call gave nothing. */
export function wrapUpFallbackText(reason: WrapUpReason, language?: string | null): string {
  return loopText(reason === 'step_limit' ? 'turn.stepLimit' : 'turn.stuckRepeating', language);
}

/** Short replies only: a long answer that mentions a next step is still an answer. */
const ANNOUNCE_MAX_CHARS = 400;
/** Only the end of a reply can leave an action hanging. */
const ANNOUNCE_TAIL_CHARS = 160;

/**
 * The reply ends on an action it says it takes right now ("Let me now check…", "I'll now run…", "Now I'll…", "Next, I…"),
 * with only a short clause after it. A plain "I'll check again tomorrow" is a fair answer, so only these immediate forms
 * count, as in Hermes's check on visible replies.
 */
const ANNOUNCED_NOW_RE =
  /(?:\blet me now\b|\bi['’]ll now\b|\bi will now\b|\bnow i(?:['’]ll| will)\b|\bnext[,:] i\b)[^.!?\n]{0,100}[.:…]?\s*$/i;

/** The same in Dutch, where "nu" says it happens now: "Ik ga nu de logs bekijken.", "Nu ga ik…", "Laat me nu…". */
const ANNOUNCED_NOW_NL_RE =
  /(?:\bik ga nu\b|\bnu ga ik\b|\blaat me nu\b|\bik zal nu\b|\bnu zal ik\b|\bvervolgens (?:ga|zal) ik\b)[^.!?\n]{0,100}[.:…]?\s*$/i;

/**
 * A plan that waits on the person ("I'll now update it if you want") is a fair answer, not a stall. Dutch "als" means
 * "if" only before whom or what it depends on ("als je wilt", "als dat lukt"); "net als gisteren" compares.
 */
const CONDITIONAL_RE =
  /\b(?:if|unless|once you|when you|als\s+(?:je|u|jij|jullie|het|dat|dit|er|ik|we|wij|ze)|tenzij|zodra je|wanneer je)\b/i;

/** True when a short reply ends by announcing an action it did not take (Hermes's stall guard). */
export function announcesActionWithoutDoingIt(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > ANNOUNCE_MAX_CHARS) return false;
  const tail = trimmed.slice(-ANNOUNCE_TAIL_CHARS);
  const announced = ANNOUNCED_NOW_RE.exec(tail) ?? ANNOUNCED_NOW_NL_RE.exec(tail);
  return announced !== null && !CONDITIONAL_RE.test(announced[0]);
}

/** The answer that posts nothing: the runner reads a final text that is only this as "nothing to say". */
export const SILENT_REPLY = 'NO_REPLY';

/** True when an answer is only the silent marker, with or without end lines (`MORE:`, `REPLIES:`) after it. */
export function isSilentReply(text: string): boolean {
  return splitEndLines(text).text === SILENT_REPLY;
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
