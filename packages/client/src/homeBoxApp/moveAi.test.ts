import { QueryClient } from '@tanstack/query-core';
import type { MoveAi, MoveAiLive, MoveAiRun, Proposal } from '@whombat/home-api/v2';
import { MOVE_AI_CALL_EXAMPLES, MOVE_AI_READY, PROPOSALS } from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { applyHomeLiveMessage, HOME_MOVE_AI_LIVE_KEY } from './live';
import { homeMigrateStepsView } from './migrate';
import {
  homeMigrateFlowSteps,
  homeMoveAiEndNote,
  homeMoveAiParts,
  homeMoveAiProblemText,
  homeMoveAiReadyView,
  homeMoveAiRunningView,
  homeMoveAiScreen,
  homeMoveAiShown,
  homeMoveAiStartView,
  homeMoveAiWaiting,
  homeProposalView,
} from './moveAi';
import { homeAppQueryKey } from './react';

const o = { locale: 'en', timeZone: 'Europe/Amsterdam' };
const ready = MOVE_AI_READY as unknown as MoveAi;
const running = MOVE_AI_CALL_EXAMPLES['move.ai.start'].output as unknown as MoveAi;
const runningRun = running.run as MoveAiRun;
const cancelled = MOVE_AI_CALL_EXAMPLES['move.ai.cancel'].output as unknown as MoveAi;
const list = MOVE_AI_CALL_EXAMPLES['move.ai.proposals'].output;
const items = list.items as unknown as Proposal[];
const P = PROPOSALS as unknown as Record<keyof typeof PROPOSALS, Proposal>;

describe('who sees the AI move', () => {
  it('is for owners and admins on a Home box at 2.14', () => {
    expect(homeMoveAiShown({ major: 2, minor: 14 }, 'owner')).toBe(true);
    expect(homeMoveAiShown({ major: 2, minor: 14 }, 'admin')).toBe(true);
    expect(homeMoveAiShown({ major: 2, minor: 14 }, 'member')).toBe(false);
    expect(homeMoveAiShown({ major: 2, minor: 13 }, 'owner')).toBe(false);
  });

  it('makes the move five steps, Sort it out third', () => {
    expect(homeMigrateFlowSteps(true)).toEqual(['home_assistant', 'bring_in', 'sort', 'rooms', 'choose']);
    expect(homeMigrateFlowSteps(false)).toHaveLength(4);
    const v = homeMigrateStepsView('sort', o);
    expect(v.stepOf).toBe('Step 3 of 5');
    expect(v.steps.map((s) => s.state)).toEqual(['done', 'done', 'now', 'later', 'later']);
    expect(homeMigrateStepsView('rooms', o, true).stepOf).toBe('Step 4 of 5');
    expect(homeMigrateStepsView('rooms', o).stepOf).toBe('Step 3 of 4');
  });
});

describe('before it starts', () => {
  it('counts each part and lists what goes and what never goes', () => {
    const v = homeMoveAiStartView(
      ready,
      { open: 12, dashboards: { count: 3, cards: 7 }, automations: 16, owner: 'Mara Okafor' },
      o,
    );
    expect(v.parts.map((p) => p.part)).toEqual(['answers', 'dashboards', 'automations']);
    expect(v.parts[0]?.sub).toContain('12');
    expect(v.parts[1]?.sub).toContain('7');
    expect(v.parts[2]?.sub).toContain('16');
    expect(v.yes).toHaveLength(3);
    expect(v.no).toHaveLength(4);
    expect(v.who).toContain('Mara Okafor');
    expect(v.off).toBeNull();
  });

  it('says why it can’t start and where the way out is', () => {
    const off = homeMoveAiStartView({ ...ready, can: { start: false, why: 'learning_off' } }, {}, o);
    expect(off.off).toMatchObject({ why: 'learning_off', settings: true });
    expect(off.parts[0]?.sub).not.toMatch(/\d/);
    const busy = homeMoveAiStartView({ ...ready, can: { start: false, why: 'busy' } }, {}, o);
    expect(busy.off).toMatchObject({ why: 'busy', settings: false, text: null });
    const none = homeMoveAiStartView({ ...ready, disclosure: { ...ready.disclosure, to: null } }, {}, o);
    expect(none.who).toBeNull();
  });

  it('sends the ticked parts in the contract’s order', () => {
    expect(homeMoveAiParts(new Set(['automations', 'answers']))).toEqual(['answers', 'automations']);
  });
});

