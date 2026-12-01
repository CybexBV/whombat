/**
 * A Freshdesk or Freshservice help desk as its API v2 answers, by URL, for the help desk poller's tests
 * (docs/decisions/freshworks.md): tickets, their conversations and the groups (also the account's own, which no
 * workspace lists), times rounded to the second as the real ones do, lists sorted and paged as asked, Freshservice's
 * lists wrapped in an object, what each request cost in API credits (the embeds counted, as the real ones do), answers
 * to give instead (a 429, an outage, a page it refuses), the order of tickets that share one time (which the help desks
 * don't promise), and hooks before each answer (a ticket deleted between two reads) and after it (a slow answer).
 */
import type { HelpdeskProduct } from '@whombat/core';
import { type DeskAnswer, deskTime } from '../helpdesk-triggers/client';

/** Freshservice's main workspace (Freshdesk has only this one). */
export const FAKE_MAIN_WORKSPACE = 2;

/** The requester of every fake ticket, and an agent. */
export const FAKE_REQUESTER = 501;
export const FAKE_AGENT = 900;

/** Conversation sources as both help desks number them. */
export const SOURCE = { reply: 0, portal: 1, note: 2, survey: 6, forwarded: 8 } as const;

export interface FakeConversation {
  id: number;
  userId: number;
  private: boolean;
  source: number;
  incoming: boolean;
  body: string;
  createdAt: Date;
}

export interface FakeTicket {
  id: number;
  subject: string;
  description: string;
  priority: number;
  groupId: number | null;
  type: string | null;
  createdAt: Date;
  updatedAt: Date;
  requesterRespondedAt: Date | null;
  conversations: FakeConversation[];
  requesterName: string;
  /** Freshservice's workspace (the main one, 2, unless a test says otherwise). */
  workspaceId: number;
}

export const seconds = (d: Date) => new Date(Math.floor(d.getTime() / 1000) * 1000);

/** A help desk as its API answers, by URL; it rounds its times to the second, as the real ones do. */
export class FakeDesk {
  readonly tickets = new Map<number, FakeTicket>();
  readonly requests: URL[] = [];
  /** The groups of each workspace. */
  readonly groups: Record<number, { id: number; name: string }[]> = {
    2: [{ id: 7, name: 'Billing' }],
    3: [{ id: 8, name: 'HR' }],
  };
  /** Freshservice's groups of the whole account (managed service providers): no workspace's list shows them. */
  readonly accountGroups: { id: number; name: string }[] = [];
  /** Runs before each answer: what changes on the help desk between two reads. */
  beforeAnswer: ((url: URL) => void) | null = null;
  /** Runs after each answer is written, before it arrives: a slow answer moves the box's clock on here. */
  afterAnswer: ((url: URL) => void) | null = null;
  /** What a request costs instead, when it says (an account that counts more). */
  charge: ((url: URL) => number | undefined) | null = null;
  /** Answers to give next instead of the usual ones (a 429, an outage); `path` only for requests to it. */
  readonly failures: { status: number; headers?: Record<string, string>; path?: string }[] = [];
  /** Answers without their `Date` when it says. */
  undated: ((url: URL) => boolean) | null = null;
  /** A status to answer with instead whenever it gives one (a page the help desk keeps refusing). */
  refuse: ((url: URL) => number | undefined) | null = null;
  /** How tickets with the same time are listed: by id unless a test says otherwise. */
  tieOrder: (a: FakeTicket, b: FakeTicket) => number = (a, b) => a.id - b.id;
  /** Lists without descriptions whatever is asked (an account where the embed does nothing). */
  listsDescriptions = true;
  /** API credits spent, as the help desk counts them. */
  credits = 0;
  #conversationId = 7000;

  constructor(
    readonly product: HelpdeskProduct,
    readonly clock: () => Date,
  ) {}

  open(id: number, at: Date, more: Partial<FakeTicket> = {}): FakeTicket {
    const ticket: FakeTicket = {
      id,
      subject: `Ticket ${id}`,
      description: `Please help with ${id}.`,
      priority: 2,
      groupId: null,
      type: null,
      createdAt: seconds(at),
      updatedAt: seconds(at),
      requesterRespondedAt: null,
      conversations: [],
      requesterName: 'Noor Jansen',
      workspaceId: FAKE_MAIN_WORKSPACE,
      ...more,
    };
    this.tickets.set(id, ticket);
    return ticket;
  }

