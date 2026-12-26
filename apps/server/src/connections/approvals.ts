/**
 * `connection_call` approvals (docs/decisions/connections-catalog.md CX-21, contracts CT-271).
 *
 * - **Who sees what was asked.** The action names the connection and the tool, never the arguments: they stay sealed in
 *   the deferred command. `Approval.connection` (label, entry and an arguments preview) is filled on reads and realtime
 *   frames for the owner, who decides it, and the agent that asked; nobody else, so a member the owner invited sees the
 *   plain card in a channel.
 * - **What a yes runs.** The deferred `call_connection_tool` command, once (the engine prefers it); the executor
 *   registered for the type only refuses an approval that has none (nothing else may carry this action).
 */
import type { Approval, ApprovalConnectionDetail, Message } from '@whombat/core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { ExecutionReconciler, Executor } from '../approvals/engine';
import type { Db, Tx } from '../db/client';
import { approvals, catalogConnections, events, principals } from '../db/schema/index';
import type { ImpactTarget } from '../infrastructure/impact';
import type { Services } from '../services';
import { callArgsAad } from './call';

/** The preview's length (`ApprovalConnectionDetail.argumentsPreview`). */
const PREVIEW_MAX = 1000;

/** Card reads with only a database handle need the box’s key custody and live infrastructure. */
const servicesByDb = new WeakMap<object, Services>();

/** Lets reads on this server's database open argument previews. Called when the services are made. */
export function registerConnectionApprovalReads(services: Services): void {
  servicesByDb.set(services.db, services);
}

