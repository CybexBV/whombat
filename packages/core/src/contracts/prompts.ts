/**
 * The person's prompts (Whombat docs/decisions/prompts.md): the list Chat offers after `/` and Settings shows, keeping
 * and changing one, the T3 Code projects one can run on, and using one, which posts the person's message in Chat and
 * has the agent hand the prompt's words to a new T3 Code thread in the project. Session ops too (`prompts.*`); a
 * Whombat without them answers `unknown_op`, and the apps then show no prompts.
 */
import { z } from 'zod';
import { Timestamp } from '../domain/common.js';
import {
  PROMPT_ANSWER_MAX,
  PROMPT_ASK_MAX,
  PROMPT_DESCRIPTION_MAX,
  PROMPT_PARTS_MAX,
  PROMPT_TEXT_MAX,
  PROMPT_TITLE_MAX,
  Prompt,
  PromptAi,
  PromptId,
  PromptPart,
} from '../domain/prompts.js';
import { ConversationId, MessageId } from '../ids.js';
import { BurrowParam, endpoint } from './endpoint.js';

const B = z.object({ burrow: BurrowParam });

export const PromptsResponse = z.object({
  prompts: z.array(Prompt),
  /** Whether T3 Code is connected at Manage on this Whombat (absent on an older box). */
  t3Connected: z.boolean().optional(),
  /** This Whombat takes `goOn` on a run (absent on an older box, which refuses the field). */
  goOn: z.boolean().optional(),
  /** This Whombat takes `sameAi` on a run (absent on an older box, which refuses the field). */
  sameAi: z.boolean().optional(),
});
export type PromptsResponse = z.infer<typeof PromptsResponse>;

/**
 * The answer to removing a prompt and to bringing back the shipped ones. The whole list with its words can be larger
 * than the answer to a change may be (64 KiB, never compressed), so it is left out: `prompts` is empty and the apps read
 * `prompts.list` again. A Whombat from before this sends the list, without `listLeftOut`.
 */
export const PromptsChangedResponse = z.object({
  prompts: z.array(Prompt),
  listLeftOut: z.boolean().optional(),
});
export type PromptsChangedResponse = z.infer<typeof PromptsChangedResponse>;

/** A prompt's words as the person keeps them. */
export const SavePromptBody = z.strictObject({
  title: z.string().trim().min(1).max(PROMPT_TITLE_MAX),
  /** One line on what it does; null or empty: none. Absent (an app from before it): the prompt keeps what it had. */
  description: z.string().trim().max(PROMPT_DESCRIPTION_MAX).nullable().optional(),
  text: z.string().trim().min(1).max(PROMPT_TEXT_MAX),
  /** The question it asks before it runs; null or empty: none. Absent (an app from before it): kept as it was. */
  ask: z.string().trim().max(PROMPT_ASK_MAX).nullable().optional(),
  onRepository: z.boolean(),
  ownIt: z.boolean(),
  /** Absent (an app from before it): the prompt keeps what it had. */
  merge: z.boolean().optional(),
  ai: PromptAi.nullable(),
});
export type SavePromptBody = z.infer<typeof SavePromptBody>;

export const PromptResponse = z.object({ prompt: Prompt });
export type PromptResponse = z.infer<typeof PromptResponse>;

/** A project of T3 Code a prompt can run on. */
export const PromptProject = z.object({
  id: z.string().min(1).max(200),
  title: z.string().max(200),
  /** Its folder on the person's computer, when T3 Code says. */
  folder: z.string().max(400).nullable(),
});
export type PromptProject = z.infer<typeof PromptProject>;

/**
 * T3 Code's projects by title (null when it isn't connected at Manage or can't be reached; `t3` says which). The apps
 * put those a prompt ran on first, from its `runs`.
 */
export const PromptProjectsResponse = z.object({
  projects: z.array(PromptProject).nullable(),
  t3: z.enum(['ready', 'not_connected', 'unreachable']),
});
export type PromptProjectsResponse = z.infer<typeof PromptProjectsResponse>;

