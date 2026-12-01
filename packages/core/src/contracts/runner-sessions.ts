/**
 * The engine sessions a turn works with, as `DispatchContext` says them: the session it continues or starts, and
 * whether it may search the others.
 */
import { z } from 'zod';
import { Timestamp } from '../domain/common.js';
import { TaskKey } from '../domain/session.js';

/**
 * `DispatchContext.session` (0.125, CT-1207; Whombat hermes-engine.md HE-18, HE-40): the Hermes session of the turn's
 * thread (`dispatch.providerSessionId` names it when there is one). `resumed`: the turn continues it, and the window
 * holds only what is new `since` its last turn; otherwise a new session starts with the conversation's window and
 * `reason` says why (for the log). `scratchKey`: a stable folder name for turns without a working directory.
 */
export const DispatchSession = z.object({
  key: TaskKey,
  resumed: z.boolean(),
  since: Timestamp.nullable(),
  reason: z.string().max(200).nullable(),
  scratchKey: z.string().regex(/^[A-Za-z0-9_-]{1,80}$/),
});
export type DispatchSession = z.infer<typeof DispatchSession>;

/**
 * `DispatchContext.pastSessions`. False: the engine's own search of past sessions (`session_search`, Hermes's and
 * Digger's) is off in this turn. The server says so in every turn once Finance was ever on here, because Finance's tool
 * results stay in the sessions they ran in and the search's results reach the server too late to keep a reply built on
 * them private (Whombat finance.md). Absent: searched as before; a turn a member asked for has its own rule (`askedBy`).
 * Only ever sent as false, so a runner from before it reads nothing it doesn't know.
 */
export const PastSessions = z.boolean().optional();

/**
 * `DispatchContext.memoryWrites`. False: nothing goes into the engine's memory or skills in this turn (`memory` and
 * `skill_manage` are refused, and no post-answer review runs), because the session it continues already holds what a
 * Finance tool gave back (Whombat finance.md). Memory goes into every later prompt, channels' and members' turns
 * included. Absent: as before; within a turn the engines also stop writing once a Finance tool runs (the tool policy's
 * `privateTools`). Only ever sent as false.
 */
export const MemoryWrites = z.boolean().optional();

/**
 * `DispatchContext.financeTurn`. True: the turn has what Finance gave back in view from its start (its session, its
 * thread, a Finance card it carries on after), so the engine runs only Finance's short list of tools in it
 * (`FINANCE_TURN_TOOL_NAMES` and its own local reads): see `runner-finance.ts`. Absent: as before; within a turn the
 * engines switch to that list once a Finance tool runs (the tool policy's `privateTools.allow`). Only ever sent as true.
 */
export const FinanceTurn = z.literal(true).optional();
