/**
 * The person's prompts on web and the phone (Whombat docs/decisions/prompts.md): the words both apps show, which
 * prompts `/` offers for what was typed, the projects a prompt can run on in the order the picker lists them, and how
 * long ago it ran there.
 */
import {
  type CouncilProviderOption,
  PROMPT_GROUPS,
  type Prompt,
  type PromptGroup,
  type PromptPart,
  type PromptProject,
} from '@whombat/core';
import type { PromptPartsResponse } from '@whombat/core/contracts';
import { interpolate } from '@whombat/core/i18n';
import { aiModelKey, type DelegationAiDraft, withAiModel } from './delegationAi';
import { clientTree } from './i18n/catalog';
import { ASKS_AREA_WORDS } from './i18n/messages/chatWork/asks';

/** The prompts' words, in a locale (English when none). */
export function promptWords(locale?: string | null) {
  const w = clientTree(locale, ASKS_AREA_WORDS).prompts;
  return {
    /** The group's label in the `/` menu, above the skills. */
    group: w.group,
    /** The default slash commands' group label in the `/` menu. */
    commandsGroup: w.commandsGroup,
    title: w.title,
    intro: w.intro,
    introWithCode: w.introWithCode,
    add: w.add,
    edit: w.edit,
    fieldTitle: w.fieldTitle,
    fieldDescription: w.fieldDescription,
    fieldDescriptionHint: w.fieldDescriptionHint,
    fieldText: w.fieldText,
    fieldAsk: w.fieldAsk,
    fieldAskHint: w.fieldAskHint,
    onRepository: w.onRepository,
    onRepositoryHint: w.onRepositoryHint,
    ownIt: w.ownIt,
    ownItHint: w.ownItHint,
    merge: w.merge,
    mergeHint: w.mergeHint,
    ai: w.ai,
    aiDefault: w.aiDefault,
    save: w.save,
    cancel: w.cancel,
    remove: w.remove,
    removeAsk: (title: string) => interpolate(w.removeAsk, { title }),
    restore: w.restore,
    restoreHint: w.restoreHint,
    empty: w.empty,
    saveFromMessage: w.saveFromMessage,
    saved: w.saved,
    failed: w.failed,
    /** The picker after a repository prompt was chosen. */
    pickTitle: w.pickTitle,
    pickSearch: w.pickSearch,
    pickEmpty: w.pickEmpty,
    pickNone: w.pickNone,
    pickLoading: w.pickLoading,
    /** When the projects can't be listed: the prompt's words go into the message instead. */
    pickInstead: w.pickInstead,
    t3: { not_connected: w.t3.not_connected, unreachable: w.t3.unreachable },
    useFailed: w.useFailed,
    slash: w.slash,
    savedPicker: w.savedPicker,
    code: w.code,
  };
}

/** A built-in `/` command in Chat. */
export type SlashCommandId = 'code' | 'council' | 'prompt' | 'automate' | 'remind' | 'remember';

export interface SlashCommand {
  id: SlashCommandId;
  /** The name typed after `/`, e.g. `code`, `prompt`. */
  name: SlashCommandId;
  description: string;
  /** `code`: open the T3 Code launcher modal; `prompt`: open saved prompts; `insert`: fill the draft. */
  kind: 'code' | 'prompt' | 'insert';
  /** Draft starter text for `kind === 'insert'`, in the viewer's language. */
  insert: string | null;
}

/**
 * The default `/` commands offered in the owner's Chat: `/code` and `/council` only when T3 Code is connected at Manage,
 * `/prompt` when the box keeps prompts, and `/automate`, `/remind` and `/remember` for everyone.
 */
