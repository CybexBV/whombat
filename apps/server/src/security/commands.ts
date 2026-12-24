/**
 * Known security problems (docs/decisions/security-watch.md), the signed commands:
 *
 * - **`security.record`** (the watcher, as the agent): one pass's matches against the findings kept, and the places it
 *   compared.
 * - **`security.check`** (the watcher): the serious findings nobody judged yet go to the assistant in one quiet turn
 *   (trigger `security`), which ends with `security_report`.
 * - **`security.report`** (that turn's one tool): a verdict per finding. What affects the person and can't wait is told
 *   once: one message in their Chat with the updates as one plan (`look_plan`), whose *Go ahead* is the look's own, and
 *   one push. Whombat writes the steps; nothing installs before the person's yes.
 * - **`security.tidy`** (the watcher): checks that ended without a verdict are tried once more; then, or when no AI has
 *   been there for a day, Whombat tells what is critical or used in attacks in its own words.
 * - **`security.ignore`** (the person): Ignore on the page, and Bring it back.
 * - **`security.offer`** (Whombat, for the person's press on Update): the plan of exactly these findings, when none waits
 *   for them yet. The press is then the look's own Go ahead (`look.fix`).
 *
 * Events carry ids and counts, never what runs where.
 */
import {
  LOOK_SUMMARY_MAX,
  LOOK_TITLE_MAX,
  newId,
  SECURITY_CARD_ITEMS_MAX,
  SECURITY_ITEMS_MAX,
  SECURITY_WHY_MAX,
  SecurityReportInput,
  type SecurityUpdateResult,
  type SecurityVerdict,
  securityKey,
} from '@whombat/core';
import { and, eq, inArray, isNull, lt } from 'drizzle-orm';
import { z } from 'zod';
import type { ApplyContext } from '../commit/types';
import { defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import {
  dispatches,
  type SecurityFindingRow,
  type SecurityPlaceRow,
  securityFindings,
  securityPasses,
} from '../db/schema/index';
import { linkOfMessage } from '../domain/links';
import { postMessage } from '../domain/messages';
import { notifyInCommit } from '../domain/notify';
import { ensurePersonalDm } from '../domain/personal-dm';
import { threadPushGroup } from '../domain/push-preview';
import { thePerson } from '../domain/the-person';
import { wakeQuietly } from '../domain/wake';
import { homeAudience, publishHomeChanged } from '../home/notify';
import { tServer } from '../i18n/catalog';
import { badRequest, forbidden, notFound } from '../lib/errors';
import {
  endPlanOnMessage,
  insertLookResearch,
  runningSecurityPlans,
  waitingSecurityPlans,
} from '../looks/reads';
import { findingPushText, planMessageText } from '../looks/research';
import { loadConversationRow } from '../read/conversations';
import { loadMessageRow } from '../read/messages';
import { loadPrincipalRow, type PrincipalRow } from '../read/principals';
import { plainSentence, securityMessage } from './advice';
import { dressToldMessages, republishSecurityCards, securityCardOf } from './card';
import { coverOf, goesAlong, passChange, planPlace, planSteps } from './findings';
import type { Match } from './match';

/** The longest a check's turn may take before Whombat stops waiting for it. */
export const CHECKING_MAX_MS = 30 * 60_000;
/** Turns that may end without a verdict before Whombat goes on by itself. */
export const CHECK_TRIES = 2;
/** How long a finding is kept after it went. */
export const GONE_KEEP_MS = 90 * 86_400_000;

/** What a turn hears when it calls `security_report` without being a check. */
export const NOT_A_SECURITY_CHECK =
  'security_report is only for the security problems Whombat asks you to judge.';
/** What a check's turn hears when it calls anything else. */
export const SECURITY_TOOL_REFUSED =
  'While judging security problems you only judge what Whombat gave you: end with security_report.';

const Id = z.string().min(1).max(64);

/** The findings a check's turn judges, by their ref. */
export async function findingsOfTurn(
  db: Db | Tx,
  burrowId: string,
  dispatchId: string,
): Promise<SecurityFindingRow[]> {
  const rows = await db
    .select()
    .from(securityFindings)
    .where(
      and(
        eq(securityFindings.burrowId, burrowId),
        eq(securityFindings.dispatchId, dispatchId),
        eq(securityFindings.state, 'checking'),
        isNull(securityFindings.goneAt),
      ),
    );
  return rows.sort((a, b) => Number(a.ref?.slice(1)) - Number(b.ref?.slice(1)));
}

async function changed(ctx: ApplyContext): Promise<void> {
  publishHomeChanged(ctx, await homeAudience(ctx, ctx.burrow.id), ['things']);
}

export const recordSecurity = defineCommand({
  name: 'security.record',
  schema: z.object({
    matches: z.custom<Match[]>((v) => Array.isArray(v)),
    /** Things that couldn't be read this time. */
    unread: z.array(z.string().max(500)).max(100_000),
    places: z.custom<SecurityPlaceRow[]>((v) => Array.isArray(v)),
    /** When the lists were last read whole. */
    readAt: z.date().nullable(),
    /** One of the lists couldn't be read this time. */
    failed: z.boolean(),
    locale: z.string().max(35).default('en'),
  }),
  async apply(tx, ctx, input): Promise<{ added: number; updated: number; gone: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only Whombat compares what you run.');
    const live = await tx
      .select()
      .from(securityFindings)
      .where(and(eq(securityFindings.burrowId, ctx.burrow.id), isNull(securityFindings.goneAt)))
      .for('update');
    const change = passChange(live, input.matches, new Set(input.unread));
    await dressToldMessages(ctx, live, input.locale);
    for (const facts of change.add)
      await tx.insert(securityFindings).values({
        ...facts,
        id: newId('securityFinding'),
        burrowId: ctx.burrow.id,
        state: 'open',
        foundAt: ctx.now,
        changedAt: ctx.now,
      });
    for (const u of change.update)
      await tx
        .update(securityFindings)
        .set({
          name: u.facts.name,
          severity: u.facts.severity,
          exploited: u.facts.exploited,
          fixed: u.facts.fixed,
          advisories: u.facts.advisories,
          targets: u.facts.targets,
          changedAt: ctx.now,
          ...(u.reopen
            ? {
                state: 'open' as const,
                tries: 0,
                dispatchId: null,
                ref: null,
                verdict: null,
                urgent: false,
                why: null,
                judged: null,
                toldAt: null,
                researchId: null,
                conversationId: null,
                threadRootId: null,
              }
            : {}),
          ...(u.unignore ? { ignoredAt: null, ignored: null } : {}),
        })
        .where(eq(securityFindings.id, u.id));
    if (change.gone.length)
      await tx
        .update(securityFindings)
        .set({ goneAt: ctx.now })
        .where(inArray(securityFindings.id, change.gone));
    await tx
      .delete(securityFindings)
      .where(
        and(
          eq(securityFindings.burrowId, ctx.burrow.id),
          lt(securityFindings.goneAt, new Date(ctx.now.getTime() - GONE_KEEP_MS)),
        ),
      );
    const [before] = await tx.select().from(securityPasses).where(eq(securityPasses.burrowId, ctx.burrow.id));
    const pass = {
      readAt: input.readAt ?? before?.readAt ?? null,
      failedSince: input.failed ? (before?.failedSince ?? ctx.now) : null,
      places: input.places,
      passedAt: ctx.now,
    };
    await tx
      .insert(securityPasses)
      .values({ burrowId: ctx.burrow.id, ...pass })
      .onConflictDoUpdate({ target: securityPasses.burrowId, set: pass });
    const counts = {
      added: change.add.length,
      updated: change.update.length,
      gone: change.gone.length,
    };
    await sayReady(ctx, live, change.update, input.locale);
    if (counts.updated || counts.gone) {
      const moved = new Set([...change.gone, ...change.update.map((u) => u.id)]);
      await republishSecurityCards(
        ctx,
        live.filter((f) => moved.has(f.id)),
      );
    }
    if (counts.added || counts.updated || counts.gone) {
      await ctx.emit({
        type: 'security.compared',
        kind: 'System',
        text: null,
        where: null,
        payload: counts,
      });
      await changed(ctx);
    }
    return counts;
  },
});

export const startSecurityCheck = defineCommand({
  name: 'security.check',
  schema: z.object({ findingIds: z.array(Id).min(1).max(SECURITY_ITEMS_MAX), personId: Id }),
  async apply(tx, ctx, input): Promise<{ dispatchId: string } | null> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant judges security problems.');
    const rows = await tx
      .select()
      .from(securityFindings)
      .where(
        and(
          eq(securityFindings.burrowId, ctx.burrow.id),
          inArray(securityFindings.id, input.findingIds),
          eq(securityFindings.state, 'open'),
          isNull(securityFindings.goneAt),
          isNull(securityFindings.ignoredAt),
        ),
      )
      .for('update');
    if (!rows.length) return null;
    const agent = await loadPrincipalRow(tx, ctx.actor.id);
    const person = await loadPrincipalRow(tx, input.personId);
    if (!agent || person?.kind !== 'person' || person.burrowId !== ctx.burrow.id || !person.accountId)
      return null;
    const chatId = await ensurePersonalDm(ctx, agent, person);
    const woken = await wakeQuietly(ctx, {
      agentId: agent.id,
      conversationId: chatId,
      // A thread id no message has: the turn reads no conversation, and nothing of it is ever posted.
      threadRootId: newId('message'),
      person: person.accountId,
      trigger: 'security',
      coalesce: false,
      own: true,
      background: true,
    });
    if (!woken) return null;
    const order = new Map(input.findingIds.map((id, i) => [id, i + 1]));
    for (const row of rows)
      await tx
        .update(securityFindings)
        .set({
          state: 'checking',
          dispatchId: woken.dispatchId,
          ref: `s${order.get(row.id)}`,
          changedAt: ctx.now,
        })
        .where(eq(securityFindings.id, row.id));
    await ctx.emit({
      type: 'security.check_started',
      kind: 'System',
      text: null,
      where: null,
      payload: { findings: rows.length, dispatchId: woken.dispatchId },
    });
    await changed(ctx);
    return { dispatchId: woken.dispatchId };
  },
});

