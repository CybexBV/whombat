/**
 * Builds the `DispatchContext` a runner receives on claim: the agent's persona and keys, the conversation
 * window (or thread), names for every principal, the run being controlled, answer-mode search results,
 * the workspace for coding work, a few burrow facts and a fresh per-dispatch agent token for `/mcp`.
 */
import {
  type AgentModelRuntime,
  ALSO_APPROVED_MAX,
  type Approval,
  BrowserSite,
  type DiggerRouteStage,
  DispatchContext,
  type DispatchContext as DispatchContextType,
  type GatewayDispatchContext,
  type GatewayFallbackContext,
  type Grant,
  type KEY_CATALOG,
  keyRows,
  MCP_PATH,
  type Message,
  modelContextWindow,
  PLAN_MAX_STEPS,
  type Plan,
  type PrincipalLite,
  projectsOn,
  quietTurn,
  smallModelIdOf,
  softwareOn,
} from '@whombat/core';
import { DEFAULT_LOCALE, formatLocaleOf, LANGUAGE_DEFAULT_LOCALE, resolveLanguage } from '@whombat/core/i18n';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { commandsContextFor, commandsTurn } from '../agent-commands/context';
import { grantedResultOf } from '../approvals/granted-result';
import { issueDispatchToken } from '../auth/agent-tokens';
import { approvedPushFor, dispatchInstructions, dispatchWorkspace } from '../automations/workspace';
import { browserContextFor, turnLoginsFor } from '../browser/context';
import { changeWindowOf } from '../care/window';
import { channelsHiddenInTurn } from '../channels/access';
import { turnTopic } from '../chats/read';
import { chatRoomOf, readsRoomWindow } from '../chats/rooms';
import { turnRuntimeOf } from '../chats/runtime-rules';
import { providerModels } from '../chats/thread-runtime';
import { projectChatTopic } from '../code-projects/chat';
import { codeKindsContextOf } from '../code-projects/kinds';
import { loadBurrowRow } from '../commit/pipeline';
import { connectionsContextFor } from '../connections/context';
import { councilOfTurn } from '../council/context';
import {
  approvals,
  connections,
  dispatches,
  pullRequests,
  repos,
  runs,
  searchAnswers,
} from '../db/schema/index';
import { delegationOfTurn } from '../delegate/context';
import { deskContextPart } from '../desk/talk-mark';
import { agentBriefOf, withBrief } from '../domain/agent-brief';
import { linkOfConversation } from '../domain/links';
import { assessorBrowser } from '../feedback/browser';
import { type FeedbackDispatchParts, feedbackDispatchParts, feedbackHandoffPart } from '../feedback/dispatch';
import { outsidersFileIds } from '../files/access';
import { dispatchAttachments, dispatchFiles } from '../files/dispatch';
import { financeReadBinding, financeReadContextOf } from '../finance/ai-reading/turn';
import { pastSessionsOf } from '../finance/module';
import { ghContextFor } from '../github/agent-gh-context';
import { undoRequestOf } from '../home/reports';
import { taskFinishedOf } from '../hosts/followed';
import { configuredAccountLocale, configuredBoxLocale } from '../i18n/locale';
import { atMost } from '../lib/side-by-side';
import { iso, isoOrNull } from '../lib/time';
import { localModelDispatch } from '../local-model/check';
import { localModelKeyOf } from '../local-model/store';
import { lookContextOf } from '../looks/research';
import { aheadContextOf } from '../looks-ahead/turn';
import {
  approvalForMember,
  messageForMember,
  t3ThreadForMember,
  turnReadsAsMember,
} from '../members/approval-view';
import { agentNotesText } from '../memory/notes';
import { projectMemoryOfTurn, projectOfTurn } from '../projects/context';
import { loadConversationRow } from '../read/conversations';
import { hydrateMessageCandidates, loadMessage, type MessageCandidate } from '../read/messages';
import {
  loadGrants,
  loadPrincipalRow,
  loadPrincipalRows,
  type PrincipalRow,
  shortName,
  toAgent,
} from '../read/principals';
import { searchResults } from '../read/search';
import { loadPlan, loadRun, toApproval } from '../read/work';
import { scheduleContextOf } from '../schedules/ticker';
import type { Services } from '../services';
import { personWordsFor, t3ThreadsOf } from '../t3code/follow';
import { t3HandoffsOf } from '../t3code/handoffs';
import { threadTitleContextOf } from '../thread-titles/turn';
import { trackerDispatchContext } from '../trackers/access';
import { unlandedFixOf } from '../trackers/unlanded';
import { updateNoteContextOf } from '../update-notes/turn';
import { vaultContextFor } from '../vault/context';
import { webSearchDispatch } from '../web-search/store';
import { askedByMember } from './asker';
import { changedElsewhereOf } from './changed-elsewhere';
import { contextThreadCandidates, contextWindowCandidates } from './context-selection';
import { markFinanceTurn } from './finance-mark';
import { financeInView } from './finance-view';
import { notifyContextOf } from './job-notify';
import { financeAnswersAsLines, forOutsiders, forPersonTurn, hasOutsidersMessages } from './outsiders-view';
import { dispatchPerson, outsidersTurn } from './person';
import { dispatchReplyLanguage } from './reply-language';
import {
  isEngineSessionId,
  namesForgottenSession,
  sessionMatchesEngine,
  sessionSince,
  turnSession,
  withholdSession,
} from './sessions';

export type DispatchRow = typeof dispatches.$inferSelect;

/**
 * How many recent top-level messages a new Hermes session's window carries (HE-40); a resumed session gets only what is
 * new since its last turn. Attachment access for a dispatch (runner fetch, `read_attachment`) is bounded by the same
 * limit, so every attachment the context lists can be fetched and nothing older can.
 */
export const WINDOW_SIZE = 30;
/** The most replies of a thread a new session sees (the latest; the thread's first message always). */
export const THREAD_REPLIES = 60;

/**
 * Whether a person approved the `start_run` that created this run (the agent's branch key asked; bp-automations.md
 * BP-C29, BP-C37): an approved `start_run` of the same agent, from the turn that started the run (`runs.dispatch_id`),
 * for the same repository and branch, whose execution ran. The approval covers exactly that run's branch.
 */
export async function runStartApproved(db: Services['db'], runId: string, repo: string): Promise<boolean> {
  const [r] = await db
    .select({
      burrowId: runs.burrowId,
      agentId: runs.agentId,
      dispatchId: runs.dispatchId,
      branch: runs.branch,
    })
    .from(runs)
    .where(eq(runs.id, runId));
  if (!r?.dispatchId) return false;
  const [approved] = await db
    .select({ id: approvals.id })
    .from(approvals)
    .where(
      and(
        eq(approvals.burrowId, r.burrowId),
        eq(approvals.requesterId, r.agentId),
        eq(approvals.state, 'approved'),
        sql`${approvals.command}->>'name' = 'start_run'`,
        sql`${approvals.command}->'input'->>'dispatchId' = ${r.dispatchId}`,
        sql`${approvals.command}->'input'->>'repo' = ${repo}`,
        sql`${approvals.command}->'input'->>'branch' = ${r.branch}`,
        sql`${approvals.execution}->>'state' in ('running', 'succeeded')`,
      ),
    )
    .limit(1);
  return !!approved;
}

