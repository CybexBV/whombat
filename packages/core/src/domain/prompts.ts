/**
 * The person's prompts (Whombat docs/decisions/prompts.md): words they use again and again, kept under a title and
 * chosen after `/` in Chat. Most are for a repository: the person picks the prompt, then the project, and the agent
 * hands the prompt's words to a new T3 Code thread there, unchanged. Whombat ships a few to start with
 * (`STARTER_PROMPTS`), which the person changes or removes like their own.
 */
import { z } from 'zod';
import { type CoreMessageKey, coreTranslator, tCore } from '../i18n/catalog.js';
import { idSchema } from '../ids.js';
import { Timestamp } from './common.js';

export const PROMPT_TITLE_MAX = 60;
/** Room for a prompt with its guard rails; the agent's brief carries it whole. */
export const PROMPT_TEXT_MAX = 3000;
/** How many prompts a Whombat keeps, the shipped ones included. */
export const PROMPTS_MAX = 70;
/** The projects a prompt remembers running on, the latest first. */
export const PROMPT_RUNS_MAX = 12;
/** One line under the title on what the prompt does. */
export const PROMPT_DESCRIPTION_MAX = 200;
/** The question a prompt asks before it runs. */
export const PROMPT_ASK_MAX = 160;
/** The person's answer to it: it goes to the thread with the words, inside the agent's brief. */
export const PROMPT_ANSWER_MAX = 2000;

/** A shipped prompt's id: `starter-<key>`. It stays the same after the person changed the prompt. */
export const STARTER_PROMPT_ID = /^starter-[a-z][a-z0-9-]{0,39}$/;

/** A prompt of the person's own (`prm_…`) or one Whombat shipped (`starter-<key>`). */
export const PromptId = z.union([idSchema('prm'), z.string().regex(STARTER_PROMPT_ID)]);
export type PromptId = z.infer<typeof PromptId>;

/** The AI a prompt's thread runs on, as a delegation's task chooses one: a model of those T3 Code runs. */
export const PromptAi = z.strictObject({
  provider: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(80),
  effort: z.string().trim().min(1).max(20).nullable(),
  fast: z.boolean().nullable(),
});
export type PromptAi = z.infer<typeof PromptAi>;

/**
 * Where a prompt sits in the pickers: the shipped ones by what they do, the person's own under `yours`. `big` holds the
 * ambitious ones, which experiment on a branch and never merge by themselves.
 */
export const PROMPT_GROUPS = ['clean', 'correct', 'speed', 'docs', 'big', 'yours'] as const;
export const PromptGroup = z.enum(PROMPT_GROUPS);
export type PromptGroup = z.infer<typeof PromptGroup>;

/** A question the person answers before the prompt runs, for prompts that need to know what to work on. */
export const PromptAsk = z.object({
  question: z.string().min(1).max(PROMPT_ASK_MAX),
  /** The answer field's placeholder; null: a plain one. */
  hint: z.string().max(PROMPT_ASK_MAX).nullable(),
});
export type PromptAsk = z.infer<typeof PromptAsk>;

/** A T3 Code project a prompt ran on, and when. */
export const PromptRun = z.object({
  projectId: z.string().min(1).max(200),
  /** The project's title when it ran. */
  title: z.string().max(200),
  at: Timestamp,
});
export type PromptRun = z.infer<typeof PromptRun>;

/** How many main parts a project's look finds at most, and how many of them one run can be pointed at. */
export const PROMPT_PARTS_MAX = 12;
export const PROMPT_PART_NAME_MAX = 40;
export const PROMPT_PART_ABOUT_MAX = 160;
/** The folders (or files) one part names, and each one's length. */
export const PROMPT_PART_PATHS_MAX = 6;
export const PROMPT_PART_PATH_MAX = 200;

/**
 * A main part of a project's repository, as a quick look at it found: what people call it, one line on what it does and
 * the folders it lives in, relative to the repository's root. `/code` lets the person point a prompt at some of them.
 */
export const PromptPart = z.object({
  name: z.string().trim().min(1).max(PROMPT_PART_NAME_MAX),
  about: z.string().trim().max(PROMPT_PART_ABOUT_MAX),
  paths: z.array(z.string().trim().min(1).max(PROMPT_PART_PATH_MAX)).max(PROMPT_PART_PATHS_MAX),
});
export type PromptPart = z.infer<typeof PromptPart>;