/**
 * What the person was told can't be updated yet, because its maker had nothing newer, and now can: one line in its
 * thread and one push. The card there has its Update button by then.
 */
async function sayReady(
  ctx: ApplyContext,
  live: readonly SecurityFindingRow[],
  updates: ReturnType<typeof passChange>['update'],
  locale: string,
): Promise<void> {
  const ready = updates.flatMap((u) => {
    const was = live.find((f) => f.id === u.id);
    return was?.threadRootId &&
      was.conversationId &&
      !u.reopen &&
      !was.ignoredAt &&
      was.targets.some((t) => t.waits) &&
      !was.targets.some((t) => t.canUpdate) &&
      u.facts.targets.some((t) => t.canUpdate)
      ? [{ id: u.id, name: u.facts.name, conversationId: was.conversationId, root: was.threadRootId }]
      : [];
  });
  const person = ready.length ? await thePerson(ctx.tx, ctx.burrow.id) : null;
  if (!person) return;
  for (const r of ready) {
    const conversation = await loadConversationRow(ctx.tx, r.conversationId);
    if (!conversation) continue;
    const text = tServer(locale, 'security.ready', { name: plainSentence(r.name, 120) });
    const posted = await postMessage(ctx, {
      conversation,
      text,
      threadRootId: r.root,
      clientId: `security-ready:${r.id}:${ctx.now.getTime().toString(36)}`.slice(0, 120),
      mentions: [],
      dispatch: false,
      notifyMentions: false,
      notifyDmPerson: false,
    });
    await notifyInCommit(ctx, {
      burrowId: ctx.burrow.id,
      burrowSlug: ctx.burrow.slug,
      principalId: person.id,
      kind: 'needs_you' as const,
      actorId: ctx.actor.id,
      where: 'Chat',
      text,
      link: await linkOfMessage(ctx.tx, conversation, posted.id, r.root),
      createdAt: ctx.now,
      dedupKey: `security:${posted.id}`,
      messageId: posted.id,
      group: threadPushGroup(r.conversationId, r.root),
    });
  }
}

