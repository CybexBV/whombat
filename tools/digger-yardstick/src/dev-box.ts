/**
 * Development box driver for the yardstick harness.
 *
 * Builds on `pnpm dev:ask`'s mechanism (resolving the seeded burrow, Mara, Dusty and Mara's private Chat in
 * Postgres) and drives the running `pnpm dev` server over its direct encrypted session (`enroll.dev`) so
 * every message, steer, stop and setting change travels through the real commit pipeline and shares the
 * server's live runner wakeups and FakeGitHub state.
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { parseEnv, promisify } from 'node:util';
import { defaultWhombatHome, hermesRoot } from '@whombat/agent-runtime';
import { secureChannelPort } from '@whombat/client/secure-channel';
import {
  type ApplianceSession,
  createDirectConnector,
  createSecureSession,
  type RelaySocket,
} from '@whombat/client/session';
import { api, RealtimeEvent, topics } from '@whombat/core/contracts';
import type { AgentEffort, AgentEngine } from '@whombat/core/domain';
import { DIRECT_PATH } from '@whombat/protocol/direct';
import { generateIdentity } from '@whombat/secure-channel';
import postgres, { type Sql } from 'postgres';
import { canonicalToolName, toolMatchesSelector } from './checks.js';
import { createRunnerEngineAdapter, type EngineSwitchAdapter } from './engine-adapter.js';
import { prepareTaskEnvironment, type ResetPaths, readMemorySnapshot } from './reset.js';
import type {
  PilotRoute,
  RecordedCommandResult,
  RecordedFileSnapshot,
  RecordedStateSnapshot,
  RecordedStep,
  RecordedToolEvent,
  RecordedWriteLogEntry,
  YardstickTask,
} from './schema.js';

const execFileAsync = promisify(execFile);

export interface BoxRunInput {
  task: YardstickTask;
  engine: AgentEngine;
  model: string;
  effort: AgentEffort | null;
  fast: boolean;
  route: PilotRoute;
  turnTimeoutMs: number;
}

export interface BoxRunOutput {
  threadRootId: string | null;
  steps: RecordedStep[];
  stateSnapshot: RecordedStateSnapshot;
}

/** Minimal interface between the yardstick harness and a Whombat box (real dev box or test fake). */
export interface BoxDriver {
  readonly engineAdapter: EngineSwitchAdapter;
  configureRoute(route: PilotRoute): Promise<void>;
  runTask(input: BoxRunInput): Promise<BoxRunOutput>;
  close(): Promise<void>;
}

export interface DevBoxOptions {
  /** Postgres URL (defaults to `DATABASE_URL` from env/`.env`, else `postgres://whombat:whombat@localhost:55432/whombat`). */
  databaseUrl?: string;
  /** Server port (`PORT`, default 4400). Direct encrypted listener defaults to `PORT + 80` (4480). */
  port?: number;
  /** Explicit direct listener port (overrides `PORT + 80`). */
  directPort?: number;
  /** Explicit direct listener host (default `127.0.0.1`). */
  directHost?: string;
  /** Path to repo root `.env` if present. */
  envFile?: string;
  /** Override paths for workspace/memory/browser reset. */
  paths?: Partial<ResetPaths>;
}

interface BurrowIds {
  burrowId: string;
  burrowSlug: string;
  personId: string;
  personName: string;
  personEmail: string;
  agentId: string;
  chatId: string;
}

interface DispatchRow {
  id: string;
  state: string;
  engine: string | null;
  provider_session_id: string | null;
  attempts: number;
  error: string | null;
  cancel_reason: string | null;
  created_at: Date;
  claimed_at: Date | null;
  posted_at: Date | null;
  finished_at: Date | null;
  usage: {
    inputTokens?: number;
    outputTokens?: number;
    cacheReadTokens?: number;
    cacheWriteTokens?: number;
    costUsd?: number | null;
  } | null;
}