/** Search results offered to an answer-mode dispatch. */
export const ANSWER_RESULTS = 20;

export function toDispatch(row: DispatchRow): DispatchContextType['dispatch'] {
  return {
    id: row.id,
    burrowId: row.burrowId,
    agentId: row.agentId,
    trigger: row.trigger,
    mode: row.mode,
    conversationId: row.conversationId,
    messageId: row.messageId,
    threadRootId: row.threadRootId,
    runId: row.runId,
    state: row.state,
    engine: row.engine,
    providerSessionId: row.providerSessionId,
    runnerId: row.runnerId,
    attempts: row.attempts,
    error: row.error,
    createdAt: iso(row.createdAt),
    claimedAt: isoOrNull(row.claimedAt),
    finishedAt: isoOrNull(row.finishedAt),
    postedAt: isoOrNull(row.postedAt),
  };
}

/** How many of a claim's reads run at once: the pool holds ten connections, and commits need some of them meanwhile. */
const CLAIM_READS_AT_ONCE = 4;

/** Resolves the turn model's context window and fast compaction summary model from the server's active catalog. */
function turnModelCompactionMeta(
  services: Services,
  turnRuntime: AgentModelRuntime,
  ownRuntime: AgentModelRuntime,
  gateway: GatewayDispatchContext | null | undefined,
): { modelContextWindow?: number; summaryModel?: string } {
  if (turnRuntime.provider === 'local') return {};
  const activeGateway =
    gateway && gateway.provider === turnRuntime.provider
      ? {
          connectionId: gateway.connectionId,
          claude: gateway.provider === 'claude',
          codex: gateway.provider === 'codex',
        }
      : null;
  const models = providerModels(services, turnRuntime.provider, null, activeGateway);
  const window = modelContextWindow(models, turnRuntime.model);
  const background = turnRuntime.provider === ownRuntime.provider ? ownRuntime.backgroundModel : null;
  const summary = smallModelIdOf(turnRuntime.provider, models, background);
  return {
    ...(window ? { modelContextWindow: window } : {}),
    ...(summary ? { summaryModel: summary } : {}),
  };
}

