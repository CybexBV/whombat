/**
 * Waking an agent without a message (a turn nobody typed): the person's yes or no to a Vault ask (vault.md VT-32) and
 * their yes to what the agent asked for (docs/decisions/essentials-agents.md EA-07, trigger `approval_granted`).
 */
import { ALSO_APPROVED_MAX, type ChatRuntime, type DispatchTrigger, newId, quietTurn } from '@whombat/core';
import { and, eq, inArray, isNull, notInArray, or, type SQL, sql } from 'drizzle-orm';
import { isChannel } from '../chats/rooms';
import { dispatchRuntimeFor } from '../chats/thread-runtime';
import type { ApplyContext } from '../commit/types';
import { councilCardMessageIds } from '../council/reads';
import type { Db, Tx } from '../db/client';
import { approvals, dispatches, messages, runs } from '../db/schema/index';
import { newTurnFromDesk, storedOrigin } from '../desk/origin';
import { type ConversationRow, loadConversationRow } from '../read/conversations';
import { accountInBurrow, loadPrincipalRow } from '../read/principals';
import { publishDispatch } from '../runtime/activity';
import { askedOf } from './dispatch';
import { standingCaps, standingIn, standingWakes } from './people-on-whombat';

/** Who asked for a turn (`dispatches.asked_by_id`) and whether every change it makes waits for the owner. */
export interface Asked {
  askedById: string | null;
  capped: boolean;
}

/** Nobody recorded as asking, nothing capped: the owner's own turns outside a channel. */
export const NOT_ASKED: Asked = { askedById: null, capped: false };

/**
 * The one rule for whether a person's own act wakes the assistant, and as whose turn: posting, editing a message to
 * name it, asking for more detail. Outside a channel as it always did (only the owner reaches those rooms). In a
 * channel only the owner and a member who may ask or work wake it, the turn recorded as theirs and capped for one who
 * may only ask. Null: it wakes nothing (a member who may only talk, someone no longer on the Whombat).
 */
export async function personWake(
  tx: Db | Tx,
  burrowId: string,
  conversation: Pick<ConversationRow, 'kind'>,
  personId: string,
): Promise<Asked | null> {
  if (!isChannel(conversation)) return NOT_ASKED;
  const standing = await standingIn(tx, burrowId, personId);
  if (!standingWakes(standing)) return null;
  return { askedById: personId, capped: standingCaps(standing) };
}

/** Two askings together: capped when either is, asked by the capped one's asker first. */
export function joinAsked(a: Asked, b: Asked): Asked {
  const lead = b.capped && !a.capped ? b : a;
  const other = lead === a ? b : a;
  return { askedById: lead.askedById ?? other.askedById, capped: a.capped || b.capped };
}

/**
 * Who asked for what a later turn carries on, read from where it came from: the turn that asked for an approval, that
 * started a run, that posted a message (a card), or the turn itself. Capped when any of them was, so a chain a member
 * who may only ask started stays capped whatever wakes it next.
 */
export async function askedFrom(db: Db | Tx, from: AskedSources): Promise<Asked> {
  return (await askedOfTurns(db, from)) ?? NOT_ASKED;
}

/** Where `askedFrom` reads who asked. */
export interface AskedSources {
  approvalId?: string | null;
  runId?: string | null;
  messageId?: string | null;
  /** A council: the cards it posted (a checklist that carries out its plan reads them too). */
  councilId?: string | null;
  dispatchId?: string | null;
}

