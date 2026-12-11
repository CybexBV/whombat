/**
 * The runtime's root socket (docs/decisions/remote-help.md RH-19): what root on the box may ask the runtime, so support
 * can try a change the way the owner would and read what came of it without asking the owner to run it and report
 * back. Remote help on “Look and fix” reaches it through its forward to a socket under /run, as root; nothing else
 * does: the socket is 0600 and owned by the runtime's own user, and root could already read everything on the box.
 * HTTP/1.1 with JSON bodies, like the admin socket.
 *
 *   GET  /finance/mail-trials                   the box's mailbox test runs, the newest first, each with its settings
 *   POST /finance/mail-trials                   start one: `{like: <run id>}` the same way as that run, `{}` as the
 *                                               newest run, `{sources: true}` with the saved mail folders, or
 *                                               `{connectionId, folders}` → {trialId}; `burrowId` when the box has
 *                                               several
 *   GET  /finance/mail-trials/<id>              one run
 *   POST /finance/mail-trials/<id>/stop         stop it
 *   GET  /finance/mail-trials/<id>/files/<n>    the run's file n (its items count from 0) read again from the mailbox:
 *                                               everything Finance reads from it and what it would do with it;
 *                                               `?bytes=1` adds the file itself
 *   GET  /finance/businesses                    the businesses: names, addresses, whether an address alone decides
 *   POST /finance/businesses                    add one as the owner would in the business form (its facts as the
 *                                               app sends them), saved through the commit pipeline as the owner
 *   POST /finance/businesses/<id>               change those as the owner would in the business form:
 *                                               `{matchByAddress?, addresses?, registrationId?}`, saved through the
 *                                               commit pipeline as the owner, so it shows in the business's history
 *   GET  /finance/mail-sources                  the mail folders Finance reads: counts, problem, how far a first read
 *                                               got
 *   POST /finance/mail-sources                  add one, or change one (`id`), as the owner would in the Mail dialog:
 *                                               `{connectionId, folderId, administrationIds, activeFrom, enabled?}`,
 *                                               checked with the provider and saved through the commit pipeline as the
 *                                               owner; the intake starts reading it right away
 *   GET  /finance/todo                          To do as the owner's newest app reads it, with its own query
 *                                               (`administrationId`, `staging`, `group`, `only`, `limit`, `cursor`);
 *                                               `?burrowId=` when the box has several
 *   GET  /finance/receipt-typing                receipts typed per business and month, and the seconds it took
 *                                               (counts only)
 *   GET  /finance/bank-links                    the bank link: each link's state, its accounts' status, settled day,
 *                                               consent and why it last waited (`wait`: reason, minutes apart for
 *                                               `cutoff`, when), what its last read stored (counts), and per month the link's
 *                                               lines, booked, and paid before their invoice was booked; never an
 *                                               amount, a name, an IBAN or a credential; and whether the box is in
 *                                               its pilot; `?burrowId=` when the box has several
 *   GET  /finance/bank-links/pilot              whether the box is in the bank link's pilot: `{on}`; `?burrowId=`
 *   POST /finance/bank-links/pilot              `{on: true|false}`: put the box in the bank link's pilot (Settings
 *                                               then offers a new link) or take it out, as the owner; `?burrowId=`
 *   GET  /desk/software                         the box screen's Software page: where it is, what it reads its builds
 *                                               from, which machines it shows, its view as the screen draws it now, and
 *                                               the connections and servers it can read (Fusebox, T3 Code, API), never
 *                                               a secret
 *   POST /desk/software                         put the Software page on the box's screen, or move it, as the owner in
 *                                               the screen editor: `{position?: 2, name?, builds?: <connection id> |
 *                                               null, machines?: [<server id>, …] | null}` (null: chosen by itself)
 *   POST /desk/software/feed                    add a build feed as the owner would add an API connection:
 *                                               `{url, token, label?}` (send it from a file, `--data @file`); agents
 *                                               may only look through it
 *   GET  /chat/threads/<msgId>                  read one chat thread: messages, dispatches, T3 watches, councils and
 *                                               linked project/plan/launches (read only)
 *   GET  /chat/approvals/<apr_…>                an agent's ask: number, state, title, when it was decided
 *   POST /chat/approvals/<apr_…>                answer it as the owner asked support to: `{decision: "approve"}` (the
 *                                               card's “Yes, now”) or `{decision: "decline"}`, through the pipeline
 *   GET  /trackers/findings?connectionId=con_…  the mirrored monitoring findings and the connection's findings cursor
 *   POST /automations/plans                     draft an automation recipe as the box owner and post its plan card in
 *                                               a conversation: `{recipe, conversationId, …}` → `{automationId, planId}`
 *   POST /projects/<id>/landed                  confirm a step already merged into its repository's default branch
 *                                               (verified on GitHub): `{step?, commit, why}` → `{step, milestoneState, …}`
 *
 * Each request is logged by what it asked, never by what it answered.
 */
