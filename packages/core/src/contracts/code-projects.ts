/**
 * The Projects place (Whombat docs/decisions/archive/projects-place.md): every code project with today's numbers, one code
 * project's page, the list behind each tile, handing a thread to Dusty and taking it back, answering a handed thread,
 * settling quiet threads, the project chat, and the project's own settings. Session ops too (`codeProjects.*`); a
 * Whombat without them answers `unknown_op`, and the apps then show no Projects place.
 */
import { z } from 'zod';
import {
  CodeBetaChange,
  CodeChange,
  CodeIssue,
  CodeProjectAsk,
  CodeProjectDone,
  CodeProjectIdea,
  CodeProjectRef,
  CodeProjectSummary,
  CodeProjectWork,
  CodeSettled,
  CodeSettleLine,
  CodeT3State,
  CodeTile,
  CodeToday,
  ProjectSoftwareOverrides,
  T3ThreadId,
} from '../domain/code-projects.js';
import { CouncilProviderOption, CouncilSeatSetup } from '../domain/council.js';
import { NeedsYouItem } from '../domain/home.js';
import {
  ManageProjectBody,
  ProjectBoard,
  ProjectBriefing,
  ProjectHealth,
  ProjectMorning,
  ProjectQueue,
} from '../domain/project-management.js';
import { SoftwareSetupSaved } from '../domain/software.js';
import { CodeProjectId, ConversationId, EventId } from '../ids.js';
import { BurrowParam, endpoint } from './endpoint.js';
import { SoftwareModelPlace } from './software.js';

const B = z.object({ burrow: BurrowParam });
const P = B.extend({ codeProjectId: CodeProjectId });

/** All projects: Dusty's line, today's numbers for all of them (each repository once), a card each, the settle line. */
export const CodeProjectsResponse = z.object({
  /** Software development is on: the place shows only then. */
  on: z.boolean(),
  morning: ProjectMorning.optional(),
  briefingAvailable: z.boolean().optional(),
  t3: CodeT3State,
  /** Dusty's one line over everything; null: nothing to say. */
  line: z.string().max(400).nullable(),
  today: CodeToday,
  /** Busy projects first, then calm ones by their last activity. */
  projects: z.array(CodeProjectSummary).max(100),
  settle: CodeSettleLine,
});
export type CodeProjectsResponse = z.infer<typeof CodeProjectsResponse>;

/** One code project's page. */
export const CodeProjectResponse = z.object({
  t3: CodeT3State,
  project: CodeProjectRef,
  /** Dusty's status line; null: nothing to say. */
  line: z.string().max(400).nullable(),
  today: CodeToday,
  needsYou: z.object({
    /** The person's Inbox items of Dusty's work and of the project chat, answered as in Inbox. */
    inbox: z.array(NeedsYouItem).max(40),
    /** What handed threads and the person's own threads wait on. */
    asks: z.array(CodeProjectAsk).max(40),
  }),
  work: CodeProjectWork,
  health: ProjectHealth.optional(),
  board: ProjectBoard.optional(),
  ideas: z.array(CodeProjectIdea).max(40),
  done: z.array(CodeProjectDone).max(60),
  settle: CodeSettleLine,
  /** The project chat; null until its first message. */
  chat: z.object({ conversationId: ConversationId.nullable() }),
  /** Dusty looks after the person's own threads on this Whombat (takes each after two quiet hours). */
  ownThreads: z.boolean(),
  /** The project has choices of its own over Settings → Software development. */
  ownSettings: z.boolean(),
});
export type CodeProjectResponse = z.infer<typeof CodeProjectResponse>;

export const CodeTileQuery = z.object({
  /** One code project; absent: every code project (each repository once). */
  codeProjectId: CodeProjectId.optional(),
  range: z.enum(['today', 'week']).default('today'),
});
export type CodeTileQuery = z.input<typeof CodeTileQuery>;

/** The list behind a tile: changes for Landed, Fixes and New features; issues; the Beta list; settled threads. */
export const CodeTileResponse = z.object({
  tile: CodeTile,
  range: z.enum(['today', 'week']),
  changes: z.array(CodeChange).max(500).optional(),
  issues: z.array(CodeIssue).max(500).optional(),
  beta: z.array(CodeBetaChange).max(500).optional(),
  settled: z.array(CodeSettled).max(500).optional(),
});
export type CodeTileResponse = z.infer<typeof CodeTileResponse>;

