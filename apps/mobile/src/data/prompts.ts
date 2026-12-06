/**
 * The person's prompts on the phone (Whombat docs/decisions/prompts.md; app prompts-phone.md): which prompts `/` offers
 * for what is typed, what a row says in Chat and in Settings, the repository picker's state, the editor's draft (what
 * Save sends and what keeps it from being saved), the AI line, and when “Bring back Whombat’s prompts” shows. The words
 * are the shared ones (`@whombat/client`'s `PROMPT_WORDS`), so the web says the same. Pure.
 */
import {
  type DelegationAiDraft,
  delegationAiChoice,
  delegationAiLine,
  type PromptSection,
  promptPreview,
  promptProjectRows,
  promptRanWord,
  promptSections,
  promptSummary,
  promptsFor,
  promptWords,
  type SlashCommand,
  slashCommandsFor,
} from '@whombat/client';
import {
  type CouncilProviderOption,
  type DelegationAi,
  PROMPT_ASK_MAX,
  PROMPT_DESCRIPTION_MAX,
  PROMPT_TEXT_MAX,
  PROMPT_TITLE_MAX,
  type Prompt,
  type PromptAi,
  type PromptBadge,
  type PromptProjectsResponse,
  promptBadgesShown,
  promptTitleFrom,
  type SavePromptBody,
  STARTER_PROMPTS,
  starterPromptId,
} from '@whombat/core';

/* `/` in the composer ------------------------------------------------------------------------------------------------ */

/**
 * What was typed after `/` while the draft is a `/` and one word (`/te`), else null: then the composer shows no prompts.
 * A space or a new line ends it, so `/skill do this` goes as typed.
 */
export function slashQuery(draft: string): string | null {
  const m = /^\/(\S*)$/.exec(draft);
  return m ? (m[1] ?? '') : null;
}

/**
 * A prompt as a row of the `/` list and the Prompts sheet: its title, the line under it (its description, else its
 * words' first line), and what a screen reader says.
 */
export interface PromptRow {
  id: string;
  title: string;
  preview: string;
  label: string;
}

export function promptRow(
  p: Pick<Prompt, 'id' | 'title' | 'text'> & Partial<Pick<Prompt, 'description'>>,
): PromptRow {
  const preview = promptSummary(p);
  return { id: p.id, title: p.title, preview, label: `${p.title}. ${preview}` };
}

/** The rows `/` offers for the draft; null while the draft isn't a `/` word or nothing matches it. */
export function slashRows(prompts: readonly Prompt[] | null | undefined, draft: string): PromptRow[] | null {
  const q = slashQuery(draft);
  if (q === null || !prompts?.length) return null;
  const rows = promptsFor(prompts, q).map(promptRow);
  return rows.length ? rows : null;
}

/** The default slash commands matching a `/` draft; null when the draft isn't a `/` word or nothing matches. */
export function slashCommandRows(commands: readonly SlashCommand[], draft: string): SlashCommand[] | null {
  const q = slashQuery(draft);
  if (q === null || !commands.length) return null;
  const rows = slashCommandsFor(commands, q);
  return rows.length ? rows : null;
}

/** What choosing a prompt does: its words into the draft, or (for a repository) the picker. */
export function promptChoice(p: Pick<Prompt, 'onRepository'>): 'draft' | 'repository' {
  return p.onRepository ? 'repository' : 'draft';
}

/* `/code`: the list and a prompt's own view ------------------------------------------------------------------------ */

/** What the group chips over `/code`'s list show: everything, or one section. */
export type CodePromptFilter = 'all' | PromptSection<Prompt>['id'];

export interface CodePromptLine {
  /** Unique in the list: a recently run prompt shows in its group too. */
  key: string;
  id: string;
  title: string;
  /** Its description, else its words' first line. */
  summary: string;
  /** The question it asks before it runs; null: none. */
  asks: string | null;
  /** A big swing: marked with a dot. */
  big: boolean;
  /** How it is built to work, each with its word. */
  badges: { id: PromptBadge; word: string }[];
  label: string;
}

export interface CodePromptGroup {
  id: PromptSection<Prompt>['id'];
  label: string;
  lines: CodePromptLine[];
}

export interface CodePromptChip {
  id: CodePromptFilter;
  label: string;
  on: boolean;
}

/**
 * `/code`'s list on the phone: the chips (All, then each section there is, the same while something is typed) and the
 * sections for what was typed and the chip that is on. A chip whose section is gone counts as All.
 */
