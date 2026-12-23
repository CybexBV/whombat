import {
  type DeskBuildFeedShip,
  type DeskFlowMachine,
  DeskWidgetView,
  type GatewayAccountUsage,
} from '@whombat/core';
import { describe, expect, it } from 'vitest';
import type { FuseboxOtherSubscription } from '../../gateway/fusebox';
import { ReadProblem } from '../../things/kinds/read';
import {
  ACTIVE_MS,
  attribute,
  COLLECTED_EVERY_MS,
  COLLECTED_PAGES,
  COLLECTED_REFUSED_MS,
  COUNCIL_WRAP_MS,
  type Collected,
  codeParts,
  collectedFlow,
  collectUsage,
  estimateJobEta,
  flowKey,
  type LedgerPage,
  limitsOf,
  lockedFlows,
  makerOfModel,
  minutesOf,
  modelsOf,
  modelWords,
  movesOf,
  newsFacts,
  noCollected,
  outletOf,
  refreshCollected,
  type Share,
  type SoftwareParts,
  seatElders,
  seatName,
  seatResultOf,
  softwareView,
  type Tally,
  t3Council,
  tallyRequests,
  weeklyOf,
  weeksOf,
  whoOf,
} from './software';
import { noteCouncilHistory, readSeatResults } from './software-council';

/** A Claude or ChatGPT subscription with its week. */
const account = (provider: 'claude' | 'codex', plan: string, used: number): GatewayAccountUsage => ({
  key: `${provider}-${plan}-${used}`,
  label: 'someone@example.com',
  provider,
  plan,
  planName: plan,
  status: 'ok',
  until: null,
  windows: [{ kind: 'seven_day', label: '7-day', usedPct: used, resetsAt: null, status: 'ok' }],
});

const NOW = new Date('2026-12-04T14:32:30Z');
const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
const fresh = (): Tally => ({ lastId: -1, minutes: new Map() });

describe('who makes a model', () => {
  it('reads the maker from the model, else from the program', () => {
    expect(makerOfModel('claude-opus-5-5')).toBe('claude');
    expect(makerOfModel('gpt-6.2-sol')).toBe('openai');
    expect(makerOfModel('gemini-4-neon')).toBe('gemini');
    expect(whoOf('claude-opus-5-5', 'antigravity')).toBe('claude');
    expect(whoOf('default', 'codex')).toBe('openai');
    expect(whoOf(null, 'kiro')).toBe('other');
  });

  it('says models the way people read them', () => {
    expect(modelWords('claude-opus-5-5')).toBe('Opus 5.5');
    expect(modelWords('gpt-6.2-sol')).toBe('GPT-6.2 Sol');
    expect(modelWords('gemini-4-neon', 'Gemini 4 Neon')).toBe('Gemini 4 Neon');
    expect(modelWords('claude-fable-5-2', 'Claude Fable 5.2')).toBe('Fable 5.2');
    expect(modelWords('default')).toBeNull();
    // T3 Code lists Codex's models with no name of their own: the label is the id again.
    expect(modelWords('gpt-6.2-sol', 'gpt-6.2-sol')).toBe('GPT-6.2 Sol');
    expect(seatName(modelWords('gpt-6.2-sol', 'gpt-6.2-sol') ?? '')).toBe('Sol');
    expect(seatName('Opus 5.5')).toBe('Opus');
    expect(seatName('GPT-6.2 Sol')).toBe('Sol');
    expect(seatName('Gemini 4 Neon')).toBe('Neon');
  });

  it('keys a thread without saying which one', () => {
    const key = flowKey('con_t3', 'thread:delegated-task:command%3Amcp%3Aabc');
    expect(key).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(flowKey('con_t3', 'thread:delegated-task:command%3Amcp%3Aabc')).toBe(key);
    expect(flowKey('con_t3', 'other')).not.toBe(key);
  });
});

describe('the makers’ output from Fusebox’s request log', () => {
  const log = [
    { id: 12, ts: at(5), provider: 'claude', model: 'claude-opus-5-5', output_tokens: 1200 },
    { id: 11, ts: at(30), provider: 'codex', model: 'gpt-6.2-sol', output_tokens: 600 },
    { id: 10, ts: at(50), provider: 'antigravity', model: 'claude-opus-5-5', output_tokens: 600 },
    { id: 9, ts: at(200), provider: 'gemini', model: 'gemini-4-neon', output_tokens: 3000 },
    { id: 8, ts: at(7200), provider: 'claude', model: 'claude-opus-5-5', output_tokens: 9000 },
  ];

  it('says the last minute in tokens a second and counts the hour a minute at a time', () => {
    const { tally, rate } = tallyRequests(fresh(), log, NOW);
    expect(rate).toEqual({ claude: 30, openai: 10, gemini: 0 });
    const claude = minutesOf(tally, 'claude', NOW);
    expect(claude).toHaveLength(60);
    expect(claude.reduce((a, b) => a + b, 0)).toBe(1800);
    // Two hours ago is out of the hour.
    expect(minutesOf(tally, 'gemini', NOW).reduce((a, b) => a + b, 0)).toBe(3000);
    expect(tally.lastId).toBe(12);
  });

  it('counts each request once, and starts again when Fusebox did', () => {
    const first = tallyRequests(fresh(), log, NOW).tally;
    const again = tallyRequests(first, log, NOW).tally;
    expect(minutesOf(again, 'claude', NOW).reduce((a, b) => a + b, 0)).toBe(1800);
    const restarted = tallyRequests(
      again,
      [{ id: 2, ts: at(3), provider: 'claude', model: 'claude-opus-5-5', output_tokens: 100 }],
      NOW,
    ).tally;
    expect(restarted.lastId).toBe(2);
    expect(minutesOf(restarted, 'claude', NOW).reduce((a, b) => a + b, 0)).toBe(100);
  });

  it('says where each maker’s output went: the coding agents, a Whombat, other programs by name', () => {
    const who = (key: string | null, label: string | null, app: string | null) => ({
      client: 'anthropic',
      ...(key ? { key } : {}),
      ...(label ? { key_label: label } : {}),
      client_app: app,
    });
    const asked = [
      {
        id: 20,
        ts: at(4),
        model: 'claude-opus-5-5',
        output_tokens: 1800,
        ...who('k1', 'The Dragon', 'Claude Code'),
      },
      {
        id: 21,
        ts: at(9),
        model: 'claude-opus-5-5',
        output_tokens: 600,
        ...who('whombat-home-a1b2c3', 'Whombat · Home', 'Claude Code'),
      },
      { id: 22, ts: at(12), model: 'claude-opus-5-5', output_tokens: 300, ...who('k2', 'Laptop', null) },
      { id: 23, ts: at(14), model: 'claude-opus-5-5', output_tokens: 60, ...who(null, null, null) },
      { id: 24, ts: at(20), model: 'gpt-6.2-sol', output_tokens: 1200, ...who('k1', 'The Dragon', 'Codex') },
      { id: 25, ts: at(90), model: 'gpt-6.2-sol', output_tokens: 9000, ...who('k3', 'Old', 'Codex') },
    ];
    const { to } = tallyRequests(fresh(), asked, NOW);
    expect(to.claude).toEqual([
      { to: 'code', name: 'Claude Code', rate: 30 },
      { to: 'whombat', name: 'Whombat · Home', rate: 10 },
      { to: 'other', name: 'Laptop', rate: 5 },
      { to: 'other', rate: 1 },
    ]);
    // Only the last minute counts; the coding agents' programs are one place.
    expect(to.openai).toEqual([{ to: 'code', name: 'Codex', rate: 20 }]);
    expect(to.gemini).toEqual([]);
    // A Fusebox that doesn't say who asked says nothing about where it went.
    expect(tallyRequests(fresh(), log, NOW).to.claude).toEqual([]);
    expect(outletOf({ id: 1 })).toBeNull();
  });

  it('puts the smallest places together once there are more than four', () => {
    const asked = ['A', 'B', 'C', 'D', 'E'].map((name, i) => ({
      id: 30 + i,
      ts: at(5),
      model: 'claude-opus-5-5',
      output_tokens: 600 - i * 60,
      client: 'anthropic',
      key: `k${i}`,
      key_label: name,
    }));
    const { to } = tallyRequests(fresh(), asked, NOW);
    expect(to.claude.map((o) => o.name ?? '·')).toEqual(['A', 'B', 'C', '·']);
    expect(to.claude.at(-1)).toEqual({ to: 'other', rate: 13 });
  });

  it('takes the subscriptions’ week, one of a plan by its plan alone', () => {
    const weekly = weeklyOf([
      account('claude', 'Max', 62),
      account('claude', 'Max', 85),
      account('codex', 'Pro', 34),
    ]);
    const limits = limitsOf(weekly);
    expect(limits.get('claude')).toEqual([
      { label: 'Max 1', pct: 62 },
      { label: 'Max 2', pct: 85, tone: 'warn' },
    ]);
    expect(limits.get('openai')).toEqual([{ label: 'Pro', pct: 34 }]);
  });

  it('adds up what is left of a maker’s subscriptions this week: three untouched are 300 %, one used up 200 %', () => {
    const three = (used: [number, number, number]) =>
      weeksOf(weeklyOf(used.map((u) => account('claude', 'Ultra', u)))).get('claude');
    expect(three([0, 0, 0])).toEqual({ left: 300, of: 3 });
    expect(three([100, 0, 0])).toEqual({ left: 200, of: 3 });
    // As on Home: 7 + 100 + 9 left.
    expect(three([93, 0, 91])).toEqual({ left: 116, of: 3 });
    // A fifth of the whole or less warns; nothing left is bad.
    expect(three([100, 100, 40])).toEqual({ left: 60, of: 3, tone: 'warn' });
    expect(three([100, 100, 100])).toEqual({ left: 0, of: 3, tone: 'bad' });
  });

  it('counts a subscription at its limit as used up, and leaves out one switched off or not read', () => {
    const limited = account('claude', 'Max', 97);
    const week = limited.windows[0];
    if (week) week.status = 'limited';
    const weeks = weeksOf(
      weeklyOf([
        limited,
        { ...account('claude', 'Max', 0), status: 'off' },
        { ...account('claude', 'Max', 0), windows: [] },
        account('claude', 'Max', 20),
      ]),
    );
    expect(weeks.get('claude')).toEqual({ left: 80, of: 2 });
    expect(weeks.has('openai')).toBe(false);
  });

  it('counts Antigravity’s subscriptions as Gemini’s, by their Gemini week', () => {
    const agy = (used: number): FuseboxOtherSubscription => ({
      key: `agy-${used}`,
      label: 'someone@example.com',
      provider: 'antigravity',
      plan: 'Ultra',
      noFiveHourLimit: false,
      watchOnly: true,
      status: 'ok',
      until: null,
      windows: [
        { kind: 'five_hour', label: '5-hour', usedPct: 5, resetsAt: null, status: 'ok' },
        { kind: 'seven_day', label: '7-day', usedPct: used, resetsAt: null, status: 'ok' },
        { kind: 'other', label: 'Claude & GPT 7-day', usedPct: 90, resetsAt: null, status: 'ok' },
      ],
    });
    const meta: FuseboxOtherSubscription = { ...agy(50), key: 'meta', provider: 'meta' };
    const weekly = weeklyOf([account('claude', 'Max', 50)], [agy(20), agy(70), meta]);
    expect(weeksOf(weekly)).toEqual(
      new Map([
        ['claude', { left: 50, of: 1 }],
        ['gemini', { left: 110, of: 2 }],
      ]),
    );
    expect(limitsOf(weekly).get('gemini')).toEqual([
      { label: 'Ultra 1', pct: 20 },
      { label: 'Ultra 2', pct: 70 },
    ]);
  });
});

