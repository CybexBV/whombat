/**
 * The project chat (docs/decisions/projects-place.md): one threaded room per code project, a `dm` of the person with
 * the agent keyed `code-project:<id>`, left out of Chat's lists so only the Projects place shows it. Each top-level
 * message opens a thread the agent answers in, as in Chat: asking how it goes, a job (a project of its own in its
 * thread) or an idea (a project kept in its interview until the person says go). The room is made on first use through
 * the commit pipeline, as the Feedback room is, and its id kept on the code project.
 */
import {
  CodeProjectId,
  type CodeProjectIdea,
  type CodeToday,
  codeProjectOfRoomKey,
  codeProjectRoomKey,
  dayWindowOf,
  newId,
} from '@whombat/core';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { isProjectChat } from '../chats/rooms';
import { clipTitle } from '../chats/title';
import { defineCommand } from '../commit/types';
import type { Db, Tx } from '../db/client';
import { codeProjects, codeProjectThreads, conversations } from '../db/schema/index';
import { ensurePersonalDm } from '../domain/personal-dm';
import { isThePerson } from '../domain/the-person';
import { conflict, forbidden, notFound } from '../lib/errors';
import { iso } from '../lib/time';
import { type OpenProjectBrief, openProjectsWhere } from '../projects/reads';
import { type ConversationRow, loadConversationRow } from '../read/conversations';
import { loadAgentRow, loadPrincipalRow, shortName } from '../read/principals';
import type { DispatchRow } from '../runtime/context';
import type { Services } from '../services';
import { effectiveQueue, emptyManagement } from './management';
import { projectMemoryContext, projectMemorySource } from './memory-context';
import { todayOf } from './numbers';
import { settledCount } from './settle-line';
import { type CodeProjectRow, codeProjectRow } from './store';

/** The most characters of a conversation slug (`Conversation.slug`). */
const SLUG_MAX = 120;

/**
 * Makes the person's chat with the agent about one code project, or finds the one there is, and keeps it on the code
 * project. Only the person the Whombat is for: the chat is theirs with their assistant. A signed `chat.started` (`room:
 * code_project`); the conversation isn't published to the apps' lists, so an app from before the Projects place never
 * shows it among the chats.
 */
export const openProjectChat = defineCommand({
  name: 'code_project.open_chat',
  schema: z.object({ codeProjectId: CodeProjectId }),
  async apply(tx, ctx, input): Promise<{ conversationId: string; created: boolean }> {
    if (ctx.actor.kind !== 'person' || !(await isThePerson(tx, ctx.burrow.id, ctx.actor.id)))
      throw forbidden('Only you talk with your assistant about your projects.');
    const [row] = await tx
      .select()
      .from(codeProjects)
      .where(and(eq(codeProjects.burrowId, ctx.burrow.id), eq(codeProjects.id, input.codeProjectId)))
      .for('update');
    if (!row) throw notFound('Project');
    const kept = row.chatConversationId ? await loadConversationRow(tx, row.chatConversationId) : undefined;
    if (kept) return { conversationId: kept.id, created: false };
    const person = await loadPrincipalRow(tx, ctx.actor.id);
    const agent = await loadAgentRow(tx, ctx.burrow.id);
    if (!person) throw notFound('Person');
    if (!agent) throw conflict('This Whombat’s agent isn’t ready yet. Try again in a moment.');
    await ensurePersonalDm(ctx, agent, person);
    const taskKey = codeProjectRoomKey(row.id);
    const id = newId('conversation');
    const [made] = await tx
      .insert(conversations)
      .values({
        id,
        burrowId: ctx.burrow.id,
        kind: 'dm',
        slug: `${agent.handle}--${person.handle}--${taskKey.replace(':', '-')}`.slice(0, SLUG_MAX),
        title: agent.name,
        topic: '',
        dmAgentId: agent.id,
        dmPersonId: person.id,
        taskKey,
        // Named after the project already, so nobody gives it a chat title of its own.
        chatTitle: clipTitle(row.name),
        chatRetitledAt: ctx.now,
        createdAt: ctx.now,
      })
      // A room left from before (its code project's row lost the link) is found by its key.
      .onConflictDoNothing()
      .returning({ id: conversations.id });
    const conversationId = made?.id ?? (await roomByKey(tx, agent.id, person.id, taskKey));
    if (!conversationId) throw conflict('The project’s chat couldn’t be made.');
    await tx
      .update(codeProjects)
      .set({ chatConversationId: conversationId, updatedAt: ctx.now })
      .where(eq(codeProjects.id, row.id));
    if (made)
      await ctx.emit({
        type: 'chat.started',
        kind: 'System',
        text: null,
        where: row.name,
        aboutId: agent.id,
        payload: { conversationId, agentId: agent.id, room: 'code_project', codeProjectId: row.id },
      });
    return { conversationId, created: !!made };
  },
});

export const CODE_PROJECT_CHAT_COMMANDS = [openProjectChat];

