/**
 * An agent's ask, read or answered as the owner on the runtime's root socket (`docs/decisions/remote-help.md`):
 *
 *   GET  /chat/approvals/<apr_…>   the ask: its number, state, title and when it was decided
 *   POST /chat/approvals/<apr_…>   `{decision: "approve" | "decline"}`: the owner's “Yes, now” or “No”, nothing else
 *
 * The answer goes through the commit pipeline as the owner, exactly as their tap on the card would, so it lands in the
 * thread, wakes the agent and shows in the record like one given in the app. Support answers only when the owner asked
 * it to. A yes for later, or a lasting yes, stays the owner's own.
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { decideApproval } from '../commands/approvals';
import { approvals } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { ApiError } from '../lib/errors';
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

const APPROVAL_ID_RE = /^apr_[A-Za-z0-9_-]{1,64}$/;

const DecisionBody = z.object({ decision: z.enum(['approve', 'decline']) }).strict();

/** Answers `/chat/approvals/<id>`: `rest` is what follows `approvals`. */
export async function approvalRootAnswer(
  services: Services,
  method: string,
  rest: readonly string[],
  body: unknown,
): Promise<RootAnswer> {
  if (rest.length !== 1) return problem(404, 'not_found', 'No such path.');
  let id: string;
  try {
    id = decodeURIComponent(rest[0] ?? '');
  } catch {
    return problem(400, 'bad_request', 'That isn’t an approval id.');
  }
  if (!APPROVAL_ID_RE.test(id)) return problem(400, 'bad_request', 'That isn’t an approval id.');
  const row = await approvalRow(services, id);
  if (!row) return problem(404, 'not_found', 'There is no such ask.');
  if (method === 'GET') return ok(shown(row));
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');

  const parsed = DecisionBody.safeParse(body);
  if (!parsed.success)
    return problem(400, 'bad_request', 'Send {"decision": "approve"} or {"decision": "decline"}.');
  const owner = await thePerson(services.db, row.burrowId);
  if (!owner) return problem(404, 'not_found', 'This burrow has no owner.');
  try {
    const res = await services.pipeline.commit(
      decideApproval,
      { number: row.number, decision: parsed.data.decision },
      { burrowId: row.burrowId, actorId: owner.id },
    );
    if (res.status !== 'ok') return problem(409, res.status, 'The answer wasn’t saved.');
  } catch (err) {
    if (err instanceof ApiError && err.code === 'conflict')
      return problem(409, 'decided', 'This was already decided.');
    if (err instanceof ApiError) return problem(err.status, err.code, err.message);
    throw err;
  }
  services.log.info(
    { approvalId: row.id, number: row.number, decision: parsed.data.decision },
    'root socket: answered an ask as the owner',
  );
  const after = await approvalRow(services, id);
  return ok(after ? shown(after) : shown(row));
}

async function approvalRow(services: Services, id: string) {
  const [row] = await services.db.select().from(approvals).where(eq(approvals.id, id)).limit(1);
  return row ?? null;
}

function shown(row: typeof approvals.$inferSelect) {
  return {
    id: row.id,
    number: row.number,
    state: row.state,
    title: row.title,
    conversationId: row.conversationId,
    messageId: row.messageId,
    decidedAt: row.decidedAt,
  };
}