/** T3 Code's lists, as `t3_thread_list` answers them with `includeSubagents`. */
function code(threads: Record<string, unknown>[]) {
  const listed: Record<string, unknown>[] = threads.map((t) => ({
    projectId: 'prj_1',
    createdBy: 'user',
    creationSource: 'web',
    parentThreadId: null,
    relationshipToParent: null,
    providerInstanceId: 'claudeAgent',
    model: 'claude-opus-5-5',
    itemCount: 10,
    createdAt: at(600),
    updatedAt: at(10),
    ...t,
  }));
  const body = { threads: listed };
  return {
    connectionId: 'con_t3',
    threads: listed.map((t) => ({
      id: t.threadId as string,
      projectId: t.projectId as string,
      title: t.title as string,
      status: t.status as string,
      program: t.providerInstanceId as string,
      model: t.model as string,
      parent: (t.parentThreadId as string | null) ?? null,
      byAgent: t.createdBy === 'agent',
      items: t.itemCount as number,
      createdAt: t.createdAt as string,
      updatedAt: t.updatedAt as string,
    })),
    bodies: [body],
    projects: new Map([['prj_1', 'Whombat']]),
    snapshot: null,
    movedAt: new Map(listed.map((t) => [t.threadId as string, Date.parse(t.updatedAt as string)])),
  };
}

const reviewer = (id: string, seat: string, model: string, program: string, status: string) => ({
  threadId: id,
  title: `Council · ${seat} · plan 2`,
  status,
  parentThreadId: 'lead',
  relationshipToParent: 'subagent',
  createdBy: 'agent',
  creationSource: 'mcp',
  providerInstanceId: program,
  model,
});

