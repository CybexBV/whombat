import {
  CODE_QUIET_REASONS,
  CODE_SETTLE_WHYS,
  type CodeChatWork,
  type CodeDustyDid,
  type CodeProjectAsk,
  type CodeProjectSettingsResponse,
  type CodeProjectSummary,
  type CodeSettled,
  type CodeThreadCard,
  type CodeToday,
  ProjectSoftwareOverrides,
  SoftwareSetupSaved,
} from '@whombat/core';
import { CODE_PROJECTS_MINOR, SESSION_PROTOCOL } from '@whombat/protocol/session';
import { describe, expect, it } from 'vitest';
import {
  askView,
  chatWorkCard,
  codeTiles,
  didLines,
  lightWayRow,
  projectCardView,
  projectsAsked,
  projectsTabOn,
  quietReason,
  settingsView,
  settledWhy,
  threadCard,
  threadsUnder,
  tileRows,
  tilesNote,
  underRow,
} from './codeProjects';
import { TABS, tabWords, withProjects } from './shell';

const major = SESSION_PROTOCOL.major;
const recent = { major, minor: CODE_PROJECTS_MINOR };
const older = { major, minor: CODE_PROJECTS_MINOR - 1 };

const count = (today: number, week: number) => ({ today, week });
const today = (extra: Partial<CodeToday> = {}): CodeToday => ({
  day: '2026-09-23',
  timeZone: 'Europe/Amsterdam',
  landed: { ...count(4, 21), byPr: 3 },
  fixes: count(2, 9),
  features: count(1, 6),
  pending: 0,
  issues: count(1, 4),
  beta: null,
  settled: count(3, 17),
  github: true,
  asOf: null,
  ...extra,
});

const thread = (extra: Partial<CodeThreadCard> = {}): CodeThreadCard => ({
  threadId: 'thr-1',
  title: 'Make chat open faster',
  url: 'https://t3.example.com/threads/thr-1',
  origin: 'person',
  state: 'shown',
  status: 'working',
  stage: 'building',
  activity: null,
  activityAt: null,
  program: null,
  branch: null,
  since: '2026-09-23T08:00:00.000Z',
  handedAt: null,
  parentThreadId: null,
  pullRequest: null,
  ...extra,
});

const ask = (extra: Partial<CodeProjectAsk> = {}): CodeProjectAsk => ({
  id: 'ask-1',
  threadId: 'thr-1',
  threadTitle: 'Make chat open faster',
  origin: 'person',
  state: 'handed',
  kind: 'question',
  text: 'Keep the old cache?',
  options: [
    { label: 'Keep it', description: null },
    { label: 'Drop it', description: null },
  ],
  url: 'https://t3.example.com/threads/thr-1',
  at: '2026-09-23T09:00:00.000Z',
  ...extra,
});

describe('the Projects tab', () => {
  it('shows for the owner on one Whombat that has the place and software development on', () => {
    const base = { owner: true, all: false, protocol: recent, on: true };
    expect(projectsTabOn(base)).toBe(true);
    expect(projectsTabOn({ ...base, on: false })).toBe(false);
    expect(projectsTabOn({ ...base, on: undefined })).toBe(false);
    expect(projectsTabOn({ ...base, owner: false })).toBe(false);
    expect(projectsTabOn({ ...base, all: true })).toBe(false);
    expect(projectsTabOn({ ...base, protocol: older })).toBe(false);
  });

  it('asks an older box nothing; without a session the answer decides', () => {
    expect(projectsAsked({ owner: true, all: false, protocol: older })).toBe(false);
    expect(projectsAsked({ owner: true, all: false, protocol: null })).toBe(true);
    expect(projectsAsked({ owner: true, all: false, protocol: recent })).toBe(true);
  });

  it('sits between Chat and the Inbox, and leaves the bar as it was while off', () => {
    expect(TABS.slice(0, 3)).toEqual(['ChatRoom', 'Projects', 'NeedsYou']);
    expect(withProjects(TABS, false)).toEqual(['ChatRoom', 'NeedsYou', 'Automations', 'Settings']);
    expect(withProjects(TABS, true)).toEqual(TABS);
    expect(tabWords('en').Projects).toBe('Projects');
    expect(tabWords('nl').Projects).toBe('Projecten');
  });
});

