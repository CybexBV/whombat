/**
 * What Finance gave back never shows on the desk screen (docs/decisions/finance.md): the screen stands in a room and
 * says its answers aloud. A Finance answer or card in a desk conversation (one the owner's phone turn left in the desk
 * thread, or one a turn with Finance in view posted there) shows, and is said, as one fixed line in the person's
 * language, with nothing of its own: no card, files, previews, quick replies or “More detail”. The words of a turn
 * with Finance in view working there stay off the screen too. Questions asked at the desk never get Finance at all
 * (`finance/module.ts`, `ownersOwnTurn`).
 */
import type { Message } from '@whombat/core';
import { desc, eq, type SQL } from 'drizzle-orm';
import type { Db } from '../db/client';
import { messageColumns, messages } from '../db/schema/index';
import { assistantCalled } from '../home/assistant-name';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { financeMarked } from '../runtime/finance-mark';
import type { Services } from '../services';
import type { DeskAnswer } from './talk';

/** The line the screen shows and says for a Finance answer: who answered, in Finance. */
export async function deskFinanceLine(services: Services, agentName: string | null): Promise<string> {
  const locale = await burrowLocale(services);
  return tServer(locale, 'finance.answer.notice', { agent: assistantCalled(agentName, true, locale) });
}

/**
 * The answer as the screen may show and say it: a Finance answer or card as the line. Its words came from the bus, so
 * its row is read again: one deleted meanwhile, whose mark can't be read any more, is dropped (the talk ends without an
 * answer), never said as ordinary words.
 */
export async function deskAnswer(
  services: Services,
  answer: DeskAnswer,
  agentName: string | null,
): Promise<DeskAnswer> {
  if (answer.kind !== 'answered' || !answer.messageId) return answer;
  const [row] = await services.db
    .select({ finance: financeMarked })
    .from(messages)
    .where(eq(messages.id, answer.messageId));
  if (!row) return { kind: 'failed' };
  return row.finance ? { ...answer, text: await deskFinanceLine(services, agentName) } : answer;
}

/** A Finance answer as the screen may hold it: the line, and nothing else of the message. */
export function asDeskLine(m: Message, line: string): Message {
  return {
    ...m,
    text: line,
    mentions: [],
    card: null,
    suggestions: [],
    more: null,
    attachments: [],
    reactions: [],
    earlierCard: null,
    movedCard: null,
    jobResult: null,
    vaultSaved: [],
    asks: false,
  };
}

/**
 * The newest `limit` messages `where` names, oldest first, and which are Finance answers or cards: each mark is read
 * with its words, so a message deleted right after this read still shows as the line.
 */
export async function deskRows(db: Db, where: SQL | undefined, limit: number) {
  const read = await db
    .select({ row: messageColumns, finance: financeMarked })
    .from(messages)
    .where(where)
    .orderBy(desc(messages.createdAt), desc(messages.ord))
    .limit(limit);
  return {
    rows: read.map((r) => r.row).reverse(),
    marked: new Set(read.filter((r) => r.finance).map((r) => r.row.id)),
  };
}

/**
 * The messages as the screen may show them: Finance answers and cards (`marked`, read with their words) as the line.
 */
export async function deskMessages(
  services: Services,
  shown: readonly Message[],
  marked: ReadonlySet<string>,
  agentName: string | null,
): Promise<Message[]> {
  if (!shown.some((m) => marked.has(m.id))) return [...shown];
  const line = await deskFinanceLine(services, agentName);
  return shown.map((m) => (marked.has(m.id) ? asDeskLine(m, line) : m));
}