/** `askedFrom`, or null when none of its sources names a turn (an older card, a row without one). */
export async function askedOfTurns(db: Db | Tx, from: AskedSources): Promise<Asked | null> {
  const ids = new Set<string>();
  if (from.dispatchId) ids.add(from.dispatchId);
  if (from.approvalId) {
    const [row] = await db
      .select({ id: approvals.createdByDispatchId })
      .from(approvals)
      .where(eq(approvals.id, from.approvalId));
    if (row?.id) ids.add(row.id);
  }
  if (from.runId) {
    const [row] = await db.select({ id: runs.dispatchId }).from(runs).where(eq(runs.id, from.runId));
    if (row?.id) ids.add(row.id);
  }
  const cards = [from.messageId];
  if (from.councilId) cards.push(...(await councilCardMessageIds(db, from.councilId)));
  const messageIds = cards.filter((id): id is string => !!id);
  if (messageIds.length) {
    const rows = await db
      .select({ id: messages.dispatchId })
      .from(messages)
      .where(inArray(messages.id, messageIds));
    for (const row of rows) if (row.id) ids.add(row.id);
  }
  if (!ids.size) return null;
  const rows = await db
    .select({ askedById: dispatches.askedById, capped: dispatches.capped })
    .from(dispatches)
    .where(inArray(dispatches.id, [...ids]));
  return rows.reduce<Asked>(joinAsked, NOT_ASKED);
}

export interface QuietWake {
  agentId: string;
  conversationId: string;
  threadRootId: string | null;
  /** The person the turn is for (an account); null: nobody. */
  person: string | null;
  trigger: DispatchTrigger;
  /**
   * A queued reply turn for the same agent, conversation, thread and person takes the wake over (else a new one is
   * queued).
   */
  coalesce: boolean;
  /** Its own turn: no queued turn takes it over (a person's Undo of a reported change, home-redesign.md HR-03). */
  own?: boolean;
  /** The approval the turn carries on after (EA-07): stored on the dispatch, its context gets `grantedApproval`. */
  approvalId?: string | null;
  /**
   * The approval is a plain yes the agent acts on itself (a `custom` ask with nothing run for it and no result kept):
   * it may join a queued turn carrying another such approval, so yeses given together wake the agent once. Approvals
   * with handling of their own (a push, a call's result) keep a turn each.
   */
  together?: boolean;
  /**
   * A live run the turn carries on (vault-asks.md VA-03): a run turn of it (mode `run`, with the run's checkout), which
   * only a queued turn of the same run takes over.
   */
  runId?: string | null;
  /** A job's private output and the turn it carries on. */
  jobNotices?: NonNullable<typeof dispatches.$inferSelect.jobNotices>;
  /** The message the new turn is about. A queued turn taking it over keeps its own. */
  messageId?: string | null;
  /**
   * A card the wake carries on after without being given it (a no to it): only where the turn came from goes with it
   * (`desk/origin.ts`), never the card itself (`approvalId`).
   */
  carriesOnApprovalId?: string | null;
  /** Automatic background work (Looks and care plans): uses the agent's background model when one is set. */
  background?: boolean;
  /** Explicit runtime chosen for this turn (e.g. a business's picked model for `finance_read`). */
  runtime?: ChatRuntime | null;
  /**
   * What the wake carries on, when the caller knows it (`askedFrom`): a capped origin keeps the new turn capped. The
   * approval, the run and the scope it is queued in count as well.
   */
  asked?: Asked;
}

/**
 * Whether the wake carries on a capped turn, and who asked for it: the scope it is queued in, the turn that asked for
 * the approval it carries on after, the turn that started its run, and what the caller says. A yes to one change opens
 * nothing else.
 */
async function wakeAsked(tx: ApplyContext['tx'], args: QuietWake): Promise<Asked> {
  const fromScope = askedOf({});
  const origin = await askedFrom(tx, { approvalId: args.approvalId, runId: args.runId });
  return [origin, args.asked ?? NOT_ASKED].reduce(joinAsked, fromScope);
}

/**
 * Wakes an agent in a conversation for a person without a message (VT-32, EA-07): a queued dispatch for the same agent,
 * conversation, thread and person takes it over when `coalesce` (else a new one is queued); one in another thread never
 * does, as that thread's turn may run beside this one's (hermes-native.md HN-T04). An approval joins such a turn only as
 * `approvalJoins` allows; a plain yes joining one carrying another is kept among its `also_approval_ids`. Null when it
 * can't be woken there (not a conversation of the burrow).
 */
