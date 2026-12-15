/**
 * Home and Watch for one person (docs/decisions/one-whombat.md ONE-05, ONE-07; one-whombat-assistant.md ONE-DW25…).
 *
 * Built in here: Needs you from the approvals the person may decide (Yes, do it · Tonight · No), their
 * assistant's open questions in their chats, and connections that need connecting again; Working on from the
 * assistant's newest open plan in their chats; Chats with the assistant (home-redesign.md HR-21, HR-40…HR-42: the
 * chats `chats.list` reads, ordered by `chats.ts`); Your things from the connections they may see (the health poller's
 * glance, the last call that worked); Automations today; their widgets; Done recently. The registry adds what other
 * parts know (servers, devices, enrollments, alerts). Watch: the connections that stopped working and the automations
 * that failed today, plus the registry's (server alerts, hints). A person's snoozes and acknowledgements apply to both.
 * The one Needs you list puts both together, each item in its group, and its `you` group is the count every place shows
 * (needs-you-list.md NYL-01…NYL-04); `needsYou` and `watch.list` stay as they were for an older app.
 */

import {
  type ApprovalYes,
  type AutomationToday,
  catalogEntry,
  chatHref,
  chatThreadHref,
  codeProjectHref,
  DONE_RECENTLY_MAX,
  type HomeOverview,
  type HomeRef,
  type HomeShell,
  type InboxLine,
  isAgentConnection,
  isGatewayConnection,
  type LookResearch,
  NEEDS_YOU_FIRST_KINDS,
  type NeedsYouItem,
  needsYouCount,
  needsYouGroupOf,
  QUESTION_LATER_AFTER_MS,
  QUIET_TRIGGERS,
  questionTitle,
  SUGGESTIONS_MAX,
  type ThingSummary,
  teamReportDraftWords,
  thingHref,
  thingId,
  type WatchItem,
  type WorkingTask,
} from '@whombat/core';
import { APPROVAL_ASK_WORDS, approvalAskWords, approvalFixWords } from '@whombat/core/approvals';
import { UNIFIED_APP_MINOR, WIRE_EFFICIENCY_MINOR } from '@whombat/protocol/session';
import { and, desc, eq, gt, gte, inArray, isNull, notInArray, or, type SQL, sql } from 'drizzle-orm';
import { financeCardHref, financeCardWaits, isFinanceData } from '../approvals/finance-card';
import { windowStartOf } from '../care/window';
import type { BurrowRow } from '../commit/types';
import { logoOf } from '../connections/look';
import type { Db } from '../db/client';
import {
  automationRuns,
  automations,
  catalogConnections,
  conversations,
  dispatches,
  messages,
  needsYouSnoozes,
  plans,
} from '../db/schema/index';
import { tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { localizeTree } from '../i18n/phrases';
import { liveResearches } from '../looks/research';
import { hiddenProjectPlanIds } from '../projects/reads';
import type { PrincipalRow } from '../read/principals';
import { loadAgentRow } from '../read/principals';
import type { Services } from '../services';
import { TEAM_REPORT_ACTION, teamReportDraftHref } from '../team-reports/commands';
import { feedbackThing } from '../things/accounts/feedback';
import { displayName, partOfMap } from '../things/part-of';
import { carryNotice, connectionVerdict, withNotice } from '../things/quiet/connection';
import type { GlanceLine, QuietedLine } from '../things/quiet/glance';
import { NO_QUIET, type QuietBook, quietBook, type ThingQuiet } from '../things/quiet/store';
import { activeWindow, thingCause } from '../things/quiet/windows';
import { causeHref } from '../things/quiet/wire';
import { featureRequestItems } from '../trackers/features';
import { onePasswordRefLine } from '../vault/onepassword/inbox';
import { ONEPASSWORD_CATALOG_ID } from '../vault/onepassword/store';
import { arrangedOf } from './arrange';
import { assistantCalled } from './assistant-name';
import { doneRecently } from './changes';
import {
  type HomeChat,
  homeChats,
  type PlanProgress,
  planIsOpen,
  planProgress,
  workingStepsOf,
} from './chats';
import { doneToday } from './done';
import { githubThing } from './github-thing';
import { mailThings } from './mail-glance';
import { NEEDS_YOU_LIST_MAX, needsYouListAll, thingNames, withResearch } from './needs-you-list';
import { QUESTION_LEAVES_AFTER_MS } from './question-answer';
import {
  collectNeedsYou,
  collectThings,
  collectWatch,
  type SourceCtx,
  type SourceFailure,
  sourceReads,
} from './registry';
import { nextLocalTime, startOfLocalDay } from './time';
import type { ConnectionGlance } from './types';
import { type ViewerChats, viewerChats } from './viewer-chats';
import { listWidgets } from './widgets';

/** When “Remind me tomorrow” and “Not now” bring an item back: tomorrow at this local time (`home/time.ts`). */
export { SNOOZE_HOUR } from './time';

const SEVERITY_ORDER = { bad: 0, warn: 1, info: 2 } as const;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A Needs you item and the chat with the assistant it waits in, if any (a chat's `waiting`, HR-41). */
interface Sourced {
  item: NeedsYouItem;
  conversationId: string | null;
  /** The thread of that chat it waits in (its root message); null: none known. */
  rootId: string | null;
}

/* Needs you ------------------------------------------------------------------------------------- */

/**
 * The pending approvals the viewer may decide (the rule of `decidablePendingCount`), newest first, those they put off
 * last so the cut never takes one that counts. A retired agent's requests are left out: retiring withdraws them, and
 * one an older binary left pending asks for something nobody will do.
 */
async function decidableApprovals(db: Db, burrowId: string, viewer: PrincipalRow, marked: readonly string[]) {
  if (viewer.kind !== 'person') return [];
  // The person decides every approval (one-person.md OP-S62).
  return db.execute<{
    id: string;
    number: number;
    title: string;
    question: string;
    explainer: string;
    summary: string;
    conversation_id: string;
    created_at: string;
    action_name: string | null;
    action_data: unknown;
    own_lines: string[] | null;
    yes: ApprovalYes | null;
    root_id: string | null;
  }>(sql`
    select a.id, a.number, a.title, a.question, a.explainer, a.summary, a.conversation_id, a.created_at, a.yes,
           (select coalesce(m.thread_root_id, m.id) from messages m where m.id = a.message_id) as root_id,
           case when a.action->>'type' = 'custom' then a.action->'params'->>'name' end as action_name,
           case when a.action->>'type' = 'custom' then a.action->'params'->'data' end as action_data,
           case when a.action->>'type' = 'connection_call'
                  or (a.action->>'type' = 'custom' and a.action->'params'->>'name' = 'settings_change'
                      and a.action->'params'->'data'->>'worded' = 'true')
                then a.what_happens end as own_lines
      from approvals a
     where a.burrow_id = ${burrowId} and a.state = 'pending'
     order by ${sql.join([...markedLast(sql`a.number::text`, marked), sql`a.created_at desc`], sql`, `)}
     limit ${NEEDS_YOU_LIST_MAX}`);
}

/** The most an Inbox item's body holds (`NeedsYouItem.body`). */
const BODY_MAX = 600;

/**
 * An approval's Inbox words. A connection call's or a page action's own lines (its WHAT HAPPENS after the first: a power
 * cut, this Whombat going down, passthrough at 0 A) come first, since the row offers Yes without the approval's own page.
 */
export function inboxBody(r: { explainer: string; summary: string; own_lines: string[] | null }): string {
  const warning = Array.isArray(r.own_lines) ? r.own_lines.slice(1).filter((l) => typeof l === 'string') : [];
  return [...warning, r.explainer || r.summary || ''].filter(Boolean).join(' ');
}

async function approvalItems(
  ctx: SourceCtx,
  viewer: PrincipalRow,
  burrow: BurrowRow,
  marks: Marks,
): Promise<Sourced[]> {
  const rows = await decidableApprovals(ctx.db, burrow.id, viewer, markedIds(marks, 'approval'));
  const locale = ctx.locale;
  const start = windowStartOf(burrow);
  const later = nextLocalTime(ctx.now, burrow.timeZone, start.hour, start.minute);
  return rows.map((r) => {
    const body = inboxBody(r);
    const item: NeedsYouItem = {
      id: `approval:${r.number}`,
      ref: { kind: 'approval', id: String(r.number) },
      kind: 'approval',
      severity: 'warn',
      title: clip(r.question || r.title, 200),
      body: clip(body, BODY_MAX),
      at: new Date(r.created_at).toISOString(),
      approvalNumber: r.number,
      // A fix card asks Fix it · Not now and never offers tonight (`approvalActions`).
      ...(r.yes === 'fix' ? { approvalYes: 'fix' as const } : {}),
      actions: inboxApprovalActions(body, later, locale, r.yes ?? undefined),
    };
    return {
      conversationId: r.conversation_id,
      rootId: r.root_id,
      item:
        r.action_name === TEAM_REPORT_ACTION
          ? draftItem(item, r.action_data, locale)
          : isFinanceData(r.action_data)
            ? financeItem(item, r.number, locale)
            : item,
    };
  });
}

/**
 * A Finance card in the Inbox: only Open, to the approval with every line the yes would book. A yes or a yes tonight
 * from the Inbox row would book what the owner never saw, and a booking waiting for the night could post a draft
 * changed since. Its own words (the business, the supplier) stay on the card: the row says only that a step waits.
 */
function financeItem(item: NeedsYouItem, number: number, locale?: string): NeedsYouItem {
  const href = financeCardHref(number);
  return {
    ...item,
    title: financeCardWaits(locale),
    body: '',
    href,
    actions: [
      { id: 'open', label: tServer(locale, 'finance.card.open'), style: 'primary', kind: 'open', href },
    ],
  };
}

/**
 * The assistant's draft report in the Inbox (team-reports.md): it goes now or not at all, its body is exactly what would
 * be sent, and its form is where the person changes it (Edit). A draft too long for the item can't be read there in
 * full, so it isn't sent from there either: its card, which holds all of it, takes the yes.
 */
function draftItem(item: NeedsYouItem, data: unknown, locale?: string): NeedsYouItem {
  const words = teamReportDraftWords(data);
  const draftId = (data as { draftId?: unknown } | null)?.draftId;
  const fits = words !== null && words.length <= BODY_MAX;
  return {
    ...item,
    ...(words ? { body: fits ? words : clip(words, BODY_MAX) } : {}),
    ...(typeof draftId === 'string' ? { href: teamReportDraftHref(draftId) } : {}),
    actions: approvalActions(null, locale).filter((a) => fits || a.kind !== 'approve'),
  };
}

/**
 * An approval row's buttons. A row too short for the approval's own lines (a change of what the assistant may do that
 * names many keys) takes no yes, now or tonight: the approval, which shows every line, does.
 */
export function inboxApprovalActions(
  body: string,
  later: Date | null,
  locale?: string,
  yes?: ApprovalYes,
): NeedsYouItem['actions'] {
  const actions = approvalActions(later, locale, yes);
  return body.length <= BODY_MAX ? actions : actions.filter((a) => a.kind === 'decline');
}

/**
 * The approval's words everywhere (needs-you-list.md): a yes, a yes for `later` (tonight), a no; without a later
 * time a yes and a no; a fix card's *Fix it* and *Not now*.
 */
function approvalActions(tonight: Date | null, locale?: string, yes?: ApprovalYes): NeedsYouItem['actions'] {
  const ask = locale ? approvalAskWords(locale) : APPROVAL_ASK_WORDS;
  const fix = yes === 'fix' ? approvalFixWords(locale) : null;
  const later = fix ? null : tonight;
  const words = fix
    ? { yes: fix.yes, yesOnly: fix.yes, tonight: ask.later, no: fix.no }
    : { yes: ask.now, yesOnly: ask.yes, tonight: ask.later, no: ask.no };
  return [
    {
      id: 'approve',
      label: later ? words.yes : words.yesOnly,
      style: 'primary',
      kind: 'approve',
    },
    ...(later
      ? [
          {
            id: 'later',
            label: words.tonight,
            style: 'secondary',
            kind: 'approve_later',
            at: later.toISOString(),
          } as const,
        ]
      : []),
    { id: 'decline', label: words.no, style: 'secondary', kind: 'decline' },
  ];
}

/**
 * The most questions read for the Inbox of each kind of chat. One per thread is kept before the cut and what still
 * counts comes first, so the cut only ever takes from what the person put off or what waited a week.
 */
const QUESTIONS_MAX = NEEDS_YOU_LIST_MAX;

/**
 * The assistant's questions in the viewer's chats they haven't answered yet, one per thread (Whombat inbox.md): in a
 * task chat a later message of theirs answers; in a threaded room (Chat, Feedback, a project chat) a later message of
 * theirs in that thread, and a thread the person settled holds none. A newer question in the same thread (or task
 * chat) takes the older one's place. Its title is the question itself (`questionTitle`), its quick replies answer it
 * from the row where it was asked, and Answer opens the thread. One left unanswered for a week waits in Later, where it
 * doesn't count, and after a month it leaves the Inbox.
 */
async function questionItems(
  ctx: SourceCtx,
  viewer: PrincipalRow,
  chats: ViewerChats,
  marks: Marks,
): Promise<Sourced[]> {
  const { agentId, name, rooms, projectChats } = chats;
  const ids = [...chats.ids, ...projectChats.keys()];
  if (!agentId || !ids.length) return [];
  const marked = markedIds(marks, 'question');
  const later = sql`r.conversation_id = ${messages.conversationId} and r.author_id = ${viewer.id}
    and r.ord > ${messages.ord} and r.deleted_at is null`;
  const weekAgo = new Date(ctx.now.getTime() - QUESTION_LATER_AFTER_MS).toISOString();
  const monthAgo = new Date(ctx.now.getTime() - QUESTION_LEAVES_AFTER_MS);
  // The newest unanswered question of each thread (`place`), picked in the database so a busy thread never hides
  // another; then what the person marked and what waited a week last.
  const questionsIn = (chatIds: string[], unanswered: SQL, place: SQL) => {
    const newest = ctx.db
      .selectDistinctOn([place], {
        id: messages.id,
        text: messages.text,
        suggestions: messages.suggestions,
        finance: messages.finance,
        createdAt: messages.createdAt,
        conversationId: messages.conversationId,
        threadRootId: messages.threadRootId,
        chatTitle: conversations.chatTitle,
      })
      .from(messages)
      .innerJoin(conversations, eq(conversations.id, messages.conversationId))
      .where(
        and(
          inArray(messages.conversationId, chatIds),
          eq(messages.authorId, agentId),
          eq(messages.asks, true),
          eq(messages.outsidersRun, false),
          isNull(messages.provenance),
          isNull(messages.deletedAt),
          gte(messages.createdAt, monthAgo),
          unanswered,
        ),
      )
      .orderBy(place, desc(messages.createdAt), desc(messages.ord))
      .as('q');
    return ctx.db
      .select()
      .from(newest)
      .orderBy(
        ...markedLast(sql`${newest.id}`, marked),
        sql`${newest.createdAt} <= ${weekAgo}::timestamptz`,
        desc(newest.createdAt),
      )
      .limit(QUESTIONS_MAX);
  };
  // Each kind of chat on its own, so each check uses an index: in a threaded room the thread's few replies by its root,
  // in a task chat only the task chats' messages, instead of every message of the room once per question.
  const threaded = ids.filter((id) => rooms.has(id) || projectChats.has(id));
  const others = ids.filter((id) => !rooms.has(id) && !projectChats.has(id));
  const [inThreads, inTasks] = await Promise.all([
    threaded.length
      ? questionsIn(
          threaded,
          sql`not exists (select 1 from messages r
            where r.thread_root_id = coalesce(${messages.threadRootId}, ${messages.id}) and ${later})
            and not exists (select 1 from messages t
            where t.id = coalesce(${messages.threadRootId}, ${messages.id}) and t.settled_at is not null)`,
          sql`coalesce(${messages.threadRootId}, ${messages.id})`,
        )
      : [],
    others.length
      ? questionsIn(
          others,
          sql`not exists (select 1 from messages r where ${later} and r.conversation_id in (${sql.join(
            others.map((id) => sql`${id}`),
            sql`, `,
          )}))`,
          sql`${messages.conversationId}`,
        )
      : [],
  ]);
  const locale = ctx.locale;
  const newest = [...inThreads, ...inTasks];
  return newest.map((r) => {
    // A question with what Finance gave back in view says only who asked, in Finance: its words and quick replies can
    // carry the owner's books, and the Inbox is read beyond their Chat (the desk, a lock screen).
    const title = r.finance
      ? tServer(locale, 'finance.answer.notice', { agent: assistantCalled(name, true, locale) })
      : (questionTitle(r.text, 200) ??
        tServer(locale, 'home.question.asked', { assistant: assistantCalled(name, true, locale) }));
    const room = rooms.get(r.conversationId);
    const projectId = projectChats.get(r.conversationId);
    const root = r.threadRootId ?? r.id;
    const answers = r.finance
      ? []
      : r.suggestions
          .map((a) => a.trim())
          .filter(Boolean)
          .slice(0, SUGGESTIONS_MAX);
    // In a threaded room the answer goes into the question's thread; a task chat has none of its own, so it goes into
    // the chat (into the question's thread only when it was asked in one).
    const threadAt = room ? chatThreadHref(room, root) : projectId && codeProjectHref(projectId, root);
    const where = threadAt ? { threadRootId: root } : r.threadRootId ? { threadRootId: r.threadRootId } : {};
    const inChat = projectId ? 'home.question.inProject' : 'home.question.inChat';
    // Unanswered for a week: still the person's to answer, but not what needs them now.
    const waited = ctx.now.getTime() - r.createdAt.getTime() >= QUESTION_LATER_AFTER_MS;
    return {
      conversationId: r.conversationId,
      rootId: root,
      item: {
        id: `question:${r.id}`,
        ref: { kind: 'question', id: r.id },
        kind: 'question',
        severity: 'info',
        title,
        body:
          room === 'feedback'
            ? tServer(locale, 'home.question.inFeedback')
            : r.chatTitle && !room && !r.finance
              ? clip(tServer(locale, inChat, { chat: r.chatTitle }), 600)
              : tServer(locale, 'home.question.inYourChat', {
                  assistant: assistantCalled(name, false, locale),
                }),
        at: r.createdAt.toISOString(),
        ...(answers.length ? { replies: { conversationId: r.conversationId, ...where, answers } } : {}),
        ...(waited ? { state: 'snoozed' as const } : {}),
        actions: [
          {
            id: 'answer',
            label: tServer(locale, 'home.action.answer'),
            // With its quick replies the row answers itself; Answer is the way to say something else.
            style: answers.length ? 'secondary' : 'primary',
            kind: 'open',
            // The thread it asks in (a project chat's in Projects); a task chat from before Chat opens as itself.
            href: threadAt || chatHref(r.conversationId),
          },
        ],
      } satisfies NeedsYouItem,
    };
  });
}

/**
 * The burrow's connections: the agent's and the AI gateways (fusebox-page.md FP-01), not those only automations use.
 */
async function visibleConnections(db: Db, viewer: PrincipalRow) {
  const rows = await db
    .select({
      id: catalogConnections.id,
      burrowId: catalogConnections.burrowId,
      catalogId: catalogConnections.catalogId,
      label: catalogConnections.label,
      baseUrl: catalogConnections.baseUrl,
      status: catalogConnections.status,
      glance: catalogConnections.glance,
      glanceAt: catalogConnections.glanceAt,
      fields: catalogConnections.fields,
      lastWorkedAt: catalogConnections.lastWorkedAt,
      checkedAt: catalogConnections.checkedAt,
      updatedAt: catalogConnections.updatedAt,
      logo: catalogConnections.logo,
    })
    .from(catalogConnections)
    .where(eq(catalogConnections.burrowId, viewer.burrowId));
  return rows.filter((r) => homeShowsConnection(r.catalogId));
}

/** Home shows a connection of this catalog id among its things (the desk's calm glance reads the same ones). */
export function homeShowsConnection(catalogId: string): boolean {
  const entry = catalogEntry(catalogId);
  // The Servers connection and devices are shown by their own parts (SH, SD); trackers only automations use.
  return !!entry && entry.transport !== 'builtin' && (isAgentConnection(entry) || isGatewayConnection(entry));
}

/**
 * Connections that need connecting again; not when the person ignored it, snoozed it or Whombat doesn't watch its sign-in
 * (quiet-notices.md QN-21, QN-22).
 */
async function connectionItems(reads: HomeReads, now: Date, locale?: string): Promise<NeedsYouItem[]> {
  const [all, book] = await Promise.all([reads.connections(), reads.quiet()]);
  const rows = all.filter(
    (r) =>
      r.status === 'needs_reauth' &&
      connectionVerdict(r, book.of(thingId('connection', r.id)), now)?.status !== 'ok',
  );
  if (!rows.length) return [];
  const assistant = assistantCalled(await reads.assistantName(), true, locale);
  return rows.map((r) => ({
    id: `connection:${r.id}`,
    ref: { kind: 'connection', id: r.id },
    kind: 'connection',
    severity: 'bad',
    // Only a person can sign in again (QN-01).
    nature: 'you',
    title: clip(tServer(locale, 'home.connection.signInTitle', { name: r.label }), 200),
    // A gateway carries turns with Whombat's own key; what stops is reading its limits (FP-01).
    body: isGatewayConnection(r.catalogId)
      ? tServer(locale, 'home.connection.gatewayUntil')
      : tServer(locale, 'home.connection.assistantUntil', { assistant }),
    at: (r.checkedAt ?? r.updatedAt).toISOString(),
    subject: { kind: 'connection', id: r.id, name: clip(r.label, 120) },
    line: signInLine(r.id),
    actions: [
      {
        id: 'reconnect',
        label: tServer(locale, 'home.action.signInAgain'),
        style: 'primary',
        kind: 'open',
        href: thingHref('connection', r.id),
      },
    ],
  }));
}

/**
 * A connection's sign-in as the line Settle and Bring it back name, so an app that drew it never settles another line
 * the connection has by then. Nothing to stop watching: it goes as `line`, never `watch`.
 */
function signInLine(connectionId: string): InboxLine {
  return { thing: thingId('connection', connectionId), check: 'conn.signin' };
}

/**
 * The line behind a connection's Needs you or Watch item, as `things.quiet` takes it: signed out is
 * `conn.signin`, 1Password's is its guard's question; otherwise the worst active line of its glance, or for an Undo (`undo`) the worst line someone quieted
 * that is still there (else the worst active one). Null when it has none (an older glance, or nothing). An app that
 * knows the item's line sends it instead (`InboxLine`), so this is only the guess for one that doesn't.
 */
export async function connectionNoticeRef(
  services: Services,
  viewer: PrincipalRow,
  connectionId: string,
  now: Date,
  how: 'ignore' | 'undo' = 'ignore',
): Promise<{ check: string; subject?: string } | null> {
  const [row] = await services.db
    .select()
    .from(catalogConnections)
    .where(eq(catalogConnections.id, connectionId));
  if (!row) return null;
  // On 1Password's connection the only card with this ref is the guard's question.
  if (row.catalogId === ONEPASSWORD_CATALOG_ID)
    return onePasswordRefLine(`${row.id}:removals`)?.notice ?? null;
  if (row.status === 'needs_reauth') return { check: 'conn.signin' };
  const book = await quietBook(services.db, [viewer.burrowId]);
  const v = connectionVerdict(row, book.of(thingId('connection', row.id)), now);
  const line = (how === 'undo' ? v?.quieted?.[0]?.line : undefined) ?? v?.worst;
  if (!line?.check) return null;
  return { check: line.check, ...(line.subject ? { subject: line.subject.id } : {}) };
}

/* Your things ----------------------------------------------------------------------------------- */

/** “08:12” in the burrow's zone. */
function localTime(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(at);
}

/**
 * A connection as a thing: the health poller's glance, or its state when there is none yet. `partOf`: the server a
 * Proxmox or Unraid connection is part of (connection-pages.md CP-10); the sidebar and Home's tiles leave it out.
 * `usedAt`: the last call that worked (home-redesign.md HR-45, CT-404), for “Connected · used today” when it has no
 * figures; absent before the first.
 */
export function connectionThing(
  row: Pick<
    typeof catalogConnections.$inferSelect,
    'id' | 'catalogId' | 'label' | 'status' | 'glance' | 'glanceAt' | 'fields' | 'lastWorkedAt' | 'logo'
  >,
  timeZone: string,
  partOf?: string | null,
  quiet: { of: ThingQuiet; now: Date } = { of: NO_QUIET, now: new Date() },
  locale?: string,
): ThingSummary {
  const glance = row.glance as ConnectionGlance | null;
  // The dot from the lines that aren't quiet (quiet-notices.md QN-14, QN-S07); the line on the card stays true.
  const v = connectionVerdict(row, quiet.of, quiet.now);
  const base = {
    id: thingId('connection', row.id),
    kind: 'connection' as const,
    ...(/^[a-z][a-z0-9_]{1,30}$/.test(row.catalogId) ? { catalogId: row.catalogId } : {}),
    name: clip(displayName(row), 120),
    icon: row.catalogId.slice(0, 40),
    ...(logoOf(row) ? { logo: logoOf(row) } : {}),
    href: thingHref('connection', row.id),
    ...(partOf ? { partOf } : {}),
    ...(row.lastWorkedAt ? { usedAt: row.lastWorkedAt.toISOString() } : {}),
  };
  // Kept quiet says so whatever else the thing shows, signing in again included.
  const window = activeWindow(quiet.of.windows, quiet.now);
  const quietUntil = window ? { quietUntil: window.endsAt.toISOString() } : {};
  if (row.status === 'needs_reauth') {
    const status = v?.status ?? 'bad';
    return withNotice(
      {
        ...base,
        status,
        line: tServer(locale, 'home.connection.signInLine'),
        ...(status !== 'ok' ? { reason: tServer(locale, 'home.connection.signInLine') } : {}),
        facts: [],
        ...quietUntil,
      },
      v?.notice,
      v?.asking,
    );
  }
  if (glance) {
    // Down because of something else: grey, its line saying why, no reason of its own; quiet
    // with a server kept quiet keeps its dot and line.
    const cause =
      v?.held?.kind === 'cause' && v.held.cause
        ? thingCause(v.held.cause, causeHref(v.held.cause.causeThing))
        : null;
    const down = cause && cause.kind !== 'quiet' ? cause : null;
    const status = down ? 'unknown' : (v?.status ?? glance.status);
    const reason = v ? v.reason : glance.reason;
    return withNotice(
      {
        ...base,
        status,
        // Why it isn't fine (sidebar.md SB-03), for the sidebar's dot.
        ...(status !== 'ok' && !down && reason ? { reason: clip(reason, 160) } : {}),
        ...(down
          ? { line: clip(down.words, 160) }
          : glance.line
            ? { line: clip(glance.line, 160) }
            : row.glanceAt
              ? {
                  line: tServer(locale, 'home.connection.lastChecked', {
                    time: localTime(row.glanceAt, timeZone),
                  }),
                }
              : {}),
        facts: glance.facts.slice(0, 8),
        ...(cause ? { causedBy: cause } : {}),
        ...quietUntil,
      },
      v?.notice,
      v?.asking,
    );
  }
  return {
    ...base,
    status: 'unknown',
    line: tServer(locale, 'home.connection.notChecked'),
    facts: [],
    ...quietUntil,
  };
}

const KIND_ORDER = { server: 0, connection: 1, device: 2 } as const;

function sortThings(things: ThingSummary[]): ThingSummary[] {
  return things.sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || a.name.localeCompare(b.name));
}

/* Working on, Automations today ----------------------------------------------------------------- */

interface WorkingOn {
  task: WorkingTask | null;
  count: number;
  /** The newest unfinished plan's chat and when it last changed (a chat's `working`, HR-40). */
  planChat: { conversationId: string; at: Date } | null;
  /** Each chat's newest unfinished plan, for its row's progress and step. */
  progress: Map<string, PlanProgress>;
}

/** The assistant's newest plan in the viewer's chats that still has steps to do, as steps with a progress bar. */
async function workingOn(db: Db, chats: ViewerChats): Promise<WorkingOn> {
  const none: WorkingOn = { task: null, count: 0, planChat: null, progress: new Map() };
  if (!chats.ids.length) return none;
  const rows = await db
    .select()
    .from(plans)
    .where(inArray(plans.conversationId, chats.ids))
    .orderBy(desc(plans.updatedAt))
    .limit(20);
  const candidates = rows.filter((p) => planIsOpen(p.steps));
  // A project's plan counts as working on Home only while the project is running and projects are switched on.
  const hidden = await hiddenProjectPlanIds(
    db,
    candidates.map((p) => p.id),
  );
  const open = candidates.filter((p) => !hidden.has(p.id));
  const plan = open[0];
  if (!plan) return none;
  const progress = new Map<string, PlanProgress>();
  for (const p of open)
    if (!progress.has(p.conversationId)) progress.set(p.conversationId, planProgress(p.steps));
  const steps = workingStepsOf(plan.steps);
  return {
    count: open.length,
    planChat: { conversationId: plan.conversationId, at: plan.updatedAt },
    progress,
    task: {
      conversationId: plan.conversationId,
      title: clip(plan.title, 160),
      startedAt: (plan.createdAt ?? plan.updatedAt).toISOString(),
      progress: { done: steps.filter((s) => s.state === 'done').length, total: steps.length },
      steps,
    },
  };
}

/**
 * The viewer's chats a turn of their assistant is claimed or running in (its status `working`, agent-status.md AS-03),
 * with when the newest started. One indexed read of the assistant's live turns (`dispatches_agent_idx`).
 */
async function chatTurns(db: Db, chats: ViewerChats): Promise<Map<string, Date>> {
  const turns = new Map<string, Date>();
  if (!chats.agentId || !chats.ids.length) return turns;
  const rows = await db
    .select({
      conversationId: dispatches.conversationId,
      claimedAt: dispatches.claimedAt,
      createdAt: dispatches.createdAt,
    })
    .from(dispatches)
    .where(
      and(
        eq(dispatches.agentId, chats.agentId),
        inArray(dispatches.state, ['claimed', 'running']),
        // A Looks ahead check is quiet: no chat shows as being worked on for it (looks-ahead.md).
        notInArray(dispatches.trigger, [...QUIET_TRIGGERS]),
      ),
    )
    .limit(50);
  const mine = new Set(chats.ids);
  for (const r of rows) {
    if (!mine.has(r.conversationId)) continue;
    const at = r.claimedAt ?? r.createdAt;
    const seen = turns.get(r.conversationId);
    if (!seen || seen.getTime() < at.getTime()) turns.set(r.conversationId, at);
  }
  return turns;
}

/**
 * The viewer's automations today: those they made, and those whose runs post where they are; the newest run of each
 * today (ran or failed), and the ones still to run today (`scheduled`).
 */
async function automationsToday(db: Db, viewer: PrincipalRow, burrow: BurrowRow, now: Date) {
  const since = startOfLocalDay(now, burrow.timeZone);
  const until = new Date(since.getTime() + 36 * 3600_000);
  const tomorrow = startOfLocalDay(until, burrow.timeZone);
  const mine = await db
    .select({
      id: automations.id,
      name: automations.name,
      nextFireAt: automations.nextFireAt,
      status: automations.status,
    })
    .from(automations)
    .where(
      and(
        eq(automations.burrowId, burrow.id),
        isNull(automations.deletedAt),
        // Theirs, or one that ran lately: its rooms are all the person's.
        or(
          eq(automations.createdById, viewer.id),
          sql`exists (select 1 from ${automationRuns} r
                where r.automation_id = ${automations.id}
                  and r.created_at >= ${since.toISOString()}::timestamptz)`,
        ),
      ),
    );
  if (!mine.length) return [];
  const runs = await db
    .select({
      automationId: automationRuns.automationId,
      status: automationRuns.status,
      at: automationRuns.createdAt,
      finishedAt: automationRuns.finishedAt,
    })
    .from(automationRuns)
    .where(
      and(
        inArray(
          automationRuns.automationId,
          mine.map((a) => a.id),
        ),
        gte(automationRuns.createdAt, since),
        eq(automationRuns.test, false),
      ),
    )
    .orderBy(desc(automationRuns.createdAt));
  const out: AutomationToday[] = [];
  for (const a of mine) {
    const last = runs.find((r) => r.automationId === a.id);
    if (last && ['succeeded', 'failed', 'cancelled'].includes(last.status))
      out.push({
        id: a.id,
        name: clip(a.name, 80),
        state: last.status === 'succeeded' ? 'ran' : 'failed',
        at: (last.finishedAt ?? last.at).toISOString(),
      });
    else if (
      a.status === 'published' &&
      a.nextFireAt &&
      a.nextFireAt.getTime() > now.getTime() &&
      a.nextFireAt.getTime() < tomorrow.getTime()
    )
      out.push({ id: a.id, name: clip(a.name, 80), state: 'scheduled', at: a.nextFireAt.toISOString() });
  }
  return out.sort((x, y) => x.at.localeCompare(y.at)).slice(0, 50);
}

/* Snoozes --------------------------------------------------------------------------------------- */

/** A person's own mark on an item: snoozed until a time, acknowledged for a week, or ignored for good (no end). */
type Mark = { state: 'snoozed' | 'acknowledged' | 'ignored'; until: Date | null };
/** The person's marks in force, by ref (`kind:id`). */
type Marks = ReadonlyMap<string, Mark>;

/** The ids of one kind of ref the person marked. */
function markedIds(marks: Marks, kind: string): string[] {
  const prefix = `${kind}:`;
  return [...marks.keys()].flatMap((key) => (key.startsWith(prefix) ? [key.slice(prefix.length)] : []));
}

/**
 * An order that puts what the person marked last, so a read's cut only ever takes from what they put off or settled:
 * what still counts is read first.
 */
function markedLast(ref: SQL, marked: readonly string[]): SQL[] {
  if (!marked.length) return [];
  return [
    sql`(${ref} in (${sql.join(
      marked.map((id) => sql`${id}`),
      sql`, `,
    )}))`,
  ];
}

async function marksOf(db: Db, viewer: PrincipalRow, now: Date): Promise<Map<string, Mark>> {
  const rows = await db
    .select()
    .from(needsYouSnoozes)
    .where(
      and(
        eq(needsYouSnoozes.personId, viewer.id),
        or(isNull(needsYouSnoozes.until), gt(needsYouSnoozes.until, now)),
      ),
    );
  return new Map(rows.map((r) => [`${r.refKind}:${r.refId}`, { state: r.state, until: r.until }]));
}

const refKey = (ref: HomeRef) => `${ref.kind}:${ref.id}`;

/* The overview ---------------------------------------------------------------------------------- */

export interface HomeViewer {
  burrow: BurrowRow;
  principal: PrincipalRow;
}

/**
 * The reads one Home read shares among its sections and the registry's sources (an overview, a desk glance): each made
 * at most once and dropped with the read, so the next read never sees an old answer. A standalone section starts its own
 * and reads only what it needs. `known.agent`: the burrow's agent, when the caller has its row already (the desk's place).
 */
export function homeReads(
  services: Services,
  viewer: HomeViewer,
  now: Date,
  known: { agent?: PrincipalRow } = {},
) {
  const db = services.db;
  const person = viewer.principal;
  let connections: ReturnType<typeof visibleConnections> | undefined;
  let marks: ReturnType<typeof marksOf> | undefined;
  let agent: Promise<PrincipalRow | undefined> | undefined;
  let quiet: Promise<QuietBook> | undefined;
  let chats: Promise<ViewerChats> | undefined;
  let research: Promise<Map<string, LookResearch>> | undefined;
  let locale: Promise<string> | undefined;
  const agentRow = () =>
    (agent ??= known.agent ? Promise.resolve(known.agent) : loadAgentRow(db, person.burrowId));
  const quietRows = () => (quiet ??= quietBook(db, [person.burrowId]));
  const markRows = () => (marks ??= marksOf(db, person, now));
  const shared = sourceReads(person, quietRows, markRows);
  const ctx: SourceCtx = {
    db,
    burrowId: viewer.burrow.id,
    personId: person.id,
    now,
    services,
    reads: shared,
  };
  return {
    /** What the registry's sources read with, sharing these reads. */
    ctx,
    /** The reads a part outside Home shares (the desk's fleet). */
    shared,
    connections: () => (connections ??= visibleConnections(db, person)),
    marks: markRows,
    /** The burrow's one agent (one-agent.md OA-01): its chats with the viewer and the name Whombat's words use. */
    agent: agentRow,
    assistantName: () => agentRow().then((row) => row?.name ?? null),
    /** What is quiet for the burrow's things (QN-14). */
    quiet: quietRows,
    /** The viewer's chats with the agent, for Needs you, Working on and Chats. */
    chats: () => (chats ??= viewerChats(db, person, true, agentRow())),
    /** The locale this read renders in: the burrow's (one person per box). */
    locale: () => (locale ??= burrowLocale(services)),
    /** What the assistant found out about each look; none when it can't be read. */
    research: () =>
      (research ??= liveResearches(db, viewer.burrow.id).catch(() => new Map<string, LookResearch>())),
  };
}

export type HomeReads = ReturnType<typeof homeReads>;

/**
 * Every Needs you item of the viewer, snoozed ones left out, worst first then newest; the ones they snoozed or ignored,
 * marked so, with what a source or a question's age already put in Later or Settled (for the list's foot); the chats with
 * the assistant those items wait in, with the newest item's time (a chat's `waiting`); and the sources that
 * couldn't be read. Nothing is cut here: the list caps what it shows once it is grouped.
 */
async function needsYouOf(
  services: Services,
  viewer: HomeViewer,
  now: Date,
  reads: HomeReads,
): Promise<{
  items: NeedsYouItem[];
  quiet: NeedsYouItem[];
  waiting: Map<string, Date>;
  research: Map<string, LookResearch>;
  failures: SourceFailure[];
}> {
  const locale = await reads.locale();
  const ctx = { ...reads.ctx, locale };
  const chats = reads.chats();
  const marking = reads.marks();
  const [approvals, asked, features, reconnect, others, marks, mine, name] = await Promise.all([
    marking.then((m) => approvalItems(ctx, viewer.principal, viewer.burrow, m)),
    Promise.all([chats, marking]).then(([c, m]) => questionItems(ctx, viewer.principal, c, m)),
    // Tracker feature requests waiting for the person's answer (report-trackers.md TA-44).
    featureRequestItems(services.db, viewer.burrow.id),
    connectionItems(reads, now, locale),
    collectNeedsYou(ctx),
    marking,
    chats,
    reads.assistantName(),
  ]);
  const questions = [...asked, ...features];
  const chatIds = new Set(mine.ids);
  const waiting = new Map<string, Date>();
  for (const { item, conversationId } of [...approvals, ...questions]) {
    // A question a week old is in Later already: its chat waits no more, as Chat's Waiting and the status say.
    if (!conversationId || !chatIds.has(conversationId) || marks.has(refKey(item.ref)) || quietAlready(item))
      continue;
    const at = new Date(item.at);
    const seen = waiting.get(conversationId);
    if (!seen || seen.getTime() < at.getTime()) waiting.set(conversationId, at);
  }
  const research = await reads.research();
  const ask = askWord(name, locale);
  const all = [
    ...approvals.map((a) => a.item),
    ...questions.map((q) => q.item),
    ...reconnect,
    ...others.items,
  ]
    .map((i) => homeWords(withAskWord(i, ask), locale))
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.at.localeCompare(a.at));
  const items = all
    .filter((i) => !marks.has(refKey(i.ref)) && !quietAlready(i))
    .map((i) => withResearch(i, research))
    .map((i) => ({ ...i, group: needsYouGroupOf(i) }));
  const quiet = all.flatMap((i): NeedsYouItem[] => {
    const mark = marks.get(refKey(i.ref));
    if (!mark) return quietAlready(i) ? [i] : [];
    return [
      mark.state === 'snoozed'
        ? { ...i, state: 'snoozed', ...(mark.until ? { snoozedUntil: mark.until.toISOString() } : {}) }
        : { ...i, state: 'acknowledged' },
    ];
  });
  return { items, quiet, waiting, research, failures: others.failures };
}