describe('today’s tiles', () => {
  it('lists GitHub’s numbers, Reached Beta only where it counts, and Threads settled last', () => {
    expect(codeTiles(today()).map((t) => t.tile)).toEqual([
      'landed',
      'fixes',
      'features',
      'issues',
      'settled',
    ]);
    const withBeta = codeTiles(today({ beta: count(2, 11) }));
    expect(withBeta.map((t) => t.tile)).toEqual(['landed', 'fixes', 'features', 'issues', 'beta', 'settled']);
    const landed = withBeta[0];
    expect(landed?.today).toBe(4);
    expect(landed?.sub).toContain('3');
    expect(landed?.week).toContain('21');
    expect(landed?.spoken).toContain('21');
  });

  it('counts only settled threads without GitHub, and says why', () => {
    expect(codeTiles(today({ github: false })).map((t) => t.tile)).toEqual(['settled']);
    expect(tilesNote(today({ github: false }), 'Neo')).toBeTruthy();
    expect(tilesNote(today({ pending: 2 }), 'Neo')).toContain('Neo');
    expect(tilesNote(today(), 'Neo')).toBeNull();
  });
});

describe('the lighter way row', () => {
  it('is Building › Checks › Landing, with Beta only for Whombat’s own repository, and never Review', () => {
    expect(lightWayRow('checks', false).map((w) => [w.key, w.state])).toEqual([
      ['build', 'done'],
      ['checks', 'now'],
      ['land', 'next'],
    ]);
    const beta = lightWayRow('landing', true);
    expect(beta.map((w) => w.key)).toEqual(['build', 'checks', 'land', 'beta']);
    expect(beta.some((w) => w.key === 'review')).toBe(false);
    expect(lightWayRow(null, true).every((w) => w.state === 'next')).toBe(true);
    expect(lightWayRow('checks', false, 'nl')[1]?.spoken).toContain('Checks');
  });
});

describe('work cards', () => {
  it('gives a handed thread Take back, the person’s own Hand to the assistant', () => {
    const handed = threadCard(thread({ state: 'handed', status: 'waiting', stage: 'checks' }), false, 'Neo');
    expect(handed.action.kind).toBe('takeBack');
    expect(handed.tone).toBe('warn');
    expect(handed.way.map((w) => w.key)).toEqual(['build', 'checks', 'land']);
    const own = threadCard(thread({ status: 'failed', activity: 'Reading the push code' }), true, 'Neo');
    expect(own.action).toEqual({ kind: 'hand', label: expect.stringContaining('Neo') });
    expect(own.tone).toBe('bad');
    expect(own.line).toBe('Reading the push code');
  });

  it('hangs other agents’ threads under their card, unless they show as cards of their own', () => {
    const parent = thread({ threadId: 'thr-parent' });
    const review = thread({ threadId: 'thr-review', origin: 'other_agent', parentThreadId: 'thr-parent' });
    const deeper = thread({ threadId: 'thr-deeper', origin: 'other_agent', parentThreadId: 'thr-review' });
    const own = [parent, review, deeper];
    expect(threadsUnder('thr-parent', own, new Set(['thr-parent'])).map((t) => t.threadId)).toEqual([
      'thr-review',
      'thr-deeper',
    ]);
    expect(threadsUnder('thr-parent', own, new Set(['thr-parent', 'thr-review']))).toEqual([]);
    const row = underRow({ ...review, program: 'Claude · claude-opus-5-5', status: 'waiting' }, 'nl');
    expect(row.meta).toContain('Claude · claude-opus-5-5');
    expect(row.tone).toBe('warn');
    expect(row.url).toBe(review.url);
  });

  it('sends a job from Chat back to Chat, and one from the project’s own chat there', () => {
    const work: CodeChatWork = {
      kind: 'handoff',
      title: 'Tidy the settings words',
      conversationId: 'cnv_dm-mara',
      rootId: null,
      label: null,
      stage: null,
      live: true,
      needsYou: false,
      since: '2026-09-23T08:00:00.000Z',
    };
    const view = chatWorkCard(work, false, 'Neo');
    expect(view.action.kind).toBe('openChat');
    expect(view.origin).toBe('chat');
    expect(view.tone).toBe('live');
    expect(view.url).toBeNull();
    // A job started in the project's own chat is the assistant's work here, and opens there.
    const here = chatWorkCard({ ...work, inProject: true }, false, 'Neo');
    expect(here.origin).toBe('dusty');
    expect(here.originWord).toContain('Neo');
    expect(here.action.kind).toBe('openThread');
  });
});

describe('what a thread asks', () => {
  it('answers a handed question here, with its options or the person’s words', () => {
    const view = askView(ask(), 'Neo');
    expect(view.options).toEqual(['Keep it', 'Drop it']);
    expect(view.words).toBe(false);
    expect(view.openLabel).toBeNull();
    expect(view.talk).toBeTruthy();
    expect(view.from).toContain('Make chat open faster');
    expect(askView(ask({ options: [] }), 'Neo').words).toBe(true);
    expect(view.note).toBeNull();
  });

  it('approves a plan or a permission in T3 Code, and leaves the person’s own thread to them', () => {
    const plan = askView(ask({ kind: 'plan' }), 'Neo');
    expect(plan.options).toEqual([]);
    expect(plan.openLabel).toBeTruthy();
    // Handed or not, the assistant never approves it, and says so.
    expect(plan.note).toContain('Neo');
    expect(askView(ask({ kind: 'plan', state: 'shown' }), 'Neo', 'nl').note).toBe(
      askView(ask({ kind: 'plan' }), 'Neo', 'nl').note,
    );
    const own = askView(ask({ state: 'shown' }), 'Neo');
    expect(own.options).toEqual([]);
    expect(own.openLabel).toBeTruthy();
    expect(own.hand).toContain('Neo');
    expect(own.note).toContain('Neo');
    expect(askView(ask({ state: 'shown', url: null }), 'Neo').openLabel).toBeNull();
  });
});

