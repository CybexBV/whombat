/**
 * Hermes sessions per Chat thread (hermes-engine.md HE-18, HE-40, HE-S116…HE-S119). Hermes keeps the conversation; the
 * server only remembers which session a turn ran in (`dispatches.provider_session_id`, `hermes:<id>`), and from that:
 *
 * - which session a chat turn resumes: the latest of an earlier turn in the same thread (or conversation) for the same
 *   person — the session lives in that person's Hermes profile — that ended (done or stopped), unless this turn is
 *   served a tool that turn wasn't (`dispatches.served_tools`): Hermes keeps the tools a session began with, so only a
 *   fresh session sees a new one; and, for a turn a member asked for, only a session all of whose turns they asked for
 *   while they saw no more than now (`mayCarryOn`, which a retry's and a run's session pass too); and a session that
 *   held what Finance gave back, or where a turn was served Finance's tools, only by a turn served them
 *   (`financeSession`), so the owner's books stay there;
 * - what a resumed session is sent: only the messages since its last turn (`sessionSince`);
 * - which sessions to forget with an edited or deleted message, a deleted thread or Clear chats (`dropSessions`);
 * - a resumed turn's prompt cache result (PE-12), from the session's last turn's usage.
 *
 * Our own session store (`agent_sessions`, `dispatch_memory`: parts, fingerprints, idle and context limits, knowledge
 * checks) is gone; its tables stay unused until step 4 (HE-45).
 */
import { createHash } from 'node:crypto';
import { promptCacheTtlMs } from '@whombat/agent-runtime/cache';
import {
  type AgentEngine,
  conversationKeyFor,
  DEFAULT_AGENT_ENGINE,
  DIGGER_SESSION_PREFIX,
  type DispatchSession,
  type DispatchTrigger,
  FINANCE_TOOL_NAMES,
  type HermesHome,
  isDiggerSessionId,
  quietTurn,
  type SpendUsage,
} from '@whombat/core';
import {
  and,
  arrayContains,
  arrayOverlaps,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  ne,
  not,
  or,
  sql,
} from 'drizzle-orm';
import { channelsHiddenInTurn } from '../channels/access';
import type { ApplyContext } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  activities,
  dispatches,
  financeModule,
  hermesSessionDrops,
  principals,
  runs,
} from '../db/schema/index';
import { type CacheJudgement, judgeCache, type StoredUsage } from '../domain/cache-result';
import { financeServedIn } from '../finance/module';
import {
  homeOf,
  kickHermesHousekeeping,
  recordForgottenSessions,
  sessionForgotten,
} from '../hermes-home/housekeeping';
import { turnReadsAsMember } from '../members/approval-view';
import type { Services } from '../services';
import { mcpActivityCall } from './activity-mcp';
import type { DispatchRow } from './context';
import { hasOutsidersMessages } from './outsiders-view';
import { outsidersTurn } from './person';
import { turnProviderSql } from './turn-runtime';

/** How Whombat stores a Hermes session id (the runner's `HERMES_SESSION_PREFIX`). */
export const HERMES_SESSION = 'hermes:';

/** Whether a provider session id names a Hermes session. */
export function isHermesSessionId(id: string | null | undefined): boolean {
  return typeof id === 'string' && id.startsWith(HERMES_SESSION) && id.length > HERMES_SESSION.length;
}

/** Whether a provider session id carries an engine prefix (`hermes:` or `digger:`). */
export function isEngineSessionId(id: string | null | undefined): boolean {
  return isHermesSessionId(id) || isDiggerSessionId(id);
}

/** Whether a stored provider session id belongs to `engine` (engines never resume each other's sessions). */
export function sessionMatchesEngine(id: string | null | undefined, engine: AgentEngine): boolean {
  return engine === 'digger' ? isDiggerSessionId(id) : isHermesSessionId(id);
}

/**
 * Storage key for `hermes_session_drops.session_id` and `sessions.delete`:
 * Hermes sessions store bare `<id>` (matching `sessions.list`), while Digger sessions keep `digger:<id>` so they
 * never collide and the runner deletes Digger's files and drops any warm copy.
 */
export function sessionDropKey(providerSessionId: string): string | null {
  if (isHermesSessionId(providerSessionId)) return providerSessionId.slice(HERMES_SESSION.length);
  if (isDiggerSessionId(providerSessionId)) return providerSessionId;
  return null;
}

/** Converts a `hermes_session_drops.session_id` key back to the `dispatches.provider_session_id` value. */
export function providerSessionIdOfDropKey(dropKey: string): string {
  return isDiggerSessionId(dropKey) ? dropKey : `${HERMES_SESSION}${dropKey}`;
}

type Queryable = Db | Tx;