export function codePromptList(
  prompts: readonly Prompt[],
  query: string,
  filter: CodePromptFilter,
  locale?: string,
): { chips: CodePromptChip[]; groups: CodePromptGroup[] } {
  const w = promptWords(locale).code;
  const ids = promptSections(prompts).map((s) => s.id);
  const on: CodePromptFilter = filter === 'all' || ids.includes(filter) ? filter : 'all';
  const chips: CodePromptChip[] = [
    { id: 'all', label: w.all, on: on === 'all' },
    ...ids.map((id) => ({ id, label: w.groups[id], on: on === id })),
  ];
  const groups = promptSections(prompts, query)
    .filter((s) => on === 'all' || s.id === on)
    .map((s) => ({
      id: s.id,
      label: w.groups[s.id],
      lines: s.prompts.map((p) => {
        const summary = promptSummary(p);
        const asks = p.ask?.question ?? null;
        const big = p.group === 'big';
        const badges = promptBadgesShown(p.badges).map((id) => ({ id, word: w.badges[id] }));
        return {
          key: `${s.id}-${p.id}`,
          id: p.id,
          title: p.title,
          summary,
          asks,
          big,
          badges,
          label: spokenParts([p.title, summary, asks, ...badges.map((b) => b.word), big ? w.bigTag : null]),
        };
      }),
    }));
  return { chips, groups };
}

/**
 * Parts read as one label, each its own sentence: a full stop between them, only where a part doesn't end in one
 * already (“…alternatives. Never merges by itself”, not “alternatives..”).
 */
export function spokenParts(parts: readonly (string | null | undefined)[]): string {
  return parts
    .map((part) => part?.trim())
    .filter((part): part is string => !!part)
    .map((part, i, all) => (i === all.length - 1 || /[.!?…:]$/.test(part) ? part : `${part}.`))
    .join(' ');
}

/** A prompt's own view in `/code`: its group, what it does, the skills its words name and where it ran. */
export interface CodePromptDetail {
  group: string;
  big: boolean;
  title: string;
  /** Null: it has none, and the view says so before its words' first line. */
  description: string | null;
  firstLine: string;
  /** How it is built to work: each badge's word and what it means. */
  badges: { id: PromptBadge; word: string; hint: string }[];
  skills: string[];
  /** “Fusebox · Ran 3 days ago”, the latest first. */
  ran: string[];
}

export function codePromptDetail(p: Prompt, now: Date, locale?: string): CodePromptDetail {
  return {
    group: promptWords(locale).code.groups[p.group],
    big: p.group === 'big',
    title: p.title,
    description: p.description?.trim() || null,
    firstLine: promptPreview(p.text),
    badges: promptBadgesShown(p.badges).map((id) => ({
      id,
      word: promptWords(locale).code.badges[id],
      hint: promptWords(locale).code.badgeHints[id],
    })),
    skills: p.skills,
    ran: p.runs.map((r) => [r.title.trim(), promptRanWord(r.at, now, locale)].filter(Boolean).join(' · ')),
  };
}

/* Which repository ------------------------------------------------------------------------------------------------- */

export interface PromptProjectLine {
  id: string;
  title: string;
  /** Its folder, when T3 Code says. */
  folder: string | null;
  /** “Ran 3 days ago” on the ones this prompt ran on. */
  ran: string | null;
  label: string;
}

/**
 * The picker after a repository prompt was chosen: asking T3 Code, its projects (those the prompt ran on first), none
 * yet, none by the search, or why there are none (T3 Code not connected or out of reach, with Put its words in the
 * message instead).
 */
export type PromptPickerView =
  | { kind: 'loading'; text: string }
  | { kind: 'rows'; rows: PromptProjectLine[] }
  | { kind: 'empty'; text: string }
  | { kind: 't3'; text: string };

export function promptPickerView(
  prompt: Pick<Prompt, 'runs'> | null,
  data: PromptProjectsResponse | undefined,
  failed: boolean,
  search: string,
  now: Date,
  locale?: string,
): PromptPickerView {
  const PROMPT_WORDS = promptWords(locale);
  if (!data) return failed ? { kind: 't3', text: PROMPT_WORDS.t3.unreachable } : loadingView(locale);
  if (data.t3 !== 'ready' || !data.projects)
    return { kind: 't3', text: PROMPT_WORDS.t3[data.t3 === 'ready' ? 'unreachable' : data.t3] };
  if (!data.projects.length) return { kind: 'empty', text: PROMPT_WORDS.pickEmpty };
  const rows = promptProjectRows(prompt, data.projects, search).map((p) => {
    const ran = p.ranAt ? promptRanWord(p.ranAt, now, locale) : null;
    return {
      id: p.id,
      title: p.title,
      folder: p.folder,
      ran,
      label: [p.title, ran].filter(Boolean).join('. '),
    };
  });
  return rows.length ? { kind: 'rows', rows } : { kind: 'empty', text: PROMPT_WORDS.pickNone };
}

const loadingView = (locale?: string): PromptPickerView => ({
  kind: 'loading',
  text: promptWords(locale).pickLoading,
});

/* Settings → You → Prompts ----------------------------------------------------------------------------------------- */

export interface PromptListLine {
  id: string;
  title: string;
  /** Its description, else its words' first line. */
  preview: string;
  /** “Ran 3 days ago · Fusebox”, when it ran. */
  ran: string | null;
  label: string;
}

export function promptListLine(p: Prompt, now: Date, locale?: string): PromptListLine {
  const latest = p.runs[0];
  const ran = latest
    ? [promptRanWord(latest.at, now, locale), latest.title.trim()].filter(Boolean).join(' · ')
    : null;
  const preview = promptSummary(p);
  return {
    id: p.id,
    title: p.title,
    preview,
    ran,
    label: [p.title, preview, ran].filter(Boolean).join('. '),
  };
}