/** Hand a thread of this code project to Dusty (`handed: true`), or take it back. */
export const HandThreadBody = z.strictObject({ threadId: T3ThreadId, handed: z.boolean() });
export type HandThreadBody = z.infer<typeof HandThreadBody>;

/** The person's answer to what a handed thread waits on: one of its options, or their own words, passed on unchanged. */
export const AnswerThreadBody = z
  .strictObject({
    threadId: T3ThreadId,
    option: z.string().trim().min(1).max(200).optional(),
    words: z.string().trim().min(1).max(4000).optional(),
  })
  .refine((b) => (b.option === undefined) !== (b.words === undefined), 'Either an option or words.');
export type AnswerThreadBody = z.infer<typeof AnswerThreadBody>;

/** Settle quiet threads the person picked. */
export const SettleThreadsBody = z.strictObject({
  threads: z
    .array(z.object({ threadId: T3ThreadId, codeProjectId: CodeProjectId.nullable() }))
    .min(1)
    .max(50),
});
export type SettleThreadsBody = z.infer<typeof SettleThreadsBody>;

export const SettleThreadsResponse = z.object({
  settled: z.array(T3ThreadId),
  /** Threads it didn't settle, with why in a sentence. */
  refused: z.array(z.object({ threadId: T3ThreadId, why: z.string().max(400) })),
});
export type SettleThreadsResponse = z.infer<typeof SettleThreadsResponse>;

export const CodeProjectChatResponse = z.object({ conversationId: ConversationId });
export type CodeProjectChatResponse = z.infer<typeof CodeProjectChatResponse>;

/** A code project's settings page: its own choices, and what Settings has for the rest. */
export const CodeProjectSettingsResponse = z.object({
  project: CodeProjectRef,
  ownThreads: z.boolean(),
  overrides: ProjectSoftwareOverrides,
  schedule: z.object({ revision: z.number().int().nonnegative(), queue: ProjectQueue }).optional(),
  /** Settings → Software development, which everything not set here follows. */
  setup: SoftwareSetupSaved,
  /** What T3 Code can run now; null when it can't be asked. */
  options: z.array(CouncilProviderOption).nullable(),
  t3: CodeT3State,
  /** The project's own models T3 Code can't run now (jobs take Default for them), as places in `overrides`. */
  missing: z.array(SoftwareModelPlace).optional(),
  /** Who T3 Code's own council sits now, for a council that leaves the members to T3 Code; empty when not known. */
  council: z.array(CouncilSeatSetup).optional(),
});
export type CodeProjectSettingsResponse = z.infer<typeof CodeProjectSettingsResponse>;

export const SaveCodeProjectSettingsBody = z.strictObject({
  ownThreads: z.boolean().optional(),
  overrides: ProjectSoftwareOverrides.optional(),
  /**
   * The settings as the change was asked about (an assistant's card): when they changed since, nothing is saved and the
   * answer is 409. The page leaves it out.
   */
  expectedHash: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
});
export type SaveCodeProjectSettingsBody = z.input<typeof SaveCodeProjectSettingsBody>;

/** Star a project, so All projects always shows it, or take the star off. */
export const FavoriteCodeProjectBody = z.strictObject({ favorite: z.boolean() });
export type FavoriteCodeProjectBody = z.infer<typeof FavoriteCodeProjectBody>;