/** Whether a dispatch takes part in thread sessions: chat replies (runs and search answers keep their own). */
export function usesSessions(
  d: Pick<DispatchRow, 'mode' | 'runId' | 'search'> & { trigger?: string },
): boolean {
  // A Feedback assessment never resumes or records a session, nor does an automation's step: each is a fresh turn of
  // the agent. Nor does a Looks ahead check (looks-ahead.md): it read mail and web pages, and the person's reply in its
  // thread starts fresh from what it posted, so what those said can't steer a turn that may act. An update note only
  // writes its note.
  return (
    d.mode === 'reply' &&
    !d.runId &&
    !d.search &&
    d.trigger !== 'feedback' &&
    d.trigger !== 'automation' &&
    !(d.trigger && quietTurn(d.trigger as DispatchTrigger))
  );
}

/**
 * The same thread (or the conversation's top level), the same person's profile, and capped alike: a session a turn of
 * a member who may only ask ran in is never resumed by one that may change things, nor the other way round.
 */
function sameScope(
  d: Pick<DispatchRow, 'agentId' | 'conversationId' | 'threadRootId' | 'onBehalfOfAccountId' | 'capped'>,
) {
  return and(
    eq(dispatches.agentId, d.agentId),
    eq(dispatches.capped, d.capped),
    eq(dispatches.conversationId, d.conversationId),
    d.threadRootId ? eq(dispatches.threadRootId, d.threadRootId) : isNull(dispatches.threadRootId),
    d.onBehalfOfAccountId
      ? eq(dispatches.onBehalfOfAccountId, d.onBehalfOfAccountId)
      : isNull(dispatches.onBehalfOfAccountId),
  );
}

/** Turns whose session counts: chat replies that ended with an engine session (`hermes:` or `digger:`). */
const sessionTurn = and(
  eq(dispatches.mode, 'reply'),
  isNull(dispatches.runId),
  isNull(dispatches.search),
  sql`${dispatches.trigger} not in ('feedback', 'automation', 'ahead', 'update_note', 'finance_read')`,
  or(
    like(dispatches.providerSessionId, `${HERMES_SESSION}%`),
    like(dispatches.providerSessionId, `${DIGGER_SESSION_PREFIX}%`),
  ),
);

/**
 * The session a chat turn resumes (null: a fresh one): the latest session of an earlier turn here, for the same person,
 * that ended done or stopped, provided it belongs to the same engine. A failed turn's session isn't picked up again
 * (it may be what failed). For Hermes, a session whose last turn wasn't served every tool this turn is (`served`) is
 * not resumed because Hermes freezes tools at session start; Digger sends the current tool list on every request, so
 * a changed tool list does not force a fresh Digger session.
 */
export async function chooseSession(
  tx: Queryable,
  d: DispatchRow,
  served: readonly string[] | null,
): Promise<string | null> {
  if (!usesSessions(d) || (await startsAfresh(tx, d))) return null;
  const [last] = await tx
    .select({ session: dispatches.providerSessionId, servedTools: dispatches.servedTools })
    .from(dispatches)
    .where(
      and(
        sameScope(d),
        sessionTurn,
        ne(dispatches.id, d.id),
        inArray(dispatches.state, ['done', 'cancelled']),
        isNotNull(dispatches.finishedAt),
        // A turn that ran: one queued again and then ended before a claim keeps its session but not when it ran.
        isNotNull(dispatches.claimedAt),
      ),
    )
    .orderBy(desc(dispatches.finishedAt))
    .limit(1);
  if (!last?.session) return null;
  if (!sessionMatchesEngine(last.session, d.engine)) return null;
  // Finance's results stay in the owner's Finance turns: a session that held them goes on only in another.
  if (!servesFinance(served) && (await financeSession(tx, d, last.session))) return null;
  // What its claim recorded and what is hidden now: a channel taken from them since the claim (while its tools were
  // listed) keeps a session that read it from them too.
  const hidden = await channelsHiddenInTurn(tx, d);
  if (!(await mayCarryOn(tx, d, last.session, hidden))) return null;
  if (d.engine === 'digger') return last.session;
  return !served || servesNoMore(last.servedTools, served) ? last.session : null;
}

/**
 * `chooseSession` for a turn just claimed (`d` as it was queued), its row locked first: an edit, a delete or a restore's repair that marked it
 * meanwhile (`markTurnsAtWork`) may have forgotten the session it would choose, so it starts fresh; one that comes after
 * waits for this choice and then finds the session on the turn.
 */
export async function sessionForClaim(
  tx: Tx,
  claimed: Pick<DispatchRow, 'id' | 'attempts'>,
  d: DispatchRow,
  served: readonly string[] | null,
): Promise<string | null> {
  const [now] = await tx
    .select({ forgotten: dispatches.contextForgottenAt })
    .from(dispatches)
    .where(and(eq(dispatches.id, claimed.id), eq(dispatches.attempts, claimed.attempts)))
    .for('update');
  return now && !now.forgotten ? chooseSession(tx, d, served) : null;
}