  /**
   * A conversation on a ticket: by default the requester's email reply, an agent's reply, or (`true`) a private note.
   * Any public one of the requester's moves the stats' `requester_responded_at`.
   */
  answer(
    id: number,
    at: Date,
    userId: number,
    body: string,
    kind: boolean | { private?: boolean; source?: number; incoming?: boolean } = false,
  ): FakeConversation {
    const ticket = this.tickets.get(id);
    if (!ticket) throw new Error(`no ticket ${id}`);
    const opts = typeof kind === 'boolean' ? { private: kind } : kind;
    const isPrivate = opts.private ?? false;
    const when = seconds(at);
    const conversation: FakeConversation = {
      id: ++this.#conversationId,
      userId,
      private: isPrivate,
      source: opts.source ?? (isPrivate ? SOURCE.note : SOURCE.reply),
      incoming: opts.incoming ?? (userId === FAKE_REQUESTER && !isPrivate),
      body,
      createdAt: when,
    };
    ticket.conversations.push(conversation);
    ticket.updatedAt = when;
    if (userId === FAKE_REQUESTER && !isPrivate) ticket.requesterRespondedAt = when;
    return conversation;
  }

  /** A change to a ticket that isn't a conversation (an agent takes it, a status moves). */
  touch(id: number, at: Date): void {
    const ticket = this.tickets.get(id);
    if (!ticket) throw new Error(`no ticket ${id}`);
    ticket.updatedAt = seconds(at);
  }

  /** Requests to a path (`/api/v2/tickets/12/conversations`). */
  calls(path: string): URL[] {
    return this.requests.filter((u) => u.pathname === path);
  }