export function defaultSlashCommands(options: {
  promptsAvailable: boolean;
  t3Connected: boolean;
  locale?: string | null;
}): SlashCommand[] {
  const s = promptWords(options.locale).slash;
  const out: SlashCommand[] = [];
  if (options.promptsAvailable && options.t3Connected) {
    out.push(
      { id: 'code', name: 'code', description: s.code.description, kind: 'code', insert: null },
      {
        id: 'council',
        name: 'council',
        description: s.council.description,
        kind: 'insert',
        insert: s.council.insert,
      },
    );
  }
  if (options.promptsAvailable) {
    out.push({
      id: 'prompt',
      name: 'prompt',
      description: s.prompt.description,
      kind: 'prompt',
      insert: null,
    });
  }
  out.push(
    {
      id: 'automate',
      name: 'automate',
      description: s.automate.description,
      kind: 'insert',
      insert: s.automate.insert,
    },
    {
      id: 'remind',
      name: 'remind',
      description: s.remind.description,
      kind: 'insert',
      insert: s.remind.insert,
    },
    {
      id: 'remember',
      name: 'remember',
      description: s.remember.description,
      kind: 'insert',
      insert: s.remember.insert,
    },
  );
  return out;
}

/** The default slash commands matching what was typed after `/`. */
export function slashCommandsFor(commands: readonly SlashCommand[], query = ''): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...commands];
  return commands.filter((c) => c.name.startsWith(q));
}

/** Prompts for a repository (launched in T3 Code through `/code`). */
export function codePrompts<P extends Pick<Prompt, 'onRepository'>>(prompts: readonly P[]): P[] {
  return prompts.filter((p) => p.onRepository);
}

/** Everyday prompts that aren't for a repository (used through `/prompt`). */
export function chatPrompts<P extends Pick<Prompt, 'onRepository'>>(prompts: readonly P[]): P[] {
  return prompts.filter((p) => !p.onRepository);
}

/** Prompts shown in Settings: repository prompts stay hidden while T3 Code isn't connected at Manage. */
export function settingsPrompts<P extends Pick<Prompt, 'onRepository'>>(
  prompts: readonly P[],
  t3Connected: boolean | null | undefined,
): P[] {
  return t3Connected === false ? chatPrompts(prompts) : [...prompts];
}

/** A title as `/` matches it: lower case, words joined by dashes (“Find what’s broken” → `find-whats-broken`). */
export function promptSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

type Searchable = Pick<Prompt, 'title'> & Partial<Pick<Prompt, 'description' | 'skills'>>;

/**
 * The prompts offered for what was typed, in the list's order: all of them for nothing typed, else those with a word
 * of the title that starts with it (`/te` finds “Prune the tests”), or whose description or skills have it.
 */
export function promptsFor<P extends Searchable>(prompts: readonly P[], query = ''): P[] {
  const q = promptSlug(query);
  if (!q) return [...prompts];
  const words = query.trim().toLowerCase();
  return prompts.filter((p) => {
    const slug = promptSlug(p.title);
    return (
      slug.startsWith(q) ||
      slug.includes(`-${q}`) ||
      (p.description ?? '').toLowerCase().includes(words) ||
      (p.skills ?? []).some((s) => s.includes(words))
    );
  });
}

/** A prompt's first line, short enough for a menu row. */
export function promptPreview(text: string, max = 90): string {
  const first = text.trim().split('\n')[0] ?? '';
  return first.length <= max ? first : `${first.slice(0, max - 1).trimEnd()}…`;
}

/** The line under a prompt's title: its description, else its words' first line. */
export function promptSummary(prompt: Pick<Prompt, 'text'> & Partial<Pick<Prompt, 'description'>>): string {
  return prompt.description?.trim() || promptPreview(prompt.text);
}

/** A section of the prompt pickers: the recently run ones, then each group in order. */
export interface PromptSection<P> {
  id: PromptGroup | 'recent';
  prompts: P[];
}

/** How many recently run prompts the pickers put on top. */
export const RECENT_PROMPTS = 3;