/**
 * The main parts of a project's repository, for `/code`'s step after the project: the list the last look found (null:
 * none yet), when that was, whether a look is under way now, and whether the last one ended without a list. `t3` says
 * when T3 Code isn't there to look.
 */
export const PromptPartsResponse = z.object({
  parts: z.array(PromptPart).max(PROMPT_PARTS_MAX).nullable(),
  lookedAt: Timestamp.nullable(),
  looking: z.boolean(),
  failed: z.boolean(),
  t3: z.enum(['ready', 'not_connected', 'unreachable']),
});
export type PromptPartsResponse = z.infer<typeof PromptPartsResponse>;

const ProjectIdField = z.string().min(1).max(200);

export const PromptPartsQuery = z.strictObject({ projectId: ProjectIdField });

/**
 * Have T3 Code look at a project's repository for its main parts: only when none are known, the list is old or a look
 * failed a while ago, or with `again` (the person's “Look again”). A look under way is never started twice.
 */
export const LookAtPartsBody = z.strictObject({ projectId: ProjectIdField, again: z.boolean().optional() });
export type LookAtPartsBody = z.infer<typeof LookAtPartsBody>;

/** The parts a run is pointed at, from the project's list; absent or empty: the whole project. */
const Focus = z.array(PromptPart).max(PROMPT_PARTS_MAX);

/**
 * Use a prompt on a project: in `conversationId` (the person's Chat), as a new thread or, with `rootId`, as a reply in
 * that thread. Optional `ai`, `ownIt` and `merge` override the saved prompt's own settings for this run only (`ai: null`
 * uses T3 Code's default), `goOn` lets the thread carry on with its own recommendations instead of asking, and `sameAi` keeps its helpers on its own AI. A prompt with a question (`Prompt.ask`) needs `answer`, which goes to the thread under it.
 */
export const UsePromptBody = z.strictObject({
  conversationId: ConversationId,
  rootId: MessageId.optional(),
  project: z.strictObject({ id: z.string().min(1).max(200), title: z.string().trim().min(1).max(200) }),
  ai: PromptAi.nullable().optional(),
  ownIt: z.boolean().optional(),
  merge: z.boolean().optional(),
  answer: z.string().trim().min(1).max(PROMPT_ANSWER_MAX).optional(),
  /** Sent only to a Whombat that answered `prompts.parts`: an older one refuses the field. */
  focus: Focus.optional(),
  /** “Go on with its recommendations” for this run. Sent only when on, to a Whombat whose list says `goOn`. */
  goOn: z.boolean().optional(),
  /** “Helpers use the same AI” for this run. Sent only when on, to a Whombat whose list says `sameAi`. */
  sameAi: z.boolean().optional(),
});
export type UsePromptBody = z.infer<typeof UsePromptBody>;

/**
 * Run custom words on a project of T3 Code from `/code`: in `conversationId` (the person's Chat), as a new thread or,
 * with `rootId`, as a reply in that thread.
 */
export const RunCodePromptBody = z.strictObject({
  conversationId: ConversationId,
  rootId: MessageId.optional(),
  project: z.strictObject({ id: z.string().min(1).max(200), title: z.string().trim().min(1).max(200) }),
  title: z.string().trim().min(1).max(PROMPT_TITLE_MAX).optional(),
  text: z.string().trim().min(1).max(PROMPT_TEXT_MAX),
  ownIt: z.boolean().optional(),
  merge: z.boolean().optional(),
  ai: PromptAi.nullable().optional(),
  /** Sent only to a Whombat that answered `prompts.parts`: an older one refuses the field. */
  focus: Focus.optional(),
  /** As `UsePromptBody.goOn`. */
  goOn: z.boolean().optional(),
  /** As `UsePromptBody.sameAi`. */
  sameAi: z.boolean().optional(),
});
export type RunCodePromptBody = z.infer<typeof RunCodePromptBody>;

