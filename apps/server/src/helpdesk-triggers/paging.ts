/**
 * Reading a help desk's list of tickets page by page without passing one by (docs/decisions/freshworks.md).
 *
 * Pages mustn't shift under the reader, as they do when a ticket is deleted. Freshdesk lists the oldest update first,
 * and after each page read whole the list starts again from that page's last update (less a second), so the reader
 * stays on its first pages. Where it has to go on by position (Freshservice lists only by creation; on Freshdesk, a
 * page whose tickets all changed within that second), each read overlaps the last by at least ten tickets and must show
 * one of them unchanged: then nothing between them was passed by; a read that doesn't is read again from the list's
 * start.
 *
 * Tickets with the same time may come in another order on each read (the help desks promise no order among them). So a
 * read's last tickets that share one time count as unread: the next read starts again at the first of them, and its
 * proof is a ticket from before them. Where one time fills a whole read, the reader goes on by position, and before
 * the list moves past that time it is read once more from its start: a pass that finds nothing new there shows none
 * was passed by. A help desk may even list such tickets in another order on each page, so no read shows the last
 * one's: after a few restarts the list goes on without that proof, and gets the same pass before it moves on.
 */
import type { HelpdeskProduct } from '@whombat/core';
import { DESK_PER_PAGE, type DeskPage, type DeskTicket } from './client';

/** How far before the cursor each list starts: the help desks round to the second and may show an update late. */
export const HELPDESK_OVERLAP_MS = 2 * 60_000;
/** Tickets remembered as looked at, besides those on the reads around the position. */
export const SEEN_MAX = 2000;
/** The fewest tickets a read past a list's start shares with the read before it. */
const READ_OVERLAP = 10;
/** The fewest tickets a read past a list's start asks for. */
const PER_PAGE_MIN = 50;
/** Freshdesk shows only a list's first 300 pages. */
export const FRESHDESK_PAGES_MAX = 300;
/** How many more passes a list gets, at most, to show no ticket sharing one time with a run of others was passed by. */
export const TIE_CHECKS = 2;
/**
 * How often a list is read again from its start, at most, because a read showed none of the last one's tickets; after
 * that it goes on without that proof (the help desk lists tickets with the same time in another order on each page).
 */
export const RESTARTS_MAX = 3;

/** One read of a list: its page, how many it asks for, and its first ticket's place in the list. */
export interface Block {
  page: number;
  perPage: number;
  start: number;
}

/** The last page of a list the help desk shows. */
export const lastPage = (product: HelpdeskProduct) =>
  product === 'freshdesk' ? FRESHDESK_PAGES_MAX : Number.POSITIVE_INFINITY;

/**
 * The read after the first `position` tickets of a list: one that overlaps them by at least `READ_OVERLAP` and goes as
 * far past them as a page size from 50 to 100 allows (the help desks only page by whole pages of one size), up to the
 * last page the help desk shows. Null when no such read goes past them.
 */
export function nextBlock(position: number, maxPage = Number.POSITIVE_INFINITY): Block | null {
  if (position <= 0) return { page: 1, perPage: DESK_PER_PAGE, start: 0 };
  const from = Math.max(0, position - READ_OVERLAP);
  let best: Block | null = null;
  for (let perPage = DESK_PER_PAGE; perPage >= PER_PAGE_MIN; perPage--) {
    const page = Math.floor(from / perPage) + 1;
    const end = page * perPage;
    if (page <= maxPage && end > position && end > (best ? best.start + best.perPage : 0))
      best = { page, perPage, start: end - perPage };
  }
  return best;
}

/** The time a list is in order of: Freshdesk's by last update, Freshservice's by when tickets were made. */
export const orderOf = (product: HelpdeskProduct) => (t: DeskTicket) =>
  (product === 'freshdesk' ? t.updatedAt : t.createdAt).getTime();

/** A ticket's update, as it is remembered when looked at. */
export const lookedAt = (t: DeskTicket) => t.updatedAt.toISOString();

/** A remembered update's time; `~` before it marks a ticket to look at once more. */
export const seenTime = (v: string) => Date.parse(v.startsWith('~') ? v.slice(1) : v);

/** Tickets by id with their update, as kept in a cursor, when they are. */
export function ticketMap(v: unknown): Record<string, string> | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  return Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'));
}

const anchorsFrom = (tickets: readonly DeskTicket[]) =>
  Object.fromEntries(tickets.map((t) => [t.id, lookedAt(t)]));

/** Where a list goes on by position after a read whose tickets are all looked at. */
export interface Onward {
  position: number;
  /** The tickets the next read must show one of, unchanged. */
  anchors: Record<string, string>;
  /** One time filled the read past the last position: it went on by position through tickets that share a time. */
  tie: number | null;
}

/**
 * Where a list goes on after `bare`, read as `block` when `position` tickets were looked at before it: from the first
 * of its last tickets that share one time, as their order may change, with the tickets before them as proof. When
 * those tickets fill the read past `position`, on past them all by position (`tie`, their time).
 */
export function onward(product: HelpdeskProduct, block: Block, bare: DeskPage, position: number): Onward {
  const order = orderOf(product);
  const last = bare.tickets.at(-1);
  const before = last ? bare.tickets.filter((t) => order(t) < order(last)) : [];
  const groupStart = block.start + before.length;
  if (groupStart > position) return { position: groupStart, anchors: anchorsFrom(before), tie: null };
  return {
    position: block.start + bare.count,
    anchors: anchorsFrom(bare.tickets),
    tie: last ? order(last) : null,
  };
}

/**
 * Going on by position through tickets that share one time: `open` when this pass over the list looked at tickets of
 * such a run that the passes before it didn't show (on the first pass, any), so another pass must show none was passed
 * by; `checks`, the passes made for that.
 */
export interface Ties {
  checks: number;
  open: boolean;
}

/** Ties kept in a cursor, when they are. */
export function tiesOf(v: unknown): Ties | null {
  const t = v as Partial<Ties> | null;
  return t && Number.isSafeInteger(t.checks) && typeof t.open === 'boolean'
    ? { checks: t.checks as number, open: t.open }
    : null;
}

/**
 * The tickets remembered: those updated within the overlap before the cursor or later, the newest `SEEN_MAX`.
 */
export function trimSeen(seen: Readonly<Record<string, string>>, since: Date): Record<string, string> {
  const from = since.getTime() - HELPDESK_OVERLAP_MS;
  const kept = Object.entries(seen)
    .filter(([, at]) => seenTime(at) >= from)
    .sort(([, a], [, b]) => seenTime(b) - seenTime(a))
    .slice(0, SEEN_MAX);
  return Object.fromEntries(kept);
}
