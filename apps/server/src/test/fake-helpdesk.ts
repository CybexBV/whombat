/**
 * A Freshdesk or Freshservice help desk as its API v2 answers, by URL, for the help desk poller's tests
 * (docs/decisions/freshworks.md): tickets, their conversations and the groups, times rounded to the second as the real
 * ones do, Freshservice's lists wrapped in an object, and answers to give instead (a 429, an outage).
 */
import type { HelpdeskProduct } from '@whombat/core';
import { type DeskAnswer, deskTime } from '../helpdesk-triggers/client';

/** Freshservice's main workspace, and the groups of each workspace (Freshdesk has the main one's only). */
export const FAKE_MAIN_WORKSPACE = 2;
const GROUPS: Record<number, { id: number; name: string }[]> = {
  2: [{ id: 7, name: 'Billing' }],
  3: [{ id: 8, name: 'HR' }],
};

/** The requester of every fake ticket, and an agent. */
export const FAKE_REQUESTER = 501;
export const FAKE_AGENT = 900;

export interface FakeConversation {
  id: number;
  userId: number;
  private: boolean;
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
  /** Answers to give next instead of the usual ones (a 429, an outage). */
  readonly failures: { status: number; headers?: Record<string, string> }[] = [];
  /** Lists without descriptions whatever is asked (an account where the embed does nothing). */
  listsDescriptions = true;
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

  answer(id: number, at: Date, userId: number, body: string, isPrivate = false): void {
    const ticket = this.tickets.get(id);
    if (!ticket) throw new Error(`no ticket ${id}`);
    const when = seconds(at);
    ticket.conversations.push({
      id: ++this.#conversationId,
      userId,
      private: isPrivate,
      body,
      createdAt: when,
    });
    ticket.updatedAt = when;
    if (userId === FAKE_REQUESTER && !isPrivate) ticket.requesterRespondedAt = when;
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
    const failure = this.failures.shift();
    if (failure) return { status: failure.status, headers: failure.headers ?? {}, body: Buffer.from('{}') };
    const q = url.searchParams;
    const include = new Set((q.get('include') ?? '').split(',').filter(Boolean));
    const workspace = q.get('workspace_id');
    if (url.pathname === '/api/v2/groups') {
      const of = this.product === 'freshservice' && workspace ? Number(workspace) : FAKE_MAIN_WORKSPACE;
      return this.#ok(this.#wrap('groups', GROUPS[of] ?? []));
    }
    if (url.pathname === '/api/v2/tickets') {
      const since = q.get('updated_since');
      if (!since) return this.#ok(this.#wrap('tickets', []));
      const perPage = Number(q.get('per_page') ?? 30);
      const page = Number(q.get('page') ?? 1);
      const all = [...this.tickets.values()]
        .filter((t) => t.updatedAt.getTime() >= Date.parse(since))
        // Freshservice lists its main workspace unless asked for another, or for every one (0).
        .filter(
          (t) =>
            this.product === 'freshdesk' ||
            workspace === '0' ||
            t.workspaceId === (workspace ? Number(workspace) : FAKE_MAIN_WORKSPACE),
        )
        .sort((a, b) =>
          this.product === 'freshdesk'
            ? a.updatedAt.getTime() - b.updatedAt.getTime() || a.id - b.id
            : a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id,
        );
      const shown = all
        .slice((page - 1) * perPage, page * perPage)
        .map((t) => this.#json(t, include, false, this.product === 'freshservice' && workspace === '0'));
      const more = all.length > page * perPage;
      return this.#ok(
        this.#wrap('tickets', shown),
        more ? { link: `<${url.origin}${url.pathname}?page=${page + 1}>; rel="next"` } : {},
      );
    }
    const ticket = /^\/api\/v2\/tickets\/([0-9]+)(\/conversations)?$/.exec(url.pathname);
    const t = ticket ? this.tickets.get(Number(ticket[1])) : undefined;
    if (!ticket || !t) return { status: 404, headers: {}, body: Buffer.from('{}') };
    if (ticket[2])
      return this.#ok(
        this.#wrap(
          'conversations',
          t.conversations.map((c) => ({
            id: c.id,
            user_id: c.userId,
            private: c.private,
            incoming: c.userId === FAKE_REQUESTER,
            body: `<div>${c.body}</div>`,
            body_text: c.body,
            created_at: deskTime(c.createdAt),
          })),
        ),
      );
    const json = this.#json(t, include, true);
    return this.#ok(this.product === 'freshservice' ? { ticket: json } : json);
  };
}