/** The message posted for the person, and the thread it is in (itself when it started one). */
export const UsePromptResponse = z.object({ messageId: MessageId, rootId: MessageId });
export type UsePromptResponse = z.infer<typeof UsePromptResponse>;

export const promptEndpoints = {
  list: endpoint({
    id: 'prompts.list',
    method: 'GET',
    path: '/burrows/:burrow/prompts',
    summary:
      'The caller’s prompts in the order Chat offers them: the ones Whombat shipped that they kept, then their own, each with where it ran.',
    params: B,
    response: PromptsResponse,
  }),
  create: endpoint({
    id: 'prompts.create',
    method: 'POST',
    path: '/burrows/:burrow/prompts',
    summary: 'Keep words as a prompt, under a title.',
    params: B,
    body: SavePromptBody,
    response: PromptResponse,
    status: 201,
  }),
  save: endpoint({
    id: 'prompts.save',
    method: 'PUT',
    path: '/burrows/:burrow/prompts/:promptId',
    summary:
      'Change a prompt: its title, its words, whether it is for a repository, and the AI its thread runs on.',
    params: B.extend({ promptId: PromptId }),
    body: SavePromptBody,
    response: PromptResponse,
  }),
  remove: endpoint({
    id: 'prompts.remove',
    method: 'DELETE',
    path: '/burrows/:burrow/prompts/:promptId',
    summary:
      'Remove a prompt from the list. One Whombat shipped stays away until the shipped prompts are brought back.',
    params: B.extend({ promptId: PromptId }),
    response: PromptsChangedResponse,
  }),
  restore: endpoint({
    id: 'prompts.restore',
    method: 'POST',
    path: '/burrows/:burrow/prompts/restore',
    summary:
      'Bring back the prompts Whombat shipped, as shipped: the removed ones return and changed ones get their words back. The caller’s own prompts stay.',
    params: B,
    body: z.strictObject({}),
    response: PromptsChangedResponse,
  }),
  projects: endpoint({
    id: 'prompts.projects',
    method: 'GET',
    path: '/burrows/:burrow/prompts/projects',
    summary: 'The projects of T3 Code a prompt can run on, by title.',
    params: B,
    response: PromptProjectsResponse,
  }),
  parts: endpoint({
    id: 'prompts.parts',
    method: 'GET',
    path: '/burrows/:burrow/prompts/parts',
    summary:
      'The main parts of a T3 Code project’s repository that the last look found, and whether a look is under way.',
    params: B,
    query: PromptPartsQuery,
    response: PromptPartsResponse,
  }),
  lookAtParts: endpoint({
    id: 'prompts.lookAtParts',
    method: 'POST',
    path: '/burrows/:burrow/prompts/parts',
    summary:
      'Have T3 Code look at a project’s repository for its main parts, when none are known or the list is old, or `again`. Answers what is known now; read `prompts.parts` until the look is done.',
    params: B,
    body: LookAtPartsBody,
    response: PromptPartsResponse,
  }),
  use: endpoint({
    id: 'prompts.use',
    method: 'POST',
    path: '/burrows/:burrow/prompts/:promptId/use',
    summary:
      'Use a prompt on a project of T3 Code: posts the caller’s message in their Chat (“<title> · <project>”) and has the agent start a T3 Code thread in the project with the prompt’s words as they are.',
    params: B.extend({ promptId: PromptId }),
    body: UsePromptBody,
    response: UsePromptResponse,
    status: 201,
  }),
  run: endpoint({
    id: 'prompts.run',
    method: 'POST',
    path: '/burrows/:burrow/prompts/run',
    summary:
      'Run custom words on a project of T3 Code from `/code`: posts the caller’s message in their Chat and has the agent start a T3 Code thread in the project with those words as they are.',
    params: B,
    body: RunCodePromptBody,
    response: UsePromptResponse,
    status: 201,
  }),
} as const;
