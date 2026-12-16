/**
 * The Projects place in fixture mode (option `codeProjects`, `VITE_FIXTURE_CODE_PROJECTS=1` or the visual suite's
 * `whombat:fixture-code-projects`; Whombat docs/decisions/projects-place.md). Off by default, so every other screen
 * stays as drawn. With it software development is on and Mara has six T3 Code projects:
 *
 * - Whombat (Whombat's own repository on a Beta Whombat, so Beta shows): the assistant building the Projects screen,
 *   “make chat open faster” handed to it and waiting on GitHub's checks with a question for Mara, her own “fix android
 *   double push” asking her something with a review thread under it, a job from Chat, two ideas (one with its plan
 *   drafted), what landed and reached Beta today (Beta 30 to 90 minutes after landing), the settle log and two quiet
 *   threads, and its project chat;
 * - Fusebox, the assistant's checkout project with a question in Mara's Inbox; Acme Desk, Mara's own thread whose plan
 *   waits for her go-ahead; and three calm ones (Website; Shop, quiet for days, which All projects folds; and Notes,
 *   as quiet but starred, so it stays in view).
 *
 * Whombat also has a roadmap (its ideas in Next, Later and put aside, the overnight queue, what the weekly note waits
 * for), its goal four days out, two things worth a look, what shipped over the last days and what the assistant keeps
 * in mind; Fusebox has none, as on a Whombat from before the roadmap, but its goal's date has passed. Each project says
 * how it is doing and why. The morning briefing is off at 08:00. Opening All projects tells what changed since the
 * visit the night before.
 *
 * Handing over, taking back, answering, settling, Pause and Carry on, Go, a star, the project's settings, the morning
 * briefing and every change to the roadmap, the queue, the goal, what an idea waits for and the notes change the world
 * in memory as the server does. Times count back from when the world was made, so they are mostly earlier today.
 *
 * i18n-ignore-file: the fixture world's own story, like packages/fixtures.
 */
import type {
  Bootstrap,
  CodeBetaChange,
  CodeChange,
  CodeChatWork,
  CodeDustyDid,
  CodeIssue,
  CodeProjectAsk,
  CodeProjectDone,
  CodeProjectIdea,
  CodeProjectRef,
  CodeProjectSummary,
  CodeQuietThread,
  CodeSettled,
  CodeSettleLine,
  CodeThreadCard,
  CodeTile,
  CodeToday,
  CodeWorkPeek,
  ConversationDetail,
  ManageProjectBody,
  Message,
  NeedsYouItem,
  ProjectBoard,
  ProjectBriefing,
  ProjectGoal,
  ProjectHealth,
  ProjectMorning,
  ProjectSoftwareOverrides,
  ProjectWork,
  SoftwareSetup,
} from '@whombat/core';
import { codeProjectHref } from '@whombat/core';
import type {
  CodeProjectResponse,
  CodeProjectSettingsResponse,
  CodeProjectsResponse,
  CodeTileResponse,
  ConversationHandoffs,
  SaveCodeProjectSettingsBody,
} from '@whombat/core/contracts';
import { burrow, deployApproval, mara } from '@whombat/fixtures';
import { COUNCIL_PROVIDER_OPTIONS } from './councilSetupFixtures';
import { ASSISTANT_NAME, DEFAULT_CHAT_ID, WHOMBAT_ID } from './oneFixtures';

/** The visual suite's switch (`localStorage`), as `whombat:fixture-code` is Chat's software work. */
export const CODE_PROJECTS_FIXTURE_KEY = 'whombat:fixture-code-projects';

/** Whether the Projects place is seeded: the option, else `VITE_FIXTURE_CODE_PROJECTS=1` or the visual suite's key. */
export function codeProjectsSeeded(option: boolean | undefined): boolean {
  if (option !== undefined) return option;
  if (import.meta.env.VITE_FIXTURE_CODE_PROJECTS === '1') return true;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(CODE_PROJECTS_FIXTURE_KEY) === '1';
  } catch {
    return false;
  }
}

const API = '/api/v1';
const TZ = 'Europe/Amsterdam';
const T3 = 'http://thetitan:3773/env-1';
const GH = 'https://github.com/example';

export const CP_WHOMBAT = 'cdp_whombat';
export const CP_FUSEBOX = 'cdp_fusebox';
export const CP_DESK = 'cdp_desk';
/** The Whombat project's chat with the assistant. */
export const CP_WHOMBAT_CHAT = 'cnv_cp-whombat';
const CP_FUSEBOX_CHAT = 'cnv_cp-fusebox';
/** The idea whose plan is drafted: its roadmap's approval. */
export const CP_IDEA_APPROVAL = 4120;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const problem = (code: string, message: string, status: number) => json({ error: { code, message } }, status);

async function body<T>(req: Request): Promise<T> {
  try {
    return (await req.json()) as T;
  } catch {
    return {} as T;
  }
}

/** The day in the fixture world's time zone (`2026-12-15`). */
function dayOf(ms: number): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ms);
}

function ref(
  id: string,
  t3ProjectId: string,
  name: string,
  repo: string | null,
  extra: Partial<CodeProjectRef> = {},
): CodeProjectRef {
  return {
    id: id as CodeProjectRef['id'],
    t3ProjectId,
    name,
    repo,
    beta: false,
    url: `${T3}/projects/${t3ProjectId}`,
    alsoIn: [],
    favorite: false,
    ...extra,
  };
}

interface ProjectState {
  ref: CodeProjectRef;
  line: string | null;
  /** Dusty's one line on its card when nothing is at work. */
  calm: string | null;
  today: CodeToday;
  inbox: NeedsYouItem[];
  asks: CodeProjectAsk[];
  dusty: ProjectWork[];
  threads: CodeThreadCard[];
  ownMore: number;
  chatWork: CodeChatWork[];
  ideas: CodeProjectIdea[];
  done: CodeProjectDone[];
  settle: CodeSettleLine;
  chat: string | null;
  ownThreads: boolean;
  overrides: ProjectSoftwareOverrides;
  lastAt: string | null;
  /** The roadmap, queue, goal and notes; absent: a Whombat from before them. */
  board?: ProjectBoard;
  /** The goal of a project without a board (its board holds it otherwise); absent: a Whombat from before goals. */
  goal?: ProjectGoal | null;
  /** How it is doing and why; absent: a Whombat that doesn't say. */
  health?: ProjectHealth;
}

const opus = {
  provider: 'claudeAgent',
  model: 'claude-opus-5-5',
  providerName: 'Claude',
  modelLabel: 'Claude Opus 5.5',
};
const sonnet = {
  provider: 'claudeAgent',
  model: 'claude-sonnet-5-5',
  providerName: 'Claude',
  modelLabel: 'Claude Sonnet 5.5',
};
const sol = { provider: 'codex', model: 'gpt-6.2-sol', providerName: 'Codex', modelLabel: 'GPT 6.2 Sol' };
const muse = {
  provider: 'muse',
  model: 'muse-wonder-full-1.0',
  providerName: 'Muse',
  modelLabel: 'Muse Wonder Full 1.0',
};

/** Settings → Software development as `softwareFixtures.ts` keeps it. */
function settingsSetup(): SoftwareSetup & { updatedAt: string | null } {
  return {
    kinds: {
      design: {
        builder: { ...opus, effort: 'xhigh' },
        reviewers: [{ ...sol, effort: 'high' }],
        mustAgree: true,
        fallback: null,
      },
      bugfix: {
        builder: { ...sol, effort: 'xhigh' },
        reviewers: [{ ...opus, effort: 'high' }],
        mustAgree: false,
        fallback: { ...opus, effort: 'high' },
      },
    },
    council: { seats: [], rounds: 4, target: null },
    rules: {
      pullFirst: true,
      fullAccess: true,
      finishLines: [{ repo: 'example/whombat', finishLine: 'beta' }],
    },
    updatedAt: '2026-09-22T09:00:00.000Z',
  };
}