/** What the Inbox lists: everything but the assistant's questions in chats, which wait in their thread. */
const inInbox = (item: NeedsYouItem) => item.ref.kind !== 'question';

/** An item its source already put in Later or Settled: a question waiting a week, a line settled for everyone. */
const quietAlready = (item: NeedsYouItem) => item.state === 'snoozed' || item.state === 'acknowledged';

/** *Ask {assistant}* (needs-you-list.md NYL-07): the word the apps and an older app's *Look into it* button say. */
function askWord(name: string | null, locale?: string): string {
  return tServer(locale, 'home.action.ask', { assistant: assistantCalled(name, false, locale) }).slice(0, 60);
}

/** The limits of Home's own shapes, so a Dutch title or body may be longer than its English. */
const HOME_LIMITS = {
  title: 200,
  body: 600,
  label: 60,
  line: 160,
  reason: 160,
  note: 80,
  text: 500,
} as const;

/**
 * An item or thing in the reader's language: what a source wrote in English (a connection's stored glance line, a
 * server's or device's words) through the phrasebook; ids, links and refs stay as they are.
 */
export function homeWords<T>(value: T, locale: string | undefined): T {
  return localizeTree(value, locale, { max: HOME_LIMITS });
}

/** An item's *Look into it* says *Ask {assistant}*: it asks in the thing's own thread now. */
function withAskWord(item: NeedsYouItem, ask: string): NeedsYouItem {
  if (!item.actions.some((a) => a.kind === 'investigate')) return item;
  return { ...item, actions: item.actions.map((a) => (a.kind === 'investigate' ? { ...a, label: ask } : a)) };
}

