/**
 * The Projects place in the demo (docs/decisions/projects.md): four made-up T3 Code projects on Mara's Whombat, as
 * `codeProjects.*` answers them, with today's numbers, Neo's own work, a thread Mara handed over that asks a question,
 * one of her own threads, a job started in Chat, two ideas, what was done today and the settle line, plus the Whombat
 * project's chat with Neo (its conversation, messages and threads). Garden planner is starred. Each project says how it
 * is going and why, worked out from what it holds as the box does (a decision waiting, a goal's date passed, work at
 * hand, nothing). Whombat has a board: its goal, its roadmap (Neo's work now, a queued idea and one ready next that waits
 * for Neo's work, one later that waits for that idea, one put aside), its overnight queue, what Neo noticed, what
 * shipped and what Neo keeps in mind; Garden planner has a fresh board whose goal's date has passed; Fusebox and Shop
 * have none, as on an older Whombat. The morning briefing is off at 08:00. Opening All projects tells what changed since
 * yesterday evening's visit. Presses change the world: hand over and take back, answer, settle, star, open a chat, keep
 * settings, the morning briefing, and change the board — the goal, what an idea waits for (never itself or a loop, and
 * taking back its approval), the roadmap and the queue (an old revision is refused, as the box does).
 */
import type {
  CodeChange,
  CodeChatWork,
  CodeDustyDid,
  CodeProjectAsk,
  CodeProjectDone,
  CodeProjectIdea,
  CodeProjectMemory,
  CodeProjectRef,
  CodeProjectSummary,
  CodeQuietThread,
  CodeSettled,
  CodeSettleLine,
  CodeThreadCard,
  CodeTile,
  CodeToday,
  Conversation,
  ConversationSummary,
  ManageProjectBody,
  Message,
  ProjectBoard,
  ProjectBriefing,
  ProjectHealth,
  ProjectMorning,
  ProjectWork,
  RealtimeEvent,
} from '@whombat/core';
import { ProjectSoftwareOverrides, SoftwareSetupSaved } from '@whombat/core';
import type {
  CodeProjectResponse,
  CodeProjectSettingsResponse,
  CodeProjectsResponse,
  CodeTileResponse,
} from '@whombat/core/contracts';
import { at, BURROW_ID, mara } from '@whombat/fixtures';
import { assistantAgent, DEFAULT_CHAT_ID } from './assistant';

const TZ = 'Europe/Amsterdam';
const DAY = '2026-09-23';

/** The project chat that already exists (Whombat's); the others are made on first use. */
export const CODE_CHAT_WHOMBAT = 'cnv_fixture-code-whombat';
export const CODE_PROJECT_IDS = {
  whombat: 'cdp_fixture-whombat',
  fusebox: 'cdp_fixture-fusebox',
  garden: 'cdp_fixture-garden',
  shop: 'cdp_fixture-shop',
} as const;

/** The thread Neo runs the Projects place from, in Whombat's chat. */
const WORK_ROOT = 'msg_fixture-code-work';
/** A job Mara started with `/code` in the Whombat project's own chat. */
export const JOB_ROOT = 'msg_fixture-code-job-empty-states';
/** Work in Whombat that finished before today: the dark icons waited for it. */
const ICON_SET = 'prj_fixture-icon-set';

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
const missing = (what: string) => json({ error: { code: 'not_found', message: `${what} isn’t here.` } }, 404);

interface ProjectState {
  ref: CodeProjectRef;
  line: string | null;
  today: CodeToday;
  dusty: ProjectWork[];
  handed: CodeThreadCard[];
  own: CodeThreadCard[];
  chat: CodeChatWork[];
  asks: CodeProjectAsk[];
  ideas: CodeProjectIdea[];
  done: CodeProjectDone[];
  chatId: string | null;
  ownThreads: boolean;
  overrides: ProjectSoftwareOverrides;
  /** No work for two days: All projects folds it, unless it is starred. */
  quiet?: boolean;
  /** The roadmap, queue, signals, shipping history and memory; absent as from an older Whombat. */
  board?: ProjectBoard;
}

const count = (today: number, week: number) => ({ today, week });

function todayOf(
  github: boolean,
  numbers: Partial<Record<CodeTile, [number, number]>>,
  beta = false,
): CodeToday {
  const c = (tile: CodeTile) => count(numbers[tile]?.[0] ?? 0, numbers[tile]?.[1] ?? 0);
  return {
    day: DAY,
    timeZone: TZ,
    landed: { ...c('landed'), byPr: Math.max(0, (numbers.landed?.[0] ?? 0) - 1) },
    fixes: c('fixes'),
    features: c('features'),
    pending: github && (numbers.landed?.[0] ?? 0) > 0 ? 1 : 0,
    issues: c('issues'),
    beta: beta ? c('beta') : null,
    settled: c('settled'),
    github,
    asOf: github ? at('11:15') : null,
  };
}

function ref(
  key: keyof typeof CODE_PROJECT_IDS,
  name: string,
  t3: string,
  repo: string | null,
  beta = false,
  favorite = false,
) {
  return {
    id: CODE_PROJECT_IDS[key],
    t3ProjectId: t3,
    name,
    repo,
    beta,
    url: `https://t3.example.com/projects/${t3}`,
    alsoIn: [],
    favorite,
  } satisfies CodeProjectRef;
}

function card(
  threadId: string,
  title: string,
  state: CodeThreadCard['state'],
  status: CodeThreadCard['status'],
  stage: CodeThreadCard['stage'],
  activity: string,
  since: string,
): CodeThreadCard {
  return {
    threadId,
    title,
    url: `https://t3.example.com/threads/${threadId}`,
    origin: 'person',
    state,
    status,
    stage,
    activity,
    activityAt: at('11:18'),
    program: 'Claude · claude-opus-5-5',
    branch: `t3/${threadId}`,
    since,
    handedAt: state === 'handed' ? at('09:30') : null,
    parentThreadId: null,
    pullRequest: null,
  };
}