/**
 * Where outsiders' messages are, the person's turns start afresh every time (`buildDispatchContext`): a session another
 * turn ran in (the thread's, a run's) would never reach the runner, and the turn would then leave it, deleting a session
 * its own turn still names.
 */
async function startsAfresh(
  tx: Queryable,
  d: Pick<DispatchRow, 'onBehalfOfAccountId' | 'conversationId' | 'threadRootId'>,
): Promise<boolean> {
  return !outsidersTurn(d) && (await hasOutsidersMessages(tx, d.conversationId, d.threadRootId));
}

/**
 * Whether a turn may carry on `session` (its thread's, a retry's own, a run's) given the channels hidden from it now
 * (`hidden`, as recorded at its claim): always in the owner's turns; in one a member asked for (an admin, one who sees
 * every channel, or a capped turn that can't tell who asked: it reads as a member, `turnReadsAsMember`) only when every
 * turn the session ran, this one's earlier attempts too, was asked by the same person while at least those channels
 * were hidden from them (`dispatches.hidden_channels`). Another person's turn there may have read a channel this one
 * mustn't, or an approval card in full, and theirs from before a channel was taken from them that channel: the session
 * remembers it. A turn that recorded nothing counts as having seen everything. A fresh session still gets the thread's
 * recent messages.
 */
export async function mayCarryOn(
  tx: Queryable,
  d: Pick<DispatchRow, 'agentId' | 'askedById' | 'capped'>,
  session: string,
  hidden: readonly string[],
): Promise<boolean> {
  if (!hidden.length && !(await turnReadsAsMember(tx, d))) return true;
  if (!d.askedById) return false;
  const [other] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.agentId, d.agentId),
        eq(dispatches.providerSessionId, session),
        or(
          isNull(dispatches.askedById),
          ne(dispatches.askedById, d.askedById),
          isNull(dispatches.hiddenChannels),
          hidden.length ? not(arrayContains(dispatches.hiddenChannels, [...hidden])) : undefined,
        ),
      ),
    )
    .limit(1);
  return !other;
}

/**
 * A session a turn moves off (its retry starts fresh, its claim may not carry it on, it starts on another route, the
 * runner went on in another one because it was gone) is forgotten and deleted from its home (`dropSessions`). What the
 * turn's attempt read there, and for whom, is recorded only by the turn naming it, and that turn names another one (or
 * none) from now on: kept, the session could be carried on by a member it doesn't belong to, and an edited or deleted
 * message written before that attempt would no longer find it. Nothing is lost: a thread carries on only its latest
 * turn's session, which is now the moving turn's. A session of another kind (no engine's home to delete it from) is
 * only kept from members' turns: its other turns count as having seen everything.
 */
export async function leaveSession(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  d: Pick<DispatchRow, 'id' | 'agentId' | 'onBehalfOfAccountId'>,
  session: string,
): Promise<void> {
  const key = sessionDropKey(session);
  if (key) return await dropSessions(ctx, [{ home: homeOf(d.onBehalfOfAccountId), session: key }]);
  // The moving turn keeps its own record: what was hidden at its claim stays hidden from it.
  await ctx.tx
    .update(dispatches)
    .set({ hiddenChannels: null })
    .where(
      and(
        eq(dispatches.agentId, d.agentId),
        eq(dispatches.providerSessionId, session),
        ne(dispatches.id, d.id),
      ),
    );
}

/**
 * Whether a failed attempt's retry starts afresh: a Hermes turn that resumed an earlier turn's session, which Hermes's
 * store may have lost (Digger keeps its session). The session the attempt ran in, the one it named or the one its last
 * report named, is then left (`leaveSession`).
 */
export async function retriesFresh(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  row: DispatchRow,
  reported: string | null | undefined,
): Promise<boolean> {
  if (row.engine === 'digger' || !(await resumedEarlierSession(ctx.tx, row))) return false;
  const ran = reported ?? row.providerSessionId;
  if (ran) await leaveSession(ctx, row, ran);
  return true;
}

/**
 * The session a turn carries on as it is claimed, before a chat reply's thread session is chosen (`chooseSession`): a
 * retry keeps the one it had, run control resumes the run's (`previousSessionForRun`). Never for a Whombat Feedback
 * assessment or a Looks ahead check, even on retry; never one a turn capped only now or moving to another engine had,
 * nor one `mayCarryOn` refuses for who asked and the channels hidden from them now. Null: a fresh one.
 */
