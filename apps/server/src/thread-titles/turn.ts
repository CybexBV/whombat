/**
 * A title turn (trigger `thread_title`; docs/decisions/thread-titles.md): what it is told (`DispatchContext.threadTitle`):
 * the thread's words as data and the title it has now, read when the turn is claimed. Its one tool is `thread_title`.
 */
import type { ThreadTitleContext } from '@whombat/core';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client';
import { messages, principals } from '../db/schema/index';
import type { DispatchRow } from '../runtime/context';
import { titleOfTurn } from './commands';
import { type TitleSource, titleContext } from './rules';

/** The newest replies a title turn may read; `titleContext` keeps what fits. */
const REPLIES_READ = 80;

const lineColumns = {
  text: messages.text,
  attachmentIds: messages.attachmentIds,
  quiet: messages.quiet,
  finance: messages.finance,
  outsidersRun: messages.outsidersRun,
  kind: principals.kind,
};
type LineRow = {
  text: string;
  attachmentIds: string[];
  quiet: boolean;
  finance: boolean;
  outsidersRun: boolean;
  kind: string | null;
};

/**
 * What of a message the title turn reads. Left out: quiet automation requests, words outsiders' input steered, and the
 * assistant's words that carried the owner's Finance figures.
 */
function sourceOf(row: LineRow): TitleSource[] {
  if (row.quiet || row.outsidersRun) return [];
  const who = row.kind === 'person' ? 'person' : 'assistant';
  if (row.finance && who === 'assistant') return [];
  return [{ who, text: row.text, files: row.attachmentIds.length }];
}

/** `DispatchContext.threadTitle`: the thread the turn names, or null when it isn't one (or the thread is gone). */
export async function threadTitleContextOf(
  db: Db,
  dispatch: Pick<DispatchRow, 'id' | 'trigger' | 'burrowId'>,
): Promise<ThreadTitleContext | null> {
  if (dispatch.trigger !== 'thread_title') return null;
  const row = await titleOfTurn(db, dispatch.burrowId, dispatch.id);
  if (!row?.turn) return null;
  const [roots, replies] = await Promise.all([
    db
      .select(lineColumns)
      .from(messages)
      .leftJoin(principals, eq(principals.id, messages.authorId))
      .where(and(eq(messages.id, row.rootId), isNull(messages.deletedAt))),
    db
      .select(lineColumns)
      .from(messages)
      .leftJoin(principals, eq(principals.id, messages.authorId))
      .where(and(eq(messages.threadRootId, row.rootId), isNull(messages.deletedAt)))
      .orderBy(desc(messages.ord))
      .limit(REPLIES_READ),
  ]);
  const root = roots[0];
  if (!root) return null;
  const sources = [root, ...replies.reverse()].flatMap(sourceOf);
  return titleContext(row.turn, row.title, sources);
}
