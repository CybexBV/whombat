/**
 * A T3 Code thread that waits for the answer to its question holds every message sent to it until the question is
 * answered, and the question stays open: the job looks stuck in both places. The agent's message to such a thread is
 * refused with what it takes to answer the question instead (docs/decisions/t3code.md).
 */
import { and, eq } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { t3Watches } from '../db/schema/index';
import type { Services } from '../services';
import { callT3, requestIdsOf, requestOf, T3Failure, type T3Request } from '../things/kinds/business/t3code';

/**
 * Why a message can't go to the thread now, with how to answer its question; null when nothing waits. In a turn a
 * member asked for, only that the owner answers it: T3 Code's question is the owner's, as on the member's card.
 */
export async function openQuestionRefusal(
  services: Services,
  connection: CatalogConnectionRow,
  args: Record<string, unknown>,
  asMember = false,
): Promise<string | null> {
  if (typeof args.threadId !== 'string') return null;
  const threadId = args.threadId;
  // Only a thread Whombat saw asking is asked again: the watcher reads every handed-over thread's questions anyway.
  const [watched] = await services.db
    .select({ threadId: t3Watches.threadId })
    .from(t3Watches)
    .where(
      and(
        eq(t3Watches.connectionId, connection.id),
        eq(t3Watches.threadId, threadId),
        eq(t3Watches.pending, 'question'),
      ),
    )
    .limit(1);
  if (!watched) return null;
  // T3 Code may have had its answer since: asked live. One that can't say lets the message through, as before.
  const ask = (a: Record<string, unknown>) =>
    callT3(services, connection, 't3_pending_request', { ...a, threadId }).catch((err: unknown) => {
      if (err instanceof T3Failure) return null;
      throw err;
    });
  const [requestId] = requestIdsOf(await ask({ action: 'list' }));
  if (!requestId) return null;
  if (asMember) return OWNERS_QUESTION;
  return openQuestionText(threadId, requestId, requestOf(await ask({ action: 'read', requestId }), threadId));
}

export const OWNERS_QUESTION =
  'Not sent: that thread waits for the owner to answer its question, and T3 Code holds every message until then. ' +
  'Tell the person the owner needs to answer it first.';

/** The refusal, for the agent: the call that answers the question and the choices it takes. */
export function openQuestionText(threadId: string, requestId: string, request: T3Request | null): string {
  const questions = (request?.questions ?? []).map((q) => {
    const choices = q.options.map((o) => JSON.stringify(o.label));
    return `- question id ${JSON.stringify(q.id)}${choices.length ? `, choices ${choices.join(', ')}${q.multiSelect ? ' (more than one may be chosen)' : ''}` : ', in the person’s own words'}: ${q.question}`;
  });
  return [
    'Not sent: that thread waits for the answer to its question, and T3 Code holds every message until it is answered.',
    `Answer it with t3_pending_request: action "respond", threadId ${JSON.stringify(threadId)}, requestId ${JSON.stringify(requestId)}, answers keyed by each question’s id with a choice’s label as the value.`,
    ...(questions.length ? questions : ['Read the question with t3_pending_request action "read" first.']),
    'Send your message after that if it still adds something.',
  ].join('\n');
}