export async function claimedSession(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  d: DispatchRow,
  claim: { capped: boolean; engine: AgentEngine; hidden: readonly string[] },
): Promise<string | null> {
  const session = await carriedSession(ctx.tx, d, claim);
  // A session it had and doesn't carry on is forgotten (`leaveSession`): it may hold what its last attempt read.
  if (d.providerSessionId && session !== d.providerSessionId) await leaveSession(ctx, d, d.providerSessionId);
  return session;
}

async function carriedSession(
  tx: Queryable,
  d: DispatchRow,
  claim: { capped: boolean; engine: AgentEngine; hidden: readonly string[] },
): Promise<string | null> {
  if (d.trigger === 'feedback' || quietTurn(d.trigger)) return null;
  const kept =
    d.providerSessionId &&
    claim.capped === d.capped &&
    (!isEngineSessionId(d.providerSessionId) || sessionMatchesEngine(d.providerSessionId, claim.engine))
      ? d.providerSessionId
      : null;
  const carried =
    kept ??
    (d.runId && !(await startsAfresh(tx, d))
      ? await previousSessionForRun(tx, d.runId, d.id, claim.capped, claim.engine)
      : null);
  if (!carried || !(await mayCarryOn(tx, { ...d, capped: claim.capped }, carried, claim.hidden))) return null;
  // A retry or a run carries on a Finance session only while the turn itself is served Finance.
  if ((await financeSession(tx, d, carried)) && !(await financeServedIn(tx, d.burrowId, d))) return null;
  return carried;
}

const FINANCE_TOOLS: ReadonlySet<string> = new Set(FINANCE_TOOL_NAMES);

/** Whether a turn's tools (as its MCP server lists them) hold Finance's; unknown counts as not. */
function servesFinance(served: readonly string[] | null): boolean {
  return !!served?.some((name) => FINANCE_TOOLS.has(name));
}

/** Finance's tools as their activity rows name them (`whombat.finance_…`): every call the server ran has one. */
export const FINANCE_ACTIVITY_TOOLS = FINANCE_TOOL_NAMES.map((name) => mcpActivityCall(name, null).tool);

/**
 * Whether this session holds what Finance gave back: a turn that ran in it (an earlier attempt of this one too) had it
 * in view (`dispatches.finance`, set as the turn starts with it in view or comes to have it), or called a Finance tool
 * (its activity row). The mark stays with the session for good, whatever the window shows later, so every turn that
 * continues it is a Finance turn: nothing goes to memory or skills, which go into every later prompt, members' turns
 * included, and only Finance's short list of tools runs. Only what the session saw counts, not a tool list: the owner's
 * Chat keeps its memory until Finance is actually used there. A box that never had Finance is asked nothing more.
 */
export async function financeHeldIn(
  tx: Queryable,
  d: Pick<DispatchRow, 'agentId' | 'burrowId'>,
  session: string,
): Promise<boolean> {
  if (!(await financeHere(tx, d.burrowId))) return false;
  return heldIn(tx, d, session);
}

async function heldIn(tx: Queryable, d: Pick<DispatchRow, 'agentId'>, session: string): Promise<boolean> {
  const onSession = and(eq(dispatches.agentId, d.agentId), eq(dispatches.providerSessionId, session));
  const [marked] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(and(onSession, eq(dispatches.finance, true)))
    .limit(1);
  if (marked) return true;
  const turns = tx.select({ id: dispatches.id }).from(dispatches).where(onSession);
  const [row] = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(and(inArray(activities.dispatchId, turns), inArray(activities.tool, FINANCE_ACTIVITY_TOOLS)))
    .limit(1);
  return !!row;
}

async function financeHere(tx: Queryable, burrowId: string): Promise<boolean> {
  const [had] = await tx
    .select({ burrowId: financeModule.burrowId })
    .from(financeModule)
    .where(eq(financeModule.burrowId, burrowId));
  return !!had;
}

/**
 * Whether this session held what Finance gave back (`financeHeldIn`), or a turn served Finance's tools ran in it
 * (`served_tools`; its transcript may hold what they gave back): only another turn served Finance carries it on. A box
 * that never had Finance has none, and is asked nothing more.
 */
async function financeSession(
  tx: Queryable,
  d: Pick<DispatchRow, 'agentId' | 'burrowId'>,
  session: string,
): Promise<boolean> {
  if (!(await financeHere(tx, d.burrowId))) return false;
  const [row] = await tx
    .select({ id: dispatches.id })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.agentId, d.agentId),
        eq(dispatches.providerSessionId, session),
        arrayOverlaps(dispatches.servedTools, [...FINANCE_TOOL_NAMES]),
      ),
    )
    .limit(1);
  return !!row || (await heldIn(tx, d, session));
}