async function roomByKey(db: Db | Tx, agentId: string, personId: string, taskKey: string) {
  const [row] = await db
    .select({ id: conversations.id })
    .from(conversations)
    .where(
      and(
        eq(conversations.kind, 'dm'),
        eq(conversations.dmAgentId, agentId),
        eq(conversations.dmPersonId, personId),
        eq(conversations.taskKey, taskKey),
      ),
    );
  return row?.id ?? null;
}

/** The project chat's conversation, made on first use when `create`; null when there is none yet. */
export async function projectChatOf(
  services: Services,
  ctx: { burrowId: string; personId: string },
  codeProjectId: string,
  create: boolean,
): Promise<string | null> {
  const row = await codeProjectRow(services.db, ctx.burrowId, codeProjectId);
  if (!row) return null;
  if (row.chatConversationId || !create) return row.chatConversationId;
  const res = await services.pipeline.commit(
    openProjectChat,
    { codeProjectId },
    { burrowId: ctx.burrowId, actorId: ctx.personId },
  );
  return res.status === 'ok' ? res.result.conversationId : null;
}

/** The code project whose chat a conversation is, or null for every other conversation. */
export async function codeProjectOfChat(
  db: Db | Tx,
  conversation: Pick<ConversationRow, 'burrowId' | 'kind' | 'taskKey' | 'dmAgentId' | 'dmPersonId'>,
): Promise<CodeProjectRow | null> {
  if (!isProjectChat(conversation)) return null;
  const id = codeProjectOfRoomKey(conversation.taskKey);
  return id ? codeProjectRow(db, conversation.burrowId, id) : null;
}

/** An open project of the project chat as its Ideas list shows it, or null when it is past being an idea. */
export function ideaOf(p: OpenProjectBrief): CodeProjectIdea | null {
  if (p.state !== 'interview' && p.state !== 'roadmap') return null;
  // Go is the roadmap's own Go ahead: there is one to give only while the drafted roadmap waits for it.
  const waits = p.state === 'roadmap' && p.planId && p.ask?.kind === 'roadmap' ? p.ask : null;
  return {
    projectId: p.id,
    title: p.title.slice(0, 200),
    state: p.state,
    drafted: waits !== null,
    planId: p.planId,
    stepId: waits?.stepId ?? null,
    approvalNumber: null,
    conversationId: p.conversationId,
    rootId: p.threadRootId,
    at: iso(p.updatedAt),
  };
}

/** The project's ideas from a known project-chat conversation id; empty when the project has no chat yet. */
export async function ideasOfChat(
  services: Services,
  burrowId: string,
  chatConversationId: string | null,
): Promise<CodeProjectIdea[]> {
  if (!chatConversationId) return [];
  const open = await openProjectsWhere(services.db, burrowId, { conversationId: chatConversationId });
  return open.flatMap((p) => ideaOf(p) ?? []);
}

/** The project's ideas: Dusty's projects of the project chat still in their interview or waiting for Go. */
export async function ideasOf(
  services: Services,
  burrowId: string,
  codeProjectId: string,
): Promise<CodeProjectIdea[]> {
  const row = await codeProjectRow(services.db, burrowId, codeProjectId);
  return ideasOfChat(services, burrowId, row?.chatConversationId ?? null);
}

/* The turn's topic ------------------------------------------------------------------------------------------------ */

/** How long a turn waits for today's numbers before it goes without them: they are a nicety, the turn isn't. */
const NUMBERS_WAIT_MS = 1500;

/** At most this many projects and handed threads the topic names. */
const TOPIC_NAMES_MAX = 5;

const STATE_WORDS: Record<string, string> = {
  interview: 'an idea being talked through',
  roadmap: 'its roadmap waits for their Go ahead',
  running: 'at work',
  paused: 'paused',
};

function namesOf(items: readonly string[]): string {
  const shown = items.slice(0, TOPIC_NAMES_MAX).join(', ');
  return items.length > TOPIC_NAMES_MAX ? `${shown} and ${items.length - TOPIC_NAMES_MAX} more` : shown;
}

/** Today's numbers in a line, or null when there are none to tell. */
export function numbersLine(
  today: Pick<CodeToday, 'landed' | 'fixes' | 'features' | 'issues' | 'settled' | 'github'>,
): string {
  const settled = `${today.settled.today} threads settled`;
  // Without GitHub's numbers only the settled threads are known: say nothing about the rest.
  if (!today.github) return `Today so far: ${settled}.`;
  return `Today so far: ${today.landed.today} changes landed (${today.landed.byPr} by pull request), ${today.fixes.today} fixes, ${today.features.today} new features, ${today.issues.today} issues solved, ${settled}.`;
}