describe('the threads at work and the council', () => {
  const read = code([
    { threadId: 'lead', title: 'How to build the dev flows screen', status: 'running', createdAt: at(900) },
    { threadId: 'b', title: 'House wave 6: room screens', status: 'running', model: 'claude-fable-5-2' },
    {
      threadId: 'c',
      title: 'Watch-only accounts',
      status: 'starting',
      providerInstanceId: 'codex',
      model: 'gpt-6.2-sol',
    },
    { threadId: 'done', title: 'Finished', status: 'completed' },
    {
      threadId: 'h1',
      title: 'Helper',
      status: 'running',
      parentThreadId: 'b',
      relationshipToParent: 'subagent',
    },
    reviewer('r1', 'Sol', 'gpt-6.2-sol', 'codex', 'completed'),
    reviewer('r2', 'Opus', 'claude-opus-5-5', 'claudeAgent', 'running'),
    reviewer('r3', 'Neon', 'gemini-4-neon', 'antigravity', 'running'),
  ]);

  it('lists the top threads at work with their helpers, and finds the council its lead runs', () => {
    const parts = codeParts(read, 'en');
    expect(parts.threads.map((t) => [t.title, t.state, t.who])).toEqual([
      ['How to build the dev flows screen', 'council', 'claude'],
      ['House wave 6: room screens', 'working', 'claude'],
      ['Watch-only accounts', 'starting', 'openai'],
    ]);
    expect(parts.threads[1]).toMatchObject({ helpers: 1, project: 'Whombat', model: 'Fable 5.2' });
    expect(parts.threads[0]?.step).toBe('Council · round 2');
    expect(parts.council?.topic).toBe('How to build the dev flows screen');
    expect(parts.council?.thread).toBe(parts.threads[0]?.id);
    // Seated in the order of their makers' lanes, each with the elder its maker has on the card.
    expect(parts.council?.seats.map((s) => [s.name, s.who, s.elder, s.pose])).toEqual([
      ['Neon', 'gemini', 'scholar', 'thinking'],
      ['Sol', 'openai', 'tinker', 'answered'],
      ['Opus', 'claude', 'weaver', 'thinking'],
    ]);
  });

  it('ends a T3 council once its elders finished and the thread moved on or wrap time passed, and ignores plain reviews', () => {
    const t0 = NOW.getTime();
    const iso = (deltaMs: number) => new Date(t0 + deltaMs).toISOString();

    // 1. Finished council still within COUNCIL_WRAP_MS with no newer non-council subagent stays briefly on the card.
    const wrapping = code([
      {
        threadId: 'lead',
        title: 'Reduce transfers',
        status: 'running',
        createdAt: iso(-600_000),
        updatedAt: iso(0),
      },
      {
        ...reviewer('r1', 'Opus', 'claude-opus-5-5', 'claudeAgent', 'completed'),
        title: 'Council Proposal: Opus',
        createdAt: iso(-300_000),
        updatedAt: iso(-60_000),
      },
      {
        ...reviewer('r2', 'Sol', 'gpt-6.2-sol', 'codex', 'completed'),
        title: 'Council Proposal: Sol',
        createdAt: iso(-300_000),
        updatedAt: iso(-90_000),
      },
    ]);
    const stillWrapping = codeParts(wrapping, 'en', t0);
    expect(stillWrapping.council?.topic).toBe('Reduce transfers');
    expect(stillWrapping.council?.thread).toBe(flowKey('con_t3', 'lead'));
    expect(stillWrapping.threads[0]?.state).toBe('council');

    // 2. Once COUNCIL_WRAP_MS has passed after the last elder finished, the council ends and the thread is working again.
    const expired = codeParts(wrapping, 'en', t0 + COUNCIL_WRAP_MS);
    expect(expired.council).toBeNull();
    expect(expired.threads[0]?.state).toBe('working');

    // 3. Even before COUNCIL_WRAP_MS, spawning a non-council worker after elders began answering ends the council at once.
    const movedOn = code([
      {
        threadId: 'lead',
        title: '10x speedup',
        status: 'running',
        createdAt: iso(-600_000),
        updatedAt: iso(0),
      },
      {
        ...reviewer('r1', 'Opus', 'claude-opus-5-5', 'claudeAgent', 'completed'),
        title: 'Council R1: Opus',
        createdAt: iso(-300_000),
        updatedAt: iso(-30_000),
      },
      {
        ...reviewer('r2', 'Sol', 'gpt-6.2-sol', 'codex', 'completed'),
        title: 'Council R1: Sol',
        createdAt: iso(-300_000),
        updatedAt: iso(-90_000),
      },
      {
        threadId: 'w2',
        title: 'W2-A: Implement speedup',
        status: 'running',
        parentThreadId: 'lead',
        relationshipToParent: 'subagent',
        creationSource: 'mcp',
        providerInstanceId: 'claudeAgent',
        model: 'claude-opus-5-5',
        createdAt: iso(-45_000),
        updatedAt: iso(0),
      },
    ]);
    const afterWave = codeParts(movedOn, 'en', t0);
    expect(afterWave.council).toBeNull();
    expect(afterWave.threads[0]?.state).toBe('working');

    // 4. Plain "review" subagent (not a council) must not flag its parent as a council lead or hide its helper tokens.
    const plainReview = code([
      {
        threadId: 'dev',
        title: 'Listen-only drivers',
        status: 'running',
        createdAt: iso(-120_000),
        updatedAt: iso(0),
      },
      {
        threadId: 'rev1',
        title: 'Review the PR diff',
        status: 'running',
        parentThreadId: 'dev',
        relationshipToParent: 'subagent',
        creationSource: 'mcp',
        providerInstanceId: 'codex',
        model: 'gpt-6.2-sol',
        createdAt: iso(-30_000),
        updatedAt: iso(0),
      },
    ]);
    const plain = codeParts(plainReview, 'en', t0);
    expect(plain.council).toBeNull();
    expect(plain.threads[0]?.state).toBe('working');
    expect(plain.shares.some((s) => s.to === flowKey('con_t3', 'dev') && s.who === 'openai')).toBe(true);

    // 5. Two concurrent active councils: council.thread names only the sitting one and each lead keeps its own round.
    const dual = code([
      {
        threadId: 'leadA',
        title: 'Alpha plan',
        status: 'running',
        createdAt: iso(-200_000),
        updatedAt: iso(-5_000),
      },
      {
        threadId: 'leadB',
        title: 'Beta plan',
        status: 'running',
        createdAt: iso(-100_000),
        updatedAt: iso(0),
      },
      {
        ...reviewer('a1', 'Opus', 'claude-opus-5-5', 'claudeAgent', 'running'),
        parentThreadId: 'leadA',
        title: 'Council · Opus · plan 2',
        createdAt: iso(-120_000),
        updatedAt: iso(-20_000),
      },
      {
        ...reviewer('b1', 'Neon', 'gemini-4-neon', 'antigravity', 'running'),
        parentThreadId: 'leadB',
        title: 'Council Proposal: Neon',
        createdAt: iso(-60_000),
        updatedAt: iso(-2_000),
      },
    ]);
    const two = codeParts(dual, 'en', t0);
    expect(two.council?.topic).toBe('Beta plan');
    expect(two.council?.thread).toBe(flowKey('con_t3', 'leadB'));
    expect(two.threads.find((t) => t.title === 'Alpha plan')?.step).toBe('Council · round 2');
    expect(two.threads.find((t) => t.title === 'Beta plan')?.step).toBe('Leads a council');
  });

  it('makes a view the contract takes, with what isn’t connected or answering', () => {
    const parts: SoftwareParts = {
      title: 'Software',
      models: {
        rate: { claude: 41.25, openai: 0, gemini: 0 },
        to: {
          claude: [
            { to: 'code', name: 'Claude Code', rate: 36 },
            { to: 'whombat', name: 'Whombat · Home', rate: 5.2 },
          ],
          openai: [],
          gemini: [],
        },
        split: {
          claude: { code: 36, whombat: 5.2, other: 0 },
          openai: { code: 0, whombat: 0, other: 0 },
          gemini: { code: 0, whombat: 0, other: 0 },
        },
        lagged: { claude: false, openai: false, gemini: false },
        minutes: {
          claude: new Array(60).fill(10),
          openai: new Array(60).fill(0),
          gemini: new Array(60).fill(0),
        },
        limits: new Map([['claude', [{ label: 'Ultra 1', pct: 93, tone: 'warn' as const }]]]),
        week: new Map([['claude', { left: 116, of: 3 }]]),
      },
      modelsMissing: false,
      modelsDown: false,
      code: read,
      codeMissing: false,
      codeDown: false,
      ship: null,
      buildsMissing: true,
      buildsDown: false,
      now: NOW,
      timeZone: 'Europe/Amsterdam',
      locale: 'en',
    };
    const r = softwareView('w_soft', parts);
    expect(r.private).toBe(true);
    expect(r.refreshS).toBe(10);
    const view = DeskWidgetView.parse(r.view);
    if (view.kind !== 'flows') throw new Error('not flows');
    // Claude answers its two threads, the helper and Opus's seat; Gemini sends nothing now, so Neon answers nothing.
    expect(view.makers.map((m) => [m.id, m.busy, m.rate])).toEqual([
      ['claude', 4, 41.3],
      ['openai', 0, 0],
      ['gemini', 0, 0],
    ]);
    expect(view.makers[0]?.models).toBe('Opus 5.5 · Fable 5.2');
    expect(view.makers[0]?.to?.map((o) => o.to)).toEqual(['code', 'whombat']);
    expect(view.makers[1]?.to).toBeUndefined();
    // Each subscription for older apps, and what is left of them together.
    expect(view.makers[0]?.limits).toEqual([{ label: 'Ultra 1', pct: 93, tone: 'warn' }]);
    expect(view.makers[0]?.week).toEqual({ left: 116, of: 3 });
    expect(view.makers[1]?.week).toBeUndefined();
    expect(view.missing).toEqual(['builds']);
    expect(view.down).toBeUndefined();
  });

  it('shows the flows on a locked screen without what the work is about', () => {
    const view = softwareView('w_soft', {
      title: 'Software',
      models: null,
      modelsMissing: true,
      modelsDown: false,
      code: read,
      codeMissing: false,
      codeDown: false,
      ship: {
        tests: [{ label: 'The Dragon', what: 't3/house-wave-6', state: 'running', step: 'web tests' }],
        land: { now: { label: 'Land', what: 't3/fusebox-watch', state: 'running' }, queue: ['t3/finance'] },
        ci: [],
        release: { beta: { version: '0.366.0' } },
        apps: [],
      },
      buildsMissing: false,
      buildsDown: false,
      now: NOW,
      timeZone: 'UTC',
    }).view;
    if (view.kind !== 'flows') throw new Error('not flows');
    const withTo = {
      ...view,
      makers: view.makers.map((m) =>
        m.id === 'claude'
          ? {
              ...m,
              to: [
                { to: 'code' as const, name: 'Claude Code', rate: 30 },
                { to: 'other' as const, name: 'Laptop', rate: 5 },
              ],
            }
          : m,
      ),
    };
    const locked = lockedFlows(withTo, 'Unlock to see it');
    expect(locked.locked).toBe(true);
    expect(locked.makers[0]?.to).toEqual([
      { to: 'code', name: 'Claude Code', rate: 30 },
      { to: 'other', rate: 5 },
    ]);
    expect(locked.threads.every((t) => t.title === 'Unlock to see it' && !t.project && !t.step)).toBe(true);
    expect(locked.council?.topic).toBe('Unlock to see it');
    expect(locked.ship?.tests[0]).toEqual({ label: 'The Dragon', state: 'running', step: 'web tests' });
    expect(locked.ship?.land).toEqual({ now: { label: 'Land', state: 'running' }, queue: [] });
    expect(locked.ship?.release.beta?.version).toBe('0.366.0');
    expect(DeskWidgetView.safeParse(locked).success).toBe(true);
  });
  it('names each change on its way after its thread, keeps the day’s numbers, and hides the names when locked', () => {
    const view = softwareView('w_soft', {
      title: 'Software',
      models: null,
      modelsMissing: true,
      modelsDown: false,
      code: null,
      codeMissing: true,
      codeDown: false,
      ship: {
        tests: [{ label: 'The Beast', what: 't3/house-wave-6', state: 'running' }],
        land: { queue: [] },
        ci: [],
        release: {},
        apps: [],
        changes: [
          {
            id: 'c_house600000',
            project: 'Whombat',
            branch: 't3/house-wave-6',
            stop: 'check',
            state: 'running',
          },
          { id: 'c_notes000000', project: 'Notes', branch: 't3/notes-watch', stop: 'out', state: 'passed' },
        ],
        today: { checked: 4, caught: 1, joined: 2, released: 1 },
        night: { state: 'passed', others: 1 },
      },
      branchThreads: new Map([
        ['t3/house-wave-6', [{ key: 'k_house6', title: 'House wave 6', project: 'Whombat' }]],
      ]),
      buildsMissing: false,
      buildsDown: false,
      now: NOW,
      timeZone: 'UTC',
    }).view;
    if (view.kind !== 'flows') throw new Error('not flows');
    expect(view.ship?.changes?.map((c) => [c.title, c.thread])).toEqual([
      ['House wave 6', 'k_house6'],
      ['Notes watch', undefined],
    ]);
    expect(view.ship?.tests[0]?.what).toBe('House wave 6');
    expect(view.ship?.today).toEqual({ checked: 4, caught: 1, joined: 2, released: 1 });
    expect(view.ship?.night).toEqual({ state: 'passed', others: 1 });
    expect(DeskWidgetView.safeParse(view).success).toBe(true);
    const locked = lockedFlows(view, 'Unlock to see it');
    expect(locked.ship?.changes?.every((c) => !c.title && !c.branch && !c.project)).toBe(true);
    expect(locked.ship?.changes?.[0]).toMatchObject({ thread: 'k_house6', stop: 'check', state: 'running' });
    expect(DeskWidgetView.safeParse(locked).success).toBe(true);
  });

  it('links a change to the card of the agent that checks it, a helper’s to its lead’s', () => {
    const read = code([
      { threadId: 'mcp:launch:lead', title: 'Home box', status: 'running' },
      {
        threadId: 'thread:delegated-task:kid',
        title: 'Box link',
        status: 'running',
        parentThreadId: 'mcp:launch:lead',
        relationshipToParent: 'subagent',
      },
      { threadId: 'other', title: 'House wave 6', status: 'running' },
    ]);
    const change = (id: string, branch: string, t3Thread?: string) => ({
      id,
      project: 'whombat-home',
      branch,
      stop: 'check' as const,
      state: 'fixing' as const,
      ...(t3Thread ? { t3Thread } : {}),
    });
    const view = softwareView('w_soft', {
      title: 'Software',
      models: null,
      modelsMissing: true,
      modelsDown: false,
      code: read,
      codeMissing: false,
      codeDown: false,
      ship: {
        tests: [],
        land: { queue: [] },
        ci: [],
        release: {},
        apps: [],
        changes: [
          change('c_link00000000', 't3/home-box-link', 'thread:delegated-task:kid'),
          change('c_ui0000000000', 't3/home-box-ui', 'mcp:launch:lead'),
          // An agent the page has no card for: the thread on its branch, as before.
          change('c_wave00000000', 't3/house-wave-6', 'gone'),
        ],
      },
      branchThreads: new Map([
        ['t3/house-wave-6', [{ key: flowKey('con_t3', 'other'), title: 'House wave 6' }]],
      ]),
      buildsMissing: false,
      buildsDown: false,
      now: NOW,
      timeZone: 'UTC',
    }).view;
    if (view.kind !== 'flows') throw new Error('not flows');
    const lead = flowKey('con_t3', 'mcp:launch:lead');
    expect(view.ship?.changes?.map((c) => [c.title, c.thread])).toEqual([
      ['Home box link', lead],
      ['Home box ui', lead],
      ['House wave 6', flowKey('con_t3', 'other')],
    ]);
    expect(view.ship?.changes?.some((c) => 't3Thread' in c)).toBe(false);
    expect(DeskWidgetView.safeParse(view).success).toBe(true);
  });
});