/** “Bring back Whombat’s prompts” shows while T3 Code is connected and one Whombat shipped is gone or changed. */
export function canRestorePrompts(
  prompts: readonly Pick<Prompt, 'id' | 'starter' | 'edited'>[],
  t3Connected: boolean | null | undefined = true,
): boolean {
  if (t3Connected === false) return false;
  const ids = new Set(prompts.map((p) => p.id));
  return (
    STARTER_PROMPTS.some((s) => !ids.has(starterPromptId(s.key))) ||
    prompts.some((p) => p.starter && p.edited)
  );
}

/* The editor ------------------------------------------------------------------------------------------------------ */

export interface PromptDraft {
  title: string;
  /** One line on what it does; empty: none. */
  description: string;
  text: string;
  /** The question it asks before it runs (a prompt for a repository only); empty: none. */
  ask: string;
  onRepository: boolean;
  ownIt: boolean;
  merge: boolean;
  ai: PromptAi | null;
}

/** The draft the editor opens on: the prompt, words from a message (titled by their first line), or nothing yet. */
export function promptDraftFor(
  prompt: Prompt | null,
  fromText?: string | null,
  defaultOnRepository = true,
): PromptDraft {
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
  const text = (fromText ?? '').trim().slice(0, PROMPT_TEXT_MAX);
  // Without T3 Code or when saving from a message, a new prompt starts as an everyday prompt.
  return {
    title: text ? promptTitleFrom(text) : '',
    description: '',
    text,
    ask: '',
    onRepository: !text && defaultOnRepository,
    ownIt: false,
    merge: false,
    ai: null,
  };
}

export function samePromptDraft(a: PromptDraft, b: PromptDraft): boolean {
  return (
    a.title === b.title &&
    a.description === b.description &&
    a.text === b.text &&
    a.ask === b.ask &&
    a.onRepository === b.onRepository &&
    a.ownIt === b.ownIt &&
    a.merge === b.merge &&
    samePromptAi(a.ai, b.ai)
  );
}

export function samePromptAi(a: PromptAi | null, b: PromptAi | null): boolean {
  if (!a || !b) return !a && !b;
  return a.provider === b.provider && a.model === b.model && a.effort === b.effort && a.fast === b.fast;
}

/**
 * What Save sends: trimmed, and the question, “Let it improve nearby code”, the merge and the AI only on a prompt for a
 * repository. An empty description or question is left out unless the saved prompt (`saved`) had one (then it is sent
 * as none, which clears it): a Whombat from before descriptions refuses those fields, and left out they keep what the
 * prompt had.
 */
export function promptDraftBody(d: PromptDraft, saved: PromptDraft | null = null): SavePromptBody {
  const description = d.description.trim();
  const ask = (d.onRepository && d.ask.trim()) || '';
  return {
    title: d.title.trim(),
    ...(description || saved?.description.trim() ? { description: description || null } : {}),
    text: d.text.trim(),
    ...(ask || saved?.ask.trim() ? { ask: ask || null } : {}),
    onRepository: d.onRepository,
    ownIt: d.onRepository && d.ownIt,
    merge: d.onRepository && d.merge,
    ai: d.onRepository ? d.ai : null,
  };
}

/** Save is there to press: a title and words that fit, a description and a question that fit, and something changed (a new one: always). */
export function promptCanSave(draft: PromptDraft, original: PromptDraft | null): boolean {
  const title = draft.title.trim();
  const text = draft.text.trim();
  if (!title || !text || title.length > PROMPT_TITLE_MAX || text.length > PROMPT_TEXT_MAX) return false;
  if (draft.description.trim().length > PROMPT_DESCRIPTION_MAX || draft.ask.trim().length > PROMPT_ASK_MAX)
    return false;
  return !original || !samePromptDraft(draft, original);
}

/* The AI ---------------------------------------------------------------------------------------------------------- */

/** The prompt's AI as the delegation menu takes it, named as T3 Code names its model (else by its id). */
export function promptAiShown(
  ai: PromptAi | null,
  options: readonly CouncilProviderOption[] | null | undefined,
): DelegationAi | null {
  if (!ai) return null;
  const label =
    options?.find((p) => p.id === ai.provider)?.models.find((m) => m.id === ai.model)?.label ?? ai.model;
  return { provider: ai.provider, model: ai.model, label, effort: ai.effort, fast: ai.fast };
}

/** The AI row's value: “Claude Opus 5.5 · Extra high”, or “T3 Code’s default”. */
export function promptAiLine(
  ai: PromptAi | null,
  options: readonly CouncilProviderOption[] | null | undefined,
  locale?: string,
): string {
  return delegationAiLine(promptAiShown(ai, options), locale) ?? promptWords(locale).aiDefault;
}

/** The delegation menu's Done as the prompt keeps it (null: T3 Code's default). */
export function promptAiFromMenu(
  draft: DelegationAiDraft,
  options: readonly CouncilProviderOption[],
): PromptAi | null {
  return delegationAiChoice(draft, options);
}