/** Posts the message about these findings with its plan, pushes it once, and notes where it was told. */
async function tell(
  ctx: ApplyContext,
  rows: readonly SecurityFindingRow[],
  who: { agent: PrincipalRow; person: PrincipalRow },
  words: { title: string; summary: string },
  locale: string,
  /** Findings that affect the same servers and wait for nothing: their updates join the plan. */
  along: readonly SecurityFindingRow[] = [],
  /** The person asked for it just now, so nothing is pushed to their phone. */
  asked = false,
): Promise<{ lookKey: string | null; messageId: string }> {
  const conversationId = await ensurePersonalDm(ctx, who.agent, who.person);
  const conversation = await loadConversationRow(ctx.tx, conversationId);
  if (!conversation) throw notFound('Chat');
  const steps = planSteps([...rows, ...along], locale);
  const researchId = steps.length ? newId('lookResearch') : null;
  const things = [...new Set(rows.flatMap((r) => r.targets.map((t) => t.thing)))];
  const first = rows[0]?.targets[0];
  const only = things.length === 1 && first?.thing.startsWith('server:') ? first : null;
  const posted = await postMessage(ctx, {
    conversation,
    text: securityMessage(rows, along, words.summary, locale),
    clientId:
      `security:${researchId ?? rows.map((r) => r.id).join(',')}:${ctx.now.getTime().toString(36)}`.slice(
        0,
        120,
      ),
    card: securityCardOf([...rows, ...along], words, locale),
    subject: only
      ? { kind: 'server', id: only.thing.slice('server:'.length, 200), name: only.name.slice(0, 120) }
      : null,
    // One push of its own below, in the words of the plan.
    mentions: [],
    dispatch: false,
    notifyMentions: false,
    notifyDmPerson: false,
  });
  const name = planPlace(rows, locale);
  if (researchId)
    await insertLookResearch(ctx.tx, {
      id: researchId,
      burrowId: ctx.burrow.id,
      agentId: who.agent.id,
      personId: who.person.id,
      lookKey: securityKey(researchId),
      kind: 'server',
      name,
      checkId: null,
      subject: '',
      rank: 1,
      state: 'found',
      title: words.title,
      summary: words.summary,
      plan: steps,
      planMessageId: posted.id,
      conversationId,
      threadRootId: posted.id,
      startedAt: ctx.now,
      stateAt: ctx.now,
      reportedAt: ctx.now,
      pushedAt: ctx.now,
    });
  await ctx.tx
    .update(securityFindings)
    .set({ toldAt: ctx.now, researchId, conversationId, threadRootId: posted.id })
    .where(
      inArray(
        securityFindings.id,
        [...rows, ...(steps.length ? along : [])].map((r) => r.id),
      ),
    );
  const told = { lookKey: researchId ? securityKey(researchId) : null, messageId: posted.id };
  if (asked) return told;
  const text =
    (researchId ? findingPushText({ title: words.title, fixLabel: null, plan: steps, name }) : null) ??
    `${planMessageText(words.title)} ${words.summary}`;
  await notifyInCommit(ctx, {
    burrowId: ctx.burrow.id,
    burrowSlug: ctx.burrow.slug,
    principalId: who.person.id,
    kind: 'needs_you' as const,
    actorId: who.agent.id,
    where: 'Chat',
    text,
    link: await linkOfMessage(ctx.tx, conversation, posted.id, posted.id),
    createdAt: ctx.now,
    dedupKey: `security:${posted.id}`,
    messageId: posted.id,
    group: threadPushGroup(conversationId, posted.id),
  });
  return told;
}