const NO_OVERRIDES: ProjectSoftwareOverrides = { kinds: {}, council: null, finishLine: null };

export interface CodeProjectsFixtures {
  handle(req: Request): Promise<Response | null>;
  decorate(req: Request, response: Response): Promise<Response>;
}

export function createCodeProjectsFixtures(options: { now?: () => number } = {}): CodeProjectsFixtures {
  const clock = options.now ?? (() => Date.now());
  const made = clock();
  const ago = (minutes: number) => new Date(made - minutes * 60_000).toISOString();
  const day = dayOf(made);
  /** A calendar day `n` days from the world's today. */
  const dayFrom = (n: number) => dayOf(made + n * 86_400_000);
  let seq = 0;

  const count = (today: number, week: number) => ({ today, week });
  const quietToday = (over: Partial<CodeToday> = {}): CodeToday => ({
    day,
    timeZone: TZ,
    landed: { today: 0, week: 0, byPr: 0 },
    fixes: count(0, 0),
    features: count(0, 0),
    pending: 0,
    issues: count(0, 0),
    beta: null,
    settled: count(0, 0),
    github: true,
    asOf: ago(4),
    ...over,
  });
  const noSettle = (): CodeSettleLine => ({ today: 0, log: [], quiet: [], listOnly: false });

  /* Whombat ---------------------------------------------------------------------------------------------------- */

  const whombatRef = ref(CP_WHOMBAT, 'prj_whombat', 'Whombat', 'example/whombat', { beta: true });
  const projectsWork: ProjectWork = {
    id: 'cpw_projects-screen',
    conversationId: CP_WHOMBAT_CHAT as ProjectWork['conversationId'],
    rootId: 'msg_cp-w-start' as ProjectWork['rootId'],
    agentId: WHOMBAT_ID as ProjectWork['agentId'],
    title: 'Projects screen with Neo',
    state: 'running',
    needsYou: false,
    live: true,
    steps: 3,
    done: 0,
    step: { n: 1, title: 'The Projects screen on the web' },
    label: 'Frontend · Being built',
    waiting: null,
    activity: 'Building the web screen',
    activityAt: ago(2),
    thread: {
      kind: 'lead',
      title: 'Neo - Projects screen',
      url: `${T3}/threads/t3t_projects-screen`,
      program: 'Muse · muse-wonder-full-1.0',
      since: ago(72),
    },
    phase: 'building',
    tasks: [
      { text: 'Read how projects and threads work today', state: 'done' },
      { text: 'Give the server a list of projects', state: 'done' },
      { text: 'Draw the Projects screen on the web', state: 'now' },
      { text: 'Neo’s chat beside the work', state: 'next' },
      { text: 'Phone screens', state: 'next' },
      { text: 'Words in English and Dutch', state: 'next' },
    ] as ProjectWork['tasks'],
    helpers: [
      { title: 'Checking the Dutch words', kind: 'subagent', state: 'working', since: ago(6) },
      { title: 'pnpm exec vitest run', kind: 'shell', state: 'working', since: ago(1) },
    ],
    checks: [],
    next: { n: 2, title: 'Phone screens' },
    planId: 'pln_cp-projects' as ProjectWork['planId'],
    pausedAt: null,
    phaseAt: null,
    control: 'pause',
    beside: [],
    status: 'Being built',
  };
  const chatSpeed: CodeThreadCard = {
    threadId: 't3t_chat-speed',
    title: 'make chat open faster',
    url: `${T3}/threads/t3t_chat-speed`,
    origin: 'person',
    state: 'handed',
    status: 'waiting',
    stage: 'checks',
    activity: 'Waiting for GitHub’s checks on its pull request',
    activityAt: ago(9),
    program: 'Claude · claude-opus-5-5',
    branch: 'chat-open-speed',
    since: ago(220),
    handedAt: ago(190),
    parentThreadId: null,
    pullRequest: { number: 231, url: `${GH}/whombat/pull/231`, state: 'open' },
  };
  const androidPush: CodeThreadCard = {
    threadId: 't3t_android-push',
    title: 'fix android double push',
    url: `${T3}/threads/t3t_android-push`,
    origin: 'person',
    state: 'shown',
    status: 'waiting',
    stage: 'building',
    activity: 'Asks whether to keep the old push key for a week',
    activityAt: ago(14),
    program: 'Codex · gpt-6.2-sol',
    branch: 'android-double-push',
    since: ago(48),
    handedAt: null,
    parentThreadId: null,
    pullRequest: null,
  };
  const androidReview: CodeThreadCard = {
    ...androidPush,
    threadId: 't3t_android-push-review',
    title: 'Review · android double push',
    url: `${T3}/threads/t3t_android-push-review`,
    origin: 'other_agent',
    status: 'working',
    activity: 'Reading the change',
    activityAt: ago(3),
    program: 'Claude · claude-opus-5-5',
    since: ago(11),
    parentThreadId: androidPush.threadId,
  };
  const backupJob: CodeChatWork = {
    kind: 'handoff',
    title: 'The backup page is empty after a restore',
    conversationId: DEFAULT_CHAT_ID as CodeChatWork['conversationId'],
    rootId: 'msg_cp-backup-root' as CodeChatWork['rootId'],
    label: 'Claude Opus 5.5 is building the fix',
    stage: 'building',
    live: true,
    needsYou: false,
    since: ago(25),
  };
  // A `/code` job started in Whombat's own project chat: the assistant's work there, opened beside the page.
  const docsJob: CodeChatWork = {
    kind: 'handoff',
    title: 'Make the docs match the code',
    conversationId: CP_WHOMBAT_CHAT as CodeChatWork['conversationId'],
    rootId: 'msg_cp-w-docs' as CodeChatWork['rootId'],
    label: 'GPT 6.2 Sol is reading the docs',
    stage: 'building',
    live: true,
    needsYou: false,
    since: ago(48),
    inProject: true,
  };
  const changes: CodeChange[] = [
    change('a1c9e02', 'home apps: the safety line stays after a reload', 'fix', 'work', 96, 241),
    change(
      'b7d41f3',
      'mobile: a short last row of dashboard chips keeps them a third wide',
      'fix',
      'reading',
      118,
      null,
    ),
    change('c2e8a90', 'project display redesign', 'feature', 'work', 170, 238),
    change('d93b5c1', 'add Victron EV station', 'feature', 'labels', 265, 212),
    change('e4f0d27', 'software page back to the old design', 'other', 'reading', 310, null),
    change('f51a6b8', 'fix: android push sent twice', 'fix', 'title', 362, null),
    change('0a7c3e4', 'settle: keep the quiet hours after an update', null, null, 21, null),
  ];
  function change(
    sha: string,
    title: string,
    kind: CodeChange['kind'],
    kindFrom: CodeChange['kindFrom'],
    minutesAgo: number,
    pr: number | null,
  ): CodeChange {
    return {
      sha,
      repo: 'example/whombat',
      title,
      at: ago(minutesAgo),
      pullRequest: pr ? { number: pr, url: `${GH}/whombat/pull/${pr}` } : null,
      kind,
      kindFrom,
      url: `${GH}/whombat/commit/${sha}`,
    };
  }
  const issues: CodeIssue[] = [
    {
      number: 188,
      repo: 'example/whombat',
      title: 'Android sends a push twice',
      closedAt: ago(350),
      url: `${GH}/whombat/issues/188`,
    },
    {
      number: 201,
      repo: 'example/whombat',
      title: 'Safety line gone after a reload',
      closedAt: ago(95),
      url: `${GH}/whombat/issues/201`,
    },
    {
      number: 204,
      repo: 'example/whombat',
      title: 'Dashboard chips too narrow on a phone',
      closedAt: ago(110),
      url: `${GH}/whombat/issues/204`,
    },
    {
      number: 209,
      repo: 'example/whombat',
      title: 'Software page: bring back the old layout',
      closedAt: ago(300),
      url: `${GH}/whombat/issues/209`,
    },
  ];
  // Beta 30 to 90 minutes after each landed.
  const betas: CodeBetaChange[] = [
    {
      sha: 'a1c9e02',
      title: 'home apps: the safety line stays after a reload',
      landedAt: ago(96),
      betaAt: ago(41),
      version: '0.351.2',
      url: `${GH}/whombat/commit/a1c9e02`,
    },
    {
      sha: 'c2e8a90',
      title: 'project display redesign',
      landedAt: ago(170),
      betaAt: ago(118),
      version: '0.351.1',
      url: `${GH}/whombat/commit/c2e8a90`,
    },
    {
      sha: 'e4f0d27',
      title: 'software page back to the old design',
      landedAt: ago(310),
      betaAt: ago(262),
      version: '0.351.0',
      url: `${GH}/whombat/commit/e4f0d27`,
    },
  ];
  // Settled two hours after the last run.
  const whombatLog: CodeSettled[] = [
    settled('t3t_safety-1', 'Home apps: the safety line stays', 'merged', 'whombat', 38),
    settled('t3t_redesign-1', 'Project display redesign · step 2', 'merged', 'whombat', 96),
    settled('t3t_software-1', 'Software page back to the old design', 'merged', 'whombat', 215),
    settled('t3t_council-1', 'Council · project display', 'finished', 'whombat', 240),
  ];
  function settled(
    threadId: string,
    title: string,
    why: CodeSettled['why'],
    origin: CodeSettled['origin'],
    minutesAgo: number,
    codeProjectId: string = CP_WHOMBAT,
  ): CodeSettled {
    return {
      threadId,
      title,
      origin,
      why,
      at: ago(minutesAgo),
      codeProjectId: codeProjectId as CodeSettled['codeProjectId'],
    };
  }
  // What Dusty did on Whombat: its settles, the hand-over of “make chat open faster” and its go on since.
  const whombatDid: CodeDustyDid[] = [
    {
      kind: 'sent',
      threadId: chatSpeed.threadId,
      title: chatSpeed.title,
      codeProjectId: CP_WHOMBAT as CodeDustyDid['codeProjectId'],
      at: ago(52),
      intent: 'go_on',
    },
    ...whombatLog.map((e): CodeDustyDid => ({ kind: 'settled', ...e })),
    {
      kind: 'handed',
      threadId: chatSpeed.threadId,
      title: chatSpeed.title,
      codeProjectId: CP_WHOMBAT as CodeDustyDid['codeProjectId'],
      at: ago(190),
      how: 'person',
    },
  ];
  whombatDid.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const whombatQuiet: CodeQuietThread[] = [
    quiet('t3t_widget-font', 'try a smaller font in the widget', 'on_main', 260),
    quiet('t3t_widget-spacing', 'widget spacing', 'after_merge', 300),
  ];
  function quiet(
    threadId: string,
    title: string,
    reason: CodeQuietThread['reason'],
    minutesAgo: number,
    codeProjectId: string = CP_WHOMBAT,
  ): CodeQuietThread {
    return {
      threadId,
      title,
      url: `${T3}/threads/${threadId}`,
      origin: 'person',
      codeProjectId: codeProjectId as CodeQuietThread['codeProjectId'],
      quietSince: ago(minutesAgo),
      reason,
    };
  }

  /** What an idea can wait for in this world, and whether it is done. */
  const DEPENDENCIES: Record<string, { title: string; done: boolean }> = {
    'prj_cp-weekly': { title: 'A weekly “what shipped” note per project', done: false },
    'prj_cp-models': { title: 'Let Neo choose the model for each job', done: false },
    'prj_cp-desk-dark': { title: 'A dark look for the desk screen', done: false },
    'prj_cp-projects-screen': { title: 'Projects screen with Neo', done: false },
    'prj_cp-docs': { title: 'Make the docs match the code', done: false },
    'prj_cp-history': { title: 'Shipping history on the project page', done: true },
  };
  function dependency(projectId: string): NonNullable<ProjectBoard['items'][number]['dependencies']>[number] {
    const known = DEPENDENCIES[projectId];
    return {
      projectId: projectId as ProjectBoard['items'][number]['projectId'],
      title: known?.title ?? null,
      state: known ? (known.done ? 'done' : 'waiting') : 'unavailable',
    };
  }

  const whombat: ProjectState = {
    ref: whombatRef,
    health: { status: 'blocked', reason: 'decision' },
    line: 'Four things at work, nothing stuck. Two questions for you.',
    calm: null,
    today: quietToday({
      landed: { today: 7, week: 52, byPr: 3 },
      fixes: count(3, 27),
      features: count(2, 13),
      pending: 1,
      issues: count(4, 9),
      beta: count(3, 41),
      settled: count(18, 141),
    }),
    inbox: [],
    asks: [
      {
        id: 'ask_chat-speed',
        threadId: chatSpeed.threadId,
        threadTitle: chatSpeed.title,
        origin: 'person',
        state: 'handed',
        kind: 'question',
        text: 'Keeping the last 200 messages ready makes chats open 4× faster, but uses about 40 MB more on the box. Is that fine?',
        options: [
          { label: 'Yes', description: null },
          { label: 'Keep it lean', description: null },
        ],
        url: chatSpeed.url,
        at: ago(16),
      },
      {
        id: 'ask_android-push',
        threadId: androidPush.threadId,
        threadTitle: androidPush.title,
        origin: 'person',
        state: 'shown',
        kind: 'question',
        text: 'Keep accepting the old push key for a week, or drop it now?',
        options: [
          { label: 'Keep it a week', description: null },
          { label: 'Drop it now', description: null },
        ],
        url: androidPush.url,
        at: ago(14),
      },
    ],
    dusty: [projectsWork],
    threads: [chatSpeed, androidPush, androidReview],
    ownMore: 0,
    chatWork: [docsJob, backupJob],
    ideas: [
      {
        projectId: 'prj_cp-weekly' as CodeProjectIdea['projectId'],
        title: 'A weekly “what shipped” note per project',
        state: 'roadmap',
        drafted: true,
        planId: 'pln_cp-weekly' as CodeProjectIdea['planId'],
        stepId: 'stp_cp-weekly-1' as CodeProjectIdea['stepId'],
        approvalNumber: CP_IDEA_APPROVAL,
        conversationId: CP_WHOMBAT_CHAT as CodeProjectIdea['conversationId'],
        rootId: 'msg_cp-w-idea' as CodeProjectIdea['rootId'],
        at: ago(205),
      },
      {
        projectId: 'prj_cp-models' as CodeProjectIdea['projectId'],
        title: 'Let Neo choose the model for each job',
        state: 'interview',
        drafted: false,
        planId: null,
        stepId: null,
        approvalNumber: null,
        conversationId: CP_WHOMBAT_CHAT as CodeProjectIdea['conversationId'],
        rootId: 'msg_cp-w-idea-models' as CodeProjectIdea['rootId'],
        at: ago(30),
      },
      {
        projectId: 'prj_cp-desk-dark' as CodeProjectIdea['projectId'],
        title: 'A dark look for the desk screen',
        state: 'interview',
        drafted: false,
        planId: null,
        stepId: null,
        approvalNumber: null,
        conversationId: CP_WHOMBAT_CHAT as CodeProjectIdea['conversationId'],
        rootId: 'msg_cp-w-idea-desk' as CodeProjectIdea['rootId'],
        at: ago(2900),
      },
    ],
    done: [
      {
        at: ago(41),
        kind: 'beta',
        title: 'Home apps: the safety line stays after a reload',
        url: `${GH}/whombat/commit/a1c9e02`,
      },
      { at: ago(118), kind: 'beta', title: 'Project display redesign', url: `${GH}/whombat/commit/c2e8a90` },
      {
        at: ago(262),
        kind: 'beta',
        title: 'Software page back to the old design',
        url: `${GH}/whombat/commit/e4f0d27`,
      },
    ],
    settle: { today: 18, log: whombatLog, did: whombatDid, quiet: whombatQuiet, listOnly: false },
    chat: CP_WHOMBAT_CHAT,
    ownThreads: false,
    overrides: {
      kinds: {
        frontend: {
          builder: { ...opus, effort: 'xhigh' },
          reviewers: [
            { ...muse, effort: 'high' },
            { ...sol, effort: 'high' },
          ],
          mustAgree: true,
          fallback: { ...sonnet, effort: 'high' },
        },
        bugfix: {
          builder: { ...sol, effort: 'high' },
          reviewers: [{ ...muse, effort: 'high' }],
          mustAgree: false,
          fallback: { ...muse, effort: 'high' },
        },
      },
      council: {
        seats: [
          { ...opus, effort: 'xhigh' },
          { ...muse, effort: 'xhigh' },
          { ...sol, effort: 'xhigh' },
        ],
        rounds: 4,
        target: null,
      },
      finishLine: 'beta',
    },
    lastAt: ago(2),
    board: {
      revision: 7,
      goal: {
        outcome: 'The Projects place is ready for Beta',
        success:
          'Goals, roadmap order and the morning briefing work on the web and both phones, in English and Dutch.',
        due: dayFrom(4),
        achieved: false,
      },
      memory: {
        purpose:
          'One box at home that looks after your servers, services and accounts, with an assistant you talk to.',
        audience: 'Mara and the people she invites. Most of them aren’t developers.',
        priorities: 'Projects first, then how fast the phone app opens.',
        decisions: 'Words on screen follow the mockups exactly.',
        ruledOut: '',
      },
      queue: { enabled: true, limit: 1, startHour: 22, endHour: 6, stopOnDecision: true },
      items: [
        {
          projectId: 'prj_cp-weekly' as CodeProjectIdea['projectId'],
          lane: 'next',
          queued: false,
          // The note reads the shipping history, which is done, and the Projects screen, still being built.
          dependencies: [dependency('prj_cp-projects-screen'), dependency('prj_cp-history')],
        },
        {
          projectId: 'prj_cp-models' as CodeProjectIdea['projectId'],
          lane: 'later',
          queued: false,
          dependencies: [],
        },
        {
          projectId: 'prj_cp-desk-dark' as CodeProjectIdea['projectId'],
          lane: 'aside',
          queued: false,
          dependencies: [],
        },
      ],
      dependencyOptions: [
        { projectId: 'prj_cp-weekly', title: 'A weekly “what shipped” note per project' },
        { projectId: 'prj_cp-models', title: 'Let Neo choose the model for each job' },
        { projectId: 'prj_cp-desk-dark', title: 'A dark look for the desk screen' },
        { projectId: 'prj_cp-projects-screen', title: 'Projects screen with Neo' },
        { projectId: 'prj_cp-docs', title: 'Make the docs match the code' },
      ] as NonNullable<ProjectBoard['dependencyOptions']>,
      signals: [
        { kind: 'overlap', titles: ['make chat open faster', 'The backup page is empty after a restore'] },
        { kind: 'stalled', titles: ['fix android double push'] },
      ],
      history: [
        {
          title: 'Inbox remembers your filter',
          at: ago(12),
          url: `${GH}/whombat/commit/f3a7c11`,
          stage: 'waiting_beta',
          tryUrl: null,
        },
        {
          title: 'Home apps: the safety line stays after a reload',
          at: ago(41),
          url: `${GH}/whombat/commit/a1c9e02`,
          stage: 'beta',
          tryUrl: 'https://app.example.com/home',
        },
        {
          title: 'Project display redesign',
          at: ago(118),
          url: `${GH}/whombat/commit/c2e8a90`,
          stage: 'beta',
          tryUrl: 'https://app.example.com/projects',
        },
        {
          title: 'Software page back to the old design',
          at: ago(262),
          url: `${GH}/whombat/commit/e4f0d27`,
          stage: 'beta',
          tryUrl: null,
        },
        {
          title: 'Chat opens at the last message you read',
          at: ago(1500),
          url: `${GH}/whombat/pull/228`,
          stage: 'finished',
          tryUrl: null,
        },
        {
          title: 'Settled threads count once a day',
          at: ago(1620),
          url: null,
          stage: 'landed',
          tryUrl: null,
        },
      ],
    },
  };

  /* The others ------------------------------------------------------------------------------------------------- */

  const checkoutWork: ProjectWork = {
    ...projectsWork,
    id: 'cpw_fusebox-checkout',
    conversationId: CP_FUSEBOX_CHAT as ProjectWork['conversationId'],
    rootId: 'msg_cp-f-start' as ProjectWork['rootId'],
    title: 'A faster checkout',
    needsYou: true,
    live: false,
    steps: 2,
    done: 1,
    step: { n: 2, title: 'The payment page' },
    label: 'Backend · Waiting for you',
    activity: null,
    activityAt: null,
    thread: {
      ...(projectsWork.thread as NonNullable<ProjectWork['thread']>),
      title: 'Neo - Payment page',
      since: ago(130),
    },
    phase: 'building',
    tasks: [],
    next: null,
    planId: 'pln_cp-checkout' as ProjectWork['planId'],
    status: 'Waiting for you',
  };
  const fuseboxQuestion: NeedsYouItem = {
    id: 'nyi_cp-fusebox-question',
    ref: { kind: 'question', id: 'msg_cp-f-ask' },
    kind: 'question',
    severity: 'info',
    title: 'Which payment page first?',
    body: 'The checkout can start with iDEAL or with cards. Most of your customers pay with iDEAL.',
    at: ago(35),
    actions: [],
    group: 'you',
    href: codeProjectHref(CP_FUSEBOX, 'msg_cp-f-start'),
    replies: {
      conversationId: CP_FUSEBOX_CHAT as NonNullable<NeedsYouItem['replies']>['conversationId'],
      threadRootId: 'msg_cp-f-start' as NonNullable<NeedsYouItem['replies']>['threadRootId'],
      answers: ['iDEAL first', 'Cards first'],
    },
  };
  const relayPlan: CodeThreadCard = {
    threadId: 't3t_desk-tickets',
    title: 'tickets load faster',
    url: `${T3}/threads/t3t_desk-tickets`,
    origin: 'person',
    state: 'shown',
    status: 'waiting',
    stage: null,
    activity: 'Its plan waits for your go-ahead',
    activityAt: ago(65),
    program: 'Claude · claude-opus-5-5',
    branch: null,
    since: ago(66),
    handedAt: null,
    parentThreadId: null,
    pullRequest: null,
  };
  const projects: ProjectState[] = [
    whombat,
    {
      ref: ref(CP_FUSEBOX, 'prj_fusebox', 'Fusebox', 'example/fusebox'),
      goal: { outcome: 'Customers pay in under a minute', success: '', due: dayFrom(-3), achieved: false },
      health: { status: 'behind', reason: 'overdue' },
      line: 'One thing at work. It needs you.',
      calm: null,
      today: quietToday({
        landed: { today: 2, week: 9, byPr: 2 },
        fixes: count(1, 5),
        features: count(1, 3),
        issues: count(1, 3),
        settled: count(3, 18),
      }),
      inbox: [fuseboxQuestion],
      asks: [],
      dusty: [checkoutWork],
      threads: [],
      ownMore: 0,
      chatWork: [],
      ideas: [],
      done: [
        {
          at: ago(150),
          kind: 'landed',
          title: 'Order emails show the delivery day',
          url: `${GH}/fusebox/pull/77`,
        },
      ],
      settle: {
        today: 3,
        log: [settled('t3t_fb-emails', 'Order emails', 'merged', 'whombat', 30, CP_FUSEBOX)],
        quiet: [],
        listOnly: false,
      },
      chat: CP_FUSEBOX_CHAT,
      ownThreads: false,
      overrides: NO_OVERRIDES,
      lastAt: ago(35),
    },
    {
      ref: ref(CP_DESK, 'prj_tracker', 'Acme Desk', 'example/desk'),
      goal: null,
      health: { status: 'blocked', reason: 'decision' },
      line: 'One thing at work. It needs you.',
      calm: null,
      today: quietToday({ settled: count(1, 7), landed: { today: 0, week: 4, byPr: 1 }, fixes: count(0, 2) }),
      inbox: [],
      asks: [
        {
          id: 'ask_desk-tickets',
          threadId: relayPlan.threadId,
          threadTitle: relayPlan.title,
          origin: 'person',
          state: 'shown',
          kind: 'plan',
          text: 'Load the ticket list in pages of 50 and keep the last page ready. Three steps, about an hour.',
          options: [],
          url: relayPlan.url,
          at: ago(65),
        },
      ],
      dusty: [],
      threads: [relayPlan],
      ownMore: 0,
      chatWork: [],
      ideas: [],
      done: [],
      settle: { today: 1, log: [], quiet: [], listOnly: false },
      chat: null,
      ownThreads: false,
      overrides: NO_OVERRIDES,
      lastAt: ago(65),
    },
    {
      ...calmProject(
        'cdp_website',
        'prj_website',
        'Website',
        'example/website',
        'One idea waits for your go.',
        1300,
      ),
      goal: {
        outcome: 'The new pricing page is live',
        success: 'Visitors see the three plans and can start a trial.',
        due: dayFrom(-2),
        achieved: true,
      },
      health: { status: 'progressing', reason: 'shipped' },
    },
    calmProject('cdp_shop', 'prj_shop', 'Shop', 'example/shop', 'Nothing since Thursday.', 7000),
    calmProject('cdp_notes', 'prj_notes', 'Notes', null, 'Nothing this week.', 12000, true),
  ];
  function calmProject(
    id: string,
    t3: string,
    name: string,
    repo: string | null,
    calm: string,
    minutesAgo: number,
    favorite = false,
  ): ProjectState {
    return {
      ref: ref(id, t3, name, repo, { favorite }),
      line: calm,
      calm,
      today: quietToday({ github: repo !== null, asOf: repo ? ago(4) : null }),
      inbox: [],
      asks: [],
      dusty: [],
      threads: [],
      ownMore: 0,
      chatWork: [],
      ideas: [],
      done: [],
      settle: noSettle(),
      chat: null,
      ownThreads: false,
      overrides: NO_OVERRIDES,
      lastAt: ago(minutesAgo),
      goal: null,
      health: { status: 'quiet', reason: 'idle' },
    };
  }

  /* The project chats ------------------------------------------------------------------------------------------ */

  interface Room {
    id: string;
    name: string;
    messages: Message[];
  }
  const rooms = new Map<string, Room>();
  const msg = (
    room: string,
    id: string,
    authorId: string,
    minutesAgo: number,
    text: string,
    over: Partial<Message> = {},
  ): Message => ({
    id: id as Message['id'],
    conversationId: room as Message['conversationId'],
    authorId: authorId as Message['authorId'],
    createdAt: ago(minutesAgo),
    editedAt: null,
    text,
    mentions: [],
    card: null,
    suggestions: [],
    more: null,
    attachments: [],
    reactions: [],
    threadRootId: null,
    replyCount: 0,
    lastReplyAt: null,
    threadParticipantIds: [],
    clientId: null,
    ...over,
  });
  const neo = WHOMBAT_ID;
  rooms.set(CP_WHOMBAT_CHAT, {
    id: CP_WHOMBAT_CHAT,
    name: 'Whombat',
    messages: [
      msg(CP_WHOMBAT_CHAT, 'msg_cp-w-1', mara.id, 330, 'How’s it going?'),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-2',
        neo,
        329,
        'Quiet night. The Software page is back to the old design and in Beta. Next I’d build the Projects screen. Shall I start?',
      ),
      msg(CP_WHOMBAT_CHAT, 'msg_cp-w-3', mara.id, 76, 'Yes, go.'),
      msg(CP_WHOMBAT_CHAT, 'msg_cp-w-docs', mara.id, 48, 'Make the docs match the code.', {
        replyCount: 1,
        lastReplyAt: ago(47),
        threadParticipantIds: [neo] as Message['threadParticipantIds'],
      }),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-docs-r1',
        neo,
        47,
        'On it. GPT 6.2 Sol reads the docs against the code and fixes what’s out of date. About an hour.',
        { threadRootId: 'msg_cp-w-docs' as Message['threadRootId'] },
      ),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-start',
        neo,
        74,
        'Started. Muse builds it, Opus reviews. Three steps, about four hours.',
      ),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-idea',
        mara.id,
        205,
        'Idea: a weekly note of what shipped, per project. Just think about it for now.',
        {
          replyCount: 1,
          lastReplyAt: ago(204),
          threadParticipantIds: [neo] as Message['threadParticipantIds'],
        },
      ),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-idea-r1',
        neo,
        204,
        'Kept as an idea. I’d post it here on Mondays at 08:00: five lines, what reached Beta and what’s next. Say go when you want it.',
        { threadRootId: 'msg_cp-w-idea' as Message['threadRootId'] },
      ),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-handed',
        neo,
        190,
        'You handed “make chat open faster” to me. I’ll see it through and only ask you real choices.',
      ),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-own-ask',
        neo,
        14,
        'Your thread “fix android double push” asks you something. It’s at the top of the page; I’ve left it to you.',
      ),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-settled',
        neo,
        38,
        'Settled 3 finished threads: merged and quiet for two hours.',
      ),
      msg(
        CP_WHOMBAT_CHAT,
        'msg_cp-w-ask',
        neo,
        16,
        'One question about chat speed. It’s at the top of the page.',
      ),
    ].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)),
  });
  rooms.set(CP_FUSEBOX_CHAT, {
    id: CP_FUSEBOX_CHAT,
    name: 'Fusebox',
    messages: [
      msg(
        CP_FUSEBOX_CHAT,
        'msg_cp-f-start',
        neo,
        135,
        'The order emails are done. Next is the payment page.',
        {
          replyCount: 1,
          lastReplyAt: ago(35),
          threadParticipantIds: [neo] as Message['threadParticipantIds'],
        },
      ),
      msg(
        CP_FUSEBOX_CHAT,
        'msg_cp-f-ask',
        neo,
        35,
        'Which payment page first? The checkout can start with iDEAL or with cards. Most of your customers pay with iDEAL.',
        {
          threadRootId: 'msg_cp-f-start' as Message['threadRootId'],
          suggestions: ['iDEAL first', 'Cards first'],
        },
      ),
    ],
  });

  function detailOf(room: Room): ConversationDetail {
    const top = room.messages.filter((m) => !m.threadRootId);
    const last = top.at(-1)?.createdAt ?? ago(400);
    return {
      conversation: {
        id: room.id as ConversationDetail['conversation']['id'],
        burrowId: burrow.id,
        kind: 'dm',
        slug: room.id,
        title: ASSISTANT_NAME,
        topic: '',
        actions: [],
        prNumber: null,
        repoId: null,
        createdAt: ago(400),
        lastMessageAt: last,
        chat: { title: room.name, subject: null, archivedAt: null },
      },
      summary: {
        id: room.id as ConversationDetail['summary']['id'],
        kind: 'dm',
        slug: room.id,
        title: ASSISTANT_NAME,
        link: { type: 'chat', id: room.id },
        unread: 0,
        mentions: 0,
        prNumber: null,
        lastMessageAt: last,
      },
      pr: null,
      lastReadMessageId: top.at(-1)?.id ?? null,
    } as ConversationDetail;
  }

  /* Views ------------------------------------------------------------------------------------------------------ */

  const byId = (id: string) => projects.find((p) => p.ref.id === id);
  const ownCards = (p: ProjectState) => p.threads.filter((t) => t.state === 'shown');
  const handedCards = (p: ProjectState) => p.threads.filter((t) => t.state === 'handed');
  const atWork = (p: ProjectState) =>
    p.dusty.length + p.threads.filter((t) => t.parentThreadId === null).length + p.chatWork.length;
  const needsYou = (p: ProjectState) => p.inbox.length + p.asks.length;

  function peeks(p: ProjectState): CodeWorkPeek[] {
    const asking = new Set(p.asks.map((a) => a.threadId));
    return [
      ...p.dusty.map(
        (w): CodeWorkPeek => ({
          title: w.title,
          origin: 'dusty',
          label: w.needsYou ? null : (w.status ?? null),
          stage: null,
          needsYou: w.needsYou,
        }),
      ),
      ...p.threads
        .filter((t) => t.parentThreadId === null)
        .map(
          (t): CodeWorkPeek => ({
            title: t.title,
            origin: t.state === 'handed' ? 'handed' : 'own',
            label: null,
            stage: t.stage,
            needsYou: asking.has(t.threadId),
          }),
        ),
      ...p.chatWork.map(
        (w): CodeWorkPeek => ({
          title: w.title,
          origin: w.inProject ? 'dusty' : 'chat',
          label: null,
          stage: w.stage,
          needsYou: w.needsYou,
        }),
      ),
    ].slice(0, 6);
  }

  /** A project's goal: its board's where it has one. */
  const goalOf = (p: ProjectState) => (p.board ? p.board.goal : p.goal);

  function summaryOf(p: ProjectState): CodeProjectSummary {
    const work = atWork(p);
    const goal = goalOf(p);
    return {
      ...(goal !== undefined ? { goal } : {}),
      ...(p.health ? { health: p.health } : {}),
      project: p.ref,
      busy: work > 0 || needsYou(p) > 0,
      line: work > 0 ? p.line : p.calm,
      today: p.today,
      needsYou: needsYou(p),
      atWork: work,
      work: peeks(p),
      lastAt: p.lastAt,
      quiet:
        work === 0 &&
        needsYou(p) === 0 &&
        !p.ref.favorite &&
        !!p.lastAt &&
        Date.parse(p.lastAt) < made - 2 * 86_400_000,
    };
  }

  function sumToday(): CodeToday {
    const all = projects.map((p) => p.today);
    const add = (pick: (t: CodeToday) => { today: number; week: number } | null) =>
      all.reduce(
        (acc, t) => {
          const c = pick(t);
          return c ? { today: acc.today + c.today, week: acc.week + c.week } : acc;
        },
        { today: 0, week: 0 },
      );
    return {
      ...quietToday(),
      landed: { ...add((t) => t.landed), byPr: all.reduce((n, t) => n + t.landed.byPr, 0) },
      fixes: add((t) => t.fixes),
      features: add((t) => t.features),
      pending: all.reduce((n, t) => n + t.pending, 0),
      issues: add((t) => t.issues),
      beta: add((t) => t.beta),
      settled: add((t) => t.settled),
    };
  }

  function list(): CodeProjectsResponse {
    const summaries = projects.map(summaryOf);
    const busy = summaries.filter((s) => s.busy);
    // As the server: starred ones right after the busy ones, then the rest, newest first.
    const calm = summaries
      .filter((s) => !s.busy)
      .sort(
        (a, b) =>
          Number(!!b.project.favorite) - Number(!!a.project.favorite) ||
          Date.parse(b.lastAt ?? '0') - Date.parse(a.lastAt ?? '0'),
      );
    const things = busy.reduce((n, s) => n + s.atWork, 0);
    const asks = busy.reduce((n, s) => n + s.needsYou, 0);
    return {
      on: true,
      morning,
      briefingAvailable: true,
      t3: 'ready',
      line: `${words(things)} things at work in ${words(busy.length).toLowerCase()} projects. ${
        asks ? `${words(asks)} questions for you.` : 'Nothing needs you.'
      }`,
      today: sumToday(),
      projects: [...busy, ...calm],
      settle: {
        today: projects.reduce((n, p) => n + p.settle.today, 0),
        log: projects.flatMap((p) => p.settle.log).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
        did: projects.flatMap((p) => p.settle.did ?? []).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
        quiet: [
          ...projects.flatMap((p) => p.settle.quiet),
          {
            threadId: 't3t_shop-banner',
            title: 'shop banner copy',
            url: `${T3}/threads/t3t_shop-banner`,
            origin: 'person',
            codeProjectId: 'cdp_shop' as CodeQuietThread['codeProjectId'],
            quietSince: ago(1500),
            reason: 'would_settle',
          },
        ],
        listOnly: true,
      },
    };
  }

  function page(p: ProjectState): CodeProjectResponse {
    return {
      t3: 'ready',
      project: p.ref,
      line: atWork(p) > 0 ? p.line : p.calm,
      today: p.today,
      needsYou: { inbox: p.inbox, asks: p.asks },
      ...(p.health ? { health: p.health } : {}),
      work: {
        dusty: p.dusty,
        handed: handedCards(p),
        own: ownCards(p).concat(p.threads.filter((t) => t.origin === 'other_agent' && t.state === 'handed')),
        ownMore: p.ownMore,
        chat: p.chatWork,
      },
      ...(p.board ? { board: p.board } : {}),
      ideas: p.ideas,
      done: p.done,
      settle: p.settle,
      chat: { conversationId: (p.chat ?? null) as CodeProjectResponse['chat']['conversationId'] },
      ownThreads: p.ownThreads,
      ownSettings:
        p.overrides.council !== null ||
        p.overrides.finishLine !== null ||
        Object.keys(p.overrides.kinds).length > 0,
    };
  }

  function tile(name: CodeTile, codeProjectId: string | null, range: 'today' | 'week'): CodeTileResponse {
    const mine = !codeProjectId || codeProjectId === CP_WHOMBAT;
    const inRange = (at: string) => range === 'week' || dayOf(Date.parse(at)) === day;
    const out: CodeTileResponse = { tile: name, range };
    const own = codeProjectId ? projects.filter((p) => p.ref.id === codeProjectId) : projects;
    switch (name) {
      case 'landed':
        return { ...out, changes: mine ? changes.filter((c) => inRange(c.at)) : [] };
      case 'fixes':
        return { ...out, changes: mine ? changes.filter((c) => c.kind === 'fix' && inRange(c.at)) : [] };
      case 'features':
        return { ...out, changes: mine ? changes.filter((c) => c.kind === 'feature' && inRange(c.at)) : [] };
      case 'issues':
        return { ...out, issues: mine ? issues.filter((i) => inRange(i.closedAt)) : [] };
      case 'beta':
        return { ...out, beta: mine ? betas.filter((b) => inRange(b.betaAt)) : [] };
      case 'settled':
        return { ...out, settled: own.flatMap((p) => p.settle.log).filter((s) => inRange(s.at)) };
    }
  }

  function settingsOf(p: ProjectState): CodeProjectSettingsResponse {
    return {
      project: p.ref,
      ownThreads: p.ownThreads,
      overrides: p.overrides,
      setup: settingsSetup(),
      options: COUNCIL_PROVIDER_OPTIONS,
      t3: 'ready',
      // The fixture's T3 Code runs every model it offers; its own council sits as on Settings → Software development.
      missing: [],
      council: [
        { provider: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh' },
        { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'xhigh' },
      ],
    };
  }

  /* Presses ---------------------------------------------------------------------------------------------------- */

  function hand(p: ProjectState, threadId: string, handed: boolean): Response {
    const t = p.threads.find((x) => x.threadId === threadId);
    if (!t) return problem('not_found', 'That thread isn’t in this project any more.', 404);
    const handedAt = handed ? new Date(clock()).toISOString() : null;
    p.threads = p.threads.map((x) =>
      x.threadId === threadId || x.parentThreadId === threadId
        ? { ...x, state: handed ? 'handed' : 'shown', handedAt }
        : x,
    );
    p.asks = p.asks.map((a) => (a.threadId === threadId ? { ...a, state: handed ? 'handed' : 'shown' } : a));
    return json({ ok: true, eventId: null });
  }

  function answer(p: ProjectState, threadId: string): Response {
    const ask = p.asks.find((a) => a.threadId === threadId);
    if (!ask) return problem('conflict', 'It doesn’t wait on that any more.', 409);
    if (ask.state !== 'handed') return problem('forbidden', 'Answer your own thread in T3 Code.', 403);
    p.asks = p.asks.filter((a) => a !== ask);
    p.threads = p.threads.map((t) =>
      t.threadId === threadId
        ? {
            ...t,
            status: 'working',
            activity: 'Going on with your answer',
            activityAt: new Date(clock()).toISOString(),
          }
        : t,
    );
    return json({ ok: true });
  }

  function settle(threads: { threadId: string }[]): Response {
    const ids = new Set(threads.map((t) => t.threadId));
    const now = new Date(clock()).toISOString();
    for (const p of projects) {
      const picked = p.settle.quiet.filter((q) => ids.has(q.threadId));
      if (!picked.length) continue;
      // The person's own picks go in the log, not in what Dusty settled today.
      p.settle = {
        ...p.settle,
        quiet: p.settle.quiet.filter((q) => !ids.has(q.threadId)),
        log: [
          ...picked.map(
            (q): CodeSettled => ({
              threadId: q.threadId,
              title: q.title,
              origin: q.origin,
              why: 'person',
              at: now,
              codeProjectId: p.ref.id,
            }),
          ),
          ...p.settle.log,
        ],
      };
      p.today = {
        ...p.today,
        settled: { today: p.today.settled.today + picked.length, week: p.today.settled.week + picked.length },
      };
    }
    return json({ settled: [...ids], refused: [] });
  }

  function control(conversationId: string, projectId: string, action: 'pause' | 'resume'): Response {
    const now = new Date(clock()).toISOString();
    let found: ProjectWork[] = [];
    for (const p of projects) {
      p.dusty = p.dusty.map((w) => {
        if (w.id !== projectId) return w;
        const next: ProjectWork =
          action === 'pause'
            ? {
                ...w,
                state: 'paused',
                live: false,
                pausedAt: now,
                control: 'carryOn',
                phase: null,
                activity: null,
                activityAt: null,
              }
            : {
                ...w,
                state: 'running',
                live: true,
                pausedAt: null,
                control: 'pause',
                phase: 'building',
                activity: 'Going on',
                activityAt: now,
              };
        found = [next];
        return next;
      });
    }
    if (!found.length) return problem('not_found', 'That project isn’t at work any more.', 404);
    return json({
      conversationId,
      handoffs: [],
      projects: projects.flatMap((p) => p.dusty).filter((w) => w.conversationId === conversationId),
    } satisfies ConversationHandoffs);
  }

  function go(number: number): Response | null {
    for (const p of projects) {
      const idea = p.ideas.find((i) => i.approvalNumber === number);
      if (!idea) continue;
      p.ideas = p.ideas.filter((i) => i !== idea);
      if (p.board)
        p.board = {
          ...p.board,
          revision: p.board.revision + 1,
          items: p.board.items.filter((i) => i.projectId !== idea.projectId),
        };
      p.dusty = [
        ...p.dusty,
        {
          ...projectsWork,
          id: `cpw_${++seq}`,
          title: idea.title,
          rootId: idea.rootId,
          steps: 2,
          done: 0,
          step: { n: 1, title: idea.title },
          label: 'Starting',
          activity: 'Reading the plan',
          activityAt: new Date(clock()).toISOString(),
          tasks: [],
          status: 'Starting',
        },
      ];
      return json({ approval: deployApproval({ number, state: 'approved' }), eventId: null });
    }
    return null;
  }

  /** What changed since the visit before: last night, by the world's clock. */
  function visit(): Response {
    const update = (id: string, over: Partial<ProjectBriefing['updates'][number]>) => ({
      codeProjectId: id as ProjectBriefing['updates'][number]['codeProjectId'],
      landed: 0,
      beta: 0,
      finished: 0,
      failed: 0,
      title: null,
      ...over,
    });
    return json({
      since: ago(14 * 60),
      at: new Date(clock()).toISOString(),
      updates: [
        update(CP_WHOMBAT, {
          landed: 7,
          beta: 3,
          finished: 1,
          failed: 1,
          title: 'Inbox remembers your filter',
        }),
        update(CP_FUSEBOX, { landed: 2, title: 'Order emails show the delivery day' }),
        update(CP_DESK, {}),
      ],
    } satisfies ProjectBriefing);
  }

  /** The morning briefing in private Chat: off at 08:00 until the person turns it on. */
  let morning: ProjectMorning = { revision: 3, enabled: false, hour: 8 };

  function saveMorning(b: ProjectMorning): Response {
    if (b.revision !== morning.revision)
      return problem('conflict', 'The morning briefing changed meanwhile. Look again.', 409);
    morning = { revision: morning.revision + 1, enabled: b.enabled, hour: b.hour };
    return json(morning);
  }

  /** A change to the roadmap, the queue, the goal, what an idea waits for or the notes, refused on an older board. */
  function manage(p: ProjectState, b: ManageProjectBody): Response {
    const board = p.board;
    if (!board) return problem('not_found', 'This project has no roadmap.', 404);
    if (b.revision !== board.revision)
      return problem('conflict', 'The roadmap changed meanwhile. Read it again.', 409);
    const next: ProjectBoard = { ...board, revision: board.revision + 1 };
    const place = (items: ProjectBoard['items'], entry: ProjectBoard['items'][number], index: number) => {
      const rest = items.filter((i) => i.projectId !== entry.projectId);
      const lane = rest.filter((i) => i.lane === entry.lane);
      const before = lane[Math.min(index, lane.length)];
      const last = lane[lane.length - 1];
      const at = before ? rest.indexOf(before) : last ? rest.indexOf(last) + 1 : rest.length;
      rest.splice(at, 0, entry);
      return rest;
    };
    switch (b.action) {
      case 'memory':
        next.memory = b.memory;
        break;
      case 'goal':
        next.goal = b.goal;
        break;
      case 'dependencies': {
        // Waiting on something that (through others) waits on it would never start: refused, as the server does.
        const waitsFor = (id: string) =>
          id === b.projectId
            ? b.dependsOn
            : (board.items.find((i) => i.projectId === id)?.dependencies ?? []).map((d) => d.projectId);
        const seen = new Set<string>();
        const stack: string[] = [...b.dependsOn];
        while (stack.length) {
          const at = stack.pop() as string;
          if (at === b.projectId) return problem('invalid', 'That would make them wait for each other.', 422);
          if (seen.has(at)) continue;
          seen.add(at);
          stack.push(...waitsFor(at));
        }
        const entry = board.items.find((i) => i.projectId === b.projectId);
        const dependencies = b.dependsOn.map(dependency);
        // A changed plan of what it waits for needs a new approval.
        next.items = entry
          ? board.items.map((i) => (i.projectId === b.projectId ? { ...i, dependencies, queued: false } : i))
          : [...board.items, { projectId: b.projectId, lane: 'later', queued: false, dependencies }];
        break;
      }
      case 'queue':
        next.queue = b.queue;
        break;
      case 'move': {
        const was = board.items.find((i) => i.projectId === b.projectId);
        // Out of Next, an approval for the queue is withdrawn.
        const queued = b.lane === 'next' && (was?.queued ?? false);
        next.items = place(board.items, { ...was, projectId: b.projectId, lane: b.lane, queued }, b.index);
        break;
      }
      case 'enqueue': {
        const idea = p.ideas.find((i) => i.projectId === b.projectId);
        if (
          !idea?.drafted ||
          idea.planId !== b.planId ||
          idea.stepId !== b.stepId ||
          idea.at !== b.expectedAt
        )
          return problem('conflict', 'Its plan changed. Look at it again before you approve it.', 409);
        if (board.items.some((i) => i.projectId === b.projectId && i.lane === 'next')) {
          next.items = board.items.map((i) => (i.projectId === b.projectId ? { ...i, queued: true } : i));
          break;
        }
        const end = board.items.filter((i) => i.lane === 'next' && i.projectId !== b.projectId).length;
        const was = board.items.find((i) => i.projectId === b.projectId);
        next.items = place(board.items, { ...was, projectId: b.projectId, lane: 'next', queued: true }, end);
        break;
      }
      case 'remove':
        next.items = board.items.map((i) => (i.projectId === b.projectId ? { ...i, queued: false } : i));
        break;
    }
    p.board = next;
    return json({ ok: true });
  }

  async function handle(req: Request): Promise<Response | null> {
    const url = new URL(req.url, 'http://fixtures.local');
    const path = url.pathname.startsWith(API) ? url.pathname.slice(API.length) : url.pathname;
    const base = `/burrows/${burrow.slug}`;
    if (!path.startsWith(`${base}/`)) return null;
    const rest = path.slice(base.length);
    const m = req.method;

    if (rest === '/code-projects' && m === 'GET') return json(list());
    const tileRoute = /^\/code-projects\/tiles\/([a-z]+)$/.exec(rest);
    if (tileRoute && m === 'GET') {
      const range = url.searchParams.get('range') === 'week' ? 'week' : 'today';
      return json(tile(tileRoute[1] as CodeTile, url.searchParams.get('codeProjectId'), range));
    }
    if (rest === '/code-projects/visit' && m === 'POST') return visit();
    if (rest === '/code-projects/morning' && m === 'PUT') return saveMorning(await body<ProjectMorning>(req));
    if (rest === '/code-projects/settle' && m === 'POST') {
      const b = await body<{ threads: { threadId: string }[] }>(req);
      return settle(b.threads ?? []);
    }
    const one =
      /^\/code-projects\/(cdp_[A-Za-z0-9_-]+)(\/hand|\/answer|\/chat|\/settings|\/favorite|\/manage)?$/.exec(
        rest,
      );
    if (one) {
      const p = byId(one[1] as string);
      if (!p) return problem('not_found', 'This project isn’t in T3 Code any more.', 404);
      const part = one[2];
      if (!part && m === 'GET') return json(page(p));
      if (part === '/hand' && m === 'POST') {
        const b = await body<{ threadId: string; handed: boolean }>(req);
        return hand(p, b.threadId, b.handed);
      }
      if (part === '/answer' && m === 'POST') {
        const b = await body<{ threadId: string }>(req);
        return answer(p, b.threadId);
      }
      if (part === '/chat' && m === 'POST') {
        if (!p.chat) {
          const id = `cnv_cp-${++seq}`;
          rooms.set(id, { id, name: p.ref.name, messages: [] });
          p.chat = id;
        }
        return json({ conversationId: p.chat });
      }
      if (part === '/manage' && m === 'POST') return manage(p, await body<ManageProjectBody>(req));
      if (part === '/favorite' && m === 'PUT') {
        const b = await body<{ favorite: boolean }>(req);
        p.ref = { ...p.ref, favorite: b.favorite };
        return json({ ok: true, favorite: b.favorite });
      }
      if (part === '/settings' && m === 'GET') return json(settingsOf(p));
      if (part === '/settings' && m === 'PUT') {
        const b = await body<SaveCodeProjectSettingsBody>(req);
        if (b.ownThreads !== undefined) p.ownThreads = b.ownThreads;
        if (b.overrides)
          p.overrides = {
            kinds: {},
            council: null,
            finishLine: null,
            ...b.overrides,
          } as ProjectSoftwareOverrides;
        return json(settingsOf(p));
      }
      return null;
    }

    const decide = /^\/approvals\/(\d+)\/decide$/.exec(rest);
    if (decide && m === 'POST') {
      const number = Number(decide[1]);
      if (number === CP_IDEA_APPROVAL) return go(number);
      return null;
    }

    const ctl = /^\/conversations\/(cnv_[A-Za-z0-9_-]+)\/projects\/control$/.exec(rest);
    if (ctl && m === 'POST' && rooms.has(ctl[1] as string)) {
      const b = await body<{ projectId: string; action: 'pause' | 'resume' }>(req);
      return control(ctl[1] as string, b.projectId, b.action);
    }

    const thread = /^\/messages\/(msg_[A-Za-z0-9_-]+)\/thread$/.exec(rest);
    if (thread && m === 'GET') {
      for (const room of rooms.values()) {
        const root = room.messages.find((x) => x.id === thread[1] && !x.threadRootId);
        if (!root) continue;
        return json({
          root,
          replies: room.messages.filter((x) => x.threadRootId === root.id),
          conversationId: room.id,
          where: room.name,
          topic: null,
          more: null,
        });
      }
      return null;
    }

    const conv = /^\/conversations\/(cnv_[A-Za-z0-9_-]+)(\/messages|\/read|\/handoffs)?$/.exec(rest);
    const room = conv ? rooms.get(conv[1] as string) : undefined;
    if (!conv || !room) return null;
    if (m === 'GET' && !conv[2]) return json(detailOf(room));
    if (m === 'GET' && conv[2] === '/messages')
      return json({ messages: room.messages.filter((x) => !x.threadRootId), before: null, hasMore: false });
    if (m === 'GET' && conv[2] === '/handoffs')
      return json({ conversationId: room.id, handoffs: [], projects: [] } satisfies ConversationHandoffs);
    if (m === 'POST' && conv[2] === '/messages') {
      const input = await body<{ text: string; clientId?: string; threadRootId?: string | null }>(req);
      const sent: Message = {
        ...msg(room.id, `msg_cp-${++seq}`, mara.id, 0, input.text),
        createdAt: new Date(clock()).toISOString(),
        clientId: input.clientId ?? null,
        threadRootId: (input.threadRootId ?? null) as Message['threadRootId'],
      };
      room.messages = [...room.messages, sent];
      if (sent.threadRootId)
        room.messages = room.messages.map((x) =>
          x.id === sent.threadRootId
            ? { ...x, replyCount: x.replyCount + 1, lastReplyAt: sent.createdAt }
            : x,
        );
      return json({ message: sent, dispatches: [] }, 201);
    }
    if (m === 'POST' && conv[2] === '/read') return json({ unread: 0, mentions: 0 });
    return null;
  }

  /** Software development is on in this world: the bootstrap's burrow says so, so the sidebar asks for the place. */
  async function decorate(req: Request, response: Response): Promise<Response> {
    if (req.method !== 'GET' || !response.ok) return response;
    const path = new URL(req.url, 'http://fixtures.local').pathname.replace(/^\/api\/v1/, '');
    if (path !== `/burrows/${burrow.slug}/bootstrap`) return response;
    const boot = (await response.json()) as Bootstrap;
    return json({ ...boot, burrow: { ...boot.burrow, software: true } } satisfies Bootstrap);
  }

  return { handle, decorate };
}

/** “Six”, “Three”: a count at the start of a sentence, as the assistant's line says it. */
function words(n: number): string {
  return (
    ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'][n] ?? String(n)
  );
}