function world(): ProjectState[] {
  const agentId = assistantAgent().id;
  const neoWork: ProjectWork = {
    id: 'prj_fixture-projects-place',
    conversationId: CODE_CHAT_WHOMBAT,
    rootId: WORK_ROOT,
    agentId,
    title: 'Projects place',
    state: 'running',
    needsYou: false,
    live: true,
    steps: 7,
    done: 2,
    step: { n: 3, title: 'Draw the Projects screen on the web' },
    label: 'Frontend · Building',
    waiting: null,
    activity: 'Drawing the project cards',
    activityAt: at('11:20'),
    thread: {
      kind: 'lead',
      title: 'Neo - Projects screen',
      url: 'https://t3.example.com/threads/neo-projects-screen',
      program: 'Claude · claude-opus-5-5',
      since: at('10:40'),
    },
    phase: 'building',
    next: { n: 4, title: 'Neo’s chat beside the work' },
    planId: 'pln_fixture-projects-place',
    pausedAt: null,
    phaseAt: at('10:40'),
    control: 'pause',
    status: 'Building',
  };
  const handed = card(
    'thr-chat-open-faster',
    'Make chat open faster',
    'handed',
    'waiting',
    'checks',
    'Asks whether to keep the old cache a week',
    at('08:50'),
  );
  const own = card(
    'thr-android-double-push',
    'Fix the Android double push',
    'shown',
    'working',
    'building',
    'Reading the push code',
    at('10:05'),
  );
  // A reviewer another agent started from Mara's thread: it shows under her card.
  const review: CodeThreadCard = {
    ...card(
      'thr-android-push-review',
      'Review · Android double push',
      'shown',
      'working',
      null,
      'Reading the change',
      at('10:50'),
    ),
    origin: 'other_agent',
    branch: null,
    parentThreadId: own.threadId,
  };
  return [
    {
      ref: ref('whombat', 'Whombat', 'proj-whombat', 'example/whombat', true),
      line: 'Three things at work, nothing stuck. Two questions for you.',
      today: todayOf(
        true,
        { landed: [4, 21], fixes: [2, 9], features: [1, 6], issues: [1, 4], beta: [2, 11], settled: [3, 17] },
        true,
      ),
      dusty: [neoWork],
      handed: [handed],
      own: [own, review],
      chat: [
        {
          kind: 'handoff',
          title: 'Tidy the settings words',
          conversationId: DEFAULT_CHAT_ID,
          rootId: null,
          label: 'Being reviewed',
          stage: 'checks',
          live: true,
          needsYou: false,
          since: at('09:55'),
        },
        {
          kind: 'handoff',
          title: 'Tidy the empty states',
          conversationId: CODE_CHAT_WHOMBAT,
          rootId: JOB_ROOT,
          label: null,
          stage: 'building',
          live: true,
          needsYou: false,
          since: at('10:15'),
          inProject: true,
        },
      ],
      asks: [
        {
          id: 'ask-chat-cache',
          threadId: handed.threadId,
          threadTitle: handed.title,
          origin: 'person',
          state: 'handed',
          kind: 'question',
          text: 'Keep the old cache for a week, or drop it now?',
          options: [
            { label: 'Keep it a week', description: 'Phones that haven’t updated still use it.' },
            { label: 'Drop it now', description: null },
          ],
          url: handed.url,
          at: at('11:02'),
        },
        {
          id: 'ask-double-push',
          threadId: own.threadId,
          threadTitle: own.title,
          origin: 'person',
          state: 'shown',
          kind: 'question',
          text: 'Should the fix cover the tablet app too?',
          options: [
            { label: 'Yes', description: null },
            { label: 'No', description: null },
          ],
          url: own.url,
          at: at('10:48'),
        },
      ],
      ideas: [
        {
          projectId: 'prj_fixture-idea-morning',
          title: 'Show the week’s numbers in the morning',
          state: 'roadmap',
          drafted: true,
          planId: 'pln_fixture-idea-morning',
          stepId: 'stp_fixture-idea-morning-1',
          approvalNumber: null,
          conversationId: CODE_CHAT_WHOMBAT,
          rootId: 'msg_fixture-code-idea-morning',
          at: at('09:12'),
        },
        {
          projectId: 'prj_fixture-idea-reviewers',
          title: 'Let a project pick its own reviewers',
          state: 'interview',
          drafted: false,
          planId: null,
          stepId: null,
          approvalNumber: null,
          conversationId: CODE_CHAT_WHOMBAT,
          rootId: 'msg_fixture-code-idea-reviewers',
          at: at('10:30'),
        },
        {
          projectId: 'prj_fixture-idea-dark-icons',
          title: 'Draw the icons for dark mode',
          state: 'roadmap',
          drafted: true,
          planId: 'pln_fixture-idea-dark-icons',
          stepId: 'stp_fixture-idea-dark-icons-1',
          approvalNumber: null,
          conversationId: CODE_CHAT_WHOMBAT,
          rootId: null,
          at: at('16:10', -1),
        },
        {
          projectId: 'prj_fixture-idea-chat-pdf',
          title: 'Save a chat as a PDF',
          state: 'interview',
          drafted: false,
          planId: null,
          stepId: null,
          approvalNumber: null,
          conversationId: CODE_CHAT_WHOMBAT,
          rootId: null,
          at: at('14:00', -2),
        },
      ],
      board: {
        revision: 4,
        goal: {
          outcome: 'Run every project from the phone',
          success:
            'Mara sees how each project is going, answers its decisions and lines up what’s next without the web.',
          due: '2026-10-09',
          achieved: false,
        },
        memory: {
          purpose: 'Run a household’s servers and software with one assistant.',
          audience: 'Families and small offices without an IT person.',
          priorities: 'The Projects place on the phone, then a faster chat.',
          decisions: 'One chat per project. An idea waits until Mara says go.',
          ruledOut: '',
        },
        queue: { enabled: true, limit: 1, startHour: 22, endHour: 7, stopOnDecision: true },
        items: [
          { projectId: neoWork.id, lane: 'now', queued: false, dependencies: [] },
          {
            projectId: 'prj_fixture-idea-dark-icons',
            lane: 'next',
            queued: true,
            // It waited for the new icon set, which is done: it may start.
            dependencies: [{ projectId: ICON_SET, title: 'Redraw the icon set', state: 'done' }],
          },
          {
            projectId: 'prj_fixture-idea-morning',
            lane: 'next',
            queued: false,
            // The week's numbers show in the Projects place, so this waits for Neo's work on it.
            dependencies: [{ projectId: neoWork.id, title: neoWork.title, state: 'waiting' }],
          },
          {
            projectId: 'prj_fixture-idea-reviewers',
            lane: 'later',
            queued: false,
            dependencies: [
              {
                projectId: 'prj_fixture-idea-morning',
                title: 'Show the week’s numbers in the morning',
                state: 'waiting',
              },
            ],
          },
          { projectId: 'prj_fixture-idea-chat-pdf', lane: 'aside', queued: false, dependencies: [] },
        ],
        signals: [
          { kind: 'overlap', titles: ['Make chat open faster', 'Tidy the empty states'] },
          { kind: 'almost', titles: ['Projects place'] },
        ],
        history: [
          {
            title: 'Projects place, step one',
            at: at('11:05'),
            url: 'https://github.com/example/whombat/compare/0.401.0...0.402.0',
            stage: 'beta',
            tryUrl: 'https://app.example.com/projects',
          },
          {
            title: 'Settle finished threads by themselves',
            at: at('10:52'),
            url: 'https://github.com/example/whombat/pull/412',
            stage: 'waiting_beta',
            tryUrl: null,
          },
          {
            title: 'Keep the chat’s scroll place on a phone',
            at: at('16:40', -1),
            url: 'https://github.com/example/whombat/pull/409',
            stage: 'beta',
            tryUrl: null,
          },
          {
            title: 'Backup page copy',
            at: at('10:00', -2),
            url: null,
            stage: 'finished',
            tryUrl: null,
          },
        ],
      },
      done: [
        { at: at('11:05'), kind: 'beta', title: 'Projects place, step one', url: null },
        {
          at: at('10:52'),
          kind: 'landed',
          title: 'Settle finished threads by themselves',
          url: 'https://github.com/example/whombat/pull/412',
        },
        { at: at('09:40'), kind: 'settled', title: 'Look at the Tailscale page', url: null },
      ],
      chatId: CODE_CHAT_WHOMBAT,
      ownThreads: false,
      overrides: ProjectSoftwareOverrides.parse({
        kinds: {
          frontend: {
            builder: {
              provider: 'claudeAgent',
              model: 'claude-opus-5-5',
              effort: 'high',
              modelLabel: 'Opus 5.5',
            },
            reviewers: [{ provider: 'codex', model: 'gpt-6', effort: 'high', modelLabel: 'GPT-6' }],
            mustAgree: true,
          },
        },
        council: {
          seats: [
            { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high', modelLabel: 'Opus 5.5' },
            { provider: 'codex', model: 'gpt-6', effort: 'high', modelLabel: 'GPT-6' },
          ],
          rounds: 3,
        },
      }),
    },
    {
      ref: ref('fusebox', 'Fusebox', 'proj-fusebox', 'example/fusebox'),
      line: 'One thing at work.',
      today: todayOf(true, { landed: [1, 5], fixes: [1, 3], features: [0, 1], settled: [0, 2] }),
      dusty: [],
      handed: [
        card(
          'thr-fusebox-meter',
          'Read the meter every minute',
          'handed',
          'working',
          'building',
          'Changing the poll timer',
          at('10:15'),
        ),
      ],
      own: [],
      chat: [],
      asks: [],
      ideas: [],
      done: [{ at: at('09:20'), kind: 'landed', title: 'Round the totals', url: null }],
      chatId: null,
      ownThreads: false,
      overrides: ProjectSoftwareOverrides.parse({}),
    },
    {
      ref: ref('garden', 'Garden planner', 'proj-garden', null, false, true),
      line: 'Quiet since Monday.',
      today: todayOf(false, { settled: [0, 1] }),
      dusty: [],
      handed: [],
      own: [],
      chat: [],
      asks: [],
      ideas: [],
      done: [],
      // A fresh board: a goal whose day has passed, nothing lined up, the queue off.
      board: {
        revision: 1,
        goal: {
          outcome: 'Plan the spring beds',
          success: 'Every bed has a crop and a sowing week.',
          due: '2026-09-18',
          achieved: false,
        },
        memory: { purpose: '', audience: '', priorities: '', decisions: '', ruledOut: '' },
        queue: { enabled: false, limit: 1, startHour: 22, endHour: 7, stopOnDecision: true },
        items: [],
        signals: [],
        history: [],
      },
      chatId: null,
      ownThreads: false,
      overrides: ProjectSoftwareOverrides.parse({}),
    },
    {
      ref: ref('shop', 'Shop', 'proj-shop', 'example/shop'),
      line: 'Nothing new this week.',
      quiet: true,
      today: todayOf(true, {}),
      dusty: [],
      handed: [],
      own: [],
      chat: [],
      asks: [],
      ideas: [],
      done: [],
      chatId: null,
      ownThreads: false,
      overrides: ProjectSoftwareOverrides.parse({}),
    },
  ];
}

/** What Neo settled today, and the quiet threads it can't prove finished. */
function settleWorld(): { log: CodeSettled[]; did: CodeDustyDid[]; quiet: CodeQuietThread[] } {
  const whombat = CODE_PROJECT_IDS.whombat;
  const thread = (threadId: string, title: string, time: string) => ({
    threadId,
    title,
    codeProjectId: whombat,
    at: at(time),
  });
  return {
    // What Neo did with threads today, the newest first: its own settles, a message sent, a thread taken over.
    did: [
      {
        kind: 'sent',
        ...thread('thr-chat-open-faster', 'Make chat open faster', '10:20'),
        intent: 'fix_checks',
      },
      {
        kind: 'settled',
        ...thread('thr-tailscale-page', 'Look at the Tailscale page', '09:40'),
        origin: 'whombat',
        why: 'merged',
      },
      { kind: 'handed', ...thread('thr-chat-open-faster', 'Make chat open faster', '09:30'), how: 'person' },
      {
        kind: 'settled',
        ...thread('thr-fix-date-words', 'Fix the date words', '08:10'),
        origin: 'person',
        why: 'merged',
      },
      {
        kind: 'settled',
        ...thread('thr-backup-copy', 'Backup page copy', '07:55'),
        origin: 'whombat',
        why: 'finished',
      },
    ],
    log: [
      {
        threadId: 'thr-tailscale-page',
        title: 'Look at the Tailscale page',
        origin: 'whombat',
        why: 'merged',
        at: at('09:40'),
        codeProjectId: whombat,
      },
      {
        threadId: 'thr-fix-date-words',
        title: 'Fix the date words',
        origin: 'person',
        why: 'merged',
        at: at('08:10'),
        codeProjectId: whombat,
      },
      {
        threadId: 'thr-backup-copy',
        title: 'Backup page copy',
        origin: 'whombat',
        why: 'finished',
        at: at('07:55'),
        codeProjectId: whombat,
      },
    ],
    quiet: [
      {
        threadId: 'thr-try-new-icons',
        title: 'Try the new icons',
        url: 'https://t3.example.com/threads/thr-try-new-icons',
        origin: 'person',
        codeProjectId: whombat,
        quietSince: at('16:20', -1),
        reason: 'not_merged',
      },
      {
        threadId: 'thr-shop-prices',
        title: 'Check the price rounding',
        url: 'https://t3.example.com/threads/thr-shop-prices',
        origin: 'person',
        codeProjectId: CODE_PROJECT_IDS.shop,
        quietSince: at('14:05', -1),
        reason: 'would_settle',
      },
    ],
  };
}

/** Today's changes in Whombat, for the lists behind the numbers. */
function changesWorld(): CodeChange[] {
  const change = (
    sha: string,
    title: string,
    time: string,
    kind: CodeChange['kind'],
    from: CodeChange['kindFrom'],
    pr: number | null,
  ): CodeChange => ({
    sha,
    repo: 'example/whombat',
    title,
    at: at(time),
    pullRequest: pr ? { number: pr, url: `https://github.com/example/whombat/pull/${pr}` } : null,
    kind,
    kindFrom: from,
    url: `https://github.com/example/whombat/commit/${sha}`,
  });
  return [
    change('a1b2c3d', 'Settle finished threads by themselves', '10:52', 'feature', 'work', 412),
    change('b2c3d4e', 'Keep the chat’s scroll place on a phone', '10:10', 'fix', 'labels', 409),
    change('c3d4e5f', 'Fix the Dutch word for settle', '09:31', 'fix', 'title', 407),
    change('d4e5f6a', 'Move the test helpers', '08:44', null, null, null),
  ];
}

/** What changed since yesterday evening: Whombat shipped, a Fusebox run failed, Garden planner had nothing. */
function briefingWorld(): ProjectBriefing['updates'] {
  return [
    {
      codeProjectId: CODE_PROJECT_IDS.whombat as ProjectBriefing['updates'][number]['codeProjectId'],
      landed: 3,
      beta: 2,
      finished: 1,
      failed: 0,
      title: 'Settle finished threads by themselves',
    },
    {
      codeProjectId: CODE_PROJECT_IDS.fusebox as ProjectBriefing['updates'][number]['codeProjectId'],
      landed: 1,
      beta: 0,
      finished: 0,
      failed: 1,
      title: 'Read the meter every minute',
    },
    {
      codeProjectId: CODE_PROJECT_IDS.garden as ProjectBriefing['updates'][number]['codeProjectId'],
      landed: 0,
      beta: 0,
      finished: 0,
      failed: 0,
      title: null,
    },
  ];
}

type BoardItem = ProjectBoard['items'][number];

/** What an idea can wait for: the project's other ideas and the assistant's work at hand, as the box offers them. */
function dependencyOptions(p: {
  dusty: ProjectWork[];
  ideas: CodeProjectIdea[];
}): ProjectBoard['dependencyOptions'] {
  return [
    ...p.dusty.map((w) => ({ projectId: w.id, title: w.title })),
    ...p.ideas.map((i) => ({ projectId: i.projectId, title: i.title })),
  ];
}

/** Whether `from` already waits for `target`, at any depth, on the board. */
function waitsFor(board: ProjectBoard, from: string, target: string): boolean {
  const seen = new Set<string>();
  const queue = [from];
  while (queue.length) {
    const at = queue.shift() as string;
    if (at === target) return true;
    if (seen.has(at)) continue;
    seen.add(at);
    for (const d of board.items.find((it) => it.projectId === at)?.dependencies ?? [])
      queue.push(d.projectId);
  }
  return false;
}

/**
 * A change to a project's board as the box makes it, or why it refuses (409): an old revision, an approval for a plan
 * that changed since the person saw it, or a dependency on itself, on something it can't wait for, or one that closes a
 * loop. A move puts the idea at its index in the lane once it is taken out; leaving Next takes back its approval;
 * Approve and queue keeps its place if already in Next, also while it still waits; remove takes it out of the queue; a
 * change to what it waits for takes back its approval.
 */
function manageBoard(
  p: { ideas: CodeProjectIdea[]; dusty: ProjectWork[] },
  board: ProjectBoard,
  b: ManageProjectBody,
): ProjectBoard | string {
  if (b.revision !== board.revision) return 'The project changed meanwhile.';
  const place = (projectId: string, lane: BoardItem['lane'], index: number, queued: boolean) => {
    const was = board.items.find((it) => it.projectId === projectId);
    const rest = board.items.filter((it) => it.projectId !== projectId);
    const inLane = rest.filter((it) => it.lane === lane);
    const before = inLane[index];
    const item: BoardItem = {
      ...(was ?? { dependencies: [] }),
      projectId: projectId as BoardItem['projectId'],
      lane,
      queued,
    };
    const at = before ? rest.indexOf(before) : rest.length;
    return [...rest.slice(0, at), item, ...rest.slice(at)];
  };
  switch (b.action) {
    case 'memory':
      return { ...board, memory: { ...b.memory } satisfies CodeProjectMemory };
    case 'goal':
      return { ...board, goal: b.goal ? { ...b.goal } : null };
    case 'queue': {
      const { enabled, limit, startHour, endHour, stopOnDecision } = b.queue;
      return { ...board, queue: { enabled, limit, startHour, endHour, stopOnDecision } };
    }
    case 'dependencies': {
      const item = board.items.find((it) => it.projectId === b.projectId);
      if (!item) return 'That idea isn’t on the roadmap.';
      const kept = new Map((item.dependencies ?? []).map((d) => [d.projectId as string, d]));
      const offered = new Map((dependencyOptions(p) ?? []).map((o) => [o.projectId as string, o.title]));
      for (const id of b.dependsOn) {
        if (id === b.projectId) return 'An idea can’t wait for itself.';
        if (!offered.has(id) && !kept.has(id)) return 'It can’t wait for that.';
        if (waitsFor(board, id, b.projectId)) return 'That would make them wait for each other.';
      }
      const dependencies = b.dependsOn.map(
        (id) =>
          kept.get(id) ?? {
            projectId: id,
            title: offered.get(id) ?? null,
            state: 'waiting' as const,
          },
      );
      return {
        ...board,
        items: board.items.map((it) =>
          it.projectId === b.projectId ? { ...it, dependencies, queued: false } : it,
        ),
      };
    }
    case 'move': {
      const was = board.items.find((it) => it.projectId === b.projectId);
      const queued = !!was?.queued && b.lane === 'next';
      return { ...board, items: place(b.projectId, b.lane, b.index, queued) };
    }
    case 'enqueue': {
      const idea = p.ideas.find((i) => i.projectId === b.projectId);
      if (!idea?.drafted || idea.planId !== b.planId || idea.stepId !== b.stepId || idea.at !== b.expectedAt)
        return 'The plan changed since you saw it.';
      if (board.items.some((i) => i.projectId === b.projectId && i.lane === 'next'))
        return {
          ...board,
          items: board.items.map((i) => (i.projectId === b.projectId ? { ...i, queued: true } : i)),
        };
      const next = board.items.filter((it) => it.lane === 'next' && it.projectId !== b.projectId).length;
      return { ...board, items: place(b.projectId, 'next', next, true) };
    }
    case 'remove':
      return {
        ...board,
        items: board.items.map((it) => (it.projectId === b.projectId ? { ...it, queued: false } : it)),
      };
  }
}

export interface CodeProjectFixtures {
  handle(
    id: string | undefined,
    params: Record<string, string>,
    init: RequestInit | undefined,
    url: URL,
  ): Promise<Response | null>;
}

export function createCodeProjectFixtures(options: {
  now: () => Date;
  /** Realtime out: Neo's answers in a project chat arrive as `message.created`. */
  emit?: (topic: string, event: RealtimeEvent) => void;
  replyDelayMs?: number;
  setTimer?: (fn: () => void, ms: number) => unknown;
}): CodeProjectFixtures {
  const { now } = options;
  const emit = options.emit ?? (() => {});
  const replyDelayMs = options.replyDelayMs ?? 1600;
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => setTimeout(fn, ms));
  const projects = world();
  const settle = settleWorld();
  const settledToday = { [CODE_PROJECT_IDS.whombat]: 3 } as Record<string, number>;
  /** Mara last opened All projects yesterday evening; what changed since then is the first visit's briefing. */
  let lastVisit = at('18:20', -1);
  let visited = false;
  /** Mara's morning briefing: off, at eight, until she turns it on. */
  let morning: ProjectMorning = { revision: 0, enabled: false, hour: 8 };
  const agentId = assistantAgent().id;
  let seq = 0;

  const message = (
    conversationId: string,
    authorId: string,
    createdAt: string,
    text: string,
    extra: Partial<Message> = {},
  ): Message => ({
    id: `msg_fixture-code-${String(++seq).padStart(4, '0')}`,
    conversationId,
    authorId,
    createdAt,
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
    ...extra,
  });

  /** Each project chat's top-level messages and its threads' replies. */
  const chats = new Map<string, { roots: Message[]; replies: Map<string, Message[]> }>();
  const seedWhombat = () => {
    const c = CODE_CHAT_WHOMBAT;
    const work = message(
      c,
      agentId,
      at('09:05'),
      'I’m starting the Projects place: seven steps, the first two are done. I’ll keep you posted here.',
      {
        id: WORK_ROOT,
      },
    );
    const workReplies = [
      message(c, agentId, at('10:40'), 'Step three is going: the Projects screen on the web.', {
        threadRootId: WORK_ROOT,
      }),
    ];
    const idea = message(c, mara.id, at('09:12'), 'Idea: show the week’s numbers in the morning.', {
      id: 'msg_fixture-code-idea-morning',
    });
    const ideaReplies = [
      message(c, agentId, at('09:14'), 'Good one. Every morning, or only on Mondays?', {
        threadRootId: idea.id,
      }),
      message(c, mara.id, at('09:20'), 'Every morning, before nine.', { threadRootId: idea.id }),
      message(
        c,
        agentId,
        at('09:25'),
        'The plan is ready: one step, about an hour. Say go when you want it.',
        { threadRootId: idea.id },
      ),
    ];
    const job = message(c, mara.id, at('10:15'), '/code Tidy the empty states', { id: JOB_ROOT });
    const jobReplies = [
      message(c, agentId, at('10:16'), 'On it. Opus 5.5 builds it; I’ll say when it’s in Beta.', {
        threadRootId: JOB_ROOT,
      }),
    ];
    const reviewers = message(c, mara.id, at('10:30'), 'Idea: let a project pick its own reviewers.', {
      id: 'msg_fixture-code-idea-reviewers',
    });
    const talk = [
      message(c, mara.id, at('11:00'), 'How’s it going?'),
      message(
        c,
        agentId,
        at('11:01'),
        'Three things at work, nothing stuck. The project cards are being drawn now; two questions wait for you on the project page.',
      ),
    ];
    const withCount = (root: Message, replies: Message[]): Message => ({
      ...root,
      replyCount: replies.length,
      lastReplyAt: replies.at(-1)?.createdAt ?? null,
      threadParticipantIds: [...new Set(replies.map((r) => r.authorId))],
    });
    chats.set(c, {
      roots: [
        withCount(work, workReplies),
        withCount(idea, ideaReplies),
        withCount(job, jobReplies),
        reviewers,
        ...talk,
      ],
      replies: new Map([
        [work.id, workReplies],
        [idea.id, ideaReplies],
        [job.id, jobReplies],
        [reviewers.id, []],
      ]),
    });
  };
  seedWhombat();

  const byId = (id: string | undefined) => projects.find((p) => p.ref.id === id) ?? null;
  // Only the person's own threads count: other agents' threads hang under them.
  const ownTop = (p: ProjectState) => p.own.filter((c) => c.parentThreadId === null);
  const ownOpen = (p: ProjectState) =>
    ownTop(p).filter((c) => c.status === 'working' || c.status === 'waiting').length;

  const counts = (p: ProjectState) => ({
    atWork: p.dusty.length + p.handed.length + ownOpen(p) + p.chat.length,
    needsYou: p.asks.length + p.dusty.filter((d) => d.needsYou).length,
  });
  // How it is going, as the box works it out: a decision waiting holds it up, a goal's passed date puts it behind.
  const health = (p: ProjectState): ProjectHealth => {
    const { atWork, needsYou } = counts(p);
    const goal = p.board?.goal;
    if (needsYou > 0) return { status: 'blocked', reason: 'decision' };
    if (goal && !goal.achieved && goal.due && goal.due < DAY) return { status: 'behind', reason: 'overdue' };
    if (atWork > 0) return { status: 'progressing', reason: 'active' };
    return { status: 'quiet', reason: 'idle' };
  };

  const summary = (p: ProjectState): CodeProjectSummary => {
    const { atWork, needsYou } = counts(p);
    return {
      // A Whombat without the board knows no goal: it leaves it out.
      ...(p.board ? { goal: p.board.goal ?? null } : {}),
      health: health(p),
      project: p.ref,
      busy: atWork > 0 || needsYou > 0,
      line: p.line,
      today: { ...p.today, settled: count(settledToday[p.ref.id] ?? 0, p.today.settled.week) },
      needsYou,
      atWork,
      work: [
        ...p.dusty.map((d) => ({
          title: d.title,
          origin: 'dusty' as const,
          label: d.status ?? null,
          stage: null,
          needsYou: d.needsYou,
        })),
        ...p.handed.map((h) => ({
          title: h.title,
          origin: 'handed' as const,
          label: null,
          stage: h.stage,
          needsYou: h.status === 'waiting',
        })),
        ...ownTop(p).map((o) => ({
          title: o.title,
          origin: 'own' as const,
          label: null,
          stage: o.stage,
          needsYou: o.status === 'waiting',
        })),
        ...p.chat.map((c) => ({
          title: c.title,
          origin: c.inProject ? ('dusty' as const) : ('chat' as const),
          label: c.label,
          stage: c.stage,
          needsYou: c.needsYou,
        })),
      ].slice(0, 6),
      lastAt: at('11:20'),
      quiet: p.quiet === true && p.ref.favorite !== true,
    };
  };

  const settleLine = (projectId: string | null): CodeSettleLine => {
    const mine = <T extends { codeProjectId: string | null }>(list: T[]) =>
      projectId ? list.filter((x) => x.codeProjectId === projectId) : list;
    const did = mine(settle.did);
    return {
      // Only what Neo settled itself counts here, not the person's own picks.
      today: did.filter((d) => d.kind === 'settled').length,
      log: mine(settle.log),
      did,
      quiet: mine(settle.quiet),
      listOnly: true,
    };
  };

  const sumToday = (): CodeToday => {
    const add = (k: Exclude<CodeTile, 'beta' | 'landed'>) =>
      count(
        projects.reduce((a, p) => a + p.today[k].today, 0),
        projects.reduce((a, p) => a + p.today[k].week, 0),
      );
    const first = projects[0]?.today ?? todayOf(true, {});
    return {
      ...first,
      landed: {
        today: projects.reduce((a, p) => a + p.today.landed.today, 0),
        week: projects.reduce((a, p) => a + p.today.landed.week, 0),
        byPr: projects.reduce((a, p) => a + p.today.landed.byPr, 0),
      },
      fixes: add('fixes'),
      features: add('features'),
      issues: add('issues'),
      settled: count(
        settleLine(null).today,
        projects.reduce((a, p) => a + p.today.settled.week, 0),
      ),
      pending: projects.reduce((a, p) => a + p.today.pending, 0),
      github: true,
    };
  };

  const rank = (s: CodeProjectSummary) => (s.busy ? 0 : s.project.favorite ? 1 : 2);
  const list = (): CodeProjectsResponse => ({
    on: true,
    morning,
    briefingAvailable: true,
    t3: 'ready',
    line: 'Four things at work in two projects. Two questions for you.',
    today: sumToday(),
    // As the server orders them: busy ones first, then starred ones, then the rest.
    projects: projects.map(summary).sort((a, b) => rank(a) - rank(b)),
    settle: settleLine(null),
  });

  const page = (p: ProjectState): CodeProjectResponse => ({
    t3: 'ready',
    project: p.ref,
    line: p.line,
    today: summary(p).today,
    needsYou: { inbox: [], asks: p.asks },
    work: { dusty: p.dusty, handed: p.handed, own: p.own, ownMore: 0, chat: p.chat },
    health: health(p),
    ...(p.board ? { board: { ...p.board, dependencyOptions: dependencyOptions(p) } } : {}),
    ideas: p.ideas,
    done: p.done,
    settle: settleLine(p.ref.id),
    chat: { conversationId: p.chatId },
    ownThreads: p.ownThreads,
    ownSettings: hasOwn(p),
  });

  const hasOwn = (p: ProjectState) =>
    Object.keys(p.overrides.kinds).length > 0 ||
    p.overrides.council !== null ||
    p.overrides.finishLine !== null;

  const settings = (p: ProjectState): CodeProjectSettingsResponse => ({
    project: p.ref,
    ownThreads: p.ownThreads,
    overrides: p.overrides,
    setup: SoftwareSetupSaved.parse({
      kinds: {
        backend: { builder: { provider: 'codex', model: 'gpt-6', effort: 'medium', modelLabel: 'GPT-6' } },
        bugfix: {
          builder: {
            provider: 'claudeAgent',
            model: 'claude-sonnet-5-5',
            effort: 'medium',
            modelLabel: 'Sonnet 5.5',
          },
        },
      },
      rules: { finishLines: [{ repo: 'example/whombat', finishLine: 'beta' }] },
      updatedAt: at('09:00', -3),
    }),
    options: null,
    t3: 'ready',
    council: [
      { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high', modelLabel: 'Opus 5.5' },
      { provider: 'gemini', model: 'gemini-4-neon', effort: 'high', modelLabel: 'Gemini 4 Neon' },
    ],
  });

  const tile = (
    tileId: CodeTile,
    codeProjectId: string | null,
    range: 'today' | 'week',
  ): CodeTileResponse => {
    const inProject = !codeProjectId || codeProjectId === CODE_PROJECT_IDS.whombat;
    const changes = inProject ? changesWorld() : [];
    const week = range === 'week';
    switch (tileId) {
      case 'landed':
        return { tile: tileId, range, changes };
      case 'fixes':
        return { tile: tileId, range, changes: changes.filter((c) => c.kind === 'fix') };
      case 'features':
        return { tile: tileId, range, changes: changes.filter((c) => c.kind === 'feature') };
      case 'issues':
        return {
          tile: tileId,
          range,
          issues: inProject
            ? [
                {
                  number: 388,
                  repo: 'example/whombat',
                  title: 'Chat jumps to the top after a push',
                  closedAt: at('10:12'),
                  url: 'https://github.com/example/whombat/issues/388',
                },
                ...(week
                  ? [
                      {
                        number: 371,
                        repo: 'example/whombat',
                        title: 'Dutch date words are English',
                        closedAt: at('15:40', -2),
                        url: 'https://github.com/example/whombat/issues/371',
                      },
                    ]
                  : []),
              ]
            : [],
        };
      case 'beta':
        return {
          tile: tileId,
          range,
          beta: inProject
            ? [
                {
                  sha: 'e5f6a7b',
                  title: 'Projects place, step one',
                  landedAt: at('10:02'),
                  betaAt: at('11:05'),
                  version: '0.402.0',
                  url: 'https://github.com/example/whombat/commit/e5f6a7b',
                },
              ]
            : [],
        };
      case 'settled':
        return {
          tile: tileId,
          range,
          settled: settle.log.filter((s) => !codeProjectId || s.codeProjectId === codeProjectId),
        };
    }
  };

  const conversationOf = (id: string, p: ProjectState): Conversation => ({
    id,
    burrowId: BURROW_ID,
    kind: 'dm',
    slug: `neo--mara--code-project-${p.ref.id}`,
    title: assistantAgent().name,
    topic: '',
    actions: [],
    prNumber: null,
    repoId: null,
    createdAt: at('09:00', -2),
    lastMessageAt: chats.get(id)?.roots.at(-1)?.createdAt ?? null,
  });
  const summaryOf = (c: Conversation): ConversationSummary => ({
    id: c.id,
    kind: c.kind,
    slug: c.slug,
    title: c.title,
    link: { type: 'chat', id: c.id },
    unread: 0,
    mentions: 0,
    prNumber: null,
    lastMessageAt: c.lastMessageAt,
  });
  const projectOfChat = (conversationId: string | undefined) =>
    projects.find((p) => p.chatId && p.chatId === conversationId) ?? null;
  const rootOf = (messageId: string | undefined) => {
    for (const [conversationId, c] of chats) {
      const root = c.roots.find((r) => r.id === messageId);
      if (root) return { conversationId, chat: c, root };
    }
    return null;
  };

  /** Neo answers in the project chat a moment later, as a turn against a real Whombat. */
  const answerLater = (conversationId: string, threadRootId: string | null) =>
    setTimer(() => {
      const c = chats.get(conversationId);
      if (!c) return;
      const reply = message(
        conversationId,
        agentId,
        now().toISOString(),
        'Got it. I’ll look and come back to you here.',
        {
          threadRootId,
        },
      );
      if (threadRootId) c.replies.set(threadRootId, [...(c.replies.get(threadRootId) ?? []), reply]);
      else c.roots.push(reply);
      emit(`conv:${conversationId}`, { type: 'message.created', message: reply });
    }, replyDelayMs);

  async function bodyOf<T>(init: RequestInit | undefined): Promise<T> {
    return JSON.parse(String(init?.body ?? '{}')) as T;
  }

  return {
    async handle(id, params, init, url) {
      if (!id) return null;
      if (id.startsWith('codeProjects.')) {
        const p = byId(params.codeProjectId);
        switch (id) {
          case 'codeProjects.list':
            return json(list());
          case 'codeProjects.get':
            return p ? json(page(p)) : missing('That project');
          case 'codeProjects.tile': {
            const range = url.searchParams.get('range') === 'week' ? 'week' : 'today';
            return json(tile(params.tile as CodeTile, url.searchParams.get('codeProjectId'), range));
          }
          case 'codeProjects.hand': {
            if (!p) return missing('That project');
            const b = await bodyOf<{ threadId: string; handed: boolean }>(init);
            const from = b.handed ? p.own : p.handed;
            const found = from.find((c) => c.threadId === b.threadId);
            if (!found) return missing('That thread');
            const moved: CodeThreadCard = {
              ...found,
              state: b.handed ? 'handed' : 'shown',
              handedAt: b.handed ? now().toISOString() : null,
            };
            if (b.handed) {
              p.own = p.own.filter((c) => c.threadId !== b.threadId);
              p.handed = [...p.handed, moved];
            } else {
              p.handed = p.handed.filter((c) => c.threadId !== b.threadId);
              p.own = [...p.own, moved];
            }
            p.asks = p.asks.map((a) => (a.threadId === b.threadId ? { ...a, state: moved.state } : a));
            const did = {
              threadId: moved.threadId,
              title: moved.title,
              codeProjectId: p.ref.id,
              at: now().toISOString(),
            };
            settle.did = [
              b.handed ? { kind: 'handed', ...did, how: 'person' } : { kind: 'taken_back', ...did },
              ...settle.did,
            ];
            return json({ ok: true, eventId: null });
          }
          case 'codeProjects.answer': {
            if (!p) return missing('That project');
            const b = await bodyOf<{ threadId: string }>(init);
            const ask = p.asks.find((a) => a.threadId === b.threadId && a.state === 'handed');
            if (!ask)
              return json(
                { error: { code: 'conflict', message: 'It doesn’t wait for that any more.' } },
                409,
              );
            p.asks = p.asks.filter((a) => a !== ask);
            p.handed = p.handed.map((c) =>
              c.threadId === b.threadId
                ? { ...c, status: 'working', activity: 'Going on with your answer' }
                : c,
            );
            return json({ ok: true });
          }
          case 'codeProjects.settle': {
            const b = await bodyOf<{ threads: { threadId: string }[] }>(init);
            const settled: string[] = [];
            const refused: { threadId: string; why: string }[] = [];
            for (const { threadId } of b.threads) {
              const quiet = settle.quiet.find((q) => q.threadId === threadId);
              if (!quiet) {
                refused.push({ threadId, why: 'It isn’t quiet any more.' });
                continue;
              }
              settle.quiet = settle.quiet.filter((q) => q !== quiet);
              settle.log = [
                {
                  threadId,
                  title: quiet.title,
                  origin: quiet.origin,
                  why: 'person',
                  at: now().toISOString(),
                  codeProjectId: quiet.codeProjectId,
                },
                ...settle.log,
              ];
              if (quiet.codeProjectId)
                settledToday[quiet.codeProjectId] = (settledToday[quiet.codeProjectId] ?? 0) + 1;
              settled.push(threadId);
            }
            return json({ settled, refused });
          }
          case 'codeProjects.favorite': {
            if (!p) return missing('That project');
            const b = await bodyOf<{ favorite: boolean }>(init);
            p.ref = { ...p.ref, favorite: b.favorite };
            return json({ ok: true, favorite: b.favorite });
          }
          case 'codeProjects.chat': {
            if (!p) return missing('That project');
            if (!p.chatId) {
              p.chatId = `cnv_fixture-code-${p.ref.id.slice(4)}`;
              chats.set(p.chatId, { roots: [], replies: new Map() });
            }
            return json({ conversationId: p.chatId });
          }
          case 'codeProjects.visit': {
            const since = lastVisit;
            lastVisit = now().toISOString();
            const first = !visited;
            visited = true;
            const briefing: ProjectBriefing = {
              since,
              at: lastVisit,
              updates: first ? briefingWorld() : [],
            };
            return json(briefing);
          }
          case 'codeProjects.manage': {
            if (!p?.board) return missing('That project');
            const b = await bodyOf<ManageProjectBody>(init);
            const changed = manageBoard(p, p.board, b);
            if (typeof changed === 'string')
              return json({ error: { code: 'conflict', message: changed } }, 409);
            p.board = { ...changed, revision: p.board.revision + 1 };
            return json({ ok: true });
          }
          case 'codeProjects.morning': {
            const b = await bodyOf<ProjectMorning>(init);
            if (b.revision !== morning.revision)
              return json({ error: { code: 'conflict', message: 'The briefing changed meanwhile.' } }, 409);
            morning = { revision: morning.revision + 1, enabled: b.enabled, hour: b.hour };
            return json(morning);
          }
          case 'codeProjects.settings':
            return p ? json(settings(p)) : missing('That project');
          case 'codeProjects.saveSettings': {
            if (!p) return missing('That project');
            const b = await bodyOf<{ ownThreads?: boolean; overrides?: unknown }>(init);
            if (b.ownThreads !== undefined) p.ownThreads = b.ownThreads;
            if (b.overrides !== undefined) p.overrides = ProjectSoftwareOverrides.parse(b.overrides);
            return json(settings(p));
          }
          default:
            return null;
        }
      }

      // The project chats: their conversation, messages, threads and what Mara sends there.
      const conversationId = params.conversationId;
      const chatProject = projectOfChat(conversationId);
      switch (id) {
        case 'conversations.get': {
          if (!chatProject || !conversationId) return null;
          const conversation = conversationOf(conversationId, chatProject);
          return json({ conversation, summary: summaryOf(conversation), pr: null, lastReadMessageId: null });
        }
        case 'messages.list': {
          const c = conversationId ? chats.get(conversationId) : null;
          if (!chatProject || !c) return null;
          if (url.searchParams.has('before')) return json({ messages: [], before: null, hasMore: false });
          return json({ messages: c.roots, before: null, hasMore: false });
        }
        case 'messages.thread': {
          const found = rootOf(params.messageId);
          if (!found) return null;
          const p = projectOfChat(found.conversationId);
          return json({
            root: found.root,
            replies: found.chat.replies.get(found.root.id) ?? [],
            conversationId: found.conversationId,
            where: p?.ref.name ?? 'Projects',
            topic: null,
            more: null,
          });
        }
        case 'messages.send': {
          const c = conversationId ? chats.get(conversationId) : null;
          if (!chatProject || !c || !conversationId) return null;
          const b = await bodyOf<{ text: string; threadRootId?: string | null; clientId?: string }>(init);
          const rootId = b.threadRootId ?? null;
          const sent = message(conversationId, mara.id, now().toISOString(), b.text, {
            threadRootId: rootId,
            clientId: b.clientId ?? null,
          });
          if (rootId) {
            const root = c.roots.find((r) => r.id === rootId);
            if (!root) return missing('That thread');
            c.replies.set(rootId, [...(c.replies.get(rootId) ?? []), sent]);
          } else c.roots.push(sent);
          emit(`conv:${conversationId}`, { type: 'message.created', message: sent });
          answerLater(conversationId, rootId);
          return json({ message: sent, dispatches: [] }, 201);
        }
        default:
          return null;
      }
    },
  };
}