export const Prompt = z.object({
  id: PromptId,
  title: z.string().min(1).max(PROMPT_TITLE_MAX),
  /** One line on what it does, shown under the title; null: the apps show the words' first line. Absent from an older Whombat. */
  description: z.string().max(PROMPT_DESCRIPTION_MAX).nullable().default(null),
  text: z.string().min(1).max(PROMPT_TEXT_MAX),
  /** Its group in the pickers (`yours` for the person's own). Absent from an older Whombat. */
  group: PromptGroup.default('yours'),
  /** The question answered before it runs; null: none. Absent from an older Whombat. */
  ask: PromptAsk.nullable().default(null),
  /** The coding agent's skills its words name (`PROMPT_SKILLS`), for the pickers to show. Absent from an older Whombat. */
  skills: z.array(z.string().max(40)).max(8).default([]),
  /**
   * How it is built to work (`PROMPT_BADGES`), for the pickers to show as badges; plain strings, so a badge added later
   * doesn't break an older app, which shows only the ones it knows. Absent from an older Whombat.
   */
  badges: z.array(z.string().max(40)).max(4).default([]),
  /**
   * For a repository: choosing it asks which project, and its words go to a new T3 Code thread there. Otherwise its
   * words go into the draft, for the person to send as they are or change first.
   */
  onRepository: z.boolean(),
  /** Adds `PROMPT_OWN_IT_LINE` to what the thread is given: the AI reshapes the code as its own. */
  ownIt: z.boolean(),
  /**
   * Whombat merges the work into the repository's default branch once it is done: the thread opens a pull request and
   * gets its checks passing, and Whombat merges it (`PROMPT_MERGE_LINES`). Absent from a Whombat from before it.
   */
  merge: z.boolean().default(false),
  /** The AI its thread runs on; null: T3 Code's default. */
  ai: PromptAi.nullable(),
  /** Whombat shipped it (`starter-…`), and whether the person changed its words since. */
  starter: z.boolean(),
  edited: z.boolean(),
  /** Where it ran, the latest first (at most `PROMPT_RUNS_MAX`). */
  runs: z.array(PromptRun).max(PROMPT_RUNS_MAX),
  updatedAt: Timestamp.nullable(),
});
export type Prompt = z.infer<typeof Prompt>;

/**
 * What the ownership switch adds, from Anthropic's guide to prompting Claude Fable 5.2: with it the AI merges duplicate
 * code and fixes what it finds nearby far more often, uses about half as many tokens again, and now and then changes
 * behaviour nobody asked about.
 */
export const PROMPT_OWN_IT_LINE =
  'This codebase is yours: what it’s for and how it’s built are your call, and you’ll keep building on it.';

/**
 * What follows the parts a run is pointed at. A bug's cause often sits in another part, so the thread may follow it
 * there; otherwise it starts and stays in the chosen parts.
 */
export const PROMPT_FOCUS_LINE =
  'Start there and keep the work there. Read other parts only where the work leads you, and change them only when the fix belongs there.';

/** The parts a run is pointed at, as the thread is given them: one line each, with its folders and what it does. */
export function promptFocusLines(parts: readonly PromptPart[]): string {
  const lines = parts.map((p) => {
    const where = p.paths.length ? ` (${p.paths.join(', ')})` : '';
    const about = p.about.trim() ? `: ${p.about.trim()}` : '';
    return `- ${p.name.trim()}${where}${about}`;
  });
  const head =
    parts.length === 1 ? 'Work on this part of the repository:' : 'Work on these parts of the repository:';
  return [head, ...lines, PROMPT_FOCUS_LINE].join('\n');
}

/** What marks a thread's words as asking for Whombat's merge: the server looks for it in the launch and the brief. */
export const PROMPT_MERGE_MARK = 'Whombat merges this work';

/**
 * What “Merge into main when it’s done” adds: the thread ends with a pull request whose checks pass, and Whombat merges
 * it into the default branch itself once the thread is done (`t3code/merge.ts`), so a repository whose main branch takes
 * no direct pushes works the same.
 */
export const PROMPT_MERGE_LINES = `${PROMPT_MERGE_MARK} into the default branch once you are done. So when you have finished: commit your changes, push your branch and open a pull request into the default branch (when nothing needed changing, open none). Get its checks passing: watch it, fix what fails and push, at most three rounds, never weakening a check, then stop watching it. Don’t merge it yourself, whatever the repository’s own instructions say: Whombat merges it once its checks pass.`;

/** What marks a thread's words as going on without stopping for the person: the server looks for it in the launch and the brief. */
export const PROMPT_GO_ON_MARK = 'The person lets you go on without them';

/**
 * What “Go on with its recommendations” adds: the thread doesn't stop with a plan or a choice for the person, but takes
 * what it recommends and says afterwards what it chose. It still stops for what only the person can give.
 */