export async function buildDispatchContext(
  services: Services,
  row: DispatchRow,
  /** The AI gateway route and Digger stage decided at claim; omitted/null for ordinary own sign-in Hermes turns. */
  route: {
    gateway?: GatewayDispatchContext | null;
    gatewayFallback?: GatewayFallbackContext | null;
    diggerStage?: DiggerRouteStage;
    /** The claim took the session from another turn (a thread's, a run's): withheld, it stays theirs. */
    borrowedSession?: boolean;
  } = {},
): Promise<DispatchContextType> {
  const db = services.db;
  const outside = outsidersTurn(row);
  const documentRead = row.trigger === 'finance_read';
  const now = services.clock();
  // The reads of a turn's claim go side by side on the pool (each its own query on its own connection; nothing here
  // runs in a transaction): only those that need another's answer wait for it, and what writes keeps its place. A few
  // at a time, so one claim never takes the whole pool and the commits behind it wait.
  const side = atMost(CLAIM_READS_AT_ONCE);
  const [loadedAgent, principalRows, burrowRow, grants, conversation, person] = await Promise.all([
    documentRead ? side(() => loadPrincipalRow(db, row.agentId)) : undefined,
    documentRead ? [] : side(() => loadPrincipalRows(db, row.burrowId)),
    side(() => loadBurrowRow(db, row.burrowId)),
    // A capped turn's keys at Go ahead are Ask me first, but those that only look (members-channels.md).
    documentRead ? [] : side(() => loadGrants(db, row.agentId, { capped: row.capped })),
    side(() => loadConversationRow(db, row.conversationId)),
    // Who the turn is for: the person, or nobody in an outsiders' turn.
    documentRead || outside ? null : side(() => dispatchPerson(db, row)),
  ]);
  const agentRow = loadedAgent ?? principalRows.find((p) => p.id === row.agentId);
  if (agentRow?.kind !== 'agent') throw new Error(`Dispatch ${row.id}: ${row.agentId} is not an agent`);
  const agent = toAgent(agentRow);
  if (!burrowRow) throw new Error(`Dispatch ${row.id}: unknown burrow`);

  // Persona: keys by tier with their labels.
  const keys = { can: [] as KeyRef[], ask: [] as KeyRef[], cannot: [] as KeyRef[] };
  for (const r of keyRows(grants)) keys[r.tier].push({ id: r.keyId, label: r.label });

  if (!conversation) throw new Error(`Dispatch ${row.id}: unknown conversation`);
  // A quiet Finance document read sees ONLY that single document — never other books, conversations, notes, memory,
  // Vault, connections, browser, workspace, or other people.
  if (documentRead) {
    const turnRuntime = turnRuntimeOf(agent.runtime, row.runtime);
    // The route this turn really takes, worked out once (the address resolved once, the gateway the claim chose): the
    // owner's consent is checked against it, and the runner connects to the addresses checked here.
    const binding = await financeReadBinding(services, {
      provider: turnRuntime.provider,
      model: turnRuntime.model,
      localModel: burrowRow.localModel,
      localKey: () => localModelKeyOf(services.custody, burrowRow),
      gateway: route.gateway ?? null,
      fellBack: !!route.gatewayFallback,
    });
    const [readParts, token] = await Promise.all([
      financeReadContextOf(services, db, row, binding),
      issueDispatchToken(services, row.id),
    ]);
    const localModel = binding.localModel;
    const agentLite: PrincipalLite = {
      id: agentRow.id,
      kind: 'agent',
      name: agentRow.name,
      handle: agentRow.handle,
      title: agentRow.title ?? null,
    };
    const context: DispatchContextType = {
      dispatch: toDispatch({ ...row, providerSessionId: null }),
      burrow: { id: burrowRow.id, slug: burrowRow.slug, name: burrowRow.name, timeZone: burrowRow.timeZone },
      agent: {
        id: agent.id,
        name: agent.name,
        face: agent.face,
        handle: agent.handle,
        runtime: turnRuntime,
        keys: { can: [], ask: [], cannot: [] },
      },
      conversation: {
        id: conversation.id,
        kind: conversation.kind,
        title: '',
        topic: '',
        link: { type: 'chat', id: conversation.id },
      },
      trigger: null,
      window: [],
      thread: null,
      principals: [agentLite],
      run: null,
      planStep: null,
      search: null,
      workspace: null,
      facts: [],
      outside: false,
      onBehalfOf: null,
      attachments: readParts.attachments,
      files: null,
      session: null,
      pastSessions: false,
      memoryWrites: false,
      financeTurn: true,
      notes: null,
      vault: null,
      commands: null,
      gh: null,
      gateway: route.gateway ?? null,
      ...(route.gatewayFallback ? { gatewayFallback: route.gatewayFallback } : {}),
      ...(row.engine === 'digger' ? { diggerStage: route.diggerStage ?? ('parity' as const) } : {}),
      ...turnModelCompactionMeta(services, turnRuntime, agent.runtime, route.gateway),
      localModel,
      webSearch: null,
      browser: null,
      logins: [],
      financeRead: readParts.financeRead,
      schedule: null,
      agentToken: { token: token.token, expiresAt: iso(token.expiresAt) },
      mcpPath: MCP_PATH,
      now: iso(now),
    };
    return services.config.NODE_ENV === 'production' ? context : DispatchContext.parse(context);
  }
  // Only turns that can get a checkout need paths to the local repository origins.
  const localOriginRows =
    row.trigger === 'feedback' ||
    row.trigger === 'automation' ||
    (!outside && (row.runId || row.approvalId)) ||
    (conversation.kind === 'branch' && conversation.repoId)
      ? await db
          .select({ fullName: repos.fullName, originPath: repos.originPath })
          .from(repos)
          .where(and(eq(repos.burrowId, row.burrowId), eq(repos.source, 'local')))
      : [];
  const localOrigins = new Map(
    localOriginRows.flatMap((r) => (r.originPath ? [[r.fullName, r.originPath] as const] : [])),
  );
  const cloneUrl = (fullName: string) =>
    localOrigins.get(fullName) ??
    services.github.adapter?.remoteUrl(fullName) ??
    `https://github.com/${fullName}.git`;

  // A Whombat Feedback assessment (feedback.md FB-21): only the report's thread, the report as data, a read-only
  // checkout or none, no memory, skills or personal context. Not the report's current assessment: no context. It starts
  // the assessment's clock, so it goes first, alone.
  const assessing: FeedbackDispatchParts | null =
    row.trigger === 'feedback' ? await feedbackDispatchParts(services, row, cloneUrl) : null;

  // An outsiders' turn (OP-17, OP-S72) reads its request and its thread, never the rest of the room it works in,
  // whatever kind of room that is: what strangers sent mustn't pull the room's other messages into its answer. In the
  // person's Chat and Feedback every thread is a conversation of its own, so a turn there doesn't read the room either:
  // a new thread starts fresh (docs/decisions/chat-channel.md).
  const roomWindow = readsRoomWindow(conversation, person, row.trigger);
  let trigger: DispatchContextType['trigger'];
  let window: DispatchContextType['window'];
  let thread: DispatchContextType['thread'];
  let session: DispatchContextType['session'] = null;
  let runnerRow = row;
  if (assessing) {
    trigger = assessing.trigger;
    window = [];
    thread = assessing.thread;
  } else {
    const [message, candidates, fullThread] = await Promise.all([
      row.messageId ? loadMessage(db, row.messageId, agent.id) : undefined,
      roomWindow
        ? contextWindowCandidates(db, conversation.id, WINDOW_SIZE, conversation.roomClearedAt)
        : ([] as MessageCandidate[]),
      // A Looks ahead check works in a thread that is there only once it found something (looks-ahead.md).
      row.threadRootId && !quietTurn(row.trigger)
        ? contextThreadCandidates(db, agent.id, row.threadRootId, THREAD_REPLIES)
        : null,
    ]);
    trigger = message ?? null;
    // The thread's Hermes session (HE-18, HE-40): a resumed one has the conversation already and gets only what is new
    // since its last turn — the request always — a new one the window.
    const fresh =
      !outside &&
      (row.threadRootId || roomWindow) &&
      (await hasOutsidersMessages(db, row.conversationId, row.threadRootId));
    const wrongEngineSession =
      row.providerSessionId !== null &&
      isEngineSessionId(row.providerSessionId) &&
      !sessionMatchesEngine(row.providerSessionId, row.engine);
    const forgotten = await namesForgottenSession(db, row);
    if (fresh || wrongEngineSession || forgotten) {
      runnerRow = { ...row, providerSessionId: null };
      // A session the claim took from another turn and the runner won't get stays that turn's: the one the runner
      // starts instead doesn't make this turn leave (delete) it. One forgotten meanwhile is no turn's to carry on.
      if (row.providerSessionId && (route.borrowedSession || forgotten)) await withholdSession(services, row);
    }
    const since = await sessionSince(
      db,
      runnerRow,
      trigger ? new Date(trigger.createdAt) : null,
      route.borrowedSession === true,
    );
    const shown = (m: MessageCandidate) =>
      m.id === trigger?.id ||
      !since ||
      (m.source.createdAt > since.before &&
        !(m.source.authorId === agent.id && since.ownUntil && m.source.createdAt <= since.ownUntil));
    const rootId = fullThread?.root.id ?? null;
    // The thread's first message is the thread's (its root), unless it is the request (a thread's opening turn).
    const selectedWindow = candidates.filter((m) => m.id === trigger?.id || (m.id !== rootId && shown(m)));
    const selectedReplies = fullThread ? fullThread.replies.filter(shown) : [];
    // Only now resolve the selected messages' live cards, reactions and files, through the same viewer-specific reader
    // as public reads.
    const selected = await hydrateMessageCandidates(db, [...selectedWindow, ...selectedReplies], agent.id);
    window = selected.slice(0, selectedWindow.length);
    thread = fullThread ? { root: fullThread.root, replies: selected.slice(selectedWindow.length) } : null;
    session = turnSession(runnerRow, since);
  }

  // An automation's request reads one line in the conversation; the agent gets its step's instructions (CNR-08) —
  // wherever it sees that message: the request, and the thread or window the request may point to (PE-08).
  if (trigger && trigger.id === row.messageId) {
    const instructions = row.trigger === 'automation' ? await dispatchInstructions(db, row.id) : null;
    // A message Whombat posted to wake the agent reads as one plain line in the chat; the details are the agent's
    // (docs/decisions/concise-replies.md), wherever its turn sees that message.
    const brief = instructions ? null : await agentBriefOf(db, row.burrowId, trigger.id, agent.id);
    const full = instructions
      ? `@${agent.name} ${instructions}`
      : brief
        ? withBrief(trigger.text, brief)
        : null;
    if (full) {
      const id = trigger.id;
      const withFull = <M extends { id: string; text: string }>(m: M): M =>
        m.id === id ? { ...m, text: full } : m;
      trigger = withFull(trigger);
      window = window.map(withFull);
      if (thread) thread = { ...thread, root: withFull(thread.root), replies: thread.replies.map(withFull) };
    }
  }

  // Use the same view as read_conversation, including what the turn may learn about the messages’ files.
  const shown = [
    ...(trigger ? [trigger] : []),
    ...window,
    ...(thread ? [thread.root, ...thread.replies] : []),
  ];
  let memberView: Promise<boolean> | undefined;
  const readsAsMember = () => (memberView ??= turnReadsAsMember(db, row));
  // A member's turn reads approval cards as the member's card, so its answer can't repeat what they would run: before
  // anything else, since quoting an outsiders' automation's message as a line drops its card and keeps its words.
  const projected = outside
    ? await forOutsiders(db, shown, {
        files: await outsidersFileIds(db, row),
        reportRootId: assessing ? row.threadRootId : null,
      })
    : await forPersonTurn(db, (await readsAsMember()) ? shown.map((m) => messageForMember(m)) : shown);
  // What Finance gave back, as read_conversation shows it: in full only to a turn that has it in view and may read it (the
  // owner's private Chat, not a desk question), in its own place; anywhere else one fixed line, so a prompt never
  // carries the owner's books where the turn isn't a Finance turn. The files on them follow the same check.
  const financeView = !outside && (await financeInView(db, row, runnerRow.providerSessionId));
  // A turn marked already stays a Finance turn for its engine as it is for the server, also one that may not read the
  // books in full (a desk question that called a Finance tool by name): its prompt still shows them only as the line.
  const financeTurn = financeView || (!outside && row.finance);
  const prompt = await financeAnswersAsLines(db, projected, row, async () => financeView);
  let at = 0;
  if (trigger) trigger = prompt[at++] as Message;
  window = prompt.slice(at, at + window.length);
  at += window.length;
  if (thread) thread = { root: prompt[at++] as Message, replies: prompt.slice(at) };

  // Whombat's own signers are `system` (one-agent.md OA-17).
  const shownAuthors = new Set([
    row.agentId,
    trigger?.authorId,
    ...window.map((m) => m.authorId),
    ...(thread ? [thread.root.authorId, ...thread.replies.map((m) => m.authorId)] : []),
  ]);
  const principals: PrincipalLite[] = principalRows
    .filter((p) => !outside || shownAuthors.has(p.id))
    .map((p) => ({
      id: p.id,
      kind: p.kind === 'agent' && p.system ? 'system' : p.kind,
      name: p.name,
      handle: outside ? '' : p.handle,
      title: outside ? null : (p.title ?? null),
    }));

  const runPart = side(async () => {
    const run = !outside && row.runId ? ((await loadRun(db, row.runId)) ?? null) : null;
    // Whombat woke the agent because its last turn left the run live with nothing to wait on.
    const [stall] =
      run && row.trigger === 'run_control'
        ? await db.select({ at: runs.stalledAt }).from(runs).where(eq(runs.id, run.id))
        : [];
    return { run, stalledRun: Boolean(stall?.at && row.createdAt >= stall.at) };
  });
  const approvalPart = side(async () => {
    // The approval this turn carries on after.
    const grantedApproval = outside ? null : await grantedApprovalOf(db, row);
    // What the approved call returned, for the agent to tell in its own words.
    const grantedResult =
      grantedApproval && row.approvalId ? await grantedResultOf(db, services.custody, row.approvalId) : null;
    // A member who asked reads the approval as their card, so the agent can't quote what it ran (a Servers call's
    // command) in the shared thread. The checkout a push needs comes from it in full (`turnWorkspace`).
    const grantedShown =
      grantedApproval && (await readsAsMember()) ? approvalForMember(grantedApproval) : grantedApproval;
    // The other yeses given while the turn waited, read as the person reads them, like the one it carries.
    const also = outside ? [] : await alsoApprovedOf(db, row);
    const alsoShown = also.length && (await readsAsMember()) ? also.map(approvalForMember) : also;
    return { grantedApproval, grantedShown, grantedResult, alsoShown };
  });
  // Coding work: an assessment's read-only checkout (or none), else `turnWorkspace`; the agent's gh goes through
  // Whombat: its repositories and the one a command names by default.
  const workspacePart = (async () => {
    if (assessing) return { workspace: assessing.workspace, gh: null };
    // Waits for those two outside the gate: holding a place while it waits could stop it.
    const [{ run }, { grantedApproval }] = await Promise.all([runPart, approvalPart]);
    return side(async () => {
      const workspace = await turnWorkspace(db, row, { conversation, run, grantedApproval, cloneUrl });
      return { workspace, gh: await ghContextFor(services, row, workspace) };
    });
  })();
  // The browser: an assessor's only on the reported website, never with a login (an outsider's report starts that
  // turn); else the agent's, with the logins it holds keys to.
  const browserPart = side(async () => {
    if (assessing) {
      const access = await assessorBrowser(services, row);
      // The sites an assessment's browser may open: domains only (an address or a bare name isn't one it keeps to).
      const sites = (access?.sites ?? []).filter((x) => BrowserSite.safeParse(x).success);
      return { browser: sites.length ? { sites } : null, logins: [] };
    }
    const browser = await browserContextFor(services, agentRow, row, grants);
    return { browser, logins: await turnLoginsFor(services, agentRow, row, browser, person) };
  });
  // The turn's runtime: its Chat thread's choice, else the agent's.
  const turnRuntime = turnRuntimeOf(agent.runtime, row.runtime);

  const connectionsPartOfTurn = side(() => connectionsPart(db, agentRow, grants, row, assessing !== null));
  // A tracker report can follow its own hand-offs on the T3 Code connections it may use.
  const t3HandoffsPart = (async () => {
    if (
      outside &&
      !(await connectionsPartOfTurn).connections?.some(
        (c) => c.catalogId === 't3code' && c.status === 'active',
      )
    )
      return null;
    return side(() => t3HandoffsOf(db, row, outside));
  })();

  // A search answer is written in the language it was asked in, even when the person switched languages since: its
  // turn and its results follow the answer, so it isn't written in one language and kept as another.
  const searchPart =
    row.search && !outside ? side(() => searchAnswerOf(services, row)) : Promise.resolve(null);

  const [
    { run, stalledRun },
    { grantedShown, grantedResult, alsoShown },
    { workspace, gh },
    { browser, logins },
    feedbackHandoff,
    planStep,
    searchCtx,
    retry,
    taskFinished,
    t3Threads,
    t3Handoffs,
    council,
    project,
    delegation,
    undoRequest,
    look,
    ahead,
    updateNote,
    threadTitle,
    codeKinds,
    facts,
    topic,
    link,
    onBehalfOf,
    askedBy,
    attachments,
    files,
    notes,
    vault,
    connectionsOfTurn,
    commands,
    localModel,
    schedule,
    unlandedFix,
    pastSessions,
    memoryWrites,
    changedElsewhere,
  ] = await Promise.all([
    runPart,
    approvalPart,
    workspacePart,
    browserPart,
    // The developer agent asked by an approved Feedback handoff: the report and the assessment as
    // data next to Whombat's fixed handoff message.
    outside ? null : side(async () => feedbackHandoffPart(db, row, trigger)),
    outside ? null : side(async () => planStepContext(db, row)),
    outside || !row.search
      ? null
      : searchPart.then((answer) => side(async () => searchContext(services, row, burrowRow, now, answer))),
    // The failed turn a retry tries again.
    outside ? null : side(async () => retryOriginOf(db, row)),
    // The server tasks it started that ended, for it to tell the person how they went.
    outside || row.trigger !== 'task_finished' ? null : side(() => taskFinishedOf(db, row)),
    // The T3 Code threads it handed work to that finished or ask something; for a member, without what only the owner
    // reads: T3 Code's question, its permission, its page and the owner's words to it.
    outside || row.trigger !== 't3_thread'
      ? null
      : side(async () => {
          const threads = await t3ThreadsOf(db, row);
          return threads && (await readsAsMember()) ? threads.map(t3ThreadForMember) : threads;
        }),
    // The T3 Code threads this thread already handed work to: where a follow-up goes.
    t3HandoffsPart,
    outside ? null : side(async () => councilOfTurn(db, row)),
    outside || !projectsOn(burrowRow) ? null : side(() => projectOfTurn(db, row)),
    // Tasks it handed to T3 Code that ended, or the delegation card of the thread the person writes in (delegate.md).
    outside ? null : side(async () => delegationOfTurn(db, row, now)),
    // A person's Undo of a change this agent reported, with its own note.
    outside ? null : side(async () => undoRequestOf(db, services, row, trigger)),
    // What needs a look, or the step the person let it take on one.
    outside ? null : side(async () => lookContextOf(db, row)),
    // Something on the person's calendar or inbox to check ahead, or what such a check told them (looks-ahead.md).
    outside || (row.trigger !== 'ahead' && !row.threadRootId)
      ? null
      : side(() => aheadContextOf(services, db, row)),
    // What an update brought, for the note the assistant writes about it (update-notes.md).
    outside || row.trigger !== 'update_note' ? null : side(() => updateNoteContextOf(db, row)),
    // The thread a title turn names, as data (thread-titles.md).
    outside || row.trigger !== 'thread_title' ? null : side(() => threadTitleContextOf(db, row)),
    // The landed changes a reading turn says the kind of, as data (projects-place.md).
    outside || row.trigger !== 'code_kinds' ? null : side(() => codeKindsContextOf(db, row)),
    // The member who asked comes first, so a long list of repositories never cuts it.
    outside
      ? []
      : side(async () => [
          ...(await askerChannelsFact(db, row, principalRows)),
          ...(await burrowFacts(services, row.burrowId, principalRows)),
        ]),
    // A task chat tells the turn its title and what it is about (“This chat is about the server pve-02.”), a person's
    // Chat whose it is and what the thread is about, a project chat its code project in a few lines; for the agent only.
    outside
      ? null
      : side(async () => {
          const ownerTurn =
            !!person &&
            person.id === conversation.dmPersonId &&
            !row.capped &&
            !financeTurn &&
            (!row.askedById || row.askedById === person.id);
          const projectChat = await projectChatTopic(services, conversation, {
            now,
            timeZone: burrowRow.timeZone,
            turn: row,
            ownerTurn,
          });
          if (projectChat) return projectChat;
          const topic = await turnTopic(db, conversation, row.threadRootId);
          const memory =
            ownerTurn && chatRoomOf(conversation) === 'chat' ? await projectMemoryOfTurn(db, row) : null;
          return memory ? [topic, memory].filter(Boolean).join('\n') : topic;
        }),
    outside
      ? ({ type: 'chat', id: conversation.id } as const)
      : side(async () => linkOfConversation(db, conversation)),
    outside ? null : side(async () => onBehalfOfContext(db, person, principals)),
    // Who asked for a turn in a channel, and what they may do with the assistant.
    outside ? null : side(async () => askedByContext(db, row, principalRows, person)),
    side(async () =>
      dispatchAttachments(db, row, WINDOW_SIZE, [
        ...(trigger ? [trigger] : []),
        ...window,
        ...(thread ? [thread.root, ...thread.replies] : []),
      ]),
    ),
    // The Files of this conversation only; none in an assessment or a search answer.
    assessing ? null : side(async () => dispatchFiles(db, row)),
    // The person's notes for the agent: never in an outsiders' turn.
    assessing || !person ? null : side(async () => agentNotesText(db, row.burrowId)),
    // The Vault entries it holds keys to, as this turn may use them; never a secret.
    assessing
      ? null
      : side(async () => vaultContextFor(db, agentRow.id, row, { commands: commandsTurn(agentRow, row) })),
    // The connected services it can use in this turn, one line each; none in an
    // assessment, a search answer or a reflection, and absent when there are none (older runners read it as none).
    connectionsPartOfTurn,
    // The guard's and the commands' network facts: production servers, home networks, the local network switch. Null in
    // turns that run no commands, outsiders' among them.
    side(async () => commandsContextFor(services, agentRow, row)),
    // The model on the person's network with its key, exactly when the turn runs on `local`: the model the thread or
    // the agent names, else the burrow's own.
    turnRuntime.provider === 'local'
      ? side(async () =>
          localModelDispatch(
            services,
            burrowRow.localModel,
            localModelKeyOf(services.custody, burrowRow),
            turnRuntime.model,
          ),
        )
      : null,
    // A turn the agent scheduled for itself: its prompt, when, runs and next run.
    outside ? null : side(async () => scheduleContextOf(db, row)),
    // A finished report run in this thread whose fix did not land yet (the owner's turns only: carrying it on is theirs).
    outside || row.trigger === 'automation' || !row.threadRootId
      ? null
      : side(async () => ((await askedByMember(db, row)) ? null : unlandedFixOf(db, row))),
    // Whether the engine may search its past sessions: not once Finance was on here, since they hold what it gave
    // back. An outsiders' turn has a profile of its own, without the owner's sessions.
    outside ? ('open' as const) : side(async () => pastSessionsOf(db, row.burrowId)),
    // Whether it may write to memory and skills: not when it has what Finance gave back in view (its session, its
    // thread, a card it carries on after) or is a Finance turn already: memory goes into every later prompt. An
    // outsiders' turn writes to a profile of its own.
    !financeTurn,
    // What it changed in its other threads of the person's Chat lately: each thread is a session of its own.
    outside || assessing || !person
      ? null
      : side(() =>
          changedElsewhereOf(db, {
            row,
            conversation,
            personId: person.id,
            financeTurn,
            now,
          }),
        ),
  ]);
  // A background job tells the agent privately what finished.
  const notify = outside ? null : notifyContextOf(row, trigger);
  // Whether this turn's messages to T3 Code get what the person wrote, so the preface can say the brief needn't.
  const t3PersonWords =
    !outside && connectionsOfTurn.connections?.some((c) => c.catalogId === 't3code')
      ? (await personWordsFor(db, { agentId: agentRow.id, dispatch: row, reportTurn: false })) !== null
      : false;
  // Software development: the agent names each job's kind of work, and Whombat picks who builds it.
  const softwareDevelopment =
    !outside && softwareOn(burrowRow) && connectionsOfTurn.connections?.some((c) => c.catalogId === 't3code');
  // The turn's token, and a run's tracker report: which report, and for a step that
  // asks, the organization access the tracker granted now (or why not). Both write, so they come after the reads.
  const token = await issueDispatchToken(services, row.id);
  const tracker = await trackerPart(services, row);
  // A turn with Finance in view is a Finance turn for good, and the session it runs in carries the mark.
  if (financeView && !row.finance)
    await services.pipeline.transactAccount((tx) => markFinanceTurn(tx, row.id));
  // An owner turn always names its language, English when none was chosen, so a resumed session that last
  // spoke Dutch switches back when the person goes back to the default. A search answer's turn speaks the language the
  // search was asked in.
  const pinnedLocale = outside ? null : ((await searchPart)?.locale ?? null);
  const turnLocale = outside
    ? null
    : (pinnedLocale ??
      (person?.accountId
        ? await configuredAccountLocale(services, person.accountId)
        : await configuredBoxLocale(services)) ??
      DEFAULT_LOCALE);
  // What the turn answers in: the language the person wrote in (dusty-replies.md), a search answer the one it was asked
  // in, their setting when it can't tell.
  const replyLanguage = !turnLocale
    ? null
    : pinnedLocale
      ? resolveLanguage(pinnedLocale)
      : await dispatchReplyLanguage(db, row, resolveLanguage(turnLocale), person?.id ?? null);
  const context: DispatchContextType = {
    dispatch: toDispatch(runnerRow),
    ...(turnLocale ? { locale: turnLocale } : {}),
    ...(replyLanguage ? { replyLanguage } : {}),
    burrow: { id: burrowRow.id, slug: burrowRow.slug, name: burrowRow.name, timeZone: burrowRow.timeZone },
    agent: {
      id: agent.id,
      name: agent.name,
      face: agent.face,
      handle: agent.handle,
      // A turn in a Chat thread with a choice runs on it: provider, model, effort and fast (chat-runtime.md CR-02,
      // chat-runtime-server.md CR-S03); everything else stays the agent's.
      runtime: turnRuntime,
      keys,
    },
    conversation: {
      id: conversation.id,
      kind: conversation.kind,
      title: outside ? '' : conversation.title,
      topic: outside ? '' : (topic ?? conversation.topic),
      link,
    },
    trigger,
    window,
    thread,
    principals,
    run,
    ...(stalledRun ? { stalledRun } : {}),
    planStep,
    search: searchCtx,
    workspace,
    facts,
    // An outsiders' turn (one-person.md OP-17): the runner gives it a profile of its own, without the person's things.
    outside,
    onBehalfOf,
    ...(askedBy ? { askedBy } : {}),
    attachments,
    files,
    // The thread's Hermes session (HE-40).
    session,
    ...(changedElsewhere ? { changedElsewhere } : {}),
    ...(pastSessions === 'closed' ? { pastSessions: false } : {}),
    ...(memoryWrites ? {} : { memoryWrites: false }),
    // Only Finance's short list of tools runs in it (`runner-finance.ts`).
    ...(financeTurn ? { financeTurn: true as const } : {}),
    notes,
    vault,
    ...connectionsOfTurn,
    commands,
    gh,
    // The AI gateway this turn's Claude Code or Codex traffic goes through; null: its own sign-in.
    gateway: route.gateway ?? null,
    ...(route.gatewayFallback ? { gatewayFallback: route.gatewayFallback } : {}),
    ...(runnerRow.engine === 'digger' ? { diggerStage: route.diggerStage ?? ('parity' as const) } : {}),
    ...turnModelCompactionMeta(services, turnRuntime, agent.runtime, route.gateway),
    localModel,
    // The person's Brave Search key for Hermes's `web_search`: their own turns only, never an assessment's or an
    // outsiders' turn.
    // A Looks ahead check gets it too, as any of the person's turns (its policy blocks Hermes's `web_search`, and in the
    // person's pod a turn without the key would take it from the turns beside it).
    webSearch: webSearchDispatch(services.custody, burrowRow, !assessing && !outsidersTurn(row)),
    browser,
    logins,
    ...(assessing ? { feedback: assessing.feedback } : {}),
    ...(feedbackHandoff ? { feedbackHandoff } : {}),
    ...tracker,
    ...(unlandedFix ? { unlandedFix } : {}),
    ...(grantedShown ? { grantedApproval: grantedShown } : {}),
    ...(alsoShown.length ? { alsoApproved: alsoShown } : {}),
    ...(grantedResult ? { grantedResult } : {}),
    ...(retry ? { retry } : {}),
    ...(notify ? { notify } : {}),
    ...(taskFinished ? { taskFinished } : {}),
    ...(t3Threads ? { t3Threads } : {}),
    ...(t3Handoffs ? { t3Handoffs } : {}),
    ...(t3PersonWords ? { t3PersonWords } : {}),
    ...(softwareDevelopment ? { softwareDevelopment } : {}),
    ...(council ? { council } : {}),
    ...(project ? { project } : {}),
    ...(delegation ? { delegation } : {}),
    ...(undoRequest ? { undoRequest } : {}),
    ...(look ? { look } : {}),
    ...(ahead ? { ahead } : {}),
    ...(updateNote ? { updateNote } : {}),
    ...(threadTitle ? { threadTitle } : {}),
    ...(codeKinds ? { codeKinds } : {}),
    // The quiet hours for changes (care-plan.md): when the person's changes that can wait happen. Not in outsiders' turns.
    ...(person ? { changeWindow: changeWindowOf(burrowRow) } : {}),
    // A question asked at the desk screen, spoken or typed there (desk-display-talk.md DK-T05): the runner asks for an
    // answer that reads well aloud; asked from a server's own screen, it also names that server (DK-85, DK-S89).
    ...(outside ? {} : deskContextPart(row, trigger, services)),
    schedule,
    agentToken: { token: token.token, expiresAt: iso(token.expiresAt) },
    mcpPath: MCP_PATH,
    now: iso(now),
  };
  return services.config.NODE_ENV === 'production' ? context : DispatchContext.parse(context);
}

