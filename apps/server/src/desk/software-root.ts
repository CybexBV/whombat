/**
 * The root socket's paths for the screens' Software page (`managed/root-socket.ts` lists them): support sets the page
 * up on a box the way its owner would in the screen editor, and reads what it shows, without asking the owner to.
 * Everything here runs as the owner, through the desk's own operations and the connections' own create, so it is
 * checked and saved the same way and shows in the owner's history.
 */
import {
  DESK_FLOW_MACHINES_MAX,
  DESK_PAGES_MAX,
  DESK_SCREEN_BOX,
  type DeskLayout,
  type DeskWidget,
} from '@whombat/core';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { createConnection } from '../connections/connect';
import { visibleConnections } from '../connections/store';
import { accounts } from '../db/schema/index';
import { ApiError } from '../lib/errors';
import type { SessionPrincipal } from '../managed/trust';
import { loadPrincipalRow } from '../read/principals';
import type { Services } from '../services';
import { DESK_HOSTS_WAIT_MS, deskFleet } from './glance';
import { deskTarget } from './person';
import type { DeskService } from './service';

interface Answer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const problem = (status: number, code: string, message: string): Answer => ({
  status,
  body: { error: { code, message } },
});

/** A server's id as the page keeps it: two of them, with a comma between, fit in one of a widget's options. */
const MachineId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,58}$/);

/**
 * Where the Software page goes, what it reads its builds from (a connection's id, or null for none) and the machines it
 * shows (servers' ids, or null to let it choose them itself).
 */
export const SoftwarePageBody = z.strictObject({
  builds: z
    .string()
    .regex(/^con_[A-Za-z0-9_-]{4,64}$/)
    .nullable()
    .optional(),
  machines: z.array(MachineId).max(DESK_FLOW_MACHINES_MAX).nullable().optional(),
  /** Its place among the screen's pages, from 1. */
  position: z.number().int().min(1).max(DESK_PAGES_MAX).default(2),
  name: z.string().trim().min(1).max(24).default('Software'),
});

/** A build feed's connection: an API connection with a bearer token that agents may only look through. */
const FeedBody = z.strictObject({
  url: z.string().url().max(500),
  token: z.string().min(16).max(500),
  label: z.string().trim().min(1).max(60).default('Build feed'),
});

/** The connections the page reads, as the screen editor offers them; never a secret. */
const SOURCES = new Set(['fusebox', 't3code', 'custom_api']);

/** The owner of the box's screens, as a session of theirs without a device. */
async function owner(
  services: Services,
): Promise<{ principal: SessionPrincipal; burrowId: string; personId: string }> {
  const target = await deskTarget(services.db);
  if (!target) throw new ApiError('not_found', 'Nobody on this box has a Chat with the agent yet.');
  const person = await loadPrincipalRow(services.db, target.id);
  if (!person?.accountId) throw new ApiError('not_found', 'The box’s person has no account.');
  const [account] = await services.db.select().from(accounts).where(eq(accounts.id, person.accountId));
  if (!account) throw new ApiError('not_found', 'The box’s person has no account.');
  return {
    principal: {
      peerId: 'root-socket',
      publicKey: '',
      endpoint: null,
      account,
      authzGeneration: account.authzGeneration,
    },
    burrowId: target.burrowId,
    personId: target.id,
  };
}

/** The pages with a Software widget, each with its widgets as last arranged. */
function softwarePages(layout: DeskLayout) {
  return layout.pages.flatMap((page, i) => {
    const widgets = (page.layouts[page.last] ?? []).filter((w) => w.type === 'software');
    return widgets.length ? [{ page, position: i + 1, widgets }] : [];
  });
}

/** The page's sources as a widget's options: `machines` as server ids with commas; an empty one has none. */
function sourceOpts(sources: {
  builds?: string | null | undefined;
  machines?: readonly string[] | null | undefined;
}): { builds?: string | null; machines?: string | null } {
  return {
    ...(sources.builds !== undefined ? { builds: sources.builds } : {}),
    ...(sources.machines !== undefined
      ? { machines: sources.machines?.length ? [...new Set(sources.machines)].join(',') : null }
      : {}),
  };
}

/**
 * Every shape's Software widgets with the page's sources: one given sets its option, null takes it away, one left out
 * stays as it is.
 */
export function withSources(
  widgets: DeskWidget[],
  sources: { builds?: string | null | undefined; machines?: readonly string[] | null | undefined },
): DeskWidget[] {
  const set = sourceOpts(sources);
  if (Object.keys(set).length === 0) return widgets;
  return widgets.map((w) => {
    if (w.type !== 'software') return w;
    const opts: Record<string, string> = { ...w.opts };
    for (const [k, v] of Object.entries(set)) {
      if (v) opts[k] = v;
      else delete opts[k];
    }
    return { ...w, opts };
  });
}