export const PROMPT_GO_ON_LINES = `${PROMPT_GO_ON_MARK}: don’t stop to ask whether to go ahead or which option to take, and don’t wait with a plan for their go-ahead. Each time, take the option you recommend and carry on to the end. In your report, list the choices you made and why. Stop only for what nobody but the person can give: a login or a secret, a payment, or a step outside the repository that can’t be undone.`;

/** What marks a thread's words as keeping its helpers on its own AI: the server looks for it in the launch. */
export const PROMPT_SAME_AI_MARK = 'Every helper you start runs on your own AI';

/**
 * What “Helpers use the same AI” adds: every subagent and delegate the thread starts runs on the provider and model the
 * person chose for it, even where a skill or another line names other models. A council or a review by other models
 * still runs when the words ask for one, because the person asked for that outright.
 */
export const PROMPT_SAME_AI_LINES = `${PROMPT_SAME_AI_MARK}: start each subagent and delegate on the same provider and model as this thread, whatever a skill or another instruction says about other models; a lower effort is fine for narrow, plain reading. The one exception is a council or a review by other models that these words ask for: run that as asked.`;

/**
 * How a shipped prompt ends when the AI has open points: a council decides them instead of the person, who is left
 * only what is theirs to choose. A thread whose T3 Code has a council skill uses it; any other asks three reviewers
 * itself.
 */
export function promptCouncilLines(locale?: string | null): string {
  return tCore(locale, 'starter.council');
}

export const PROMPT_COUNCIL_LINES = promptCouncilLines('en');

/**
 * How a shipped prompt that reads a whole repository splits the reading: parallel helpers that only read and report,
 * through the swarm skill when the thread's T3 Code has one, and the thread itself checking each report and making
 * every change, so no two agents edit the same files and a cheap model's guess never becomes a change unchecked.
 */
export function promptSwarmLines(locale?: string | null): string {
  return tCore(locale, 'starter.swarmLines');
}

export const PROMPT_SWARM_LINES = promptSwarmLines('en');

/**
 * How a shipped prompt whose parts need judgment splits the reading: a few strong helpers that only read and report,
 * not a swarm of small ones, and the thread itself checking each report and making every change.
 */
export function promptSubagentLines(locale?: string | null): string {
  return tCore(locale, 'starter.subagentLines');
}

export const PROMPT_SUBAGENT_LINES = promptSubagentLines('en');

/**
 * How a prompt is built to work, shown as badges in the pickers: `swarm`, many helpers on small, fast models, each with
 * a small piece; `subagents`, a few strong helpers, each with a bigger part; `council`, three independent reviewers on
 * different AI models as a main step, not only the check at the end that many prompts have.
 */
export const PROMPT_BADGES = ['swarm', 'subagents', 'council'] as const;
export type PromptBadge = (typeof PROMPT_BADGES)[number];

/** At most this many badges on a prompt: more would say nothing about which way it works. */
export const PROMPT_BADGES_MAX = 2;

/** The badges an app shows: the ones it knows, in `PROMPT_BADGES` order, at most `PROMPT_BADGES_MAX`. */
export function promptBadgesShown(badges: readonly string[]): PromptBadge[] {
  return PROMPT_BADGES.filter((b) => badges.includes(b)).slice(0, PROMPT_BADGES_MAX);
}

/**
 * The badges of the person's own words: the swarm and council skills they ask for. A shipped prompt's badges are set by
 * hand instead, because most shipped words end with the council's check and that alone doesn't make one a council's.
 */
export function promptBadgesIn(text: string): PromptBadge[] {
  const skills = promptSkillsIn(text);
  return PROMPT_BADGES.filter((b) => skills.includes(b));
}

export interface StarterPrompt {
  key: string;
  title: string;
  description: string;
  text: string;
  onRepository: boolean;
  group: Exclude<PromptGroup, 'yours'>;
  skills: readonly string[];
  badges: readonly PromptBadge[];
  ask: PromptAsk | null;
}

/** The coding agent's skills the pickers name when a prompt's words ask for them. */
export const PROMPT_SKILLS = ['delusional-mode', 'swarm', 'council'] as const;

/** The skills of `PROMPT_SKILLS` that words ask for (“the swarm skill”, “je council-skill”), in that order. */
export function promptSkillsIn(text: string): string[] {
  const lower = text.toLowerCase();
  return PROMPT_SKILLS.filter((name) => new RegExp(`(^|[^a-z-])${name}[- ]skill`).test(lower));
}