describe('while it works', () => {
  it('shows the fixed steps, done ones with their counts', () => {
    const run = {
      ...runningRun,
      step: 'dashboards' as const,
      counts: { answers: 12, dashboards: 1, rules: 0, stays: 0 },
    };
    const v = homeMoveAiRunningView(run, o);
    expect(v.steps.map((s) => s.state)).toEqual(['done', 'done', 'now', 'wait', 'wait']);
    expect(v.steps[1]?.sub).toContain('12');
    expect(v.steps[4]?.sub).not.toBeNull();
    expect(v.lead).toContain('10:02');
  });

  it('marks a part nobody asked for', () => {
    const run = { ...runningRun, parts: ['answers' as const], step: 'reading' as const };
    const v = homeMoveAiRunningView(run, o);
    expect(v.steps.filter((s) => s.state === 'skipped').map((s) => s.step)).toEqual([
      'dashboards',
      'automations',
    ]);
  });

  it('picks the screen: running, what it decided, or before it starts', () => {
    expect(homeMoveAiScreen(running, 0)).toBe('running');
    expect(homeMoveAiScreen(ready, 5)).toBe('ready');
    expect(homeMoveAiScreen(ready, 5, true)).toBe('start');
    expect(homeMoveAiScreen(cancelled, 0)).toBe('start');
    expect(homeMoveAiScreen(cancelled, 2)).toBe('ready');
    expect(homeMoveAiEndNote(cancelled, o)?.tone).toBe('plain');
    expect(homeMoveAiEndNote({ state: 'failed', problem: 'took_too_long' }, o)?.text).not.toBeNull();
    expect(homeMoveAiEndNote(ready, o)).toBeNull();
  });

  it('says a refusal of the move’s calls in words', () => {
    const notRunning = new HomeBoxV2Error({ code: 'move_ai', problem: 'not_running' });
    const learning = new HomeBoxV2Error({ code: 'move_ai', problem: 'learning_off' });
    expect(homeMoveAiProblemText(notRunning, o)).not.toBe(homeMoveAiProblemText(learning, o));
    expect(homeMoveAiProblemText(new Error('x'), o)).toBeTruthy();
  });
});