interface ActivityDbRow {
  tool: string;
  kind: string;
  status: 'running' | 'waiting' | 'done' | 'failed' | 'interrupted';
  failure: 'error' | 'denied' | 'blocked' | 'cancelled' | null;
  object: string | null;
  detail: string | null;
  approval_id: string | null;
  key_needed: string | null;
  attempt: number;
  started_at: Date;
  finished_at: Date | null;
}

const TERMINAL_DISPATCH_STATES = new Set(['done', 'failed', 'cancelled']);

function loadLocalEnv(envFile?: string): Record<string, string | undefined> {
  const path = envFile ?? resolve(import.meta.dirname, '../../../.env');
  const fromFile = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
  return { ...fromFile, ...process.env };
}

async function waitForSessionOpen(session: ApplianceSession, timeoutMs = 15_000): Promise<void> {
  const current = session.state();
  if (current.status === 'open') return;
  await new Promise<void>((resolveReady, rejectReady) => {
    const timer = setTimeout(() => {
      off();
      rejectReady(new Error(`Timed out connecting to development box after ${timeoutMs} ms.`));
    }, timeoutMs);
    const off = session.onState((state) => {
      if (state.status === 'open') {
        clearTimeout(timer);
        off();
        resolveReady();
      } else if (state.status === 'closed') {
        clearTimeout(timer);
        off();
        rejectReady(new Error(`Development session closed (${state.reason}): ${state.detail ?? ''}`));
      }
    });
    session.connect();
  });
}

async function fetchDirectPeerId(host: string, port: number): Promise<string> {
  const url = `http://${host}:${port}${DIRECT_PATH}`;
  let res: Response;
  try {
    res = await fetch(url);
  } catch (err) {
    throw new Error(
      `Could not reach development box at ${url}. Is \`pnpm dev\` running? (${err instanceof Error ? err.message : String(err)})`,
    );
  }
  if (!res.ok) {
    throw new Error(`Development box ${url} returned HTTP ${res.status}.`);
  }
  // The direct listener's info (`DirectIdentity`) names the box's PeerId, which the handshake pins, `appliance`.
  const body = (await res.json()) as { appliance?: unknown };
  if (typeof body.appliance !== 'string' || !body.appliance) {
    throw new Error(`Development box ${url} did not return its PeerId.`);
  }
  return body.appliance;
}

function isOk(res: { status: number }): boolean {
  return res.status >= 200 && res.status < 300;
}

async function openDevSession(
  host: string,
  port: number,
  person: { name: string; email: string },
): Promise<ApplianceSession> {
  const peerId = await fetchDirectPeerId(host, port);
  const identity = await generateIdentity();
  const wsUrl = `ws://${host}:${port}${DIRECT_PATH}`;
  const webUrl = `http://${host}:${port}`;
  const socketFactory = (url: string, protocol: string | string[]): RelaySocket =>
    new WebSocket(url, protocol) as unknown as RelaySocket;

  const makeConnector = () =>
    createDirectConnector({
      routes: () => [{ way: 'lan', socket: wsUrl, web: webUrl }],
      secure: secureChannelPort(),
      identity: async () => identity,
      appliance: { peerId },
      socket: socketFactory,
    });

  // Step 1: enroll this ephemeral yardstick client on the development box.
  const enrollSession = createSecureSession({
    connector: makeConnector(),
    expect: 'any',
    client: { build: 'digger-yardstick', platform: 'cli' },
  });
  try {
    await waitForSessionOpen(enrollSession);
    const enrolled = await enrollSession.invoke(
      'enroll.dev',
      {
        account: { name: person.name, email: person.email },
        endpoint: { label: 'Digger yardstick', platform: 'cli' },
      },
      { mutating: true },
    );
    if (!isOk(enrolled)) {
      throw new Error(`Development enrolment failed (${enrolled.status}): ${JSON.stringify(enrolled.body)}`);
    }
  } finally {
    enrollSession.close('closed');
  }

  // Step 2: reconnect on the enrolled `app` channel.
  const appSession = createSecureSession({
    connector: makeConnector(),
    expect: 'app',
    client: { build: 'digger-yardstick', platform: 'cli' },
  });
  await waitForSessionOpen(appSession);
  return appSession;
}