/**
 * The locale a search answer is written in: the language it was asked in (English for answers from before languages),
 * in the region the person reads now when that is the same language (`en-US` stays `en-US`), else the language's own.
 */
export function pinnedSearchLocale(
  language: string | null | undefined,
  current: string | null | undefined,
): string {
  const pinned = resolveLanguage(language);
  if (current && resolveLanguage(current) === pinned) return formatLocaleOf(current);
  return LANGUAGE_DEFAULT_LOCALE[pinned];
}

interface SearchAnswerOfTurn {
  asker: PrincipalRow | undefined;
  locale: string;
}

/** The asker of an answer-mode turn's search and the locale its answer was asked in; null for other turns. */
async function searchAnswerOf(services: Services, row: DispatchRow): Promise<SearchAnswerOfTurn | null> {
  if (!row.search || outsidersTurn(row)) return null;
  const db = services.db;
  const [answer] = await db
    .select({ askedById: searchAnswers.askedById, language: searchAnswers.language })
    .from(searchAnswers)
    .where(eq(searchAnswers.id, row.search.answerId));
  if (!answer) return null;
  const asker = await loadPrincipalRow(db, answer.askedById);
  const current = asker?.accountId
    ? await configuredAccountLocale(services, asker.accountId)
    : await configuredBoxLocale(services);
  return { asker, locale: pinnedSearchLocale(answer.language, current) };
}