describe('what the page keeps in view', () => {
  const ship = (over: Partial<DeskBuildFeedShip> = {}): DeskBuildFeedShip => ({
    tests: [],
    land: { queue: [] },
    ci: [],
    release: {},
    apps: [],
    ...over,
  });
  const read = (over: Partial<SoftwareParts>) =>
    softwareView('w_soft', {
      title: 'Software',
      models: null,
      modelsMissing: true,
      modelsDown: false,
      code: null,
      codeMissing: false,
      codeDown: false,
      ship: null,
      buildsMissing: false,
      buildsDown: false,
      now: NOW,
      timeZone: 'UTC',
      ...over,
    }).view;

  it('always has a place for a thread whose change is on its way, however quiet it is', () => {
    const busy = Array.from({ length: 7 }, (_, i) => ({
      threadId: `busy${i}`,
      title: `Busy ${i}`,
      status: 'running',
      updatedAt: at(i),
    }));
    const quiet = { threadId: 'quiet', title: 'Web-only transition', status: 'waiting', updatedAt: at(2400) };
    const change = {
      id: 'c_web000000000',
      branch: 't3/web-only',
      stop: 'check' as const,
      state: 'fixing' as const,
    };
    const view = read({
      code: code([...busy, quiet]),
      ship: ship({ changes: [{ ...change, t3Thread: 'quiet' }] }),
    });
    if (view.kind !== 'flows') throw new Error('not flows');
    const key = flowKey('con_t3', 'quiet');
    expect(view.threads.map((t) => t.id)).toContain(key);
    expect(view.ship?.changes?.[0]?.thread).toBe(key);
    expect(view.more).toBe(2);
  });

  it('says once someone is on last night’s failed check, and hides which tests it was while locked', () => {
    const night = {
      state: 'failed' as const,
      at: at(3600),
      nights: 2,
      failed: 1,
      what: ['People card: answers'],
    };
    const fixOf = (...threads: Record<string, unknown>[]) => {
      const view = read({ code: code(threads), ship: ship({ night }) });
      return view.kind === 'flows' ? view.ship?.night?.fix : undefined;
    };
    const on = { threadId: 'n', title: 'Fix last night’s full check' };
    expect(fixOf({ threadId: 'x', title: 'Something else', status: 'running' })).toBeUndefined();
    expect(fixOf({ ...on, status: 'running' })).toBe('working');
    expect(fixOf({ ...on, status: 'completed', createdAt: at(1800) })).toBe('done');
    // One finished before that check ran didn't fix it.
    expect(fixOf({ ...on, status: 'completed', createdAt: at(90_000) })).toBeUndefined();
    // A thread that only asks about the check isn't fixing it.
    expect(fixOf({ ...on, title: 'Recurring full check failure', status: 'running' })).toBeUndefined();
    // A finished one stays known once newer threads pushed it off the page's own list.
    const later = read({
      code: code([{ threadId: 'x', title: 'Something else', status: 'running' }]),
      nightThreads: code([{ ...on, status: 'completed', createdAt: at(1800) }]).threads,
      ship: ship({ night }),
    });
    expect(later.kind === 'flows' && later.ship?.night?.fix).toBe('done');
    expect(later.kind === 'flows' && later.threads.map((t) => t.title)).toEqual(['Something else']);
    const view = read({ ship: ship({ night }) });
    if (view.kind !== 'flows') throw new Error('not flows');
    expect(DeskWidgetView.safeParse(view).success).toBe(true);
    const locked = lockedFlows(view, 'Unlock to see it');
    expect(locked.ship?.night).toMatchObject({ state: 'failed', nights: 2 });
    expect(locked.ship?.night?.what).toBeUndefined();
  });
});

