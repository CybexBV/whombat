/**
 * Reading a Freshdesk or Freshservice help desk for its automations (docs/decisions/freshworks.md): the tickets updated
 * since a time (Freshdesk's oldest update first, Freshservice's oldest made first), one ticket, a ticket's
 * conversations, the groups, and the help desk's own clock.
 * Both speak API v2 with the same shapes, except that Freshservice wraps its lists in an object (`{tickets: […]}`) and
 * has workspaces: its list is read across all of them. Each read reports the API credits it cost (the help desk's own
 * count when it says it), as the account's per-minute limit counts credits, not requests. Answers are read defensively:
 * whatever doesn't parse is left out, never trusted, and text loses half characters before anything keeps it.
 */
import type { HelpdeskProduct } from '@whombat/core';
import { wholeCharacters } from './items';

/** An answer as the reader needs it. */
export interface DeskAnswer {
  status: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: Buffer;
}

/** One GET as the connection (its address, its key). */
export type DeskFetch = (url: string) => Promise<DeskAnswer>;

/**
 * Why a read failed, in a code the poller acts on and words for the cursor's `problem`: `refused`, the key itself (a
 * 401); `forbidden`, something the key's agent isn't let see (a 403).
 */
export type DeskProblemCode =
  | 'rate_limited'
  | 'refused'
  | 'forbidden'
  | 'not_found'
  | 'rejected'
  | 'unreachable';

export class DeskProblem extends Error {
  override name = 'DeskProblem';
  constructor(
    readonly code: DeskProblemCode,
    message: string,
    /** For `rate_limited`: how long the help desk asked to wait (its `Retry-After`). */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
  }
}

/** A ticket as the list (or a ticket's own read) says it. */
export interface DeskTicket {
  id: string;
  subject: string;
  requesterId: string | null;
  /** The requester's name, when the answer embedded the requester. */
  requesterName: string | null;
  priority: number | null;
  status: number | null;
  type: string | null;
  groupId: string | null;
  /** Freshservice's workspace of the ticket; null without workspaces (and on Freshdesk). */
  workspaceId: string | null;
  /**
   * The answer left out the group or the type: a Freshservice list of every workspace carries only the fields they all
   * share, so the ticket's own read says them.
   */
  partial: boolean;
  /** The ticket's description as plain text, when the answer carried it. */
  description: string | null;
  createdAt: Date;
  updatedAt: Date;
  /**
   * When the requester last answered, from the embedded stats: null when they never did, undefined when the answer
   * didn't say (no stats, or stats without it).
   */
  requesterRespondedAt?: Date | null;
}

/** One reply or note on a ticket. */
export interface DeskConversation {
  id: string;
  userId: string | null;
  private: boolean;
  /** How it came in, in the help desk's number (a reply or email, the portal, a note, a survey …); null when unsaid. */
  source: number | null;
  /** Whether it came from outside (an email to the help desk); null when unsaid. */
  incoming: boolean | null;
  body: string;
  createdAt: Date;
}

/** What the ticket list embeds: each costs the account two more API credits on every page read. */
export interface DeskListIncludes {
  /** Who asked, with their name. */
  requester: boolean;
  /** The stats, which say when the requester last answered. */
  stats: boolean;
  /** The description: Freshdesk lists it only when asked; Freshservice always does, for nothing. */
  description: boolean;
}

/** A list with nothing embedded: one credit. */
export const NO_INCLUDES: DeskListIncludes = { requester: false, stats: false, description: false };

/** One page of the ticket list. */
export interface DeskPage {
  tickets: DeskTicket[];
  /** The entries on the page, also any that couldn't be read: where the next page starts. */
  count: number;
  /** Whether a next page exists. */
  more: boolean;
  /** The help desk's clock when it answered (its `Date`); null when it didn't say. */
  at: Date | null;
}

/** Tickets on a page of the list, and conversations on a page of a ticket's. */
export const DESK_PER_PAGE = 100;

/* Parsing ----------------------------------------------------------------------------------------------------------- */

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);