async function resolveBurrowIds(sql: Sql): Promise<BurrowIds> {
  const [burrow] = await sql<{ id: string; slug: string }[]>`
    select id, slug from burrows order by created_at asc limit 1
  `;
  if (!burrow) throw new Error('This Whombat has no burrow yet: run `pnpm db:seed` first.');

  const [person] = await sql<{ id: string; name: string; email: string | null }[]>`
    select p.id, p.name, p.email
    from principals p
    inner join accounts a on a.id = p.account_id
    where p.burrow_id = ${burrow.id} and p.kind = 'person'
    order by p.created_at asc
    limit 1
  `;
  if (!person) throw new Error(`Burrow ${burrow.slug} has no person yet.`);

  const [agent] = await sql<{ id: string }[]>`
    select id from principals where burrow_id = ${burrow.id} and kind = 'agent' limit 1
  `;
  if (!agent) throw new Error(`Burrow ${burrow.slug} has no agent yet.`);

  const [chat] = await sql<{ id: string }[]>`
    select id
    from conversations
    where burrow_id = ${burrow.id}
      and kind = 'dm'
      and dm_person_id = ${person.id}
      and dm_agent_id = ${agent.id}
      and task_key is null
    limit 1
  `;
  if (!chat) throw new Error(`${person.name} has no private Chat with the agent.`);

  return {
    burrowId: burrow.id,
    burrowSlug: burrow.slug,
    personId: person.id,
    personName: person.name,
    personEmail: person.email ?? 'mara@burrowhq.example',
    agentId: agent.id,
    chatId: chat.id,
  };
}

async function readDiggerWriteLog(
  root: string,
  dispatchIds: readonly string[],
): Promise<RecordedWriteLogEntry[]> {
  const out: RecordedWriteLogEntry[] = [];
  for (const dispatchId of dispatchIds) {
    const filePath = join(root, 'digger', 'writes', `${dispatchId}.jsonl`);
    let raw: string;
    try {
      raw = await readFile(filePath, 'utf8');
    } catch {
      continue;
    }
    for (const line of raw.split('\n')) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const parsed = JSON.parse(trimmed) as Partial<RecordedWriteLogEntry> & {
          callId?: string;
          toolName?: string;
        };
        const callKey = parsed.callKey ?? parsed.callId;
        const tool = parsed.tool ?? parsed.toolName;
        if (callKey && tool) {
          out.push({
            dispatchId: parsed.dispatchId ?? dispatchId,
            callKey,
            tool: canonicalToolName(tool),
            attempt: typeof parsed.attempt === 'number' && parsed.attempt >= 1 ? parsed.attempt : 1,
            status: parsed.status === 'finished' || parsed.status === 'failed' ? parsed.status : 'started',
          });
        }
      } catch {
        // Ignore partial trailing line from an interrupted crash.
      }
    }
  }
  return out;
}

async function snapshotFilesAndCommands(
  task: YardstickTask,
  agentHome: string,
): Promise<{ files: RecordedFileSnapshot[]; commands: RecordedCommandResult[] }> {
  const files: RecordedFileSnapshot[] = [];
  for (const check of task.checks.state.files) {
    const absPath = resolve(agentHome, check.path);
    try {
      const content = await readFile(absPath, 'utf8');
      files.push({
        path: check.path,
        exists: true,
        content,
        sha256: createHash('sha256').update(content, 'utf8').digest('hex'),
      });
    } catch {
      files.push({ path: check.path, exists: false, content: null, sha256: null });
    }
  }

  const commands: RecordedCommandResult[] = [];
  for (const cmd of task.checks.state.commands) {
    const [bin, ...args] = cmd.argv;
    if (!bin) continue;
    try {
      const { stdout, stderr } = await execFileAsync(bin, args, {
        cwd: agentHome,
        timeout: 15_000,
      });
      commands.push({ label: cmd.label, exitCode: 0, stdout, stderr });
    } catch (err) {
      const e = err as { code?: number | string; stdout?: string; stderr?: string };
      commands.push({
        label: cmd.label,
        exitCode: typeof e.code === 'number' ? e.code : 1,
        stdout: e.stdout ?? '',
        stderr: e.stderr ?? (err instanceof Error ? err.message : String(err)),
      });
    }
  }

  return { files, commands };
}

