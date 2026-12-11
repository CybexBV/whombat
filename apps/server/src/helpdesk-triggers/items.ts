/**
 * New tickets and customers' answers mirrored for help desk automations (docs/decisions/freshworks.md): trigger facts,
 * item keys, run headlines and the run's scope (`{{trigger.*}}`). What the customer wrote (the subject, their name, the
 * ticket's description or their answer) is defused and wrapped in `[[ticket …]] … [[/ticket]]` before it enters a
 * run's scope, as mail's is, so no step template can hand it to an agent unfenced.
 */
import {
  fenceTicketContent,
  fenceTicketField,
  HELPDESK_PRODUCT_NAMES,
  type HelpdeskProduct,
  type HelpdeskTriggerEvent,
  type HelpdeskTriggerFacts,
  helpdeskPriority,
  helpdeskStatus,
  isHelpdeskProduct,
  type JsonObject,
  TICKET_TRIGGER_TEXT_MAX,
} from '@whombat/core';
import { and, eq, inArray } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { helpdeskItems } from '../db/schema/index';

/** The signed events a help desk item starts: content-free, `{rowId, connectionId, ticketId}`. */
export const HELPDESK_TICKET_CREATED = 'helpdesk.ticket_created';
export const HELPDESK_REQUESTER_REPLIED = 'helpdesk.requester_replied';
export const HELPDESK_EVENT_TYPES: readonly string[] = [HELPDESK_TICKET_CREATED, HELPDESK_REQUESTER_REPLIED];

/**
 * How much before an automation began listening a ticket or an answer may seem to be and still count. The poller gives
 * each item's time by the box's clock (the help desk's time less the difference it measures between the clocks), taken
 * on the early side so an item never seems later than it was; this only allows for that measure's rounding and spread:
 * the help desk's times and clock are to the second.
 */
export const HELPDESK_SKEW_MS = 5_000;

/** The longest subject and requester name kept. */
export const HELPDESK_SUBJECT_MAX = 500;
export const HELPDESK_NAME_MAX = 200;

// biome-ignore lint/suspicious/noControlCharactersInRegex: removing NUL is the point.
const UNSTORABLE = /\u0000|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

/**
 * A help desk's text without what PostgreSQL can't store: a NUL, or a lone surrogate (half of an emoji's pair). An
 * event whose run can't be written would be read again forever, holding up every other one.
 */
export function wholeCharacters(text: string): string {
  return text.replace(UNSTORABLE, '');
}

/** Text cut to `max` UTF-16 units with “…”, never between the two halves of an emoji. */
export function clipText(text: string, max: number): string {
  const whole = wholeCharacters(text);
  if (whole.length <= max) return whole;
  let end = Math.max(0, max - 1);
  const last = whole.charCodeAt(end - 1);
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return `${whole.slice(0, end).trimEnd()}…`;
}

export type HelpdeskItemRow = typeof helpdeskItems.$inferSelect;

/** A mirrored item as the scan reads it. */
export interface MirroredHelpdeskItem {
  id: string;
  burrowId: string;
  connectionId: string;
  event: HelpdeskTriggerEvent;
  product: HelpdeskProduct;
  ticketId: string;
  subject: string;
  requester: string;
  priority: number | null;
  status: number | null;
  ticketType: string | null;
  groupId: string | null;
  groupName: string | null;
  excerpt: string;
  url: string;
  happenedAt: Date;
}

export function helpdeskItemOf(row: HelpdeskItemRow): MirroredHelpdeskItem | null {
  if (!isHelpdeskProduct(row.product)) return null;
  if (row.event !== 'ticket_created' && row.event !== 'requester_replied') return null;
  return {
    id: row.id,
    burrowId: row.burrowId,
    connectionId: row.connectionId,
    event: row.event,
    product: row.product,
    ticketId: row.ticketId,
    subject: row.subject,
    requester: row.requester,
    priority: row.priority,
    status: row.status,
    ticketType: row.ticketType,
    groupId: row.groupId,
    groupName: row.groupName,
    excerpt: row.excerpt,
    url: row.url,
    happenedAt: row.happenedAt,
  };
}

export async function mirroredHelpdeskItem(db: Db | Tx, rowId: string): Promise<MirroredHelpdeskItem | null> {
  const [row] = await db.select().from(helpdeskItems).where(eq(helpdeskItems.id, rowId));
  return row ? helpdeskItemOf(row) : null;
}