/** Whether a prompt may merge into main by itself: the ambitious ones experiment, and their work waits for the person. */
export function promptMayMerge(prompt: { group?: PromptGroup | undefined }): boolean {
  return prompt.group !== 'big';
}

/**
 * The prompts a Whombat starts with, in the order the list shows them. The first one's opening is as its author wrote
 * it (Alex Albert), the second is as its author wrote it (Peter Steinberger, with the guard rails of his test audit),
 * and so is the first line of the refactor one (Steinberger); a starter the person never changed follows these words,
 * so improving one here improves it everywhere. The ones that used to end with a list for the person to review end
 * with `PROMPT_COUNCIL_LINES` instead, and the ones that read the whole repository split the reading with
 * `PROMPT_SWARM_LINES` (many small helpers) or `PROMPT_SUBAGENT_LINES` (a few strong ones). Each says how it is built to
 * work with its badges, set here by hand and matched by its words.
 */
const STARTER_PROMPT_KEYS: readonly {
  key: string;
  group: StarterPrompt['group'];
  badges: readonly PromptBadge[];
  asks?: true;
}[] = [
  { key: 'audit', group: 'correct', badges: ['swarm'] },
  { key: 'prune-tests', group: 'clean', badges: ['swarm'] },
  { key: 'simplify', group: 'clean', badges: ['subagents'] },
  { key: 'refactor', group: 'clean', badges: [] },
  { key: 'bugs', group: 'correct', badges: ['subagents'] },
  { key: 'security', group: 'correct', badges: ['subagents'] },
  { key: 'dependencies', group: 'correct', badges: ['swarm'] },
  { key: 'faster', group: 'speed', badges: ['subagents'] },
  { key: 'faster-build', group: 'speed', badges: [] },
  { key: 'docs', group: 'docs', badges: ['swarm'] },
  { key: 'agent-instructions', group: 'docs', badges: [] },
  // The ambitious set (`i18n/messages/prompt-starters.ts`): they name the delusional-mode and council skills, and the
  // swarm skill where they are swarm work.
  { key: 'purge-tests', group: 'clean', badges: ['swarm'] },
  { key: 'delete-half', group: 'clean', badges: ['subagents'] },
  { key: 'bug-properties', group: 'correct', badges: ['swarm'] },
  { key: 'invariants', group: 'correct', badges: ['subagents'] },
  { key: 'faster-100x', group: 'speed', badges: ['subagents'] },
  { key: 'less-transfer', group: 'speed', badges: ['subagents'] },
  { key: 'smaller', group: 'speed', badges: ['subagents'] },
  { key: 'instant', group: 'speed', badges: ['subagents'] },
  { key: 'cheaper', group: 'speed', badges: ['subagents'] },
  { key: 'agent-ready', group: 'docs', badges: ['subagents'] },
  { key: 'ai-evals', group: 'docs', badges: ['swarm'] },
  { key: 'infrastructure', group: 'big', badges: ['subagents'] },
  { key: 'design', group: 'big', badges: ['subagents', 'council'] },
  { key: 'extract-wins', group: 'big', asks: true, badges: ['subagents'] },
  { key: 'prove-wrong', group: 'big', asks: true, badges: ['subagents', 'council'] },
  { key: 'challenge-idea', group: 'big', asks: true, badges: ['council'] },
  { key: 'swarm', group: 'big', asks: true, badges: ['swarm'] },
  { key: 'delusional', group: 'big', asks: true, badges: ['subagents'] },
  // The upkeep set: work that is measured or proven step by step. The first three and `keep-history` report first and
  // change nothing until the person answers with the numbers from their list.
  { key: 'audit-redundant', group: 'clean', badges: ['swarm'] },
  { key: 'review-tests', group: 'clean', badges: ['swarm'] },
  { key: 'triage', group: 'clean', badges: ['swarm'] },
  { key: 'speedup-10x', group: 'speed', badges: ['subagents'] },
  { key: 'lower-costs', group: 'speed', badges: ['subagents'] },
  { key: 'faster-ci', group: 'speed', badges: [] },
  { key: 'tool-calls', group: 'docs', badges: [] },
  { key: 'more-agents', group: 'docs', badges: [] },
  { key: 'mistake-tests', group: 'docs', badges: [] },
  { key: 'keep-history', group: 'docs', badges: [] },
];