async function judge(
  ctx: ApplyContext,
  row: SecurityFindingRow,
  v: { verdict: SecurityVerdict; urgent: boolean; why: string | null },
): Promise<void> {
  await ctx.tx
    .update(securityFindings)
    .set({ state: 'judged', ...v, judged: coverOf(row), changedAt: ctx.now })
    .where(eq(securityFindings.id, row.id));
}

export const reportSecurity = defineCommand({
  name: 'security.report',
  schema: z.object({ dispatchId: Id, report: SecurityReportInput, locale: z.string().max(35) }),
  async apply(tx, ctx, input): Promise<{ told: boolean }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only the assistant judges security problems.');
    const [dispatch] = await tx.select().from(dispatches).where(eq(dispatches.id, input.dispatchId));
    if (dispatch?.burrowId !== ctx.burrow.id || dispatch.trigger !== 'security')
      throw forbidden(NOT_A_SECURITY_CHECK);
    const rows = await findingsOfTurn(tx, ctx.burrow.id, input.dispatchId);
    if (!rows.length) throw forbidden('You already judged these.');
    const { report } = input;
    const given = new Map(report.items.map((i) => [i.ref, i]));
    const missing = rows.filter((r) => !given.has(r.ref ?? '')).map((r) => r.ref);
    const extra = report.items.filter((i) => !rows.some((r) => r.ref === i.ref)).map((i) => i.ref);
    if (missing.length || extra.length || given.size !== report.items.length)
      throw badRequest(
        `Give each item one verdict${missing.length ? `; missing: ${missing.join(', ')}` : ''}${extra.length ? `; unknown: ${extra.join(', ')}` : ''}. Then call security_report again.`,
      );
    if (report.items.some((i) => i.urgent && i.verdict !== 'affects'))
      throw badRequest('Only something that affects them can be urgent. Call security_report again.');
    const decisions = rows.map((row) => {
      const item = given.get(row.ref ?? '');
      if (!item) throw badRequest('Missing security verdict.');
      return {
        ...row,
        verdict: item.verdict,
        urgent: item.urgent,
        why: plainSentence(item.why, SECURITY_WHY_MAX) || null,
      };
    });
    const urgent = decisions.filter((r) => r.urgent && !r.ignoredAt);
    const title = plainSentence(report.title ?? '', LOOK_TITLE_MAX);
    const summary = plainSentence(report.summary ?? '', LOOK_SUMMARY_MAX);
    if (urgent.length && (!title || !summary))
      throw badRequest('With an urgent item, give title and summary too. Call security_report again.');
    for (const row of decisions)
      await judge(ctx, row, { verdict: row.verdict, urgent: row.urgent, why: row.why });
    if (urgent.length) {
      const agent = await loadPrincipalRow(tx, ctx.actor.id);
      const person = await personOfTurn(tx, ctx.burrow.id, dispatch.onBehalfOfAccountId);
      if (!agent || !person) throw notFound('Chat');
      const affects = decisions.filter((r) => r.verdict === 'affects' && !r.urgent && !r.ignoredAt);
      await tell(
        ctx,
        urgent,
        { agent, person },
        { title, summary },
        input.locale,
        goesAlong(urgent, affects),
      );
    }
    await ctx.emit({
      type: 'security.judged',
      kind: 'System',
      text: null,
      where: null,
      payload: { findings: rows.length, urgent: urgent.length, dispatchId: input.dispatchId },
    });
    await changed(ctx);
    return { told: urgent.length > 0 };
  },
});