/**
 * The pickers' sections for what was typed: the prompts run most recently on top (only while nothing is typed, and
 * only when there are other prompts besides), then each group in `PROMPT_GROUPS` order, in the list's order within
 * it. A recent prompt shows in its own group too. Empty sections are left out.
 */
export function promptSections<P extends Searchable & Pick<Prompt, 'runs'> & Partial<Pick<Prompt, 'group'>>>(
  prompts: readonly P[],
  query = '',
): PromptSection<P>[] {
  const found = promptsFor(prompts, query);
  const sections: PromptSection<P>[] = [];
  if (!query.trim() && prompts.length > RECENT_PROMPTS) {
    const recent = found
      .filter((p) => p.runs.length > 0)
      .sort((a, b) => ((a.runs[0]?.at ?? '') < (b.runs[0]?.at ?? '') ? 1 : -1))
      .slice(0, RECENT_PROMPTS);
    if (recent.length) sections.push({ id: 'recent', prompts: recent });
  }
  for (const group of PROMPT_GROUPS) {
    const inGroup = found.filter((p) => (p.group ?? 'yours') === group);
    if (inGroup.length) sections.push({ id: group, prompts: inGroup });
  }
  return sections;
}

/** Whether a prompt can go to its project with this answer: one that asks a question needs one. */
export function promptAnswerReady(
  prompt: Partial<Pick<Prompt, 'ask'>>,
  answer: string | null | undefined,
): boolean {
  return !prompt.ask || (answer ?? '').trim().length > 0;
}

export interface PromptProjectRow extends PromptProject {
  /** When this prompt last ran on it; null: never. */
  ranAt: string | null;
}

/**
 * The picker's rows: the projects this prompt ran on first, the latest at the top, then the others by title; `search`
 * keeps those whose title or folder has it.
 */
export function promptProjectRows(
  prompt: Pick<Prompt, 'runs'> | null | undefined,
  projects: readonly PromptProject[],
  search = '',
): PromptProjectRow[] {
  const ran = new Map((prompt?.runs ?? []).map((r) => [r.projectId, r.at] as const));
  const q = search.trim().toLowerCase();
  return projects
    .filter((p) => !q || p.title.toLowerCase().includes(q) || (p.folder ?? '').toLowerCase().includes(q))
    .map((p) => ({ ...p, ranAt: ran.get(p.id) ?? null }))
    .sort((a, b) => {
      if (a.ranAt && b.ranAt) return a.ranAt < b.ranAt ? 1 : a.ranAt > b.ranAt ? -1 : 0;
      if (a.ranAt) return -1;
      if (b.ranAt) return 1;
      return a.title.localeCompare(b.title, 'en', { sensitivity: 'base' });
    });
}

/** “Ran today”, “Ran yesterday”, “Ran 3 days ago”, then “Ran on 10 Nov” (by the viewer's own days). */
export function promptRanWord(at: string, now: Date = new Date(), locale?: string | null): string {
  const w = clientTree(locale, ASKS_AREA_WORDS).prompts;
  return dayWord(at, now, locale, {
    today: w.ranToday,
    yesterday: w.ranYesterday,
    daysAgo: w.ranDaysAgo,
    on: w.ranOn,
  });
}

/** When a project's parts were found: “Looked today”, “Looked 3 days ago”, “Looked on 2 Nov”. */
export function promptLookedWord(at: string, now: Date = new Date(), locale?: string | null): string {
  const w = clientTree(locale, ASKS_AREA_WORDS).prompts;
  return dayWord(at, now, locale, {
    today: w.lookedToday,
    yesterday: w.lookedYesterday,
    daysAgo: w.lookedDaysAgo,
    on: w.lookedOn,
  });
}

