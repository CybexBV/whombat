/**
 * Website Feedback on the runtime's root socket (`managed/root-socket.ts` lists the paths): support turns on what an
 * integration offers, reads its reports and asks for a report's fix the way the box's owner would, so it can try a
 * Feedback fix on a box without asking the owner to. The writes are the app's own commands, run through the commit
 * pipeline as the owner, so they are checked the same way and show in the owner's history. What a visitor sent (their
 * name, their email, their words) never leaves here: only how long the description is.
 */
import {
  FEEDBACK_HANDOFF_NOTE_MAX,
  FeedbackIntegrationId,
  FeedbackReportId,
  FeedbackSwitch,
  RepoId,
} from '@whombat/core';
import { desc, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import type { CommitResult } from '../commit/types';
import { approvals, feedbackIntegrations, feedbackReports, repos } from '../db/schema/index';
import { thePerson } from '../domain/the-person';
import { ApiError } from '../lib/errors';
import { iso } from '../lib/time';
import type { Services } from '../services';
import { requestHandoff } from './handoff';
import { type IntegrationRow, updateFeedbackIntegration } from './integrations';
import { type ReportRow, reportPermissions } from './read';

interface Answer {
  status: number;
  body: unknown;
}

const ok = (body: unknown): Answer => ({ status: 200, body });
const problem = (status: number, code: string, message: string): Answer => ({
  status,
  body: { error: { code, message } },
});

/** What support may change of an integration: its repository and “Offer to build the fix”, nothing else. */
const IntegrationChange = z
  .strictObject({ repoId: RepoId.nullable().optional(), handoff: FeedbackSwitch.optional() })
  .refine((b) => b.repoId !== undefined || b.handoff !== undefined, 'Send repoId, handoff or both.');

const ReportsQuery = z.strictObject({
  integrationId: FeedbackIntegrationId.optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

const HandoffBody = z.strictObject({ note: z.string().trim().max(FEEDBACK_HANDOFF_NOTE_MAX).optional() });

const NO_OWNER = 'This Whombat has no owner yet.';

/** Answers `/feedback/…`: `rest` is what follows `feedback`. */
export async function feedbackRootAnswer(
  services: Services,
  method: string,
  rest: readonly string[],
  searchParams: URLSearchParams,
  body: unknown,
): Promise<Answer> {
  const [what, rawId, action, ...extra] = rest;
  if (extra.length > 0) return problem(404, 'not_found', 'No such path.');
  if (what === 'integrations' && !action) {
    if (rawId === undefined) {
      if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
      return ok({ integrations: await shownIntegrations(services, await integrationRows(services)) });
    }
    const id = idOf(rawId, FeedbackIntegrationId);
    if (!id) return problem(400, 'bad_request', 'That isn’t an integration id (fbi_…).');
    if (method !== 'GET' && method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
    const row = await integrationRow(services, id);
    if (!row) return problem(404, 'not_found', 'There is no such integration.');
    if (method === 'GET') return ok((await shownIntegrations(services, [row]))[0]);
    return changeIntegration(services, row, body);
  }
  if (what === 'reports' && rawId === undefined) {
    if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
    const query = ReportsQuery.safeParse(Object.fromEntries(searchParams));
    if (!query.success)
      return problem(400, 'bad_request', 'Ask with integrationId=fbi_… and limit (1 to 50), or neither.');
    return listReports(services, query.data);
  }
  if (what === 'reports' && action === 'handoff') {
    const id = idOf(rawId ?? '', FeedbackReportId);
    if (!id) return problem(400, 'bad_request', 'That isn’t a report id (fbr_…).');
    if (method !== 'POST') return problem(405, 'method_not_allowed', 'POST.');
    return askForFix(services, id, body);
  }
  return problem(404, 'not_found', 'No such path.');
}

function idOf(raw: string, schema: z.ZodType<string>): string | null {
  try {
    const parsed = schema.safeParse(decodeURIComponent(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function integrationRows(services: Services): Promise<IntegrationRow[]> {
  return services.db.select().from(feedbackIntegrations).orderBy(feedbackIntegrations.createdAt);
}

async function integrationRow(services: Services, id: string): Promise<IntegrationRow | null> {
  const [row] = await services.db.select().from(feedbackIntegrations).where(eq(feedbackIntegrations.id, id));
  return row ?? null;
}

/** An integration as support reads it: what it is, where reports may come from and what it offers; never a key. */
async function shownIntegrations(services: Services, rows: IntegrationRow[]) {
  const repoIds = [...new Set(rows.flatMap((r) => (r.settings.repoId ? [r.settings.repoId] : [])))];
  const names = new Map(
    repoIds.length
      ? (
          await services.db
            .select({ id: repos.id, fullName: repos.fullName })
            .from(repos)
            .where(inArray(repos.id, repoIds))
        ).map((r) => [r.id, r.fullName])
      : [],
  );
  return rows.map((row) => ({
    id: row.id,
    name: row.settings.name,
    productLabel: row.settings.productLabel,
    allowedOrigins: row.settings.allowedOrigins,
    repoId: row.settings.repoId,
    repo: row.settings.repoId ? (names.get(row.settings.repoId) ?? null) : null,
    handoff: row.settings.handoff === 'on' ? 'on' : 'off',
    intake: row.intake,
    assessment: row.assessment,
    revision: row.revision,
    conversationId: row.channelId,
    updatedAt: iso(row.updatedAt),
  }));
}

/** The owner's save in the integration's settings, with only the repository and the switch changed. */
async function changeIntegration(services: Services, row: IntegrationRow, body: unknown): Promise<Answer> {
  const parsed = IntegrationChange.safeParse(body);
  if (!parsed.success)
    return problem(
      400,
      'bad_request',
      parsed.error.issues[0]?.message ?? 'Send {"repoId": "rep_…" | null, "handoff": "on" | "off"}.',
    );
  const owner = await thePerson(services.db, row.burrowId);
  if (!owner) return problem(404, 'not_found', NO_OWNER);
  const change = parsed.data;
  // Everything else exactly as saved: the command checks the whole of it again, as it does the app's save.
  const settings = {
    ...row.settings,
    ...(change.repoId !== undefined ? { repoId: change.repoId } : {}),
    ...(change.handoff !== undefined ? { handoff: change.handoff } : {}),
  };
  const saved = await committed(() =>
    services.pipeline.commit(
      updateFeedbackIntegration,
      { integrationId: row.id, revision: row.revision, settings },
      { burrowId: row.burrowId, actorId: owner.id },
    ),
  );
  if ('refused' in saved) return saved.refused;
  services.log.info(
    { integrationId: row.id, fields: Object.keys(change) },
    'root socket: changed a feedback integration as the owner',
  );
  const after = await integrationRow(services, row.id);
  return ok((await shownIntegrations(services, after ? [after] : [row]))[0]);
}

/** The newest reports, newest first, without anything the visitor sent. */
async function listReports(services: Services, query: z.infer<typeof ReportsQuery>): Promise<Answer> {
  if (query.integrationId && !(await integrationRow(services, query.integrationId)))
    return problem(404, 'not_found', 'There is no such integration.');
  const rows = await services.db
    .select()
    .from(feedbackReports)
    .where(query.integrationId ? eq(feedbackReports.integrationId, query.integrationId) : undefined)
    .orderBy(desc(feedbackReports.createdAt), desc(feedbackReports.id))
    .limit(query.limit);
  const approvalIds = rows.flatMap((r) => (r.handoffApprovalId ? [r.handoffApprovalId] : []));
  const asks = new Map(
    approvalIds.length
      ? (
          await services.db
            .select({ id: approvals.id, number: approvals.number, state: approvals.state })
            .from(approvals)
            .where(inArray(approvals.id, approvalIds))
        ).map((a) => [a.id, a])
      : [],
  );
  const owners = new Map(
    await Promise.all(
      [...new Set(rows.map((r) => r.burrowId))].map(
        async (burrowId) => [burrowId, (await thePerson(services.db, burrowId))?.id ?? null] as const,
      ),
    ),
  );
  const reports = await Promise.all(
    rows.map(async (row) => {
      const owner = owners.get(row.burrowId) ?? null;
      const ask = row.handoffApprovalId ? asks.get(row.handoffApprovalId) : undefined;
      return {
        ...shownReport(row),
        handoff: row.handoffApprovalId
          ? { approvalId: row.handoffApprovalId, number: ask?.number ?? null, state: ask?.state ?? null }
          : null,
        // Whether the owner's report page offers “Build the fix” now: the app's own rule.
        canAskForFix:
          owner !== null &&
          (await reportPermissions(services.db, row, { id: owner, kind: 'person' })).handoff,
      };
    }),
  );
  services.log.info(
    { integrationId: query.integrationId ?? null, reports: reports.length },
    'root socket: read feedback reports',
  );
  return ok({ reports });
}

/** A report without the visitor's name, email or words; the assessor's free text stays out too, it may quote them. */
function shownReport(row: ReportRow) {
  const a = row.assessment;
  const c = row.conclusion;
  return {
    id: row.id,
    reference: row.reference,
    integrationId: row.integrationId,
    type: row.type,
    status: row.status,
    receivedAt: iso(row.createdAt),
    descriptionChars: [...row.description].length,
    contentRemoved: row.contentRemovedAt !== null,
    // The repository the report was taken in with: the one its fix is built in, whatever the settings say now.
    repoId: row.intake.repoId,
    assessment: {
      state: row.assessmentState,
      reason: row.assessmentReason,
      attempts: row.assessmentAttempts,
      outcome: a?.outcome ?? null,
      confidence: a?.confidence ?? null,
      severity: a?.severity.level ?? null,
      bugVerdict: c?.bugVerdict ?? null,
      options:
        c?.decision?.options.map((o) => ({ label: o.label, action: o.action, recommended: o.recommended })) ??
        null,
      decided: row.decided
        ? { option: row.decided.option, action: row.decided.action, decidedAt: row.decided.decidedAt }
        : null,
    },
    conversationId: row.conversationId,
    rootMessageId: row.rootMessageId,
  };
}

/** The owner's “Build the fix”: the same approval card the app's button makes, waiting for the owner's answer. */
async function askForFix(services: Services, id: string, body: unknown): Promise<Answer> {
  const parsed = HandoffBody.safeParse(body);
  if (!parsed.success)
    return problem(
      400,
      'bad_request',
      `Send {} or {"note": "…"} (a note of at most ${FEEDBACK_HANDOFF_NOTE_MAX} characters).`,
    );
  const [row] = await services.db
    .select({ id: feedbackReports.id, burrowId: feedbackReports.burrowId })
    .from(feedbackReports)
    .where(eq(feedbackReports.id, id));
  if (!row) return problem(404, 'not_found', 'There is no such report.');
  const owner = await thePerson(services.db, row.burrowId);
  if (!owner) return problem(404, 'not_found', NO_OWNER);
  const asked = await committed(() =>
    services.pipeline.commit(
      requestHandoff,
      { reportId: row.id, note: parsed.data.note ?? '' },
      { burrowId: row.burrowId, actorId: owner.id },
    ),
  );
  if ('refused' in asked) return asked.refused;
  const { approvalId, approvalNumber } = asked.result;
  services.log.info(
    { reportId: row.id, approvalId, number: approvalNumber },
    'root socket: asked for a feedback report’s fix as the owner',
  );
  const [approval] = await services.db
    .select({ state: approvals.state, messageId: approvals.messageId })
    .from(approvals)
    .where(eq(approvals.id, approvalId));
  return ok({
    reportId: row.id,
    approvalId,
    number: approvalNumber,
    state: approval?.state ?? 'pending',
    messageId: approval?.messageId ?? null,
  });
}

/** Runs a commit as the owner: what it saved, or its refusal as the command gave it. */
async function committed<R>(
  run: () => Promise<CommitResult<R>>,
): Promise<{ result: R } | { refused: Answer }> {
  try {
    const res = await run();
    if (res.status === 'ok') return { result: res.result };
    return { refused: problem(409, res.status, 'The change wasn’t saved.') };
  } catch (err) {
    if (err instanceof ApiError) return { refused: problem(err.status, err.code, err.message) };
    throw err;
  }
}