export async function wakeQuietly(
  ctx: ApplyContext,
  args: QuietWake,
): Promise<{ dispatchId: string; created: boolean } | null> {
  const { tx } = ctx;
  const agent = await loadPrincipalRow(tx, args.agentId);
  // A turn for an account without a person here is nobody's (one-person.md OP-S08).
  if (agent?.kind !== 'agent') return null;
  if (args.person && !(await accountInBurrow(tx, ctx.burrow.id, args.person))) return null;
  const room = await loadConversationRow(tx, args.conversationId);
  if (!room || room.burrowId !== ctx.burrow.id) return null;
  const asked = await wakeAsked(tx, args);
  // Whether the wake came from the desk (an answer given there, or a card a desk turn asked), kept on the dispatch.
  const origin = await newTurnFromDesk(tx, {
    messageId: args.messageId,
    dispatchIds: [args.jobNotices?.fromDispatchId],
    approvalId: args.approvalId ?? args.carriesOnApprovalId ?? null,
    runId: args.runId,
  });
  const fromDesk = storedOrigin(origin);
  const [queued] = args.own
    ? []
    : await tx
        .select({
          id: dispatches.id,
          approvalId: dispatches.approvalId,
          alsoApprovalIds: dispatches.alsoApprovalIds,
        })
        .from(dispatches)
        .where(
          and(
            eq(dispatches.agentId, agent.id),
            eq(dispatches.conversationId, args.conversationId),
            eq(dispatches.state, 'queued'),
            args.runId
              ? and(eq(dispatches.mode, 'run'), eq(dispatches.runId, args.runId))
              : eq(dispatches.mode, 'reply'),
            args.coalesce
              ? notInArray(dispatches.trigger, ['expand', 'approval_declined', 'notify', 'schedule'])
              : eq(dispatches.trigger, args.trigger),
            args.person
              ? eq(dispatches.onBehalfOfAccountId, args.person)
              : isNull(dispatches.onBehalfOfAccountId),
            args.threadRootId
              ? eq(dispatches.threadRootId, args.threadRootId)
              : isNull(dispatches.threadRootId),
            // A turn waiting for a usage limit's reset is its own (resourceful-agents.md RA-DS12): the wake gets a turn
            // now, instead of waiting for the reset or going with that turn when a newer one supersedes it.
            isNull(dispatches.requeuedFor),
            // A capped wake never joins an uncapped turn, nor the other way round, nor a turn someone else asked for:
            // who asked decides what the turn may do and whether it still runs.
            eq(dispatches.capped, asked.capped),
            asked.askedById ? eq(dispatches.askedById, asked.askedById) : isNull(dispatches.askedById),
            // A wake from the desk never joins a turn from the phone, nor the other way round (desk/origin.ts).
            origin === null ? sql`false` : eq(dispatches.fromDesk, origin),
            args.approvalId ? approvalJoins(args.approvalId, args.together === true) : undefined,
          ),
        )
        .orderBy(dispatches.createdAt)
        .limit(1);
  if (queued) {
    if (args.approvalId && !queued.approvalId)
      await tx.update(dispatches).set({ approvalId: args.approvalId }).where(eq(dispatches.id, queued.id));
    else if (
      args.approvalId &&
      queued.approvalId !== args.approvalId &&
      !queued.alsoApprovalIds.includes(args.approvalId)
    )
      await tx
        .update(dispatches)
        .set({ alsoApprovalIds: sql`array_append(${dispatches.alsoApprovalIds}, ${args.approvalId})` })
        .where(eq(dispatches.id, queued.id));
    return { dispatchId: queued.id, created: false };
  }
  const id = newId('dispatch');
  const [inserted] = await tx
    .insert(dispatches)
    .values({
      id,
      burrowId: ctx.burrow.id,
      agentId: agent.id,
      trigger: args.trigger,
      mode: args.runId ? 'run' : 'reply',
      conversationId: args.conversationId,
      messageId: args.messageId ?? null,
      jobNotices: args.jobNotices ?? null,
      threadRootId: args.threadRootId,
      runId: args.runId ?? null,
      state: 'queued',
      onBehalfOfAccountId: args.person,
      askedById: asked.askedById,
      capped: asked.capped,
      fromDesk,
      approvalId: args.approvalId ?? null,
      // A Finance document read holds the owner's books from its first moment: failure records, activity and logs keep
      // kinds and counts only, and the session it ran in goes with it.
      ...(args.trigger === 'finance_read' ? { finance: true } : {}),
      // A wake in a thread of the person's Chat runs on the thread's choice (chat-runtime.md CR-02, CR-S04),
      // unless the caller pinned an explicit runtime (such as Finance AI reading's per-business model).
      runtime:
        args.runtime !== undefined
          ? args.runtime
          : await dispatchRuntimeFor(tx, {
              agent,
              conversation: room,
              threadRootId: args.threadRootId,
              trigger: args.trigger,
              background: args.background,
            }),
      createdAt: ctx.now,
    })
    .returning();
  if (inserted) publishDispatch(ctx, inserted);
  await ctx.append(ctx.actor.id, {
    type: 'dispatch.created',
    kind: 'System',
    text: null,
    where: null,
    aboutId: agent.id,
    payload: {
      dispatchId: id,
      agentId: agent.id,
      trigger: args.trigger,
      mode: args.runId ? 'run' : 'reply',
      messageId: args.messageId ?? null,
      ...(args.approvalId ? { approvalId: args.approvalId } : {}),
    },
    createdAt: ctx.at,
  });
  const services = ctx.services;
  ctx.after(async () => {
    // A Looks ahead check is quiet: nothing shows it at work, as nothing may come of it (looks-ahead.md).
    if (!quietTurn(args.trigger))
      services.typing.start(
        { conversationId: args.conversationId, threadRootId: args.threadRootId, principalId: agent.id },
        id,
      );
    services.runtime.wake();
  });
  return { dispatchId: id, created: true };
}