/**
 * The provider session to resume a run on (after a pause): the latest session of earlier dispatches that
 * worked on it — run-control dispatches for the run, or the turn that started it (`runs.dispatch_id`). Never one a turn
 * still runs in: the run's turn may be claimed while the turn
 * that started it is at work (health-run-start.md HRS-03), nor one of a turn capped otherwise than this one (`capped`):
 * a session keeps what it began with. Null: none.
 */
export async function previousSessionForRun(
  db: Queryable,
  runId: string,
  exceptId: string,
  capped: boolean,
  engine: AgentEngine = DEFAULT_AGENT_ENGINE,
): Promise<string | null> {
  const rows = await db
    .select({
      id: dispatches.id,
      state: dispatches.state,
      session: dispatches.providerSessionId,
      capped: dispatches.capped,
      claimedAt: dispatches.claimedAt,
    })
    .from(dispatches)
    .where(
      or(
        eq(dispatches.runId, runId),
        sql`${dispatches.id} = (select ${runs.dispatchId} from ${runs} where ${runs.id} = ${runId})`,
      ),
    )
    .orderBy(desc(dispatches.createdAt));
  const found = rows.find(
    (r) =>
      r.id !== exceptId &&
      r.session &&
      (engine === 'digger'
        ? sessionMatchesEngine(r.session, 'digger')
        : !isEngineSessionId(r.session) || sessionMatchesEngine(r.session, 'hermes')) &&
      // A turn that ran and ended there (as `chooseSession` takes a thread's): not one at work or waiting to try again,
      // nor one that failed or was refused before it ran.
      (r.state === 'done' || r.state === 'cancelled') &&
      r.claimedAt !== null &&
      r.capped === capped,
  );
  return found?.session ?? null;
}

/** Whether `served` holds no tool `before` didn't (null `before`: nobody recorded them). */
export function servesNoMore(before: readonly string[] | null, served: readonly string[]): boolean {
  if (!before) return false;
  const had = new Set(before);
  return served.every((name) => had.has(name));
}

/**
 * The last turn a session ran before this one (another dispatch), or null when the session is this dispatch's own.
 * By default only a turn that finished: one that failed or was stopped may never have reached the session (a refusal
 * at the gateway, a stop before the AI got the request), so it says nothing about what the session read; the next
 * window then repeats what such a turn may have read, rather than miss it. `ranOnly` false counts any turn that named
 * it.
 */
async function lastTurnOf(db: Queryable, row: DispatchRow, ranOnly = true) {
  if (!row.providerSessionId) return null;
  const [last] = await db
    .select({
      id: dispatches.id,
      trigger: dispatches.trigger,
      claimedAt: dispatches.claimedAt,
      finishedAt: dispatches.finishedAt,
      usage: dispatches.usage,
      provider: turnProviderSql,
    })
    .from(dispatches)
    .innerJoin(principals, eq(principals.id, dispatches.agentId))
    .where(
      and(
        eq(dispatches.providerSessionId, row.providerSessionId),
        eq(dispatches.agentId, row.agentId),
        ne(dispatches.id, row.id),
        isNotNull(dispatches.finishedAt),
        // One queued again after an attempt and ended before its next claim doesn't say when that attempt ran.
        ranOnly ? isNotNull(dispatches.claimedAt) : undefined,
        ranOnly ? eq(dispatches.state, 'done') : undefined,
      ),
    )
    .orderBy(desc(dispatches.finishedAt))
    .limit(1);
  return last ?? null;
}

/**
 * What a resumed session has seen already (HE-40): the messages up to its last turn's start, and the agent's own
 * messages until that turn ended (it wrote them there). A retry resuming the session its own earlier attempt ran in has
 * seen everything up to the turn's request; one whose claim took the session from another turn (`borrowed`) hasn't.
 * Null for a fresh session, and for one whose last finished turn isn't known (its turns failed or were stopped): it
 * gets the window.
 */
export async function sessionSince(
  db: Queryable,
  row: DispatchRow,
  triggerAt: Date | null,
  borrowed = false,
): Promise<{ before: Date; ownUntil: Date | null } | null> {
  if (!sessionMatchesEngine(row.providerSessionId, row.engine)) return null;
  const last = await lastTurnOf(db, row);
  if (last?.claimedAt) return { before: last.claimedAt, ownUntil: last.finishedAt };
  return row.attempts > 1 && !borrowed ? { before: triggerAt ?? row.createdAt, ownUntil: null } : null;
}

/** A folder name for the session's turns without a working directory: the same for every turn of the thread. */
function scratchKey(d: Pick<DispatchRow, 'conversationId' | 'threadRootId' | 'onBehalfOfAccountId'>): string {
  const key = `${d.threadRootId ?? d.conversationId}-${d.onBehalfOfAccountId ?? 'nobody'}`.replace(
    /[^A-Za-z0-9_-]/g,
    '_',
  );
  return key.length <= 80 ? key : createHash('sha256').update(key).digest('hex').slice(0, 40);
}

