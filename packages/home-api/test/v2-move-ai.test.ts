/** Home API 2.14: the AI move from Home Assistant (`move-ai.ts`). */
import { describe, expect, it } from 'vitest';
import {
  CALL_EXAMPLES,
  MOVE_AI_DECIDED_SAFETY,
  MOVE_AI_ERRORS,
  MOVE_AI_LIVE_EXAMPLES,
  PROPOSAL_IDS,
  PROPOSALS,
} from '../src/v2/examples.js';
import {
  answerForMinor,
  askerRefusal,
  errorForMinor,
  HOME_API,
  HOME_CALLS,
  HOME_DASHBOARDS_LIST_MAX,
  HOME_MESSAGE_MAX_BYTES,
  HOME_MOVE_AI_MINOR,
  HOME_MOVE_AI_OUTCOMES_MINOR,
  HomeLiveMessage,
  homeJsonBytes,
  liveForMinor,
  MOVE_AI_EVIDENCE_MAX,
  MOVE_AI_PROPOSALS_PAGE_MAX,
  MoveAiDecided,
  MoveAiDecideInput,
  MoveAiProposals,
  moveAiDecideRefusalForMinor,
  Proposal,
  proposalSafeForBulk,
  readCall,
} from '../src/v2/index.js';

const person = (role: 'owner' | 'admin' | 'member') => ({ who: 'person', role }) as const;
const CALLS = ['move.ai', 'move.ai.start', 'move.ai.cancel', 'move.ai.proposals', 'move.ai.decide'] as const;

describe('Home API 2.14: the AI move', () => {
  it('is 2.14 and the owner’s and admins’ alone, never a screen’s or an assistant’s', () => {
    expect(HOME_MOVE_AI_MINOR).toBe(14);
    for (const name of CALLS) {
      expect(HOME_CALLS[name].since, name).toBe(HOME_MOVE_AI_MINOR);
      const { input } = CALL_EXAMPLES[name];
      expect(readCall('home_box', name, input, 13, 14).ok, name).toBe(false);
      expect(readCall('home_box', name, input, 14, 14).ok, name).toBe(true);
      expect(askerRefusal(name, person('member')), name).toEqual({ code: 'not_allowed', need: 'admin' });
      expect(askerRefusal(name, person('admin')), name).toBeNull();
      expect(askerRefusal(name, { who: 'screen', jobs: ['screens'] })?.code, name).toBe('not_allowed');
      expect(askerRefusal(name, { who: 'agent', role: 'owner', jobs: ['agents'] })?.code, name).toBe(
        'not_allowed',
      );
    }
    expect(HOME_CALLS['move.ai'].changes).toBe('nothing');
    expect(HOME_CALLS['move.ai.proposals'].changes).toBe('nothing');
  });

  it('takes in bulk only what is confident, not about safety and something to apply', () => {
    const page = MoveAiProposals.parse(CALL_EXAMPLES['move.ai.proposals'].output);
    const bulk = page.items.filter(proposalSafeForBulk).map((p) => p.id);
    expect(bulk).not.toContain(PROPOSALS.safety.id);
    expect(bulk).not.toContain(PROPOSALS.stays.id);
    expect(bulk).toContain(PROPOSALS.dashboard.id);
    expect(page.counts.safe).toBe(bulk.length);
    expect(proposalSafeForBulk({ ...PROPOSALS.answer, confidence: 'low' })).toBe(false);
    expect(proposalSafeForBulk({ ...PROPOSALS.answer, state: 'stale' })).toBe(false);
    const { applied } = MoveAiDecided.parse(CALL_EXAMPLES['move.ai.decide'].output);
    expect(applied.sort()).toEqual(bulk.sort());
  });

  it('cites evidence for every suggestion, and carries only what its kind applies', () => {
    expect(Proposal.safeParse({ ...PROPOSALS.answer, evidence: [] }).success).toBe(false);
    const nine = Array.from({ length: MOVE_AI_EVIDENCE_MAX + 1 }, () => PROPOSALS.answer.evidence[0]);
    expect(Proposal.safeParse({ ...PROPOSALS.answer, evidence: nine }).success).toBe(false);
    expect(Proposal.safeParse({ ...PROPOSALS.answer, payload: PROPOSALS.rule.payload }).success).toBe(false);
    expect(Proposal.safeParse({ ...PROPOSALS.dashboard, kind: 'rule' }).success).toBe(false);
  });

  it('pages its suggestions within one message', () => {
    // A page of typical rules, and the largest dashboard example on a page of its own.
    const rules = Array.from({ length: 25 }, (_, i) => ({
      ...PROPOSALS.rule,
      id: `hm_${'abcdefghijklmnopqrstuvwxy'[i]}${'a'.repeat(15)}`,
    }));
    for (const items of [rules, [PROPOSALS.dashboard]]) {
      const page = MoveAiProposals.parse({
        items,
        next: null,
        counts: { proposed: items.length, accepted: 0, declined: 0, stale: 0, safe: items.length },
      });
      expect(page.items.length).toBeLessThanOrEqual(MOVE_AI_PROPOSALS_PAGE_MAX);
      expect(homeJsonBytes({ ok: true, api: HOME_API, output: page })).toBeLessThan(HOME_MESSAGE_MAX_BYTES);
    }
  });

  it('keeps the AI move from an asker below 2.14', () => {
    const live = HomeLiveMessage.parse(MOVE_AI_LIVE_EXAMPLES.move_ai);
    expect(liveForMinor(live, 14)).toEqual(live);
    expect(liveForMinor(live, 13)).toBeNull();
    expect(liveForMinor({ kind: 'changed', what: ['move_ai', 'migration'] }, 13)).toEqual({
      kind: 'changed',
      what: ['migration'],
    });
    for (const error of Object.values(MOVE_AI_ERRORS))
      expect(errorForMinor(error, 13, HOME_API).code).toBe('unsupported_version');
  });
});