/** An answer-mode turn's search results, as the person who asked may see them: every receipt must be openable by them. */
async function searchContext(
  services: Services,
  row: DispatchRow,
  burrowRow: NonNullable<Awaited<ReturnType<typeof loadBurrowRow>>>,
  now: Date,
  answer: SearchAnswerOfTurn | null,
): Promise<DispatchContextType['search']> {
  if (!row.search) return null;
  const db = services.db;
  const asker = answer?.asker;
  const locale = answer?.locale;
  const results = asker
    ? await searchResults(
        db,
        asker,
        burrowRow,
        {
          q: row.search.query,
          type: 'all',
          limit: ANSWER_RESULTS,
          ...(locale ? { locale } : {}),
          log: services.log,
        },
        now,
      )
    : [];
  return { query: row.search.query, answerId: row.search.answerId, results };
}

/** `DispatchContext.tracker` of an automation's turn on a tracker report (TA-09, TA-10); nothing for any other turn. */
async function trackerPart(
  services: Services,
  row: DispatchRow,
): Promise<Pick<DispatchContextType, 'tracker'>> {
  if (row.trigger !== 'automation') return {};
  const tracker = await trackerDispatchContext(services, row.id);
  return tracker ? { tracker } : {};
}

/**
 * The checkout a turn works in (`DispatchContext.workspace`): the run's branch, else an automation step's checkout, else
 * the branch a person just allowed this agent to push, else the branch of the branch room the agent was asked in. Only
 * repos switched on for agents get one. `start_run` asks it too: a run started in a turn without a checkout
 * of its branch goes on in a run turn that has one (docs/decisions/run-checkout.md RC-01).
 */