async function personOfTurn(
  tx: Tx,
  burrowId: string,
  accountId: string | null,
): Promise<PrincipalRow | null> {
  if (!accountId) return null;
  const person = await thePerson(tx, burrowId);
  return person?.accountId === accountId ? person : null;
}

export const tidySecurity = defineCommand({
  name: 'security.tidy',
  schema: z.object({
    /** Turns that ended, or that no runner took in time. */
    ended: z.array(Id).max(50),
    /** Findings Whombat tells itself: no AI has been there to judge them. */
    plain: z.array(Id).max(SECURITY_ITEMS_MAX),
    personId: Id,
    locale: z.string().max(35),
  }),
  async apply(tx, ctx, input): Promise<{ told: number }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only Whombat tidies its own checks.');
    const mine = and(eq(securityFindings.burrowId, ctx.burrow.id), isNull(securityFindings.goneAt));
    const plain = new Set(input.plain);
    if (input.ended.length) {
      const rows = await tx
        .select()
        .from(securityFindings)
        .where(
          and(
            mine,
            eq(securityFindings.state, 'checking'),
            inArray(securityFindings.dispatchId, input.ended),
          ),
        )
        .for('update');
      for (const row of rows) {
        await tx
          .update(securityFindings)
          .set({ state: 'open', tries: row.tries + 1, dispatchId: null, ref: null, changedAt: ctx.now })
          .where(eq(securityFindings.id, row.id));
        if (row.tries + 1 >= CHECK_TRIES) plain.add(row.id);
      }
      // One no runner took in time is over: it is never judged late.
      await tx
        .update(dispatches)
        .set({ state: 'cancelled', finishedAt: ctx.now, error: 'expired' })
        .where(and(inArray(dispatches.id, input.ended), eq(dispatches.state, 'queued')));
    }
    const rows = plain.size
      ? await tx
          .select()
          .from(securityFindings)
          .where(
            and(
              mine,
              eq(securityFindings.state, 'open'),
              isNull(securityFindings.ignoredAt),
              inArray(securityFindings.id, [...plain]),
            ),
          )
          .for('update')
      : [];
    // Without a judgement only what is critical or used in attacks is worth a message.
    const urgent = rows.filter((r) => r.exploited || r.severity === 'critical');
    for (const row of rows)
      await judge(ctx, row, {
        verdict: urgent.includes(row) ? 'affects' : 'unsure',
        urgent: urgent.includes(row),
        why: null,
      });
    if (urgent.length) {
      const agent = await loadPrincipalRow(tx, ctx.actor.id);
      const person = await loadPrincipalRow(tx, input.personId);
      if (!agent || person?.kind !== 'person' || person.burrowId !== ctx.burrow.id) throw notFound('Chat');
      const [first] = urgent;
      await tell(
        ctx,
        urgent,
        { agent, person },
        {
          title:
            urgent.length === 1
              ? plainSentence(
                  tServer(input.locale, 'security.plain.title', { name: first?.name ?? '' }),
                  LOOK_TITLE_MAX,
                )
              : tServer(input.locale, 'security.plain.titleMany', { count: urgent.length }),
          summary: tServer(input.locale, 'security.plain.summary').slice(0, LOOK_SUMMARY_MAX),
        },
        input.locale,
      );
    }
    if (rows.length || input.ended.length) {
      await ctx.emit({
        type: 'security.tidied',
        kind: 'System',
        text: null,
        where: null,
        payload: { ended: input.ended.length, told: urgent.length },
      });
      await changed(ctx);
    }
    return { told: urgent.length };
  },
});