/**
 * Every Needs you item of the viewer, snoozed ones left out, worst first then newest. `reads`: the ones the caller's
 * whole read shares (the desk's glance), else its own.
 */
export async function needsYou(
  services: Services,
  viewer: HomeViewer,
  now = services.clock(),
  reads = homeReads(services, viewer, now),
) {
  return (await needsYouOf(services, viewer, now, reads)).items;
}

/** A Needs you item with the chat and thread it waits in. */
export interface PlacedNeedsYou {
  item: NeedsYouItem;
  conversationId: string;
  /** The thread of that chat (its root message); null: none known. */
  rootId: string | null;
}

/**
 * The viewer's approvals and the assistant's questions, as Inbox shows them (snoozed and put-off ones left out), each
 * with the chat and thread it waits in, worst first then newest: the Projects place counts and lists the ones of each
 * code project's work and chat. Only these two sources are read: nothing else waits in a chat.
 */
export async function placedNeedsYou(
  services: Services,
  viewer: HomeViewer,
  now = services.clock(),
): Promise<PlacedNeedsYou[]> {
  const reads = homeReads(services, viewer, now);
  const locale = await reads.locale();
  const ctx = { ...reads.ctx, locale };
  const [marks, chats, name] = await Promise.all([reads.marks(), reads.chats(), reads.assistantName()]);
  const [approvals, asked] = await Promise.all([
    approvalItems(ctx, viewer.principal, viewer.burrow, marks),
    questionItems(ctx, viewer.principal, chats, marks),
  ]);
  const ask = askWord(name, locale);
  return [...approvals, ...asked]
    .flatMap(({ item, conversationId, rootId }) => {
      if (!conversationId || marks.has(refKey(item.ref)) || quietAlready(item)) return [];
      const shown = homeWords(withAskWord(item, ask), locale);
      return [{ item: { ...shown, group: needsYouGroupOf(shown) }, conversationId, rootId }];
    })
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.item.severity] - SEVERITY_ORDER[b.item.severity] ||
        b.item.at.localeCompare(a.item.at),
    );
}