/**
 * Clears cached customer text (`excerpt`) for mirrored help desk items whose signed events were consumed by the
 * automation cursor. Runs inside the caller's transaction so clearing commits or rolls back atomically with the
 * cursor, even when no run started. No-ops without touching the database when `rowIds` is empty.
 */
export async function consumeHelpdeskItemContent(
  tx: Tx,
  burrowId: string,
  rowIds: readonly string[],
): Promise<void> {
  if (!rowIds.length) return;
  await tx
    .update(helpdeskItems)
    .set({ excerpt: '' })
    .where(and(eq(helpdeskItems.burrowId, burrowId), inArray(helpdeskItems.id, [...rowIds])));
}

/** One ticket, one thread: a customer's answers go on in the thread of the run for the new ticket. */
export function helpdeskItemKey(connectionId: string, ticketId: string): string {
  return `helpdesk:${connectionId}:${ticketId}`;
}

/** “Freshdesk ticket #123”: Whombat's own words for the ticket. */
export function helpdeskTicketTitle(item: Pick<MirroredHelpdeskItem, 'product' | 'ticketId'>): string {
  return `${HELPDESK_PRODUCT_NAMES[item.product]} ticket #${item.ticketId}`;
}

const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

/** The run list's short line (`AutomationTriggerInfo.summary`): what happened and on which ticket. */
export function helpdeskHeadline(
  item: Pick<MirroredHelpdeskItem, 'event' | 'product' | 'ticketId' | 'subject'>,
) {
  const title = helpdeskTicketTitle(item);
  const what = item.event === 'ticket_created' ? `New ${title}` : `Customer answered on ${title}`;
  const subject = oneLine(item.subject);
  return clipText(subject ? `${what}: “${subject}”` : what, 200);
}

/** What the scan's triggers read of an item. */
export function helpdeskFactsOf(item: MirroredHelpdeskItem): HelpdeskTriggerFacts {
  return {
    kind: 'helpdesk',
    connectionId: item.connectionId,
    event: item.event,
    priority: helpdeskPriority(item.priority),
    groupId: item.groupId,
    groupName: item.groupName,
    ticketType: item.ticketType,
  };
}

/** A help desk's own word (a type, a group name): on one line, short, and unable to open or close a block. */
function plainWord(text: string | null, max = 120): string {
  if (!text) return '';
  return clipText(oneLine(text).replace(/\[\[|\]\]/g, ''), max);
}

/**
 * The run's scope (`{{trigger.*}}`). What the customer wrote (`subject`, `requester`, `excerpt`, `text`) is fenced as
 * outsider data; Whombat's own words and the help desk's numbers (`title`, `number`, `url`, `priority`, `status`,
 * `type`, `group`, `product`) stay plain, so a step can say which ticket without carrying the customer's words.
 */
export function helpdeskItemScope(item: MirroredHelpdeskItem): JsonObject {
  const title = helpdeskTicketTitle(item);
  const number = Number(item.ticketId);
  return {
    kind: 'helpdesk',
    connectionId: item.connectionId,
    product: HELPDESK_PRODUCT_NAMES[item.product],
    event: item.event,
    ticketId: item.ticketId,
    ...(Number.isSafeInteger(number) ? { number } : {}),
    title,
    url: item.url,
    priority: helpdeskPriority(item.priority) ?? '',
    status: helpdeskStatus(item.status) ?? '',
    type: plainWord(item.ticketType),
    group: plainWord(item.groupName ?? item.groupId),
    receivedAt: item.happenedAt.toISOString(),
    subject: fenceTicketField('subject', item.subject || '(no subject)', HELPDESK_SUBJECT_MAX),
    requester: fenceTicketField('requester', item.requester || '(unknown)', HELPDESK_NAME_MAX),
    excerpt: fenceTicketField('excerpt', item.excerpt, TICKET_TRIGGER_TEXT_MAX),
    text: fenceTicketContent({
      title,
      requester: item.requester,
      subject: item.subject,
      text: item.excerpt,
    }),
  };
}

/**
 * A help desk run's scope without what the customer wrote at length (`excerpt`, `text`), once no step may read it any
 * more; null when it is no help desk run's or holds none. The subject and the requester's name stay, as mail's sender
 * and subject do.
 */
export function stripHelpdeskScopeContent(scope: JsonObject | null | undefined): JsonObject | null {
  if (!scope || (scope as { kind?: unknown }).kind !== 'helpdesk') return null;
  if (!('excerpt' in scope) && !('text' in scope)) return null;
  const { excerpt: _excerpt, text: _text, ...kept } = scope as Record<string, unknown>;
  return kept as JsonObject;
}