export const ignoreSecurity = defineCommand({
  name: 'security.ignore',
  schema: z.object({ findingId: Id, ignored: z.boolean() }),
  async apply(tx, ctx, input): Promise<{ ignored: boolean }> {
    if (ctx.actor.kind !== 'person') throw forbidden('Only you can ignore a security problem.');
    const [row] = await tx
      .select()
      .from(securityFindings)
      .where(
        and(
          eq(securityFindings.id, input.findingId),
          eq(securityFindings.burrowId, ctx.burrow.id),
          isNull(securityFindings.goneAt),
        ),
      )
      .for('update');
    if (!row) throw notFound('Finding');
    if ((row.ignoredAt !== null) === input.ignored) return { ignored: input.ignored };
    await tx
      .update(securityFindings)
      .set(
        input.ignored
          ? { ignoredAt: ctx.now, ignored: coverOf(row), changedAt: ctx.now }
          : { ignoredAt: null, ignored: null, changedAt: ctx.now },
      )
      .where(eq(securityFindings.id, row.id));
    await ctx.emit({
      type: input.ignored ? 'security.ignored' : 'security.unignored',
      kind: 'System',
      text: null,
      where: null,
      payload: { findingId: row.id },
    });
    await republishSecurityCards(ctx, [row]);
    await changed(ctx);
    return { ignored: input.ignored };
  },
});

/**
 * What the person's press on Update takes: the plan that already waits for these findings, else one made of exactly
 * them, in their thread when they were told, or a new one. Nothing starts here: the press itself is `look.fix`.
 */
