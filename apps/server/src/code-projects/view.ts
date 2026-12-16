/**
 * The Projects place's two views (docs/decisions/projects-place.md): All projects (`codeProjects.list`) and one code
 * project's page (`codeProjects.get`). Each reads T3 Code's thread lists with a status filter, a page of twenty at a
 * time, and a thread's own page only when its list says it moved; never the desk's long list. All projects reads only
 * what Whombat keeps (its pull requests, its records); one project's page may ask GitHub for the pull request of a
 * thread's branch, kept a few minutes. Every line is written from the data, in the person's language.
 */
import {
  type CodeChatWork,
  type CodeProjectAsk,
  type CodeProjectDone,
  type CodeProjectRef,
  type CodeProjectResponse,
  type CodeProjectSummary,
  type CodeProjectsResponse,
  type CodeProjectWork,
  type CodeSettled,
  type CodeT3State,
  type CodeThreadCard,
  type CodeTileCount,
  type DayWindow,
  dayWindowOf,
  type Handoff,
  hasOverrides,
  projectsOn,
  T3_THREAD_ID_MAX,
} from '@whombat/core';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { threadUrl } from '../council/run';
import type { Db } from '../db/client';
import { pullRequests, repos } from '../db/schema/index';
import {
  DOING_ITEM_CHARS,
  type ListedThread as DoingThread,
  type ThreadDoing,
  threadDoings,
} from '../desk/widgets/software-doing';
import { type HomeViewer, type PlacedNeedsYou, placedNeedsYou } from '../home/overview';
import { tpServer, tServer } from '../i18n/catalog';
import { burrowLocale } from '../i18n/locale';
import { notFound } from '../lib/errors';
import { iso } from '../lib/time';
import { githubScope } from '../managed/providers/github-adapter';
import { type T3ProjectCard, t3ProjectCards } from '../projects/card';
import { finishedOnT3 } from '../projects/reads';
import type { Services } from '../services';
import { buildFacts, isOwnRepository } from '../t3code/finish';
import { programOf } from '../t3code/handoff';
import { threadHandoffs } from '../t3code/handoffs';
import { listPages } from '../t3code/list-pages';
import { cutAnswerWaits, planAtEnd, proposedPlanAtEnd } from '../t3code/settle';
import { AT_WORK, type T3Status } from '../t3code/status';
import { asksKey, readNewestMessages } from '../t3code/threads';
import { webUrl } from '../things/kinds/business/common';
import {
  activityOf,
  callT3,
  requestIdsOf,
  requestOf,
  type T3Request,
  threadsOf,
} from '../things/kinds/business/t3code';
import { list, rec, str } from '../things/words';
import { boardOf, visibleIdeas } from './board';
import { projectHealth, waitingProjects } from './health';
import { projectInsights } from './insights';
import { alsoInOf, refreshInventory, sortShownCodeProjects, t3ConnectionsOf } from './inventory';
import { projectMorning } from './morning';
import {
  changesFromSnapshot,
  loadNumbersSnapshot,
  type NumbersSnapshot,
  type RepoRef,
  summarizeToday,
} from './numbers';
import {
  handedThreadsIn,
  handedThreadsOf,
  lastThreadChangeOf,
  noteListedThreads,
  noteSettledThreads,
  threadRecordsOf,
  whombatThreadsOf,
} from './origins';
import { chatLastOf, lastWorkOf, noteWork, quietOf } from './recent';
import { overridesOfRow } from './settings-overrides';
import { settledCount, settledCountsByProject, settledList, settleLineOf } from './settle-line';
import { type CodeProjectRow, type CodeProjectThreadRow, codeProjectRows } from './store';
import {
  activityWords,
  allProjectsLine,
  askKindOf,
  cardBusy,
  foldOwn,
  handoffLightStage,
  handoffLive,
  handoffNeedsYou,
  jobLabel,
  lightStageOf,
  ownTop,
  peeksOf,
  phaseLightStage,
  projectCardLine,
  projectLine,
  threadStatusOf,
} from './view-model';

/** Threads at work read from T3 Code's list for All projects (all projects at once), and for one project. */
const ALL_AT_WORK_MAX = 60;
const PROJECT_AT_WORK_MAX = 40;
/** Handed threads older than the lists' newest that one project's page reads on their own. */
const HANDED_READS_MAX = 10;
/** Inbox items, and asks of threads, a project's Needs you lists (and All projects counts) at most. */
const NEEDS_YOU_MAX = 40;
/** The newest threads of one project, whatever they do: a handed thread that went quiet still shows. */
const PROJECT_RECENT_MAX = 20;
/** Threads whose own page one project's read looks at, at most. */
const READS_MAX = 12;
/** A hand-over from Chat is looked for among Whombat's threads of this long. */
const CHAT_WORK_DAYS = 14;
/** What GitHub said of a branch's pull request is kept this long. */
const BRANCH_PR_KEEP_MS = 5 * 60_000;
/** How long one project's page waits for pending-question/plan reads and uncached GitHub branch PR lookups. */
const DETAILS_WAIT_MS = 1_500;
const BRANCH_PR_WAIT_MS = 1_000;
const ZERO_TILE: CodeTileCount = { today: 0, week: 0 };

