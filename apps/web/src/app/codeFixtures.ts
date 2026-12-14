/**
 * Software work in fixture mode (option `code`, `VITE_FIXTURE_CODE=1` or `whombat:fixture-code`): five of Mara's
 * threads of the Chat, each with work going on from it, so Chat's rows show every kind of work line, newest work first:
 *
 * - a council at work on the Settings page, 2 of its 3 members answered (its live card in the thread);
 * - T3 Code fixing the empty backup page, running the tests, with pull request #48;
 * - the Vault checklist, 2 of 5 tasks done, one needing Mara's OK (its card in the thread);
 * - T3 Code's invoice change in another repository, waiting for the checks on #212;
 * - yesterday's first-start work in a third repository, settled when its pull request merged;
 * - four software projects Neo runs (Whombat projects.md): Whombat Home stage two at step 5 of 8, its frontend with the
 *   second reviewer (its task list and two helpers at work), and the screens' remote control stopped at step 2 because
 *   it didn't pass review and checks, each with its work on top of the thread; the shop's speed-up, a project of one
 *   step being built (its task 1 of 8); and the shop's guest Wi-Fi page, its roadmap waiting for Mara's Go ahead. Every
 *   one but the screens has its plan with its project (`plans`): its card in the chat and its pane beside the thread.
 *
 * T3 Code's jobs show their stage track and parts in their threads; `jobs` adds a job in every state of that view.
 * Times count back from when the world was made.
 */
import type {
  ChatThreadRepo,
  CouncilCard,
  CouncilCardMember,
  DelegationCard,
  Handoff,
  Message,
  MessageCard,
  Plan,
  PlanProject,
  PlanProjectStep,
  PlanStep,
  ProjectWork,
  ThreadSettle,
  ThreadWork,
} from '@whombat/core';
import { HANDOFF_COUNCIL_STEP } from '@whombat/core';
import {
  BURROW_ID,
  JOB_RESULT_REPORT,
  type JobFixture,
  type JobFixtureState,
  jobFixture,
  jobResultFixture,
  jobSteps,
} from '@whombat/fixtures';
import { fixtureDelegation, fixtureTasks } from './delegationFixtures';
import { ASSISTANT_NAME } from './oneFixtures';

export const CODE_COUNCIL_THREAD = 'msg_chat-code-settings';
export const CODE_HANDOFF_THREAD = 'msg_chat-code-backup';
export const CODE_TASKS_THREAD = 'msg_chat-code-vault';
export const CODE_CHECKS_THREAD = 'msg_chat-code-invoice';
export const CODE_SETTLED_THREAD = 'msg_chat-code-boot';
/** The threads of the projects Neo runs: one at work, one paused. */
export const CODE_PROJECT_THREAD = 'msg_chat-code-project';
export const CODE_PROJECT_PAUSED_THREAD = 'msg_chat-code-project-paused';
/** A project of one step at work, and one whose roadmap waits for Mara's Go ahead. */
export const CODE_PROJECT_SPEED_THREAD = 'msg_chat-code-project-speed';
export const CODE_PROJECT_ROADMAP_THREAD = 'msg_chat-code-project-roadmap';
/** The projects' plans: their cards in the chat and their panes (`?plan=`). */
export const CODE_PROJECT_PLANS = {
  home: 'pln_fixture-home2',
  speed: 'pln_fixture-speed',
  roadmap: 'pln_fixture-guest-wifi',
} as const;
/** The visual suite's switch for the software work (as `whombat:fixture-council`); `jobs` adds a job in every state. */
export const CODE_FIXTURE_KEY = 'whombat:fixture-code';

/** The job threads `VITE_FIXTURE_CODE=jobs` adds, one per state of the job view. */
export const CODE_JOB_THREADS: Record<Exclude<JobFixtureState, 'tests' | 'checks'>, string> = {
  reading: 'msg_chat-code-job-reading',
  plan: 'msg_chat-code-job-plan',
  editing: 'msg_chat-code-job-editing',
  fixing: 'msg_chat-code-job-fixing',
  question: 'msg_chat-code-job-question',
  needs_ok: 'msg_chat-code-job-needs-ok',
  merged: 'msg_chat-code-job-merged',
};

/**
 * The job-result threads `VITE_FIXTURE_CODE=jobs` adds (job-result mockup): T3 Code's report as a message with three
 * points left for Mara, the same report with two of them answered and T3 Code on them, and a job whose council is
 * reviewing what T3 Code wasn't sure about.
 */
