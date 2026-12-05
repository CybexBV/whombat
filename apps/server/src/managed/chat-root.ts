/**
 * Read-only chat thread inspection for the runtime's root socket (`GET /chat/threads/<msgId>`): returns one thread's
 * messages, dispatches, T3 Code watches, councils and linked project/plan/launches without touching Postgres by hand
 * (`docs/decisions/remote-help.md`). Only root reaches the socket (0600); never writes and never logs message content.
 */
import { asc, desc, eq, or } from 'drizzle-orm';
import {
  conversations,
  councils,
  dispatches,
  messages,
  plans,
  principals,
  projectLaunches,
  projects,
  t3Watches,
} from '../db/schema/index';
import type { Services } from '../services';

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
  const [[conversation], threadMessages, threadDispatches, [project], watches, threadCouncils] =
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
      services.db
        .select({
          id: projects.id,
          title: projects.title,
          planId: projects.planId,
          repo: projects.repo,
          t3ProjectId: projects.t3ProjectId,
          connectionId: projects.connectionId,
          state: projects.state,
          pausedWhy: projects.pausedWhy,
          pausedFrom: projects.pausedFrom,
          brief: projects.brief,
          fingerprint: projects.fingerprint,
          approval: projects.approval,
          ask: projects.ask,
          sensitive: projects.sensitive,
          milestones: projects.milestones,
          decisions: projects.decisions,
          questions: projects.questions,
          nudges: projects.nudges,
          day: projects.day,
          createdAt: projects.createdAt,
          updatedAt: projects.updatedAt,
          endedAt: projects.endedAt,
        })
        .from(projects)
        .where(eq(projects.threadRootId, rootId))
        .orderBy(desc(projects.createdAt))
        .limit(1),
      services.db
        .select({
          threadId: t3Watches.threadId,
          title: t3Watches.title,
          state: t3Watches.state,
          status: t3Watches.status,
          program: t3Watches.program,
          councilId: t3Watches.councilId,
          armedAt: t3Watches.armedAt,
          runStartedAt: t3Watches.runStartedAt,
          runEndedAt: t3Watches.runEndedAt,
          resultMessageId: t3Watches.resultMessageId,
          finishLine: t3Watches.finishLine,
          finish: t3Watches.finish,
        })
        .from(t3Watches)
        .where(eq(t3Watches.threadRootId, rootId))
        .orderBy(asc(t3Watches.armedAt)),
      services.db
        .select({
          id: councils.id,
          title: councils.title,
          stage: councils.stage,
          state: councils.state,
          outcome: councils.outcome,
          createdAt: councils.createdAt,
          updatedAt: councils.updatedAt,
          endedAt: councils.endedAt,
        })
        .from(councils)
        .where(eq(councils.threadRootId, rootId))
        .orderBy(asc(councils.createdAt)),
    ]);

  let plan = null;
  let launches: unknown[] = [];
  if (project) {
    const [[planRow], launchRows] = await Promise.all([
      project.planId
        ? services.db.select().from(plans).where(eq(plans.id, project.planId)).limit(1)
        : Promise.resolve([undefined]),
      services.db
        .select({
          requestId: projectLaunches.requestId,
          milestoneId: projectLaunches.milestoneId,
          stage: projectLaunches.stage,
          attempt: projectLaunches.attempt,
          kind: projectLaunches.kind,
          state: projectLaunches.state,
          threadId: projectLaunches.threadId,
          sentAt: projectLaunches.sentAt,
          answeredAt: projectLaunches.answeredAt,
          endedAt: projectLaunches.endedAt,
          call: projectLaunches.call,
        })
        .from(projectLaunches)
        .where(eq(projectLaunches.projectId, project.id))
        .orderBy(asc(projectLaunches.sentAt)),
    ]);
    plan = planRow ?? null;
    launches = launchRows.map((l) => ({
      requestId: l.requestId,
      milestoneId: l.milestoneId,
      stage: l.stage,
      attempt: l.attempt,
      kind: l.kind,
      state: l.state,
      threadId: l.threadId,
      sentAt: l.sentAt,
      answeredAt: l.answeredAt,
      endedAt: l.endedAt,
      title: typeof l.call.title === 'string' ? l.call.title : null,
      modelSelection: l.call.modelSelection ?? null,
    }));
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
    project: project ? { ...project, plan, launches } : null,
    t3Watches: watches,
    councils: threadCouncils,
  });
}