/** Waits up to `ms` for `work`, leaving it to populate its cache in the background when slower. */
async function withinMs<T>(work: Promise<T>, ms: number, fallback: T): Promise<T> {
  work.catch(() => fallback);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), ms);
    timer.unref?.();
  });
  try {
    return await Promise.race([work.catch(() => fallback), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* T3 Code's lists ------------------------------------------------------------------------------------------------- */

/** A thread of T3 Code's list as the views read it. */
interface Listed {
  id: string;
  projectId: string;
  title: string;
  status: T3Status;
  program: string | null;
  createdAt: Date;
  updatedAt: Date;
  settled: boolean;
  items: number;
  parentThreadId: string | null;
  /** It works in T3 Code's plan mode: when it stops, its plan may wait for the person's go-ahead. */
  planMode: boolean;
}

const idOrNull = (id: string | null | undefined) => (id && id.length <= T3_THREAD_ID_MAX ? id : null);

/** The threads of a list answer, with the thread each hangs under. */
function listedOf(body: unknown): Listed[] {
  const raw = list(rec(body).threads).map(rec);
  const parents = new Map(raw.map((t) => [str(t.threadId) ?? '', str(t.parentThreadId)]));
  const planMode = new Set(raw.filter((t) => t.interactionMode === 'plan').map((t) => str(t.threadId)));
  return threadsOf(body).map((t) => ({
    id: t.id,
    projectId: t.projectId,
    title: t.title,
    status: t.status,
    program: programOf({ thread: { providerInstanceId: t.program, model: t.model } }),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
    settled: t.settled,
    items: t.items,
    // An id is never cut: one too long for the contract is left out.
    parentThreadId: idOrNull(parents.get(t.id)),
    planMode: planMode.has(t.id),
  }));
}

/** Up to `total` threads of one list, a page at a time; null when T3 Code couldn't be read. */
async function listThreads(
  services: Services,
  connection: CatalogConnectionRow,
  args: Record<string, unknown>,
  total: number,
): Promise<Listed[] | null> {
  const body = await listPages((a) => callT3(services, connection, 't3_thread_list', a), args, total, {
    partial: true,
  });
  return body ? listedOf(body) : null;
}

/* What a thread's own page said ----------------------------------------------------------------------------------- */

/** What a thread's page said when it was last read, and the question it waits on, kept per server. */
interface Facts {
  seen: string;
  branch: string | null;
  pending: number;
  asks: boolean;
  approval: string | null;
  /** The question it waits on, read once per change; null: not read (yet). */
  request: T3Request | null;
  requestSeen: string | null;
  /** T3 Code's own proposed plan ends its latest turn, as its page showed. */
  proposedPlan: boolean;
  /** A plan at its end waits for the person's go-ahead (its own, or Whombat's marker), read once per change. */
  plan: boolean;
  planSeen: string | null;
}

/** How many things a thread waits on the person for: its requests, and a plan waiting for the go-ahead. */
const waitsOf = (f: Facts | undefined) => (f?.pending ?? 0) + (f?.plan ? 1 : 0);

const FACTS = new WeakMap<Services, Map<string, Facts>>();
const REQUEST_INFLIGHT = new WeakMap<Services, Set<string>>();
const PLAN_INFLIGHT = new WeakMap<Services, Set<string>>();
const factsKey = (connectionId: string, threadId: string) => `${connectionId}\0${threadId}`;

function inflightSet(map: WeakMap<Services, Set<string>>, services: Services): Set<string> {
  let set = map.get(services);
  if (!set) {
    set = new Set();
    map.set(services, set);
  }
  return set;
}

function factsOf(services: Services): Map<string, Facts> {
  let kept = FACTS.get(services);
  if (!kept) {
    kept = new Map();
    FACTS.set(services, kept);
  }
  return kept;
}

const seenOf = (t: Pick<Listed, 'items' | 'updatedAt'>) => `${t.items}\n${t.updatedAt.toISOString()}`;

/**
 * What a thread's page said, for a list that doesn't read pages: what it waited on holds only while the thread hasn't
 * moved since (the person may have answered in T3 Code); its branch still does.
 */
function stillSeen(f: Facts | undefined, t: Listed | undefined): Facts | undefined {
  if (!f || !t || f.seen === seenOf(t)) return f;
  return { ...f, pending: 0, asks: false, approval: null, request: null, proposedPlan: false, plan: false };
}

/** Keeps what a thread's page says: its branch, what it waits on. */
function keepFacts(services: Services, connectionId: string, t: Listed, body: unknown): void {
  const thread = rec(rec(body).thread);
  const pending =
    typeof thread.pendingRequestCount === 'number' ? Math.max(0, thread.pendingRequestCount) : 0;
  const activity = activityOf(body);
  const key = factsKey(connectionId, t.id);
  const was = factsOf(services).get(key);
  factsOf(services).set(key, {
    seen: seenOf(t),
    branch: str(thread.branch)?.slice(0, 255) ?? null,
    pending,
    asks: activity?.asks ?? false,
    approval: activity?.approval ?? null,
    request: was?.request ?? null,
    requestSeen: was?.requestSeen ?? null,
    proposedPlan: proposedPlanAtEnd(body),
    plan: was?.plan ?? false,
    planSeen: was?.planSeen ?? null,
  });
}

/**
 * What each of these threads does now (`threadDoings`, read only when the list says a thread moved), keeping what each
 * page said. `key`: the place the reads are kept for, so two pages never let go of each other's threads.
 */
async function readThreads(
  services: Services,
  connection: CatalogConnectionRow,
  key: string,
  threads: readonly Listed[],
  now: Date,
): Promise<Map<string, ThreadDoing>> {
  if (!threads.length) return new Map();
  const byId = new Map(threads.map((t) => [t.id, t]));
  const listed: DoingThread[] = threads.map((t) => ({
    id: t.id,
    items: t.items,
    updatedAt: t.updatedAt.toISOString(),
  }));
  return threadDoings(
    key,
    listed,
    async (threadId, limit) => {
      const body = await callT3(services, connection, 't3_thread_read', {
        threadId,
        view: 'activity',
        limit,
        maxCharsPerItem: DOING_ITEM_CHARS,
        runLimit: 1,
      });
      const t = byId.get(threadId);
      if (t) keepFacts(services, connection.id, t, body);
      return body;
    },
    now.getTime(),
  );
}

/** The question each waiting thread asks, read once each time the thread moved. Never throws. */
async function readRequests(
  services: Services,
  connection: CatalogConnectionRow,
  threads: readonly Listed[],
): Promise<void> {
  const kept = factsOf(services);
  const inflight = inflightSet(REQUEST_INFLIGHT, services);
  await Promise.all(
    threads.map(async (t) => {
      const key = factsKey(connection.id, t.id);
      const f = kept.get(key);
      if (!f || f.pending === 0 || !f.asks || f.requestSeen === f.seen) return;
      const runKey = `${key}\0${f.seen}`;
      if (inflight.has(runKey)) return;
      inflight.add(runKey);
      try {
        const ids = requestIdsOf(
          await callT3(services, connection, 't3_pending_request', { action: 'list', threadId: t.id }),
        );
        const [requestId] = ids;
        const request = requestId
          ? requestOf(
              await callT3(services, connection, 't3_pending_request', {
                action: 'read',
                threadId: t.id,
                requestId,
              }),
              t.id,
            )
          : null;
        const latest = kept.get(key);
        if (latest?.seen === f.seen) kept.set(key, { ...latest, request, requestSeen: f.seen });
      } catch {
        // Unread now: the next read asks again.
      } finally {
        inflight.delete(runKey);
      }
    }),
  );
}

/** How much of a thread's last answer is read for the go-ahead marker at its end, before reading on. */
const PLAN_ANSWER_CHARS = 4000;

/**
 * Whether each of these threads stopped with a plan that waits for the person's go-ahead, read once each time the
 * thread moved: T3 Code's own proposed plan, or a last answer ending with Whombat's marker. A thread at work or waiting
 * on a request has none. Never throws: a thread that can't be read keeps what it showed before.
 */
async function readPlans(
  services: Services,
  connection: CatalogConnectionRow,
  threads: readonly Listed[],
): Promise<void> {
  const kept = factsOf(services);
  const inflight = inflightSet(PLAN_INFLIGHT, services);
  await Promise.all(
    threads.map(async (t) => {
      const key = factsKey(connection.id, t.id);
      const f = kept.get(key);
      if (!f || f.planSeen === f.seen) return;
      if (atWork(t) || f.pending > 0 || f.proposedPlan) {
        kept.set(key, { ...f, plan: !atWork(t) && f.pending === 0, planSeen: f.seen });
        return;
      }
      const runKey = `${key}\0${f.seen}`;
      if (inflight.has(runKey)) return;
      inflight.add(runKey);
      try {
        const read = (args: Record<string, unknown>) => callT3(services, connection, 't3_thread_read', args);
        // The newest messages, wherever they are among the thread's other items (a plan may be followed by many).
        const end = planAtEnd(await readNewestMessages(read, t.id, t.items, PLAN_ANSWER_CHARS));
        const plan =
          end.kind === 'cut' ? (await cutAnswerWaits(read, t.id, end)) === true : end.kind === 'plan';
        const latest = kept.get(key);
        if (latest?.seen === f.seen) kept.set(key, { ...latest, plan, planSeen: f.seen });
      } catch {
        // Unread now: the next read asks again.
      } finally {
        inflight.delete(runKey);
      }
    }),
  );
}

/* Pull requests of branches --------------------------------------------------------------------------------------- */

type CardPr = NonNullable<CodeThreadCard['pullRequest']>;

/** The newest pull request Whombat keeps for each of these branches of a repository. */
async function keptPullRequests(
  db: Db,
  burrowId: string,
  repo: string | null,
  branches: readonly string[],
): Promise<Map<string, CardPr>> {
  if (!repo || !branches.length) return new Map();
  const rows = await db
    .select({
      branch: pullRequests.branch,
      number: pullRequests.number,
      url: pullRequests.url,
      state: pullRequests.state,
    })
    .from(pullRequests)
    .innerJoin(repos, eq(repos.id, pullRequests.repoId))
    .where(
      and(
        eq(pullRequests.burrowId, burrowId),
        sql`lower(${repos.fullName}) = lower(${repo})`,
        inArray(pullRequests.branch, [...branches]),
      ),
    )
    .orderBy(desc(pullRequests.openedAt));
  const out = new Map<string, CardPr>();
  for (const r of rows) {
    if (out.has(r.branch)) continue;
    const url = r.url ?? `https://github.com/${repo}/pull/${r.number}`;
    out.set(r.branch, { number: r.number, url, state: r.state });
  }
  return out;
}

const BRANCH_PRS = new WeakMap<Services, Map<string, { at: number; pr: CardPr | null }>>();
const BRANCH_PR_PENDING = new WeakMap<Services, Map<string, Promise<CardPr | null>>>();

/**
 * The pull request GitHub has for a branch, kept a few minutes per burrow and deduplicated while in flight; waits at
 * most `BRANCH_PR_WAIT_MS` before returning the last known value while the lookup finishes in the background.
 * Read as the burrow: a managed Whombat reaches GitHub only for the repositories of the burrow that asks.
 */
async function githubPullRequest(
  services: Services,
  burrowId: string,
  repo: string,
  branch: string,
): Promise<CardPr | null> {
  const adapter = services.github.adapter;
  if (!adapter) return null;
  let kept = BRANCH_PRS.get(services);
  if (!kept) {
    kept = new Map();
    BRANCH_PRS.set(services, kept);
  }
  const key = `${burrowId}\0${repo.toLowerCase()}\0${branch}`;
  const was = kept.get(key);
  if (was && Date.now() - was.at < BRANCH_PR_KEEP_MS) return was.pr;
  let pendingMap = BRANCH_PR_PENDING.get(services);
  if (!pendingMap) {
    pendingMap = new Map();
    BRANCH_PR_PENDING.set(services, pendingMap);
  }
  let pending = pendingMap.get(key);
  if (!pending) {
    const store = kept;
    const inflight = pendingMap;
    pending = githubScope
      .run({ burrowId }, () => adapter.pullRequestsForBranch(repo, branch))
      .then((prs) => {
        const [newest] = prs.sort((a, b) => b.number - a.number);
        return newest
          ? ({
              number: newest.number,
              url: newest.url,
              state: newest.merged ? 'merged' : newest.state,
            } as CardPr)
          : null;
      })
      .catch(() => was?.pr ?? null)
      .then((pr) => {
        store.set(key, { at: Date.now(), pr });
        if (inflight.get(key) === pending) inflight.delete(key);
        return pr;
      });
    pendingMap.set(key, pending);
  }
  return withinMs(pending, BRANCH_PR_WAIT_MS, was?.pr ?? null);
}

/* Shared parts ---------------------------------------------------------------------------------------------------- */

/** This Whombat follows Beta: Whombat's own repository then shows Beta. */
export async function betaBoxOf(services: Services): Promise<boolean> {
  return (await buildFacts(services).channel()) !== 'production';
}

function refOf(
  row: CodeProjectRow,
  all: readonly CodeProjectRow[],
  connection: CatalogConnectionRow | null,
  betaBox: boolean,
): CodeProjectRef {
  return {
    id: row.id,
    t3ProjectId: row.t3ProjectId,
    name: row.name.slice(0, 120) || 'Project',
    repo: row.repo,
    beta: betaBox && isOwnRepository(row.repo),
    url: connection ? webUrl(connection.baseUrl) : null,
    alsoIn: alsoInOf(row, all).map((n) => n.slice(0, 120)),
    favorite: row.favoriteAt !== null,
  };
}

export function repoRefOf(row: Pick<CodeProjectRow, 'githubRepoId' | 'repo'>): RepoRef | null {
  return row.githubRepoId !== null && row.repo
    ? { githubRepoId: row.githubRepoId, repo: row.repo, whombat: isOwnRepository(row.repo) }
    : null;
}

/** The repositories of these projects, each once. */
export function repoRefsOf(rows: readonly CodeProjectRow[]): RepoRef[] {
  const out = new Map<number, RepoRef>();
  for (const row of rows) {
    const ref = repoRefOf(row);
    if (ref && !out.has(ref.githubRepoId)) out.set(ref.githubRepoId, ref);
  }
  return [...out.values()];
}

/** A thread handed to Dusty or one of the person's own, as its card shows it. */
function cardOf(
  t: Listed,
  record: CodeProjectThreadRow | undefined,
  facts: Facts | undefined,
  doing: ThreadDoing | undefined,
  pr: CardPr | null,
  url: string | null,
  locale: string,
  /** The project shows Beta: a landed change waits for Beta, the last step of its way row. */
  beta: boolean,
): CodeThreadCard {
  const status = threadStatusOf(t.status, waitsOf(facts));
  const now = status === 'working' ? (doing?.doing ?? null) : null;
  const branch = facts?.branch ?? null;
  return {
    threadId: t.id,
    title: (record?.title ?? t.title).slice(0, 160) || t.id.slice(0, 160),
    url,
    origin: record?.origin ?? (t.parentThreadId ? 'other_agent' : 'person'),
    state: record?.state ?? 'shown',
    status,
    stage: lightStageOf({ pullRequest: pr, doing: now, branch, beta }),
    activity: activityWords(locale, now),
    activityAt: now ? new Date(now.since).toISOString() : null,
    program: t.program,
    branch,
    since: (record?.firstSeenAt && record.firstSeenAt < t.createdAt
      ? record.firstSeenAt
      : t.createdAt
    ).toISOString(),
    handedAt: record?.handedAt ? iso(record.handedAt) : null,
    parentThreadId: t.parentThreadId,
    pullRequest: pr,
  };
}

/** A handed thread T3 Code's lists didn't show (older than their newest), as its own page shows it; null unread. */
async function listedByRead(
  services: Services,
  connection: CatalogConnectionRow,
  threadId: string,
): Promise<Listed | null> {
  try {
    const body = await callT3(services, connection, 't3_thread_read', {
      threadId,
      view: 'activity',
      limit: 1,
      runLimit: 1,
      maxCharsPerItem: 1,
    });
    // Its page's thread carries the fields a list entry does.
    const [t] = listedOf({ threads: [rec(body).thread] });
    return t?.id === threadId ? t : null;
  } catch {
    return null;
  }
}

/** A handed thread T3 Code's lists didn't show this time, from what Whombat recorded of it. */
function unlistedOf(record: CodeProjectThreadRow, t3ProjectId: string): Listed {
  const at = record.handedAt ?? record.firstSeenAt;
  return {
    id: record.threadId,
    projectId: t3ProjectId,
    title: record.title ?? record.threadId,
    status: 'idle',
    program: null,
    createdAt: record.firstSeenAt,
    updatedAt: at,
    settled: false,
    items: 0,
    parentThreadId: record.parentThreadId,
    planMode: false,
  };
}

const atWork = (t: Pick<Listed, 'status'>) => AT_WORK.includes(t.status);

/** What the person's own thread or a handed one waits on, as Needs you lists it. */
function askOf(card: CodeThreadCard, facts: Facts | undefined, locale: string): CodeProjectAsk | null {
  const kind = facts ? askKindOf(facts) : null;
  if (!facts || !kind) return null;
  const base = {
    threadId: card.threadId,
    threadTitle: card.title,
    origin: card.origin,
    state: card.state,
    url: card.url,
    at: card.activityAt ?? card.since,
  };
  const question = facts.request?.questions[0];
  if (kind === 'question' && question)
    return {
      ...base,
      // T3 Code's request ids run to hundreds of characters: a digest keeps the key short.
      id: `${card.threadId}:${facts.request ? asksKey([facts.request.requestId]) : 'question'}`,
      kind: 'question',
      text: question.question.slice(0, 2000) || tServerAsk(locale, 'question'),
      options: question.multiSelect
        ? []
        : question.options.slice(0, 8).map((o) => ({
            label: o.label.slice(0, 200),
            description: o.description?.slice(0, 400) ?? null,
          })),
    };
  if (kind === 'question')
    return {
      ...base,
      id: `${card.threadId}:question`,
      kind: 'question',
      text: tServerAsk(locale, 'question'),
      options: [],
    };
  if (kind === 'permission')
    return {
      ...base,
      id: `${card.threadId}:permission`,
      kind: 'permission',
      text: tServerAsk(locale, 'permission', facts.approval ?? undefined),
      options: [],
    };
  return {
    ...base,
    id: `${card.threadId}:plan`,
    kind: 'plan',
    text: tServerAsk(locale, 'plan'),
    options: [],
  };
}

function tServerAsk(locale: string, kind: 'question' | 'plan' | 'permission', about?: string): string {
  if (kind === 'question') return tServer(locale, 'codeProjects.ask.question');
  if (kind === 'plan') return tServer(locale, 'codeProjects.ask.plan');
  return about
    ? tServer(locale, 'codeProjects.ask.permission', { about: about.slice(0, 200) })
    : tServer(locale, 'codeProjects.ask.permissionPlain');
}

/**
 * A hand-over as its row shows it: from Chat, or (`inProject`) a job started in the project's own chat, which is Dusty's
 * work there and opens in the project chat.
 */
function chatHandoffOf(
  h: Handoff,
  projectChat: string | null,
  locale: string,
  now: Date,
  beta: boolean,
): CodeChatWork {
  return {
    kind: 'handoff',
    title: h.title.slice(0, 200),
    conversationId: h.conversationId,
    rootId: h.rootId,
    label: jobLabel(locale, h).slice(0, 160),
    stage: handoffLightStage(h.stage, beta),
    live: handoffLive(h),
    needsYou: handoffNeedsYou(h),
    since: h.since ?? h.endedAt ?? now.toISOString(),
    ...(projectChat !== null && h.conversationId === projectChat ? { inProject: true } : {}),
  };
}

/** A project of the person's Chat as its row under From Chat shows it (`inProject`: one of the project chat's). */
function chatProjectOf(c: T3ProjectCard, projectChat: string | null): CodeChatWork {
  return {
    kind: 'project',
    title: c.work.title.slice(0, 200),
    conversationId: c.conversationId,
    rootId: c.rootId,
    label: (c.work.status ?? c.work.label)?.slice(0, 160) ?? null,
    stage: phaseLightStage(c.work.phase),
    live: c.work.live,
    needsYou: c.work.needsYou,
    since: c.createdAt.toISOString(),
    ...(projectChat !== null && c.conversationId === projectChat ? { inProject: true } : {}),
  };
}

/** The places a code project's Needs you items wait in: its chat, and the Chat threads of its work. */
function placesOf(
  chatConversationId: string | null,
  work: readonly { conversationId: string; rootId: string | null }[],
): (p: Pick<PlacedNeedsYou, 'conversationId' | 'rootId'>) => boolean {
  const threads = new Set(work.map((w) => `${w.conversationId}\0${w.rootId ?? ''}`));
  return (p) =>
    p.conversationId === chatConversationId || threads.has(`${p.conversationId}\0${p.rootId ?? ''}`);
}

/** The thread at work for each of Dusty's cards: Chat's hand-overs never show it twice. */
const cardThreads = (cards: readonly T3ProjectCard[]) =>
  new Set(cards.flatMap((c) => (c.threadId ? [c.threadId] : [])));

/** When anything last happened on a project's work. */
function lastOf(...ats: (Date | string | null | undefined)[]): Date | null {
  let last: number | null = null;
  for (const at of ats) {
    if (!at) continue;
    const ms = typeof at === 'string' ? Date.parse(at) : at.getTime();
    if (Number.isFinite(ms) && (last === null || ms > last)) last = ms;
  }
  return last === null ? null : new Date(last);
}

/* All projects ---------------------------------------------------------------------------------------------------- */

/**
 * The person's own threads of a project that stopped waiting on them (a question, a plan), as their page last showed:
 * not at work, so All projects' list misses them, while the project's page lists them. Each holds until a list shows
 * the thread moved or settled.
 */
async function waitingUnlisted(
  db: Db,
  kept: Map<string, Facts>,
  row: CodeProjectRow,
  seen: readonly string[],
): Promise<CodeProjectThreadRow[]> {
  const prefix = factsKey(row.connectionId, '');
  const skip = new Set(seen);
  const ids = [...kept]
    .filter(([key, f]) => key.startsWith(prefix) && waitsOf(f) > 0 && !skip.has(key.slice(prefix.length)))
    .map(([key]) => key.slice(prefix.length))
    .slice(0, NEEDS_YOU_MAX);
  if (!ids.length) return [];
  const records = await threadRecordsOf(db, row.connectionId, ids);
  return [...records.values()].filter(
    (r) =>
      r.origin !== 'whombat' &&
      r.state === 'shown' &&
      !r.settledAt &&
      (r.codeProjectId === row.id || (r.codeProjectId === null && r.t3ProjectId === row.t3ProjectId)),
  );
}

/** What All projects knows of one connection's work. */
interface ConnectionWork {
  listed: Listed[] | null;
  cards: T3ProjectCard[];
  handoffs: { handoff: Handoff; t3ProjectId: string | null }[];
}

async function connectionWork(
  services: Services,
  burrowId: string,
  connection: CatalogConnectionRow,
  rows: readonly CodeProjectRow[],
  now: Date,
): Promise<ConnectionWork> {
  const db = services.db;
  const t3Ids = rows.map((r) => r.t3ProjectId);
  const [listed, cards, whombats] = await Promise.all([
    listThreads(
      services,
      connection,
      { allProjects: true, statuses: AT_WORK, includeSubagents: true },
      ALL_AT_WORK_MAX,
    ).catch(() => null),
    t3ProjectCards(services, burrowId, connection.id, t3Ids, { pages: false }),
    whombatThreadsOf(
      db,
      burrowId,
      connection.id,
      t3Ids,
      new Date(now.getTime() - CHAT_WORK_DAYS * 86_400_000),
    ),
  ]);
  const projectOf = new Map(whombats.map((w) => [w.threadId, w.t3ProjectId]));
  const shown = cardThreads(cards);
  const handoffs = (
    await threadHandoffs(
      db,
      burrowId,
      connection.id,
      whombats.map((w) => w.threadId).filter((id) => !shown.has(id)),
      now,
    )
  ).map((handoff) => ({ handoff, t3ProjectId: projectOf.get(handoff.id) ?? null }));
  return { listed, cards, handoffs };
}

/** On entry only, discover questions before the owner has opened each project. Keep the sidebar cheap. */
export async function refreshProjectDecisions(services: Services, burrowId: string): Promise<void> {
  const { db } = services;
  const [all, connections] = await Promise.all([
    codeProjectRows(db, burrowId),
    t3ConnectionsOf(db, burrowId),
  ]);
  const now = services.clock();
  const kept = factsOf(services);
  await withinMs(
    Promise.all(
      connections.map(async (connection) => {
        const rows = sortShownCodeProjects(all).filter((r) => r.connectionId === connection.id);
        if (!rows.length) return;
        const listed = await listThreads(
          services,
          connection,
          { allProjects: true, includeSubagents: true },
          ALL_AT_WORK_MAX,
        );
        if (!listed) return;
        const candidates = listed
          .filter((t) => {
            const key = factsKey(connection.id, t.id);
            if (t.settled) {
              kept.delete(key);
              return false;
            }
            const previous = kept.get(key);
            if (previous?.seen === seenOf(t)) return false;
            if (previous) kept.delete(key);
            return atWork(t) || t.planMode || waitsOf(previous) > 0;
          })
          .slice(0, READS_MAX);
        await readThreads(services, connection, `visit:${connection.id}`, candidates, now);
        await readPlans(services, connection, candidates);
        // Stopped plans will not be on the active list. Remember which project they belong to.
        for (const row of rows) {
          const waiting = candidates.filter(
            (t) => t.projectId === row.t3ProjectId && waitsOf(kept.get(factsKey(connection.id, t.id))) > 0,
          );
          if (waiting.length)
            await noteListedThreads(
              db,
              {
                burrowId,
                connectionId: connection.id,
                codeProjectId: row.id,
                t3ProjectId: row.t3ProjectId,
              },
              waiting.map((t) => ({
                threadId: t.id,
                title: t.title,
                parentThreadId: t.parentThreadId,
                active: atWork(t),
              })),
              now,
            );
        }
      }),
    ).then(() => true),
    DETAILS_WAIT_MS,
    false,
  );
}

/** All projects as the person reads them. */
export async function codeProjectsView(
  services: Services,
  viewer: HomeViewer,
): Promise<CodeProjectsResponse> {
  const db = services.db;
  const burrowId = viewer.burrow.id;
  const now = services.clock();
  const window = dayWindowOf(now, viewer.burrow.timeZone);
  const [initialAll, connections, locale, betaBox, morning] = await Promise.all([
    codeProjectRows(db, burrowId),
    t3ConnectionsOf(db, burrowId),
    burrowLocale(services, burrowId),
    betaBoxOf(services),
    projectMorning(db, burrowId),
  ]);
  let all = initialAll;
  let rows = sortShownCodeProjects(all);
  let inventory: CodeT3State = 'not_connected';
  if (connections.length) {
    if (!rows.length) {
      inventory = await refreshInventory(services, burrowId);
      all = await codeProjectRows(db, burrowId);
      rows = sortShownCodeProjects(all);
    } else {
      inventory = await refreshInventory(services, burrowId, { background: true });
    }
  }
  const rowIds = rows.map((r) => r.id);
  const byConnection = new Map(connections.map((c) => [c.id, c]));
  const [
    numbersSnapshot,
    settledCounts,
    perConnection,
    handed,
    lastChanges,
    placed,
    chatLast,
    settle,
    waitingOnIdeas,
  ] = await Promise.all([
    loadNumbersSnapshot(services, burrowId, repoRefsOf(rows), window, betaBox),
    settledCountsByProject(db, burrowId, window),
    Promise.all(
      connections.map(async (connection) => {
        const mine = rows.filter((r) => r.connectionId === connection.id);
        if (!mine.length) return null;
        const [work, last] = await Promise.all([
          connectionWork(services, burrowId, connection, mine, now),
          lastWorkOf(services, connection, mine),
        ]);
        return { connectionId: connection.id, work, last };
      }),
    ),
    handedThreadsIn(db, rowIds),
    lastThreadChangeOf(db, rowIds),
    placedNeedsYou(services, viewer, now),
    chatLastOf(db, rows),
    settleLineOf(services, burrowId, null, window),
    waitingProjects(db, burrowId, viewer.principal.id, rows),
  ]);
  const works = new Map<string, ConnectionWork>();
  const lastWork = new Map<string, Date | null>();
  for (const item of perConnection) {
    if (!item) continue;
    works.set(item.connectionId, item.work);
    for (const [id, at] of item.last) lastWork.set(id, at);
  }
  let t3: CodeT3State = inventory;
  if (t3 === 'ready' && works.size && [...works.values()].every((w) => w.listed === null)) t3 = 'unreachable';
  const kept = factsOf(services);
  const allToday = summarizeToday(repoRefsOf(rows), numbersSnapshot, window, betaBox, settledCounts.total);
  const summaries: CodeProjectSummary[] = await Promise.all(
    rows.map(async (row) => {
      const work = works.get(row.connectionId);
      const connection = byConnection.get(row.connectionId) ?? null;
      const listed = (work?.listed ?? []).filter((t) => t.projectId === row.t3ProjectId && !t.settled);
      const mineHanded = handed.filter((h) => h.codeProjectId === row.id);
      const handedIds = new Set(mineHanded.map((h) => h.threadId));
      const byId = new Map(listed.map((t) => [t.id, t]));
      const factsFor = (id: string) => stillSeen(kept.get(factsKey(row.connectionId, id)), byId.get(id));
      const branches = [...handedIds, ...listed.map((t) => t.id)].flatMap((id) => factsFor(id)?.branch ?? []);
      // Await `noteListedThreads` before reading records so a reopened active thread is seen with `settledAt: null`.
      if (listed.length) {
        await noteListedThreads(
          db,
          {
            burrowId,
            connectionId: row.connectionId,
            codeProjectId: row.id,
            t3ProjectId: row.t3ProjectId,
          },
          listed.map((t) => ({
            threadId: t.id,
            title: t.title,
            parentThreadId: t.parentThreadId,
            active: atWork(t) && !t.settled,
          })),
          now,
        );
      }
      const [records, prs, waiting] = await Promise.all([
        threadRecordsOf(
          db,
          row.connectionId,
          listed.map((t) => t.id),
        ),
        keptPullRequests(db, burrowId, row.repo, branches),
        waitingUnlisted(db, kept, row, [...byId.keys(), ...handedIds]),
      ]);
      const prOf = (id: string) => {
        const branch = factsFor(id)?.branch;
        return branch ? (prs.get(branch) ?? null) : null;
      };
      const ref = refOf(row, all, connection, betaBox);
      const beta = ref.beta;
      const handedCards = mineHanded.map((h) =>
        cardOf(
          byId.get(h.threadId) ?? unlistedOf(h, row.t3ProjectId),
          h,
          factsFor(h.threadId),
          undefined,
          prOf(h.threadId),
          null,
          locale,
          beta,
        ),
      );
      const ownCards = [
        ...listed
          .filter((t) => !handedIds.has(t.id) && (records.get(t.id)?.origin ?? 'person') !== 'whombat')
          .filter((t) => !records.get(t.id)?.settledAt)
          .map((t) =>
            cardOf(t, records.get(t.id), factsFor(t.id), undefined, prOf(t.id), null, locale, beta),
          ),
        ...waiting.map((r) =>
          cardOf(
            unlistedOf(r, row.t3ProjectId),
            r,
            factsFor(r.threadId),
            undefined,
            prOf(r.threadId),
            null,
            locale,
            beta,
          ),
        ),
      ].filter(cardBusy);
      const { own, ownMore } = foldOwn(ownCards);
      const cards = (work?.cards ?? []).filter((c) => c.t3ProjectIds.includes(row.t3ProjectId));
      const dusty = cards.filter((c) => c.conversationId === row.chatConversationId);
      const fromChat = cards.filter((c) => c.conversationId !== row.chatConversationId);
      const handoffs = (work?.handoffs ?? [])
        .filter((h) => h.t3ProjectId === row.t3ProjectId)
        .map((h) => h.handoff);
      const chat = [
        ...fromChat.map((c) => chatProjectOf(c, row.chatConversationId)),
        ...handoffs.map((h) => chatHandoffOf(h, row.chatConversationId, locale, now, beta)),
      ];
      const projectWork: CodeProjectWork = {
        dusty: dusty.map((c) => c.work),
        handed: handedCards,
        own,
        ownMore,
        chat,
      };
      // Counted as the project's page lists Needs you: a hand-over's question is already one of its Inbox items.
      const inPlace = placesOf(row.chatConversationId, [...cards, ...handoffs]);
      const inbox = Math.min(placed.filter(inPlace).length, NEEDS_YOU_MAX);
      const asks = Math.min(
        [...handedCards, ...own].filter((c) => waitsOf(factsFor(c.threadId)) > 0).length,
        NEEDS_YOU_MAX,
      );
      const needsYou = inbox + asks;
      const busyCount =
        dusty.filter((c) => c.work.live).length +
        handedCards.filter(cardBusy).length +
        ownTop(own, handedCards).length +
        ownMore +
        chat.filter((c) => c.live).length;
      const today = summarizeToday(
        repoRefsOf([row]),
        numbersSnapshot,
        window,
        betaBox,
        settledCounts.byProject.get(row.id) ?? ZERO_TILE,
      );
      // What this read saw of the project's work; Whombat's own thread records count for the line, not for folding (a
      // settle or filling in old records writes them).
      const seen = lastOf(
        ...listed.map((t) => t.updatedAt),
        ...cards.map((c) => c.updatedAt),
        ...handoffs.map((h) => h.endedAt ?? h.since),
        chatLast.get(row.id),
      );
      noteWork(services, row.id, seen);
      const t3Last = lastWork.has(row.id) ? lastWork.get(row.id) : undefined;
      const lastAt = lastOf(seen, t3Last, lastChanges.get(row.id));
      const working = [
        ...dusty.filter((c) => c.work.live).map((c) => c.work.title),
        ...handedCards.filter(cardBusy).map((c) => c.title),
        ...ownTop(own, handedCards).map((c) => c.title),
        ...chat.filter((c) => c.live).map((c) => c.title),
      ];
      const goal = row.management?.goal ?? null;
      const health = projectHealth({
        goal,
        today,
        now,
        decisions: needsYou,
        active: busyCount,
        connected: !!connection && work?.listed != null && inventory === 'ready',
        waiting: waitingOnIdeas.has(row.id),
        work: projectWork,
      });
      const busy = busyCount > 0 || needsYou > 0;
      return {
        project: ref,
        health,
        goal,
        busy,
        quiet:
          health.status === 'quiet' &&
          (!goal || goal.achieved) &&
          quietOf({ busy, favorite: ref.favorite === true, t3: t3Last, seen }, now),
        line: projectCardLine(locale, {
          needsYou,
          working,
          landedToday: today.landed.today,
          lastAt,
          now,
          timeZone: window.timeZone,
          dayStart: window.todayStart,
        }),
        today,
        needsYou,
        atWork: busyCount,
        work: peeksOf(projectWork, locale),
        lastAt: lastAt?.toISOString() ?? null,
      };
    }),
  );
  summaries.sort(
    (a, b) =>
      Number(b.busy) - Number(a.busy) ||
      Number(b.project.favorite === true) - Number(a.project.favorite === true) ||
      Number(a.quiet) - Number(b.quiet) ||
      (b.lastAt ?? '').localeCompare(a.lastAt ?? '') ||
      a.project.name.localeCompare(b.project.name),
  );
  const today = allToday;
  return {
    on: projectsOn(viewer.burrow),
    briefingAvailable: true,
    morning,
    t3,
    line: allProjectsLine(locale, {
      atWork: summaries.reduce((n, s) => n + s.atWork, 0),
      busyProjects: summaries.filter((s) => s.atWork > 0).length,
      needsYou: summaries.reduce((n, s) => n + s.needsYou, 0),
      landedToday: today.landed.today,
      t3,
    }),
    today,
    projects: summaries.slice(0, 100),
    settle,
  };
}

/* One project ----------------------------------------------------------------------------------------------------- */

/**
 * The threads settled today as one row: a single one by its title, several by how many (at the newest settle), so a
 * busy day's tidying doesn't push what landed out of the list.
 */
function settledRow(settled: readonly { at: string; title: string }[], locale: string): CodeProjectDone[] {
  const [one] = settled;
  if (!one) return [];
  const at = settled.reduce((latest, s) => (s.at > latest ? s.at : latest), one.at);
  const title =
    settled.length === 1
      ? one.title.slice(0, 300)
      : tpServer(locale, 'codeProjects.done.settled', settled.length);
  return [{ at, kind: 'settled', title, url: null }];
}

/** What was done on the project today: changes landed and reached Beta, Dusty's projects finished, threads settled. */
function doneTodayOf(
  services: Services,
  row: CodeProjectRow,
  project: CodeProjectRef,
  snapshot: NumbersSnapshot,
  finished: readonly { endedAt: Date; title: string }[],
  settled: readonly CodeSettled[],
  window: DayWindow,
  betaBox: boolean,
  locale: string,
): CodeProjectDone[] {
  const ref = repoRefOf(row);
  const landed = ref ? changesFromSnapshot(services, 'landed', [ref], snapshot, window, betaBox) : null;
  const beta =
    ref && project.beta ? changesFromSnapshot(services, 'beta', [ref], snapshot, window, betaBox) : null;
  // Each change once: one that reached Beta today shows as Beta, not also as landed.
  const inBeta = new Set((beta?.beta ?? []).map((c) => c.sha));
  const done: CodeProjectDone[] = [
    ...(landed?.changes ?? [])
      .filter((c) => !inBeta.has(c.sha))
      .map((c): CodeProjectDone => ({ at: c.at, kind: 'landed', title: c.title.slice(0, 300), url: c.url })),
    ...(beta?.beta ?? []).map(
      (c): CodeProjectDone => ({ at: c.betaAt, kind: 'beta', title: c.title.slice(0, 300), url: c.url }),
    ),
    ...finished.map(
      (p): CodeProjectDone => ({
        at: p.endedAt.toISOString(),
        kind: 'finished',
        title: p.title.slice(0, 300),
        url: null,
      }),
    ),
    ...settledRow(settled, locale),
  ];
  return done.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 60);
}

/** One code project's page as the person reads it. */
export async function codeProjectView(
  services: Services,
  viewer: HomeViewer,
  codeProjectId: string,
): Promise<CodeProjectResponse> {
  const db = services.db;
  const burrowId = viewer.burrow.id;
  const now = services.clock();
  const window = dayWindowOf(now, viewer.burrow.timeZone);
  const placedPromise = placedNeedsYou(services, viewer, now);
  placedPromise.catch(() => undefined);
  const [initialAll, connections, locale, betaBox] = await Promise.all([
    codeProjectRows(db, burrowId),
    t3ConnectionsOf(db, burrowId),
    burrowLocale(services, burrowId),
    betaBoxOf(services),
  ]);
  let all = initialAll;
  let row = all.find((r) => r.id === codeProjectId) ?? null;
  let inventory: CodeT3State = 'not_connected';
  if (connections.length) {
    if (!row) {
      inventory = await refreshInventory(services, burrowId);
      all = await codeProjectRows(db, burrowId);
      row = all.find((r) => r.id === codeProjectId) ?? null;
    } else {
      inventory = await refreshInventory(services, burrowId, { background: true });
    }
  }
  if (!row) throw notFound('Project');
  const current = row;
  const connection = connections.find((c) => c.id === current.connectionId) ?? null;
  const project = refOf(current, all, connection, betaBox);
  const repoRefs = repoRefsOf([current]);
  const kept = factsOf(services);
  const factsFor = (id: string) => kept.get(factsKey(current.connectionId, id));

  const handedPromise = handedThreadsOf(db, current.id);
  const settledTodayPromise = settledList(db, burrowId, current.id, window.todayStart);
  const cardsPromise = connection
    ? t3ProjectCards(services, burrowId, connection.id, [current.t3ProjectId], { pages: true, connection })
    : Promise.resolve<T3ProjectCard[]>([]);
  const whombatsPromise = connection
    ? whombatThreadsOf(
        db,
        burrowId,
        connection.id,
        [current.t3ProjectId],
        new Date(now.getTime() - CHAT_WORK_DAYS * 86_400_000),
      )
    : Promise.resolve<CodeProjectThreadRow[]>([]);

  const threadBranch = (async () => {
    let t3: CodeT3State = connection ? inventory : 'not_connected';
    let listed: Listed[] = [];
    if (connection) {
      const [active, recent] = await Promise.all([
        listThreads(
          services,
          connection,
          { projectId: current.t3ProjectId, statuses: AT_WORK, includeSubagents: true },
          PROJECT_AT_WORK_MAX,
        ).catch(() => null),
        listThreads(
          services,
          connection,
          { projectId: current.t3ProjectId, includeSubagents: true },
          PROJECT_RECENT_MAX,
        ).catch(() => null),
      ]);
      if (active === null && recent === null) t3 = 'unreachable';
      listed = [...new Map([...(recent ?? []), ...(active ?? [])].map((t) => [t.id, t])).values()].filter(
        (t) => !t.settled,
      );
      // What a settled thread waited on no longer counts anywhere, All projects included.
      for (const t of recent ?? []) if (t.settled) kept.delete(factsKey(current.connectionId, t.id));
    }
    // Await `noteListedThreads` before reading records so a reopened active thread is seen with `settledAt: null`.
    if (listed.length) {
      await noteListedThreads(
        db,
        {
          burrowId,
          connectionId: current.connectionId,
          codeProjectId: current.id,
          t3ProjectId: current.t3ProjectId,
        },
        listed.map((t) => ({
          threadId: t.id,
          title: t.title,
          parentThreadId: t.parentThreadId,
          active: atWork(t) && !t.settled,
        })),
        now,
      );
    }
    const [records, handedRows] = await Promise.all([
      threadRecordsOf(
        db,
        current.connectionId,
        listed.map((t) => t.id),
      ),
      handedPromise,
    ]);
    const byId = new Map(listed.map((t) => [t.id, t]));
    // A handed thread older than the lists' newest is read on its own, so its card shows what it does and asks now. One
    // the person settled in T3 Code is done: it leaves At work, and its record says so until it opens again.
    const settledNow = new Set<string>();
    if (connection) {
      const older = handedRows.filter((h) => !byId.has(h.threadId)).slice(0, HANDED_READS_MAX);
      if (older.length) {
        const read = await Promise.all(older.map((h) => listedByRead(services, connection, h.threadId)));
        for (const t of read) if (t?.settled) settledNow.add(t.id);
        for (const t of read) if (t && !t.settled) byId.set(t.id, t);
        if (settledNow.size) await noteSettledThreads(db, current.connectionId, [...settledNow], now);
      }
    }
    const handed = handedRows.filter((h) => !settledNow.has(h.threadId));
    const handedIds = new Set(handed.map((h) => h.threadId));
    const ownListed = listed.filter(
      (t) =>
        !handedIds.has(t.id) &&
        (records.get(t.id)?.origin ?? 'person') !== 'whombat' &&
        !records.get(t.id)?.settledAt,
    );
    // Read the handed threads and the person's own at work (or waiting, as last read, or stopped in plan mode, where a
    // plan may wait for them), the newest first.
    const toRead = [
      ...handed.flatMap((h) => byId.get(h.threadId) ?? []),
      ...ownListed
        .filter((t) => atWork(t) || waitsOf(factsFor(t.id)) > 0 || t.planMode)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime()),
    ].slice(0, READS_MAX);
    const doings = connection
      ? await readThreads(services, connection, `cp:${current.connectionId}:${current.id}`, toRead, now)
      : new Map<string, ThreadDoing>();
    if (connection && toRead.length) {
      await withinMs(
        Promise.all([
          readRequests(services, connection, toRead),
          readPlans(services, connection, toRead),
        ]).then(() => true),
        DETAILS_WAIT_MS,
        false,
      );
    }
    // Pull requests: what Whombat keeps, else GitHub, for the threads Dusty doesn't follow itself.
    const branches = toRead.flatMap((t) => factsFor(t.id)?.branch ?? []);
    const prs = await keptPullRequests(db, burrowId, current.repo, branches);
    const prOf = async (id: string): Promise<CardPr | null> => {
      const branch = factsFor(id)?.branch;
      if (!branch) return null;
      return (
        prs.get(branch) ?? (current.repo ? githubPullRequest(services, burrowId, current.repo, branch) : null)
      );
    };
    const urlOf = async (id: string) =>
      connection ? threadUrl(services, connection, id).catch(() => project.url) : null;
    const cardFor = async (t: Listed, record: CodeProjectThreadRow | undefined) => {
      const [pr, url] = await Promise.all([prOf(t.id), urlOf(t.id)]);
      return cardOf(t, record, factsFor(t.id), doings.get(t.id), pr, url, locale, project.beta);
    };
    // Only the person's threads at work or waiting for them show: the others are never looked up on GitHub.
    const busyOwn = ownListed.filter((t) =>
      cardBusy({ status: threadStatusOf(t.status, waitsOf(factsFor(t.id))) }),
    );
    const [handedCards, ownCards] = await Promise.all([
      Promise.all(handed.map((h) => cardFor(byId.get(h.threadId) ?? unlistedOf(h, current.t3ProjectId), h))),
      Promise.all(busyOwn.map((t) => cardFor(t, records.get(t.id)))),
    ]);
    return { t3, handedCards, ...foldOwn(ownCards) };
  })();

  const [threads, cards, handoffs, placed, numbersSnapshot, settled, settledToday, finished, ideas, settle] =
    await Promise.all([
      threadBranch,
      cardsPromise,
      connection
        ? Promise.all([cardsPromise, whombatsPromise]).then(([loadedCards, whombats]) => {
            const shown = cardThreads(loadedCards);
            return threadHandoffs(
              db,
              burrowId,
              connection.id,
              whombats.map((w) => w.threadId).filter((id) => !shown.has(id)),
              now,
            );
          })
        : Promise.resolve<Handoff[]>([]),
      placedPromise,
      loadNumbersSnapshot(services, burrowId, repoRefs, window, betaBox),
      settledCount(db, burrowId, current.id, window),
      settledTodayPromise,
      finishedOnT3(db, burrowId, current, window.todayStart),
      visibleIdeas(db, current),
      settleLineOf(services, burrowId, current.id, window, { settled: settledTodayPromise }),
    ]);

  const { t3, handedCards, own, ownMore } = threads;
  const dusty = cards.filter((c) => c.conversationId === current.chatConversationId);
  const fromChat = cards.filter((c) => c.conversationId !== current.chatConversationId);
  const work: CodeProjectWork = {
    dusty: dusty.map((c) => c.work).slice(0, 20),
    handed: handedCards.slice(0, 40),
    own,
    ownMore,
    chat: [
      ...fromChat.map((c) => chatProjectOf(c, current.chatConversationId)),
      ...handoffs.map((h) => chatHandoffOf(h, current.chatConversationId, locale, now, project.beta)),
    ].slice(0, 20),
  };

  // Needs you: the Inbox's items of this project's work and chat, and what its threads wait on.
  const inPlace = placesOf(current.chatConversationId, [...cards, ...handoffs]);
  const inbox = placed
    .filter(inPlace)
    .map((p) => p.item)
    .slice(0, NEEDS_YOU_MAX);
  const asks = [...handedCards, ...own]
    .flatMap((c) => askOf(c, factsFor(c.threadId), locale) ?? [])
    .sort((a, b) => Number(b.state === 'handed') - Number(a.state === 'handed') || a.at.localeCompare(b.at))
    .slice(0, NEEDS_YOU_MAX);

  const today = summarizeToday(repoRefs, numbersSnapshot, window, betaBox, settled);
  const done = doneTodayOf(
    services,
    current,
    project,
    numbersSnapshot,
    finished,
    settledToday,
    window,
    betaBox,
    locale,
  );
  const atWorkCount =
    work.dusty.filter((w) => w.live).length +
    work.handed.filter(cardBusy).length +
    ownTop(own, work.handed).length +
    ownMore +
    work.chat.filter((c) => c.live).length;
  const page: CodeProjectResponse = {
    t3,
    project,
    line: projectLine(locale, {
      atWork: atWorkCount,
      needsYou: inbox.length + asks.length,
      settledToday: today.settled.today,
      t3,
    }),
    today,
    needsYou: { inbox, asks },
    work,
    ideas: ideas.slice(0, 40),
    done,
    settle,
    chat: { conversationId: current.chatConversationId },
    ownThreads: current.ownThreads,
    ownSettings: hasOverrides(overridesOfRow(current)),
  };
  const [board, insights] = await Promise.all([
    boardOf(db, current, page.ideas, now),
    projectInsights(services, burrowId, page),
  ]);
  const waiting = board.items.some(
    (item) =>
      (item.lane === 'next' || item.lane === 'now') && item.dependencies?.some((d) => d.state !== 'done'),
  );
  const health = projectHealth({
    goal: board.goal,
    today,
    now,
    decisions: inbox.length + asks.length,
    active: atWorkCount,
    connected: t3 === 'ready',
    waiting,
    work,
  });
  return { ...page, health, board: { ...board, ...insights } };
}