describe('a project’s card on All projects', () => {
  const summary = (extra: Partial<CodeProjectSummary> = {}): CodeProjectSummary => ({
    project: {
      id: 'cdp_shop',
      t3ProjectId: 'proj-shop',
      name: 'shop',
      repo: 'example/shop',
      beta: false,
      url: null,
      alsoIn: [],
    },
    busy: true,
    line: 'Quiet since Monday.',
    today: today(),
    needsYou: 1,
    atWork: 6,
    work: [
      { title: 'One', origin: 'dusty', label: null, stage: null, needsYou: false },
      { title: 'Two', origin: 'handed', label: null, stage: 'checks', needsYou: true },
      { title: 'Three', origin: 'own', label: 'Being reviewed', stage: null, needsYou: false },
      { title: 'Four', origin: 'chat', label: null, stage: 'landing', needsYou: false },
      { title: 'Five', origin: 'chat', label: null, stage: null, needsYou: false },
    ],
    lastAt: null,
    ...extra,
  });

  it('says what is at work and what needs the person, and folds the rest', () => {
    const card = projectCardView(summary(), 'Neo');
    expect(card.letter).toBe('S');
    expect(card.tone).toBe('warn');
    expect(card.needsYou).toBe(true);
    expect(card.status).toContain('6');
    expect(card.working).toContain('6');
    expect(card.rows).toHaveLength(3);
    expect(card.rows[1]?.tone).toBe('warn');
    expect(card.rows[2]?.where).toBe('Being reviewed');
    expect(card.more).toContain('3');
  });

  it('shows a calm project’s own line', () => {
    const calm = projectCardView(summary({ needsYou: 0, atWork: 0, busy: false, work: [] }), 'Neo');
    expect(calm.tone).toBe('calm');
    expect(calm.status).toBe('Quiet since Monday.');
    expect(calm.working).toBeNull();
    expect(calm.more).toBeNull();
  });
});

describe('the lists behind the numbers', () => {
  it('gives each change its kind and where that came from, and each settled thread why', () => {
    const rows = tileRows(
      {
        tile: 'landed',
        range: 'today',
        changes: [
          {
            sha: 'a1b2c3d',
            repo: 'example/whombat',
            title: 'Settle finished threads',
            at: '2026-09-23T08:52:00.000Z',
            pullRequest: { number: 412, url: 'https://github.com/example/whombat/pull/412' },
            kind: 'fix',
            kindFrom: 'labels',
            url: 'https://github.com/example/whombat/commit/a1b2c3d',
          },
          {
            sha: 'b2c3d4e',
            repo: 'example/whombat',
            title: 'Move the helpers',
            at: '2026-09-23T07:10:00.000Z',
            pullRequest: null,
            kind: null,
            kindFrom: null,
            url: 'https://github.com/example/whombat/commit/b2c3d4e',
          },
        ],
        settled: [
          {
            threadId: 'thr-9',
            title: 'Look at the page',
            origin: 'whombat',
            why: 'merged',
            at: '2026-09-23T07:40:00.000Z',
            codeProjectId: null,
          },
        ],
      },
      'Neo',
      'Europe/Amsterdam',
    );
    expect(rows[0]?.line).toContain('10:52');
    expect(rows[0]?.line).toContain('412');
    expect(rows[0]?.url).toBe('https://github.com/example/whombat/pull/412');
    expect(rows[0]?.kind?.word).toBe('Fix');
    expect(rows[0]?.kind?.from).toBeTruthy();
    expect(rows[1]?.kind?.from).toBeNull();
    expect(rows[2]?.line).toContain('09:40');
    expect(rows[2]?.kind).toBeNull();
  });

  it('has words for every reason a thread stays and every way one was settled, in both languages', () => {
    for (const locale of ['en', 'nl']) {
      for (const reason of CODE_QUIET_REASONS)
        expect(quietReason(reason, 'Neo', locale)).not.toContain('codeProjects.');
      for (const why of CODE_SETTLE_WHYS)
        expect(settledWhy(why, 'Neo', locale)).not.toContain('codeProjects.');
    }
  });
});