/** The arguments as deciders read them: compact JSON, cut at 1 000 characters. */
export function argumentsPreview(args: unknown): string {
  const text = JSON.stringify(args ?? {});
  return text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX - 1)}…` : text;
}

/** Connection calls and the custom cards of direct automation steps can have a private preview. */
export function hasApprovalDetail(a: Approval): boolean {
  return (
    a.action.type === 'connection_call' ||
    (a.state === 'pending' && a.action.type === 'custom' && typeof a.action.params.data.runId === 'string')
  );
}

/** The owner's card shows a live reading. Notifications and the desk only need the existing preview. */
async function approvalDetails(
  db: Db | Tx,
  ids: string[],
  viewerId: string | null,
  mode: 'card' | 'inbox' | 'preview',
) {
  const details = new Map<string, ApprovalConnectionDetail>();
  const empty = { details, impact: new Map<string, string[]>() };
  if (!viewerId || !ids.length) return empty;
  const rows = await db.select().from(approvals).where(inArray(approvals.id, ids));
  const connectionIds = [
    ...new Set(
      rows.flatMap((r) => (r.action.type === 'connection_call' ? [r.action.params.connectionId] : [])),
    ),
  ];
  const connections = !connectionIds.length
    ? []
    : await db
        .select({
          id: catalogConnections.id,
          label: catalogConnections.label,
          catalogId: catalogConnections.catalogId,
          burrowId: catalogConnections.burrowId,
        })
        .from(catalogConnections)
        .where(inArray(catalogConnections.id, connectionIds));
  const [viewer] = await db
    .select({
      id: principals.id,
      kind: principals.kind,
      burrowId: principals.burrowId,
      memberAccess: principals.memberAccess,
      memberRemovedAt: principals.memberRemovedAt,
    })
    .from(principals)
    .where(inArray(principals.id, [viewerId]));
  // Only the owner decides (a member never answers a card), so only a person nobody invited reads the arguments; anyone
  // the owner invited, removed or not, doesn't.
  const owner = viewer?.kind === 'person' && viewer.memberAccess === null && viewer.memberRemovedAt === null;
  const services = servicesByDb.get(db);
  const custody = services?.custody;
  // A signed service read can itself need the approval module. Load live readers only when
  // rendering the owner's pending card, outside the connection's own initialization.
  const readings =
    mode !== 'preview' && owner && services && rows.some((r) => r.state === 'pending')
      ? await import('../infrastructure/approval-impact')
      : null;
  const targets = new Map<string, ImpactTarget>();
  const automationIds: string[] = [];
  for (const row of rows) {
    const check = readings && viewer?.burrowId === row.burrowId && row.state === 'pending';
    if (row.action.type !== 'connection_call') {
      if (check && row.command?.name === 'automation.continue_step') automationIds.push(row.id);
      continue;
    }
    const connection = connections.find(
      (c) => c.id === (row.action as { params: { connectionId: string } }).params.connectionId,
    );
    if (!connection || connection.burrowId !== row.burrowId) continue;
    // The owner decides it, the agent asked it (one-person.md OP-S53): nobody else reads the arguments.
    const allowed = viewerId === row.requesterId || (owner && viewer?.burrowId === connection.burrowId);
    if (!allowed) continue;
    let preview: string | null = null;
    const input = row.command?.input as { callId?: unknown; argsEnc?: unknown } | undefined;
    if (custody && typeof input?.callId === 'string' && typeof input.argsEnc === 'string') {
      try {
        const args: unknown = JSON.parse(custody.open(callArgsAad(input.callId), input.argsEnc));
        if (mode !== 'inbox') preview = argumentsPreview(args);
        if (check && row.command?.name === 'call_connection_tool') {
          const target = readings.impactTarget(
            connection.catalogId,
            connection.id,
            row.action.params.tool,
            args,
          );
          if (target) targets.set(row.id, target);
        }
      } catch {
        preview = null;
      }
    }
    if (mode !== 'inbox')
      details.set(row.id, {
        label: connection.label,
        catalogId: connection.catalogId,
        argumentsPreview: preview,
      });
  }
  if (!readings || !services || !owner || (!targets.size && !automationIds.length)) return empty;
  const impact = await readings
    .approvalImpacts(services, viewer.burrowId, viewerId, targets, automationIds)
    .catch(() => empty.impact);
  return { details, impact };
}

/** The Inbox's short card has no argument preview. Keep its extra lines under the same owner check. */
export async function inboxImpact(db: Db, ids: string[], viewerId: string) {
  return (await approvalDetails(db, ids, viewerId, 'inbox')).impact;
}

/** The approvals as `viewerId` may see them. Never change the stored card or a shared realtime frame. */
export async function withApprovalConnectionDetail<A extends Approval>(
  db: Db | Tx,
  list: A[],
  viewerId: string | null,
  mode: 'card' | 'preview' = 'card',
): Promise<A[]> {
  const ids = list.filter(hasApprovalDetail).map((a) => a.id);
  const { details, impact } = await approvalDetails(db, ids, viewerId, mode);
  if (!details.size && !impact.size) return list;
  return list.map((a) => {
    const connection = details.get(a.id);
    const lines = a.state === 'pending' && impact.get(a.id);
    return connection || lines
      ? {
          ...a,
          ...(connection ? { connection } : {}),
          ...(lines ? { whatHappens: [...a.whatHappens, ...lines] } : {}),
        }
      : a;
  });
}

/** Messages as `viewerId` may see them. */
export async function withMessageConnectionDetail(
  db: Db | Tx,
  messages: Message[],
  viewerId: string | null,
): Promise<Message[]> {
  const cards = messages.flatMap((m) => (m.card?.kind === 'approval' ? [m.card.approval] : []));
  if (!cards.length) return messages;
  const shown = await withApprovalConnectionDetail(db, cards, viewerId);
  if (shown === cards) return messages;
  const byId = new Map(shown.map((a) => [a.id, a]));
  return messages.map((m) => {
    const approval = m.card?.kind === 'approval' ? byId.get(m.card.approval.id) : undefined;
    return approval ? { ...m, card: { kind: 'approval' as const, approval } } : m;
  });
}

/**
 * The `connection_call` executor: a yes runs the deferred call (the engine runs the command it holds, never this). An
 * approval without one carries nothing to run, and says so instead of claiming it ran (EA-03).
 */
export const connectionCallExecutor: Executor = async (approval) => {
  if (approval.action.type !== 'connection_call') throw new Error('Not a connection_call approval.');
  return {
    ok: false,
    error: 'nothing was called: the request it was asked for is gone. Ask the agent to try again.',
  };
};

/**
 * After a crash, what happened to an approved call, from its own records: with no `connection.tool_called` the call's
 * commit never happened, so it never ran and runs once now; a `connection.tool_finished` that worked is done; anything
 * between may have reached the service and is never sent again (the approval says it is uncertain).
 */
export const connectionCallReconciler =
  (db: Db): ExecutionReconciler =>
  async (_approval, row) => {
    const callId = row.command?.input.callId;
    if (typeof callId !== 'string') return 'unknown';
    const found = await db
      .select({ type: events.type, payload: events.payload })
      .from(events)
      .where(
        and(
          // Both are the agent's own events (the actor index finds them).
          eq(events.burrowId, row.burrowId),
          eq(events.actorId, row.requesterId),
          inArray(events.type, ['connection.tool_called', 'connection.tool_finished']),
          sql`${events.payload}->>'callId' = ${callId}`,
        ),
      );
    if (!found.some((e) => e.type === 'connection.tool_called')) return 'not_done';
    const finished = found.find((e) => e.type === 'connection.tool_finished');
    return finished?.payload.outcome === 'done' ? 'done' : 'unknown';
  };