describe('a T3 Code council', () => {
  const child = (title: string, provider: string, model: string, at: number, status = 'running') => ({
    threadId: `t-${title}-${at}`,
    title,
    provider,
    model,
    status,
    items: 3,
    createdAt: new Date(NOW.getTime() + at * 1000).toISOString(),
    updatedAt: NOW.toISOString(),
  });
  const words = (_p: string | null, m: string | null) =>
    ({ 'gpt-6.2-sol': 'GPT-6.2 Sol', 'claude-opus-5-5': 'Opus 5.5', 'gemini-4-neon': 'Gemini 4 Neon' })[
      m ?? ''
    ] ?? null;

  it('sits the latest round Whombat’s brief names, and is no council without reviewers', () => {
    expect(t3Council({ title: 'Lead' }, [], () => null)).toBeNull();
    expect(
      t3Council({ title: 'Lead' }, [child('Review the diff', 'claudeAgent', 'claude-opus-5-5', 1)], words),
    ).toBeNull();
    const c = t3Council(
      { title: 'Lead' },
      [
        child('Council · Opus 5.5 · look 1', 'claudeAgent', 'claude-opus-5-5', 1, 'completed'),
        child('Council · Opus 5.5 · look 2', 'claudeAgent', 'claude-opus-5-5', 9),
        child('Council · GPT 6.2 Sol · look 2', 'codex', 'gpt-6.2-sol', 10),
      ],
      words,
    );
    expect(c?.round).toBe(2);
    expect(c?.seats.map((s) => [s.who, s.pose])).toEqual([
      ['openai', 'thinking'],
      ['claude', 'thinking'],
    ]);
  });

  it('sits reviewers a lead titled itself, with no round to name', () => {
    const c = t3Council(
      { title: 'Invoice processing' },
      [
        child('Council Sol: invoice processing review', 'codex', 'gpt-6.2-sol', 1),
        child('Council Opus: invoice processing review', 'claudeAgent', 'claude-opus-5-5', 2),
        child('Council Neon: invoice processing review', 'antigravity', 'gemini-4-neon', 3),
      ],
      words,
    );
    expect(c?.round).toBeUndefined();
    expect(c?.seats.map((s) => [s.name, s.who, s.elder])).toEqual([
      ['Neon', 'gemini', 'scholar'],
      ['Sol', 'openai', 'tinker'],
      ['Opus', 'claude', 'weaver'],
    ]);
  });

  it('dresses each seat in its maker’s colours, a second seat of one maker in a free elder', () => {
    expect(seatElders(['claude', 'openai', 'gemini'])).toEqual(['weaver', 'tinker', 'scholar']);
    expect(seatElders(['claude', 'claude', 'other'])).toEqual(['weaver', 'wanderer', 'scholar']);
    expect(seatElders(['other', 'gemini', 'openai', 'claude'])).toEqual([
      'wanderer',
      'scholar',
      'tinker',
      'weaver',
    ]);
  });

  it('takes the newest reviewer of each model, or the highest round a loose title names', () => {
    const fresh = t3Council(
      { title: 'Lead' },
      [
        child('Council Sol: first look', 'codex', 'gpt-6.2-sol', 1, 'completed'),
        child('Council Sol: second look', 'codex', 'gpt-6.2-sol', 5),
      ],
      words,
    );
    expect(fresh?.seats.map((s) => s.pose)).toEqual(['thinking']);
    const r4 = t3Council(
      { title: 'Lead' },
      [
        child('Council r3 · VAT · Opus', 'claudeAgent', 'claude-opus-5-5', 1, 'completed'),
        child('Council r4 · VAT · Opus', 'claudeAgent', 'claude-opus-5-5', 5),
        child('Council r4 · VAT · Sol', 'codex', 'gpt-6.2-sol', 6),
      ],
      words,
    );
    expect(r4?.round).toBe(4);
    expect(r4?.seats).toHaveLength(2);
  });

  it('parses scores and verdicts from strict and loose T3 council replies without guessing', () => {
    expect(seatResultOf('Great diff.\n\nScore: 9/10\nVerdict: agree')).toEqual({
      score: 9,
      verdict: 'agree',
    });
    expect(
      seatResultOf('Issues remain.\n**Overall score:** 7.4/10\nRecommendation: Changes requested'),
    ).toEqual({
      score: 7,
      verdict: 'changes',
    });
    expect(seatResultOf('## 8/10\nVerdict: No blockers — ready to land')).toEqual({
      score: 8,
      verdict: 'agree',
    });
    expect(seatResultOf('Reviewed 2/10 files and left notes.')).toEqual({ score: null, verdict: null });
  });

  it('caches completed reviewer reads by thread and update time, and tracks multiple councils and resting history', async () => {
    const cache = new Map();
    let reads = 0;
    const rev1 = child('Council r2 · Opus', 'claudeAgent', 'claude-opus-5-5', 2, 'completed');
    const rev2 = child('Council r2 · Sol', 'codex', 'gpt-6.2-sol', 3, 'completed');
    const readAnswer = async (c: { threadId: string }) => {
      reads++;
      return c.threadId === rev1.threadId
        ? 'Score: 9/10\nVerdict: agree'
        : 'Overall score: 7/10\nVerdict: changes needed';
    };
    const first = await readSeatResults('con_t3', [rev1, rev2], readAnswer, NOW.getTime(), cache);
    const second = await readSeatResults('con_t3', [rev1, rev2], readAnswer, NOW.getTime() + 10_000, cache);
    expect(reads).toBe(2);
    expect(first.get(rev1.threadId)).toEqual({ score: 9, verdict: 'agree' });
    expect(second.get(rev2.threadId)).toEqual({ score: 7, verdict: 'changes' });

    const c = t3Council({ title: 'Billing fixes' }, [rev1, rev2], words, {
      project: 'Whombat',
      results: first,
    });
    expect(c?.project).toBe('Whombat');
    expect(c?.wrapping).toBe(true);
    expect(c?.seats.map((s) => [s.name, s.pose, s.score])).toEqual([
      ['Sol', 'doubts', 7],
      ['Opus', 'agrees', 9],
    ]);
    expect(c?.seats.every((s) => !!s.since)).toBe(true);

    // Multi-council view + locked redaction + resting history.
    const t0 = NOW.getTime();
    const rawThreads = [
      {
        threadId: 'lead-1',
        projectId: 'p1',
        title: 'Bug hunt',
        status: 'waiting',
        providerInstanceId: 'antigravity',
        model: 'gemini-4-neon',
        createdAt: new Date(t0 - 10 * 60_000).toISOString(),
        updatedAt: new Date(t0 - 5_000).toISOString(),
      },
      {
        threadId: 'lead-1-r1',
        projectId: 'p1',
        title: 'Council R4 · Neon',
        status: 'running',
        providerInstanceId: 'antigravity',
        model: 'gemini-4-neon',
        parentThreadId: 'lead-1',
        relationshipToParent: 'subagent',
        creationSource: 'mcp',
        createdAt: new Date(t0 - 3 * 60_000).toISOString(),
        updatedAt: new Date(t0 - 5_000).toISOString(),
      },
      {
        threadId: 'lead-2',
        projectId: 'p2',
        title: 'Release prep',
        status: 'waiting',
        providerInstanceId: 'claudeAgent',
        model: 'claude-opus-5-5',
        createdAt: new Date(t0 - 8 * 60_000).toISOString(),
        updatedAt: new Date(t0 - 20_000).toISOString(),
      },
      {
        threadId: 'lead-2-r1',
        projectId: 'p2',
        title: 'Council R2 · Opus',
        status: 'completed',
        providerInstanceId: 'claudeAgent',
        model: 'claude-opus-5-5',
        parentThreadId: 'lead-2',
        relationshipToParent: 'subagent',
        creationSource: 'mcp',
        createdAt: new Date(t0 - 4 * 60_000).toISOString(),
        updatedAt: new Date(t0 - 30_000).toISOString(),
      },
    ];
    const code = {
      connectionId: 'con_t3',
      threads: rawThreads.map((t) => ({
        id: t.threadId,
        projectId: t.projectId,
        title: t.title,
        status: t.status,
        program: t.providerInstanceId,
        model: t.model,
        parent: t.parentThreadId ?? null,
        byAgent: false,
        items: 5,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      })),
      bodies: [{ threads: rawThreads }],
      projects: new Map([
        ['p1', 'acme-app'],
        ['p2', 'Whombat'],
      ]),
      snapshot: null,
      movedAt: new Map(rawThreads.map((t) => [t.threadId, Date.parse(t.updatedAt)])),
    };
    const parts = codeParts(code, 'en', t0, new Map([['lead-2-r1', { score: 9, verdict: 'agree' }]]));
    expect(parts.councils).toHaveLength(2);
    expect(parts.councils[0]?.topic).toBe('Bug hunt');
    expect(parts.councils[0]?.project).toBe('acme-app');
    expect(parts.councils[1]?.topic).toBe('Release prep');
    expect(parts.councils[1]?.wrapping).toBe(true);
    expect(parts.councils[1]?.seats[0]?.score).toBe(9);

    const view = softwareView('w_sw', {
      title: 'Software',
      models: null,
      modelsMissing: true,
      modelsDown: false,
      code,
      codeMissing: false,
      codeDown: false,
      seatResults: new Map([['lead-2-r1', { score: 9, verdict: 'agree' }]]),
      ship: null,
      buildsMissing: true,
      buildsDown: false,
      now: NOW,
      timeZone: 'UTC',
    }).view;
    expect(view.kind).toBe('flows');
    if (view.kind === 'flows') {
      expect(view.councils).toHaveLength(2);
      expect(view.councilsToday).toBe(2);
      const locked = lockedFlows(view, 'Hidden');
      expect(locked.council?.topic).toBe('Hidden');
      expect(locked.council?.project).toBeUndefined();
      expect(locked.councils?.every((x) => x.topic === 'Hidden' && x.project === undefined)).toBe(true);
    }

    // History captures a finished council's summary when it leaves the active set.
    const store = new Map();
    noteCouncilHistory('k1', parts.councils, {}, NOW, 'UTC', store);
    const after = noteCouncilHistory(
      'k1',
      parts.councils.slice(0, 1),
      {},
      new Date(t0 + 60_000),
      'UTC',
      store,
    );
    expect(after.today).toBe(2);
    expect(after.last?.topic).toBe('Release prep');
    expect(after.last?.agreed).toBe(true);
    expect(after.last?.scores).toEqual([{ who: 'claude', score: 9 }]);
  });
});