/** The shipped prompts in a locale: their titles and the words a thread is given. */
export function starterPrompts(locale?: string | null): readonly StarterPrompt[] {
  const tr = coreTranslator(locale);
  const lines = {
    council: tr.t('starter.council'),
    swarm: tr.t('starter.swarmLines'),
    subagents: tr.t('starter.subagentLines'),
  };
  const linesEn = {
    council: PROMPT_COUNCIL_LINES,
    swarm: PROMPT_SWARM_LINES,
    subagents: PROMPT_SUBAGENT_LINES,
  };
  const k = (key: string, part: string) => `starter.${key}.${part}` as CoreMessageKey;
  return STARTER_PROMPT_KEYS.map(({ key, group, badges, asks }) => ({
    key,
    title: tr.t(k(key, 'title')),
    description: tr.t(k(key, 'description')),
    text: tr.t(k(key, 'text'), lines),
    onRepository: true,
    group,
    // Read from the English words, so the skills named stay the same in every language.
    skills: promptSkillsIn(tCore('en', k(key, 'text'), linesEn)),
    badges,
    ask: asks ? { question: tr.t(k(key, 'ask')), hint: tr.t(k(key, 'askHint')) } : null,
  }));
}

export const STARTER_PROMPTS: readonly StarterPrompt[] = starterPrompts('en');

export function starterPromptId(key: string): string {
  return `starter-${key}`;
}

/** The shipped prompt behind a `starter-<key>` id, or null; in a locale (English by default). */
export function starterPromptOf(id: string, locale?: string | null): StarterPrompt | null {
  if (!id.startsWith('starter-')) return null;
  const key = id.slice('starter-'.length);
  return (locale ? starterPrompts(locale) : STARTER_PROMPTS).find((s) => s.key === key) ?? null;
}

const day = (iso: string) => iso.slice(0, 10);

/** The person's answer to a prompt's question, as the thread is given it. */
export interface PromptAnswer {
  question: string;
  answer: string;
}

/**
 * What the T3 Code thread is given: the prompt's words as they are, the person's answer under the prompt's question,
 * the parts of the repository the person pointed it at, then the ownership line, the merge lines, the go-on lines and
 * the same-AI lines when they are on, then when it last ran on this project, so a thread can start from what changed since.
 */
export function promptTask(
  prompt: Pick<Prompt, 'text' | 'ownIt'> & {
    merge?: boolean;
    answer?: PromptAnswer | null;
    focus?: readonly PromptPart[] | null;
    goOn?: boolean;
    sameAi?: boolean;
  },
  lastRunAt: string | null | undefined = null,
): string {
  const parts = [prompt.text.trim()];
  if (prompt.answer) parts.push(`${prompt.answer.question.trim()}\n${prompt.answer.answer.trim()}`);
  if (prompt.focus?.length) parts.push(promptFocusLines(prompt.focus));
  if (prompt.ownIt) parts.push(PROMPT_OWN_IT_LINE);
  if (prompt.merge) parts.push(PROMPT_MERGE_LINES);
  if (prompt.goOn) parts.push(PROMPT_GO_ON_LINES);
  if (prompt.sameAi) parts.push(PROMPT_SAME_AI_LINES);
  if (lastRunAt) parts.push(`(This prompt last ran on this repository on ${day(lastRunAt)}.)`);
  return parts.join('\n\n');
}

/** How many part names Chat's line shows before it counts the rest (“Server, Web app, Contracts +2”). */
const LINE_PARTS = 3;

/**
 * The line Chat shows for a prompt sent to a project: “Find what’s broken · Fusebox”, with the parts it was pointed at
 * after it (“Hunt for bugs · Whombat · Server, Contracts”).
 */
export function promptLine(
  title: string,
  projectTitle: string | null | undefined,
  partNames: readonly string[] = [],
): string {
  const project = projectTitle?.trim();
  const names = partNames.map((n) => n.trim()).filter(Boolean);
  const more = names.length > LINE_PARTS ? ` +${names.length - LINE_PARTS}` : '';
  const shown = names.length ? `${names.slice(0, LINE_PARTS).join(', ')}${more}` : '';
  return [title.trim(), project, shown].filter(Boolean).join(' · ');
}

/** When a prompt last ran on a project; null when it never did. */
export function promptLastRun(prompt: Pick<Prompt, 'runs'>, projectId: string): string | null {
  return prompt.runs.find((r) => r.projectId === projectId)?.at ?? null;
}

/** A title for words being kept as a prompt: their first line, cut at a word. */
export function promptTitleFrom(text: string): string {
  const first =
    text
      .trim()
      .split('\n')[0]
      ?.replace(/[.:;,!?]+$/, '')
      .trim() ?? '';
  if (first.length <= PROMPT_TITLE_MAX) return first;
  const cut = first.slice(0, PROMPT_TITLE_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > 20 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