describe('Home API 2.16: what move.ai.decide made, and what waits as a safety item', () => {
  it('is 2.16, and gives the dashboard each accepted dashboard suggestion saved', () => {
    expect(HOME_MOVE_AI_OUTCOMES_MINOR).toBe(16);
    expect(HOME_API.minor).toBeGreaterThanOrEqual(HOME_MOVE_AI_OUTCOMES_MINOR);
    const decided = MoveAiDecided.parse(CALL_EXAMPLES['move.ai.decide'].output);
    expect(decided.dashboards?.map((d) => d.proposal)).toEqual([PROPOSALS.dashboard.id]);
    for (const d of decided.dashboards ?? []) expect(decided.applied).toContain(d.proposal);
    expect(decided.safety).toEqual([]);

    const saved = (i: number) => ({
      proposal: `hm_${'abcdefghijklmnopqrstuvwxyz'[i]}${'a'.repeat(15)}`,
      dashboard: `hb_${'abcdefghijklmnopqrstuvwxyz'[i]}${'a'.repeat(15)}`,
    });
    const many = Array.from({ length: HOME_DASHBOARDS_LIST_MAX }, (_, i) => saved(i));
    expect(MoveAiDecided.safeParse({ ...decided, dashboards: many }).success).toBe(true);
    expect(MoveAiDecided.safeParse({ ...decided, dashboards: [...many, saved(25)] }).success).toBe(false);
    const twice = [saved(0), { ...saved(0), dashboard: saved(1).dashboard }];
    expect(MoveAiDecided.safeParse({ ...decided, dashboards: twice }).success).toBe(false);
    // A Home box below 2.16 sends neither list.
    const { dashboards: _d, safety: _s, ...older } = decided;
    expect(MoveAiDecided.parse(older)).toEqual(older);
  });

  it('lists the suggestions that are safety items now, and leaves them proposed', () => {
    const input = MoveAiDecideInput.parse(MOVE_AI_DECIDED_SAFETY.input);
    const decided = MoveAiDecided.parse(MOVE_AI_DECIDED_SAFETY.output);
    expect(decided.safety).toEqual([PROPOSAL_IDS.hallMotion]);
    for (const id of decided.safety ?? []) expect(input.accept).toContain(id);
    // Named in accept from the start, so nothing in the call was decided.
    expect([...decided.applied, ...decided.declined, ...decided.stale]).toEqual([]);
    expect(
      MoveAiDecided.safeParse({ ...decided, safety: [PROPOSAL_IDS.hallMotion, PROPOSAL_IDS.hallMotion] })
        .success,
    ).toBe(false);
  });

  it('answers an asker below 2.16 as before: without the lists, and the refusal it had for a safety item', () => {
    const decided = MoveAiDecided.parse(CALL_EXAMPLES['move.ai.decide'].output);
    expect(answerForMinor('move.ai.decide', decided, 16)).toEqual(decided);
    expect(answerForMinor('move.ai.decide', decided, 15)).toEqual({
      applied: decided.applied,
      declined: [],
      stale: [],
    });
    expect(answerForMinor('move.ai.decide', decided, 14)).toEqual({
      applied: decided.applied,
      declined: [],
      stale: [],
    });
    for (const role of ['owner', 'admin'] as const) {
      expect(moveAiDecideRefusalForMinor(decided, 15, role), role).toBeNull();
      expect(moveAiDecideRefusalForMinor({ ...decided, safety: undefined }, 15, role), role).toBeNull();
    }

    const waiting = MoveAiDecided.parse(MOVE_AI_DECIDED_SAFETY.output);
    expect(moveAiDecideRefusalForMinor(waiting, 15, 'owner')).toEqual({
      code: 'invalid_input',
      paths: ['accept'],
    });
    expect(moveAiDecideRefusalForMinor(waiting, 14, 'admin')).toEqual({ code: 'not_allowed', need: 'owner' });
    for (const role of ['owner', 'admin'] as const)
      expect(moveAiDecideRefusalForMinor(waiting, HOME_MOVE_AI_OUTCOMES_MINOR, role), role).toBeNull();
  });
});
