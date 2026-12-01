/**
 * One ticket's new items for the help desk poller (docs/decisions/freshworks.md). A new ticket fires `ticket_created`.
 * The requester's own public answer (an email, the portal, a social channel; never a note, also not one they wrote)
 * fires `requester_replied`: every page of a ticket's conversations is read when the stats say the requester answered,
 * or, where the help desk gives no such stats, whenever the ticket changed, a long thread over several cycles, to its
 * last page. Each item carries its time by the box's clock (`DeskClocks`).
 */
import {
  type HelpdeskTrigger,
  type HelpdeskTriggerEvent,
  helpdeskPriority,
  helpdeskTicketUrl,
  helpdeskTriggerMatches,
} from '@whombat/core';
import type { Budget, Collector } from './budget';
import {
  type Desk,
  DeskProblem,
  type DeskTicket,
  isRequesterAnswer,
  PAGE_CREDITS,
  TICKET_CREDITS,
} from './client';
import type { DeskClocks } from './clock';
import { HELPDESK_EXCERPT_MAX, type HelpdeskNewItem } from './commands';
import type { NewestCopies } from './copies';
import type { GroupNames } from './groups';
import { clipText, HELPDESK_NAME_MAX, HELPDESK_SUBJECT_MAX } from './items';
import type { Listened } from './store';

/** What a list covers: tickets updated from `windowStart`, made or answered from the baseline on. */
export interface Window {
  windowStart: Date;
  baseline: Date;
}

/** What reading one connection in one cycle works with. */
export interface TicketContext {
  id: string;
  desk: Desk;
  listened: Listened;
  budget: Budget;
  collector: Collector;
  clocks: DeskClocks;
  groups: GroupNames;
  /** The newest update of each ticket seen: every read takes its copies in, and nothing older decides. */
  copies: NewestCopies;
}

/** A ticket whose conversations are read over several cycles, and the page to go on from. */
export type Thread = { ticketId: string; page: number };

/** A thread kept in a cursor, when it is one. */
export function threadOf(v: unknown): Thread | null {
  const t = v as Partial<Thread> | null;
  return t && typeof t.ticketId === 'string' && Number.isSafeInteger(t.page) && (t.page ?? 0) >= 1
    ? { ticketId: t.ticketId, page: t.page as number }
    : null;
}

/**
 * Why a ticket is kept apart: the key's agent isn't let see the ticket or its conversations (a 403: moved where it
 * can't see), or its group, which an automation may need; or the help desk showed a copy older than one already seen
 * (its copies catching up). Without one: a later page of its conversations it won't show (a limit of its own).
 */
export type CutReason = 'forbidden' | 'group' | 'lagging';

/**
 * The help desk won't show one ticket in full, or as it is now: nothing is decided on it, and it is kept apart and
 * tried again from `page`, so the list goes on.
 */
export class CutShort extends Error {
  override name = 'CutShort';
  constructor(
    readonly page: number,
    readonly reason: CutReason | null = null,
  ) {
    super('The help desk didn’t show this ticket in full.');
  }
}

/** Where a ticket cut short goes on from: where its thread was read to, if it was; the thread is let go. */
function cut(ticketId: string, state: { thread: Thread | null }, reason: CutReason): CutShort {
  const page = state.thread?.ticketId === ticketId ? state.thread.page : 1;
  if (state.thread?.ticketId === ticketId) state.thread = null;
  return new CutShort(page, reason);
}

/**
 * The help desk didn't let the key's agent see this one ticket (a 403). A 401 is the key itself, refused whatever it
 * reads: a problem of the whole connection.
 */
const forbidden = (err: unknown) => err instanceof DeskProblem && err.code === 'forbidden';

/**
 * A ticket's own read, with its stats when asked, taken into `copies`. A 403 cuts the ticket short, and so does a
 * copy older than one already seen: what decides an automation comes from the newest copy, never an older one.
 */
export async function ownRead(
  ctx: Pick<TicketContext, 'desk' | 'copies'>,
  ticketId: string,
  state: { thread: Thread | null },
  stats = false,
): Promise<DeskTicket> {
  const ticket = await ctx.desk.ticket(ticketId, stats).catch((err: unknown) => {
    throw forbidden(err) ? cut(ticketId, state, 'forbidden') : err;
  });
  if (!ctx.copies.take(ticket)) throw cut(ticketId, state, 'lagging');
  return ticket;
}

