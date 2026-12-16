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
 *                                               linked project/plan/launches, with the project's work as the apps
 *                                               show it (`project.work`: its worker's tasks, helpers, checks; read only)
 *   GET  /chat/approvals/<apr_…>                an agent's ask: number, state, title, when it was decided
 *   POST /chat/approvals/<apr_…>                answer it as the owner asked support to: `{decision: "approve"}` (the
 *                                               card's “Yes, now”) or `{decision: "decline"}`, through the pipeline
 *   GET  /trackers/findings?connectionId=con_…  the mirrored monitoring findings and the connection's findings cursor
 *   POST /automations/plans                     draft an automation recipe as the box owner and post its plan card in
 *                                               a conversation: `{recipe, conversationId, …}` → `{automationId, planId}`
 *   GET  /software/reviewers?burrowId=…          saved models per kind of work and the settings hash
 *   POST /software/reviewers?burrowId=…          fill empty reviewer lists at the owner's request
 *                                               `{kinds, reviewer, expectedSetupHash}` → `{changed}`
 *   POST /projects/<id>/landed                  confirm a step already merged into its repository's default branch
 *                                               (verified on GitHub): `{step?, commit, why}` → `{step, milestoneState, …}`
 *   POST /projects/<id>/default-reviewer        choose a reviewer for stages still on Default, at the owner's request
 *                                               `{provider, model, effort}` → `{changed}`
 *   GET  /code-projects                         the Projects place's All projects as the owner's app reads it (every
 *                                               code project, its work, today's numbers, the settle line); `?burrowId=`
 *   GET  /code-projects/<cdp_…>                 one code project's page as the owner's app reads it; `?burrowId=`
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
  BurrowId,
  ConnectionId,
  ConversationId,
  FinanceAdministrationCreateBody,
  FinanceAdministrationInput,
  FinanceMailSourceUpsertBody,
  FinanceMailTrialBody,
  kindSetupOf,
  PostalAddress,
  PROJECT_MILESTONES_MAX,
  ProjectId,
  SaveSoftwareBody,
  SoftwareModel,
  WORK_KINDS,
  WorkKind,
} from '@whombat/core';
import { z } from 'zod';
import { proposeAutomationPlanFromRoot } from '../automations/plans';
import { archivedRoomText } from '../automations/visibility';
import { codeProjectRootAnswer } from '../code-projects/root';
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
import {
  financeBurrowId,
  financeBusinessForRoot,
  listFinanceBusinessesForRoot,
  mailTrialSettingsFromSources,
  toRootFinanceBusiness,
} from '../finance/root-reads';
import { todoRootAnswer } from '../finance/todo-root';
import { ApiError, conflict } from '../lib/errors';
import { confirmStepLanded } from '../projects/landed';
import { setDefaultReviewer } from '../projects/reviewer';
import { openProjectById } from '../projects/root-reads';
import { loadConversationRow } from '../read/conversations';
import type { Services } from '../services';
import { t3Caps } from '../software/choose';
import { saveSoftware } from '../software/commands';
import { loadSoftware, setupHash } from '../software/setup';
import { chosenAi, providerOptions } from '../t3code/providers';
import { trackerFindingsForRoot } from '../trackers/root-reads';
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
  if (pathname === '/software/reviewers')
    return reviewerSettings(services, method, searchParams.get('burrowId'), body);
  if (parts[0] === 'projects') return projectRootAnswer(services, method, parts.slice(1), body);
  if (parts[0] === 'code-projects')
    return codeProjectRootAnswer(services, method, parts.slice(1), searchParams);
  if (parts[0] === 'finance' && parts[1] === 'businesses')
    return businessAnswer(services, method, parts, body);
  if (parts[0] === 'finance' && parts[1] === 'mail-sources')
    return mailSourceAnswer(services, method, parts, body);
  if (parts[0] === 'finance' && parts[1] === 'todo' && parts.length === 2) {
    const named = searchParams.get('burrowId');
    return todoRootAnswer(services, method, searchParams, async () => named ?? financeBurrowId(services.db));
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
      async () => named ?? financeBurrowId(services.db),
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
      burrowId = start.burrowId ?? (await financeBurrowId(services.db));
      settings =
        'sources' in start
          ? await mailTrialSettingsFromSources(services.db, burrowId)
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
  const burrowId = await financeBurrowId(services.db);
  if (!id && method === 'POST') return addBusiness(services, burrowId, body);
  if (!id)
    return method === 'GET'
      ? ok({ businesses: await listFinanceBusinessesForRoot(services.db, burrowId) })
      : problem(405, 'method_not_allowed', 'GET or POST.');
  const row = await financeBusinessForRoot(services.db, burrowId, id);
  if (!row) return problem(404, 'not_found', 'There is no such business.');
  if (method === 'GET') return ok(row);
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
  return ok(toRootFinanceBusiness(res.result.administration));
}

/** Adds a business as the owner, from the facts the business form sends. */
async function addBusiness(services: Services, burrowId: string, body: unknown): Promise<Answer> {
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
  return ok(toRootFinanceBusiness(res.result));
}

/** The mail sources' paths (see the header). */
async function mailSourceAnswer(
  services: Services,
  method: string,
  parts: string[],
  body: unknown,
): Promise<Answer> {
  if (parts.length > 2) return problem(404, 'not_found', 'No such path.');
  const burrowId = await financeBurrowId(services.db);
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
  const result = await trackerFindingsForRoot(services.db, connectionId);
  if (!result) return problem(404, 'not_found', 'There is no such tracker connection.');
  services.log.info(
    { connectionId, findings: result.findings.length },
    'root socket: read mirrored tracker findings',
  );
  return ok(result);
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

const Reviewer = SoftwareModel.pick({ provider: true, model: true, effort: true }).strict();
const ReviewerSettingsBody = z.strictObject({
  kinds: z.array(WorkKind).min(1).max(WORK_KINDS.length),
  reviewer: Reviewer,
  expectedSetupHash: SaveSoftwareBody.shape.expectedSetupHash.unwrap(),
});

/** Only fill empty reviewer lists. A concurrent edit to the form invalidates the save under the write lock. */
async function reviewerSettings(
  services: Services,
  method: string,
  id: string | null,
  body: unknown,
): Promise<Answer> {
  const who = BurrowId.safeParse(id);
  if (!who.success) return problem(400, 'bad_request', 'Give a burrowId.');
  const burrowId = who.data;
  const current = await loadSoftware(services.db, burrowId);
  if (!current) return problem(404, 'not_found', 'No such burrow.');
  const { setup, on, projects } = current;
  const hash = setupHash(setup);
  if (method === 'GET') return ok({ on, projects, kinds: setup.kinds, setupHash: hash });
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
  const parsed = ReviewerSettingsBody.safeParse(body);
  if (!parsed.success) return problem(400, 'bad_request', 'Give kinds, reviewer and expectedSetupHash.');
  const { reviewer, expectedSetupHash } = parsed.data;
  if (hash !== expectedSetupHash) return problem(409, 'conflict', 'Read the software settings again.');
  const owner = await thePerson(services.db, burrowId);
  if (!owner || owner.memberAccess !== null) return problem(403, 'forbidden', 'Owner unavailable.');
  const kinds = { ...setup.kinds };
  const changed = [...new Set(parsed.data.kinds)].filter((k) => !kindSetupOf(setup, k).reviewers.length);
  if (!changed.length) return ok({ changed });
  const caps = await t3Caps(services, burrowId, [reviewer]);
  if (!caps || !chosenAi(caps.providers, { ...reviewer, fast: null }))
    return problem(409, 'unavailable', 'T3 Code cannot use this reviewer at that effort.');
  for (const kind of changed) kinds[kind] = { ...kindSetupOf(setup, kind), reviewers: [reviewer] };
  const res = await services.pipeline.commit(
    saveSoftware,
    {
      setup: { kinds, council: setup.council, rules: setup.rules },
      expectedSetupHash,
      options: providerOptions(caps.providers),
    },
    { burrowId, actorId: owner.id },
  );
  if (res.status !== 'ok') return problem(409, res.status, 'The reviewers were not saved.');
  services.log.info({ changed }, 'root socket: saved software reviewers');
  return ok({ changed });
}

/** Project changes requested by the owner through Look and fix. */
async function projectRootAnswer(
  services: Services,
  method: string,
  rest: string[],
  body: unknown,
): Promise<Answer> {
  if (rest.length !== 2 || (rest[1] !== 'landed' && rest[1] !== 'default-reviewer'))
    return problem(404, 'not_found', 'No such path.');
  if (method !== 'POST') return problem(405, 'method_not_allowed', 'POST.');
  const projectId = ProjectId.safeParse(rest[0]);
  if (!projectId.success) return problem(400, 'bad_request', 'Give a projectId (prj_…).');
  if (rest[1] === 'default-reviewer') {
    const choice = Reviewer.safeParse(body);
    if (!choice.success) return problem(400, 'bad_request', 'Give a provider, model and effort.');
    const project = await openProjectById(services.db, projectId.data);
    if (!project) return problem(404, 'not_found', 'There is no such open project.');
    const owner = await thePerson(services.db, project.burrowId);
    if (!owner || owner.id !== project.personId)
      return problem(403, 'forbidden', 'Project owner unavailable.');
    const caps = await t3Caps(services, project.burrowId, [choice.data]);
    const ai = caps && chosenAi(caps.providers, { ...choice.data, fast: null });
    if (!ai) return problem(409, 'unavailable', 'T3 Code cannot use this reviewer at that effort.');
    const res = await services.pipeline.commit(
      setDefaultReviewer,
      { projectId: project.id, reviewer: { ...choice.data, modelLabel: ai.modelLabel } },
      { burrowId: project.burrowId, actorId: owner.id },
    );
    if (res.status !== 'ok') return problem(409, res.status, 'The reviewer was not saved.');
    services.log.info(
      { projectId: project.id, changed: res.result.changed },
      'root socket: chose a project reviewer',
    );
    return ok(res.result);
  }
  const parsed = ProjectLandedBody.safeParse(body);
  if (!parsed.success)
    return problem(400, 'bad_request', parsed.error.issues[0]?.message ?? 'Give commit and why.');
  const project = await openProjectById(services.db, projectId.data);
  if (!project) return problem(404, 'not_found', 'There is no such open project.');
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