export const CODE_RESULT_THREADS = {
  result: 'msg_chat-code-job-result',
  sent: 'msg_chat-code-job-result-sent',
  council: 'msg_chat-code-job-council',
} as const;

/** Whether Chat also holds a job in every state of the job view: `VITE_FIXTURE_CODE=jobs` or the visual switch. */
export function codeJobsSeeded(): boolean {
  if (import.meta.env.VITE_FIXTURE_CODE === 'jobs') return true;
  try {
    return typeof localStorage !== 'undefined' && localStorage.getItem(CODE_FIXTURE_KEY) === 'jobs';
  } catch {
    return false;
  }
}

/** Whether Chat holds the software work: the option, else `VITE_FIXTURE_CODE=1` or the visual suite's switch. */
export function codeSeeded(option: boolean | undefined): boolean {
  if (option !== undefined) return option;
  if (import.meta.env.VITE_FIXTURE_CODE === '1' || import.meta.env.VITE_FIXTURE_CODE === 'jobs') return true;
  try {
    const v = typeof localStorage !== 'undefined' ? localStorage.getItem(CODE_FIXTURE_KEY) : null;
    return v === '1' || v === 'jobs';
  } catch {
    return false;
  }
}

type MakeMessage = (over: Partial<Message> & Pick<Message, 'id' | 'authorId' | 'createdAt'>) => Message;

const GH = 'https://github.com/acmehq';
const T3 = 'http://thetitan:3773/env-1';

export interface CodeWorld {
  messages: Message[];
  /** A council's or checklist's progress, by thread. */
  work: Map<string, ThreadWork>;
  handoffs: Handoff[];
  /** The projects at work, each one's work on top of its thread (`conversations.handoffs`' `projects`). */
  projects: ProjectWork[];
  /** The projects' plans, each with its project (`plans.get`); their cards are in the threads. */
  plans: Plan[];
  settled: [string, ThreadSettle][];
  /** The repository a thread's work is in, by thread: its row's icon. */
  repos: Map<string, ChatThreadRepo>;
}

