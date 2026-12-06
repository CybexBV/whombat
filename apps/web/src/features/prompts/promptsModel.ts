/**
 * The person's prompts on web (docs/app/decisions/prompts-web.md): which prompts and skills `/` lists for what was
 * typed, the line a prompt's latest run makes in Settings, whether “Bring back Whombat’s prompts” is offered, the
 * editor's draft and what it sends, and whether a box knows prompts at all. Pure, so it is unit-tested.
 */
import { delegationAiLine, promptRanWord, type SlashCommand, slashCommandsFor } from '@whombat/client';
import {
  type CouncilProviderOption,
  PROMPT_ASK_MAX,
  PROMPT_DESCRIPTION_MAX,
  PROMPT_TEXT_MAX,
  PROMPT_TITLE_MAX,
  type Prompt,
  type PromptAi,
  promptTitleFrom,
  STARTER_PROMPTS,
} from '@whombat/core';
import type { SavePromptBody } from '@whombat/core/contracts';
import { liveText } from '../../i18n/live';
import { type SkillCommand, skillCommandsFor } from '../messaging/model';

/** Words the shared `PROMPT_WORDS` doesn't have, for the web app only (named in prompts-web.md). */
export const PROMPT_WEB_WORDS = liveText({
  /** `/` matched neither a command nor a skill. */
  nothing: 'promptsWeb.nothing',
  /** The `/` list's name for screen readers when it holds both groups. */
  menuLabel: 'promptsWeb.menuLabel',
  /** The editor's line under its title when it keeps a message's words. */
  newTitle: 'promptsWeb.newTitle',
  /** The editor refuses an empty title or prompt. */
  titleNeeded: 'promptsWeb.titleNeeded',
  textNeeded: 'promptsWeb.textNeeded',
  /** The picker's way back to the list (also Escape). */
  back: 'common.back',
});

/** A box that doesn't have prompts (`unknown_op`, or the route isn't there): no prompts anywhere, and no error. */
export function promptsMissing(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const e = error as { code?: unknown; status?: unknown };
  if (e.code === 'unknown_op') return true;
  return e.status === 404 || e.status === 501;
}

/** One row of the `/` menu: a default slash command or an enabled skill. */
export type SlashOption = { kind: 'command'; command: SlashCommand } | { kind: 'skill'; skill: SkillCommand };

/** The `/` menu for what was typed after `/`: matching default commands first, then matching skills. */
export function slashOptions(
  commands: readonly SlashCommand[],
  skills: readonly SkillCommand[],
  query: string,
): SlashOption[] {
  return [
    ...slashCommandsFor(commands, query).map((command) => ({ kind: 'command' as const, command })),
    ...skillCommandsFor(skills, query).map((skill) => ({ kind: 'skill' as const, skill })),
  ];
}

/** “Ran 3 days ago · Fusebox”: the latest run, or null when it never ran. */
export function promptRunLine(prompt: Pick<Prompt, 'runs'>, now: Date = new Date()): string | null {
  const last = prompt.runs[0];
  if (!last) return null;
  return [promptRanWord(last.at, now), last.title.trim()].filter(Boolean).join(' · ');
}

/** Bringing back Whombat's prompts does something: T3 Code is connected and one starter is missing or changed. */
export function restoreOffered(
  prompts: readonly Pick<Prompt, 'starter' | 'edited'>[],
  t3Connected: boolean | null | undefined = true,
): boolean {
  if (t3Connected === false) return false;
  const starters = prompts.filter((p) => p.starter);
  return starters.length < STARTER_PROMPTS.length || starters.some((p) => p.edited);
}

/** The editor's draft. */
export interface PromptDraft {
  title: string;
  /** One line under the title; empty: none. */
  description: string;
  text: string;
  /** The question asked before it runs, for a repository; empty: none. */
  ask: string;
  onRepository: boolean;
  ownIt: boolean;
  merge: boolean;
  ai: PromptAi | null;
}

/** A prompt's draft, or a new one (from a message's words: its title from their first line). */
export function promptDraftOf(prompt: Prompt | null, text = '', defaultOnRepository = true): PromptDraft {
  if (prompt)
    return {
      title: prompt.title,
      description: prompt.description ?? '',
      text: prompt.text,
      ask: prompt.ask?.question ?? '',
      onRepository: prompt.onRepository,
      ownIt: prompt.ownIt,
      merge: prompt.merge,
      ai: prompt.ai,
    };
  const words = text.trim().slice(0, PROMPT_TEXT_MAX);
  return {
    title: words ? promptTitleFrom(words) : '',
    description: '',
    text: words,
    ask: '',
    // Without T3 Code or when saving from a message, a new prompt starts as an everyday prompt.
    onRepository: !words && defaultOnRepository,
    ownIt: false,
    merge: false,
    ai: null,
  };
}

/**
 * What Save sends, or which field is missing. `ownIt`, the merge, the AI and the question count only for a repository.
 * An empty description or question is left out unless the saved prompt had one (then it is sent as none, which clears
 * it): a Whombat from before descriptions refuses those fields, and left out they keep what the prompt had.
 */
export function promptSaveBody(
  draft: PromptDraft,
  saved: Pick<Prompt, 'description' | 'ask'> | null = null,
): { body: SavePromptBody } | { problem: 'title' | 'text' } {
  const title = draft.title.trim().slice(0, PROMPT_TITLE_MAX);
  const text = draft.text.trim().slice(0, PROMPT_TEXT_MAX);
  if (!title) return { problem: 'title' };
  if (!text) return { problem: 'text' };
  const description = draft.description.trim().slice(0, PROMPT_DESCRIPTION_MAX);
  const ask = draft.ask.trim().slice(0, PROMPT_ASK_MAX);
  return {
    body: {
      title,
      ...(description || saved?.description ? { description: description || null } : {}),
      text,
      ...((draft.onRepository && ask) || saved?.ask ? { ask: (draft.onRepository && ask) || null } : {}),
      onRepository: draft.onRepository,
      ownIt: draft.onRepository && draft.ownIt,
      merge: draft.onRepository && draft.merge,
      ai: draft.onRepository ? draft.ai : null,
    },
  };
}

/**
 * “Claude Opus 5.5 · High”: the chosen AI named as T3 Code names its model (its id while T3 Code's list isn't there),
 * or null for T3 Code's default.
 */
export function promptAiLine(
  ai: PromptAi | null,
  options: readonly CouncilProviderOption[] | null | undefined,
): string | null {
  if (!ai) return null;
  const label =
    options?.find((p) => p.id === ai.provider)?.models.find((m) => m.id === ai.model)?.label ?? ai.model;
  return delegationAiLine({ label, effort: ai.effort, fast: ai.fast });
}