describe('what the assistant did', () => {
  const thread = (threadId: string, time: string) => ({
    threadId,
    title: `Thread ${threadId}`,
    codeProjectId: null,
    at: `2026-09-23T${time}:00.000Z`,
  });
  const log: CodeSettled[] = [
    { ...thread('picked', '09:00'), origin: 'person', why: 'person' },
    { ...thread('merged', '08:00'), origin: 'whombat', why: 'merged' },
  ];

  it('lists every thread settled today from a Whombat that doesn’t say more', () => {
    const lines = didLines({ log }, 'Neo');
    expect(lines.map((l) => l.text)).toEqual([
      expect.stringContaining('Thread picked'),
      expect.stringContaining('Thread merged'),
    ]);
    expect(lines.every((l) => l.why)).toBe(true);
  });

  it('says only what it did with each thread where the Whombat says, the newest first', () => {
    const did: CodeDustyDid[] = [
      { kind: 'sent', ...thread('sent', '10:00'), intent: 'go_on' },
      { kind: 'sent', ...thread('later', '09:30'), intent: 'something_new' },
      { kind: 'handed', ...thread('handed', '08:30'), how: 'switch' },
      { kind: 'settled', ...thread('merged', '08:00'), origin: 'whombat', why: 'merged' },
      { kind: 'taken_back', ...thread('back', '07:30') },
    ];
    for (const locale of ['en', 'nl']) {
      const lines = didLines({ log, did }, 'Neo', locale);
      expect(lines.map((l) => l.key.split(':')[1])).toEqual(['sent', 'later', 'handed', 'merged', 'back']);
      for (const l of lines) {
        expect(l.text).toContain(`Thread ${l.key.split(':')[1]}`);
        expect(l.text).not.toContain('codeProjects.');
      }
      expect(lines.filter((l) => l.why).map((l) => l.key.split(':')[1])).toEqual(['merged']);
    }
  });
});

describe('a project’s settings, read-only', () => {
  const opus = { provider: 'claudeAgent', model: 'claude-opus-5-5', effort: 'high', modelLabel: 'Opus 5.5' };
  const gpt = { provider: 'codex', model: 'gpt-6', effort: 'high', modelLabel: 'GPT-6' };
  const response = (overrides: unknown): CodeProjectSettingsResponse => ({
    project: {
      id: 'cdp_whombat',
      t3ProjectId: 'proj-whombat',
      name: 'Whombat',
      repo: 'example/whombat',
      beta: true,
      url: null,
      alsoIn: [],
    },
    ownThreads: true,
    overrides: ProjectSoftwareOverrides.parse(overrides),
    setup: SoftwareSetupSaved.parse({
      kinds: { backend: { builder: gpt } },
      rules: { finishLines: [{ repo: 'example/whombat', finishLine: 'beta' }] },
      updatedAt: null,
    }),
    options: null,
    t3: 'ready',
  });

  it('marks what is the project’s own and shows what follows Settings', () => {
    const view = settingsView(
      response({
        kinds: { frontend: { builder: opus, reviewers: [gpt], mustAgree: true } },
        council: { seats: [opus, gpt] },
      }),
      'Neo',
    );
    expect(view.head).toContain('Whombat');
    const frontend = view.kinds.find((k) => k.key === 'frontend');
    expect(frontend?.own).toBe(true);
    expect(frontend?.summary).toContain('Opus 5.5');
    const backend = view.kinds.find((k) => k.key === 'backend');
    expect(backend?.own).toBe(false);
    expect(backend?.summary).toContain('GPT-6');
    expect(view.council.own).toBe(true);
    expect(view.council.summary).toContain('Opus 5.5');
    expect(view.finish?.own).toBe(false);
    expect(view.finish?.summary).toBe('Beta');
    expect(view.ownThreads).toContain('Neo');
  });

  it('says everything follows Settings when nothing is its own', () => {
    const view = settingsView(response({}), 'Neo', 'nl');
    expect(view.kinds.every((k) => !k.own)).toBe(true);
    expect(view.head).not.toContain('Whombat');
  });

  it('has no finish line for a project without a repository, even one kept from before', () => {
    const base = response({ finishLine: 'landed' });
    const view = settingsView({ ...base, project: { ...base.project, repo: null } }, 'Neo');
    expect(view.finish).toBeNull();
    expect(view.headBold).toBeNull();
    expect(settingsView(base, 'Neo').headBold).toBeTruthy();
  });

  it('names who sits on T3 Code’s own council where the Whombat knows', () => {
    expect(settingsView({ ...response({}), council: [opus, gpt] }, 'Neo').council.summary).toContain('GPT-6');
    const own = settingsView({ ...response({ council: { seats: [gpt, opus] } }), council: [opus] }, 'Neo');
    expect(own.council.summary).toContain('GPT-6');
    expect(own.council.summary).not.toContain('T3 Code');
  });
});
