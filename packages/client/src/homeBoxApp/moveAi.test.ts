import { QueryClient } from '@tanstack/query-core';
import {
  type MoveAi,
  MoveAiDecided,
  type MoveAiLive,
  type MoveAiRun,
  type Proposal,
  proposalSafeForBulk,
} from '@whombat/home-api/v2';
import {
  CELLAR_BODY,
  FREEZER_BODY,
  MOVE_AI_CALL_EXAMPLES,
  MOVE_AI_READY,
  NIGHT_LANDING_BODY,
  PROPOSALS,
} from '@whombat/home-api/v2/examples';
import { describe, expect, it } from 'vitest';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import { createFakeHomeApp, FAKE_MOVE_AI_SAFETY_NOW } from './fake';
import { applyHomeLiveMessage, HOME_MOVE_AI_LIVE_KEY } from './live';
import { homeMigrateStepsView } from './migrate';
import {
  HOME_MOVE_AI_NO_OUTCOMES,
  homeMigrateFlowSteps,
  homeMoveAiDashboardOf,
  homeMoveAiDecidedNote,
  homeMoveAiDecideProblem,
  homeMoveAiEndNote,
  homeMoveAiOffer,
  homeMoveAiOutcomesWith,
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
import { homeMoveAiNames, homeProposalDoes } from './moveAiDoes';
import { homeAppQueryKey } from './react';
import { homeMigrateWords } from './words';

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

  it('never accepts a group with a safety rule together, not even for the owner', () => {
    const second: Proposal = { ...P.rule, id: 'hm_hallmotionbbbbbb', safety: true };
    for (const role of ['owner', 'admin'] as const) {
      const entry = homeMoveAiReadyView(ready, { items: [P.rule, second], counts: list.counts }, role, o)
        .groups[0]?.entries[0];
      expect(entry?.type).toBe('group');
      if (entry?.type !== 'group') return;
      expect(entry.accept).toBeNull();
      expect(entry.note).toBeTruthy();
    }
  });

  it('says the Home box’s refusal of a safety suggestion with anything else', () => {
    const refused = new HomeBoxV2Error({ code: 'invalid_input', paths: ['accept'] });
    const together = homeMoveAiDecideProblem(refused, { accept: [P.safety.id, P.rule.id] }, items, o);
    expect(together).not.toBe(homeMoveAiProblemText(refused, o));
    const withAll = homeMoveAiDecideProblem(
      refused,
      { accept: [P.safety.id], acceptAllSafe: true },
      items,
      o,
    );
    expect(withAll).toBe(together);
    // An admin's own safety accept is the owner's.
    const admin = new HomeBoxV2Error({ code: 'not_allowed', need: 'owner' });
    expect(homeMoveAiDecideProblem(admin, { accept: [P.safety.id] }, items, o)).toBe(
      homeProposalView(P.safety, 'admin', o).note,
    );
    expect(homeMoveAiDecideProblem(new Error('x'), { accept: [P.rule.id] }, items, o)).toBe(
      homeMoveAiProblemText(new Error('x'), o),
    );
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

  it('boxes only the newest run’s open rules, so an earlier run’s decided rule never hides Accept both', () => {
    const second: Proposal = { ...P.rule, id: 'hm_hallmotionbbbbbb' };
    // The newest run's rules come first; an earlier run's decided ones for the same automation after them.
    const earlier: Proposal[] = [
      { ...P.rule, id: 'hm_hallmotioncccccc', state: 'declined' },
      { ...P.rule, id: 'hm_hallmotiondddddd', state: 'accepted' },
    ];
    const v = homeMoveAiReadyView(
      ready,
      { items: [P.rule, second, ...earlier], counts: list.counts },
      'admin',
      { ...o, open: new Set(['rule'] as const) },
    );
    const entries = v.groups[0]?.entries ?? [];
    const box = entries[0];
    expect(box?.type).toBe('group');
    if (box?.type !== 'group') return;
    expect(box.items.map((i) => i.id)).toEqual([P.rule.id, second.id]);
    expect(box.accept?.ids).toEqual([P.rule.id, second.id]);
    expect(entries.slice(1).map((e) => (e.type === 'one' ? e.item.id : e.key))).toEqual(
      earlier.map((p) => p.id),
    );
    // A rule of the newest run that went stale stays in its box, and then nothing in it is accepted together.
    const stale = homeMoveAiReadyView(
      ready,
      { items: [P.rule, { ...second, state: 'stale' }, ...earlier], counts: list.counts },
      'admin',
      o,
    ).groups[0]?.entries[0];
    expect(stale?.type === 'group' && stale.items.length).toBe(2);
    expect(stale?.type === 'group' && stale.accept).toBeNull();
  });

  it('offers an accepted dashboard as the person’s own start', () => {
    const accepted = { ...P.dashboard, state: 'accepted' } as Proposal;
    const list = {
      start: null,
      dashboards: [
        {
          id: 'hb_halltabletaaaaaa',
          name: 'Hall tablet',
          madeBy: 'bring_in',
          changed: '2026-12-14T10:00:00Z',
        },
        { id: 'hb_hallaiaaaaaaaaaa', name: 'Hall tablet', madeBy: 'ai', changed: '2026-12-14T10:10:00Z' },
      ],
    } as never;
    expect(homeMoveAiDashboardOf(accepted, list)).toBe('hb_hallaiaaaaaaaaaa');
    expect(homeMoveAiDashboardOf(P.dashboard, list)).toBeNull();
    expect(homeProposalView(accepted, 'admin', { ...o, dashboards: list }).start).toMatchObject({
      id: 'hb_hallaiaaaaaaaaaa',
      now: false,
    });
    const mine = { ...(list as object), start: 'hb_hallaiaaaaaaaaaa' } as never;
    expect(homeProposalView(accepted, 'admin', { ...o, dashboards: mine }).start?.now).toBe(true);
    expect(homeProposalView(accepted, 'admin', o).start).toBeNull();
  });

  it('opens the dashboard the decision saved, and offers it as the person’s start', () => {
    const accepted = { ...P.dashboard, state: 'accepted' } as Proposal;
    const outcomes = homeMoveAiOutcomesWith(HOME_MOVE_AI_NO_OUTCOMES, {
      applied: [P.dashboard.id],
      declined: [],
      stale: [],
      dashboards: [{ proposal: P.dashboard.id, dashboard: 'hb_savedaaaaaaaaaaa' }],
      safety: [],
    });
    // A dashboard of the same name made later doesn't win over the one the decision named.
    const list = {
      start: null,
      dashboards: [
        { id: 'hb_savedaaaaaaaaaaa', name: 'Hall tablet', madeBy: 'ai', changed: '2026-12-14T10:00:00Z' },
        { id: 'hb_lateraaaaaaaaaaa', name: 'Hall tablet', madeBy: 'ai', changed: '2026-12-14T10:30:00Z' },
      ],
    } as never;
    const v = homeProposalView(accepted, 'admin', { ...o, dashboards: list, outcomes });
    expect(v.open?.id).toBe('hb_savedaaaaaaaaaaa');
    expect(v.start?.id).toBe('hb_savedaaaaaaaaaaa');
    expect(homeProposalView(P.dashboard, 'admin', { ...o, outcomes }).open).toBeNull();
  });

  it('shows a suggestion Home counts as a safety item now as one, the owner’s alone', () => {
    const outcomes = homeMoveAiOutcomesWith(HOME_MOVE_AI_NO_OUTCOMES, {
      applied: [],
      declined: [],
      stale: [],
      dashboards: [],
      safety: [P.rule.id],
    });
    const admin = homeProposalView(P.rule, 'admin', { ...o, outcomes });
    expect(admin).toMatchObject({ act: 'owner_only' });
    expect(admin.safety).toBeTruthy();
    expect(admin.safetyNow).toBeTruthy();
    const owner = homeProposalView(P.rule, 'owner', { ...o, outcomes });
    expect(owner).toMatchObject({ act: 'decide', primary: true });
    expect(owner.safetyNow).toBeTruthy();
    expect(owner.safetyNow).not.toBe(admin.safetyNow);
    // Its card in the list says so too, and Accept all takes it no more.
    const before = homeMoveAiReadyView(ready, { items, counts: list.counts }, 'owner', o).acceptAll.count;
    const after = homeMoveAiReadyView(ready, { items, counts: list.counts }, 'admin', { ...o, outcomes });
    const card = after.groups
      .flatMap((g) => g.entries)
      .flatMap((e) => (e.type === 'one' ? [e.item] : e.items))
      .find((p) => p.id === P.rule.id);
    expect(card).toMatchObject({ act: 'owner_only', safetyNow: admin.safetyNow });
    expect(after.acceptAll.count).toBe(before - 1);
    // Once decided, it waits no more.
    const decided = homeMoveAiOutcomesWith(outcomes, {
      applied: [P.rule.id],
      declined: [],
      stale: [],
      dashboards: [],
      safety: [],
    });
    expect(decided.safety).toEqual([]);
    expect(homeProposalView(P.rule, 'owner', { ...o, outcomes: decided }).safetyNow).toBeNull();
  });

  it('keeps saying a suggestion became a safety item once the Home box lists it as one', () => {
    const outcomes = homeMoveAiOutcomesWith(HOME_MOVE_AI_NO_OUTCOMES, {
      applied: [],
      declined: [],
      stale: [],
      dashboards: [],
      safety: [P.rule.id],
    });
    // Read again, the Home box marks the rule a safety item and leaves it out of `safe` itself.
    const marked = { ...P.rule, safety: true } as Proposal;
    const again = items.map((p) => (p.id === P.rule.id ? marked : p));
    const counts = { ...list.counts, safe: list.counts.safe - 1 };
    const admin = homeProposalView(marked, 'admin', { ...o, outcomes });
    expect(admin).toMatchObject({ act: 'owner_only' });
    expect(admin.safetyNow).toBeTruthy();
    expect(homeProposalView(marked, 'owner', { ...o, outcomes }).safetyNow).toBeTruthy();
    const v = homeMoveAiReadyView(ready, { items: again, counts }, 'admin', { ...o, outcomes });
    const card = v.groups
      .flatMap((g) => g.entries)
      .flatMap((e) => (e.type === 'one' ? [e.item] : e.items))
      .find((p) => p.id === P.rule.id);
    expect(card?.safetyNow).toBe(admin.safetyNow);
    // Not taken off Accept all twice.
    expect(v.acceptAll.count).toBe(counts.safe);
    // A safety item from the start that no decision named says nothing of the kind.
    expect(homeProposalView(marked, 'admin', o).safetyNow).toBeNull();
    // Decided, or gone stale, it waits no more.
    const stale = { ...marked, state: 'stale' } as Proposal;
    expect(homeProposalView(stale, 'owner', { ...o, outcomes }).safetyNow).toBeNull();
  });

  it('says what waited for the owner after a decision, and nothing when nothing did', () => {
    expect(homeMoveAiDecidedNote({ safety: [] }, 'owner', o)).toBeNull();
    const owner = homeMoveAiDecidedNote({ safety: [P.rule.id] }, 'owner', o);
    const admin = homeMoveAiDecidedNote({ safety: [P.rule.id] }, 'admin', o);
    expect(owner).toBeTruthy();
    expect(admin).toBeTruthy();
    expect(owner).not.toBe(admin);
    expect(homeMoveAiDecidedNote({ safety: [P.rule.id, P.answer.id] }, 'admin', o)).toContain('2');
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
    expect(homeMoveAiWaiting(running, list)).toBe(false);
    const decided = items.map((p) => (p.kind === 'stays' ? p : { ...p, state: 'accepted' as const }));
    // What stays in Home Assistant has no buttons: it never waits for a person, though the run counts it proposed.
    const staying = decided.filter((p) => p.state === 'proposed').length;
    expect(staying).toBeGreaterThan(0);
    const answer = { items: decided, counts: { ...list.counts, proposed: staying } };
    expect(homeMoveAiWaiting(ready, answer)).toBe(false);
  });

  it('leads from Shadow to Sort it out: how far a run is, what waits, or the offer', () => {
    expect(homeMoveAiOffer(null, null, o)).toBeNull();
    expect(homeMoveAiOffer(running, null, o)).toMatchObject({ key: 'running', open: 'See how far it is' });
    expect(homeMoveAiOffer(ready, list, o)).toMatchObject({ key: 'ready', open: 'Have a look' });
    const idle = homeMoveAiOffer({ ...ready, state: 'idle' }, null, o);
    expect(idle).toMatchObject({ key: 'offer', open: 'Let Home sort it out' });
    expect(idle?.text).toMatch(/dashboards/);
    expect(homeMoveAiOffer({ ...ready, state: 'idle' }, null, { locale: 'nl' })?.open).toBe(
      'Laat Thuis het uitzoeken',
    );
  });

  it('goes back to the move from Shadow, not on to Rooms and devices', () => {
    const shadow = homeMoveAiReadyView(ready, { items, counts: list.counts }, 'owner', { ...o, after: true });
    expect(shadow.next).toBe('Back to the move');
    expect(homeMoveAiReadyView(ready, { items, counts: list.counts }, 'owner', o).next).toBe(
      'Continue to rooms and devices',
    );
    expect(homeMoveAiStartView(ready, { after: true }, o).skip).toBe('Not now');
    expect(homeMoveAiStartView(ready, {}, o).skip).toBe('Skip, I’ll answer myself');
  });

  it('says when more suggestions came than the app reads', () => {
    expect(homeMoveAiReadyView(ready, { items, counts: list.counts }, 'owner', o).cut).toBeNull();
    expect(homeMoveAiReadyView(ready, { items, counts: list.counts, cut: true }, 'owner', o).cut).toMatch(
      /more/,
    );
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

describe('what a suggestion does, in Home’s words', () => {
  const names = homeMoveAiNames({
    review: [
      {
        item: 'guess:room:knx_light_kitchen_pantry',
        says: 'Home put the pantry light in the hall.',
        target: {
          kind: 'device',
          device: 'kitchen-pantry',
          name: 'Pantry light',
          room: { room: 'hall', name: 'Hall' },
        },
      },
    ],
    devices: [
      {
        id: 'kitchen-pantry',
        name: 'Pantry light',
        kind: 'light',
        room: 'hall',
        roomName: 'Hall',
        main: null,
        more: [],
      },
      {
        id: 'hall-motion',
        name: 'Hall motion',
        kind: 'sensor',
        room: 'hall',
        roomName: 'Hall',
        main: { id: 'hall-motion.present', name: 'Movement', reading: { kind: 'present', present: false } },
        more: [],
      },
      {
        id: 'hall-ceiling',
        name: 'Hall ceiling',
        kind: 'light',
        room: 'hall',
        roomName: 'Hall',
        main: { id: 'hall-ceiling.on', name: 'On', reading: { kind: 'on', on: false } },
        more: [],
      },
      {
        id: 'living-room-blind-left',
        name: 'Left blind',
        kind: 'blind',
        room: 'living-room',
        roomName: 'Living room',
        main: {
          id: 'living-room-blind-left.closed',
          name: 'Closed',
          reading: { kind: 'number', value: 80, unit: '%' },
        },
        more: [],
      },
    ] as never,
    rooms: [
      { id: 'kitchen', name: 'Kitchen' },
      { id: 'hall', name: 'Hall' },
    ],
  });

  it('names an answer’s item with its room before and after', () => {
    const moved: Proposal = {
      ...P.answer,
      payload: { ...(P.answer as { payload: object }).payload, answer: 'changed' },
    } as Proposal;
    const does = homeProposalDoes(moved, names, o);
    expect(does?.title).toBe('Pantry light');
    const room = does?.rows.find((r) => r.key === 'room')?.text;
    expect(room).toContain('Hall');
    expect(room).toContain('Kitchen');
    expect(does?.rows.find((r) => r.key === 'asked')?.text).toContain('pantry light');
    expect(does?.rows.find((r) => r.key === 'kind')?.text).toContain('Light');
    // Bring in was right: the room stays as it is.
    expect(homeProposalDoes(P.answer, names, o)?.rows.find((r) => r.key === 'room')?.text).not.toContain(
      'Kitchen',
    );
  });

  it('says a rule from its body, beside the AI’s sentence, with what it takes over', () => {
    const v = homeProposalView(P.rule, 'owner', { ...o, names });
    expect(v.says).toBe(P.rule.says);
    expect(v.does?.title).toBe('Hall light on movement');
    expect(v.does?.rows.map((r) => r.key)).toEqual(['when', 'onlyIf', 'then', 'until', 'takesOver']);
    expect(v.does?.rows.find((r) => r.key === 'when')?.text).toContain('Hall motion · Movement');
    expect(v.does?.rows.find((r) => r.key === 'then')?.text).toContain('Hall ceiling');
    expect(v.does?.rows.find((r) => r.key === 'until')?.text).toContain('5 min');
    expect(v.does?.rows.find((r) => r.key === 'takesOver')?.text).toBe('automation.hall_motion_light');
    // The safety one says what its step really sets, whatever the AI wrote.
    const blinds = homeProposalDoes(P.safety, names, o);
    expect(blinds?.rows.find((r) => r.key === 'then')?.text).toContain('Left blind · Closed');
    expect(blinds?.rows.find((r) => r.key === 'then')?.text).toContain('0');
    const nl = homeProposalDoes(P.rule, names, { ...o, locale: 'nl' });
    expect(nl?.rows[0]?.label).not.toBe(v.does?.rows[0]?.label);
    expect(nl?.rows.find((r) => r.key === 'then')?.text).toContain('Hall ceiling');
  });

  it('says a message’s own words and whether it is urgent', () => {
    const body = (P.rule as Extract<Proposal, { kind: 'rule' }>).payload.body;
    if (body.kind !== 'steps') throw new Error('not a rule of steps');
    const notify = (urgent: boolean): Proposal =>
      ({
        ...P.rule,
        payload: {
          ...(P.rule as Extract<Proposal, { kind: 'rule' }>).payload,
          body: {
            ...body,
            do: [
              {
                do: 'notify',
                to: { everyone: true },
                title: 'Doorbell',
                says: 'Someone is at the door',
                urgent,
              },
            ],
          },
        },
      }) as Proposal;
    for (const locale of ['en', 'nl']) {
      const calm = homeProposalDoes(notify(false), names, { ...o, locale })?.rows.find(
        (r) => r.key === 'then',
      );
      const urgent = homeProposalDoes(notify(true), names, { ...o, locale })?.rows.find(
        (r) => r.key === 'then',
      );
      expect(calm?.text).toContain('Doorbell');
      expect(calm?.text).toContain('Someone is at the door');
      expect(urgent?.text).toContain('Someone is at the door');
      expect(urgent?.text).not.toBe(calm?.text);
    }
  });

  it('says every part of an alert that decides who hears it, and names the answer that starts its undo (2.30)', () => {
    const withBody = (b: unknown): Proposal =>
      ({
        ...P.rule,
        payload: { ...(P.rule as Extract<Proposal, { kind: 'rule' }>).payload, body: b },
      }) as Proposal;
    const row = (b: unknown, key: string, locale = 'en') =>
      homeProposalDoes(withBody(b), names, { ...o, locale })?.rows.find((r) => r.key === key)?.text ?? '';
    const w = homeMigrateWords('en').ai.does.rule;
    const freezer = row(FREEZER_BODY, 'then');
    expect(freezer).toContain('The garage freezer is warming up');
    expect(freezer).toContain(w.alert.breaksQuiet);
    expect(freezer).toContain(w.alert.role.owner);
    expect(freezer).toContain(w.alert.least.admin);
    expect(freezer).toContain('Door is shut');
    expect(freezer).toContain('1 h');
    expect(row(FREEZER_BODY, 'until')).toContain('The garage freezer is cold again');
    // The answer that starts the cellar rule's undo is named by its label and its alert's title, never by its id.
    const cellar = row(CELLAR_BODY, 'until');
    expect(cellar).toContain('Close the valve');
    expect(cellar).toContain('Water in the cellar');
    expect(cellar).not.toContain('close_valve');
    expect(row(CELLAR_BODY, 'then')).toContain(
      w.alert.answerRole.admin.replace('{answer}', 'Close the valve'),
    );
    const nl = row(CELLAR_BODY, 'until', 'nl');
    expect(nl).toContain('Close the valve');
    expect(nl).not.toBe(cellar);
    // A start on an alert the rule doesn't send still reads as a person would say it.
    const stray = {
      ...CELLAR_BODY,
      until: { ...CELLAR_BODY.until, when: { ...CELLAR_BODY.until.when, incident: 'x' } },
    };
    expect(row(stray, 'until')).toContain(w.anAnswer);
  });

  it('says a season, a whole day, a fade and a lowest level as Home keeps them (2.32)', () => {
    const withBody = (b: unknown): Proposal =>
      ({
        ...P.rule,
        payload: { ...(P.rule as Extract<Proposal, { kind: 'rule' }>).payload, body: b },
      }) as Proposal;
    const row = (b: unknown, key: string, locale = 'en') =>
      homeProposalDoes(withBody(b), names, { ...o, locale })?.rows.find((r) => r.key === key)?.text ?? '';
    expect(row(NIGHT_LANDING_BODY, 'onlyIf')).toContain('from October to February');
    expect(row(NIGHT_LANDING_BODY, 'onlyIf')).not.toContain('24:00');
    expect(row(NIGHT_LANDING_BODY, 'then')).toContain('fading over 1.5 s, never below 10 %');
    expect(row(NIGHT_LANDING_BODY, 'until')).toContain('fading over 4 s');
    expect(row(NIGHT_LANDING_BODY, 'onlyIf', 'nl')).toContain('van oktober tot en met februari');
    expect(row(NIGHT_LANDING_BODY, 'then', 'nl')).toContain('1,5 s');
    const evening = {
      ...NIGHT_LANDING_BODY,
      onlyIf: [{ if: 'time', from: '17:00', to: '23:00', months: [6, 7] }],
    };
    expect(row(evening, 'onlyIf')).toBe('between 17:00 and 23:00 in June and July');
  });

  it('outlines a dashboard’s pages and who sees it', () => {
    const does = homeProposalDoes(P.dashboard, names, o);
    expect(does?.title).toBe('Hall tablet');
    expect(does?.rows.map((r) => r.key)).toEqual(['who', 'page:hall']);
    expect(does?.rows[1]?.text).toContain('1');
    expect(homeProposalDoes(P.stays, names, o)).toBeNull();
  });

  it('names ids where Home doesn’t know them yet', () => {
    const does = homeProposalDoes(P.rule, undefined, o);
    expect(does?.rows.find((r) => r.key === 'then')?.text).toContain('hall-ceiling');
    // A question Home no longer lists has no name: the card says what it is, never the question's id.
    const answer = homeProposalDoes(P.answer, undefined, o);
    expect(answer?.title).not.toContain('guess:');
    expect(answer?.rows.find((r) => r.key === 'room')?.text).toContain('kitchen');
  });
});

describe('the made-up Home box’s decisions', () => {
  /** A finished run on the made-up box, for `as`. */
  async function readyFake(as: 'owner' | 'admin', minor?: number) {
    const fake = createFakeHomeApp({
      as,
      moveAiMs: 0,
      safetyNow: FAKE_MOVE_AI_SAFETY_NOW,
      dashboards: 'family',
      ...(minor !== undefined && { minor }),
    });
    await fake.session.call('move.ai.start', {
      parts: ['answers', 'dashboards', 'automations'],
      consent: true,
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    return fake;
  }
  const rule = FAKE_MOVE_AI_SAFETY_NOW[0] ?? '';

  it('keeps to 2.16: a safety item now waits for the owner alone, and a saved dashboard is named', async () => {
    const admin = await readyFake('admin');
    const waited = MoveAiDecided.parse(
      await admin.session.call('move.ai.decide', { accept: [rule], decline: [] }),
    );
    expect(waited).toMatchObject({ applied: [], safety: [rule] });
    // From then on it lists the rule as a safety item, as the Home box does, and Accept all leaves it.
    const listed = (await admin.session.call('move.ai.proposals', {})) as {
      items: Proposal[];
      counts: { safe: number };
    };
    expect(listed.items.find((p) => p.id === rule)?.safety).toBe(true);
    expect(listed.counts.safe).toBe(listed.items.filter(proposalSafeForBulk).length);
    const all = MoveAiDecided.parse(
      await admin.session.call('move.ai.decide', { accept: [], decline: [], acceptAllSafe: true }),
    );
    expect(all.safety).toEqual([]);
    expect(all.applied).not.toContain(rule);
    expect(all.applied).toContain(P.dashboard.id);
    expect(all.dashboards?.[0]).toMatchObject({
      proposal: P.dashboard.id,
      dashboard: expect.stringMatching(/^hb_/),
    });

    const owner = await readyFake('owner');
    const alone = MoveAiDecided.parse(
      await owner.session.call('move.ai.decide', { accept: [rule], decline: [] }),
    );
    expect(alone).toMatchObject({ applied: [rule], safety: [] });
  });

  it('says so of a safety item now on Accept all, then lists it as one', async () => {
    const admin = await readyFake('admin');
    const before = (await admin.session.call('move.ai.proposals', {})) as { items: Proposal[] };
    expect(before.items.find((p) => p.id === rule)?.safety).toBe(false);
    const all = MoveAiDecided.parse(
      await admin.session.call('move.ai.decide', { accept: [], decline: [], acceptAllSafe: true }),
    );
    expect(all.safety).toEqual([rule]);
    const after = (await admin.session.call('move.ai.proposals', {})) as {
      items: Proposal[];
      counts: { safe: number };
    };
    expect(after.items.find((p) => p.id === rule)).toMatchObject({ safety: true, state: 'proposed' });
    expect(after.counts.safe).toBe(0);
  });

  it('answers a Home box at 2.15 as it did, with nothing about dashboards or safety items', async () => {
    const admin = await readyFake('admin', 15);
    const out = await admin.session.call('move.ai.decide', { accept: [P.answer.id], decline: [] });
    expect(out).not.toHaveProperty('safety');
    expect(out).not.toHaveProperty('dashboards');
  });
});