describe('what Home decided', () => {
  it('counts the tiles and Accept all from the run’s counts', () => {
    const v = homeMoveAiReadyView(ready, { items, counts: list.counts }, 'owner', o);
    expect(v.tiles.map((t) => [t.key, t.value])).toEqual([
      ['safe', '3'],
      ['look', '1'],
      ['unsure', '0'],
      ['stays', '1'],
    ]);
    expect(v.acceptAll.count).toBe(3);
    expect(v.groups.map((g) => g.kind)).toEqual(['answer', 'dashboard', 'rule', 'stays']);
    expect(v.sub).toContain('10:09');
  });

  it('declines the rest without what Accept all takes, and an admin never a safety one', () => {
    const owner = homeMoveAiReadyView(ready, { items, counts: list.counts }, 'owner', o);
    expect(owner.declineRest.ids).toEqual([P.safety.id]);
    const admin = homeMoveAiReadyView(ready, { items, counts: list.counts }, 'admin', o);
    expect(admin.declineRest.ids).toEqual([]);
  });

  it('keeps safety to the owner, one by one', () => {
    expect(homeProposalView(P.safety, 'owner', o)).toMatchObject({ act: 'decide', primary: true });
    expect(homeProposalView(P.safety, 'admin', o)).toMatchObject({ act: 'owner_only', primary: false });
    expect(homeProposalView(P.safety, 'admin', o).note).toBeTruthy();
    expect(homeProposalView(P.answer, 'admin', o)).toMatchObject({ act: 'decide', primary: false });
  });

  it('shows evidence, confidence and what a decided or stale one is', () => {
    const v = homeProposalView(P.dashboard, 'owner', o);
    expect(v.evidence.map((e) => e.ref)).toEqual(['dashboard-hall', 'dashboard-hall/0/2', 'hall-ceiling.on']);
    expect(v.confidence.tone).toBe('plain');
    expect(homeProposalView({ ...P.answer, state: 'accepted' }, 'owner', o)).toMatchObject({
      act: 'none',
      chip: { tone: 'ok' },
    });
    expect(homeProposalView({ ...P.answer, state: 'stale' }, 'owner', o).act).toBe('stale');
    expect(homeProposalView({ ...P.answer, confidence: 'low' }, 'owner', o).lowNote).toBeTruthy();
    expect(homeProposalView(P.stays, 'owner', o)).toMatchObject({
      act: 'none',
      stays: { automation: 'Doorbell: notify' },
    });
  });

  it('puts rules from one automation in one box with Accept both', () => {
    const second: Proposal = { ...P.rule, id: 'hm_hallmotionbbbbbb' };
    const v = homeMoveAiReadyView(ready, { items: [P.rule, second], counts: list.counts }, 'admin', o);
    const entry = v.groups[0]?.entries[0];
    expect(entry?.type).toBe('group');
    if (entry?.type !== 'group') return;
    expect(entry.name).toBe(P.rule.subject);
    expect(entry.accept?.ids).toEqual([P.rule.id, second.id]);
    // An admin can't accept a group with a safety rule in it.
    const withSafety = homeMoveAiReadyView(
      ready,
      { items: [P.rule, { ...second, safety: true }], counts: list.counts },
      'admin',
      o,
    ).groups[0]?.entries[0];
    expect(withSafety?.type === 'group' && withSafety.accept).toBeNull();
  });

  it('shows four entries and “n more”', () => {
    const many = Array.from({ length: 7 }, (_, i) => ({
      ...P.answer,
      id: `hm_pantrylightaaa${'abcdefg'[i]}a`,
    }));
    const v = homeMoveAiReadyView(ready, { items: many, counts: list.counts }, 'owner', o);
    expect(v.groups[0]?.entries).toHaveLength(4);
    expect(v.groups[0]?.more).toBe(3);
    const open = homeMoveAiReadyView(ready, { items: many, counts: list.counts }, 'owner', {
      ...o,
      open: new Set(['answer'] as const),
    });
    expect(open.groups[0]?.more).toBe(0);
  });

  it('points back from Rooms only while something waits', () => {
    expect(homeMoveAiWaiting(ready, list)).toBe(true);
    expect(homeMoveAiWaiting(ready, { counts: { ...list.counts, proposed: 0 } })).toBe(false);
    expect(homeMoveAiWaiting(running, list)).toBe(false);
  });
});

describe('the move’s live message', () => {
  it('moves the run on and keeps the message for the notice', () => {
    const qc = new QueryClient();
    qc.setQueryData(homeAppQueryKey('move.ai'), running);
    const message: MoveAiLive = {
      kind: 'move_ai',
      run: runningRun.id,
      step: 'automations',
      state: 'running',
      problem: null,
    };
    expect(applyHomeLiveMessage(qc, message)).toBe(true);
    expect(qc.getQueryData<MoveAi>(homeAppQueryKey('move.ai'))?.run?.step).toBe('automations');
    expect(qc.getQueryData(HOME_MOVE_AI_LIVE_KEY)).toEqual(message);
    const done: MoveAiLive = { ...message, step: 'ready', state: 'ready' };
    applyHomeLiveMessage(qc, done);
    expect(qc.getQueryData<MoveAi>(homeAppQueryKey('move.ai'))?.state).toBe('ready');
  });
});