export async function turnWorkspace(
  db: Services['db'],
  row: DispatchRow,
  parts: {
    conversation: Pick<
      NonNullable<Awaited<ReturnType<typeof loadConversationRow>>>,
      'id' | 'kind' | 'repoId'
    >;
    run: Pick<
      NonNullable<Awaited<ReturnType<typeof loadRun>>>,
      'id' | 'repoId' | 'branch' | 'prNumber'
    > | null;
    grantedApproval: DispatchContextType['grantedApproval'];
    cloneUrl: (fullName: string) => string;
  },
): Promise<DispatchContextType['workspace']> {
  const { conversation, run, grantedApproval, cloneUrl } = parts;
  let workspace: DispatchContextType['workspace'] = null;
  if (grantedApproval?.action.type === 'push_shared_branch') {
    // A push approval grants exactly its saved commit, including when the continuation belongs to a run.
    // Its checkout and keys take precedence over the run's earlier permission to write the branch.
    const push = grantedApproval.action.params;
    const [repo] = await db
      .select()
      .from(repos)
      .where(and(eq(repos.burrowId, row.burrowId), eq(repos.fullName, push.repo)));
    if (repo?.enabled) {
      const [pr] = await db
        .select({ base: pullRequests.baseBranch, headSha: pullRequests.headSha })
        .from(pullRequests)
        .where(
          and(
            eq(pullRequests.repoId, repo.id),
            eq(pullRequests.branch, push.branch),
            eq(pullRequests.state, 'open'),
          ),
        );
      workspace = {
        repo: repo.fullName,
        branch: push.branch,
        baseBranch: pr?.base ?? repo.defaultBranch,
        defaultBranch: repo.defaultBranch,
        cloneUrl: cloneUrl(repo.fullName),
        access: 'write',
        writeApproved: false,
        headSha: knownHead(pr?.headSha),
      };
    }
  } else if (run?.repoId) {
    const [repo] = await db.select().from(repos).where(eq(repos.id, run.repoId));
    if (repo?.enabled) {
      const [pr] = run.prNumber
        ? await db
            .select({
              base: pullRequests.baseBranch,
              headSha: pullRequests.headSha,
              branch: pullRequests.branch,
            })
            .from(pullRequests)
            .where(and(eq(pullRequests.repoId, repo.id), eq(pullRequests.number, run.prNumber)))
        : [];
      workspace = {
        repo: repo.fullName,
        branch: run.branch,
        baseBranch: pr?.base ?? repo.defaultBranch,
        defaultBranch: repo.defaultBranch,
        cloneUrl: cloneUrl(repo.fullName),
        access: 'write',
        // A person approved starting this run on its branch (its key asked, BP-C29): its turns may write there.
        writeApproved: await runStartApproved(db, run.id, repo.fullName),
        headSha: pr?.branch === run.branch ? knownHead(pr.headSha) : null,
      };
    }
  } else if (row.trigger === 'automation') {
    // An automation's coding step (bp-automations.md BP-C26): the checkout its step rendered, while the repo is
    // still switched on for agents. `read` keeps the turn read-only whatever the agent's keys say.
    const ws = await dispatchWorkspace(db, row.id);
    if (ws) {
      const [repo] = await db
        .select()
        .from(repos)
        .where(and(eq(repos.burrowId, row.burrowId), eq(repos.fullName, ws.repo)));
      if (repo?.enabled)
        workspace = {
          repo: repo.fullName,
          branch: ws.branch,
          baseBranch: ws.baseBranch,
          defaultBranch: repo.defaultBranch,
          cloneUrl: cloneUrl(repo.fullName),
          access: ws.access,
          // A person approved this step's work on the branch (its key asked): the same approval its push runs under.
          writeApproved:
            ws.access === 'write' && (await approvedPushFor(db, row.id, repo.fullName, ws.branch)) !== null,
        };
    }
  } else if (conversation.kind === 'branch' && conversation.repoId) {
    const [room] = await db
      .select({ pr: pullRequests, repo: repos })
      .from(pullRequests)
      .innerJoin(repos, eq(repos.id, pullRequests.repoId))
      .where(and(eq(pullRequests.conversationId, conversation.id), eq(pullRequests.state, 'open')));
    if (room?.repo.enabled)
      workspace = {
        repo: room.repo.fullName,
        branch: room.pr.branch,
        baseBranch: room.pr.baseBranch,
        defaultBranch: room.repo.defaultBranch,
        cloneUrl: cloneUrl(room.repo.fullName),
        access: 'write',
        writeApproved: false,
        headSha: knownHead(room.pr.headSha),
      };
  }

  return workspace;
}