/** A help desk id (a positive whole number) as a string; null for anything else. */
function idOf(v: unknown): string | null {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v > 0) return String(v);
  if (typeof v === 'string' && /^[1-9][0-9]{0,19}$/.test(v)) return v;
  return null;
}

function dateOf(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}

const textOf = (v: unknown): string | null => (typeof v === 'string' ? wholeCharacters(v) : null);
const intOf = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) ? v : null);

export function parseTicket(v: unknown): DeskTicket | null {
  if (!isObj(v)) return null;
  const id = idOf(v.id);
  const createdAt = dateOf(v.created_at);
  const updatedAt = dateOf(v.updated_at);
  if (!id || !createdAt || !updatedAt) return null;
  const requester = isObj(v.requester) ? v.requester : null;
  const ticket: DeskTicket = {
    id,
    subject: textOf(v.subject) ?? '',
    requesterId: idOf(v.requester_id) ?? idOf(requester?.id),
    requesterName: textOf(requester?.name)?.trim() || null,
    priority: intOf(v.priority),
    status: intOf(v.status),
    type: textOf(v.type)?.trim() || null,
    groupId: idOf(v.group_id),
    workspaceId: idOf(v.workspace_id),
    partial: !('group_id' in v) || !('type' in v),
    description: textOf(v.description_text),
    createdAt,
    updatedAt,
  };
  // Only when the stats name it: stats without it say nothing either way.
  if (isObj(v.stats) && 'requester_responded_at' in v.stats)
    ticket.requesterRespondedAt = dateOf(v.stats.requester_responded_at);
  return ticket;
}

export function parseConversation(v: unknown): DeskConversation | null {
  if (!isObj(v)) return null;
  const id = idOf(v.id);
  const createdAt = dateOf(v.created_at);
  if (!id || !createdAt) return null;
  return {
    id,
    userId: idOf(v.user_id),
    // Anything not plainly public counts as private: it never fires.
    private: v.private !== false,
    source: intOf(v.source),
    incoming: typeof v.incoming === 'boolean' ? v.incoming : null,
    body: textOf(v.body_text) ?? '',
    createdAt,
  };
}

/**
 * The sources that are the requester answering, from the conversations' documented numbers: Freshdesk's reply (their
 * email), tweet, Facebook post and e-commerce message; Freshservice's email. The portal's form (1, which Freshservice
 * documents and Freshdesk numbers alike) counts too. A note (2) never does, also one the requester wrote, nor a
 * survey's feedback, a forwarded email, a phone call, a status or meta entry: the documentation doesn't call them
 * answers.
 */
const ANSWER_SOURCES: Record<HelpdeskProduct, readonly number[]> = {
  freshdesk: [0, 1, 5, 7, 11],
  freshservice: [0, 1],
};

/** Whether a conversation is the requester's own answer: public, theirs, and come in as one. */
export function isRequesterAnswer(
  product: HelpdeskProduct,
  c: DeskConversation,
  requesterId: string | null,
): boolean {
  if (c.private || !requesterId || c.userId !== requesterId) return false;
  // Without a source (the list documents one), only what came in from outside.
  return c.source === null ? c.incoming === true : ANSWER_SOURCES[product].includes(c.source);
}

/** A list from an answer: Freshdesk's bare array, or Freshservice's under `key`. */
function listOf(json: unknown, key: string): unknown[] {
  if (Array.isArray(json)) return json;
  if (isObj(json) && Array.isArray(json[key])) return json[key] as unknown[];
  return [];
}

/* Reading ----------------------------------------------------------------------------------------------------------- */

const header = (a: DeskAnswer, name: string): string | null => {
  const v = a.headers[name] ?? a.headers[name.toLowerCase()];
  return Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
};

/** `Retry-After` in milliseconds (seconds, or an HTTP date); null when absent or unreadable. */
export function retryAfterMs(a: DeskAnswer, now: Date): number | null {
  const raw = header(a, 'retry-after')?.trim();
  if (!raw) return null;
  if (/^[0-9]+$/.test(raw)) return Number(raw) * 1000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : Math.max(0, at - now.getTime());
}