/**
 * The turn's session as the runner reads it (`DispatchContext.session`, CT-1207): whether it resumes one, and since when
 * the window holds only what is new.
 */
export function turnSession(row: DispatchRow, since: { before: Date } | null): DispatchSession | null {
  if (!usesSessions(row) && !row.providerSessionId) return null;
  const resumed = !!since;
  return {
    key: conversationKeyFor(row),
    resumed,
    since: since ? since.before.toISOString() : null,
    reason: resumed ? null : 'a new session',
    scratchKey: scratchKey(row),
  };
}

/** Whether a failed attempt had resumed an earlier turn's session: its retry then starts fresh (BP-B17). */
export async function resumedEarlierSession(db: Queryable, row: DispatchRow): Promise<boolean> {
  // Any other turn that named it, claimed again or not: the session was there before this attempt.
  return (await lastTurnOf(db, row, false)) !== null;
}

/**
 * The prompt cache result of a chat turn that resumed its session (prompt-efficiency.md PE-12): from the session's
 * last turn's largest call, the gap since it ended and the cache lifetime it wrote with. Null when not judged.
 */
export async function resumedCacheResult(
  tx: Queryable,
  row: DispatchRow,
  providerSessionId: string | null | undefined,
  usage: SpendUsage | undefined,
  now: Date,
): Promise<CacheJudgement | null> {
  if (!usage || !providerSessionId || providerSessionId !== row.providerSessionId || !usesSessions(row))
    return null;
  const last = await lastTurnOf(tx, row);
  const prior = last?.usage as StoredUsage | null | undefined;
  if (!last?.finishedAt || !prior) return null;
  return judgeCache({
    usage,
    priorContextTokens: prior.largestCallInputTokens ?? null,
    gapMs: Math.max(0, (row.claimedAt ?? now).getTime() - last.finishedAt.getTime()),
    ttlMs: promptCacheTtlMs(last.provider, last.trigger),
  });
}

/** An engine session and the home it lives in (the person's, or the outsiders' for a turn queued for nobody). */
export interface HermesSession {
  home: HermesHome;
  /** Bare id for Hermes sessions; `digger:<id>` for Digger sessions. */
  session: string;
  /** Dispatch ids that used this session (collected for Digger sessions so their write records are removed too). */
  dispatchIds?: readonly string[];
}

async function sessionsWhere(db: Queryable, where: ReturnType<typeof and>): Promise<HermesSession[]> {
  const rows = await db
    .selectDistinct({ account: dispatches.onBehalfOfAccountId, session: dispatches.providerSessionId })
    .from(dispatches)
    .where(
      and(
        where,
        or(
          like(dispatches.providerSessionId, `${HERMES_SESSION}%`),
          like(dispatches.providerSessionId, `${DIGGER_SESSION_PREFIX}%`),
        ),
      ),
    );
  return rows.flatMap((r) => {
    const key = r.session ? sessionDropKey(r.session) : null;
    return key ? [{ home: homeOf(r.account), session: key }] : [];
  });
}

/** Takes a session the claim borrowed off the turn again, as long as the turn still holds that claim. */
export async function withholdSession(
  services: Services,
  row: Pick<DispatchRow, 'id' | 'attempts' | 'providerSessionId'>,
): Promise<void> {
  if (!row.providerSessionId) return;
  const session = row.providerSessionId;
  await services.pipeline.transactAccount((tx) =>
    tx
      .update(dispatches)
      .set({ providerSessionId: null })
      .where(
        and(
          eq(dispatches.id, row.id),
          eq(dispatches.attempts, row.attempts),
          eq(dispatches.providerSessionId, session),
        ),
      ),
  );
}

/** What an attempt the runner never got leaves on its turn: no claim time, and a session its claim took goes back. */
export function unsentFields(unsent: boolean | 'borrowed' | undefined): {
  claimedAt?: null;
  providerSessionId?: null;
} {
  return unsent ? { claimedAt: null, ...(unsent === 'borrowed' ? { providerSessionId: null } : {}) } : {};
}

/**
 * Marks the conversation's turns at work when an edit, a delete or a restore's repair forgets what the assistant read
 * there: a session such a turn names only later began with the old words (`sessionReport`). Marked before the sessions
 * are looked up (`sessionsSince`): a report racing the edit waits for the mark, or is committed before that lookup.
 * A turn someone stopped whose runner hasn't let go yet still reports its session when it does: marked too.
 */
export async function markTurnsAtWork(tx: Tx, conversationId: string, now: Date): Promise<void> {
  await tx
    .update(dispatches)
    .set({ contextForgottenAt: now })
    .where(
      and(
        eq(dispatches.conversationId, conversationId),
        or(
          inArray(dispatches.state, ['claimed', 'running']),
          and(eq(dispatches.state, 'cancelled'), isNotNull(dispatches.leaseExpiresAt)),
        ),
      ),
    );
}

