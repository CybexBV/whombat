/**
 * One way to settle a T3 Code thread (docs/decisions/projects-place.md). Every place that settles one goes through here:
 * the watcher's quiet threads, a project's ended threads, a release's thread, a look at a project's parts, the person's
 * Settle quiet threads and the sweep of the person's own threads; the agent's own settle passes the same check before
 * its call and is recorded after it went through. First the live check (`settleCheck`: nothing at work or waiting, and a
 * T3 Code that can't be asked refuses), then T3 Code's settle, then the record What Dusty did and Threads settled read.
 */
import type { CodeSettleWhy, CodeThreadOrigin } from '@whombat/core';
import type { CatalogConnectionRow } from '../connections/types';
import { turnReadsAsMember } from '../members/approval-view';
import type { DispatchRow } from '../runtime/context';
import type { Services } from '../services';
import { PERSONS_TURN } from '../t3code/brief';
import { type SettleCheck, type SettleWait, settleCheck, settleRefusal } from '../t3code/settle';
import { callT3, T3Failure } from '../things/kinds/business/t3code';
import { buttonRefusal } from '../things/kinds/buttons';
import { rec, str } from '../things/words';
import { codeProjectByT3, recordSettle, type SettleSource, threadRecordOf } from './store';

const TITLE_MAX = 160;

export interface SettleThreadInput {
  connection: CatalogConnectionRow;
  threadId: string;
  source: SettleSource;
  why: CodeSettleWhy;
  /** The thread's title as the caller knows it: the record's when Whombat recorded the thread. */
  title?: string | null;
  /** A read of the thread the caller just made; the check reads it again only when it doesn't show the newest items. */
  tail?: unknown;
  /** The check the caller just ran on the thread (the proof for the person's own threads): it isn't asked again. */
  checked?: Extract<SettleCheck, { ok: true }>;
}

/** How a settle went: settled, T3 Code no longer has the thread, it waits for something, or T3 Code declined it. */
export type SettleOutcome =
  | { kind: 'settled' }
  | { kind: 'gone' }
  | { kind: 'waits'; wait: Exclude<SettleWait, 'gone'> }
  | { kind: 'declined'; code: string };

/** What a settle through a Look-only connection comes back as: Whombat changes nothing there. */
export const LOOK_ONLY = 'look_only';

/**
 * Settles one thread in T3 Code once the live check lets it, and records it. A thread still at work, waiting for
 * something, or that can't be read now is left as it is (`waits`); a refusal from T3 Code itself is `declined`, and so
 * is a connection set to Look only (`LOOK_ONLY`), which is never asked.
 */
export async function settleThread(services: Services, input: SettleThreadInput): Promise<SettleOutcome> {
  if (buttonRefusal({ row: input.connection })) return { kind: 'declined', code: LOOK_ONLY };
  const check =
    input.checked ?? (await settleCheck(services, input.connection, input.threadId, { tail: input.tail }));
  if (!check.ok) return check.wait === 'gone' ? { kind: 'gone' } : { kind: 'waits', wait: check.wait };
  try {
    await callT3(
      services,
      input.connection,
      't3_thread_organize',
      { action: 'settle', threadId: input.threadId },
      'things.action',
    );
  } catch (err) {
    if (!(err instanceof T3Failure)) throw err;
    if (/not_found/i.test(err.code)) return { kind: 'gone' };
    return { kind: 'declined', code: err.code };
  }
  const thread = rec(rec(check.body).thread);
  await settleWentThrough(services, {
    connection: input.connection,
    threadId: input.threadId,
    source: input.source,
    why: input.why,
    title: input.title ?? check.state.title,
    t3ProjectId: str(thread.projectId),
  });
  return { kind: 'settled' };
}

/** Where a thread nobody recorded came from, by who settled it: Whombat's own passes only settle threads it started. */
const originWithoutRecord = (source: SettleSource): CodeThreadOrigin =>
  source === 'agent' || source === 'person' ? 'person' : 'whombat';

/**
 * Records a settle that went through: its thread, code project, who started the thread, why and where from. The agent's
 * settle calls this after its call went through the connection's own pipeline.
 */
export async function settleWentThrough(
  services: Services,
  input: {
    connection: Pick<CatalogConnectionRow, 'id' | 'burrowId'>;
    threadId: string;
    source: SettleSource;
    why: CodeSettleWhy;
    title?: string | null;
    /** T3 Code's project of the thread, when the caller read it: finds the code project of a thread never recorded. */
    t3ProjectId?: string | null;
  },
): Promise<void> {
  const { db } = services;
  const record = await threadRecordOf(db, input.connection.id, input.threadId);
  const t3ProjectId = record?.t3ProjectId ?? input.t3ProjectId ?? null;
  const codeProjectId =
    record?.codeProjectId ??
    (t3ProjectId ? ((await codeProjectByT3(db, input.connection.id, t3ProjectId))?.id ?? null) : null);
  const title = (record?.title ?? input.title ?? '').trim().slice(0, TITLE_MAX) || 'A thread';
  await recordSettle(db, {
    burrowId: input.connection.burrowId,
    connectionId: input.connection.id,
    threadId: input.threadId,
    codeProjectId,
    title,
    origin: record?.origin ?? originWithoutRecord(input.source),
    why: input.why,
    source: input.source,
    mode: 'settled',
    at: services.clock(),
  });
}

/** What the agent hears when it settles a thread of the person's in a turn the person didn't start. */
export const NOT_YOURS_TO_SETTLE =
  'That T3 Code thread is the person’s own: Whombat didn’t start it. Settle it only when the person asks you to, in their own message; tell them it looks finished if you think it is.';

/** A turn the person's own message started: their ask, not a wake, a schedule, a member's turn or a report's. */
export async function personsAsk(
  services: Services,
  turn: { dispatch: Pick<DispatchRow, 'trigger' | 'askedById' | 'capped'>; reportTurn: boolean },
): Promise<boolean> {
  if (turn.reportTurn || !PERSONS_TURN.has(turn.dispatch.trigger)) return false;
  return !(await turnReadsAsMember(services.db, turn.dispatch));
}

/**
 * Why the agent's `t3_thread_organize` settle must not go through, in words it acts on; null when it may (or the call is
 * no settle). A thread Whombat didn't start (or never recorded) is the person's: settled only in a turn their own
 * message started. Every settle then passes the live check (`settleRefusal`).
 */
export async function agentSettleRefusal(
  services: Services,
  connection: CatalogConnectionRow,
  args: Record<string, unknown>,
  turn: { dispatch: Pick<DispatchRow, 'trigger' | 'askedById' | 'capped'>; reportTurn: boolean },
): Promise<string | null> {
  if (args.action !== 'settle') return null;
  if (typeof args.threadId === 'string' && args.threadId) {
    const record = await threadRecordOf(services.db, connection.id, args.threadId);
    if (record?.origin !== 'whombat' && !(await personsAsk(services, turn))) return NOT_YOURS_TO_SETTLE;
  }
  return settleRefusal(services, connection, args);
}
