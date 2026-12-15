/**
 * What Whombat writes to a T3 Code thread it didn't start (docs/decisions/projects-place.md): `project_thread_say`, the
 * agent's only way to write to one, and the person's own answer from Needs you (`hand.ts` `answerThread`).
 *
 * The agent picks what to say and Whombat writes the words: a few fixed ones, one of a waiting question's own options as
 * its answer, or the person's own words from a message of theirs, unchanged. The agent never supplies text. A handed
 * thread takes any of them; one of the person's own threads they didn't hand over takes only their words, in a turn
 * their own message started. Before anything goes the thread is read live: nothing goes to a handed thread while the
 * person wrote in it since they handed it over, in the last two hours (any message this box didn't send counts as
 * theirs), nor while a plan or a permission waits, which only they answer in T3 Code. A message always goes in `queue`
 * mode, which starts an idle thread at once and waits behind a run at work, so it never steers a run the person just
 * started; it never changes the thread's model. Each send is recorded on the thread's record, so the thread's own
 * messages tell this box's sends from the person's, and a handed thread is watched again.
 */
import { createHash } from 'node:crypto';
import type { ProjectThreadIntent, ProjectThreadSayOutput } from '@whombat/core';
import { and, asc, desc, eq, gt, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { defineCommand } from '../commit/types';
import { connectionRow } from '../connections/store';
import type { CatalogConnectionRow } from '../connections/types';
import type { Db } from '../db/client';
import { type CodeThreadSend, messages as chatMessages, codeProjectThreads } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { forbidden, notFound } from '../lib/errors';
import type { ToolContext, ToolHandler } from '../mcp/tools';
import type { Services } from '../services';
import { personWordsFor } from '../t3code/follow';
import { rearmHandedWatch } from '../t3code/handed';
import { publishHandoffs } from '../t3code/handoffs';
import { kickPass } from '../t3code/kick';
import { personsOwnWords } from '../t3code/person-words';
import { cutAnswerWaits, planAtEnd, proposedPlanAtEnd } from '../t3code/settle';
import { AT_WORK, type T3Status } from '../t3code/status';
import { stateArgs, threadStateOf } from '../t3code/threads';
import { callT3, requestIdsOf, requestOf, T3Failure, type T3Request } from '../things/kinds/business/t3code';
import { buttonRefusal } from '../things/kinds/buttons';
import { dateOf, list, rec, str } from '../things/words';
import { t3ConnectionsOf } from './inventory';
import type { CodeProjectThreadRow } from './store';
import { recordSeenThread, seenThreadOf } from './thread-seen';

/** How long the person's own writing in a handed thread keeps the agent out of it. */
export const PERSON_QUIET_MS = 2 * 3_600_000;
/** How close in time a message in the thread must be to a recorded send to be that send. */
const SEND_MATCH_MS = 10 * 60_000;
/** The sends a thread's record keeps. */
const SENDS_KEPT = 20;
/** The messages view is read this many at a time, newest first, at most this many pages. */
const MESSAGE_PAGE = 50;
const MESSAGE_PAGES = 3;
/** Long enough that a send of the person's words (at most 4,000 characters) is read whole. */
const MESSAGE_CHARS = 5000;

/**
 * The words Whombat writes for the fixed intents. They go to a coding agent, in English, and never ask for a release
 * or a deploy to production: whatever the agent picks, that stays the person's.
 */
export const THREAD_WORDS: Record<Exclude<ProjectThreadIntent, 'option' | 'person_words'>, string> = {
  go_on: 'Please go on with what you recommend. Don’t deploy anything to production.',
  fix_checks: 'The checks on this work are failing. Please fix them and push the fix.',
  finish:
    'Please finish this work: commit and push everything, and land it the way this repository usually does. Don’t release or deploy anything to production.',
  anything_unpushed:
    'Is any of your work not committed or pushed yet? If so, commit and push it now, and say what you pushed.',
};

/* Reading the thread ------------------------------------------------------------------------------------------------- */

/** A message the thread was sent, as its messages view shows it. */
export interface ThreadMessage {
  /** When it was written; null when T3 Code doesn't say. */
  at: Date | null;
  /** `user`: typed in T3 Code itself; `agent`: sent through its tools (this box's or another agent's). */
  createdBy: string | null;
  text: string;
}

/** The digest a send is known by: its words with their spacing squeezed. */
export function sendDigest(text: string): string {
  return createHash('sha256').update(text.replace(/\s+/g, ' ').trim()).digest('base64url').slice(0, 22);
}

/** The messages sent to a thread on one page of its messages view. */
export function userMessagesOf(body: unknown): ThreadMessage[] {
  return list(rec(body).items)
    .map(rec)
    .filter((i) => str(i.type) === 'user_message')
    .map((i) => ({
      at: dateOf(i.createdAt) ?? dateOf(i.updatedAt),
      createdBy: str(i.createdBy),
      text: str(i.text) ?? '',
    }));
}

/** Whether this box sent a message: the words of a recorded send, at about that send's time. */
export function sentHere(message: ThreadMessage, sends: readonly CodeThreadSend[]): boolean {
  // Typed in T3 Code itself: the person's, whatever it says.
  if (message.createdBy === 'user') return false;
  const digest = sendDigest(message.text);
  return sends.some(
    (s) =>
      !!s.digest &&
      s.digest === digest &&
      (message.at === null || Math.abs(Date.parse(s.at) - message.at.getTime()) <= SEND_MATCH_MS),
  );
}

/**
 * When the person last wrote in the thread: the latest message this box didn't send, typed in T3 Code or sent by any
 * other agent, both of which are the person's doing. One whose time T3 Code doesn't say counts as now. Null: none.
 */
export function personWroteAt(
  messages: readonly ThreadMessage[],
  sends: readonly CodeThreadSend[],
  now: Date,
): Date | null {
  let latest: Date | null = null;
  for (const m of messages) {
    if (sentHere(m, sends)) continue;
    const at = m.at ?? now;
    if (!latest || at > latest) latest = at;
  }
  return latest;
}

/**
 * Whether the person wrote in a handed thread since they handed it over, in the last two hours. A read that couldn't
 * reach back that far can't tell, so it counts as yes.
 */
export function personWroteLately(
  messages: readonly ThreadMessage[],
  sends: readonly CodeThreadSend[],
  handedAt: Date | null,
  now: Date,
  complete = true,
): boolean {
  if (!complete) return true;
  const since = Math.max(handedAt?.getTime() ?? 0, now.getTime() - PERSON_QUIET_MS);
  const at = personWroteAt(messages, sends, now);
  return at !== null && at.getTime() >= since;
}

/** The answer one of a waiting question's own options gives: a request of one question that offers that option. */
export function optionAnswers(request: T3Request, label: string): Record<string, string> | null {
  const [q, ...more] = request.questions;
  if (!q || more.length) return null;
  const option = q.options.find((o) => o.label.trim() === label.trim());
  return option ? { [q.id]: option.label } : null;
}

/** The person's own words as the answer to a waiting question of one question that offers no options. */
export function wordsAnswers(request: T3Request, words: string): Record<string, string> | null {
  const [q, ...more] = request.questions;
  if (!q || more.length || q.options.length) return null;
  return { [q.id]: words };
}

/** The person's words as a waiting question's answer: the option they name, or their words for a free-text question. */
export function wordsAsAnswers(request: T3Request, words: string): Record<string, string> | null {
  return optionAnswers(request, words) ?? wordsAnswers(request, words);
}

/** A thread as Whombat reads it before writing to it. */
export interface LiveThread {
  status: T3Status;
  atWork: boolean;
  /** The question that waits, read; null: none. */
  question: T3Request | null;
  /** A permission request waits: only the person gives it, in T3 Code. */
  permission: boolean;
  /** Its plan waits for the person's go-ahead. */
  plan: boolean;
  /** The messages sent to it, newest pages first, back to `since` at least when `complete`. */
  messages: ThreadMessage[];
  complete: boolean;
}

/** One call to T3 Code: a tool and its arguments, its answer. */
export type T3Read = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

/** What the messages sent to a thread say, back to a moment: the newest page's items too, to look at its end. */
export interface MessagesSince {
  messages: ThreadMessage[];
  /** The read reached back to that moment, or to the thread's start; false: it can't say what came before. */
  complete: boolean;
  newest: Record<string, unknown>[];
}

/** Reads the thread's messages view, newest page first, until it reaches back past `since` (at most a few pages). */
export async function readMessagesSince(read: T3Read, threadId: string, since: Date): Promise<MessagesSince> {
  const messages: ThreadMessage[] = [];
  let newest: Record<string, unknown>[] = [];
  let before: number | null = null;
  for (let page = 0; page < MESSAGE_PAGES; page++) {
    const body = rec(
      await read('t3_thread_read', {
        threadId,
        view: 'messages',
        limit: MESSAGE_PAGE,
        maxCharsPerItem: MESSAGE_CHARS,
        ...(before !== null ? { beforePosition: before } : {}),
      }),
    );
    const items = list(body.items).map(rec);
    if (page === 0) newest = items;
    messages.push(...userMessagesOf(body));
    const times = items.map((i) => dateOf(i.createdAt) ?? dateOf(i.updatedAt)).filter((d) => d !== null);
    const oldest = times.length ? Math.min(...times.map((d) => d.getTime())) : null;
    const earlier = body.earlierPosition;
    if (!items.length || typeof earlier !== 'number' || (oldest !== null && oldest < since.getTime()))
      return { messages, complete: true, newest };
    before = earlier;
  }
  return { messages, complete: false, newest };
}

/**
 * Whether a plan waits for the person after the last message sent to the thread, by the rule the settle check keeps
 * (`t3code/settle.ts` `planAtEnd`): T3 Code's own proposed plan anywhere in its latest turn, also with a short answer
 * after it, or a last answer ending with Whombat's go-ahead marker, read on to its end when it was cut off. One that
 * can't be read to its end counts as a plan, so nothing goes past a plan unseen.
 */
export async function planWaits(
  read: T3Read,
  threadId: string,
  items: readonly Record<string, unknown>[],
): Promise<boolean> {
  const end = planAtEnd({ items });
  if (end.kind !== 'cut') return end.kind === 'plan';
  return (await cutAnswerWaits((args) => read('t3_thread_read', args), threadId, end)) ?? true;
}

/**
 * Reads the thread now: its state and what it waits on from its latest items, and the messages sent to it back to
 * `since` (its messages view, newest first). A read that fails throws.
 */
export async function readLive(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  since: Date,
): Promise<LiveThread> {
  return readLiveWith((tool, args) => callT3(services, connection, tool, args), threadId, since);
}

/** `readLive` through any reader of T3 Code. */
export async function readLiveWith(call: T3Read, threadId: string, since: Date): Promise<LiveThread> {
  const head = threadStateOf(
    await call('t3_thread_read', { threadId, view: 'activity', limit: 1, runLimit: 1, maxCharsPerItem: 1 }),
  );
  if (!head) throw new T3Failure('unreadable', '');
  const body = await call('t3_thread_read', stateArgs(threadId, head.items));
  const state = threadStateOf(body);
  if (!state) throw new T3Failure('unreadable', '');
  const atWork = AT_WORK.includes(state.status);
  let question: T3Request | null = null;
  let permission = state.activity.approval !== null;
  if (state.activity.pending > 0) {
    const ids = requestIdsOf(await call('t3_pending_request', { action: 'list', threadId }));
    const first = ids[0];
    if (first)
      question = requestOf(
        await call('t3_pending_request', { action: 'read', threadId, requestId: first }),
        threadId,
      );
    // Anything waiting that can't be read as the one question answered here stays the person's: a permission request
    // (T3 Code doesn't list those), a request of a shape Whombat can't read, more waiting than listed. It counts as a
    // permission, so nothing is sent past it.
    if (!question || state.activity.pending > ids.length) permission = true;
  }
  const read = await readMessagesSince(call, threadId, since);
  // A plan waits only while nothing runs: a run at work since means the person already sent it on.
  const plan = !atWork && (proposedPlanAtEnd(body) || (await planWaits(call, threadId, read.newest)));
  return {
    status: state.status,
    atWork,
    question,
    permission,
    plan,
    messages: read.messages,
    complete: read.complete,
  };
}

/* Sending ------------------------------------------------------------------------------------------------------------ */

/** What goes to the thread: an answer to its waiting question, or a message. */
export type ThreadSend =
  | { kind: 'answer'; requestId: string; answers: Record<string, string> }
  | { kind: 'words'; words: string; clientRequestId?: string };

/** Sends it. T3 Code's refusal throws `T3Failure`. */
export async function sendToThread(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
  send: ThreadSend,
): Promise<void> {
  if (send.kind === 'answer') {
    await callT3(
      services,
      connection,
      't3_pending_request',
      { action: 'respond', threadId, requestId: send.requestId, answers: send.answers },
      'things.action',
    );
    return;
  }
  const sent = await callT3(
    services,
    connection,
    't3_thread_send',
    {
      threadId,
      message: send.words,
      // A new turn: at once on an idle thread, after the run at work otherwise; never steered, never restarted.
      mode: 'queue',
      ...(send.clientRequestId ? { clientRequestId: send.clientRequestId } : {}),
    },
    'things.action',
  );
  if (str(rec(sent).status) === 'rejected') throw new T3Failure('rejected', '');
}

/**
 * Records what Whombat sent a thread it didn't start, signed by whoever chose it (the agent, or the person answering
 * from Needs you), and watches a handed thread again so what it does next wakes the agent.
 */
export const threadSaid = defineCommand({
  name: 'code_project.thread_said',
  schema: z.object({
    connectionId: z.string().min(1).max(64),
    threadId: z.string().min(1).max(300),
    intent: z.string().min(1).max(40),
    /** The digest of the words sent (`sendDigest`); null for a question's answer. */
    digest: z.string().max(64).nullable(),
  }),
  async apply(tx, ctx, input): Promise<{ conversationId: string | null }> {
    if (ctx.actor.kind !== 'person' && ctx.actor.kind !== 'agent') throw forbidden();
    const pk = and(
      eq(codeProjectThreads.burrowId, ctx.burrow.id),
      eq(codeProjectThreads.connectionId, input.connectionId),
      eq(codeProjectThreads.threadId, input.threadId),
    );
    const [row] = await tx
      .select({ sends: codeProjectThreads.sends, state: codeProjectThreads.state })
      .from(codeProjectThreads)
      .where(pk)
      .for('update');
    if (!row) throw notFound('Thread');
    const by = ctx.actor.kind === 'person' ? 'person' : 'dusty';
    const send: CodeThreadSend = { at: ctx.at, intent: input.intent, by, digest: input.digest };
    await tx
      .update(codeProjectThreads)
      .set({ sends: [...row.sends, send].slice(-SENDS_KEPT), updatedAt: ctx.now })
      .where(pk);
    const conversationId =
      row.state === 'handed' ? await rearmHandedWatch(ctx, input.connectionId, input.threadId) : null;
    await ctx.emit({
      type: 'code_project.thread_said',
      kind: 'System',
      text: null,
      where: null,
      payload: { connectionId: input.connectionId, intent: input.intent, by },
    });
    return { conversationId };
  },
});

/** After a send was recorded: whoever has the project chat open sees the thread again, and the watcher reads it now. */
export async function afterSaid(
  services: Services,
  burrowId: string,
  conversationId: string | null,
): Promise<void> {
  if (conversationId) await publishHandoffs(services, burrowId, conversationId);
  kickPass(services);
}

/* The agent's tool --------------------------------------------------------------------------------------------------- */

type Refusal = Extract<ProjectThreadSayOutput, { status: 'refused' }>;
const refuse = (reason: Refusal['reason'], message: string): Refusal => ({
  status: 'refused',
  reason,
  message,
});

/** The record of a thread the call names, in this Whombat: a handed one first when two connections know the id. */
async function recordOf(db: Db, burrowId: string, threadId: string) {
  const [row] = await db
    .select()
    .from(codeProjectThreads)
    .where(and(eq(codeProjectThreads.burrowId, burrowId), eq(codeProjectThreads.threadId, threadId)))
    .orderBy(asc(codeProjectThreads.state), desc(codeProjectThreads.updatedAt))
    .limit(1);
  return row ?? null;
}

/** Whether the turn is one the person's own message started (as their words go to a hand-over: `personWordsFor`). */
async function personsOwnTurn(ctx: ToolContext): Promise<boolean> {
  const words = await personWordsFor(ctx.services.db, {
    agentId: ctx.agentId,
    burrowId: ctx.burrowId,
    dispatch: ctx.dispatch,
    reportTurn: false,
  });
  return words !== null;
}

/** A send's request id: the same call in the same turn is the same send, which T3 Code delivers once. */
function requestIdOf(ctx: ToolContext, threadId: string, what: string): string {
  const hash = createHash('sha256').update(`${ctx.dispatch.id}\n${threadId}\n${what}`).digest('base64url');
  return `wb-say-${hash.slice(0, 32)}`;
}

/**
 * A thread of the person's the place never listed, found on the Whombat's T3 Code connections and recorded as T3 Code
 * tells it (`thread-seen.ts`): its record; `whombat` when Whombat watches it as its own; null when none has it.
 */
async function recordFromT3(
  services: Services,
  burrowId: string,
  threadId: string,
): Promise<CodeProjectThreadRow | 'whombat' | null> {
  for (const connection of await t3ConnectionsOf(services.db, burrowId)) {
    if (buttonRefusal({ row: connection })) continue;
    // One connection T3 Code can't be asked on now doesn't hide the thread on another.
    const seen = await seenThreadOf(services, connection, threadId).catch(() => null);
    if (seen) return (await recordSeenThread(services, burrowId, connection, seen)) ?? 'whombat';
  }
  return null;
}

/** `project_thread_say`. */
export const projectThreadSay: ToolHandler<'project_thread_say'> = async (
  ctx,
  input,
): Promise<ProjectThreadSayOutput> => {
  const { services } = ctx;
  const { db } = services;
  const ownTurn = once(() => personsOwnTurn(ctx));
  let record: CodeProjectThreadRow | 'whombat' | null = await recordOf(db, ctx.burrowId, input.threadId);
  // The person's own words go to a thread of theirs the place never listed too, when they ask: recorded first.
  if (!record && input.intent === 'person_words' && (await ownTurn()))
    record = await recordFromT3(services, ctx.burrowId, input.threadId);
  if (!record)
    return refuse(
      'not_found',
      'Whombat doesn’t know that thread: only a thread the person handed over, or one of theirs they ask you to pass their words to, takes this.',
    );
  if (record === 'whombat' || record.origin === 'whombat')
    return refuse('not_handed', 'Whombat started that thread: write to it with t3_thread_send.');
  const connection = await connectionRow(db, record.connectionId);
  if (connection?.status !== 'active' || buttonRefusal({ row: connection }))
    return refuse('no_t3', 'T3 Code can’t be written to now. Nothing was sent.');
  const person = await thePerson(db, ctx.burrowId);
  if (!person) return refuse('not_found', 'This Whombat has no person yet. Nothing was sent.');
  const handed = record.state === 'handed';
  if (!handed) {
    if (input.intent !== 'person_words')
      return refuse(
        'not_handed',
        'That thread is the person’s own and they haven’t handed it to you: write to it only once they do. Their own words go to it with person_words, in the turn they ask for that.',
      );
    if (!(await ownTurn()))
      return refuse(
        'not_handed',
        'That thread is the person’s own: their words go to it only in a turn their own message started.',
      );
  }

  let words: string | null = null;
  if (input.intent === 'person_words') {
    if (!input.messageId)
      return refuse('missing', 'Name the person’s message with messageId. Nothing was sent.');
    const own = await personsOwnWords(db, {
      burrowId: ctx.burrowId,
      messageId: input.messageId,
      personId: person.id,
      agentId: ctx.agentId,
    });
    if (!own || !(await wordsFromHere(ctx, record, input.messageId, own)))
      return refuse(
        'not_theirs',
        'Only the person’s own words go to the thread: the message that started this turn, or one of theirs in this same chat thread (since your last reply there; on a handed thread, since they handed it). Nothing was sent.',
      );
    words = own.words;
  } else if (input.intent === 'option') {
    if (!input.optionLabel)
      return refuse('missing', 'Give the option’s label as optionLabel. Nothing was sent.');
  } else words = THREAD_WORDS[input.intent];

  const now = services.clock();
  let live: LiveThread;
  try {
    live = await readLive(services, connection, input.threadId, new Date(now.getTime() - PERSON_QUIET_MS));
  } catch (err) {
    if (err instanceof T3Failure && err.code === 'thread_not_found')
      return refuse('not_found', 'T3 Code no longer has that thread. Nothing was sent.');
    if (!(err instanceof T3Failure))
      services.log.warn({ err: String(err) }, 'project_thread_say: read failed');
    return refuse('no_t3', 'T3 Code couldn’t be read now. Nothing was sent.');
  }
  if (handed && personWroteLately(live.messages, record.sends, record.handedAt, now, live.complete))
    return refuse(
      'person_active',
      'The person wrote in that thread in the last two hours: it is theirs for now. Nothing was sent.',
    );
  if (live.permission)
    return refuse(
      'waiting',
      'It waits for a permission only the person gives, in T3 Code. Nothing was sent.',
    );
  if (live.plan)
    return refuse('waiting', 'Its plan waits for the person’s go-ahead in T3 Code. Nothing was sent.');

  let send: ThreadSend;
  if (input.intent === 'option') {
    if (!live.question) return refuse('not_offered', 'It asks nothing now. Nothing was sent.');
    const answers = optionAnswers(live.question, input.optionLabel ?? '');
    if (!answers)
      return refuse(
        'not_offered',
        live.question.questions.length === 1 && live.question.questions[0]?.options.length
          ? 'That isn’t one of its question’s options. Nothing was sent.'
          : 'Only the person answers that question, in T3 Code. Nothing was sent.',
      );
    send = { kind: 'answer', requestId: live.question.requestId, answers };
  } else if (live.question) {
    // The person's own words answer the question waiting: the option they name, or the words of a free-text answer.
    const answers = input.intent === 'person_words' && words ? wordsAsAnswers(live.question, words) : null;
    if (!answers)
      return refuse(
        'waiting',
        input.intent === 'person_words'
          ? 'It waits for an answer to its question, and the person’s words name none of its options: ask them which. Nothing was sent.'
          : 'It waits for an answer to its question first: pick one of its own options with option, or ask the person. Nothing was sent.',
      );
    send = { kind: 'answer', requestId: live.question.requestId, answers };
  } else
    send = {
      kind: 'words',
      words: words ?? '',
      clientRequestId: requestIdOf(ctx, input.threadId, `${input.intent}\n${input.messageId ?? ''}`),
    };
  try {
    await sendToThread(services, connection, input.threadId, send);
  } catch (err) {
    if (!(err instanceof T3Failure)) throw err;
    return refuse('no_t3', 'T3 Code didn’t take it. Nothing was sent.');
  }
  const res = await services.pipeline
    .commit(
      threadSaid,
      {
        connectionId: record.connectionId,
        threadId: input.threadId,
        intent: input.intent,
        digest: send.kind === 'words' ? sendDigest(send.words) : null,
      },
      { burrowId: ctx.burrowId, actorId: ctx.agentId, onBehalfOf: ctx.onBehalfOf },
    )
    .catch((err: unknown) => {
      // It went: only the record is missing, which makes the next look count it as the person's.
      services.log.warn({ err: String(err) }, 'project_thread_say: the send could not be recorded');
      return null;
    });
  if (res?.status === 'ok') await afterSaid(services, ctx.burrowId, res.result.conversationId);
  return {
    status: 'sent',
    message:
      send.kind === 'answer'
        ? input.intent === 'option'
          ? 'Answered with that option.'
          : 'Answered its question with the person’s words.'
        : handed
          ? 'Sent. Whombat wakes you in the project chat when it moves on.'
          : 'Passed on their words. The thread stays theirs.',
  };
};

/**
 * Whether the person's message may go to the thread from where the agent is: the message that started this turn, or one
 * of theirs in the same chat thread as this turn (a project chat holds a thread per job, idea and handed thread, and
 * words in one are never another's). In it: on a handed thread, one written since they handed it, and at the
 * conversation's top level, where everything else is too, only since the agent's last reply there; on a thread they
 * didn't hand over, one since the agent's last reply there, never older words they may have moved on from.
 */
async function wordsFromHere(
  ctx: ToolContext,
  record: CodeProjectThreadRow,
  messageId: string,
  own: { conversationId: string; threadRootId: string | null; at: Date },
): Promise<boolean> {
  if (messageId === ctx.dispatch.messageId) return true;
  const root = ctx.dispatch.threadRootId ?? null;
  // The chat thread's first message is in it too: its replies point at it.
  const here = root === null ? own.threadRootId === null : own.threadRootId === root || messageId === root;
  if (own.conversationId !== ctx.dispatch.conversationId || !here) return false;
  if (record.state === 'handed') {
    if (!record.handedAt || own.at < record.handedAt) return false;
    if (root !== null) return true;
  }
  return !(await agentRepliedSince(ctx.services.db, own.conversationId, root, messageId, ctx.agentId));
}

/** Whether the agent wrote in that chat thread of the conversation (null: its top level) after the message. */
async function agentRepliedSince(
  db: Db,
  conversationId: string,
  threadRootId: string | null,
  messageId: string,
  agentId: string,
): Promise<boolean> {
  const [own] = await db
    .select({ ord: chatMessages.ord })
    .from(chatMessages)
    .where(eq(chatMessages.id, messageId));
  if (!own) return true;
  const [reply] = await db
    .select({ id: chatMessages.id })
    .from(chatMessages)
    .where(
      and(
        eq(chatMessages.conversationId, conversationId),
        threadRootId === null
          ? isNull(chatMessages.threadRootId)
          : eq(chatMessages.threadRootId, threadRootId),
        eq(chatMessages.authorId, agentId),
        gt(chatMessages.ord, own.ord),
        isNull(chatMessages.deletedAt),
      ),
    )
    .limit(1);
  return reply !== undefined;
}

/** A value read once, the first time it is asked for. */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let value: Promise<T> | null = null;
  return () => {
    value ??= load();
    return value;
  };
}