/**
 * The sessions of a conversation's turns that hadn't ended by `since`: what may hold a message from then on. A turn that
 * began after it read it in its window or thread (later threads too); one at work then may have been handed it as a
 * follow-up or read it with its tools; one queued again after a failed attempt keeps its session for the next.
 */
export function sessionsSince(db: Queryable, conversationId: string, since: Date) {
  return sessionsWhere(
    db,
    and(
      eq(dispatches.conversationId, conversationId),
      or(isNull(dispatches.finishedAt), gte(dispatches.finishedAt, since)),
    ),
  );
}

/**
 * A Looks ahead check's session, once its turn ended for good (looks-ahead.md): forgotten and deleted from the
 * person's home at once, so no later turn of theirs finds what it read in its past sessions; an attempt queued again
 * loses it too (the next starts fresh). The watcher's pass forgets any this missed (`endedAheadSessions`).
 *
 * A Finance document read never ran in the person's home: its engine profile (`HERMES_FINANCE_READ_PROFILE`) is
 * emptied by the runner before and after every read, so only the turn's pointer to its session goes.
 */
export async function forgetAheadSession(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  dispatchId: string,
  providerSessionId: string | undefined,
): Promise<void> {
  const [turn] = await ctx.tx.select().from(dispatches).where(eq(dispatches.id, dispatchId));
  // Ended, or queued again after a failed attempt: that attempt's session (it read mail or pages) goes too, and the
  // next attempt starts a fresh one.
  if (
    (turn?.trigger !== 'ahead' && turn?.trigger !== 'finance_read') ||
    !['done', 'failed', 'cancelled', 'queued'].includes(turn.state)
  )
    return;
  if (turn.trigger === 'finance_read') {
    await ctx.tx.update(dispatches).set({ providerSessionId: null }).where(eq(dispatches.id, dispatchId));
    return;
  }
  const keys = [...new Set([turn.providerSessionId, providerSessionId])]
    .map((s) => (s ? sessionDropKey(s) : null))
    .filter((k): k is string => k !== null);
  await dropSessions(
    ctx,
    keys.map((session) => ({ home: homeOf(turn.onBehalfOfAccountId), session })),
  );
}

/**
 * The sessions of a Whombat's Looks ahead checks that ended (looks-ahead.md): what they read of mail and web pages
 * must not stay where the person's later turns search their past sessions.
 */
export function endedAheadSessions(db: Queryable, burrowId: string) {
  return sessionsWhere(
    db,
    and(
      eq(dispatches.burrowId, burrowId),
      eq(dispatches.trigger, 'ahead'),
      inArray(dispatches.state, ['done', 'failed', 'cancelled']),
    ),
  );
}

/**
 * The sessions of the finished automation turns in these threads: what an automation run's agent steps ran in (each turn
 * answers in its prompt's thread), once none of them runs any more.
 */
export async function finishedAutomationSessions(db: Queryable, threadRootIds: readonly string[]) {
  if (!threadRootIds.length) return [];
  return sessionsWhere(
    db,
    and(
      inArray(dispatches.threadRootId, [...threadRootIds]),
      eq(dispatches.trigger, 'automation'),
      inArray(dispatches.state, ['done', 'failed', 'cancelled']),
    ),
  );
}

/** The sessions of a room's top level, not its threads' (Clear chats, CHC-04). */
export function topLevelSessions(db: Queryable, conversationId: string) {
  return sessionsWhere(
    db,
    and(eq(dispatches.conversationId, conversationId), isNull(dispatches.threadRootId)),
  );
}

/**
 * Forgets engine sessions (Hermes and Digger): no turn resumes them again — the turns that ran in them no longer name
 * them — and, after the commit, the runner deletes them from their profile home (`sessions.delete`). The commit
 * records them (`hermes_session_drops`), so a runner that isn't there, or a call that fails, only delays the delete.
 */
export async function dropSessions(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  sessions: readonly HermesSession[],
): Promise<void> {
  if (sessions.length === 0) return;
  const providerIds = sessions.map((s) => providerSessionIdOfDropKey(s.session));
  const diggerProviderIds = providerIds.filter(isDiggerSessionId);
  const dispatchesByKey = new Map<string, string[]>();
  if (diggerProviderIds.length > 0) {
    const linked = await ctx.tx
      .select({ id: dispatches.id, session: dispatches.providerSessionId })
      .from(dispatches)
      .where(inArray(dispatches.providerSessionId, diggerProviderIds));
    for (const r of linked) {
      if (!r.session) continue;
      const list = dispatchesByKey.get(r.session) ?? [];
      list.push(r.id);
      dispatchesByKey.set(r.session, list);
    }
  }
  await ctx.tx
    .update(dispatches)
    .set({ providerSessionId: null })
    .where(inArray(dispatches.providerSessionId, providerIds));
  const enriched: HermesSession[] = sessions.map((s) => {
    const extra = dispatchesByKey.get(s.session);
    if (!extra?.length && !s.dispatchIds?.length) return s;
    return { ...s, dispatchIds: [...new Set([...(s.dispatchIds ?? []), ...(extra ?? [])])] };
  });
  await recordForgottenSessions(ctx.tx, enriched, ctx.now);
  kickHermesHousekeeping(ctx);
}

