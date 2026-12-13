/**
 * The titles' job (docs/decisions/thread-titles.md). A pass for one Whombat:
 *
 * 1. Title turns that ended without a title, or took too long, are tried again or given up (`thread_title.tidy`).
 * 2. Due titles start: the room's person (a channel's owner) and the provider the thread runs on (its own choice in
 *    Chat, else the assistant's), on that provider's smallest model (`titleRuntime`).
 * 3. When nothing is due, a few open threads people started before titles existed get one: three at a time, the most
 *    recently active first, from the last 90 days, until none is left.
 *
 * A commit that makes a title due runs the pass at once (`nudgeThreadTitles`); the job's tick runs it for every Whombat
 * with a title due or at work, and catches up each Whombat once.
 */
import type { ChatProvider } from '@whombat/core';
import { and, asc, desc, eq, inArray, isNull, lte, notExists, or, sql } from 'drizzle-orm';
import { chatRoomOf, FEEDBACK_ROOM_KEY, isChannel } from '../chats/rooms';
import { providerModels, threadChoices } from '../chats/thread-runtime';
import { burrows, conversations, messages, principals, threadTitles } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { loadConversationRow } from '../read/conversations';
import { agentRuntimeOf, loadAgentRow, loadPrincipalRow, type PrincipalRow } from '../read/principals';
import { providerReadiness } from '../runtime/readiness';
import type { Services } from '../services';
import { catchUpThreadTitles, startThreadTitle, tidyThreadTitles } from './commands';
import { nudgeThreadTitles, setTitlePass } from './nudge';
import { titleRuntime } from './rules';

/** How often the job looks for titles due or at work. */
export const THREAD_TITLE_TICK_MS = 15_000;
/** The most title turns one pass starts. */
const START_BATCH = 5;
/** The most older threads one pass catches up. */
const CATCH_UP_BATCH = 3;
/** How far back a thread's last activity may be for it to be caught up. */
const CATCH_UP_DAYS = 90;

export interface ThreadTitleOptions {
  /** Tests: whether the person's turn could run on `provider` now (else the provider's readiness). */
  ready?: (agent: PrincipalRow, provider: ChatProvider, person: PrincipalRow) => Promise<boolean>;
  /** Catch up older threads (default yes). */
  catchUp?: boolean;
}

/** Who a thread's title turn runs for: the person of the room, or the Whombat's owner for a channel. */
async function personOf(services: Services, burrowId: string, conversationId: string) {
  const conv = await loadConversationRow(services.db, conversationId);
  if (!conv) return { conv: null, person: null };
  const id = isChannel(conv) ? ((await thePerson(services.db, burrowId))?.id ?? null) : conv.dmPersonId;
  const person = id ? await loadPrincipalRow(services.db, id) : undefined;
  return { conv, person: person?.kind === 'person' ? person : null };
}

async function readyFor(
  services: Services,
  options: ThreadTitleOptions,
  agent: PrincipalRow,
  provider: ChatProvider,
  person: PrincipalRow,
): Promise<boolean> {
  if (options.ready) return options.ready(agent, provider, person);
  return (await providerReadiness(services, agent, provider, person)).ok;
}

/** Starts one due title's turn (or puts it off when no AI is ready). */
async function startOne(
  services: Services,
  options: ThreadTitleOptions,
  agent: PrincipalRow,
  row: { rootId: string; conversationId: string },
): Promise<void> {
  const own = agentRuntimeOf(agent.runtime);
  const { conv, person } = await personOf(services, agent.burrowId, row.conversationId);
  // A Chat thread runs on its own choice when it has one (chat-runtime.md); else the assistant's provider.
  const choice =
    conv && chatRoomOf(conv) === 'chat'
      ? (await threadChoices(services.db, [row.rootId])).get(row.rootId)
      : null;
  const provider: ChatProvider = choice?.provider ?? own.provider;
  const ready = person ? await readyFor(services, options, agent, provider, person) : false;
  const runtime = titleRuntime(
    provider,
    provider === 'local' ? null : providerModels(services, provider),
    provider === own.provider ? own.backgroundModel : null,
  );
  await services.pipeline.commit(
    startThreadTitle,
    { rootId: row.rootId, runtime, personId: person?.id ?? null, ready },
    { burrowId: agent.burrowId, actorId: agent.id },
  );
}