/**
 * Which queued turn an approval's wake may join: one carrying on after no approval or after this one. A plain yes
 * (`together`) also joins one carrying on after another `custom` ask, up to as many as a turn's context holds, so
 * yeses given together wake the agent once. A turn carrying an approval with handling of its own (a push, a merge, a
 * call's result) stays that approval's alone, and such an approval gets a turn of its own.
 */
function approvalJoins(approvalId: string, together: boolean): SQL | undefined {
  const own = or(
    isNull(dispatches.approvalId),
    eq(dispatches.approvalId, approvalId),
    sql`${approvalId} = any(${dispatches.alsoApprovalIds})`,
  );
  if (!together) return own;
  return or(
    own,
    and(
      sql`cardinality(${dispatches.alsoApprovalIds}) < ${ALSO_APPROVED_MAX}`,
      sql`exists (select 1 from ${approvals} where ${approvals.id} = ${dispatches.approvalId} and ${approvals.action}->>'type' = 'custom' and ${approvals.command} is null and ${approvals.resultEnc} is null)`,
    ),
  );
}

/**
 * A live turn of the agent already carrying on after this approval, as its own or among the yeses it took with it
 * (EA-07: never a second wake for it).
 */
export async function liveTurnForApproval(
  ctx: Pick<ApplyContext, 'tx'>,
  approvalId: string,
  agentId: string,
) {
  const [row] = await ctx.tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        or(eq(dispatches.approvalId, approvalId), sql`${approvalId} = any(${dispatches.alsoApprovalIds})`),
        eq(dispatches.agentId, agentId),
        inArray(dispatches.state, ['queued', 'claimed', 'running']),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}
