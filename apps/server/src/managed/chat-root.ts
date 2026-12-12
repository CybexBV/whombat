/**
 * Read-only chat thread inspection for the runtime's root socket (`GET /chat/threads/<msgId>`): returns one thread's
 * messages, dispatches, T3 Code watches, councils and linked project/plan/launches, and the project's work as the owner's
 * apps show it, without touching Postgres by hand
 * (`docs/decisions/remote-help.md`). Only root reaches the socket (0600); never writes and never logs message content.
 */
import type { ProjectWork } from '@whombat/core';
import { asc, eq, or } from 'drizzle-orm';
import { threadCouncilsForRoot } from '../council/root-reads';
import { conversations, dispatches, messages, plans, principals } from '../db/schema/index';
import { conversationProjects } from '../projects/card';
import { projectLaunchesForRoot, type RootProjectLaunch, threadProjectForRoot } from '../projects/root-reads';
import type { Services } from '../services';
import { threadWatchesForRoot } from '../t3code/root-reads';

interface RootAnswer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): RootAnswer => ({ status: 200, body });
const problem = (status: number, code: string, message: string): RootAnswer => ({
  status,
  body: { error: { code, message } },
});

const MSG_ID_RE = /^msg_[A-Za-z0-9_-]{1,64}$/;

/** Answers `GET /chat/threads/<msgId>` on the runtime's root socket. */
export async function chatRootAnswer(
  services: Services,
  method: string,
  parts: readonly string[],
): Promise<RootAnswer> {
  if (parts[0] !== 'threads' || parts.length !== 2) return problem(404, 'not_found', 'No such path.');
  if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
  const raw = decodeURIComponent(parts[1] ?? '');
  if (!MSG_ID_RE.test(raw)) return problem(400, 'bad_request', 'That isn’t a message id.');

  const [target] = await services.db
    .select({
      id: messages.id,
      burrowId: messages.burrowId,
      conversationId: messages.conversationId,
      threadRootId: messages.threadRootId,
    })
    .from(messages)
    .where(eq(messages.id, raw))
    .limit(1);
  if (!target) return problem(404, 'not_found', 'No such message.');

  const rootId = target.threadRootId ?? target.id;
  const [[conversation], threadMessages, threadDispatches, project, watches, threadCouncils] =
    await Promise.all([
      services.db
        .select({
          id: conversations.id,
          burrowId: conversations.burrowId,
          kind: conversations.kind,
          slug: conversations.slug,
          title: conversations.title,
          dmAgentId: conversations.dmAgentId,
          dmPersonId: conversations.dmPersonId,
        })
        .from(conversations)
        .where(eq(conversations.id, target.conversationId))
        .limit(1),
      services.db
        .select({
          id: messages.id,
          ord: messages.ord,
          createdAt: messages.createdAt,
          editedAt: messages.editedAt,
          deletedAt: messages.deletedAt,
          authorId: messages.authorId,
          authorName: principals.name,
          authorKind: principals.kind,
          threadRootId: messages.threadRootId,
          text: messages.text,
          card: messages.card,
          suggestions: messages.suggestions,
          more: messages.more,
          asks: messages.asks,
          ranOn: messages.ranOn,
          dispatchId: messages.dispatchId,
          movedCard: messages.movedCard,
          earlierCard: messages.earlierCard,
          jobResult: messages.jobResult,
          settledAt: messages.settledAt,
          settledHow: messages.settledHow,
        })
        .from(messages)
        .leftJoin(principals, eq(principals.id, messages.authorId))
        .where(or(eq(messages.id, rootId), eq(messages.threadRootId, rootId)))
        .orderBy(asc(messages.createdAt), asc(messages.ord)),
      services.db
        .select({
          id: dispatches.id,
          trigger: dispatches.trigger,
          mode: dispatches.mode,
          state: dispatches.state,
          engine: dispatches.engine,
          createdAt: dispatches.createdAt,
          claimedAt: dispatches.claimedAt,
          postedAt: dispatches.postedAt,
          finishedAt: dispatches.finishedAt,
          error: dispatches.error,
          failure: dispatches.failure,
          usage: dispatches.usage,
        })
        .from(dispatches)
        .where(or(eq(dispatches.threadRootId, rootId), eq(dispatches.messageId, rootId)))
        .orderBy(asc(dispatches.createdAt)),
      threadProjectForRoot(services.db, rootId),
      threadWatchesForRoot(services.db, rootId),
      threadCouncilsForRoot(services.db, rootId),
    ]);

  let plan = null;
  let launches: RootProjectLaunch[] = [];
  let work: ProjectWork | null = null;
  if (project) {
    const [[planRow], launchRows, cards] = await Promise.all([
      project.planId
        ? services.db.select().from(plans).where(eq(plans.id, project.planId)).limit(1)
        : Promise.resolve([undefined]),
      projectLaunchesForRoot(services.db, project.id),
      // The project's work as the owner's apps show it on top of the thread: what its worker is doing now.
      conversation
        ? conversationProjects(services, conversation.burrowId, conversation.id)
        : Promise.resolve([]),
    ]);
    plan = planRow ?? null;
    launches = launchRows;
    work = cards.find((c) => c.id === project.id) ?? null;
  }

  services.log.info(
    { messageId: raw, rootId, messages: threadMessages.length, hasProject: !!project },
    'root socket: read a chat thread',
  );
  return ok({
    rootId,
    targetId: raw,
    conversation: conversation ?? null,
    messages: threadMessages,
    dispatches: threadDispatches,
    project: project ? { ...project, plan, launches, work } : null,
    t3Watches: watches,
    councils: threadCouncils,
  });
}