/**
 * The head the server knows for a checkout's branch (`DispatchContext.workspace.headSha`, turn-efficiency.md TE-10): its
 * pull request's head as the poller last read it, when it is a full sha. The runner skips fetching from GitHub when its
 * copy of the branch is already there.
 */
function knownHead(sha: string | null | undefined): string | null {
  return sha && /^[0-9a-f]{40}([0-9a-f]{24})?$/i.test(sha) ? sha.toLowerCase() : null;
}

/**
 * The checkout a live dispatch's context gives it (`turnWorkspace`), for what is decided outside the context: its `gh`
 * (AGH-12) and the tools its turn is served (prompt-efficiency.md PE-05). A Feedback assessment's read-only checkout is
 * its own, never this.
 */
export async function dispatchCheckout(
  db: Services['db'],
  row: DispatchRow,
): Promise<DispatchContextType['workspace']> {
  if (row.trigger === 'feedback') return null;
  const conversation = await loadConversationRow(db, row.conversationId);
  if (!conversation) return null;
  const run = row.runId ? ((await loadRun(db, row.runId)) ?? null) : null;
  return turnWorkspace(db, row, {
    conversation,
    run,
    grantedApproval: await grantedApprovalOf(db, row),
    // Only the repo, branch and access matter here.
    cloneUrl: () => '',
  });
}

/**
 * The approval a turn carries on after (EA-07): the agent's own request, approved (running or done). A declined or
 * undone one is not handed over.
 */
export async function grantedApprovalOf(
  db: Services['db'],
  row: DispatchRow,
): Promise<DispatchContextType['grantedApproval']> {
  if (!row.approvalId) return null;
  const [approval] = await db.select().from(approvals).where(eq(approvals.id, row.approvalId));
  if (!approval || approval.requesterId !== row.agentId || approval.state !== 'approved') return null;
  return toApproval(approval);
}

/**
 * The other yeses a turn carries on after (`dispatches.also_approval_ids`), in the order they were given: the agent's
 * own requests, still approved. One declined or undone since is left out.
 */
export async function alsoApprovedOf(db: Services['db'], row: DispatchRow): Promise<Approval[]> {
  if (!row.alsoApprovalIds.length) return [];
  const rows = await db.select().from(approvals).where(inArray(approvals.id, row.alsoApprovalIds));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return row.alsoApprovalIds
    .map((id) => byId.get(id))
    .filter((r): r is NonNullable<typeof r> => !!r && r.requesterId === row.agentId && r.state === 'approved')
    .slice(0, ALSO_APPROVED_MAX)
    .map(toApproval);
}

/** A retry's failed turn and why it failed (EA-09): the agent knows it is trying again. */
async function retryOriginOf(db: Services['db'], row: DispatchRow): Promise<DispatchContextType['retry']> {
  if (!row.retryOfId) return null;
  const [failed] = await db
    .select({ id: dispatches.id, failure: dispatches.failure })
    .from(dispatches)
    .where(eq(dispatches.id, row.retryOfId));
  if (!failed?.failure) return null;
  return { dispatchId: failed.id, code: failed.failure.code, reason: failed.failure.reason };
}