/**
 * What the viewer's assistant works on for them (Working on, mock 1): its newest open plan in their chats, or null. The
 * desk screen's glance reads it (docs/decisions/desk-display-server.md DK-S08), sharing its reads.
 */
export async function workingTask(
  services: Services,
  viewer: HomeViewer,
  reads = homeReads(services, viewer, services.clock()),
): Promise<WorkingTask | null> {
  return (await workingOn(services.db, await reads.chats())).task;
}

/** The viewer's things: connections here, servers and devices from the registry. `reads` as for `needsYou`. */
export async function things(
  services: Services,
  viewer: HomeViewer,
  now = services.clock(),
  reads = homeReads(services, viewer, now),
) {
  return thingsOf(services, viewer, now, reads);
}

async function thingsOf(services: Services, viewer: HomeViewer, now: Date, reads: HomeReads) {
  const locale = await reads.locale();
  const [connections, book, others] = await Promise.all([
    reads.connections(),
    reads.quiet(),
    collectThings({ ...reads.ctx, locale }),
  ]);
  const [partOf, mail, github, feedback] = await Promise.all([
    partOfMap(services, viewer.burrow.id, connections).catch(() => new Map<string, string>()),
    mailThings(services, services.db, viewer.principal, { book, now }),
    githubThing(services, viewer.burrow.id).catch(() => null),
    feedbackThing(services, { burrowId: viewer.burrow.id, principal: viewer.principal }).catch(() => null),
  ]);
  // The accounts (mail, GitHub, Website feedback) say they are kept quiet as any connection does.
  const kept = (thing: ThingSummary): ThingSummary => {
    const window = activeWindow(book.of(thing.id).windows, now);
    return window ? { ...thing, quietUntil: window.endsAt.toISOString() } : thing;
  };
  const list = sortThings([
    ...connections.map((r) =>
      connectionThing(
        r,
        viewer.burrow.timeZone,
        partOf.get(r.id),
        {
          of: book.of(thingId('connection', r.id)),
          now,
        },
        locale,
      ),
    ),
    ...mail.map(kept),
    ...(github ? [kept(github)] : []),
    ...(feedback ? [kept(feedback)] : []),
    ...others.items,
  ]).slice(0, 200);
  const said = homeWords(list, locale);
  // The lines behind each thing's dot are kept beside the summary itself; the said copy keeps them too.
  said.forEach((thing, i) => {
    const before = list[i];
    if (before && before !== thing) carryNotice(before, thing);
  });
  return said;
}