/** The credits an answer says its request cost (`X-RateLimit-Used-CurrentRequest`); null when it doesn't say. */
export function usedCredits(a: DeskAnswer): number | null {
  const raw = header(a, 'x-ratelimit-used-currentrequest')?.trim();
  if (!raw || !/^[0-9]+(\.[0-9]+)?$/.test(raw)) return null;
  return Math.ceil(Number(raw));
}

/** The embeds a list asks for: Freshservice lists the description without being asked. */
function listEmbeds(product: HelpdeskProduct, include: DeskListIncludes): string[] {
  return [
    ...(include.requester ? ['requester'] : []),
    ...(include.description && product === 'freshdesk' ? ['description'] : []),
    ...(include.stats ? ['stats'] : []),
  ];
}

/** A page of the ticket list in API credits: one, and two more for each embed (both help desks' documentation). */
export function listCredits(product: HelpdeskProduct, include: DeskListIncludes): number {
  return 1 + 2 * listEmbeds(product, include).length;
}

/** One ticket with its requester embedded: one credit, and one more for the embed. */
export const TICKET_CREDITS = 2;
/** One ticket with its requester, and its stats when asked: one credit, and one more for each embed. */
export const ticketCredits = (stats: boolean) => TICKET_CREDITS + (stats ? 1 : 0);
/** A page of conversations or groups, or the clock: one credit. */
export const PAGE_CREDITS = 1;

/** The help desk's clock from an answer's `Date` header; null when it has none. */
export function answerDate(a: DeskAnswer): Date | null {
  const raw = header(a, 'date');
  if (!raw) return null;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? null : new Date(at);
}

/** `2026-12-01T09:00:00Z`: the help desks' own form, to the second. */
export const deskTime = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;

export interface Desk {
  readonly product: HelpdeskProduct;
  /** The help desk's clock now, from a small read (null when it doesn't say). */
  now(): Promise<Date | null>;
  /**
   * One page of `perPage` tickets updated since `since`, with what `include` embeds. Freshdesk's oldest update first,
   * so a reader can move `since` on past what it read; Freshservice's oldest made first (its only order), so a ticket
   * keeps its place while it changes.
   */
  tickets(since: Date, page: number, include: DeskListIncludes, perPage?: number): Promise<DeskPage>;
  /** One ticket, with its description and its requester, and its stats when asked. */
  ticket(id: string, stats?: boolean): Promise<DeskTicket>;
  /** A page of a ticket's conversations, oldest first. */
  conversations(id: string, page: number): Promise<{ conversations: DeskConversation[]; more: boolean }>;
  /** A page of the help desk's groups, by id: Freshservice's of one workspace (its main one when none is named). */
  groups(workspaceId: string | null, page: number): Promise<{ names: Map<string, string>; more: boolean }>;
  /** One group's name, by its id: also a group no workspace's list shows (Freshservice's groups of the account). */
  group(id: string): Promise<string | null>;
}

/**
 * A reader of one help desk at `baseUrl` (its own `https://<name>.freshdesk.com`), each GET through `fetch`; `spend`
 * hears what each request cost in credits, also one that failed (the help desks count those too).
 */