/**
 * The plan step this turn was handed (work-supervision WS-04): the plan's title, the step and the other steps as
 * “n. title · state”, while the plan is still in the turn's room.
 */
async function planStepContext(
  db: Services['db'],
  row: DispatchRow,
): Promise<DispatchContextType['planStep']> {
  if (!row.planId || !row.planStepId) return null;
  const plan = await loadPlan(db, row.planId);
  if (!plan || plan.conversationId !== row.conversationId) return null;
  const index = plan.steps.findIndex((s) => s.id === row.planStepId);
  const step = plan.steps[index];
  if (!step) return null;
  return {
    planId: plan.id,
    stepId: step.id,
    planTitle: plan.title,
    position: index + 1,
    title: step.title,
    outline: planOutline(plan),
  };
}

/** The plan's steps as “n. title · state” (a plan is the agent's own work: no owners, one-agent.md OA-14). */
function planOutline(plan: Pick<Plan, 'steps'>): string[] {
  return plan.steps.slice(0, PLAN_MAX_STEPS).map((s, i) => `${i + 1}. ${s.title} · ${s.stateLabel}`);
}

/** `DispatchContext.connections` when the agent can see any (CX-35). */
async function connectionsPart(
  db: Services['db'],
  agentRow: PrincipalRow,
  grants: readonly Grant[],
  row: DispatchRow,
  assessing: boolean,
): Promise<Pick<DispatchContextType, 'connections'>> {
  if (assessing) return {};
  const connections = await connectionsContextFor(db, agentRow.id, row, { agentRow, grants });
  return connections.length ? { connections } : {};
}

/**
 * The person and the accounts of theirs the turn may use (one-person.md OP-S51): their active connections, with their
 * address and services. Addresses only; tokens never leave the server. Null for an outsiders' turn.
 */
/**
 * Who asked for the turn (`dispatches.asked_by_id`): a member, by name with their access and whether they miss channels
 * here; the owner only when the turn is capped by what it carries on (a capped turn's follow-up). Null for the owner's
 * own turns, which the prompt names as the person already.
 */
async function askedByContext(
  db: Services['db'],
  row: DispatchRow,
  principalRows: readonly PrincipalRow[],
  person: PrincipalRow | null,
): Promise<DispatchContextType['askedBy']> {
  const channelsHidden = async () => (await channelsHiddenInTurn(db, row)).length > 0;
  // A capped turn stays capped on the runner even when who asked can't be read: the cap never depends on the asker.
  const cappedFallback = async () =>
    row.capped
      ? {
          id: '',
          name: 'A member',
          access: 'ask' as const,
          capped: true,
          channelsHidden: await channelsHidden(),
        }
      : null;
  if (!row.askedById) return cappedFallback();
  const asker =
    principalRows.find((p) => p.id === row.askedById) ?? (await loadPrincipalRow(db, row.askedById));
  if (!asker) return cappedFallback();
  if (asker.id === person?.id && !row.capped) return null;
  const owner = asker.id === person?.id;
  return {
    id: asker.id,
    name: shortName(asker),
    access: owner ? null : (asker.memberAccess ?? null),
    capped: row.capped,
    channelsHidden: await channelsHidden(),
  };
}

async function onBehalfOfContext(
  db: Services['db'],
  person: PrincipalRow | null,
  principals: readonly PrincipalLite[],
): Promise<DispatchContextType['onBehalfOf']> {
  const lite = person ? principals.find((p) => p.id === person.id) : undefined;
  if (!person || !lite || !person.accountId) return null;
  const rows = await db
    .select()
    .from(connections)
    .where(and(eq(connections.accountId, person.accountId), eq(connections.status, 'active')))
    .orderBy(asc(connections.createdAt));
  return {
    person: lite,
    connections: rows.map((c) => ({ provider: c.provider, email: c.email, services: [...c.services] })),
  };
}

interface KeyRef {
  id: keyof typeof KEY_CATALOG;
  label: string;
}

/**
 * For a turn a member asked for who doesn't see every channel: that what was said in the channels they can't see stays
 * there. Their tools leave those channels out (Whombat's read and find nothing there, the engine's search of past
 * sessions is off, a session someone else's turn ran in isn't carried on); this keeps what the assistant remembers from
 * other turns out of its answer too. Nothing for the owner's turns, an admin's, or a member who sees every channel.
 */
async function askerChannelsFact(
  db: Services['db'],
  row: DispatchRow,
  principals: readonly PrincipalRow[],
): Promise<string[]> {
  if (!(await channelsHiddenInTurn(db, row)).length) return [];
  const asker = row.askedById
    ? (principals.find((p) => p.id === row.askedById) ?? (await loadPrincipalRow(db, row.askedById)))
    : null;
  const who = asker ? shortName(asker) : null;
  return [
    `${who ?? 'The person who asked'} doesn’t see every channel here. Never tell ${who ?? 'them'} what was said in a channel ${who ?? 'they'} can’t see; your tools leave those channels out in this turn, and your past conversations aren’t searched.`,
  ];
}

/** The burrow's facts name at most this many repositories, the most recently pushed; the rest are counted. */
const REPOS_NAMED_MAX = 20;

/** Short facts for the system prompt: who is who (the burrow's people; one agent, OA-01) and which repos it may touch. */
async function burrowFacts(
  services: Services,
  burrowId: string,
  principals: Awaited<ReturnType<typeof loadPrincipalRows>>,
): Promise<string[]> {
  const facts: string[] = [];
  // Who is here: the person (one-person.md OP-S02). Person rows without an account are history for the signed events.
  const people = principals.filter((p) => p.kind === 'person' && p.accountId !== null);
  if (people.length) {
    facts.push(`People: ${people.map((p) => `${p.name}${p.title ? ` (${p.title})` : ''}`).join('; ')}.`);
  }
  // Every repository the GitHub account owns is here (agent-repos.md AGR-08), so only the most recently pushed are named.
  const on = await services.db
    .select({ fullName: repos.fullName, source: repos.source })
    .from(repos)
    .where(and(eq(repos.burrowId, burrowId), eq(repos.enabled, true)))
    .orderBy(sql`${repos.pushedAt} desc nulls last`, asc(repos.position));
  const more = on.length - REPOS_NAMED_MAX;
  facts.push(
    on.length
      ? `Repositories you work in: ${on
          .slice(0, REPOS_NAMED_MAX)
          .map((r) => r.fullName)
          .join(', ')}${more > 0 ? ` and ${more} more` : ''}.`
      : 'No repositories yet.',
  );
  // Repos created on the Whombat (repositories.md RP-05): no GitHub behind them; their pull requests are Whombat's and
  // merge in the origin (runs-approvals.md MDS-D05).
  const local = on.filter((r) => r.source === 'local').map((r) => r.fullName);
  if (local.length)
    facts.push(
      `${local.join(', ')} ${local.length === 1 ? 'is a repository' : 'are repositories'} kept on this Whombat, not on GitHub: start a run on a branch to work on it, and your pushes go to this Whombat. Pull requests work as on GitHub (open_pull_request, review_pull_request, merge_pull_request); Whombat merges them in its own copy.`,
    );
  return facts;
}