/** Open threads people started before titles existed, most recently active first, without a title row. */
async function threadsToCatchUp(services: Services, burrowId: string, now: Date) {
  const since = new Date(now.getTime() - CATCH_UP_DAYS * 24 * 3600_000);
  const lastAt = sql`coalesce(${messages.lastReplyAt}, ${messages.createdAt})`;
  return services.db
    .select({ rootId: messages.id, conversationId: messages.conversationId })
    .from(messages)
    .innerJoin(conversations, eq(conversations.id, messages.conversationId))
    .innerJoin(principals, and(eq(principals.id, messages.authorId), eq(principals.kind, 'person')))
    .where(
      and(
        eq(messages.burrowId, burrowId),
        isNull(messages.threadRootId),
        isNull(messages.deletedAt),
        isNull(messages.settledAt),
        eq(messages.quiet, false),
        sql`${lastAt} >= ${since.toISOString()}::timestamptz`,
        or(
          and(
            eq(conversations.kind, 'dm'),
            sql`${conversations.dmAgentId} is not null and ${conversations.dmPersonId} is not null`,
            or(isNull(conversations.taskKey), eq(conversations.taskKey, FEEDBACK_ROOM_KEY)),
          ),
          and(
            eq(conversations.kind, 'channel'),
            isNull(conversations.channelDeletedAt),
            isNull(conversations.chatArchivedAt),
          ),
        ),
        notExists(
          services.db.select({ one: sql`1` }).from(threadTitles).where(eq(threadTitles.rootId, messages.id)),
        ),
      ),
    )
    .orderBy(desc(lastAt))
    .limit(CATCH_UP_BATCH);
}

/** One pass for one Whombat (see the file comment). */
export async function threadTitlePass(
  services: Services,
  burrowId: string,
  options: ThreadTitleOptions & { caughtUp?: Set<string> } = {},
): Promise<void> {
  const agent = await loadAgentRow(services.db, burrowId);
  if (!agent) return;
  const now = services.clock();
  const open = await services.db
    .select({ rootId: threadTitles.rootId, state: threadTitles.state })
    .from(threadTitles)
    .where(and(eq(threadTitles.burrowId, burrowId), inArray(threadTitles.state, ['due', 'writing'])));
  if (open.some((r) => r.state === 'writing'))
    await services.pipeline.commit(tidyThreadTitles, {}, { burrowId, actorId: agent.id });
  const due = await services.db
    .select({ rootId: threadTitles.rootId, conversationId: threadTitles.conversationId })
    .from(threadTitles)
    .where(
      and(eq(threadTitles.burrowId, burrowId), eq(threadTitles.state, 'due'), lte(threadTitles.dueAt, now)),
    )
    .orderBy(asc(threadTitles.dueAt))
    .limit(START_BATCH);
  for (const row of due) await startOne(services, options, agent, row);
  if (open.length || due.length || options.catchUp === false || options.caughtUp?.has(burrowId)) return;
  // Only with an AI ready for the owner: a box without one would give every old thread up.
  const owner = await thePerson(services.db, burrowId);
  if (!owner || !(await readyFor(services, options, agent, agentRuntimeOf(agent.runtime).provider, owner)))
    return;
  const older = await threadsToCatchUp(services, burrowId, now);
  if (!older.length) {
    options.caughtUp?.add(burrowId);
    return;
  }
  await services.pipeline.commit(catchUpThreadTitles, { threads: older }, { burrowId, actorId: agent.id });
  for (const row of older) await startOne(services, options, agent, row);
}

const jobs = new WeakMap<Services, () => void>();

/** Starts the job on the housekeeping tick, while this process writes; returns the way to stop it. */
export function startThreadTitles(services: Services, options: ThreadTitleOptions = {}): () => void {
  const running = jobs.get(services);
  if (running) return running;
  const caughtUp = new Set<string>();
  setTitlePass(services, (burrowId) => threadTitlePass(services, burrowId, { ...options, caughtUp }));
  const tick = async () => {
    if (services.schemaAccess !== 'read-write' || services.maintenance.held) return;
    const busy = await services.db
      .selectDistinct({ burrowId: threadTitles.burrowId })
      .from(threadTitles)
      .where(inArray(threadTitles.state, ['due', 'writing']));
    const ids = new Set(busy.map((b) => b.burrowId));
    if (options.catchUp !== false)
      for (const { id } of await services.db.select({ id: burrows.id }).from(burrows))
        if (!caughtUp.has(id)) ids.add(id);
    for (const id of ids) await nudgeThreadTitles(services, id);
  };
  const stopTick = services.housekeeping.add('chats.thread-titles', THREAD_TITLE_TICK_MS, () =>
    tick().catch((err) =>
      services.log.warn({ err: String(err).slice(0, 200) }, 'thread titles: the tick failed'),
    ),
  );
  const stop = () => {
    stopTick();
    setTitlePass(services, null);
    jobs.delete(services);
  };
  jobs.set(services, stop);
  return stop;
}