import { chmodSync, existsSync, unlinkSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import {
  AUTOMATION_PLAN_MESSAGE_MAX,
  AUTOMATION_PLAN_THINKING_LINE_MAX,
  AUTOMATION_PLAN_THINKING_MAX,
  AutomationId,
  AutomationKey,
  ConnectionId,
  ConversationId,
  FINANCE_MAIL_TRIAL_FOLDERS_MAX,
  FinanceAdministrationCreateBody,
  FinanceAdministrationInput,
  FinanceMailSourceUpsertBody,
  FinanceMailTrialBody,
  PostalAddress,
  PROJECT_MILESTONES_MAX,
  ProjectId,
} from '@whombat/core';
import { and, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { proposeAutomationPlanFromRoot } from '../automations/plans';
import { archivedRoomText } from '../automations/visibility';
import {
  catalogConnections,
  financeAdministrations,
  financeMailSources,
  projects,
  trackerCursors,
  trackerItems,
} from '../db/schema/index';
import type { DeskService } from '../desk/service';
import { softwareRootAnswer } from '../desk/software-root';
import { thePerson } from '../domain/the-person';
import { bankLinkRootAnswer } from '../finance/bank-link/pilot';
import { financeMailSourceUpsert } from '../finance/commands/mail';
import { financeCreateAdministration, financeUpdateAdministration } from '../finance/commands/settings';
import { saveMailSource } from '../finance/mail/save-source';
import { listMailSources } from '../finance/mail/sources';
import { financeMailTrialsFor } from '../finance/mail/trial';
import { receiptTyping } from '../finance/receipts/typing';
import { todoRootAnswer } from '../finance/todo-root';
import { ApiError, conflict } from '../lib/errors';
import { confirmStepLanded } from '../projects/landed';
import { loadConversationRow } from '../read/conversations';
import type { Services } from '../services';
import { TRACKER_CATALOG_ID } from '../trackers/connection';
import { approvalRootAnswer } from './approval-root';
import { chatRootAnswer } from './chat-root';

const MAX_BODY = 64 * 1024;

/** What support may change of a business: how invoices find it by its address. */
const BusinessBody = z
  .strictObject({
    matchByAddress: z.boolean().optional(),
    addresses: z.array(PostalAddress).min(1).max(5).optional(),
    /** The KvK number, when the owner tells support the one Finance lacks. */
    registrationId: FinanceAdministrationInput.shape.registrationId.optional(),
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), 'Nothing to change.');

/** What support may save of a mail source: what the owner's Mail dialog saves; the folder's name is the provider's. */
const MailSourceBody = FinanceMailSourceUpsertBody.omit({ folderName: true, forgetGone: true });

const StartBody = z.union([
  z.strictObject({ like: z.string().min(1).max(64) }),
  z.strictObject({ sources: z.literal(true), burrowId: z.string().min(1).max(64).optional() }),
  FinanceMailTrialBody.extend({ burrowId: z.string().min(1).max(64).optional() }),
  z.strictObject({}),
]);

/** What support may pass to draft an automation recipe and post its plan card as the box owner. */
const AutomationPlanBody = z.strictObject({
  recipe: z.record(z.string(), z.unknown()),
  conversationId: ConversationId,
  automationId: AutomationId.optional(),
  name: z.string().trim().min(1).max(80).optional(),
  description: z.string().trim().max(500).optional(),
  message: z.string().trim().max(AUTOMATION_PLAN_MESSAGE_MAX).optional(),
  thinking: z
    .array(z.string().trim().min(1).max(AUTOMATION_PLAN_THINKING_LINE_MAX))
    .max(AUTOMATION_PLAN_THINKING_MAX)
    .optional(),
  asks: z.array(AutomationKey).max(16).optional(),
});

/** What support may pass to confirm a project step already landed on its repository's default branch. */
const ProjectLandedBody = z.strictObject({
  step: z.number().int().min(1).max(PROJECT_MILESTONES_MAX).optional(),
  commit: z
    .string()
    .trim()
    .regex(/^[0-9a-f]{7,64}$/i),
  why: z.string().trim().min(1).max(500),
});

interface Answer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const problem = (status: number, code: string, message: string): Answer => ({
  status,
  body: { error: { code, message } },
});

/** The one burrow that has Finance businesses, for a request that names none. */
async function financeBurrow(services: Services): Promise<string> {
  const rows = await services.db
    .selectDistinct({ burrowId: financeAdministrations.burrowId })
    .from(financeAdministrations)
    .limit(2);
  const [only, other] = rows;
  if (!only) throw new ApiError('not_found', 'No burrow on this box has Finance businesses.');
  if (other)
    throw new ApiError('bad_request', 'Several burrows have Finance businesses: name one (burrowId).');
  return only.burrowId;
}

/** A test run's settings from the saved mail folders that are on: the mailbox with the most, each with its businesses. */
async function fromSources(services: Services, burrowId: string): Promise<FinanceMailTrialBody> {
  const rows = await services.db
    .select({
      connectionId: financeMailSources.connectionId,
      folderId: financeMailSources.folderId,
      adminIds: financeMailSources.adminIds,
    })
    .from(financeMailSources)
    .where(and(eq(financeMailSources.burrowId, burrowId), eq(financeMailSources.enabled, true)))
    .orderBy(desc(financeMailSources.createdAt));
  const byConnection = new Map<string, typeof rows>();
  for (const r of rows) byConnection.set(r.connectionId, [...(byConnection.get(r.connectionId) ?? []), r]);
  const [connectionId, folders] =
    [...byConnection.entries()].sort((a, b) => b[1].length - a[1].length)[0] ?? [];
  if (!connectionId || !folders?.length)
    throw new ApiError('not_found', 'This burrow has no saved mail folders.');
  return FinanceMailTrialBody.parse({
    connectionId,
    folders: folders
      .slice(0, FINANCE_MAIL_TRIAL_FOLDERS_MAX)
      .map((f) => ({ folderId: f.folderId, administrationIds: f.adminIds })),
  });
}

/** Answers one request; exported for tests, which call it without a socket. */
export async function rootAnswer(
  services: Services,
  method: string,
  url: string,
  body: unknown,
  desk: () => DeskService | null = () => null,
): Promise<Answer> {
  const { pathname, searchParams } = new URL(url, 'http://root');
  const parts = pathname.split('/').filter(Boolean);
  if (parts[0] === 'desk') return softwareRootAnswer(services, desk(), method, parts.slice(1), body);
  if (parts[0] === 'chat' && parts[1] === 'approvals')
    return approvalRootAnswer(services, method, parts.slice(2), body);
  if (parts[0] === 'chat') return chatRootAnswer(services, method, parts.slice(1));
  if (parts[0] === 'trackers') return trackerRootAnswer(services, method, parts.slice(1), searchParams);
  if (parts[0] === 'automations') return automationRootAnswer(services, method, parts.slice(1), body);
  if (parts[0] === 'projects') return projectRootAnswer(services, method, parts.slice(1), body);
  if (parts[0] === 'finance' && parts[1] === 'businesses')
    return businessAnswer(services, method, parts, body);
  if (parts[0] === 'finance' && parts[1] === 'mail-sources')
    return mailSourceAnswer(services, method, parts, body);
  if (parts[0] === 'finance' && parts[1] === 'todo' && parts.length === 2) {
    const named = searchParams.get('burrowId');
    return todoRootAnswer(services, method, searchParams, async () => named ?? financeBurrow(services));
  }
  if (parts[0] === 'finance' && parts[1] === 'receipt-typing' && parts.length === 2)
    return method === 'GET'
      ? ok({ typing: await receiptTyping(services.db) })
      : problem(405, 'method_not_allowed', 'GET.');
  const trials = financeMailTrialsFor(services);
  if (parts[0] === 'finance' && parts[1] === 'bank-links') {
    const named = searchParams.get('burrowId');
    return bankLinkRootAnswer(
      services,
      method,
      parts.slice(2),
      async () => named ?? financeBurrow(services),
      body,
    );
  }
  if (parts[0] !== 'finance' || parts[1] !== 'mail-trials') return problem(404, 'not_found', 'No such path.');
  const [, , id, what, n, ...extra] = parts;
  if (extra.length > 0) return problem(404, 'not_found', 'No such path.');

  if (!id) {
    if (method === 'GET') return ok({ trials: trials.list() });
    if (method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
    const parsed = StartBody.safeParse(body);
    if (!parsed.success)
      return problem(
        400,
        'bad_request',
        parsed.error.issues[0]?.message ?? 'That isn’t a test run’s settings.',
      );
    const start = parsed.data;
    let burrowId: string;
    let settings: FinanceMailTrialBody;
    if ('like' in start || !('connectionId' in start || 'sources' in start)) {
      const like = 'like' in start ? trials.forRootOf(start.like) : (trials.list()[0] ?? null);
      if (!like) return problem(404, 'not_found', 'There is no such test run to start again.');
      burrowId = like.burrowId;
      settings = like.settings;
    } else {
      burrowId = start.burrowId ?? (await financeBurrow(services));
      settings =
        'sources' in start
          ? await fromSources(services, burrowId)
          : { connectionId: start.connectionId, folders: start.folders };
    }
    const trialId = await trials.start(burrowId, settings);
    services.log.info(
      { trialId, folders: settings.folders.length },
      'root socket: started a mailbox test run',
    );
    return ok({ trialId });
  }

  const run = trials.forRootOf(id);
  if (!run) return problem(404, 'not_found', 'There is no such test run (any more).');
  if (!what) return method === 'GET' ? ok(run) : problem(405, 'method_not_allowed', 'GET.');
  if (what === 'stop' && !n) {
    if (method !== 'POST') return problem(405, 'method_not_allowed', 'POST.');
    trials.stop(run.burrowId, id);
    return ok({ ok: true });
  }
  if (what === 'files' && n !== undefined && /^\d{1,4}$/.test(n)) {
    if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
    const bytes = searchParams.get('bytes') === '1';
    const file = await trials.explain(id, Number(n), { bytes });
    if (!file) return problem(404, 'not_found', 'That run has no such file.');
    services.log.info({ trialId: id, n: Number(n), bytes }, 'root socket: read a test run’s file again');
    return ok(file);
  }
  return problem(404, 'not_found', 'No such path.');
}

/** The businesses' paths (see the header). */
async function businessAnswer(
  services: Services,
  method: string,
  parts: string[],
  body: unknown,
): Promise<Answer> {
  const [, , id, ...extra] = parts;
  if (extra.length > 0) return problem(404, 'not_found', 'No such path.');
  const burrowId = await financeBurrow(services);
  const rows = await services.db
    .select()
    .from(financeAdministrations)
    .where(eq(financeAdministrations.burrowId, burrowId))
    .orderBy(financeAdministrations.createdAt);
  const shown = (r: (typeof rows)[number]) => ({
    id: r.id,
    name: r.name,
    legalName: r.legalName,
    registrationId: r.registrationId,
    addresses: r.addresses,
    matchByAddress: r.matchByAddress,
    version: r.version,
  });
  if (!id && method === 'POST') return addBusiness(services, burrowId, body, shown);
  if (!id)
    return method === 'GET'
      ? ok({ businesses: rows.map(shown) })
      : problem(405, 'method_not_allowed', 'GET or POST.');
  const row = rows.find((r) => r.id === id);
  if (!row) return problem(404, 'not_found', 'There is no such business.');
  if (method === 'GET') return ok(shown(row));
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
  const parsed = BusinessBody.safeParse(body);
  if (!parsed.success)
    return problem(400, 'bad_request', parsed.error.issues[0]?.message ?? 'That isn’t a business’s change.');
  const owner = await thePerson(services.db, burrowId);
  if (!owner) return problem(404, 'not_found', 'This burrow has no owner.');
  const res = await services.pipeline.commit(
    financeUpdateAdministration,
    { administrationId: row.id, expectedVersion: row.version, changes: parsed.data },
    { burrowId, actorId: owner.id },
  );
  if (res.status !== 'ok') return problem(409, res.status, 'The change wasn’t saved.');
  services.log.info(
    { administrationId: row.id, fields: Object.keys(parsed.data) },
    'root socket: changed how invoices find a business',
  );
  return ok(shown(res.result.administration));
}

/** Adds a business as the owner, from the facts the business form sends. */
async function addBusiness<R>(
  services: Services,
  burrowId: string,
  body: unknown,
  shown: (row: typeof financeAdministrations.$inferSelect) => R,
): Promise<Answer> {
  const parsed = FinanceAdministrationCreateBody.safeParse(body);
  if (!parsed.success)
    return problem(400, 'bad_request', parsed.error.issues[0]?.message ?? 'That isn’t a business.');
  const owner = await thePerson(services.db, burrowId);
  if (!owner) return problem(404, 'not_found', 'This burrow has no owner.');
  const res = await services.pipeline.commit(financeCreateAdministration, parsed.data, {
    burrowId,
    actorId: owner.id,
  });
  if (res.status !== 'ok') return problem(409, res.status, 'The business wasn’t added.');
  services.log.info({ administrationId: res.result.id }, 'root socket: added a business as the owner');
  return ok(shown(res.result));
}

/** The mail sources' paths (see the header). */
async function mailSourceAnswer(
  services: Services,
  method: string,
  parts: string[],
  body: unknown,
): Promise<Answer> {
  if (parts.length > 2) return problem(404, 'not_found', 'No such path.');
  const burrowId = await financeBurrow(services);
  if (method === 'GET') return ok({ sources: await listMailSources(services.db, burrowId) });
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
  const parsed = MailSourceBody.safeParse(body);
  if (!parsed.success)
    return problem(400, 'bad_request', parsed.error.issues[0]?.message ?? 'That isn’t a mail source.');
  const owner = await thePerson(services.db, burrowId);
  if (!owner) return problem(404, 'not_found', 'This burrow has no owner.');
  const source = await saveMailSource(services, burrowId, parsed.data, async (input) => {
    const res = await services.pipeline.commit(financeMailSourceUpsert, input, {
      burrowId,
      actorId: owner.id,
    });
    if (res.status !== 'ok') throw conflict('The mail source wasn’t saved.');
    return res.result;
  });
  services.log.info(
    { mailSourceId: source.id, enabled: parsed.data.enabled, changed: parsed.data.id !== undefined },
    'root socket: saved a mail source as the owner',
  );
  return ok({ source });
}

/** `GET /trackers/findings?connectionId=con_…`: mirrored findings and the connection's findings cursor. */
async function trackerRootAnswer(
  services: Services,
  method: string,
  rest: string[],
  searchParams: URLSearchParams,
): Promise<Answer> {
  if (rest.length !== 1 || rest[0] !== 'findings') return problem(404, 'not_found', 'No such path.');
  if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
  const raw = searchParams.get('connectionId');
  const parsed = ConnectionId.safeParse(raw);
  if (!parsed.success) return problem(400, 'bad_request', 'Give a connectionId (con_…).');
  const connectionId = parsed.data;
  const [conn] = await services.db
    .select({ id: catalogConnections.id, catalogId: catalogConnections.catalogId })
    .from(catalogConnections)
    .where(
      and(eq(catalogConnections.id, connectionId), eq(catalogConnections.catalogId, TRACKER_CATALOG_ID)),
    );
  if (!conn) return problem(404, 'not_found', 'There is no such tracker connection.');
  const [cursor] = await services.db
    .select()
    .from(trackerCursors)
    .where(eq(trackerCursors.connectionId, connectionId));
  const rows = await services.db
    .select()
    .from(trackerItems)
    .where(and(eq(trackerItems.connectionId, connectionId), eq(trackerItems.kind, 'finding')))
    .orderBy(desc(trackerItems.number));
  services.log.info({ connectionId, findings: rows.length }, 'root socket: read mirrored tracker findings');
  return ok({
    connectionId,
    cursor: {
      since: cursor?.findingsSince ? cursor.findingsSince.toISOString() : null,
      after: cursor?.findingsAfter ?? null,
      checkedAt: cursor?.checkedAt ? cursor.checkedAt.toISOString() : null,
      succeededAt: cursor?.succeededAt ? cursor.succeededAt.toISOString() : null,
      problemCode: cursor?.problemCode ?? null,
      problem: cursor?.problem ?? null,
    },
    findings: rows.map((r) => ({
      id: r.id,
      externalId: r.externalId,
      number: r.number,
      title: r.title,
      summary: r.description,
      organization: r.organization,
      organizationId: r.organizationId,
      environment: r.environment,
      version: r.version,
      severity: r.findingSeverity,
      source: r.findingSource,
      state: r.findingState ?? r.seenStatus ?? r.status,
      firstSeenAt: r.findingFirstSeenAt?.toISOString() ?? r.reportedAt?.toISOString() ?? null,
      lastSeenAt: r.findingLastSeenAt?.toISOString() ?? r.seenUpdatedAt?.toISOString() ?? null,
      occurrences: r.findingOccurrences,
      reopened: r.findingReopened ?? 0,
      mirroredAt: r.mirroredAt.toISOString(),
    })),
  });
}

/** `POST /automations/plans`: drafts a recipe as the box owner and posts its plan card in the named conversation. */
async function automationRootAnswer(
  services: Services,
  method: string,
  rest: string[],
  body: unknown,
): Promise<Answer> {
  if (rest.length !== 1 || rest[0] !== 'plans') return problem(404, 'not_found', 'No such path.');
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'POST.');
  const parsed = AutomationPlanBody.safeParse(body);
  if (!parsed.success)
    return problem(
      400,
      'bad_request',
      parsed.error.issues[0]?.message ?? 'Give a recipe and conversationId.',
    );
  const conversation = await loadConversationRow(services.db, parsed.data.conversationId);
  if (!conversation || conversation.channelDeletedAt)
    return problem(404, 'not_found', 'There is no such conversation.');
  const archived = archivedRoomText(conversation);
  if (archived) return problem(409, 'conflict', archived);
  const owner = await thePerson(services.db, conversation.burrowId);
  if (!owner) return problem(404, 'not_found', 'This burrow has no owner.');
  const res = await services.pipeline.commit(
    proposeAutomationPlanFromRoot,
    {
      conversationId: conversation.id,
      recipe: parsed.data.recipe,
      ...(parsed.data.automationId ? { automationId: parsed.data.automationId } : {}),
      ...(parsed.data.name ? { name: parsed.data.name } : {}),
      ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      ...(parsed.data.message !== undefined ? { message: parsed.data.message } : {}),
      ...(parsed.data.thinking ? { thinking: parsed.data.thinking } : {}),
      ...(parsed.data.asks ? { asks: parsed.data.asks } : {}),
    },
    { burrowId: conversation.burrowId, actorId: owner.id },
  );
  if (res.status !== 'ok') return problem(409, res.status, 'The automation plan wasn’t drafted.');
  if (res.result.problems.length || !res.result.automationId || !res.result.planId) {
    return problem(400, 'bad_request', res.result.problems.join(' ') || 'That recipe couldn’t be drafted.');
  }
  services.log.info(
    {
      automationId: res.result.automationId,
      planId: res.result.planId,
      conversationId: conversation.id,
    },
    'root socket: drafted an automation plan as the owner',
  );
  return ok({ automationId: res.result.automationId, planId: res.result.planId });
}

/** `POST /projects/<id>/landed`: confirms a step whose commit is already on the default branch (verified on GitHub). */
async function projectRootAnswer(
  services: Services,
  method: string,
  rest: string[],
  body: unknown,
): Promise<Answer> {
  if (rest.length !== 2 || rest[1] !== 'landed') return problem(404, 'not_found', 'No such path.');
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'POST.');
  const projectId = ProjectId.safeParse(rest[0]);
  if (!projectId.success) return problem(400, 'bad_request', 'Give a projectId (prj_…).');
  const parsed = ProjectLandedBody.safeParse(body);
  if (!parsed.success)
    return problem(400, 'bad_request', parsed.error.issues[0]?.message ?? 'Give commit and why.');
  const [project] = await services.db.select().from(projects).where(eq(projects.id, projectId.data));
  if (!project || project.endedAt) return problem(404, 'not_found', 'There is no such open project.');
  const out = await confirmStepLanded(services, project, parsed.data, {
    burrowId: project.burrowId,
    actorId: project.agentId,
  });
  if (out.status === 'refused')
    return problem(out.reason === 'not_found' ? 404 : 409, out.reason, out.message);
  services.log.info(
    {
      projectId: project.id,
      step: out.step,
      milestoneState: out.milestoneState,
      projectState: out.projectState,
    },
    'root socket: confirmed a project step landed',
  );
  return ok(out);
}

export class RootSocket {
  private server: Server | null = null;

  /** `desk`: the screens once they started, which is after the socket. */
  constructor(
    private readonly services: Services,
    private readonly desk: () => DeskService | null = () => null,
  ) {}

  async listen(path: string): Promise<void> {
    if (existsSync(path)) unlinkSync(path);
    const server = createServer((req, res) => {
      this.handle(req, res).catch((err) => {
        this.services.log.error({ err: String(err) }, 'root socket: a request failed');
        send(res, { status: 500, body: { error: { code: 'internal', message: 'internal error' } } });
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, () => resolve());
    });
    // Only this user and root: the directory's group (the manager, the backup service) gets nothing here.
    chmodSync(path, 0o600);
    this.server = server;
  }

  async close(): Promise<void> {
    await new Promise<void>((resolve) => (this.server ? this.server.close(() => resolve()) : resolve()));
    this.server = null;
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = req.method === 'POST' ? await readJson(req) : {};
    if (body === undefined) {
      send(res, problem(400, 'bad_request', 'The body must be JSON (at most 64 KiB).'));
      return;
    }
    try {
      send(res, await rootAnswer(this.services, req.method ?? 'GET', req.url ?? '/', body, this.desk));
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      send(res, problem(err.status, err.code, err.message));
    }
  }
}

function send(res: ServerResponse, answer: Answer): void {
  const text = JSON.stringify(answer.body);
  res.writeHead(answer.status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(text),
  });
  res.end(text);
}

async function readJson(req: IncomingMessage): Promise<unknown | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) return undefined;
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