/** A ticket made within what the list covers, and not before the baseline. */
export const isNew = (t: DeskTicket, w: Window) => t.createdAt >= w.baseline && t.createdAt >= w.windowStart;

/**
 * Whether a trigger listens to `event` on this ticket. What isn't known yet doesn't count against it: the group and
 * type a list of every workspace leaves out (`partial`), and the group's name while it is `undefined`.
 */
export function listens(
  connectionId: string,
  triggers: readonly HelpdeskTrigger[],
  event: HelpdeskTriggerEvent,
  ticket: DeskTicket,
  groupName: string | null | undefined,
): boolean {
  return triggers.some((t) => {
    if (t.event !== event) return false;
    let trigger: HelpdeskTrigger = t;
    if (ticket.partial) trigger = { ...t, groupId: undefined, groupName: undefined, ticketType: undefined };
    else if (groupName === undefined && !t.groupId) trigger = { ...t, groupName: undefined };
    return helpdeskTriggerMatches(trigger, {
      kind: 'helpdesk',
      connectionId,
      event,
      priority: helpdeskPriority(ticket.priority),
      groupId: ticket.groupId,
      groupName: groupName ?? null,
      ticketType: ticket.type,
    });
  });
}

/**
 * A ticket's new items, into the collector: its creation, and its requester's answers. When everything about it was
 * read and every new item fit, the copy it was decided on (its own read's when that is newer than `listedTicket`);
 * else null. `state.thread` keeps where reading a long thread stopped, to go on from there. Throws `CutShort` when the
 * help desk refuses the key's agent this ticket (a 403) or the group an automation needs, shows a copy of it older
 * than one seen, or won't show a later page of its thread.
 */