  /** A ticket as an answer shows it; `everyWorkspace`: Freshservice's list of all workspaces, global fields only. */
  #json(t: FakeTicket, include: ReadonlySet<string>, detail: boolean, everyWorkspace = false) {
    const description =
      detail || (this.listsDescriptions && (this.product === 'freshservice' || include.has('description')));
    return {
      id: t.id,
      subject: t.subject,
      requester_id: FAKE_REQUESTER,
      priority: t.priority,
      status: 2,
      ...(everyWorkspace ? {} : { type: t.type, group_id: t.groupId }),
      ...(this.product === 'freshservice' ? { workspace_id: t.workspaceId } : {}),
      created_at: deskTime(t.createdAt),
      updated_at: deskTime(t.updatedAt),
      ...(description ? { description: `<div>${t.description}</div>`, description_text: t.description } : {}),
      ...(include.has('requester') ? { requester: { id: FAKE_REQUESTER, name: t.requesterName } } : {}),
      // Freshservice's stats don't say when the requester answered: the poller reads the conversations instead.
      ...(include.has('stats')
        ? {
            stats:
              this.product === 'freshdesk'
                ? {
                    requester_responded_at: t.requesterRespondedAt && deskTime(t.requesterRespondedAt),
                    first_responded_at: null,
                  }
                : { first_responded_at: null },
          }
        : {}),
    };
  }

  #wrap(key: string, list: unknown[]): unknown {
    return this.product === 'freshservice' ? { [key]: list } : list;
  }

  /** A page of `all` as asked, with a `Link` to the next one when there is more. */
  #page(url: URL, key: string, all: unknown[]): DeskAnswer {
    const perPage = Number(url.searchParams.get('per_page') ?? 30);
    const page = Number(url.searchParams.get('page') ?? 1);
    const more = all.length > page * perPage;
    return this.#ok(
      this.#wrap(key, all.slice((page - 1) * perPage, page * perPage)),
      more ? { link: `<${url.origin}${url.pathname}?page=${page + 1}>; rel="next"` } : {},
    );
  }

  #ok(json: unknown, headers: Record<string, string> = {}): DeskAnswer {
    return {
      status: 200,
      headers: { date: this.clock().toUTCString(), ...headers },
      body: Buffer.from(JSON.stringify(json)),
    };
  }

  readonly fetch = async (raw: string): Promise<DeskAnswer> => {
    const url = new URL(raw);
    this.requests.push(url);
    const q = url.searchParams;
    const include = new Set((q.get('include') ?? '').split(',').filter(Boolean));
    const list = url.pathname === '/api/v2/tickets';
    this.beforeAnswer?.(url);
    // An embed costs two more credits on a list, one more on a single ticket.
    const cost = this.charge?.(url) ?? 1 + include.size * (list ? 2 : 1);
    this.credits += cost;
    const answer = this.#answer(url, include, list);
    this.afterAnswer?.(url);
    const { date, ...headers } = answer.headers;
    return {
      ...answer,
      headers: {
        ...headers,
        ...(this.undated?.(url) ? {} : { date }),
        'x-ratelimit-used-currentrequest': String(cost),
      },
    };
  };

  #answer(url: URL, include: ReadonlySet<string>, list: boolean): DeskAnswer {
    const at = this.failures.findIndex((f) => !f.path || f.path === url.pathname);
    const failure = at >= 0 ? this.failures.splice(at, 1)[0] : undefined;
    if (failure) return { status: failure.status, headers: failure.headers ?? {}, body: Buffer.from('{}') };
    const refused = this.refuse?.(url);
    if (refused) return { status: refused, headers: {}, body: Buffer.from('{}') };
    const q = url.searchParams;
    const workspace = q.get('workspace_id');
    if (url.pathname === '/api/v2/groups') {
      const of = this.product === 'freshservice' && workspace ? Number(workspace) : FAKE_MAIN_WORKSPACE;
      return this.#page(url, 'groups', this.groups[of] ?? []);
    }
    const group = /^\/api\/v2\/groups\/([0-9]+)$/.exec(url.pathname);
    if (group) {
      const found = [...Object.values(this.groups).flat(), ...this.accountGroups].find(
        (g) => g.id === Number(group[1]),
      );
      if (!found) return { status: 404, headers: {}, body: Buffer.from('{}') };
      return this.#ok(this.product === 'freshservice' ? { group: found } : found);
    }
    if (list) {
      const since = q.get('updated_since');
      if (!since) return this.#ok(this.#wrap('tickets', []));
      // Freshdesk sorts as asked (by creation unless told otherwise), Freshservice by creation; newest first unless
      // asked for the oldest.
      const by =
        this.product === 'freshdesk' && q.get('order_by') === 'updated_at' ? 'updatedAt' : 'createdAt';
      const direction = q.get('order_type') === 'asc' ? 1 : -1;
      const all = [...this.tickets.values()]
        .filter((t) => t.updatedAt.getTime() >= Date.parse(since))
        // Freshservice lists its main workspace unless asked for another, or for every one (0).
        .filter(
          (t) =>
            this.product === 'freshdesk' ||
            workspace === '0' ||
            t.workspaceId === (workspace ? Number(workspace) : FAKE_MAIN_WORKSPACE),
        )
        .sort((a, b) => direction * (a[by].getTime() - b[by].getTime() || this.tieOrder(a, b)))
        .map((t) => this.#json(t, include, false, this.product === 'freshservice' && workspace === '0'));
      return this.#page(url, 'tickets', all);
    }
    const ticket = /^\/api\/v2\/tickets\/([0-9]+)(\/conversations)?$/.exec(url.pathname);
    const t = ticket ? this.tickets.get(Number(ticket[1])) : undefined;
    if (!ticket || !t) return { status: 404, headers: {}, body: Buffer.from('{}') };
    if (ticket[2])
      return this.#page(
        url,
        'conversations',
        t.conversations.map((c) => ({
          id: c.id,
          user_id: c.userId,
          private: c.private,
          incoming: c.incoming,
          source: c.source,
          body: `<div>${c.body}</div>`,
          body_text: c.body,
          created_at: deskTime(c.createdAt),
        })),
      );
    const json = this.#json(t, include, true);
    return this.#ok(this.product === 'freshservice' ? { ticket: json } : json);
  }
}