/** Fusebox's ledger as `/api/usage/observations?view=combined` answers it: newest first, in the range, by source. */
function ledger(items: Record<string, unknown>[]) {
  const asked: Record<string, string>[] = [];
  const page: LedgerPage = async (q) => {
    asked.push(q);
    const from = Date.parse(q.start ?? '');
    const to = Date.parse(q.end ?? '');
    const rows = items
      .filter((i) => i.source === q.source || (i.source === 'proxy' && q.source === 'antigravity'))
      .filter((i) => (i.event_at_ms as number) >= from && (i.event_at_ms as number) < to)
      .sort(
        (a, b) =>
          (b.event_at_ms as number) - (a.event_at_ms as number) || (b.id as number) - (a.id as number),
      );
    const offset = Number(q.offset);
    const limit = Number(q.limit);
    return { items: rows.slice(offset, offset + limit), total: rows.length, limit, offset };
  };
  return { page, asked };
}

let nextId = 1;
/** A collected record from a stand-in collector, `secondsAgo` before NOW. */
const usage = (secondsAgo: number, output: number, over: Record<string, unknown> = {}) => {
  const id = nextId++;
  return {
    id,
    event_at_ms: NOW.getTime() - secondsAgo * 1000,
    source: 'antigravity',
    provider: 'antigravity',
    actual_model: 'gemini-4-neon',
    origin_id: 'collector:c1',
    collector_label: 'Work laptop',
    canonical_key: `["event","antigravity","antigravity","step:conv-${id}:1"]`,
    tokens: { input: 900, output },
    ...over,
  };
};
const total = (c: Collected) => [...c.seen.values()].reduce((sum, r) => sum + r.tokens, 0);

describe('the makers’ output collected afterwards, from Fusebox’s ledger', () => {
  it('counts only the imported records of the hour, each once, and leaves the request log’s to the request log', async () => {
    const { page } = ledger([
      usage(90, 3000),
      usage(100, 600, { actual_model: 'claude-opus-5-5' }),
      // The request log counted this one already.
      usage(30, 9000, { source: 'proxy', provider: 'anthropic', actual_model: 'claude-opus-5-5' }),
      usage(2 * 3600, 5000),
      usage(80, 0),
    ]);
    const c = noCollected();
    await collectUsage(c, page, NOW);
    await collectUsage(c, page, NOW);
    expect(c.seen.size).toBe(2);
    expect(total(c)).toBe(3600);
    expect([...c.seen.values()].map((r) => [r.maker, r.program])).toEqual([
      ['gemini', 'Antigravity'],
      ['claude', 'Antigravity'],
    ]);
  });

  it('counts a record Fusebox saved again under a new id once', async () => {
    const first = usage(90, 3000);
    const c = noCollected();
    await collectUsage(c, ledger([first]).page, NOW);
    await collectUsage(c, ledger([{ ...first, id: 999, tokens: { output: 3000 } }]).page, NOW);
    expect(total(c)).toBe(3000);
  });

  it('says the rate over the minute that ended a minute ago, and fills the hour as records come in', async () => {
    const c = noCollected();
    await collectUsage(
      c,
      ledger([usage(30, 6000), usage(90, 1200), usage(110, 600), usage(600, 6000)]).page,
      NOW,
    );
    const { rate, programs } = collectedFlow(c, NOW);
    // 60 to 120 seconds ago: what came in too late for the last minute, not yet what is still coming.
    expect(rate).toEqual({ claude: 0, openai: 0, gemini: 30 });
    expect(programs.gemini.get('Antigravity')).toBe(30);
    const read = modelsOf(
      {
        tally: { lastId: -1, minutes: new Map() },
        rate: { claude: 20, openai: 0, gemini: 0 },
        to: { claude: [{ to: 'code', name: 'Claude Code', rate: 20 }], openai: [], gemini: [] },
        split: {
          claude: { code: 20, whombat: 0, other: 0 },
          openai: { code: 0, whombat: 0, other: 0 },
          gemini: { code: 0, whombat: 0, other: 0 },
        },
      },
      c,
      [],
      NOW,
    );
    // Claude's rate is the request log's alone, as soon as it was; Gemini's comes from the collected records.
    expect(read.rate).toEqual({ claude: 20, openai: 0, gemini: 30 });
    expect(read.to.gemini).toEqual([{ to: 'code', name: 'Antigravity', rate: 30 }]);
    expect(read.split.gemini.code).toBe(30);
    expect(read.lagged).toEqual({ claude: false, openai: false, gemini: true });
    expect(read.minutes.gemini.reduce((a, b) => a + b, 0)).toBe(13_800);
  });

  it('reads only what is new, a few pages at a time, and the rest of the hour the next time', async () => {
    const many = Array.from({ length: 1500 }, (_, i) => usage(30 + i * 2, 10));
    const { page, asked } = ledger(many);
    const c = noCollected();
    await collectUsage(c, page, NOW);
    // Antigravity's pages ran out at the cap; the other sources answered with one empty page each.
    expect(asked.filter((q) => q.source === 'antigravity')).toHaveLength(COLLECTED_PAGES);
    expect(c.seen.size).toBe(COLLECTED_PAGES * 250);
    asked.length = 0;
    await collectUsage(c, page, NOW);
    expect(c.seen.size).toBe(1500);
    asked.length = 0;
    // Nothing new: one page from a few minutes behind the newest record counted, for each source.
    await collectUsage(c, page, new Date(NOW.getTime() + 10_000));
    expect(asked.map((q) => q.source)).toEqual(['antigravity', 'claude_code', 'codex']);
    expect(Date.parse(asked[0]?.start ?? '')).toBeGreaterThan(NOW.getTime() - 6 * 60_000);
    expect(asked.every((q) => q.view === 'combined' && q.offset === '0')).toBe(true);
    expect(c.seen.size).toBe(1500);
  });

  it('goes on with the request log alone when the ledger refuses, and says so once', async () => {
    const warned: string[] = [];
    const warn = (_: Record<string, unknown>, message: string) => warned.push(message);
    let calls = 0;
    const refusing: LedgerPage = async () => {
      calls++;
      throw new ReadProblem('Fusebox answered with an error.', false, 404);
    };
    const ledgers = new Map();
    const at = (ms: number) => new Date(NOW.getTime() + ms);
    expect((await refreshCollected('con_fb', refusing, at(0), warn, 1000, ledgers)).seen.size).toBe(0);
    await refreshCollected('con_fb', refusing, at(COLLECTED_EVERY_MS), warn, 1000, ledgers);
    expect(calls).toBe(1);
    await refreshCollected('con_fb', refusing, at(COLLECTED_REFUSED_MS), warn, 1000, ledgers);
    expect(calls).toBe(2);
    expect(warned).toHaveLength(1);
    // It answers again: the next refusal is told again.
    const answering = ledger([usage(90, 600)]).page;
    const later = COLLECTED_REFUSED_MS * 2;
    expect((await refreshCollected('con_fb', answering, at(later), warn, 1000, ledgers)).seen.size).toBe(1);
    const busy: LedgerPage = async () => {
      throw new ReadProblem('Fusebox answered with an error.', false, 503);
    };
    await refreshCollected('con_fb', busy, at(later + COLLECTED_EVERY_MS), warn, 1000, ledgers);
    expect(warned).toHaveLength(2);
  });
});