export async function ticketItems(
  ctx: TicketContext,
  w: Window,
  listedTicket: DeskTicket,
  borrow: boolean,
  state: { thread: Thread | null },
): Promise<DeskTicket | null> {
  const { id, desk, budget, collector } = ctx;
  const { triggers, row } = ctx.listened;
  let ticket = listedTicket;
  const isFor = (event: HelpdeskTriggerEvent, groupName: string | null | undefined) =>
    listens(id, triggers, event, ticket, groupName);

  // A new ticket: made after the baseline, and within what this list covers (one made long ago and changed now
  // isn't). The requester's answers: when the stats (where the help desk gives them) say the requester answered
  // within what this list covers; without them any change may be one, so the conversations say.
  const mayFire = () => {
    const answered = ticket.requesterRespondedAt;
    return {
      created: isNew(ticket, w) && isFor('ticket_created', undefined),
      replied:
        !!ticket.requesterId &&
        isFor('requester_replied', undefined) &&
        (answered === undefined ||
          (answered !== null && answered >= w.windowStart && answered >= w.baseline)),
    };
  };
  let { created: maybeCreated, replied: maybeReplied } = mayFire();
  if (!maybeCreated && !maybeReplied) return ticket;

  // The ticket itself, for what the list left out: a new ticket's text and who asked, and, from a list of every
  // workspace (which carries only the fields they all share), the group and type a trigger may filter on.
  const filters = triggers.some((t) => t.groupId || t.groupName || t.ticketType);
  if (
    (maybeCreated && (ticket.description === null || !ticket.requesterName)) ||
    (ticket.partial && filters)
  ) {
    if (!budget.allows(TICKET_CREDITS, borrow)) return null;
    // A copy older than one seen may say another priority, group, type or requester: the ticket is kept apart.
    const full = await ownRead(ctx, ticket.id, state);
    ticket =
      full.updatedAt > ticket.updatedAt
        ? { ...full, requesterName: full.requesterName ?? ticket.requesterName }
        : {
            ...ticket,
            description: full.description ?? ticket.description,
            requesterName: ticket.requesterName ?? full.requesterName,
            ...(ticket.partial ? { groupId: full.groupId, type: full.type, partial: false } : {}),
          };
    // Its own read may say another priority, requester, group or type: what may fire is weighed again on it.
    ({ created: maybeCreated, replied: maybeReplied } = mayFire());
    if (!maybeCreated && !maybeReplied) return ticket;
  }

  // The group's name. The item is the same for every automation on the help desk, so while any trigger that names
  // the group may fire on it, the ticket waits for the name; otherwise it is only for the run's words, read when the
  // budget allows.
  const byName = triggers.filter((t) => t.groupName && !t.groupId);
  const needed =
    (maybeCreated && listens(id, byName, 'ticket_created', ticket, undefined)) ||
    (maybeReplied && listens(id, byName, 'requester_replied', ticket, undefined));
  let groupName: string | null = null;
  if (ticket.groupId) {
    const known = await ctx.groups.of(id, desk, ticket, budget, needed && borrow).catch((err: unknown) => {
      // A group the key's agent isn't let see: a trigger that names a group can't be told whether it is this one, so
      // the ticket is kept apart (the others go on); for the item's words alone it goes without the name.
      if (!forbidden(err)) throw err;
      if (needed) throw cut(ticket.id, state, 'group');
      return null;
    });
    if (known === undefined && needed) return null;
    groupName = known ?? null;
  }
  const created = maybeCreated && isFor('ticket_created', groupName);
  const replied = maybeReplied && isFor('requester_replied', groupName);
  if (!created && !replied) return ticket;

  const item = (event: HelpdeskTriggerEvent, key: string, text: string, at: Date): HelpdeskNewItem => ({
    key,
    event,
    ticketId: ticket.id,
    subject: clipText(ticket.subject, HELPDESK_SUBJECT_MAX),
    requester: clipText(ticket.requesterName ?? '', HELPDESK_NAME_MAX),
    priority: ticket.priority,
    status: ticket.status,
    ticketType: ticket.type ? clipText(ticket.type, 200) : null,
    groupId: ticket.groupId,
    groupName: groupName ? clipText(groupName, 200) : null,
    excerpt: clipText(text.trim(), HELPDESK_EXCERPT_MAX),
    url: helpdeskTicketUrl(row.baseUrl, ticket.id),
    happenedAt: ctx.clocks.boxTime(id, at).toISOString(),
  });
  if (
    created &&
    !(await collector.add([
      item('ticket_created', `created:${ticket.id}`, ticket.description ?? '', ticket.createdAt),
    ]))
  )
    return null;
  if (!replied) return ticket;

  // Every page to the last the help desk shows, as a long thread's newest answers are on it; the budget decides how
  // many a cycle. A thread read over several cycles goes on from the page before where it stopped, so an answer that
  // a deleted one moved back onto it is read too.
  const resume = state.thread?.ticketId === ticket.id ? state.thread.page : 1;
  let page = Math.max(1, resume - 1);
  // Done with the thread here: read to its end, or cut short by the help desk and kept apart by the caller.
  let over = false;
  try {
    for (; ; page++) {
      if (!budget.allows(PAGE_CREDITS, borrow)) return null;
      const { conversations, more } = await desk.conversations(ticket.id, page).catch((err: unknown) => {
        // A later page the help desk won't show, or any the key's agent may no longer see: the caller keeps the
        // ticket apart to try again later. (A first page not found means a ticket gone, as its own read would.)
        const later =
          page > 1 && err instanceof DeskProblem && (err.code === 'not_found' || err.code === 'rejected');
        if (later || forbidden(err)) {
          over = true;
          throw new CutShort(page, forbidden(err) ? 'forbidden' : null);
        }
        throw err;
      });
      const answers = conversations
        .filter(
          (c) =>
            isRequesterAnswer(desk.product, c, ticket.requesterId) &&
            c.createdAt >= w.baseline &&
            c.createdAt >= w.windowStart,
        )
        .map((c) => item('requester_replied', `reply:${c.id}`, c.body, c.createdAt));
      // What didn't fit comes next time, from this page.
      if (!(await collector.add(answers))) return null;
      if (!more) break;
    }
    over = true;
    return ticket;
  } finally {
    if (over) {
      if (state.thread?.ticketId === ticket.id) state.thread = null;
    } else if (page > 1 || state.thread?.ticketId === ticket.id) state.thread = { ticketId: ticket.id, page };
  }
}
