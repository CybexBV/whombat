/**
 * Help desk automations on a Freshdesk or Freshservice connection (docs/decisions/freshworks.md): what a signed
 * `helpdesk.ticket_created` or `helpdesk.requester_replied` tells triggers, whether it fires one, the help desks'
 * numbers in words, and the trigger in plain words. Pure; the server, the web and the phone share it.
 */
import type {
  HelpdeskPriority,
  HelpdeskTicketType,
  HelpdeskTrigger,
  HelpdeskTriggerEvent,
} from '../domain/automation.js';
import { type CoreTranslator, coreTranslator } from '../i18n/catalog.js';

/** The connections a help desk trigger listens to. */
export const HELPDESK_CATALOG_IDS = ['freshdesk', 'freshservice'] as const;
export type HelpdeskProduct = (typeof HELPDESK_CATALOG_IDS)[number];

export function isHelpdeskProduct(catalogId: string): catalogId is HelpdeskProduct {
  return (HELPDESK_CATALOG_IDS as readonly string[]).includes(catalogId);
}

/** The product's name, for Whombat's own words (“Freshdesk ticket #123”). */
export const HELPDESK_PRODUCT_NAMES: Record<HelpdeskProduct, string> = {
  freshdesk: 'Freshdesk',
  freshservice: 'Freshservice',
};

/** Priorities as both help desks number them. */
const PRIORITIES: Record<number, HelpdeskPriority> = { 1: 'low', 2: 'medium', 3: 'high', 4: 'urgent' };

/** A ticket's priority from the help desk's number; null for one it doesn't use. */
export function helpdeskPriority(value: unknown): HelpdeskPriority | null {
  return typeof value === 'number' ? (PRIORITIES[value] ?? null) : null;
}

/** The statuses both help desks have; an account's own statuses (6 and up in Freshdesk) have no word here. */
export type HelpdeskStatus = 'open' | 'pending' | 'resolved' | 'closed';
const STATUSES: Record<number, HelpdeskStatus> = { 2: 'open', 3: 'pending', 4: 'resolved', 5: 'closed' };

export function helpdeskStatus(value: unknown): HelpdeskStatus | null {
  return typeof value === 'number' ? (STATUSES[value] ?? null) : null;
}

/** Freshservice's ticket type (“Incident”, “Service Request”) as a trigger names it; null for anything else. */
export function helpdeskTicketType(type: string | null | undefined): HelpdeskTicketType | null {
  const key = (type ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ');
  if (key === 'incident') return 'incident';
  if (key === 'service request') return 'service_request';
  return null;
}

/** The ticket's page for the help desk's agents, under the connection's own address. */
export function helpdeskTicketUrl(baseUrl: string, ticketId: string | number): string {
  return `${baseUrl.replace(/\/+$/, '')}/a/tickets/${encodeURIComponent(String(ticketId))}`;
}

/** A new ticket or a customer's answer as triggers read it. */
export interface HelpdeskTriggerFacts {
  kind: 'helpdesk';
  connectionId: string;
  event: HelpdeskTriggerEvent;
  priority: HelpdeskPriority | null;
  groupId: string | null;
  /** The group's name, when the box knows it. */
  groupName: string | null;
  /** The help desk's own word for the ticket's type (“Incident”, “Question”); null when it has none. */
  ticketType: string | null;
}

const nameKey = (name: string) => name.trim().toLocaleLowerCase('en').replace(/\s+/g, ' ');

/**
 * Whether a ticket fires the trigger: the same connection and event, a priority it names, its group (by id; by name,
 * without case, when it names only a name) and, on Freshservice, its type.
 */
export function helpdeskTriggerMatches(trigger: HelpdeskTrigger, facts: HelpdeskTriggerFacts): boolean {
  if (facts.connectionId !== trigger.connectionId || facts.event !== trigger.event) return false;
  if (trigger.priorities && (!facts.priority || !trigger.priorities.includes(facts.priority))) return false;
  if (trigger.groupId) {
    if (facts.groupId !== trigger.groupId) return false;
  } else if (trigger.groupName) {
    if (!facts.groupName || nameKey(facts.groupName) !== nameKey(trigger.groupName)) return false;
  }
  if (trigger.ticketType && helpdeskTicketType(facts.ticketType) !== trigger.ticketType) return false;
  return true;
}

/** Problems with a help desk trigger the schema can't see (empty when there are none). */
export function helpdeskTriggerProblems(trigger: Pick<HelpdeskTrigger, 'priorities'>): string[] {
  if (trigger.priorities && new Set(trigger.priorities).size !== trigger.priorities.length)
    return ['priorities: each priority only once.'];
  return [];
}

/** Highest first, as people say them (“urgent or high”). */
const PRIORITY_ORDER: readonly HelpdeskPriority[] = ['urgent', 'high', 'medium', 'low'];

function orList(tr: CoreTranslator, parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? '';
  return tr.t('recipe.or', { items: parts.slice(0, -1).join(', '), last: parts.at(-1) ?? '' });
}

/** A priority in words (“urgent”, “hoog”). */
export function helpdeskPriorityWord(priority: HelpdeskPriority, locale?: string | null): string {
  return coreTranslator(locale).t(`helpdeskWhen.priority.${priority}`);
}

/**
 * “When a new ticket comes in on Acme Support”, “When a customer answers on Acme Support”: the trigger in a few words,
 * for rows, plan cards and automation pages. Its filters are `helpdeskTriggerDetail`'s.
 */
export function helpdeskWhenText(
  trigger: Pick<HelpdeskTrigger, 'event'>,
  connection?: string,
  locale?: string | null,
): string {
  const tr = coreTranslator(locale);
  const base = trigger.event === 'ticket_created' ? 'helpdeskWhen.created' : 'helpdeskWhen.replied';
  return connection ? tr.t(base, { connection }) : tr.t(`${base}Any`);
}

/** The trigger's filters, each in a few words (“Priority urgent or high”, “Group Billing”, “Incidents only”). */
export function helpdeskFilterWords(
  trigger: Pick<HelpdeskTrigger, 'priorities' | 'groupId' | 'groupName' | 'ticketType'>,
  locale?: string | null,
): string[] {
  const tr = coreTranslator(locale);
  const words: string[] = [];
  if (trigger.priorities?.length) {
    const named = PRIORITY_ORDER.filter((p) => trigger.priorities?.includes(p)).map((p) =>
      tr.t(`helpdeskWhen.priority.${p}`),
    );
    words.push(tr.t('helpdeskWhen.priority', { priorities: orList(tr, named) }));
  }
  const group = trigger.groupName ?? trigger.groupId;
  if (group) words.push(tr.t('helpdeskWhen.group', { group }));
  if (trigger.ticketType === 'incident') words.push(tr.t('helpdeskWhen.incidents'));
  if (trigger.ticketType === 'service_request') words.push(tr.t('helpdeskWhen.serviceRequests'));
  return words;
}

/** The filters under the plan card's line (“Priority urgent or high · Group Billing”); null when it has none. */
export function helpdeskTriggerDetail(
  trigger: Pick<HelpdeskTrigger, 'priorities' | 'groupId' | 'groupName' | 'ticketType'>,
  locale?: string | null,
): string | null {
  return helpdeskFilterWords(trigger, locale).join(' · ') || null;
}

/** The trigger and its filters on one line, for summaries and the list's chip. */
export function helpdeskSummary(
  trigger: HelpdeskTrigger,
  connection?: string,
  locale?: string | null,
): string {
  return [helpdeskWhenText(trigger, connection, locale), ...helpdeskFilterWords(trigger, locale)].join(' · ');
}
