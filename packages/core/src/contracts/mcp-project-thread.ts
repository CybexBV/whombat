/**
 * `project_thread_say` (Whombat docs/decisions/archive/projects-place.md): the only way the agent writes to a T3 Code thread
 * Whombat didn't start. The agent picks what to say; Whombat writes the words (a few fixed ones), sends one of the
 * thread's own options as its question's answer, or passes on the person's own message unchanged. The agent never
 * supplies text. Spread into `PROJECT_MCP_TOOLS` (`./mcp-project`), so it is served where the project tools are.
 */
import { z } from 'zod';
import { T3ThreadId } from '../domain/code-projects.js';
import { MessageId } from '../ids.js';
import type { McpTool } from './mcp.js';

/**
 * What the agent may have Whombat write: go on with what the thread recommends, fix its failing checks, finish the
 * work, commit and push what is left, one of its waiting question's own options, or the person's own words.
 */
export const PROJECT_THREAD_INTENTS = [
  'go_on',
  'fix_checks',
  'finish',
  'anything_unpushed',
  'option',
  'person_words',
] as const;
export const ProjectThreadIntent = z.enum(PROJECT_THREAD_INTENTS);
export type ProjectThreadIntent = z.infer<typeof ProjectThreadIntent>;

export const ProjectThreadSayInput = z.object({
  threadId: T3ThreadId,
  intent: ProjectThreadIntent,
  /** `option`: one of the waiting question's own options, its label exactly as T3 Code lists it. */
  optionLabel: z.string().trim().min(1).max(200).optional(),
  /** `person_words`: the person's own message in Whombat whose words go to the thread unchanged. */
  messageId: MessageId.optional(),
});
export type ProjectThreadSayInput = z.infer<typeof ProjectThreadSayInput>;

/** Why nothing was sent. */
export const PROJECT_THREAD_REFUSALS = [
  /** T3 Code isn't connected, can't be reached now, or Whombat may only look there. */
  'no_t3',
  /** Whombat doesn't know the thread as one of a project's. */
  'not_found',
  /** Whombat started it (use `t3_thread_send`), or it is the person's own and not handed over. */
  'not_handed',
  /** The person wrote in it since they handed it over, in the last two hours. */
  'person_active',
  /** A plan, a permission or a question waits that only the person answers, or a question waits for an option. */
  'waiting',
  /** The label isn't one of the waiting question's options, or no question waits. */
  'not_offered',
  /** The message isn't the person's own words. */
  'not_theirs',
  /** `optionLabel` or `messageId` is missing. */
  'missing',
] as const;

export const ProjectThreadSayOutput = z.discriminatedUnion('status', [
  z.object({ status: z.literal('sent'), message: z.string() }),
  z.object({ status: z.literal('refused'), reason: z.enum(PROJECT_THREAD_REFUSALS), message: z.string() }),
]);
export type ProjectThreadSayOutput = z.infer<typeof ProjectThreadSayOutput>;

export const PROJECT_THREAD_MCP_TOOLS = {
  project_thread_say: {
    name: 'project_thread_say',
    title: 'Write to a thread the person handed over',
    description:
      'The only way to write to a T3 Code thread Whombat didn’t start: one the person handed to you (Hand to Dusty), or, only in a turn their own message started, one of their own threads they asked you to pass their words to. You pick what to say and Whombat writes it: go_on (go on with what it recommends), fix_checks (fix its failing checks), finish (finish and land the work the way the repository does, never a release to production), anything_unpushed (commit and push what is left), option (answer its waiting question with one of its own options: optionLabel exactly as listed, when what it asks is plainly settled by what the person wants, never one that deploys or releases to production), person_words (the person’s own message passed on unchanged: its messageId: the message that started this turn, or one of theirs in this same chat thread, never another thread of the chat: since your last reply there, or on a handed thread, from a chat thread below the top level, since they handed it; when the thread waits on a question, their words answer it). A question without options, a plan and a permission are the person’s, in T3 Code: tell them in a line. It is refused while the person wrote in the thread in the last two hours: leave it to them then. For a thread Whombat started, use t3_thread_send.',
    input: ProjectThreadSayInput,
    output: ProjectThreadSayOutput,
    requiredKey: null,
    readOnly: false,
    personal: true,
  } satisfies McpTool<typeof ProjectThreadSayInput, typeof ProjectThreadSayOutput> & { personal: true },
};