describe('where the tokens go now', () => {
  const split = (code: number, whombat = 0, other = 0) => ({ code, whombat, other });
  const models = (
    s: Partial<Record<'claude' | 'openai' | 'gemini', ReturnType<typeof split>>>,
    lagged: Partial<Record<'claude' | 'openai' | 'gemini', boolean>> = {},
  ) => ({
    split: { claude: split(0), openai: split(0), gemini: split(0), ...s },
    lagged: { claude: false, openai: false, gemini: false, ...lagged },
  });
  const t = NOW.getTime();
  const share = (to: string, who: Share['who'], secondsAgo: number): Share => ({
    to,
    who,
    movedAt: t - secondsAgo * 1000,
  });

  it('shares a maker’s coding tokens equally over its work that moved, and gives quiet work none', () => {
    const { inflow, sinks } = attribute(
      [share('a', 'claude', 5), share('b', 'claude', 30), share('quiet', 'claude', ACTIVE_MS / 1000 + 30)],
      models({ claude: split(90) }),
      t,
    );
    expect(inflow.get('a')).toEqual([{ from: 'claude', rate: 45 }]);
    expect(inflow.get('b')).toEqual([{ from: 'claude', rate: 45 }]);
    expect(inflow.has('quiet')).toBe(false);
    expect(sinks).toEqual({ whombat: [], elsewhere: [] });
  });

  it('draws no flow where a maker sends nothing, and a flow without a rate where nothing measures it', () => {
    const shares = [share('a', 'claude', 5), share('council', 'openai', 5)];
    expect(attribute(shares, models({ openai: split(0.2) }), t).inflow.size).toBe(0);
    expect(Object.fromEntries(attribute(shares, null, t).inflow)).toEqual({
      a: [{ from: 'claude' }],
      council: [{ from: 'openai' }],
    });
  });

  it('runs a helper’s maker into its thread’s card, and the council’s seats’ makers into the council', () => {
    const { inflow } = attribute(
      [
        share('a', 'claude', 5),
        share('a', 'gemini', 10),
        share('council', 'gemini', 20),
        share('council', 'openai', 2),
      ],
      models({ claude: split(40), gemini: split(30), openai: split(12) }),
      t,
    );
    expect(inflow.get('a')).toEqual([
      { from: 'claude', rate: 40 },
      { from: 'gemini', rate: 15 },
    ]);
    expect(inflow.get('council')).toEqual([
      { from: 'openai', rate: 12 },
      { from: 'gemini', rate: 15 },
    ]);
  });

  it('waits a minute more for work whose tokens are collected afterwards', () => {
    const late = [share('a', 'gemini', 100)];
    expect(attribute(late, models({ gemini: split(30) }), t).inflow.size).toBe(0);
    expect(attribute(late, models({ gemini: split(30) }, { gemini: true }), t).inflow.get('a')).toEqual([
      { from: 'gemini', rate: 30 },
    ]);
  });

  it('sends Whombat’s own and other programs’ tokens to their sinks, and coding tokens no work here takes Elsewhere', () => {
    const { inflow, sinks } = attribute(
      [share('a', 'claude', 5)],
      models({ claude: split(20, 6, 0.3), gemini: split(12, 0, 2) }),
      t,
    );
    expect(inflow.get('a')).toEqual([{ from: 'claude', rate: 20 }]);
    expect(sinks).toEqual({
      whombat: [{ from: 'claude', rate: 6 }],
      elsewhere: [{ from: 'gemini', rate: 14 }],
    });
  });

  it('routes non-Whombat machine-key tokens into active thinking council seats instead of Elsewhere', () => {
    // Reproduces ChatGPT/Codex arriving through a machine key without client_app while its council seat is thinking.
    const { inflow, sinks, answering } = attribute(
      [share('council', 'openai', 5)],
      models({ openai: split(0, 0, 49.5) }),
      t,
    );
    expect(inflow.get('council')).toEqual([{ from: 'openai', rate: 49.5 }]);
    expect(sinks).toEqual({ whombat: [], elsewhere: [] });
    expect(answering.openai).toBe(1);

    // Even when a thinking council seat has been silent for >60 s during a reasoning turn, softwareView still routes
    // its maker's tokens into the council instead of Elsewhere.
    const read = code([
      { threadId: 'lead', title: 'Remove Home Feature', status: 'running', updatedAt: at(120) },
      { ...reviewer('r1', 'Sol', 'gpt-6.2-sol', 'codex', 'running'), updatedAt: at(120) },
    ]);
    const view = softwareView('w_soft', {
      title: 'Software',
      models: {
        rate: { claude: 0, openai: 49.5, gemini: 0 },
        to: { claude: [], openai: [{ to: 'other', name: 'thetitan', rate: 49.5 }], gemini: [] },
        split: { claude: split(0), openai: split(0, 0, 49.5), gemini: split(0) },
        lagged: { claude: false, openai: false, gemini: false },
        minutes: { claude: [], openai: [], gemini: [] },
        limits: new Map(),
        week: new Map(),
      },
      modelsMissing: false,
      modelsDown: false,
      code: read,
      codeMissing: false,
      codeDown: false,
      ship: null,
      buildsMissing: true,
      buildsDown: false,
      now: NOW,
      timeZone: 'Europe/Amsterdam',
    });
    expect(view.view.kind === 'flows' && view.view.council?.inflow).toEqual([{ from: 'openai', rate: 49.5 }]);
    expect(view.view.kind === 'flows' && view.view.sinks).toEqual({ whombat: [], elsewhere: [] });
    expect(view.view.kind === 'flows' && view.view.makers.find((m) => m.id === 'openai')?.busy).toBe(1);
  });

  it('knows a thread moved from T3 Code’s time, or from its steps between reads', () => {
    const first = movesOf(undefined, [{ id: 'a', items: 10, updatedAt: at(600) }], t);
    expect(first.get('a')?.at).toBe(t - 600_000);
    const later = t + 10_000;
    const grew = movesOf(first, [{ id: 'a', items: 12, updatedAt: at(600) }], later);
    expect(grew.get('a')?.at).toBe(later);
    expect(movesOf(grew, [], later + 10_000).size).toBe(0);
  });

  it('gives a thread its helpers’ makers and the council its thinking seats’, in the view', () => {
    const now = (secondsAgo: number) => at(secondsAgo);
    const read = code([
      { threadId: 'lead', title: 'Lead', status: 'running', updatedAt: now(5) },
      { threadId: 'b', title: 'Room screens', status: 'running', updatedAt: now(5) },
      { threadId: 'q', title: 'Quiet', status: 'running', updatedAt: now(600) },
      // Held by its own command (a land) since a moment ago: it asks Claude for nothing now.
      { threadId: 'w', title: 'Landing', status: 'waiting', updatedAt: now(5) },
      {
        threadId: 'h1',
        title: 'Helper',
        status: 'running',
        parentThreadId: 'b',
        relationshipToParent: 'subagent',
        providerInstanceId: 'antigravity',
        model: 'gemini-4-neon',
        updatedAt: now(8),
      },
      reviewer('r1', 'Sol', 'gpt-6.2-sol', 'codex', 'running'),
      reviewer('r3', 'Neon', 'gemini-4-neon', 'antigravity', 'running'),
    ]);
    const view = softwareView('w_soft', {
      title: 'Software',
      models: {
        rate: { claude: 40, openai: 10, gemini: 30 },
        to: {
          claude: [{ to: 'code', name: 'Claude Code', rate: 40 }],
          openai: [{ to: 'code', name: 'Codex', rate: 10 }],
          gemini: [{ to: 'code', name: 'Antigravity', rate: 30 }],
        },
        split: {
          claude: { code: 40, whombat: 0, other: 0 },
          openai: { code: 10, whombat: 0, other: 0 },
          gemini: { code: 30, whombat: 0, other: 0 },
        },
        lagged: { claude: false, openai: false, gemini: true },
        minutes: { claude: [], openai: [], gemini: [] },
        limits: new Map(),
        week: new Map(),
      },
      modelsMissing: false,
      modelsDown: false,
      code: read,
      codeMissing: false,
      codeDown: false,
      ship: null,
      buildsMissing: true,
      buildsDown: false,
      now: NOW,
      timeZone: 'UTC',
      locale: 'en',
    }).view;
    const parsed = DeskWidgetView.parse(view);
    if (parsed.kind !== 'flows') throw new Error('not flows');
    const by = Object.fromEntries(parsed.threads.map((x) => [x.title, x.inflow]));
    expect(by).toEqual({
      Lead: [{ from: 'claude', rate: 20 }],
      'Room screens': [
        { from: 'claude', rate: 20 },
        { from: 'gemini', rate: 15 },
      ],
      Quiet: undefined,
      Landing: undefined,
    });
    expect(parsed.council?.inflow).toEqual([
      { from: 'openai', rate: 10 },
      { from: 'gemini', rate: 15 },
    ]);
    expect(parsed.sinks).toEqual({ whombat: [], elsewhere: [] });
    // Answering counts the work each maker's tokens flow into now: the Gemini helper and Neon's seat; Claude's lead and
    // room screens, not the quiet thread or the one held by its land.
    expect(parsed.makers.find((m) => m.id === 'gemini')?.busy).toBe(2);
    expect(parsed.makers.find((m) => m.id === 'claude')?.busy).toBe(2);
  });
});

