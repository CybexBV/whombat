/**
 * What the agent is told, out of the chat's sight, when the person uses a prompt on a T3 Code project
 * (docs/decisions/prompts.md): start a new T3 Code thread there whose task is the prompt's words exactly as they are,
 * between two marker lines, then say in one line that it started. Chat shows only the person's short line. While
 * software development is on, a prompt sent to be merged runs as a project of one step instead (`codeProjectBrief`).
 */
import { PROMPT_GO_ON_MARK, PROMPT_MERGE_MARK, type PromptAi } from '@whombat/core';

export const PROMPT_WORDS_BEGIN = '----- the prompt’s words begin -----';
export const PROMPT_WORDS_END = '----- the prompt’s words end -----';

/** The AI the thread runs on: as `t3_thread_launch` takes it, or the person's choice T3 Code can't run now. */
export type PromptLaunchAi =
  | { kind: 'default' }
  | { kind: 'chosen'; modelSelection: { instanceId: string; model: string; options: unknown[] } }
  | { kind: 'unavailable'; ai: PromptAi };

export interface PromptBriefParts {
  person: string;
  title: string;
  project: { id: string; title: string };
  /** The T3 Code connection's handle, for `connection_call`. */
  handle: string;
  /** `promptTask(…)`: the words the thread is given. */
  task: string;
  ai: PromptLaunchAi;
  /** “Merge into main when it’s done”: Whombat merges the thread's pull request itself. */
  merge?: boolean;
  /** “Go on with its recommendations”: the thread doesn't stop for the person, and the agent answers its stops itself. */
  goOn?: boolean;
}

export function promptBrief(p: PromptBriefParts): string {
  const project = JSON.stringify(p.project.id);
  const model = p.ai.kind === 'chosen' ? `, modelSelection ${JSON.stringify(p.ai.modelSelection)}` : '';
  const aiLine =
    p.ai.kind === 'chosen'
      ? 'That modelSelection is the AI the prompt names.'
      : p.ai.kind === 'unavailable'
        ? `The prompt names ${p.ai.ai.model} (${p.ai.ai.provider}), which T3 Code can’t run now: leave out modelSelection so T3 Code uses its default, and say so in your line.`
        : 'Leave out modelSelection: T3 Code uses its default.';
  return [
    `${p.person} chose their saved prompt “${p.title}” for the T3 Code project “${p.project.title}” (projectId ${project}).`,
    `Start a new T3 Code thread in that project: t3_thread_launch through connection_call on ${p.handle}, with projectId ${project}, a short title, a worktree of its own from the project’s default branch, runtimeMode "full-access"${model}, and as its message exactly the words between the two marker lines below: nothing added, removed or reworded, and not the marker lines themselves. ${aiLine}`,
    `Then tell ${p.person} in one short line only that T3 Code is on it (the thread by its title) and that you’ll tell them here what came of it when it is done, with no updates in between; and wait for it as for any T3 Code thread: Whombat wakes you here when it finishes or asks something.`,
    ...(p.merge
      ? [
          `${PROMPT_MERGE_MARK} itself: once the thread is done, Whombat merges its pull request into the default branch when its checks pass, and says so here. Don’t merge it yourself or ask the thread to.`,
        ]
      : []),
    ...(p.goOn
      ? [
          `The thread is told “${PROMPT_GO_ON_MARK}”: ${p.person} chose to let it go on with its own recommendations. When it still stops with a plan or a question, Whombat wakes you here: answer it yourself with what it recommends and tell ${p.person} what you chose.`,
        ]
      : []),
    '',
    PROMPT_WORDS_BEGIN,
    p.task,
    PROMPT_WORDS_END,
  ].join('\n');
}

export interface CodeProjectBriefParts {
  person: string;
  title: string;
  project: { id: string; title: string };
  /** The prompt's words as the project's goal. */
  words: string;
  ai: PromptLaunchAi;
  /** “Go on with its recommendations”: the person's go-ahead for the roadmap, given with the prompt. */
  goOn: boolean;
}

/**
 * The agent's brief when the prompt runs as a project of one step (projects/code.ts): no T3 Code thread of its own,
 * no interview and no look; the agent opens the project and names its one step, and Whombat takes the brief from the
 * prompt. The words are there for the agent to read: Whombat passes them on to the builder itself.
 */
export function codeProjectBrief(p: CodeProjectBriefParts): string {
  // A project's builders are Settings' for its kind of work, so an AI the person named isn't the one that builds.
  const named =
    p.ai.kind === 'chosen' ? p.ai.modelSelection.model : p.ai.kind === 'unavailable' ? p.ai.ai.model : null;
  return [
    `${p.person} sent their prompt “${p.title}” for the T3 Code project “${p.project.title}”, to be merged when it’s done. While software development is on, that runs as a project with one step in this thread: no T3 Code thread of its own, no interview and no look first.`,
    'First project_start with a short title (pass success when the prompt says how to know it worked): Whombat takes the brief from the prompt, with its T3 Code project. Then, in this same turn, project_roadmap with one milestone: the stages the work needs (bugfix for something broken, else what it changes), its doneCheck what the prompt says done is, and its paths when you can tell.',
    p.goOn
      ? `${p.person} let it go on with its recommendations, so the prompt is their go-ahead: the step starts as soon as it is drafted. Then tell them in one short line that T3 Code is on it and that you’ll say here when it has landed.`
      : `The roadmap then waits for ${p.person}’s Go ahead on its plan card, as every roadmap does: tell them so in one short line.`,
    ...(named
      ? [
          `The prompt names ${named}, but a project is built by the AI Settings → Software development picks for its kind of work: say so in your line.`,
        ]
      : []),
    '',
    'The prompt’s words, for you to read (Whombat gives them to the builder unchanged):',
    PROMPT_WORDS_BEGIN,
    p.words,
    PROMPT_WORDS_END,
  ].join('\n');
}