/**
 * What needs attention but isn't a decision (`watch.list`, which an older app still reads). `open`: without snoozed and
 * acknowledged items. Heads-ups never: only the Needs you list shows them.
 */
export async function watchList(
  services: Services,
  viewer: HomeViewer,
  options: { state?: 'open' | 'all' } = {},
  now = services.clock(),
): Promise<WatchItem[]> {
  const { items } = await watchListOf(services, viewer, options, now, homeReads(services, viewer, now));
  return items.filter((i) => i.nature !== 'fyi').slice(0, WATCH_LIST_MAX);
}

/** The most items `watch.list` sends an older app; the Inbox groups all of them first and cuts its own list. */
const WATCH_LIST_MAX = 200;

/**
 * The automations whose latest run that ended (not a test, not cancelled or skipped) failed: one per automation, for as
 * long as that stays so, whenever it was. A run that passes since, and a paused or deleted automation, take it away.
 * Those the person settled or put off come last, so the cut never takes one that counts.
 */
async function failingAutomations(db: Db, burrowId: string, marked: readonly string[]) {
  const rows = await db.execute<{
    automation_id: string;
    name: string;
    run_id: string;
    error: string | null;
    finished_at: string | Date | null;
    created_at: string | Date;
  }>(sql`
    select a.id as automation_id, a.name, r.id as run_id, r.error, r.finished_at, r.created_at
      from ${automations} a
      join lateral (
        select r.id, r.status, r.error, r.finished_at, r.created_at
          from ${automationRuns} r
         where r.automation_id = a.id and r.test = false and r.status in ('succeeded', 'failed')
         order by r.created_at desc
         limit 1
      ) r on true
     where a.burrow_id = ${burrowId} and a.deleted_at is null and a.status = 'published' and r.status = 'failed'
     order by ${sql.join([...markedLast(sql`a.id || ':' || r.id`, marked), sql`r.created_at desc`], sql`, `)}
     limit ${NEEDS_YOU_LIST_MAX}`);
  return rows.map((r) => ({
    automationId: r.automation_id,
    name: r.name,
    runId: r.run_id,
    error: r.error,
    at: new Date(r.finished_at ?? r.created_at),
  }));
}