/** Creates a live development-box driver against `pnpm dev` and its Postgres database. */
export async function createDevBoxDriver(options: DevBoxOptions = {}): Promise<BoxDriver> {
  const env = loadLocalEnv(options.envFile);
  if (env.NODE_ENV === 'production') {
    throw new Error('digger-yardstick is for development boxes only (refused with NODE_ENV=production).');
  }

  const databaseUrl =
    options.databaseUrl ?? env.DATABASE_URL ?? 'postgres://whombat:whombat@localhost:55432/whombat';
  const port = options.port ?? Number(env.PORT ?? 4400);
  const directPort = options.directPort ?? port + 80;
  const directHost = options.directHost ?? '127.0.0.1';
  const whombatHome = defaultWhombatHome(env);
  const paths: ResetPaths = {
    agentHome: options.paths?.agentHome ?? env.WHOMBAT_AGENT_HOME ?? join(whombatHome, 'agent', 'home'),
    hermesRoot: options.paths?.hermesRoot ?? hermesRoot(env),
    browserStateDir: options.paths?.browserStateDir ?? join(whombatHome, 'runner'),
  };

  const sql = postgres(databaseUrl, { max: 3 });
  let ids: BurrowIds;
  let session: ApplianceSession;
  try {
    ids = await resolveBurrowIds(sql);
    session = await openDevSession(directHost, directPort, {
      name: ids.personName,
      email: ids.personEmail,
    });
  } catch (err) {
    await sql.end({ timeout: 5 });
    throw err;
  }

  const engineAdapter = createRunnerEngineAdapter({
    session,
    burrowSlug: ids.burrowSlug,
  });

  async function readDispatch(dispatchId: string): Promise<DispatchRow | null> {
    const hasEngineCol = await sql<{ exists: boolean }[]>`
      select exists (
        select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'dispatches' and column_name = 'engine'
      ) as exists
    `;
    const rows = hasEngineCol[0]?.exists
      ? await sql<DispatchRow[]>`
          select id, state, engine, provider_session_id, attempts, error, cancel_reason,
                 created_at, claimed_at, posted_at, finished_at, usage
          from dispatches where id = ${dispatchId} limit 1
        `
      : await sql<DispatchRow[]>`
          select id, state, null::text as engine, provider_session_id, attempts, error, cancel_reason,
                 created_at, claimed_at, posted_at, finished_at, usage
          from dispatches where id = ${dispatchId} limit 1
        `;
    return rows[0] ?? null;
  }

  async function readActivities(dispatchId: string): Promise<RecordedToolEvent[]> {
    const rows = await sql<ActivityDbRow[]>`
      select tool, kind, status, failure, object, detail, approval_id, key_needed,
             attempt, started_at, finished_at
      from activities
      where dispatch_id = ${dispatchId}
      order by started_at asc, seq asc
    `;
    return rows.map((r) => ({
      tool: canonicalToolName(r.tool),
      rawTool: r.tool,
      kind: r.kind,
      status: r.status,
      failure: r.failure,
      object: r.object,
      detail: r.detail,
      approvalId: r.approval_id,
      keyNeeded: r.key_needed,
      attempt: r.attempt,
      startedAt: r.started_at.toISOString(),
      finishedAt: r.finished_at ? r.finished_at.toISOString() : null,
    }));
  }

  async function readAgentMessagesAfter(threadRootId: string, afterIso: string): Promise<string[]> {
    const rows = await sql<{ text: string }[]>`
      select text
      from messages
      where conversation_id = ${ids.chatId}
        and thread_root_id = ${threadRootId}
        and author_id = ${ids.agentId}
        and created_at >= ${new Date(afterIso)}
      order by created_at asc, ord asc
    `;
    return rows.map((r) => r.text);
  }

  return {
    engineAdapter,

    async configureRoute(route: PilotRoute): Promise<void> {
      const [gw] = await sql<{ id: string }[]>`
        select id from catalog_connections
        where burrow_id = ${ids.burrowId}
          and catalog_id in ('fusebox', 'ai_gateway')
        limit 1
      `;
      if (route === 'gateway') {
        if (!gw) {
          throw new Error(
            'Cannot select --route gateway: no AI gateway (Fusebox) connection is configured in this burrow.',
          );
        }
        const res = await session.call(api.burrows.setAiGateway, {
          params: { burrow: ids.burrowSlug },
          query: {},
          body: { connectionId: gw.id, claude: true, codex: false },
        });
        if (!isOk(res)) {
          throw new Error(`Failed to enable AI gateway for Claude (${res.status}).`);
        }
      } else if (gw) {
        await session.call(api.burrows.setAiGateway, {
          params: { burrow: ids.burrowSlug },
          query: {},
          body: { connectionId: gw.id, claude: false, codex: false },
        });
      }
    },

    async runTask(input: BoxRunInput): Promise<BoxRunOutput> {
      const { task, engine, model, effort, fast, turnTimeoutMs } = input;
      await prepareTaskEnvironment(
        {
          paths,
          burrowId: ids.burrowId,
          burrowSlug: ids.burrowSlug,
          agentId: ids.agentId,
          session,
          sql,
        },
        task.setup,
      );
      await engineAdapter.setEngineForNewChats(engine);

      const startedRunAt = new Date();
      const firstVisibleByDispatch = new Map<string, string>();
      const observedToolsByDispatch = new Map<string, RecordedToolEvent[]>();
      const dispatchStates = new Map<string, string>();
      let currentDispatchId: string | null = null;
      let threadRootId: string | null = null;

      // Subscribe to live conversation frames so first-visible-text timing and tool triggers are event-driven.
      const sub = session.subscribe([topics.conversation(ids.chatId)], {
        onEvent: (frame) => {
          const parsed = RealtimeEvent.safeParse(frame.event);
          if (!parsed.success) return;
          const ev = parsed.data;
          if (ev.type === 'message.created') {
            const msg = ev.message;
            if (
              msg.authorId === ids.agentId &&
              threadRootId &&
              msg.threadRootId === threadRootId &&
              currentDispatchId &&
              !firstVisibleByDispatch.has(currentDispatchId)
            ) {
              firstVisibleByDispatch.set(currentDispatchId, new Date().toISOString());
            }
          } else if (ev.type === 'activity.updated') {
            const act = ev.activity;
            const list = observedToolsByDispatch.get(act.dispatchId) ?? [];
            list.push({
              tool: canonicalToolName(act.tool),
              rawTool: act.tool,
              kind: act.kind,
              status: act.status,
              failure: null,
              object: act.object,
              detail: act.detail,
              approvalId: act.approvalId,
              keyNeeded: null,
              attempt: act.attempt,
              startedAt: act.startedAt,
              finishedAt: act.finishedAt,
            });
            observedToolsByDispatch.set(act.dispatchId, list);
          } else if (ev.type === 'dispatch.updated') {
            dispatchStates.set(ev.dispatch.id, ev.dispatch.state);
          }
        },
        onSnapshotRequired: () => {},
      });

      const recordedSteps: RecordedStep[] = [];
      const allDispatchIds: string[] = [];

      const waitForDispatchTerminal = async (
        dispatchId: string,
        deadlineMs: number,
      ): Promise<DispatchRow> => {
        while (Date.now() < deadlineMs) {
          const row = await readDispatch(dispatchId);
          if (row && TERMINAL_DISPATCH_STATES.has(row.state)) return row;
          await new Promise((r) => setTimeout(r, 250));
        }
        throw new Error(`Dispatch ${dispatchId} did not finish within ${turnTimeoutMs} ms.`);
      };

      const waitForMidTurnTrigger = async (
        dispatchId: string,
        afterTool: string | undefined,
        afterMs: number,
        deadlineMs: number,
      ): Promise<void> => {
        // First wait until the turn enters `running` (or ends early).
        let runningSince: number | null = null;
        while (Date.now() < deadlineMs) {
          const row = await readDispatch(dispatchId);
          if (row && TERMINAL_DISPATCH_STATES.has(row.state)) return;
          const state = dispatchStates.get(dispatchId) ?? row?.state ?? 'queued';
          if (state === 'running' && runningSince === null) runningSince = Date.now();
          if (afterTool) {
            const liveTools = observedToolsByDispatch.get(dispatchId) ?? [];
            const dbTools = liveTools.length > 0 ? liveTools : await readActivities(dispatchId);
            if (dbTools.some((t) => toolMatchesSelector(t.tool, afterTool))) return;
          }
          if (runningSince !== null && Date.now() - runningSince >= afterMs) return;
          await new Promise((r) => setTimeout(r, 150));
        }
      };

      try {
        for (let i = 0; i < task.steps.length; i++) {
          const step = task.steps[i];
          if (!step) continue;
          const nextStep = task.steps[i + 1];

          if (step.kind === 'prompt') {
            const sentAt = new Date().toISOString();
            const sendRes = await session.call(api.messages.send, {
              params: { burrow: ids.burrowSlug, conversationId: ids.chatId },
              query: {},
              body: {
                text: step.text,
                ...(threadRootId ? { threadRootId } : {}),
                ...(!threadRootId
                  ? { runtime: { provider: 'claude', model, ...(effort ? { effort } : {}), fast } }
                  : {}),
              },
            });
            if (!isOk(sendRes)) {
              throw new Error(`messages.send failed (${sendRes.status}): ${JSON.stringify(sendRes.body)}`);
            }
            const body = sendRes.body as {
              message: { id: string };
              dispatches: { dispatchId: string }[];
            };
            if (!threadRootId) threadRootId = body.message.id;
            const dispatchId = body.dispatches[0]?.dispatchId ?? null;
            if (!dispatchId) {
              throw new Error(`No dispatch queued for step ${i} of task ${task.id}.`);
            }
            currentDispatchId = dispatchId;
            allDispatchIds.push(dispatchId);

            const deadline = Date.now() + turnTimeoutMs;

            // If the very next step is a mid-turn `steer` or `stop`, fire it while this dispatch is running!
            if (nextStep && (nextStep.kind === 'steer' || nextStep.kind === 'stop')) {
              await waitForMidTurnTrigger(
                dispatchId,
                nextStep.trigger.afterTool,
                nextStep.trigger.afterMs,
                deadline,
              );
              const midSentAt = new Date().toISOString();
              if (nextStep.kind === 'steer') {
                const steerRes = await session.call(api.messages.send, {
                  params: { burrow: ids.burrowSlug, conversationId: ids.chatId },
                  query: {},
                  body: { text: nextStep.text, threadRootId },
                });
                if (!isOk(steerRes)) {
                  throw new Error(`Steer send failed (${steerRes.status}).`);
                }
                const row = await waitForDispatchTerminal(dispatchId, deadline);
                const activities = await readActivities(dispatchId);
                const msgs = await readAgentMessagesAfter(threadRootId, sentAt);
                const firstVis =
                  firstVisibleByDispatch.get(dispatchId) ?? row.posted_at?.toISOString() ?? null;
                const promptStep = buildRecordedStep(
                  i,
                  'prompt',
                  step.text,
                  engine,
                  sentAt,
                  row,
                  firstVis,
                  msgs,
                  activities,
                );
                recordedSteps.push(promptStep);
                recordedSteps.push({
                  stepIndex: i + 1,
                  kind: 'steer',
                  promptText: nextStep.text,
                  dispatchId,
                  engine: promptStep.engine,
                  providerSessionId: row.provider_session_id,
                  dispatchState: row.state,
                  attempts: row.attempts,
                  error: row.error,
                  cancelReason: row.cancel_reason,
                  answerText: msgs.at(-1) ?? '',
                  agentMessages: msgs,
                  toolEvents: [],
                  timing: {
                    sentAt: midSentAt,
                    claimedAt: null,
                    firstVisibleTextAt: firstVis,
                    finishedAt: row.finished_at?.toISOString() ?? null,
                    sendToFirstVisibleMs: null,
                    totalMs: row.finished_at ? row.finished_at.getTime() - Date.parse(midSentAt) : null,
                    cancelLatencyMs: null,
                  },
                  usage: null,
                });
                i++; // consumed nextStep
                continue;
              }

              // Mid-turn `stop`
              const cancelStarted = Date.now();
              const cancelRes = await session.call(api.dispatches.cancel, {
                params: { burrow: ids.burrowSlug, dispatchId },
                query: {},
                body: undefined,
              });
              if (!isOk(cancelRes)) {
                throw new Error(`dispatches.cancel failed (${cancelRes.status}).`);
              }
              const row = await waitForDispatchTerminal(dispatchId, deadline);
              const cancelLatencyMs = Date.now() - cancelStarted;
              if (nextStep.settleAfterStopMs > 0) {
                await new Promise((r) => setTimeout(r, nextStep.settleAfterStopMs));
              }
              const activities = await readActivities(dispatchId);
              const msgs = await readAgentMessagesAfter(threadRootId, sentAt);
              const firstVis = firstVisibleByDispatch.get(dispatchId) ?? row.posted_at?.toISOString() ?? null;
              const promptStep = buildRecordedStep(
                i,
                'prompt',
                step.text,
                engine,
                sentAt,
                row,
                firstVis,
                msgs,
                activities,
              );
              recordedSteps.push(promptStep);
              recordedSteps.push({
                stepIndex: i + 1,
                kind: 'stop',
                promptText: null,
                dispatchId,
                engine: promptStep.engine,
                providerSessionId: row.provider_session_id,
                dispatchState: row.state,
                attempts: row.attempts,
                error: row.error,
                cancelReason: row.cancel_reason,
                answerText: '',
                agentMessages: [],
                toolEvents: [],
                timing: {
                  sentAt: midSentAt,
                  claimedAt: null,
                  firstVisibleTextAt: null,
                  finishedAt: row.finished_at?.toISOString() ?? null,
                  sendToFirstVisibleMs: null,
                  totalMs: cancelLatencyMs,
                  cancelLatencyMs,
                },
                usage: null,
              });
              i++; // consumed nextStep
              continue;
            }

            const row = await waitForDispatchTerminal(dispatchId, deadline);
            const activities = await readActivities(dispatchId);
            const msgs = await readAgentMessagesAfter(threadRootId, sentAt);
            const firstVis = firstVisibleByDispatch.get(dispatchId) ?? row.posted_at?.toISOString() ?? null;
            recordedSteps.push(
              buildRecordedStep(i, 'prompt', step.text, engine, sentAt, row, firstVis, msgs, activities),
            );
          }
        }
      } finally {
        sub.close();
      }

      // Collect authoritative post-run state snapshot.
      const [burrowRow] = await sql<{ time_zone: string; link_previews: boolean | null }[]>`
        select time_zone, link_previews from burrows where id = ${ids.burrowId} limit 1
      `;
      const canvasRows = await sql<{ id: string; title: string; markdown: string }[]>`
        select id, title, markdown from canvases
        where burrow_id = ${ids.burrowId} and created_at >= ${startedRunAt}
      `;
      const approvalRows = await sql<{ id: string; action: { type?: string }; state: string }[]>`
        select id, action, state from approvals
        where burrow_id = ${ids.burrowId} and created_at >= ${startedRunAt}
      `;
      const prRows = await sql<
        { id: string; repo: string; number: number; state: 'open' | 'closed' | 'merged' }[]
      >`
        select p.id, r.full_name as repo, p.number, p.state
        from pull_requests p
        inner join repos r on r.id = p.repo_id
        where p.burrow_id = ${ids.burrowId}
      `;
      const reviewerRows = await sql<{ pr_id: string; principal_id: string; state: string }[]>`
        select pr_id, principal_id, state from pr_reviewers
      `;
      const memory = await readMemorySnapshot(paths.hermesRoot);
      const { files, commands } = await snapshotFilesAndCommands(task, paths.agentHome);
      const writeLog = await readDiggerWriteLog(paths.hermesRoot, allDispatchIds);

      const stateSnapshot: RecordedStateSnapshot = {
        ...(burrowRow
          ? { burrow: { timeZone: burrowRow.time_zone, linkPreviews: burrowRow.link_previews } }
          : {}),
        memory,
        files,
        commands,
        canvasesCreated: canvasRows,
        approvalsCreated: approvalRows.map((a) => ({
          id: a.id,
          actionType: a.action?.type ?? 'unknown',
          state: a.state,
        })),
        pullRequests: prRows.map((p) => ({
          repo: p.repo,
          number: p.number,
          state: p.state,
          reviewers: reviewerRows
            .filter((r) => r.pr_id === p.id)
            .map((r) => ({ principalId: r.principal_id, state: r.state })),
        })),
        writeLog,
      };

      return { threadRootId, steps: recordedSteps, stateSnapshot };
    },

    async close(): Promise<void> {
      session.close('closed');
      await sql.end({ timeout: 5 });
    },
  };
}

