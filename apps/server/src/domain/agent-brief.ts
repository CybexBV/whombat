/**
 * What Whombat tells an agent about a message it posts to wake it, without showing it in the chat
 * (docs/decisions/concise-replies.md). The conversation gets one plain line people understand (“The checks on
 * PR #1 failed (build).”); the details the agent needs (the commit, the counts, the tool to use) go to that agent only,
 * as a hidden signed event next to the message. Its turn reads the message as the line followed by the brief, wherever
 * that turn sees it, the way an automation's request reads.
 */

import { and, eq, exists, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { attachments, events, messages } from '../db/schema/index';
import { financeMessage } from '../runtime/finance-mark';

export const AGENT_BRIEF_EVENT = 'message.agent_brief';

const PromptOptions = z.object({
  projectId: z.string(),
  connectionId: z.string(),
  merge: z.boolean(),
  goOn: z.boolean(),
  /**
   * The prompt's words as a project takes them while software development is on: what the person wrote and chose,
   * without the lines only a single T3 Code job needs (merging, going on). Absent from a message from before it.
   */
  words: z.string().optional(),
});
export type PromptOptions = z.infer<typeof PromptOptions>;

/**
 * A brief is for the agent's next turn: short enough not to crowd its prompt, long enough for a person's saved prompt
 * (3000 characters) with what to do with it.
 */
export const BRIEF_MAX = 6000;

/** Records `brief` for `agentId` on the message just posted; never shown to people (no event text). */
export async function briefAgent(
  ctx: ApplyContext,
  p: { messageId: string; agentId: string; brief: string; prompt?: PromptOptions },
): Promise<void> {
  const brief = p.brief.trim().slice(0, BRIEF_MAX);
  if (!brief) return;
  await ctx.emit({
    type: AGENT_BRIEF_EVENT,
    kind: 'System',
    text: null,
    where: null,
    aboutId: p.agentId,
    payload: { messageId: p.messageId, agentId: p.agentId, brief, ...(p.prompt ? { prompt: p.prompt } : {}) },
  });
}

/**
 * The type as a literal, not a parameter: a prepared statement's generic plan could not match the partial index's
 * `type = 'message.agent_brief'` against a parameter.
 */
const isBriefEvent = () => sql`${events.type} = 'message.agent_brief'`;

/**
 * The brief Whombat gave `agentId` with `messageId`; null when there is none. Looked up by the message id
 * (`events_agent_brief_idx`), so it reads one row however long the agent's history is.
 */
async function briefEvent(db: Pick<Db, 'select'>, burrowId: string, messageId: string, agentId: string) {
  const [row] = await db
    .select({ payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.burrowId, burrowId),
        isBriefEvent(),
        sql`(${events.payload}->>'messageId') = ${messageId}`,
        eq(events.aboutId, agentId),
      ),
    )
    .limit(1);
  const brief =
    (row?.payload as { brief?: unknown; agentId?: unknown; prompt?: unknown } | undefined) ?? undefined;
  return brief?.agentId === agentId && typeof brief.brief === 'string'
    ? { brief: brief.brief, prompt: brief.prompt }
    : null;
}

export async function agentBriefOf(...args: Parameters<typeof briefEvent>) {
  return (await briefEvent(...args))?.brief ?? null;
}

/** Only an option recorded with the person's action can authorize an automatic merge. */
export async function promptOptionsOf(...args: Parameters<typeof briefEvent>) {
  const event = await briefEvent(...args);
  return PromptOptions.safeParse(event?.prompt).data ?? null;
}

/** Which of `messageIds` came with a brief for `agentId`. */
export async function briefedMessages(
  db: Db | Tx,
  burrowId: string,
  agentId: string,
  messageIds: readonly string[],
): Promise<Set<string>> {
  if (messageIds.length === 0) return new Set();
  const rows = await db
    .select({
      messageId: sql<string>`${events.payload}->>'messageId'`,
      agentId: sql<string>`${events.payload}->>'agentId'`,
    })
    .from(events)
    .where(
      and(
        eq(events.burrowId, burrowId),
        isBriefEvent(),
        inArray(sql`(${events.payload}->>'messageId')`, [...messageIds]),
        eq(events.aboutId, agentId),
      ),
    );
  return new Set(rows.flatMap((r) => (r.agentId === agentId ? [r.messageId] : [])));
}

/**
 * The messages only a turn of their own reads in full: those Whombat posted with a brief for this agent, and a Feedback
 * handoff, whose report and assessment come with the turn it starts. Joined to a turn for another message they would
 * reach the agent as their one plain line.
 *
 * `joining` is the running turn they would join, when they would join one. One without Finance in view (its mark,
 * which is what its engine was told) never takes in a Finance message or a message with a Finance file: such a turn
 * runs with every tool, so the owner's note under a Finance card waits for a turn of its own, which has Finance in
 * view from its start. A queued turn needs no such cut: what it reads is decided when it is claimed.
 */
export async function ownTurnMessages(
  db: Db | Tx,
  burrowId: string,
  agentId: string,
  rows: readonly { id: string; provenance: string | null }[],
  joining?: { finance: boolean },
): Promise<Set<string>> {
  const ids = rows.map((r) => r.id);
  const [briefed, finance] = await Promise.all([
    briefedMessages(db, burrowId, agentId, ids),
    joining && !joining.finance ? financeHeldBy(db, ids) : Promise.resolve(new Set<string>()),
  ]);
  return new Set(
    rows.flatMap((r) =>
      r.provenance === 'feedback_handoff' || briefed.has(r.id) || finance.has(r.id) ? [r.id] : [],
    ),
  );
}

/** Which of these messages are a Finance answer or card, or carry a file with the Finance mark. */
async function financeHeldBy(db: Db | Tx, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const withFinanceFile = exists(
    db
      .select({ one: sql`1` })
      .from(attachments)
      .where(and(eq(attachments.messageId, messages.id), eq(attachments.finance, true))),
  );
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(inArray(messages.id, [...ids]), or(financeMessage, withFinanceFile)));
  return new Set(rows.map((r) => r.id));
}

/** Whether `messageId` is one only a turn of its own reads in full (`ownTurnMessages`). */
export async function turnOfItsOwn(
  db: Db | Tx,
  burrowId: string,
  agentId: string,
  messageId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: messages.id, provenance: messages.provenance })
    .from(messages)
    .where(eq(messages.id, messageId));
  return (await ownTurnMessages(db, burrowId, agentId, rows)).has(messageId);
}

/** The message as the agent reads it: the visible line, then its brief. */
export function withBrief(text: string, brief: string): string {
  return `${text}\n\n${brief}`;
}
