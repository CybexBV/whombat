/**
 * What Finance gave back never shows on the desk screen (docs/decisions/finance.md): the screen stands in a room and
 * says its answers aloud. A Finance answer or card in a desk conversation (one the owner's phone turn left in the desk
 * thread, or one a turn with Finance in view posted there) shows, and is said, as one fixed line in the person's
 * language, with nothing of its own: no card, files, previews, quick replies or “More detail”. The words of a turn
 * with Finance in view working there stay off the screen too. Questions asked at the desk never get Finance at all
 * (`finance/module.ts`, `ownersOwnTurn`).
 */
import type { Message } from '@whombat/core';
import { and, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { messages } from '../db/schema/index';
import { assistantCalled } from '../home/assistant-name';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { financeMessage } from '../runtime/finance-mark';
import type { Services } from '../services';
import type { DeskAnswer } from './talk';

/** Which of these messages are Finance answers or Finance cards. */
export async function financeMarked(db: Db | Tx, ids: readonly string[]): Promise<ReadonlySet<string>> {
  if (!ids.length) return new Set();
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(financeMessage, inArray(messages.id, [...new Set(ids)])));
  return new Set(rows.map((r) => r.id));
}

/** The line the screen shows and says for a Finance answer: who answered, in Finance. */
export async function deskFinanceLine(services: Services, agentName: string | null): Promise<string> {
  const locale = await burrowLocale(services);
  return tServer(locale, 'finance.answer.notice', { agent: assistantCalled(agentName, true, locale) });
}

/** The answer as the screen may show and say it: a Finance answer or card as the line. */
export async function deskAnswer(
  services: Services,
  answer: DeskAnswer,
  agentName: string | null,
): Promise<DeskAnswer> {
  if (answer.kind !== 'answered' || !answer.messageId) return answer;
  if (!(await financeMarked(services.db, [answer.messageId])).size) return answer;
  return { ...answer, text: await deskFinanceLine(services, agentName) };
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

/** The messages as the screen may show them: Finance answers and cards as the line. */
export async function deskMessages(
  services: Services,
  shown: readonly Message[],
  agentName: string | null,
): Promise<Message[]> {
  const marked = await financeMarked(
    services.db,
    shown.map((m) => m.id),
  );
  if (!marked.size) return [...shown];
  const line = await deskFinanceLine(services, agentName);
  return shown.map((m) => (marked.has(m.id) ? asDeskLine(m, line) : m));
}