export function codeWorld({
  made,
  person,
  bot,
  message,
  conversationId,
}: {
  made: number;
  person: Message['authorId'];
  bot: Message['authorId'];
  message: MakeMessage;
  conversationId: string;
}): CodeWorld {
  const ago = (minutes: number) => new Date(made - minutes * 60_000).toISOString();
  const thread = (root: string, minutes: number, ask: string, answers: [number, string, MessageCard?][]) => [
    message({ id: root as Message['id'], authorId: person, createdAt: ago(minutes), text: ask }),
    ...answers.map(([at, text, card], i) =>
      message({
        id: `${root}-${i + 1}` as Message['id'],
        authorId: bot,
        createdAt: ago(at),
        threadRootId: root as Message['id'],
        text,
        ...(card ? { card } : {}),
      }),
    ),
  ];
  const planCard = (plan: Plan) => ({ kind: 'plan', plan }) as MessageCard;
  const member = (
    n: number,
    who: Pick<CouncilCardMember, 'name' | 'provider' | 'mark'>,
    over: Partial<CouncilCardMember>,
  ): CouncilCardMember => ({
    id: `cnm_fixturecode${n}` as CouncilCardMember['id'],
    ...who,
    role: 'member',
    state: 'done',
    score: null,
    verdict: null,
    since: ago(12),
    endedAt: null,
    step: null,
    url: null,
    answer: null,
    ...over,
  });
  const council: CouncilCard = {
    kind: 'council',
    councilId: 'cnl_fixturecodesettings' as CouncilCard['councilId'],
    title: 'Make the Settings page calmer',
    what: 'improve',
    stage: 'research',
    round: 1,
    roundsMax: 3,
    target: 9,
    live: true,
    members: [
      member(
        1,
        { name: 'GPT 6.1 Sol', provider: 'Codex', mark: 'openai' },
        {
          score: 7,
          verdict: 'changes',
          endedAt: ago(6),
          answer:
            'Too many sections on one page. Group them into four and put the rare ones under Advanced. 7/10.',
        },
      ),
      member(
        2,
        { name: 'Claude Opus 5.5', provider: 'Claude', mark: 'claude' },
        {
          state: 'working',
          step: 'Reading the Settings screens',
        },
      ),
      member(
        3,
        { name: 'Muse Wonder', provider: 'Muse Code', mark: null },
        {
          score: 9,
          verdict: 'agree',
          endedAt: ago(9),
          answer: 'Mostly fine. “System” should be “This Whombat”, and the switches need more room. 9/10.',
        },
      ),
    ],
    history: [],
    plan: null,
    shots: [],
    outcome: null,
    startedAt: ago(12),
    endedAt: null,
  };
  const t = fixtureTasks('codevault');
  const tasks: DelegationCard = fixtureDelegation(ago, {
    delegationId: 'dlg_fixturecodevault' as DelegationCard['delegationId'],
    title: 'Split the Vault work into five tasks',
    stage: 'working',
    startedAt: ago(45),
    handedAt: ago(41),
    tasks: [
      t(1, 'Group sign-ins by service', {
        state: 'done',
        checks: 'passing',
        merge: 'merged',
        program: 'Claude',
        since: ago(41),
        endedAt: ago(30),
        branch: 'delegate/vault-groups',
        pr: `${GH}/whombat/pull/51`,
      }),
      t(2, 'Show when a key was last used', {
        state: 'done',
        checks: 'passing',
        merge: 'merged',
        program: 'Claude',
        since: ago(41),
        endedAt: ago(22),
        branch: 'delegate/vault-last-used',
        pr: `${GH}/whombat/pull/52`,
      }),
      t(3, 'Ask before sharing a key', {
        state: 'working',
        pending: 'approval',
        program: 'Codex',
        step: 'Waiting for your OK to push',
        since: ago(30),
        url: `${T3}/vault-share`,
        branch: 'delegate/vault-share',
      }),
      t(4, 'Plainer words on the Vault page', { state: 'queued', after: 3 }),
      t(5, 'Search the Vault', { state: 'queued', after: 1 }),
    ],
  });

  // The projects' plans, each with its project: the shop's speed-up (one step at work), Whombat Home stage two (step 5
  // of 8, four landed) and the guest Wi-Fi page (its roadmap waiting for the Go ahead). Made-up repositories.
  const planStep = (
    id: string,
    title: string,
    state: PlanStep['state'],
    stateLabel: string,
    minutes: number,
  ): PlanStep => ({
    id: id as PlanStep['id'],
    title,
    state,
    stateLabel,
    runId: null,
    approvalId: null,
    automationRunId: null,
    dispatchId: null,
    note: null,
    updatedAt: ago(minutes),
    refs: { runNumber: null, approvalNumber: null, automationRunNumber: null },
  });
  const projectStep = (stepId: string, over: Partial<PlanProjectStep>): PlanProjectStep => ({
    stepId: stepId as PlanProjectStep['stepId'],
    state: 'queued',
    kinds: ['frontend'],
    builder: 'Gemini 4 Neon',
    reviewers: ['Opus 5.5'],
    council: false,
    repo: null,
    landedAt: null,
    inBetaAt: null,
    summary: null,
    measure: null,
    change: null,
    byHand: null,
    ...over,
  });
  const projectPlan = (
    id: string,
    root: string,
    title: string,
    minutes: number,
    steps: PlanStep[],
    project: PlanProject,
  ): Plan => ({
    id: id as Plan['id'],
    burrowId: BURROW_ID as Plan['burrowId'],
    title,
    due: null,
    conversationId: conversationId as Plan['conversationId'],
    canvasId: null,
    canvasSlug: null,
    steps,
    updatedAt: ago(Math.min(minutes, 3)),
    createdById: bot as Plan['createdById'],
    createdAt: ago(minutes),
    source: { messageId: root as Message['id'], threadRootId: root as Message['id'] },
    messageId: `${root}-1` as Message['id'],
    project,
  });
  const event = (
    minutes: number,
    kind: PlanProject['history'][number]['kind'],
    n: number | null = null,
  ): PlanProject['history'][number] => ({ at: ago(minutes), kind, n, text: null });
  const speedPlan = projectPlan(
    CODE_PROJECT_PLANS.speed,
    CODE_PROJECT_SPEED_THREAD,
    'Speed up the shop',
    29,
    [
      planStep(
        'stp_fixture-speed-1',
        'Measure the busiest pages and try competing ways to speed them up',
        'active',
        'Optimisation · Building',
        27,
      ),
    ],
    {
      id: 'prj_fixturespeed',
      state: 'running',
      repo: 'example/shop' as PlanProject['repo'],
      goal: 'Prove real speed-ups on the shop’s busiest pages against real-world baselines, keeping every feature, correctness and safety. 100× is a stretch goal, not a promise.',
      request: CODE_PROJECT_SPEED_THREAD as PlanProject['request'],
      startedAt: ago(29),
      endedAt: null,
      steps: [
        projectStep('stp_fixture-speed-1', {
          state: 'working',
          kinds: ['optimisation'],
          council: true,
        }),
      ],
      history: [event(27, 'started', 1), event(29, 'approved'), event(29.5, 'made')],
    },
  );
  const homeTitles = [
    'Rooms in the data model',
    'Scenes in the data model',
    'Scenes on the phone',
    'Scenes on the web',
    'Rooms page',
    'Scenes on the start page',
    'A calmer start page',
    'Polish and Dutch words',
  ];
  const homeKinds: PlanProjectStep['kinds'][] = [
    ['contract', 'backend'],
    ['backend'],
    ['frontend'],
    ['frontend'],
    ['frontend'],
    ['frontend'],
    ['design', 'frontend'],
    ['frontend'],
  ];
  const homeResults: Partial<PlanProjectStep>[] = [
    {
      summary: 'Rooms are stored with their devices, and the phone and the web read them the same way.',
      change: 'https://github.com/example/home/pull/31',
      landedAt: ago(26 * 60),
      inBetaAt: ago(25 * 60),
    },
    {
      summary: 'Scenes are stored with what each one switches, and they run on the box itself.',
      change: 'https://github.com/example/home/pull/34',
      landedAt: ago(20 * 60),
      inBetaAt: ago(19 * 60),
    },
    {
      summary: 'The phone lists the scenes and runs one with a tap.',
      change: 'https://github.com/example/home/pull/37',
      landedAt: ago(8 * 60),
      inBetaAt: ago(7 * 60),
      byHand: 'pair the phone again after it updates, so it sees the scenes.',
    },
    {
      summary: 'The web lists the scenes beside the rooms and runs one with a click.',
      change: 'https://github.com/example/home/pull/39',
      landedAt: ago(3 * 60 + 10),
    },
  ];
  const homeIds = homeTitles.map((_, i) => `stp_fixture-home2-${i + 1}`);
  const homePlan = projectPlan(
    CODE_PROJECT_PLANS.home,
    CODE_PROJECT_THREAD,
    'Whombat Home stage two',
    27 * 60,
    homeTitles.map((title, i) =>
      planStep(
        homeIds[i] as string,
        title,
        i < 4 ? 'done' : i === 4 ? 'active' : 'queued',
        i < 4 ? 'Done' : i === 4 ? 'Frontend · Being reviewed' : 'Queued',
        i < 4 ? 3 * 60 : 25,
      ),
    ),
    {
      id: 'prj_fixturehome2',
      state: 'running',
      repo: 'example/home' as PlanProject['repo'],
      goal: 'Rooms and scenes on the phone and the web, and a start page that shows only what matters now.',
      request: CODE_PROJECT_THREAD as PlanProject['request'],
      startedAt: ago(27 * 60 - 5),
      endedAt: null,
      steps: homeIds.map((stepId, i) =>
        projectStep(stepId, {
          state: i < 3 ? 'inBeta' : i === 3 ? 'landed' : i === 4 ? 'working' : 'queued',
          kinds: homeKinds[i] ?? ['frontend'],
          builder: i % 2 ? 'Gemini 4 Neon' : 'GPT 6.1 Sol',
          reviewers: i === 4 ? ['Opus 5.5', 'GPT 6.1 Sol'] : ['Opus 5.5'],
          ...(homeResults[i] ?? {}),
        }),
      ),
      history: [
        event(25, 'started', 5),
        event(3 * 60 + 10, 'landed', 4),
        event(7 * 60, 'inBeta', 3),
        event(8 * 60, 'landed', 3),
        event(19 * 60, 'inBeta', 2),
        event(20 * 60, 'landed', 2),
        event(25 * 60, 'inBeta', 1),
        event(26 * 60, 'landed', 1),
        event(27 * 60 - 5, 'approved'),
        event(27 * 60, 'made'),
      ],
    },
  );
  const roadmapIds = ['stp_fixture-wifi-1', 'stp_fixture-wifi-2', 'stp_fixture-wifi-3'];
  const roadmapPlan = projectPlan(
    CODE_PROJECT_PLANS.roadmap,
    CODE_PROJECT_ROADMAP_THREAD,
    'Guest Wi-Fi page',
    2,
    [
      planStep(
        roadmapIds[0] as string,
        'Wi-Fi details in the shop’s settings',
        'gate',
        'Needs your go-ahead',
        2,
      ),
      planStep(roadmapIds[1] as string, 'QR code and share screen', 'queued', 'Queued', 2),
      planStep(roadmapIds[2] as string, 'A link to it from the admin’s start page', 'queued', 'Queued', 2),
    ],
    {
      id: 'prj_fixtureguestwifi',
      state: 'roadmap',
      repo: 'example/shop' as PlanProject['repo'],
      goal: 'Staff show guests a QR code for the Wi-Fi from the shop’s admin, or share it to their phone.',
      request: CODE_PROJECT_ROADMAP_THREAD as PlanProject['request'],
      startedAt: null,
      endedAt: null,
      steps: roadmapIds.map((stepId, i) =>
        projectStep(stepId, { kinds: i === 0 ? ['backend'] : ['frontend'] }),
      ),
      history: [event(2, 'made')],
    },
  );
  const plans = [speedPlan, homePlan, roadmapPlan];

  const messages = [
    ...thread(
      CODE_PROJECT_PAUSED_THREAD,
      30 * 60,
      'Let me control Whombat Home from the screens in the house.',
      [
        [29 * 60, 'The roadmap has 4 steps. I’ll start once you say Go ahead.'],
        [
          3 * 60,
          'I stopped it at step 2: it didn’t pass review and checks after several tries. Tell me how to go on.',
        ],
      ],
    ),
    ...thread(
      CODE_PROJECT_THREAD,
      28 * 60,
      'Build stage two of Whombat Home: rooms, scenes and a calmer start page.',
      [
        [27 * 60, 'The roadmap has 8 steps. I’ll start once you say Go ahead.', planCard(homePlan)],
        [3 * 60, 'Step 4 landed: scenes work on the phone and the web. Step 5, the rooms page, is next.'],
        [25, 'The rooms page is built. A second reviewer is checking it now.'],
      ],
    ),
    ...thread(
      CODE_SETTLED_THREAD,
      26 * 60,
      'The first start of AcmeOS takes almost two minutes. Can it be faster?',
      [
        [25 * 60, 'I’ll have T3 Code look at what runs at the first start.'],
        [21 * 60, 'Merged: the first start takes 40 seconds now. It waits for the network only once.'],
      ],
    ),
    ...thread(CODE_PROJECT_SPEED_THREAD, 30, 'Make the shop 100× faster.', [
      [
        29,
        'Started. Gemini 4 Neon first measures where the shop is really slow, then tries bold ideas, with the council checking the method and the results. I’ll tell you when there’s something to see.',
        planCard(speedPlan),
      ],
    ]),
    ...thread(CODE_TASKS_THREAD, 50, 'Split the Vault work into tasks and build them.', [
      [45, 'Here are five tasks. Tick what to hand over.', tasks as MessageCard],
    ]),
    ...thread(CODE_CHECKS_THREAD, 40, 'Acme Desk invoices should show the order number.', [
      [38, 'I’ve asked T3 Code to add it to the invoice emails.'],
      [6, 'It’s in pull request #212. GitHub is checking it now.'],
    ]),
    ...thread(CODE_COUNCIL_THREAD, 14, 'Can the council look at the Settings page? It feels cluttered.', [
      [
        12,
        'I’ve asked three models to look at the Settings page. I’ll bring you one plan.',
        council as MessageCard,
      ],
    ]),
    ...thread(
      CODE_PROJECT_ROADMAP_THREAD,
      3,
      'Add a guest Wi-Fi page to the shop’s admin: a QR code and a way to share it.',
      [[2, 'Here’s the roadmap: three steps. I’ll start once you say Go ahead.', planCard(roadmapPlan)]],
    ),
    ...thread(CODE_HANDOFF_THREAD, 9, 'The backup page has been empty since yesterday, can you fix it?', [
      [
        8,
        'It’s a bug in Whombat: the page reads the old list. I’ll fix it in T3 Code and open a pull request.',
      ],
    ]),
  ];

  const work = new Map<string, ThreadWork>([
    [
      CODE_COUNCIL_THREAD,
      {
        kind: 'council',
        stage: 'research',
        answered: 2,
        of: 3,
        members: [
          { mark: 'openai', letter: 'G', working: false },
          { mark: 'claude', letter: 'C', working: true },
          { mark: null, letter: 'M', working: false },
        ],
        since: ago(12),
      },
    ],
    [CODE_TASKS_THREAD, { kind: 'tasks', done: 2, total: 5, working: 1, needsYou: true, since: ago(41) }],
  ]);
  const handoff = (over: Partial<Handoff> & Pick<Handoff, 'id' | 'rootId' | 'title' | 'state'>): Handoff => ({
    to: 't3code',
    conversationId: conversationId as Handoff['conversationId'],
    agentId: bot as Handoff['agentId'],
    since: ago(8),
    endedAt: null,
    outcome: null,
    steps: [],
    asks: null,
    pullRequests: [],
    program: 'Codex · gpt-5.5',
    url: `${T3}/${over.id}`,
    ...over,
  });
  const handoffs: Handoff[] = [
    handoff({
      id: 'mcp:code-backup',
      rootId: CODE_HANDOFF_THREAD as Handoff['rootId'],
      title: `${ASSISTANT_NAME} - Fix the empty backup page`,
      ...pr(jobFixture('tests', made, 7.5), 'whombat', 48),
      state: 'working',
      since: ago(7.5),
      steps: [
        { text: 'Finding the cause', detail: null, done: true },
        { text: 'Writing the fix', detail: 'apps/web/src/features/backups/BackupList.tsx', done: true },
        { text: 'Running the tests', detail: 'pnpm --filter @whombat/web test', done: false },
      ],
      pullRequests: [`${GH}/whombat/pull/48`],
    }),
    handoff({
      id: 'mcp:code-invoice',
      rootId: CODE_CHECKS_THREAD as Handoff['rootId'],
      title: `${ASSISTANT_NAME} - Add the order number to invoice emails`,
      ...pr(jobFixture('checks', made, 38), 'tracker-web', 212),
      state: 'checks',
      since: ago(38),
      steps: [{ text: 'Writing the change', detail: null, done: true }],
      pullRequests: [`${GH}/tracker-web/pull/212`],
    }),
  ];
  const project = (
    over: Partial<ProjectWork> & Pick<ProjectWork, 'id' | 'rootId' | 'title'>,
  ): ProjectWork => ({
    conversationId: conversationId as ProjectWork['conversationId'],
    agentId: bot as ProjectWork['agentId'],
    state: 'running',
    needsYou: false,
    live: false,
    steps: 8,
    done: 4,
    step: null,
    label: null,
    waiting: null,
    activity: null,
    activityAt: null,
    thread: null,
    ...over,
  });
  const projects: ProjectWork[] = [
    project({
      id: 'prj_fixturehome2',
      rootId: CODE_PROJECT_THREAD as ProjectWork['rootId'],
      title: 'Whombat Home stage two',
      live: true,
      step: { n: 5, title: 'Rooms page' },
      label: 'Frontend · Being reviewed',
      activity: 'Reviewer: Running the tests · Checking RoomsPage.tsx',
      activityAt: ago(3),
      thread: {
        kind: 'review',
        title: 'Review - Rooms page',
        url: `${T3}/review-rooms-page`,
        program: 'Claude · claude-opus-5-5',
        since: ago(22),
      },
      // What the reviewer does now, shown on top of the thread.
      phase: 'review',
      tasks: [
        { text: 'Read the rooms page change', state: 'done' },
        { text: 'Check the room cards in light and dark', state: 'done' },
        { text: 'Check what an empty room shows', state: 'now' },
        { text: 'Try the page at phone width', state: 'next' },
        { text: 'Write the review', state: 'next' },
      ],
      helpers: [
        // i18n-ignore: the made-up world's helpers, as a T3 Code worker names them
        { title: 'Running the web tests', kind: 'shell', state: 'working', since: ago(4) },
        // i18n-ignore: the made-up world's helpers
        { title: 'Helper checking the Dutch words', kind: 'subagent', state: 'working', since: ago(1) },
      ],
      // i18n-ignore: the made-up roadmap's next step
      next: { n: 6, title: 'Scenes on the start page' },
      planId: CODE_PROJECT_PLANS.home as ProjectWork['planId'],
      control: 'pause',
    }),
    project({
      id: 'prj_fixturespeed',
      rootId: CODE_PROJECT_SPEED_THREAD as ProjectWork['rootId'],
      title: 'Speed up the shop',
      live: true,
      steps: 1,
      done: 0,
      step: { n: 1, title: 'Measure the busiest pages and try competing ways to speed them up' },
      label: 'Optimisation · Building',
      status: 'Building',
      activity: 'Reading the shop’s request logs',
      activityAt: ago(1),
      thread: {
        kind: 'lead',
        title: `${ASSISTANT_NAME} - Speed up the shop`,
        url: `${T3}/speed-up-the-shop`,
        program: 'Gemini · gemini-4-neon',
        since: ago(4),
      },
      phase: 'building',
      phaseAt: ago(27),
      // i18n-ignore: the made-up world's tasks, as a T3 Code worker writes them
      tasks: [
        { text: 'Pull the latest code and map the shop', state: 'now' },
        { text: 'Measure the busiest pages and find what is slow', state: 'next' },
        { text: 'Check the way it’s measured with the council', state: 'next' },
        { text: 'Try bold ideas for speeding them up', state: 'next' },
        { text: 'Check the chosen designs with the council', state: 'next' },
        { text: 'Build them and check they’re still correct', state: 'next' },
        { text: 'Measure again and have the council review it', state: 'next' },
        { text: 'Push the branch and open a draft review', state: 'next' },
      ],
      planId: CODE_PROJECT_PLANS.speed as ProjectWork['planId'],
      control: 'pause',
    }),
    project({
      id: 'prj_fixturescreens',
      rootId: CODE_PROJECT_PAUSED_THREAD as ProjectWork['rootId'],
      title: 'Whombat Home on the screens',
      state: 'paused',
      needsYou: true,
      steps: 4,
      done: 1,
      step: { n: 2, title: 'Remote control' },
      label: 'Backend · Paused',
      waiting: 'This step didn’t pass review and checks after several tries.',
      pausedAt: ago(40),
      control: 'tryAgain',
      thread: {
        kind: 'lead',
        title: `${ASSISTANT_NAME} - Remote control`,
        url: `${T3}/remote-control`,
        program: 'Codex · gpt-6.1-sol',
        since: ago(4 * 60),
      },
    }),
  ];
  // A job in every other state of the job view (`VITE_FIXTURE_CODE=jobs`).
  if (codeJobsSeeded()) {
    const jobs: [Exclude<JobFixtureState, 'tests' | 'checks'>, number, string, string, number | null][] = [
      ['reading', 2, 'Why does the search page load so slowly?', 'Find why search loads slowly', null],
      ['plan', 4, 'Can the invoice PDF follow dark mode?', 'Dark mode for the invoice PDF', null],
      ['editing', 11, 'Call Overview “Home” in the sidebar.', 'Rename Overview to Home', null],
      ['fixing', 22, 'Show each backup’s size in the list.', 'Show the backup size on each row', 49],
      ['question', 16, 'Move the backup page to the new list.', 'Move backups to the new list', null],
      ['needs_ok', 19, 'Fix the Vault search and push it.', 'Fix the Vault search', null],
      ['merged', 70, 'The login page is empty on Safari.', 'Fix the empty login page on Safari', 47],
    ];
    for (const [state, minutes, ask, title, number] of jobs) {
      const root = CODE_JOB_THREADS[state];
      messages.push(
        ...thread(root, minutes + 1, ask, [[minutes, 'I’ll have T3 Code do it and tell you how it went.']]),
      );
      const fixture = jobFixture(state, made, minutes);
      handoffs.push(
        handoff({
          id: `mcp:code-job-${state}`,
          rootId: root as Handoff['rootId'],
          title: `${ASSISTANT_NAME} - ${title}`,
          program: 'Claude · claude-opus-5-5',
          steps: jobSteps(state),
          ...(number ? pr(fixture, 'whombat', number) : fixture),
        }),
      );
    }
  }
  if (codeJobsSeeded()) {
    // T3 Code's report in the thread, under T3 Code's name; its job ended, so no line or parts of its own.
    const results: [keyof typeof CODE_RESULT_THREADS, number, string][] = [
      ['result', 60, 'Remove needless complexity from the repository.'],
      ['sent', 90, 'Clean up what nothing uses any more.'],
    ];
    for (const [which, minutes, ask] of results) {
      const root = CODE_RESULT_THREADS[which];
      const id = `${root}-2` as Message['id'];
      const ended = ago(minutes - 55);
      messages.push(
        ...thread(root, minutes, ask, [
          [minutes - 1, 'T3 Code is on it. Its report will appear here when it’s done.'],
        ]),
        message({
          id,
          authorId: bot,
          createdAt: ended,
          threadRootId: root as Message['id'],
          text: JOB_RESULT_REPORT,
          jobResult: jobResultFixture(ended, {
            handoffId: `mcp:code-${which}`,
            url: `${T3}/code-${which}`,
            sends:
              which === 'sent'
                ? [
                    {
                      at: ago(3),
                      answers: [
                        {
                          point: 1,
                          title: 'Keep the unused groundwork for moving boxes?',
                          choice: 'Remove',
                          words: null,
                        },
                        {
                          point: 2,
                          title: 'An unused screen for release details: missing or retired?',
                          choice: 'Keep it for later',
                          words: null,
                        },
                      ],
                      doneAt: null,
                      outcome: null,
                    },
                  ]
                : [],
          }),
        }),
      );
      if (which === 'result') {
        messages.push(
          message({
            id: `${root}-3` as Message['id'],
            authorId: bot,
            createdAt: ago(minutes - 55.5),
            threadRootId: root as Message['id'],
            text: 'The cleanup passed its tests. There are three choices for you in the report.',
          }),
        );
      }
      handoffs.push(
        handoff({
          id: `mcp:code-${which}`,
          rootId: root as Handoff['rootId'],
          title: `${ASSISTANT_NAME} - ${ask}`,
          state: 'ended',
          outcome: 'completed',
          since: ago(minutes - 1),
          endedAt: ended,
          program: 'Claude · claude-opus-5-5',
          resultMessageId: id,
        }),
      );
    }
    // A job whose council looks at what T3 Code wasn't sure about: the council's faces on its line.
    messages.push(
      ...thread(CODE_RESULT_THREADS.council, 50, 'Remove needless complexity from the tracker.', [
        [49, 'T3 Code is on it. Its report will appear here when it’s done.'],
      ]),
    );
    handoffs.push(
      handoff({
        id: 'mcp:code-council',
        rootId: CODE_RESULT_THREADS.council as Handoff['rootId'],
        title: `${ASSISTANT_NAME} - Remove needless complexity from the tracker`,
        state: 'working',
        since: ago(49),
        program: 'Claude · claude-opus-5-5',
        steps: [
          { text: 'Reading the repository', detail: null, done: true },
          { text: 'Removing unused code', detail: null, done: true },
          { text: 'Running the tests', detail: 'pnpm test', done: true },
          { text: HANDOFF_COUNCIL_STEP, detail: null, done: false },
        ],
      }),
    );
  }
  const settled: [string, ThreadSettle][] = [[CODE_SETTLED_THREAD, { at: ago(21 * 60), how: 'merged' }]];
  // Acme's shop has no icon of its own (its letter shows); the help desk's job says its repository in its title.
  const repos = new Map<string, ChatThreadRepo>([
    [CODE_TASKS_THREAD, { fullName: 'acme/shop', name: 'shop', iconUrl: null }],
    [CODE_CHECKS_THREAD, { fullName: 'acme/desk', name: 'desk', iconUrl: null }],
  ]);
  return { messages, work, handoffs, projects, plans, settled, repos };
}