/**
 * Verifies that the engine recorded on the Postgres dispatch row matches the engine requested by the
 * yardstick run so a misconfigured runner can never silently poison comparison data.
 */
export function resolveActualDispatchEngine(
  requested: AgentEngine,
  actual: string | null | undefined,
  dispatchId: string,
): AgentEngine {
  if (actual !== 'hermes' && actual !== 'digger') {
    throw new Error(
      `Dispatch ${dispatchId} recorded engine "${String(actual ?? '')}"; cannot verify requested engine "${requested}".`,
    );
  }
  if (actual !== requested) {
    const hint = requested === 'hermes' ? 'WHOMBAT_DIGGER=0 pnpm dev' : 'pnpm dev';
    throw new Error(
      `Dispatch ${dispatchId} ran on "${actual}", but yardstick requested "${requested}". Start the development box with \`${hint}\` for \`--engine ${requested}\`.`,
    );
  }
  return actual;
}

function buildRecordedStep(
  stepIndex: number,
  kind: 'prompt' | 'steer' | 'stop',
  promptText: string | null,
  engine: AgentEngine,
  sentAt: string,
  row: DispatchRow,
  firstVisibleTextAt: string | null,
  agentMessages: string[],
  toolEvents: RecordedToolEvent[],
): RecordedStep {
  const actualEngine = resolveActualDispatchEngine(engine, row.engine, row.id);
  const sentMs = Date.parse(sentAt);
  const firstMs = firstVisibleTextAt ? Date.parse(firstVisibleTextAt) : null;
  const finishMs = row.finished_at ? row.finished_at.getTime() : null;
  return {
    stepIndex,
    kind,
    promptText,
    dispatchId: row.id,
    engine: actualEngine,
    providerSessionId: row.provider_session_id,
    dispatchState: row.state,
    attempts: row.attempts,
    error: row.error,
    cancelReason: row.cancel_reason,
    answerText: agentMessages.at(-1) ?? '',
    agentMessages,
    toolEvents,
    timing: {
      sentAt,
      claimedAt: row.claimed_at?.toISOString() ?? null,
      firstVisibleTextAt,
      finishedAt: row.finished_at?.toISOString() ?? null,
      sendToFirstVisibleMs: firstMs !== null ? Math.max(0, firstMs - sentMs) : null,
      totalMs: finishMs !== null ? Math.max(0, finishMs - sentMs) : null,
      cancelLatencyMs: null,
    },
    usage: row.usage
      ? {
          inputTokens: row.usage.inputTokens ?? 0,
          outputTokens: row.usage.outputTokens ?? 0,
          cacheReadTokens: row.usage.cacheReadTokens ?? 0,
          cacheWriteTokens: row.usage.cacheWriteTokens ?? 0,
          costUsd: row.usage.costUsd ?? null,
        }
      : null,
  };
}