/** Watch's items, heads-ups among them (`nature: fyi`), and the sources that couldn't be read. */
async function watchListOf(
  services: Services,
  viewer: HomeViewer,
  options: { state?: 'open' | 'all' },
  now: Date,
  reads: HomeReads,
): Promise<{ items: WatchItem[]; failures: SourceFailure[] }> {
  const locale = await reads.locale();
  const marking = reads.marks();
  const [connections, failedRuns, others, marks, assistantName, book] = await Promise.all([
    reads.connections(),
    marking.then((m) => failingAutomations(services.db, viewer.burrow.id, markedIds(m, 'automation_run'))),
    collectWatch({ ...reads.ctx, locale }),
    marking,
    reads.assistantName(),
    reads.quiet(),
  ]);
  const items: WatchItem[] = [];
  // A line someone settled or put off, while it is still there: under Settled (or Later) with its Undo, one row each,
  // whatever else its connection shows. Its state is that line's own, never a person's mark on the connection.
  const settled: WatchItem[] = [];
  for (const r of connections) {
    const glance = r.glance as ConnectionGlance | null;
    // What is ignored, snoozed or not watched stays out of the active item.
    const v = connectionVerdict(r, book.of(thingId('connection', r.id)), now);
    for (const q of v?.quieted ?? []) settled.push(settledConnectionItem(r, q, assistantName, locale));
    const status = v?.status ?? (r.status === 'needs_reauth' ? 'bad' : glance?.status);
    // A watched problem at warn (a part of it down, “Fitness is offline”) needs the person as it does on the desk
    // screen; a connection's heads-ups stay on its page.
    const warn = status === 'warn' && !!v?.worst && v.worst.nature !== 'fyi';
    if (status !== 'bad' && status !== 'offline' && !warn) continue;
    const gateway = isGatewayConnection(r.catalogId);
    const reason = v ? v.reason : glance?.reason;
    // A line of its own says why (“Claude used up until Thu 09:00”, fusebox-page.md FP-05; “Internet down”): a check
    // that got no answer says it isn't answering.
    const said =
      r.status !== 'needs_reauth' &&
      (status === 'bad' || warn) &&
      (v ? v.worst?.check !== 'conn.answers' : gateway)
        ? (reason ?? v?.worst?.title)
        : undefined;
    items.push({
      id: `connection:${r.id}`,
      ref: { kind: 'connection', id: r.id },
      source: 'connection',
      severity: warn ? 'warn' : 'bad',
      nature: v?.worst?.nature === 'you' || (!v && r.status === 'needs_reauth') ? 'you' : 'problem',
      title: clip(
        r.status === 'needs_reauth'
          ? tServer(locale, 'home.connection.signInTitle', { name: r.label })
          : said
            ? tServer(locale, 'home.connection.said', { name: r.label, said })
            : tServer(locale, 'home.connection.notAnswering', { name: r.label }),
        200,
      ),
      body: clip(
        r.status === 'needs_reauth'
          ? gateway
            ? tServer(locale, 'home.connection.gatewayUntil')
            : tServer(locale, 'home.connection.assistantUntil', {
                assistant: assistantCalled(assistantName, true, locale),
              })
          : said
            ? gateway
              ? tServer(locale, 'home.connection.pageSaysLeft')
              : tServer(locale, 'home.connection.pageSaysMore')
            : (glance?.line ?? tServer(locale, 'home.connection.noAnswer')),
        600,
      ),
      at: (r.glanceAt ?? r.checkedAt ?? r.updatedAt).toISOString(),
      state: 'open',
      href: thingHref('connection', r.id),
      // Stop watching this (on-purpose.md), and the exact line Settle quiets: the line behind it, as `things.setWatch`
      // and `things.quiet` take it; signing in again is no line to stop watching, only one to settle.
      ...(r.status === 'needs_reauth'
        ? { line: signInLine(r.id) }
        : v?.worst?.check
          ? { watch: lineWatch(r.id, v.worst) }
          : {}),
    });
  }
  for (const run of failedRuns)
    items.push({
      id: `automation_run:${run.runId}`,
      // The automation and its failing run: Settle lasts until it fails again, and a run that passes takes it away.
      ref: { kind: 'automation_run', id: `${run.automationId}:${run.runId}` },
      source: 'automation',
      severity: 'warn',
      nature: 'problem',
      title: clip(tServer(locale, 'home.run.didntFinish', { name: run.name }), 200),
      body: clip(run.error ? (run.error.split('\n')[0] ?? '') : tServer(locale, 'home.run.stopped'), 600),
      at: run.at.toISOString(),
      state: 'open',
      href: `/automations/${run.automationId}`,
    });
  items.push(...others.items);
  const marked = items.map((i): WatchItem => {
    const mark = marks.get(refKey(i.ref));
    if (!mark) return i;
    // Ignored in Needs you: seen, for Watch.
    return mark.state === 'acknowledged' || mark.state === 'ignored'
      ? { ...i, state: 'acknowledged' }
      : { ...i, state: 'snoozed', ...(mark.until ? { snoozedUntil: mark.until.toISOString() } : {}) };
  });
  // Uncut: the Inbox groups every item before it cuts its list; `watch.list` cuts its own.
  const listed = homeWords([...marked, ...settled], locale)
    .filter((i) => options.state === 'all' || i.state === 'open')
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.at.localeCompare(a.at));
  return { items: listed, failures: others.failures };
}