/**
 * A turn that ended for good may be the last one a forgotten Digger session's delete waited for (`hermes-home/
 * housekeeping.ts`): the delete goes now, not at the next round.
 */
export async function turnEnded(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  dispatchId: string,
): Promise<void> {
  const [waiting] = await ctx.tx
    .select({ session: hermesSessionDrops.sessionId })
    .from(hermesSessionDrops)
    .where(
      and(isNull(hermesSessionDrops.handedAt), arrayContains(hermesSessionDrops.dispatchIds, [dispatchId])),
    )
    .limit(1);
  if (waiting) kickHermesHousekeeping(ctx);
}

/**
 * Whether the session a turn names was forgotten after its claim chose it (an edit, a delete or a repair that came
 * between the choice and the runner): the runner then gets a fresh session and the whole window.
 */
export async function namesForgottenSession(
  db: Db,
  row: Pick<DispatchRow, 'providerSessionId' | 'onBehalfOfAccountId'>,
): Promise<boolean> {
  return (
    row.providerSessionId !== null &&
    (await sessionForgotten(db, homeOf(row.onBehalfOfAccountId), row.providerSessionId))
  );
}

/**
 * What a turn someone stopped reports when its runner lets go: its session when it ended well. One a stopped turn that
 * failed names for the first time is forgotten at once, like one named after an edit forgot what it read: no turn
 * carries it on, so it doesn't stay behind in the owner's past-session search.
 */
export function stoppedSessionReport(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  row: Parameters<typeof sessionReport>[1],
  body: { outcome: string; providerSessionId?: string | undefined },
): Promise<{ providerSessionId?: string }> {
  return body.outcome === 'failed' ? forgetLateSession(ctx, row, body) : sessionReport(ctx, row, body);
}

/**
 * A session a turn names for the first time when no turn will carry it on (a stopped turn that failed, or a completion
 * of a turn Whombat had already ended: taken over, cancelled): forgotten at once rather than left in the owner's home,
 * and its past-session search, until the idle prune. The session the turn already named stays as it was.
 */
export function forgetLateSession(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  row: Parameters<typeof sessionReport>[1],
  body: { providerSessionId?: string | undefined },
): Promise<{ providerSessionId?: string }> {
  return sessionReport(ctx, { ...row, contextForgottenAt: row.contextForgottenAt ?? ctx.now }, body);
}

/**
 * What a beat or the completion says about the turn's session. Rejects a prefixed id belonging to the other engine,
 * and ignores any session the server forgot meanwhile (an edited message, a deleted thread, or Clear chats).
 */
export async function sessionReport(
  ctx: Pick<ApplyContext, 'tx' | 'services' | 'background' | 'now'>,
  row: Pick<
    DispatchRow,
    'id' | 'agentId' | 'onBehalfOfAccountId' | 'engine' | 'providerSessionId' | 'contextForgottenAt'
  >,
  body: { providerSessionId?: string | undefined },
): Promise<{ providerSessionId?: string }> {
  if (!body.providerSessionId) return {};
  if (isEngineSessionId(body.providerSessionId) && !sessionMatchesEngine(body.providerSessionId, row.engine))
    return {};
  if (await sessionForgotten(ctx.tx, homeOf(row.onBehalfOfAccountId), body.providerSessionId)) return {};
  // A session the attempt names only after an edit, a delete or a repair forgot what it read (`markTurnsAtWork`) began
  // with the old words: forgotten too, once the turn ended, and never named.
  if (row.contextForgottenAt && body.providerSessionId !== row.providerSessionId) {
    const key = sessionDropKey(body.providerSessionId);
    if (key)
      await dropSessions(ctx, [
        { home: homeOf(row.onBehalfOfAccountId), session: key, dispatchIds: [row.id] },
      ]);
    return {};
  }
  // The turn went on in another session than the one it named (the runner started afresh: it was gone, or another
  // provider's): the one it leaves may hold what it read, for whoever asked.
  if (row.providerSessionId && row.providerSessionId !== body.providerSessionId)
    await leaveSession(ctx, row, row.providerSessionId);
  return { providerSessionId: body.providerSessionId };
}