describe('the machines and the newest thing that happened', () => {
  const read = code([
    { threadId: 'lead', title: 'How to build the dev flows screen', status: 'running', createdAt: at(900) },
    { threadId: 'b', title: 'House wave 6: room screens', status: 'running' },
    { threadId: 'c', title: 'Watch-only accounts', status: 'starting' },
    { threadId: 'done', title: 'Finished', status: 'completed' },
    {
      threadId: 'h1',
      title: 'Helper',
      status: 'running',
      parentThreadId: 'b',
      relationshipToParent: 'subagent',
    },
    reviewer('r1', 'Sol', 'gpt-6.2-sol', 'codex', 'completed'),
    reviewer('r2', 'Opus', 'claude-opus-5-5', 'claudeAgent', 'running'),
  ]);
  const machine = (id: string, name: string): DeskFlowMachine => ({
    id,
    name,
    mark: 'debian',
    state: 'ok',
    model: 'AMD Ryzen 9 7950X 16-Core Processor',
    threads: 32,
    cpu: 42,
    memory: 52,
    memoryUsedGb: 66.9,
    memoryGb: 125.6,
    tempC: 72,
    hot: false,
    upS: 259_242,
    cpuLine: [20, 30, 42],
    memoryLine: [50, 51, 52],
  });
  const parts = (over: Partial<SoftwareParts> = {}): SoftwareParts => ({
    title: 'Software',
    models: null,
    modelsMissing: true,
    modelsDown: false,
    code: read,
    codeMissing: false,
    codeDown: false,
    ship: {
      tests: [
        { label: 'The Dragon', what: 't3/house-wave-6', state: 'running', step: 'web tests' },
        { label: 'The Beast', what: 't3/finance', state: 'queued' },
      ],
      land: { queue: [] },
      ci: [],
      release: {},
      apps: [],
    },
    buildsMissing: false,
    buildsDown: false,
    machines: {
      machines: [
        { machine: machine('the-dragon', 'The Dragon'), t3: true },
        { machine: machine('the-beast', 'thebeast'), t3: false },
      ],
    },
    news: { kind: 'passed', at: at(30), what: 't3/house-wave-6', where: 'The Dragon' },
    now: NOW,
    timeZone: 'UTC',
    locale: 'en',
    ...over,
  });
  const flows = (p: SoftwareParts) => {
    const view = DeskWidgetView.parse(softwareView('w_soft', p).view);
    if (view.kind !== 'flows') throw new Error('not flows');
    return view;
  };

  it('puts what is at work on each machine on its card, T3 Code’s threads on the machine it runs on', () => {
    const view = flows(parts());
    expect(view.machines?.map((m) => m.id)).toEqual(['the-dragon', 'the-beast']);
    expect(view.machines?.[0]).toMatchObject({ cpu: 42, memoryUsedGb: 66.9, cpuLine: [20, 30, 42] });
    // Three threads at work, with the helper and the reviewer still thinking.
    expect(view.machines?.[0]?.work).toEqual([
      { kind: 'code', state: 'running', n: 3, helpers: 2 },
      { kind: 'tests', what: 't3/house-wave-6', step: 'web tests', state: 'running' },
    ]);
    expect(view.machines?.[1]?.work).toEqual([{ kind: 'tests', what: 't3/finance', state: 'queued' }]);
    expect(view.news).toMatchObject({ kind: 'passed', where: 'The Dragon' });
    expect(view.machinesState).toBeUndefined();
  });

  it('says on a thread’s card what it is busy with, and on a locked screen not which test', () => {
    const key = flowKey('con_t3', 'b');
    const since = NOW.getTime() - 120_000;
    const trail = [{ s: 1780 }, { doing: 'testing' as const, s: 20, failed: true }];
    const doings = new Map([
      [key, { doing: { doing: 'fixing' as const, what: 'screens' as const, since }, trail }],
    ]);
    const view = flows(parts({ doings }));
    const card = view.threads.find((t) => t.id === key);
    expect(card).toMatchObject({ doing: 'fixing', doingSince: new Date(since).toISOString(), trail });
    expect(card?.step).toContain('Screen checks');
    const locked = lockedFlows(view, 'Unlock to see it').threads.find((t) => t.id === key);
    expect(locked).toMatchObject({ doing: 'fixing', trail });
    expect(locked?.step).toBeUndefined();
  });

  it('says why there are no machines', () => {
    const view = flows(parts({ machines: { machines: [], state: 'down' }, news: null }));
    expect(view.machines).toBeUndefined();
    expect(view.machinesState).toBe('down');
    expect(view.news).toBeUndefined();
  });

  it('keeps the machines’ figures on a locked screen, without what runs on them or what the news is about', () => {
    const locked = lockedFlows(flows(parts()), 'Unlock to see it');
    expect(locked.machines?.[0]).toMatchObject({
      name: 'The Dragon',
      cpu: 42,
      cpuLine: [20, 30, 42],
      tempC: 72,
    });
    expect(locked.machines?.[0]?.work).toEqual([
      { kind: 'code', state: 'running', n: 3, helpers: 2 },
      { kind: 'tests', state: 'running' },
    ]);
    expect(locked.news).toEqual({ kind: 'passed', at: at(30), where: 'The Dragon' });
    expect(DeskWidgetView.safeParse(locked).success).toBe(true);
  });

  it('reads what news is made of from the threads, the council and the builds', () => {
    const f = newsFacts(parts());
    expect([...(f.threads?.keys() ?? [])]).toEqual(['lead', 'b', 'c']);
    expect(f.threads?.get('b')).toEqual({ title: 'House wave 6: room screens', waiting: false });
    expect([...f.listed]).toEqual(['lead', 'b', 'c', 'done']);
    expect([...f.completed]).toEqual(['done']);
    expect(f.council).toEqual({ topic: 'How to build the dev flows screen', round: 2 });
    expect(f.ship?.tests).toHaveLength(2);
    // T3 Code didn't answer: nothing says whether its threads and council are still there.
    const down = newsFacts(parts({ code: null, codeDown: true }));
    expect(down.threads).toBeNull();
    expect(down.council).toBeUndefined();
  });

  it('estimates remaining seconds for running jobs from start time and progress, and keeps feed ETAs', () => {
    expect(
      estimateJobEta({ label: 'The Beast', state: 'running', progress: 80, at: at(400) }, NOW),
    ).toMatchObject({ etaS: 100 });
    expect(
      estimateJobEta({ label: 'The Beast', state: 'running', progress: 50, etaS: 42, at: at(400) }, NOW),
    ).toMatchObject({ etaS: 42 });
    expect(
      estimateJobEta({ label: 'The Beast', state: 'running', progress: 2, at: at(100) }, NOW).etaS,
    ).toBeUndefined();
    expect(
      estimateJobEta({ label: 'The Beast', state: 'queued', progress: 50, at: at(100) }, NOW).etaS,
    ).toBeUndefined();
  });

  it('populates Whombat active work and finished-today list, and hides both when locked', () => {
    const view = flows(
      parts({
        whombatWork: 'Checking home energy meters',
        code: {
          ...read,
          snapshot: {
            readAt: NOW,
            environment: { id: null, name: null, version: null, os: null },
            programs: [],
            projects: [],
            projectCount: 0,
            open: new Map(),
            missed: [],
            threads: [
              {
                id: 't_done_1',
                projectId: 'prj_1',
                title: 'Fix inverter cache',
                status: 'completed',
                program: 'claudeAgent',
                model: 'claude-opus-5-5',
                createdAt: new Date(NOW.getTime() - 3600_000),
                updatedAt: new Date(NOW.getTime() - 600_000),
                settled: true,
                child: false,
                items: 8,
              },
            ],
            activity: new Map(),
            requests: [],
            tasks: [],
            seenSince: null,
          },
        },
      }),
    );
    expect(view.whombat).toEqual({ active: true, what: 'Checking home energy meters' });
    expect(view.doneList).toEqual([
      { title: 'Fix inverter cache', who: 'claude', at: new Date(NOW.getTime() - 600_000).toISOString() },
    ]);
    const locked = lockedFlows(view, 'Unlock to see it');
    expect(locked.whombat).toEqual({ active: true });
    expect(locked.doneList).toBeUndefined();
    expect(DeskWidgetView.safeParse(locked).success).toBe(true);
  });
});
