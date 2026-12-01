/**
 * Reading a Freshdesk or Freshservice help desk for its automations (docs/decisions/freshworks.md): the tickets updated
 * since a time, one ticket, a ticket's conversations, the groups, and the help desk's own clock. Both speak API v2
 * with the same shapes, except that Freshservice wraps its lists in an object (`{tickets: […]}`), can't sort its
 * ticket list by update, and has workspaces: its list is read across all of them. Answers are read defensively:
 * whatever doesn't parse is left out, never trusted.
 */
import type { HelpdeskProduct } from '@whombat/core';

/** An answer as the reader needs it. */
export interface DeskAnswer {
  status: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: Buffer;
}

/** One GET as the connection (its address, its key). */
export type DeskFetch = (url: string) => Promise<DeskAnswer>;

/** Why a read failed, in a code the poller acts on and words for the cursor's `problem`. */
export type DeskProblemCode = 'rate_limited' | 'refused' | 'not_found' | 'rejected' | 'unreachable';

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
  body: string;
  createdAt: Date;
}

/** What the ticket list embeds besides the requester (each costs the help desk's API credits, not a request). */
export interface DeskListIncludes {
  /** The stats, which say when the requester last answered. */
  stats: boolean;
  /** The description: Freshdesk lists it only when asked; Freshservice always does. */
  description: boolean;
}

/** One page of the ticket list. */
export interface DeskPage {
  tickets: DeskTicket[];
  /** Whether a next page exists. */
  more: boolean;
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

const textOf = (v: unknown): string | null => (typeof v === 'string' ? v : null);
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
    // Anything not plainly public counts as private: a note never fires.
    private: v.private !== false,
    body: textOf(v.body_text) ?? '',
    createdAt,
  };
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
  /** One page of the tickets updated since `since`, the requester embedded and the rest as asked. */
  tickets(since: Date, page: number, include: DeskListIncludes): Promise<DeskPage>;
  /** One ticket, with its description and its requester. */
  ticket(id: string): Promise<DeskTicket>;
  /** A page of a ticket's conversations, oldest first. */
  conversations(id: string, page: number): Promise<{ conversations: DeskConversation[]; more: boolean }>;
  /** The help desk's groups, by id: Freshservice's of one workspace (its main one when none is named). */
  groups(workspaceId: string | null): Promise<Map<string, string>>;
}

/** A reader of one help desk at `baseUrl` (its own `https://<name>.freshdesk.com`), each GET through `fetch`. */
export function deskOf(product: HelpdeskProduct, baseUrl: string, fetch: DeskFetch, clock: () => Date): Desk {
  const base = baseUrl.replace(/\/+$/, '');
  const name = product === 'freshdesk' ? 'Freshdesk' : 'Freshservice';

  async function get(
    path: string,
    query: Record<string, string> = {},
  ): Promise<{ json: unknown; a: DeskAnswer }> {
    const search = new URLSearchParams(query).toString();
    let a: DeskAnswer;
    try {
      a = await fetch(`${base}${path}${search ? `?${search}` : ''}`);
    } catch (err) {
      if (err instanceof DeskProblem) throw err;
      throw new DeskProblem('unreachable', `Whombat couldn’t reach ${name} just now.`);
    }
    if (a.status === 429)
      throw new DeskProblem('rate_limited', `${name} asked Whombat to slow down.`, retryAfterMs(a, clock()));
    if (a.status === 401 || a.status === 403)
      throw new DeskProblem(
        'refused',
        `${name} refused the API key: connect it again in Settings → Connections.`,
      );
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

  const hasNext = (a: DeskAnswer) => /rel="?next"?/i.test(header(a, 'link') ?? '');

  return {
    product,
    async now() {
      const { a } = await get('/api/v2/tickets', { per_page: '1' });
      return answerDate(a);
    },
    async tickets(since, page, include) {
      const embeds = [
        'requester',
        ...(include.description && product === 'freshdesk' ? ['description'] : []),
        ...(include.stats ? ['stats'] : []),
      ];
      const query: Record<string, string> = {
        updated_since: deskTime(since),
        // Freshservice sorts its list by creation only, and lists its main workspace only unless asked for every one
        // (0); Freshdesk sorts by the last update, which the cursor follows.
        ...(product === 'freshdesk' ? { order_by: 'updated_at' } : { workspace_id: '0' }),
        order_type: 'asc',
        per_page: String(DESK_PER_PAGE),
        page: String(page),
        include: embeds.join(','),
      };
      const { json, a } = await get('/api/v2/tickets', query);
      const raw = listOf(json, 'tickets');
      const tickets = raw.map(parseTicket).filter((t): t is DeskTicket => t !== null);
      return { tickets, more: hasNext(a) || raw.length >= DESK_PER_PAGE };
    },
    async ticket(id) {
      const { json } = await get(`/api/v2/tickets/${id}`, { include: 'requester' });
      const ticket = parseTicket(isObj(json) && isObj(json.ticket) ? json.ticket : json);
      if (!ticket)
        throw new DeskProblem('unreachable', `${name} answered with something Whombat can’t read.`);
      return ticket;
    },
    async conversations(id, page) {
      const { json, a } = await get(`/api/v2/tickets/${id}/conversations`, {
        per_page: String(DESK_PER_PAGE),
        page: String(page),
      });
      const raw = listOf(json, 'conversations');
      const conversations = raw
        .map(parseConversation)
        .filter((c): c is DeskConversation => c !== null)
        .sort((x, y) => x.createdAt.getTime() - y.createdAt.getTime());
      return { conversations, more: hasNext(a) || raw.length >= DESK_PER_PAGE };
    },
    async groups(workspaceId) {
      const { json } = await get('/api/v2/groups', {
        per_page: String(DESK_PER_PAGE),
        ...(product === 'freshservice' && workspaceId ? { workspace_id: workspaceId } : {}),
      });
      const out = new Map<string, string>();
      for (const g of listOf(json, 'groups')) {
        if (!isObj(g)) continue;
        const id = idOf(g.id);
        const groupName = textOf(g.name)?.trim();
        if (id && groupName) out.set(id, groupName);
      }
      return out;
    },
  };
}