export function deskOf(
  product: HelpdeskProduct,
  baseUrl: string,
  fetch: DeskFetch,
  clock: () => Date,
  spend: (credits: number) => void = () => {},
): Desk {
  const base = baseUrl.replace(/\/+$/, '');
  const name = product === 'freshdesk' ? 'Freshdesk' : 'Freshservice';

  async function get(
    path: string,
    query: Record<string, string>,
    credits: number,
  ): Promise<{ json: unknown; a: DeskAnswer }> {
    const search = new URLSearchParams(query).toString();
    let a: DeskAnswer;
    try {
      a = await fetch(`${base}${path}${search ? `?${search}` : ''}`);
    } catch (err) {
      // It may have reached the help desk all the same.
      spend(credits);
      if (err instanceof DeskProblem) throw err;
      throw new DeskProblem('unreachable', `Whombat couldn’t reach ${name} just now.`);
    }
    spend(usedCredits(a) ?? credits);
    if (a.status === 429)
      throw new DeskProblem('rate_limited', `${name} asked Whombat to slow down.`, retryAfterMs(a, clock()));
    if (a.status === 401)
      throw new DeskProblem(
        'refused',
        `${name} refused the API key: connect it again in Settings → Connections.`,
      );
    if (a.status === 403)
      throw new DeskProblem('forbidden', `${name} doesn’t let this API key see the tickets Whombat needs.`);
    if (a.status === 404) throw new DeskProblem('not_found', `${name} doesn’t have that any more.`);
    if (a.status === 400) throw new DeskProblem('rejected', `${name} didn’t take Whombat’s question.`);
    if (a.status < 200 || a.status >= 300)
      throw new DeskProblem('unreachable', `${name} answered with an error (${a.status}).`);
    let json: unknown;
    try {
      json = JSON.parse(a.body.toString('utf8'));
    } catch {
      throw new DeskProblem('unreachable', `${name} answered with something Whombat can’t read.`);
    }
    return { json, a };
  }

  // Both help desks say a next page exists only by a `Link` to it: without one this was the last page, also when it
  // was full.
  const hasNext = (a: DeskAnswer) => /rel="?next"?/i.test(header(a, 'link') ?? '');

  return {
    product,
    async now() {
      const { a } = await get('/api/v2/tickets', { per_page: '1' }, PAGE_CREDITS);
      return answerDate(a);
    },
    async tickets(since, page, include, perPage = DESK_PER_PAGE) {
      const embeds = listEmbeds(product, include);
      const query: Record<string, string> = {
        updated_since: deskTime(since),
        // Freshdesk is asked for the oldest update first; Freshservice sorts by creation (its only order), and lists
        // its main workspace only unless asked for every one (0).
        ...(product === 'freshdesk' ? { order_by: 'updated_at' } : { workspace_id: '0' }),
        order_type: 'asc',
        per_page: String(perPage),
        page: String(page),
        ...(embeds.length ? { include: embeds.join(',') } : {}),
      };
      const { json, a } = await get('/api/v2/tickets', query, listCredits(product, include));
      const raw = listOf(json, 'tickets');
      const tickets = raw.map(parseTicket).filter((t): t is DeskTicket => t !== null);
      return { tickets, count: raw.length, more: hasNext(a), at: answerDate(a) };
    },
    async ticket(id, stats = false) {
      const { json } = await get(
        `/api/v2/tickets/${id}`,
        { include: stats ? 'requester,stats' : 'requester' },
        ticketCredits(stats),
      );
      const ticket = parseTicket(isObj(json) && isObj(json.ticket) ? json.ticket : json);
      if (!ticket)
        throw new DeskProblem('unreachable', `${name} answered with something Whombat can’t read.`);
      return ticket;
    },
    async conversations(id, page) {
      const { json, a } = await get(
        `/api/v2/tickets/${id}/conversations`,
        { per_page: String(DESK_PER_PAGE), page: String(page) },
        PAGE_CREDITS,
      );
      const raw = listOf(json, 'conversations');
      const conversations = raw
        .map(parseConversation)
        .filter((c): c is DeskConversation => c !== null)
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
      return { conversations, more: hasNext(a) };
    },
    async groups(workspaceId, page) {
      const { json, a } = await get(
        '/api/v2/groups',
        {
          per_page: String(DESK_PER_PAGE),
          page: String(page),
          ...(product === 'freshservice' && workspaceId ? { workspace_id: workspaceId } : {}),
        },
        PAGE_CREDITS,
      );
      const raw = listOf(json, 'groups');
      const names = new Map<string, string>();
      for (const g of raw) {
        if (!isObj(g)) continue;
        const id = idOf(g.id);
        const groupName = textOf(g.name)?.trim();
        if (id && groupName) names.set(id, groupName);
      }
      return { names, more: hasNext(a) };
    },
    async group(id) {
      const { json } = await get(`/api/v2/groups/${id}`, {}, PAGE_CREDITS);
      const g = isObj(json) && isObj(json.group) ? json.group : json;
      return (isObj(g) && textOf(g.name)?.trim()) || null;
    },
  };
}