function dayWord(
  at: string,
  now: Date,
  locale: string | null | undefined,
  words: { today: string; yesterday: string; daysAgo: string; on: string },
): string {
  const months = Object.values(clientTree(locale, ASKS_AREA_WORDS).prompts.months);
  const then = new Date(at);
  const dayOf = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((dayOf(now) - dayOf(then)) / 86_400_000);
  if (days <= 0) return words.today;
  if (days === 1) return words.yesterday;
  if (days < 14) return interpolate(words.daysAgo, { days });
  const year = then.getFullYear() === now.getFullYear() ? '' : ` ${then.getFullYear()}`;
  return interpolate(words.on, { date: `${then.getDate()} ${months[then.getMonth()] ?? ''}${year}` });
}

/**
 * What `/code`'s step after the project shows for the project's parts (Whombat docs/decisions/prompts.md): the list
 * (with whether a look runs again meanwhile), a first look under way, a look that found nothing, T3 Code not there, or
 * nothing heard yet.
 */
export type PromptPartsShown =
  | { kind: 'list'; parts: readonly PromptPart[]; lookedAt: string | null; looking: boolean }
  | { kind: 'looking' }
  | { kind: 'failed' }
  | { kind: 't3'; t3: 'not_connected' | 'unreachable' }
  | { kind: 'waiting' };

export function promptPartsShown(data: PromptPartsResponse | null | undefined): PromptPartsShown {
  if (!data) return { kind: 'waiting' };
  if (data.parts?.length)
    return { kind: 'list', parts: data.parts, lookedAt: data.lookedAt, looking: data.looking };
  if (data.t3 !== 'ready') return { kind: 't3', t3: data.t3 };
  if (data.looking) return { kind: 'looking' };
  if (data.failed) return { kind: 'failed' };
  return { kind: 'waiting' };
}

/** Ticks a part on or off by its name; the whole project is no part ticked. */
export function togglePromptPart(chosen: readonly string[], name: string): string[] {
  return chosen.includes(name) ? chosen.filter((n) => n !== name) : [...chosen, name];
}

/**
 * The parts a run is pointed at: those ticked that the list still has, in the list's order. Empty: the whole project,
 * and nothing is sent (a Whombat from before the parts refuses the field).
 */
export function promptFocus(
  parts: readonly PromptPart[] | null | undefined,
  chosen: readonly string[],
): PromptPart[] {
  if (!parts?.length || !chosen.length) return [];
  return parts.filter((p) => chosen.includes(p.name));
}

/** The `/code` launcher's last step: the provider first, then that provider's models (Whombat docs/decisions/prompts.md). */
export interface PromptAiProviders {
  /** T3 Code's own providers in its order, the one chosen now marked; none marked: T3 Code's default. */
  providers: { id: string; name: string; on: boolean }[];
  /** The chosen provider's models in T3 Code's order, the one chosen now marked; empty while it is T3 Code's default. */
  models: { key: string; label: string; on: boolean }[];
}

export function promptAiProviders(
  options: readonly CouncilProviderOption[],
  draft: DelegationAiDraft,
): PromptAiProviders {
  const chosen = aiModelKey(draft.provider, draft.model);
  const provider = options.find((p) => p.id === draft.provider) ?? null;
  return {
    providers: options.map((p) => ({ id: p.id, name: p.name, on: p.id === provider?.id })),
    models: (provider?.models ?? []).map((m) => {
      const key = aiModelKey(provider?.id ?? null, m.id);
      return { key, label: m.label, on: key === chosen };
    }),
  };
}

/**
 * The draft with another provider: the same one keeps its model, another one starts on its first model (T3 Code lists
 * its best first), with the effort kept when that model takes it. Null is T3 Code's default.
 */
export function withAiProvider(
  options: readonly CouncilProviderOption[],
  draft: DelegationAiDraft,
  providerId: string | null,
): DelegationAiDraft {
  if (!providerId) return { provider: null, model: null, effort: null, fast: null };
  if (draft.provider === providerId && draft.model) return draft;
  const first = options.find((p) => p.id === providerId)?.models[0];
  return first ? withAiModel(options, draft, aiModelKey(providerId, first.id)) : draft;
}