/** A connection's line as *Stop watching this* and Settle address it (`NeedsYouWatch`). */
function lineWatch(connectionId: string, line: GlanceLine): NonNullable<WatchItem['watch']> {
  return {
    thing: thingId('connection', connectionId),
    check: line.check ?? '',
    ...(line.subject ? { subject: line.subject } : {}),
    name: (line.subject?.name ?? `“${line.title}”`).slice(0, 220),
  };
}

/**
 * A line of a connection someone settled (or put off), while it is still there: its own Settled (or Later) row, named
 * by its check and item, with the line its Bring it back takes back. Signed out keeps its own words.
 */
function settledConnectionItem(
  r: Pick<
    typeof catalogConnections.$inferSelect,
    'id' | 'label' | 'catalogId' | 'glanceAt' | 'checkedAt' | 'updatedAt'
  >,
  settled: QuietedLine,
  assistantName: string | null,
  locale?: string,
): WatchItem {
  const { line } = settled;
  const signin = line.check === 'conn.signin';
  const key = [line.check ?? '', line.subject?.id].filter(Boolean).join(':');
  return {
    id: clip(`connection:${r.id}:${key}`, 200),
    ref: { kind: 'connection', id: r.id },
    source: 'connection',
    severity: line.tone === 'bad' ? 'bad' : 'warn',
    nature: line.nature === 'you' || signin ? 'you' : 'problem',
    title: clip(
      signin
        ? tServer(locale, 'home.connection.signInTitle', { name: r.label })
        : tServer(locale, 'home.connection.said', { name: r.label, said: line.title }),
      200,
    ),
    body: signin
      ? isGatewayConnection(r.catalogId)
        ? tServer(locale, 'home.connection.gatewayUntil')
        : tServer(locale, 'home.connection.assistantUntil', {
            assistant: assistantCalled(assistantName, true, locale),
          })
      : tServer(locale, 'home.connection.pageSaysMore'),
    at: (r.glanceAt ?? r.checkedAt ?? r.updatedAt).toISOString(),
    ...(settled.state === 'snoozed' && settled.until
      ? { state: 'snoozed' as const, snoozedUntil: settled.until.toISOString() }
      : { state: 'acknowledged' as const }),
    href: thingHref('connection', r.id),
    // Signing in again is no line to stop watching; Bring it back still names it.
    ...(signin ? { line: signInLine(r.id) } : line.check ? { watch: lineWatch(r.id, line) } : {}),
  };
}