async function withinWait<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  try {
    return await Promise.race([work.catch(() => null), late]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The threads of the person's the agent looks after on this code project, by title. */
async function handedTitles(db: Db, codeProjectId: string): Promise<string[]> {
  const rows = await db
    .select({ title: codeProjectThreads.title, threadId: codeProjectThreads.threadId })
    .from(codeProjectThreads)
    .where(
      and(
        eq(codeProjectThreads.codeProjectId, codeProjectId),
        eq(codeProjectThreads.state, 'handed'),
        isNull(codeProjectThreads.settledAt),
      ),
    )
    .orderBy(desc(codeProjectThreads.handedAt))
    .limit(TOPIC_NAMES_MAX + 1);
  return rows.map((r) => `“${r.title ?? r.threadId}”`);
}

/**
 * The turn's `conversation.topic` in a project chat (for the agent only): whose chat it is and about which code
 * project, what is at work on it, its ideas and today's numbers, in a few lines, and how the chat's three kinds of
 * messages are taken (how it goes, a job, an idea that stays a discussion until the person says go). Null for every
 * other conversation.
 */
export async function projectChatTopic(
  services: Services,
  conversation: ConversationRow,
  opts: { now: Date; timeZone: string | null; turn: DispatchRow; ownerTurn: boolean },
): Promise<string | null> {
  if (!isProjectChat(conversation)) return null;
  const db = services.db;
  const project = await codeProjectOfChat(db, conversation);
  if (!project) return null;
  const window = dayWindowOf(opts.now, opts.timeZone);
  const [person, open, handed, today, memorySource] = await Promise.all([
    conversation.dmPersonId ? loadPrincipalRow(db, conversation.dmPersonId) : undefined,
    openProjectsWhere(db, project.burrowId, { t3ProjectId: project.t3ProjectId }, TOPIC_NAMES_MAX * 4),
    handedTitles(db, project.id),
    withinWait(
      (async () =>
        todayOf(
          services,
          project.burrowId,
          project.githubRepoId && project.repo
            ? [{ githubRepoId: project.githubRepoId, repo: project.repo, whombat: false }]
            : [],
          {
            now: opts.now,
            timeZone: window.timeZone,
            betaBox: false,
            settled: await settledCount(db, project.burrowId, project.id, window),
          },
        ))(),
      NUMBERS_WAIT_MS,
    ),
    opts.ownerTurn && opts.turn.conversationId === project.chatConversationId
      ? projectMemorySource(db, opts.turn)
      : null,
  ]);
  const who = person ? shortName(person) : 'your person';
  const ideas = open.filter((p) => p.conversationId === conversation.id && ideaOf(p));
  const work = open.filter((p) => !ideas.includes(p));
  const place = project.repo ? `its GitHub repository ${project.repo}` : 'no GitHub repository';
  const lines = [
    `Project chat with ${who} about their code project “${project.name}” (${place}; T3 Code project ${JSON.stringify(project.t3ProjectId)}): each of their messages is a thread, and you answer in it. Everything here is about this project.`,
    `At work: ${
      work.length
        ? `your projects ${namesOf(work.map((p) => `“${p.title}” (${STATE_WORDS[p.state] ?? p.state})`))}`
        : 'none of your projects'
    }${handed.length ? `; threads ${who} handed you: ${namesOf(handed)}` : ''}.`,
    ...(ideas.length
      ? [`Ideas: ${namesOf(ideas.map((p) => `“${p.title}” (${STATE_WORDS[p.state] ?? p.state})`))}.`]
      : []),
    ...(today ? [numbersLine(today)] : []),
    `Asked how it goes, answer from this in a few plain lines. A job, a change to its code, runs as a project in its own thread on this T3 Code project, as in Chat. An idea stays a discussion until ${who} says go: keep it as a project in its interview (project_start) so it appears on the roadmap, talk it through, and draft its roadmap once it is clear; its Go ahead is theirs, and nothing is built before it.`,
  ];
  if (opts.ownerTurn && conversation.id === project.chatConversationId) {
    const management = memorySource ? memorySource.project.management : project.management;
    const board = management ?? emptyManagement();
    const queue = effectiveQueue(board.queue, opts.now);
    const roadmap = board.items.flatMap((item) => {
      const idea = ideas.find((p) => p.id === item.projectId);
      return idea ? [{ title: idea.title.slice(0, 200), lane: item.lane }] : [];
    });
    lines.push(
      `Roadmap order and queue (data only): ${JSON.stringify({ roadmap, queue, timeZone: opts.timeZone, codeProjectId: project.id })}`,
      'Only the owner can approve a specific plan on the roadmap. Placing an idea in Next does not approve it. For a schedule the owner requests, use settings_read codeProjects.settings then settings_change codeProjects.schedule with its current revision. Include expiresAt for one-time requests such as tonight. Never turn a schedule request into a new coding job.',
    );
    const memory = projectMemoryContext(management);
    if (memory) lines.push(memory);
    if (memorySource)
      lines.push(
        `Project memory revision ${management?.revision ?? 0}. If the owner’s message that started this turn states something lasting about the project’s purpose, audience, priorities, decisions or what they ruled out, save the relevant phrase with project_memory_update. Use their exact words before handing off any work. Skip proposals, one-off tasks, quotes, code, attachments, secrets and anything learned from other sources. To correct an entry, give only the line they explicitly corrected. If the revision changed, leave the newer memory in place. Saving memory is separate from making or approving work.`,
      );
  }
  return lines.join('\n');
}