export const codeProjectEndpoints = {
  list: endpoint({
    id: 'codeProjects.list',
    method: 'GET',
    path: '/burrows/:burrow/code-projects',
    summary:
      'All projects: every T3 Code project with what is at work, what needs the person and today’s numbers, Dusty’s line, and the threads Dusty settled or left quiet.',
    params: B,
    response: CodeProjectsResponse,
  }),
  get: endpoint({
    id: 'codeProjects.get',
    method: 'GET',
    path: '/burrows/:burrow/code-projects/:codeProjectId',
    summary:
      'One project: today’s numbers, what needs the person, the work at hand by who started it, ideas, what was done today, the settle line and its chat.',
    params: P,
    response: CodeProjectResponse,
  }),
  tile: endpoint({
    id: 'codeProjects.tile',
    method: 'GET',
    path: '/burrows/:burrow/code-projects/tiles/:tile',
    summary: 'The list behind one of today’s numbers, for one project or all of them, today or this week.',
    params: B.extend({ tile: CodeTile }),
    query: CodeTileQuery,
    response: CodeTileResponse,
  }),
  hand: endpoint({
    id: 'codeProjects.hand',
    method: 'POST',
    path: '/burrows/:burrow/code-projects/:codeProjectId/hand',
    summary:
      'Hand one of the person’s own T3 Code threads to Dusty, or take it back. Dusty acts on a thread only while it is handed.',
    params: P,
    body: HandThreadBody,
    response: z.object({ ok: z.literal(true), eventId: EventId.nullable() }),
  }),
  answer: endpoint({
    id: 'codeProjects.answer',
    method: 'POST',
    path: '/burrows/:burrow/code-projects/:codeProjectId/answer',
    summary:
      'Answer what a handed thread waits on: one of its own options, or the person’s words passed on unchanged. 409 when the thread no longer waits on it.',
    params: P,
    body: AnswerThreadBody,
    response: z.object({ ok: z.literal(true) }),
  }),
  settle: endpoint({
    id: 'codeProjects.settle',
    method: 'POST',
    path: '/burrows/:burrow/code-projects/settle',
    summary:
      'Settle quiet T3 Code threads the person picked. A thread still at work or waiting for something is left, with why.',
    params: B,
    body: SettleThreadsBody,
    response: SettleThreadsResponse,
  }),
  morning: endpoint({
    id: 'codeProjects.morning',
    method: 'PUT',
    path: '/burrows/:burrow/code-projects/morning',
    summary: 'Choose whether and when to receive a daily Projects briefing in private Chat.',
    params: B,
    body: ProjectMorning,
    response: ProjectMorning,
  }),
  visit: endpoint({
    id: 'codeProjects.visit',
    method: 'POST',
    path: '/burrows/:burrow/code-projects/visit',
    summary: 'Open Projects and see what changed since the previous visit.',
    params: B,
    body: z.strictObject({}),
    response: ProjectBriefing,
  }),
  schedule: endpoint({
    id: 'codeProjects.schedule',
    method: 'PUT',
    path: '/burrows/:burrow/code-projects/:codeProjectId/schedule',
    summary:
      'Schedule only plans the owner explicitly queued. Use the current revision from codeProjects.settings.',
    params: P,
    body: z.strictObject({ revision: z.number().int().nonnegative(), queue: ProjectQueue }),
    response: z.object({ ok: z.literal(true) }),
  }),
  manage: endpoint({
    id: 'codeProjects.manage',
    method: 'POST',
    path: '/burrows/:burrow/code-projects/:codeProjectId/manage',
    summary: 'Edit a goal, memory or prerequisites, order ideas or approve a specific plan for the queue.',
    params: P,
    body: ManageProjectBody,
    response: z.object({ ok: z.literal(true) }),
  }),
  favorite: endpoint({
    id: 'codeProjects.favorite',
    method: 'PUT',
    path: '/burrows/:burrow/code-projects/:codeProjectId/favorite',
    summary:
      'Star a project so All projects always shows it and never folds it with the quiet ones, or take the star off.',
    params: P,
    body: FavoriteCodeProjectBody,
    response: z.object({ ok: z.literal(true), favorite: z.boolean() }),
  }),
  chat: endpoint({
    id: 'codeProjects.chat',
    method: 'POST',
    path: '/burrows/:burrow/code-projects/:codeProjectId/chat',
    summary: 'The project’s chat with Dusty, made on first use: one per project.',
    params: P,
    body: z.strictObject({}),
    response: CodeProjectChatResponse,
  }),
  settings: endpoint({
    id: 'codeProjects.settings',
    method: 'GET',
    path: '/burrows/:burrow/code-projects/:codeProjectId/settings',
    summary:
      'A project’s own settings: whether Dusty looks after the person’s own threads, and the models, council and finish line it uses over Settings → Software development.',
    params: P,
    response: CodeProjectSettingsResponse,
  }),
  saveSettings: endpoint({
    id: 'codeProjects.saveSettings',
    method: 'PUT',
    path: '/burrows/:burrow/code-projects/:codeProjectId/settings',
    summary:
      'Keep a project’s own settings (key burrow.manage). A choice left out follows Settings → Software development. Signs `code_project.settings_changed` (System).',
    params: P,
    body: SaveCodeProjectSettingsBody,
    response: CodeProjectSettingsResponse,
  }),
} as const;