/** Answers `/desk/software…` (`parts` without `desk`). */
export async function softwareRootAnswer(
  services: Services,
  desk: DeskService | null,
  method: string,
  parts: string[],
  body: unknown,
): Promise<Answer> {
  if (!desk) return problem(503, 'not_ready', 'The screens aren’t started yet.');
  const [what, more, ...extra] = parts;
  if (what !== 'software' || extra.length > 0) return problem(404, 'not_found', 'No such path.');
  const me = await owner(services);

  if (more === 'feed') {
    if (method !== 'POST') return problem(405, 'method_not_allowed', 'POST.');
    const parsed = FeedBody.safeParse(body);
    if (!parsed.success)
      return problem(400, 'bad_request', parsed.error.issues[0]?.message ?? 'That isn’t a build feed.');
    const person = await loadPrincipalRow(services.db, me.personId);
    if (!person?.accountId) return problem(404, 'not_found', 'The box’s person has no account.');
    const { row } = await createConnection(
      services,
      { accountId: person.accountId, burrowId: me.burrowId, principal: person },
      {
        catalogId: 'custom_api',
        label: parsed.data.label,
        fields: {
          url: parsed.data.url,
          description: 'A build feed: what is tested, landed and built now. Read it with GET /.',
        },
        signIn: 'token',
        method: 0,
        secret: parsed.data.token,
        access: 'read',
      },
    );
    services.log.info({ connectionId: row.id }, 'root socket: added a build feed connection');
    return ok({ connectionId: row.id, status: row.status });
  }
  if (more !== undefined) return problem(404, 'not_found', 'No such path.');

  const screen = await desk.screenGet(me.principal, { screen: DESK_SCREEN_BOX });
  const found = softwarePages(screen.layout);

  if (method === 'GET') {
    const specs = found[0]?.widgets.map(({ id, type, opts }) => ({ id, type, opts })) ?? [
      { id: 'w_software', type: 'software' as const, opts: {} },
    ];
    const [views, connections, fleet] = await Promise.all([
      desk.screenViews(me.principal, { screen: DESK_SCREEN_BOX, widgets: specs }),
      visibleConnections(services.db, { burrowId: me.burrowId }),
      // The servers the page could show, as far as they can be read now.
      deskFleet(services, me.burrowId, DESK_HOSTS_WAIT_MS).catch(() => null),
    ]);
    return ok({
      pages: found.map((f) => ({
        id: f.page.id,
        name: f.page.name,
        position: f.position,
        opts: f.widgets[0]?.opts,
      })),
      views: views.views,
      connections: connections
        .filter((c) => SOURCES.has(c.catalogId))
        .map((c) => ({ id: c.id, catalogId: c.catalogId, label: c.label, status: c.status })),
      servers: (fleet?.cards ?? []).flatMap((c) => (c.id ? [{ id: c.id, name: c.name }] : [])),
    });
  }
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
  const parsed = SoftwarePageBody.safeParse(body);
  if (!parsed.success)
    return problem(400, 'bad_request', parsed.error.issues[0]?.message ?? 'That isn’t a Software page.');
  const { builds, machines, position, name } = parsed.data;
  const sources = { builds, machines };

  let pageId = found[0]?.page.id;
  if (!pageId) {
    const opts = Object.fromEntries(
      Object.entries(sourceOpts(sources)).filter((e): e is [string, string] => !!e[1]),
    );
    const added = await desk.screenAddPage(me.principal, {
      screen: DESK_SCREEN_BOX,
      name,
      widgets: [{ type: 'software', ...(Object.keys(opts).length ? { opts } : {}), w: 16, h: 9 }],
    });
    if (added.left.length > 0) return problem(409, 'no_room', 'The Software page didn’t fit on the screen.');
    pageId = added.page.id;
  }
  const now = await desk.screenGet(me.principal, { screen: DESK_SCREEN_BOX });
  const pages = now.layout.pages.map((p) =>
    p.id === pageId
      ? {
          ...p,
          layouts: Object.fromEntries(
            Object.entries(p.layouts).map(([k, ws]) => [k, withSources(ws, sources)]),
          ),
        }
      : p,
  );
  const page = pages.find((p) => p.id === pageId);
  if (!page) return problem(409, 'conflict', 'The Software page went away meanwhile.');
  const rest = pages.filter((p) => p.id !== pageId);
  const at = Math.min(position - 1, rest.length);
  const layout = { ...now.layout, pages: [...rest.slice(0, at), page, ...rest.slice(at)] };
  await desk.screenUpdate(me.principal, { screen: DESK_SCREEN_BOX, layout });
  services.log.info({ pageId, position: at + 1 }, 'root socket: set up the Software page');
  return ok({ pageId, position: at + 1 });
}