export const offerSecurityUpdate = defineCommand({
  name: 'security.offer',
  schema: z.object({
    findingIds: z.array(Id).min(1).max(SECURITY_CARD_ITEMS_MAX),
    personId: Id,
    locale: z.string().max(35),
  }),
  async apply(tx, ctx, input): Promise<{ lookKey: string | null; doing: SecurityUpdateResult | null }> {
    if (ctx.actor.kind !== 'agent') throw forbidden('Only Whombat makes the plan.');
    const live = await tx
      .select()
      .from(securityFindings)
      .where(and(eq(securityFindings.burrowId, ctx.burrow.id), isNull(securityFindings.goneAt)))
      .for('update');
    const asked = live.filter((f) => input.findingIds.includes(f.id) && f.targets.some((t) => t.canUpdate));
    // A second press, or one on another screen, must not run the same update twice.
    const running = await runningSecurityPlans(tx, ctx.burrow.id);
    const rows = asked.filter((f) => !f.researchId || !running.has(f.researchId));
    const doing = asked.find((f) => f.researchId && running.has(f.researchId));
    if (!rows.length)
      return {
        lookKey: null,
        doing:
          doing?.conversationId && doing.threadRootId
            ? { conversationId: doing.conversationId, threadRootId: doing.threadRootId }
            : null,
      };
    const waiting = await waitingSecurityPlans(tx, ctx.burrow.id);
    const [planned] = new Set(rows.map((r) => r.researchId));
    // The waiting plan is this press's only when it does nothing else.
    const inPlan = live.filter((f) => f.researchId === planned && f.targets.some((t) => t.canUpdate));
    if (
      planned &&
      waiting.includes(planned) &&
      inPlan.length === rows.length &&
      rows.every((r) => r.researchId === planned)
    )
      return { lookKey: securityKey(planned), doing: null };
    const steps = planSteps(rows, input.locale);
    if (!steps.length) return { lookKey: null, doing: null };
    const agent = await loadPrincipalRow(tx, ctx.actor.id);
    const person = await loadPrincipalRow(tx, input.personId);
    if (!agent || person?.kind !== 'person' || person.burrowId !== ctx.burrow.id) throw notFound('Chat');
    const [first] = rows;
    const title = plainSentence(
      rows.length === 1
        ? tServer(input.locale, 'security.step.container', { what: first?.name ?? '' })
        : tServer(input.locale, 'security.plain.titleMany', { count: rows.length }),
      LOOK_TITLE_MAX,
    );
    const summary = plainSentence(
      (rows.length === 1 ? first?.why : null) || tServer(input.locale, 'security.plain.summary'),
      LOOK_SUMMARY_MAX,
    );
    // Told before, but without anything Whombat could do then: the plan joins that message's card.
    const root = first?.threadRootId;
    const message =
      root && rows.every((r) => r.threadRootId === root) ? await loadMessageRow(tx, root) : null;
    if (first?.conversationId && message?.card?.kind === 'security') {
      const researchId = newId('lookResearch');
      // The plan it had is replaced: one that failed, or one that also did more than this press asks.
      await endPlanOnMessage(tx, message.id, ctx.now);
      await insertLookResearch(tx, {
        id: researchId,
        burrowId: ctx.burrow.id,
        agentId: agent.id,
        personId: person.id,
        lookKey: securityKey(researchId),
        kind: 'server',
        name: planPlace(rows, input.locale),
        checkId: null,
        subject: '',
        rank: 1,
        state: 'found',
        title: message.card.title,
        summary: message.card.summary ?? summary,
        plan: steps,
        planMessageId: message.id,
        conversationId: first.conversationId,
        threadRootId: message.id,
        startedAt: ctx.now,
        stateAt: ctx.now,
        reportedAt: ctx.now,
        pushedAt: ctx.now,
      });
      await tx
        .update(securityFindings)
        .set({ researchId })
        .where(
          inArray(
            securityFindings.id,
            rows.map((r) => r.id),
          ),
        );
      await republishSecurityCards(ctx, rows);
      return { lookKey: securityKey(researchId), doing: null };
    }
    const told = await tell(ctx, rows, { agent, person }, { title, summary }, input.locale, [], true);
    return { lookKey: told.lookKey, doing: null };
  },
});

export const SECURITY_COMMANDS = [
  recordSecurity,
  startSecurityCheck,
  reportSecurity,
  tidySecurity,
  ignoreSecurity,
  offerSecurityUpdate,
];