/** `home.overview`: every section of Home for the viewer. */
export async function homeOverview(
  services: Services,
  viewer: HomeViewer,
  options?: { protocolMinor?: number },
): Promise<HomeOverview & { chats: HomeChat[] }> {
  const now = services.clock();
  const minor = options?.protocolMinor;
  // Modern apps (>= 88) read widgets on Thing pages via `widgets.list`, never `home.overview.widgets`.
  const skipWidgets = minor !== undefined && minor >= UNIFIED_APP_MINOR;
  // Updated apps (>= 103) read `needsYouList` directly and never render legacy `automationsToday`/`doneRecently`.
  const lean = minor !== undefined && minor >= WIRE_EFFICIENCY_MINOR;
  // Every section's common reads once (the chats with the agent for Needs you, Working on and Chats among them).
  const reads = homeReads(services, viewer, now);
  const chats = reads.chats();
  const [needs, mine, working, turns, thingList, today, widgetList, done, watchAll, finished] =
    await Promise.all([
      needsYouOf(services, viewer, now, reads),
      chats,
      chats.then((c) => workingOn(services.db, c)),
      chats.then((c) => chatTurns(services.db, c)),
      thingsOf(services, viewer, now, reads),
      lean ? Promise.resolve([]) : automationsToday(services.db, viewer.principal, viewer.burrow, now),
      skipWidgets
        ? Promise.resolve([])
        : listWidgets(services.db, viewer.principal, now, undefined, { maxPoints: 96 }),
      lean ? Promise.resolve([]) : doneRecently(services.db, viewer.principal, now, DONE_RECENTLY_MAX),
      watchListOf(services, viewer, { state: 'all' }, now, reads),
      doneToday(services.db, viewer.principal, now, viewer.burrow.timeZone),
    ]);
  // An older app's Watch badge: the open items that aren't heads-ups, worst first.
  const watch = watchAll.items.filter((i) => i.state === 'open' && i.nature !== 'fyi');
  // The assistant's questions wait in their own thread, as a card above its reply box; the Inbox doesn't list them.
  // They still make their chat wait for the person, and the desk still asks them.
  const open = needs.items.filter(inInbox);
  const all = needsYouListAll({
    open,
    quiet: needs.quiet.filter(inInbox),
    watch: watchAll.items,
    names: thingNames(thingList),
    research: needs.research,
  });
  // The parts of the Inbox that didn't answer, each once by name: what the person sees may be missing something.
  const unchecked = [...new Set([...needs.failures, ...watchAll.failures].map((f) => f.source))]
    .filter((name) => /^[a-z][a-z0-9-]{0,39}$/.test(name))
    .slice(0, 40);
  return {
    summary: {
      // The one count every place shows: what the list's first group holds, all of it, also what the list has no
      // room for.
      needsYou: needsYouCount(all),
      working: working.count,
      // Watch is sorted worst first: its first item's severity colours an older app's badge.
      problems: watch.length,
      ...(watch[0] ? { worst: watch[0].severity } : {}),
    },
    // Legacy apps (< 103) read `needsYou`; updated apps read `needsYouList` directly without duplicate payload bytes.
    needsYou: lean ? [] : open.filter((i) => NEEDS_YOU_FIRST_KINDS.includes(i.kind)).slice(0, 50),
    needsYouList: all.slice(0, NEEDS_YOU_LIST_MAX),
    ...(unchecked.length ? { needsYouUnchecked: unchecked } : {}),
    chats: homeChats(mine.lines, {
      turns,
      planChat: working.planChat,
      progress: working.progress,
      waiting: needs.waiting,
    }),
    things: thingList,
    automationsToday: today,
    widgets: widgetList.slice(0, 24),
    doneRecently: done,
    doneToday: finished,
    arranged: arrangedOf(viewer.burrow),
    generatedAt: now.toISOString(),
  };
}

/** `home.shell`: lightweight counts and thing status dots for chrome badges and sidebars. */
export async function homeShell(services: Services, viewer: HomeViewer): Promise<HomeShell> {
  const now = services.clock();
  const reads = homeReads(services, viewer, now);
  const chats = reads.chats();
  const [needs, working, thingList, watchAll] = await Promise.all([
    needsYouOf(services, viewer, now, reads),
    chats.then((c) => workingOn(services.db, c)),
    thingsOf(services, viewer, now, reads),
    watchListOf(services, viewer, { state: 'all' }, now, reads),
  ]);
  const watch = watchAll.items.filter((i) => i.state === 'open' && i.nature !== 'fyi');
  const open = needs.items.filter(inInbox);
  const all = needsYouListAll({
    open,
    quiet: needs.quiet.filter(inInbox),
    watch: watchAll.items,
    names: thingNames(thingList),
    research: needs.research,
  });
  return {
    summary: {
      needsYou: needsYouCount(all),
      working: working.count,
      problems: watch.length,
      ...(watch[0] ? { worst: watch[0].severity } : {}),
    },
    things: thingList.map((t) => ({
      id: t.id,
      kind: t.kind,
      ...(t.catalogId ? { catalogId: t.catalogId } : {}),
      name: t.name,
      icon: t.icon,
      ...(t.logo ? { logo: t.logo } : {}),
      status: t.status,
      ...(t.reason ? { reason: t.reason } : {}),
      href: t.href,
      ...(t.partOf ? { partOf: t.partOf } : {}),
      ...(t.quietUntil ? { quietUntil: t.quietUntil } : {}),
    })),
    generatedAt: now.toISOString(),
  };
}