/**
 * Go ahead on a project's roadmap in the made-up world: the project runs and its first step is at work. Changes the
 * plan in place, so its card in the thread says so too.
 */
export function projectGoAhead(plan: Plan, stepId: string, at: string): Plan {
  const project = plan.project;
  if (!project) return plan;
  plan.steps = plan.steps.map((s) =>
    s.id === stepId ? { ...s, state: 'active', stateLabel: 'Building', updatedAt: at } : s,
  );
  plan.updatedAt = at;
  plan.project = {
    ...project,
    state: 'running',
    startedAt: at,
    steps: project.steps.map((s) => (s.stepId === stepId ? { ...s, state: 'working' } : s)),
    history: [
      { at, kind: 'started', n: plan.steps.findIndex((s) => s.id === stepId) + 1, text: null },
      { at, kind: 'approved', n: null, text: null },
      ...project.history,
    ],
  };
  return plan;
}

/** A job fixture's pull request as this repository's `#number`. */
function pr(fixture: JobFixture, repo: string, number: number): JobFixture {
  const url = `${GH}/${repo}/pull/${number}`;
  return {
    ...fixture,
    pullRequest: fixture.pullRequest ? { ...fixture.pullRequest, number, url } : null,
    pullRequests: fixture.pullRequests.length ? [url] : [],
    changes: fixture.changes ? { ...fixture.changes, url: `${url}/files` } : null,
  };
}
